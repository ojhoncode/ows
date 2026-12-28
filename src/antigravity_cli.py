"""Antigravity CLI (agy) backend adapter and live Doc-Panel event bus.

Bridges Odysseus chat sessions to the locally authenticated `agy` CLI so
users can use Antigravity-authenticated models, track & resume conversations in
`agy`, and allow `agy` to read/write/edit OWS Document Panel and OWS Skills via
MCP.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any, AsyncGenerator, Dict, List, Optional

from src.constants import DATA_DIR
from src.runtime_paths import get_app_root

logger = logging.getLogger(__name__)

ANTIGRAVITY_CLI_PROVIDER = "antigravity-cli"
ANTIGRAVITY_CLI_BASE_URL = "agy://local"

_DOC_SECRET_FILE = Path(DATA_DIR) / ".agy_doc_event_token"
_DOC_QUEUES_LOCK = threading.Lock()
_DOC_EVENT_QUEUES: Dict[str, List[tuple[asyncio.AbstractEventLoop, asyncio.Queue]]] = {}
_SESSION_LOCKS_GUARD = threading.Lock()
_SESSION_LOCKS: Dict[str, asyncio.Lock] = {}

_MODEL_LINE_RE = re.compile(r"^([a-zA-Z0-9][a-zA-Z0-9._:-]+)\s+(.+?)\s*$")


def is_antigravity_cli_base(url: Optional[str]) -> bool:
    return (url or "").strip().lower().startswith("agy://")


def _no_window_kwargs() -> Dict[str, Any]:
    if os.name == "nt":
        return {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0)}
    return {}


def _windows_registry_path() -> str:
    """Read fresh User + Machine PATH from Windows Registry (handles stale OWS.exe PATH)."""
    if os.name != "nt":
        return ""
    try:
        import winreg
    except Exception:
        return ""

    entries: List[str] = []
    locations = (
        (winreg.HKEY_CURRENT_USER, r"Environment"),
        (winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"),
    )
    for root, subkey in locations:
        try:
            with winreg.OpenKey(root, subkey) as key:
                val, _ = winreg.QueryValueEx(key, "Path")
            if val:
                for part in str(val).split(";"):
                    expanded = os.path.expandvars(part.strip().strip('"'))
                    if expanded:
                        entries.append(expanded)
        except Exception:
            continue
    return os.pathsep.join(entries)


def _candidate_agy_paths() -> List[Path]:
    """Return common installation paths for the `agy` CLI binary across OSes."""
    home = Path.home()
    candidates: List[Path] = []
    if os.name == "nt":
        local_app = os.environ.get("LOCALAPPDATA") or str(home / "AppData" / "Local")
        roaming_app = os.environ.get("APPDATA") or str(home / "AppData" / "Roaming")
        prog_files = os.environ.get("ProgramFiles") or r"C:\Program Files"
        dirs = [
            Path(local_app) / "agy" / "bin",
            home / ".gemini" / "antigravity-cli" / "bin",
            home / ".local" / "bin",
            Path(local_app) / "Programs" / "Antigravity" / "bin",
            Path(local_app) / "Programs" / "antigravity-cli" / "bin",
            Path(local_app) / "Programs" / "antigravity-cli",
            Path(local_app) / "antigravity-cli" / "bin",
            Path(local_app) / "Antigravity" / "bin",
            Path(roaming_app) / "npm",
            Path(prog_files) / "Antigravity" / "bin",
            Path(prog_files) / "agy" / "bin",
        ]
        names = ("agy.exe", "agy.cmd")
    else:
        dirs = [
            home / ".gemini" / "antigravity-cli" / "bin",
            home / ".local" / "bin",
            Path("/usr/local/bin"),
            Path("/opt/homebrew/bin"),
        ]
        names = ("agy",)

    for d in dirs:
        for name in names:
            candidates.append(d / name)
    return candidates


def find_agy_executable() -> Optional[str]:
    """Locate the `agy` CLI binary via env override, PATH, fresh Windows Registry PATH, or default install dirs."""
    for env_key in ("AGY_PATH", "ANTIGRAVITY_CLI_PATH"):
        raw = (os.environ.get(env_key) or "").strip().strip('"').strip("'")
        if raw:
            expanded = os.path.expanduser(os.path.expandvars(raw))
            if os.path.isfile(expanded):
                return expanded

    exe_names = ("agy", "agy.exe", "agy.cmd") if os.name == "nt" else ("agy",)
    for cand in exe_names:
        found = shutil.which(cand)
        if found:
            return found

    if os.name == "nt":
        reg_path = _windows_registry_path()
        if reg_path:
            for cand in exe_names:
                found = shutil.which(cand, path=reg_path)
                if found:
                    return found

    for path_cand in _candidate_agy_paths():
        try:
            if path_cand.is_file():
                return str(path_cand)
        except Exception:
            continue
    return None


_SAFE_CONV_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")


def delete_agy_conversations(
    conversation_ids: List[Optional[str]],
    *,
    background: bool = True,
) -> bool:
    """Best-effort cleanup of saved `agy` CLI conversations via `agy conversations clean -y`."""
    cleaned: List[str] = []
    seen = set()
    for cid in conversation_ids or []:
        val = str(cid or "").strip()
        if not val or val in seen or not _SAFE_CONV_ID_RE.match(val):
            continue
        seen.add(val)
        cleaned.append(val)
    if not cleaned:
        return False

    exe = find_agy_executable()
    if not exe:
        logger.debug("Skipping agy conversation cleanup: executable not found")
        return False

    def _run() -> bool:
        cmd = [exe, "conversations", "clean", "-y", *cleaned]
        kwargs: Dict[str, Any] = {
            "capture_output": True,
            "text": True,
            "timeout": 20,
            "encoding": "utf-8",
            "errors": "replace",
        }
        if os.name == "nt":
            kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        try:
            res = subprocess.run(cmd, **kwargs)
            if res.returncode == 0:
                logger.info("Cleaned %d agy conversation(s): %s", len(cleaned), ", ".join(cleaned))
                return True
            err = (res.stderr or res.stdout or f"exit {res.returncode}").strip()[:240]
            logger.warning("agy conversations clean failed (%s): %s", ", ".join(cleaned), err)
            return False
        except Exception as exc:
            logger.warning("agy conversations clean error (%s): %s", ", ".join(cleaned), exc)
            return False

    if background:
        threading.Thread(
            target=_run,
            name="agy-conv-cleanup",
            daemon=True,
        ).start()
        return True
    return _run()


def _session_lock_for(session_id: str) -> asyncio.Lock:
    with _SESSION_LOCKS_GUARD:
        lock = _SESSION_LOCKS.get(session_id)
        if lock is None:
            lock = asyncio.Lock()
            _SESSION_LOCKS[session_id] = lock
        return lock


def get_doc_event_secret() -> str:
    """Return a stable local secret shared between OWS and `mcp_servers/ows_server.py`."""
    env_val = os.environ.get("ODYSSEUS_DOC_EVENT_SECRET", "").strip()
    if env_val:
        return env_val
    try:
        if _DOC_SECRET_FILE.exists():
            val = _DOC_SECRET_FILE.read_text(encoding="utf-8").strip()
            if len(val) >= 16:
                return val
    except Exception:
        pass
    token = secrets.token_urlsafe(24)
    try:
        _DOC_SECRET_FILE.parent.mkdir(parents=True, exist_ok=True)
        _DOC_SECRET_FILE.write_text(token, encoding="utf-8")
        try:
            os.chmod(_DOC_SECRET_FILE, 0o600)
        except Exception:
            pass
    except Exception as exc:
        logger.debug("Could not persist agy doc event token: %s", exc)
    return token


def register_doc_event_queue(session_id: str, loop: asyncio.AbstractEventLoop, queue: asyncio.Queue) -> None:
    if not session_id:
        return
    with _DOC_QUEUES_LOCK:
        _DOC_EVENT_QUEUES.setdefault(session_id, []).append((loop, queue))


def unregister_doc_event_queue(session_id: str, queue: asyncio.Queue) -> None:
    if not session_id:
        return
    with _DOC_QUEUES_LOCK:
        items = _DOC_EVENT_QUEUES.get(session_id, [])
        kept = [(lp, q) for (lp, q) in items if q is not queue]
        if kept:
            _DOC_EVENT_QUEUES[session_id] = kept
        else:
            _DOC_EVENT_QUEUES.pop(session_id, None)


def push_doc_event_for_session(session_id: str, payload: Dict[str, Any]) -> int:
    """Deliver a `doc_update` / `doc_suggestions` payload to any active chat SSE stream."""
    if not session_id or not isinstance(payload, dict):
        return 0
    with _DOC_QUEUES_LOCK:
        targets = list(_DOC_EVENT_QUEUES.get(session_id, []))
    delivered = 0
    for loop, queue in targets:
        try:
            loop.call_soon_threadsafe(queue.put_nowait, payload)
            delivered += 1
        except Exception:
            pass
    return delivered


def _parse_models_output(raw: str) -> List[Dict[str, str]]:
    models: List[Dict[str, str]] = []
    seen = set()
    for line in (raw or "").splitlines():
        line = line.strip()
        if not line or line.lower().startswith("fetching available models"):
            continue
        if "\t" in line:
            parts = line.split("\t", 1)
            mid = parts[0].strip()
            label = parts[1].strip() if len(parts) > 1 else mid
        else:
            m = _MODEL_LINE_RE.match(line)
            if not m:
                continue
            mid, label = m.group(1).strip(), m.group(2).strip()
        if not mid or mid in seen or " " in mid:
            continue
        seen.add(mid)
        models.append({"id": mid, "label": label})
    return models


def fetch_models_detailed(timeout: float = 15.0) -> List[Dict[str, str]]:
    exe = find_agy_executable()
    if not exe:
        return []
    try:
        res = subprocess.run(
            [exe, "models"],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=timeout,
            encoding="utf-8",
            errors="replace",
            **_no_window_kwargs(),
        )
        combined = f"{res.stdout or ''}\n{res.stderr or ''}"
        return _parse_models_output(combined)
    except Exception as exc:
        logger.warning("agy models check failed: %s", exc)
        return []


def fetch_available_models(timeout: float = 15.0) -> List[str]:
    return [m["id"] for m in fetch_models_detailed(timeout=timeout)]


def list_registered_mcp_servers(timeout: float = 10.0) -> List[Dict[str, str]]:
    exe = find_agy_executable()
    if not exe:
        return []
    try:
        res = subprocess.run(
            [exe, "mcp", "list"],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=timeout,
            encoding="utf-8",
            errors="replace",
            **_no_window_kwargs(),
        )
        rows = []
        for idx, line in enumerate((res.stdout or "").splitlines()):
            s = line.strip()
            if not s or (idx == 0 and s.upper().startswith("NAME")):
                continue
            cols = re.split(r"\s{2,}", s, maxsplit=3)
            if len(cols) >= 3:
                rows.append({
                    "name": cols[0].strip(),
                    "type": cols[1].strip(),
                    "status": cols[2].strip(),
                    "target": cols[3].strip() if len(cols) > 3 else "",
                })
        return rows
    except Exception as exc:
        logger.debug("agy mcp list failed: %s", exc)
        return []


def check_cli_status(timeout: float = 12.0) -> Dict[str, Any]:
    exe = find_agy_executable()
    if not exe:
        return {
            "installed": False,
            "executable": None,
            "authenticated": False,
            "models": [],
            "mcp_servers": [],
            "error": (
                "Binary `agy` (Antigravity CLI) tidak ditemukan di PATH maupun folder instalasi default. "
                "Pastikan Antigravity CLI (`agy`) sudah terinstal (berbeda dari aplikasi desktop jika terpisah), "
                "lalu restart OWS atau set environment variable `AGY_PATH` ke lokasi `agy.exe`."
            ),
        }
    models = fetch_models_detailed(timeout=timeout)
    mcp_rows = list_registered_mcp_servers(timeout=min(8.0, timeout))
    return {
        "installed": True,
        "executable": exe,
        "authenticated": bool(models),
        "models": models,
        "mcp_servers": mcp_rows,
        "ows_mcp_registered": any(r.get("name") == "ows" for r in mcp_rows),
        "error": None if models else "Antigravity CLI belum login (`agy login`) atau gagal memuat daftar model.",
    }


def _ows_internal_base_url() -> str:
    env_url = os.environ.get("ODYSSEUS_URL", "").strip().rstrip("/")
    if env_url:
        return env_url
    port = os.environ.get("PORT", "7000").strip() or "7000"
    return f"http://127.0.0.1:{port}"


def _python_executable() -> str:
    if not getattr(sys, "frozen", False):
        return sys.executable
    if os.name == "nt":
        cand = Path(get_app_root()) / "venv" / "Scripts" / "python.exe"
    else:
        cand = Path(get_app_root()) / "venv" / "bin" / "python"
    return str(cand) if cand.exists() else sys.executable


def _builtin_mcp_definitions(owner: Optional[str], include_builtin: bool = True) -> List[Dict[str, Any]]:
    root = Path(get_app_root())
    mcp_dir = root / "mcp_servers"
    secret = get_doc_event_secret()
    base_url = _ows_internal_base_url()

    defs: List[Dict[str, Any]] = []
    ows_script = mcp_dir / "ows_server.py"
    if ows_script.exists():
        env = {
            "ODYSSEUS_INTERNAL_URL": base_url,
            "ODYSSEUS_DOC_EVENT_SECRET": secret,
        }
        if owner:
            env["ODYSSEUS_OWNER"] = owner
        defs.append({"name": "ows", "script": str(ows_script), "env": env})

    if include_builtin:
        candidates = [
            ("ows-memory", "memory_server.py", {"ODYSSEUS_MCP_MEMORY_OWNER": owner} if owner else {}),
            ("ows-rag", "rag_server.py", {}),
            ("ows-email", "email_server.py", {"ODYSSEUS_MCP_EMAIL_OWNER": owner} if owner else {}),
            ("ows-image", "image_gen_server.py", {}),
        ]
        for name, fname, env in candidates:
            p = mcp_dir / fname
            if p.exists():
                defs.append({"name": name, "script": str(p), "env": env})
    return defs


def sync_mcp_servers_to_agy(owner: Optional[str], include_builtin: bool = True) -> Dict[str, Any]:
    """Register OWS Doc/Skills MCP (and optionally built-in OWS MCP servers) into `agy`."""
    exe = find_agy_executable()
    if not exe:
        return {"ok": False, "error": "Binary `agy` tidak ditemukan.", "registered": [], "failed": []}

    py = _python_executable()
    registered: List[str] = []
    failed: List[Dict[str, str]] = []
    for item in _builtin_mcp_definitions(owner=owner, include_builtin=include_builtin):
        cmd = [exe, "mcp", "add", "--type", "stdio"]
        for k, v in (item.get("env") or {}).items():
            if v:
                cmd.extend(["--env", f"{k}={v}"])
        cmd.extend([item["name"], "--", py, item["script"]])
        try:
            res = subprocess.run(
                cmd,
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=12,
                encoding="utf-8",
                errors="replace",
                **_no_window_kwargs(),
            )
            if res.returncode == 0:
                registered.append(item["name"])
            else:
                failed.append({
                    "name": item["name"],
                    "error": (res.stderr or res.stdout or f"exit {res.returncode}").strip()[:240],
                })
        except Exception as exc:
            failed.append({"name": item["name"], "error": str(exc)[:240]})

    return {"ok": len(failed) == 0, "registered": registered, "failed": failed}


def _extract_user_text_from_messages(messages: List[Dict[str, Any]]) -> str:
    for msg in reversed(messages or []):
        if msg.get("role") != "user":
            continue
        content = msg.get("content")
        if isinstance(content, str):
            return content
        if isinstance(content, list):
            parts = []
            for blk in content:
                if isinstance(blk, dict) and blk.get("type") == "text":
                    parts.append(str(blk.get("text") or ""))
            return "\n".join(p for p in parts if p)
    return ""


def _build_agy_prompt(
    messages: List[Dict[str, Any]],
    *,
    session_id: Optional[str],
    owner: Optional[str],
    active_document: Any = None,
    workspace: Optional[str] = None,
    uploaded_files: Optional[List[Dict[str, Any]]] = None,
    is_resume: bool = False,
    chat_mode: str = "agent",
    plan_mode: bool = False,
) -> str:
    user_text = _extract_user_text_from_messages(messages).strip()
    lines: List[str] = ["[OWS Runtime Context]"]
    if session_id:
        lines.append(f"ows_session_id: {session_id}")
    if owner:
        lines.append(f"ows_owner: {owner}")
    lines.append(f"ows_mode: {'plan' if plan_mode else chat_mode}")
    if active_document is not None:
        doc_id = getattr(active_document, "id", None) or (active_document.get("id") if isinstance(active_document, dict) else None)
        doc_title = getattr(active_document, "title", None) or (active_document.get("title") if isinstance(active_document, dict) else None)
        doc_lang = getattr(active_document, "language", None) or (active_document.get("language") if isinstance(active_document, dict) else None)
        doc_content = getattr(active_document, "current_content", None)
        if doc_content is None and isinstance(active_document, dict):
            doc_content = active_document.get("current_content") or active_document.get("content")
        elif doc_content is None:
            doc_content = getattr(active_document, "content", None)
        if doc_id:
            lines.append(f"active_document: id={doc_id} title={doc_title!r} language={doc_lang or 'markdown'}")
            if isinstance(doc_content, str):
                if len(doc_content) <= 2000:
                    lines.append(f"active_document_content ({len(doc_content)} chars):\n{doc_content}")
                else:
                    lines.append(
                        f"active_document_content_preview ({len(doc_content)} chars total, truncated):\n"
                        f"{doc_content[:1200]}\n...[truncated]"
                    )
    if workspace:
        lines.append(f"workspace: {workspace}")
    if uploaded_files:
        names = [str(f.get("filename") or f.get("name") or f.get("id") or "") for f in uploaded_files if isinstance(f, dict)]
        if any(names):
            lines.append(f"uploaded_files: {', '.join(n for n in names if n)}")

    if not is_resume:
        lines.append(
            "Instructions: You are responding inside OWS (Odysseus). "
            "Use `call_mcp_tool` with ServerName=\"ows\" directly using these signatures (skip reading `~/.gemini/antigravity-cli/mcp/ows/*.json` unless a call fails or you need extra details):\n"
            "- doc_get_active: {\"session_id\": \"...\"}\n"
            "- doc_list: {}\n"
            "- doc_read: {\"doc_id\": \"...\"}\n"
            "- doc_create: {\"session_id\": \"...\", \"title\": \"...\", \"content\": \"...\", \"language\": \"markdown\"}\n"
            "- doc_edit: {\"doc_id\": \"...\", \"edits\": [{\"find\": \"...\", \"replace\": \"...\"}], \"session_id\": \"...\"}\n"
            "- doc_update: {\"doc_id\": \"...\", \"content\": \"...\", \"session_id\": \"...\"}\n"
            "- doc_suggest: {\"doc_id\": \"...\", \"suggestions\": [{\"find\": \"...\", \"replace\": \"...\", \"reason\": \"...\"}], \"session_id\": \"...\"}\n"
            "- skills_list: {} | skills_read: {\"name\": \"...\"} | skills_read_ref: {\"name\": \"...\", \"path\": \"...\"} | skills_search: {\"query\": \"...\"}\n"
            "If `active_document_content` is already provided above, call `doc_edit` or `doc_update` directly instead of calling `doc_read` or `doc_get_active` first."
        )
        # Include brief prior history if session already had OWS messages before connecting agy
        prior = []
        for m in (messages or [])[:-1]:
            role = m.get("role")
            if role not in ("user", "assistant"):
                continue
            txt = m.get("content")
            if isinstance(txt, str) and txt.strip():
                prior.append(f"{role.upper()}: {txt.strip()[:800]}")
        if prior:
            lines.append("Previous session context:")
            lines.extend(prior[-6:])

    lines.append("")
    lines.append("User request:")
    lines.append(user_text)
    return "\n".join(lines)


def _extract_agy_tool_meta(su: Dict[str, Any]) -> Dict[str, str]:
    """Extract normalized tool name, step_id, concise command, and output from an `agy` step_update."""
    step_idx = su.get("step_index")
    step_id = str(step_idx) if step_idx is not None else ""
    tool_info = su.get("tool_info") if isinstance(su.get("tool_info"), dict) else {}
    raw_name = str(su.get("tool_name") or su.get("mcp_tool_name") or tool_info.get("name") or su.get("step_type") or "tool")
    params = tool_info.get("parameters") if isinstance(tool_info.get("parameters"), dict) else {}
    display_name = raw_name
    command = ""

    if raw_name == "call_mcp_tool":
        server = str(params.get("ServerName") or "").strip().strip('"')
        mtool = str(params.get("ToolName") or "").strip().strip('"')
        if server and mtool:
            display_name = f"{server}:{mtool}"
        elif mtool:
            display_name = mtool
        args = params.get("Arguments")
        if args is not None:
            command = args if isinstance(args, str) else json.dumps(args, ensure_ascii=False)
    elif params:
        path_val = params.get("Path") or params.get("AbsolutePath") or params.get("TargetFile") or params.get("CommandLine")
        if path_val:
            command = str(path_val).strip('"')
        else:
            command = json.dumps(params, ensure_ascii=False)

    if len(command) > 220:
        command = command[:217] + "..."

    output = ""
    raw_out = tool_info.get("output")
    if isinstance(raw_out, str) and raw_out.strip():
        output = raw_out.strip()
        if len(output) > 1200:
            output = output[:1197] + "..."

    return {
        "step_id": step_id,
        "tool_name": display_name,
        "command": command,
        "output": output,
    }


def _extract_active_doc_id(active_document: Any) -> Optional[str]:
    if active_document is None:
        return None
    val = getattr(active_document, "id", None) or (active_document.get("id") if isinstance(active_document, dict) else None)
    return str(val).strip() if val else None


def _snapshot_session_doc_versions(
    session_id: Optional[str],
    owner: Optional[str],
    active_doc_id: Optional[str] = None,
) -> Dict[str, int]:
    """Return {doc_id: version_count} for active docs in `session_id` or `active_doc_id`."""
    if not session_id and not active_doc_id:
        return {}
    try:
        from sqlalchemy import or_
        from core.database import Document, SessionLocal
        db = SessionLocal()
        try:
            filters = []
            if session_id:
                filters.append(Document.session_id == session_id)
            if active_doc_id:
                filters.append(Document.id == active_doc_id)
            q = db.query(Document).filter(or_(*filters), Document.is_active == True)
            if owner is not None:
                q = q.filter(Document.owner == owner)
            return {d.id: int(d.version_count or 1) for d in q.all()}
        finally:
            db.close()
    except Exception:
        return {}


def _collect_new_session_doc_events(
    session_id: Optional[str],
    owner: Optional[str],
    known_versions: Dict[str, int],
    active_doc_id: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """Detect docs created or updated in DB during an `agy` turn that weren't emitted yet."""
    if not session_id and not active_doc_id:
        return []
    events: List[Dict[str, Any]] = []
    try:
        from sqlalchemy import or_
        from core.database import Document, SessionLocal
        db = SessionLocal()
        try:
            filters = []
            if session_id:
                filters.append(Document.session_id == session_id)
            if active_doc_id:
                filters.append(Document.id == active_doc_id)
            q = db.query(Document).filter(or_(*filters), Document.is_active == True)
            if owner is not None:
                q = q.filter(Document.owner == owner)
            for d in q.order_by(Document.updated_at.asc()).all():
                ver = int(d.version_count or 1)
                if known_versions.get(d.id, 0) < ver:
                    known_versions[d.id] = ver
                    events.append({
                        "type": "doc_update",
                        "doc_id": d.id,
                        "content": d.current_content or "",
                        "version": ver,
                        "title": d.title or "",
                        "language": d.language or "markdown",
                    })
        finally:
            db.close()
    except Exception:
        pass
    return events


async def run_agy_vision_prompt(
    image_path: str | Path,
    prompt: str,
    *,
    model: str = "",
    timeout: float = 90.0,
) -> Dict[str, Any]:
    """Run a one-shot image analysis prompt through local `agy` CLI and clean up its temp conversation."""
    exe = find_agy_executable()
    if not exe:
        raise RuntimeError("Antigravity CLI (`agy`) tidak ditemukan di PATH.")

    img_file = Path(image_path).resolve()
    if not img_file.exists():
        raise FileNotFoundError(f"File gambar tidak ditemukan: {img_file}")

    full_prompt = (
        f"Baca file gambar lokal berikut menggunakan read_file: {img_file}\n"
        f"{prompt.strip()}\n"
        "Jawab langsung sesuai format yang diminta tanpa penjelasan tambahan."
    )
    cmd: List[str] = [
        exe,
        "-p", full_prompt,
        "--output-format", "json",
        "--dangerously-skip-permissions",
        "--add-dir", str(img_file.parent),
    ]
    clean_model = (model or "").strip()
    if clean_model:
        cmd.extend(["--model", clean_model])

    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    proc = await asyncio.create_subprocess_exec(
        *cmd,
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        creationflags=creationflags,
    )
    try:
        stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError as exc:
        try:
            proc.kill()
        except Exception:
            pass
        raise RuntimeError(f"Analisis gambar Antigravity melebihi batas waktu {int(timeout)}s.") from exc

    raw_out = stdout.decode("utf-8", errors="replace").strip()
    raw_err = stderr.decode("utf-8", errors="replace").strip()
    text = raw_out
    conv_id: Optional[str] = None

    if raw_out.startswith("{"):
        try:
            parsed = json.loads(raw_out)
            if isinstance(parsed, dict):
                conv_id = parsed.get("conversation_id") or (parsed.get("result") or {}).get("conversation_id")
                text = str(
                    parsed.get("response")
                    or parsed.get("text")
                    or (parsed.get("result") or {}).get("response")
                    or (parsed.get("result") or {}).get("text")
                    or ""
                ).strip()
        except Exception:
            pass

    if conv_id:
        delete_agy_conversations([conv_id], background=True)

    if proc.returncode != 0 and not text:
        raise RuntimeError((raw_err or raw_out or f"agy exit {proc.returncode}")[:240])

    return {"text": text, "conversation_id": conv_id, "model": clean_model or "agy-default"}


async def stream_agy_chat(
    *,
    session_id: Optional[str],
    model: str,
    messages: List[Dict[str, Any]],
    owner: Optional[str] = None,
    active_document: Any = None,
    workspace: Optional[str] = None,
    uploaded_files: Optional[List[Dict[str, Any]]] = None,
    chat_mode: str = "agent",
    plan_mode: bool = False,
) -> AsyncGenerator[str, None]:
    """Run an `agy -p` turn and translate NDJSON output + live doc events into OWS SSE."""
    from core.database import get_session_agy_conversation_id, set_session_agy_conversation_id

    exe = find_agy_executable()
    if not exe:
        yield f'event: error\ndata: {json.dumps({"error": "Antigravity CLI (`agy`) tidak ditemukan di PATH maupun folder instalasi default. Pastikan `agy` sudah terinstal lalu restart OWS atau set `AGY_PATH`.", "status": 503})}\n\n'
        return

    lock = _session_lock_for(session_id or "_anon")
    async with lock:
        existing_conv_id = get_session_agy_conversation_id(session_id) if session_id else None
        prompt = _build_agy_prompt(
            messages,
            session_id=session_id,
            owner=owner,
            active_document=active_document,
            workspace=workspace,
            uploaded_files=uploaded_files,
            is_resume=bool(existing_conv_id),
            chat_mode=chat_mode,
            plan_mode=plan_mode,
        )

        cmd: List[str] = [
            exe,
            "-p", prompt,
            "--output-format", "stream-json",
        ]
        clean_model = (model or "").strip()
        if clean_model:
            cmd.extend(["--model", clean_model])
        if existing_conv_id:
            cmd.extend(["--resume", existing_conv_id])
        if plan_mode:
            cmd.extend(["--mode", "plan"])
        else:
            cmd.append("--dangerously-skip-permissions")
        if workspace:
            cmd.extend(["--add-dir", workspace])

        loop = asyncio.get_running_loop()
        doc_queue: asyncio.Queue = asyncio.Queue()
        active_doc_id = _extract_active_doc_id(active_document)
        known_doc_versions = _snapshot_session_doc_versions(session_id, owner, active_doc_id=active_doc_id)
        if session_id:
            register_doc_event_queue(session_id, loop, doc_queue)

        def _mark_emitted_doc(ev_obj: Dict[str, Any]) -> None:
            if isinstance(ev_obj, dict) and ev_obj.get("type") == "doc_update" and ev_obj.get("doc_id"):
                did = str(ev_obj["doc_id"])
                ver = int(ev_obj.get("version") or 1)
                if known_doc_versions.get(did, 0) < ver:
                    known_doc_versions[did] = ver

        proc = None
        emitted_any_delta = False
        saw_result = False
        recorded_conv_id = existing_conv_id
        usage_metrics: Dict[str, Any] = {}
        round_num = 1
        saw_tool_in_round = False
        tool_names_by_step: Dict[str, str] = {}
        t_start = time.time()

        try:
            proc = await asyncio.create_subprocess_exec(
                *cmd,
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                limit=4 * 1024 * 1024,
            )

            async def _read_line():
                return await proc.stdout.readline()

            stdout_task = asyncio.create_task(_read_line())
            doc_task = asyncio.create_task(doc_queue.get())

            while True:
                done, _ = await asyncio.wait(
                    {stdout_task, doc_task},
                    return_when=asyncio.FIRST_COMPLETED,
                )

                if doc_task in done:
                    doc_ev = doc_task.result()
                    _mark_emitted_doc(doc_ev)
                    yield f"data: {json.dumps(doc_ev)}\n\n"
                    doc_task = asyncio.create_task(doc_queue.get())

                if stdout_task in done:
                    raw_line = stdout_task.result()
                    if not raw_line:
                        break
                    stdout_task = asyncio.create_task(_read_line())
                    line_str = raw_line.decode("utf-8", errors="replace").strip()
                    if not line_str or not line_str.startswith("{"):
                        continue
                    try:
                        ev = json.loads(line_str)
                    except json.JSONDecodeError:
                        continue

                    ev_conv = ev.get("conversation_id") or (ev.get("step_update") or {}).get("conversation_id") or (ev.get("result") or {}).get("conversation_id")
                    if ev_conv and ev_conv != recorded_conv_id:
                        recorded_conv_id = ev_conv
                        if session_id:
                            set_session_agy_conversation_id(session_id, recorded_conv_id)
                        yield f'data: {json.dumps({"type": "agy_session", "conversation_id": recorded_conv_id})}\n\n'

                    ev_type = ev.get("event")
                    if ev_type == "step_update":
                        su = ev.get("step_update") or {}
                        stype = su.get("step_type")
                        state = su.get("state")
                        tdelta = su.get("text_delta")
                        th_delta = su.get("thought_delta") or su.get("thinking_delta")
                        if (isinstance(tdelta, str) and tdelta) or (isinstance(th_delta, str) and th_delta):
                            if saw_tool_in_round:
                                round_num += 1
                                saw_tool_in_round = False
                                yield f'data: {json.dumps({"type": "agent_step", "round": round_num})}\n\n'
                        if isinstance(tdelta, str) and tdelta:
                            emitted_any_delta = True
                            yield f'data: {json.dumps({"delta": tdelta})}\n\n'
                        if isinstance(th_delta, str) and th_delta:
                            yield f'data: {json.dumps({"delta": th_delta, "thinking": True})}\n\n'
                        if stype and stype not in ("user_input", "agent_response", "thinking"):
                            meta = _extract_agy_tool_meta(su)
                            step_id = meta["step_id"]
                            tool_name = meta["tool_name"]
                            if state == "ACTIVE":
                                saw_tool_in_round = True
                                if step_id:
                                    tool_names_by_step[step_id] = tool_name
                                payload: Dict[str, Any] = {
                                    "type": "tool_start",
                                    "tool": tool_name,
                                    "round": round_num,
                                }
                                if step_id:
                                    payload["step_id"] = step_id
                                if meta["command"]:
                                    payload["command"] = meta["command"]
                                yield f"data: {json.dumps(payload)}\n\n"
                            elif state == "DONE":
                                if step_id and step_id in tool_names_by_step:
                                    tool_name = tool_names_by_step.pop(step_id)
                                out_payload: Dict[str, Any] = {
                                    "type": "tool_output",
                                    "tool": tool_name,
                                    "summary": "done",
                                }
                                if step_id:
                                    out_payload["step_id"] = step_id
                                if meta["command"]:
                                    out_payload["command"] = meta["command"]
                                if meta["output"]:
                                    out_payload["output"] = meta["output"]
                                yield f"data: {json.dumps(out_payload)}\n\n"
                                for db_ev in _collect_new_session_doc_events(session_id, owner, known_doc_versions, active_doc_id=active_doc_id):
                                    yield f"data: {json.dumps(db_ev)}\n\n"
                    elif ev_type == "result":
                        saw_result = True
                        res_obj = ev.get("result") or {}
                        if isinstance(res_obj.get("usage"), dict):
                            usage_metrics = dict(res_obj["usage"])
                        resp_text = res_obj.get("response")
                        if not emitted_any_delta and isinstance(resp_text, str) and resp_text:
                            if saw_tool_in_round:
                                round_num += 1
                                saw_tool_in_round = False
                                yield f'data: {json.dumps({"type": "agent_step", "round": round_num})}\n\n'
                            emitted_any_delta = True
                            yield f'data: {json.dumps({"delta": resp_text})}\n\n'
                        break
                    elif ev_type == "error":
                        err_msg = (ev.get("error") or {}).get("message") or str(ev.get("message") or ev)
                        yield f'event: error\ndata: {json.dumps({"error": err_msg, "status": 502})}\n\n'

            # Cancel pending readers immediately so lingering MCP pipes never stall [DONE]
            if not stdout_task.done():
                stdout_task.cancel()
            if not doc_task.done():
                doc_task.cancel()
            else:
                try:
                    ev_tail = doc_task.result()
                    _mark_emitted_doc(ev_tail)
                    yield f"data: {json.dumps(ev_tail)}\n\n"
                except Exception:
                    pass
            while not doc_queue.empty():
                ev_q = doc_queue.get_nowait()
                _mark_emitted_doc(ev_q)
                yield f"data: {json.dumps(ev_q)}\n\n"
            for db_ev in _collect_new_session_doc_events(session_id, owner, known_doc_versions, active_doc_id=active_doc_id):
                yield f"data: {json.dumps(db_ev)}\n\n"

            if saw_result:
                try:
                    await asyncio.wait_for(proc.wait(), timeout=1.5)
                except asyncio.TimeoutError:
                    try:
                        proc.terminate()
                        await asyncio.wait_for(proc.wait(), timeout=1.0)
                    except Exception:
                        try:
                            proc.kill()
                        except Exception:
                            pass
            else:
                stderr_bytes = await proc.stderr.read()
                rc = await proc.wait()
                if rc != 0 and not emitted_any_delta:
                    err_txt = stderr_bytes.decode("utf-8", errors="replace").strip() or f"agy exited with code {rc}"
                    yield f'event: error\ndata: {json.dumps({"error": err_txt[:800], "status": 502})}\n\n'
                    return

            elapsed = round(time.time() - t_start, 2)
            metrics_payload = {
                "total_time": elapsed,
                "prompt_tokens": usage_metrics.get("input_tokens", 0),
                "tokens": usage_metrics.get("output_tokens", 0),
                "agy_conversation_id": recorded_conv_id,
            }
            yield f'data: {json.dumps({"type": "metrics", "data": metrics_payload})}\n\n'
            yield "data: [DONE]\n\n"
        except asyncio.CancelledError:
            if proc and proc.returncode is None:
                try:
                    proc.terminate()
                except Exception:
                    pass
            raise
        except Exception as exc:
            logger.error("Antigravity CLI chat stream failed: %s", exc, exc_info=True)
            yield f'event: error\ndata: {json.dumps({"error": str(exc), "status": 500})}\n\n'
        finally:
            if session_id:
                unregister_doc_event_queue(session_id, doc_queue)
            if proc and proc.returncode is None:
                try:
                    proc.kill()
                except Exception:
                    pass
