"""Antigravity CLI (agy) backend adapter and live Doc-Panel event bus.

Bridges Odysseus chat sessions to the locally authenticated `agy` CLI so
users can use Antigravity-authenticated models, track & resume conversations in
`agy`, and allow `agy` to read/write/edit OWS Document Panel and OWS Skills via
MCP.
"""

from __future__ import annotations

import asyncio
import atexit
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
OWS_AGY_APP_DATA_DIR = (os.environ.get("OWS_AGY_APP_DATA_DIR") or "ows-antigravity-cli").strip() or "ows-antigravity-cli"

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


def _stop_process_tree(proc: Any) -> None:
    """Terminate an ACP child process and its descendants without flashing a console window."""
    if proc is None or proc.returncode is not None:
        return
    pid = getattr(proc, "pid", None)
    if os.name == "nt" and pid:
        try:
            taskkill = os.path.join(
                os.environ.get("SystemRoot") or r"C:\Windows",
                "System32",
                "taskkill.exe",
            )
            subprocess.Popen(
                [taskkill, "/pid", str(pid), "/T", "/F"],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                **_no_window_kwargs(),
            )
            return
        except Exception:
            pass
    try:
        proc.terminate()
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


def _delete_isolated_agy_conversation_files(conversation_ids: List[str]) -> bool:
    """Remove OWS conversation files stored inside the isolated `--app-data-dir`."""
    if not OWS_AGY_APP_DATA_DIR or OWS_AGY_APP_DATA_DIR == "antigravity-cli":
        return False
    base = (Path.home() / ".gemini" / OWS_AGY_APP_DATA_DIR).resolve()
    if not base.is_dir():
        return False
    removed_any = False
    for cid in conversation_ids:
        if not _SAFE_CONV_ID_RE.match(cid):
            continue
        for sub in ("conversations", "annotations"):
            sdir = base / sub
            if not sdir.is_dir():
                continue
            for entry in sdir.glob(f"{cid}*"):
                try:
                    resolved = entry.resolve()
                    if not resolved.is_relative_to(sdir.resolve()):
                        continue
                    if entry.is_dir():
                        shutil.rmtree(entry, ignore_errors=True)
                    else:
                        entry.unlink(missing_ok=True)
                    removed_any = True
                except OSError:
                    pass
        brain_dir = (base / "brain" / cid).resolve()
        brain_root = (base / "brain").resolve()
        if brain_dir.is_relative_to(brain_root) and brain_dir.is_dir():
            shutil.rmtree(brain_dir, ignore_errors=True)
            removed_any = True
    # Best-effort remove summary rows from SQLite index inside isolated app-data-dir.
    db_file = base / "conversation_summaries.db"
    if db_file.is_file() and conversation_ids:
        try:
            import sqlite3
            conn = sqlite3.connect(str(db_file), timeout=3.0)
            try:
                cur = conn.cursor()
                tables = [r[0] for r in cur.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()]
                placeholders = ",".join("?" for _ in conversation_ids)
                for tbl in tables:
                    cols = [c[1] for c in cur.execute(f'PRAGMA table_info("{tbl}")').fetchall()]
                    id_col = next((c for c in ("conversation_id", "id", "cascade_id") if c in cols), None)
                    if id_col:
                        cur.execute(f'DELETE FROM "{tbl}" WHERE "{id_col}" IN ({placeholders})', conversation_ids)
                        if cur.rowcount > 0:
                            removed_any = True
                conn.commit()
            finally:
                conn.close()
        except Exception as exc:
            logger.debug("Could not clean isolated agy summary DB: %s", exc)
    return removed_any


def delete_agy_conversations(
    conversation_ids: List[Optional[str]],
    *,
    background: bool = True,
) -> bool:
    """Best-effort cleanup of saved `agy` CLI conversations in both isolated and default stores."""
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

    # Close any live persistent ACP session holding one of these conversations.
    _close_acp_clients_by_conversation_ids(cleaned)

    exe = find_agy_executable()

    def _run() -> bool:
        iso_ok = _delete_isolated_agy_conversation_files(cleaned)
        if not exe:
            logger.debug("Skipping default agy conversation cleanup: executable not found")
            return iso_ok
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
            if iso_ok and "not found" in err.lower():
                logger.info("Cleaned %d isolated agy conversation(s): %s", len(cleaned), ", ".join(cleaned))
                return True
            logger.warning("agy conversations clean failed (%s): %s", ", ".join(cleaned), err)
            return iso_ok
        except Exception as exc:
            logger.warning("agy conversations clean error (%s): %s", ", ".join(cleaned), exc)
            return iso_ok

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
    extra_instructions: Optional[str] = None,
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

    if extra_instructions and extra_instructions.strip():
        lines.append("")
        lines.append(extra_instructions.strip())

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


def _extract_acp_text(content: Any) -> str:
    """Extract plain text from an ACP message/thought/tool content payload."""
    if isinstance(content, str):
        return content
    if isinstance(content, dict):
        if isinstance(content.get("text"), str):
            return content["text"]
        inner = content.get("content")
        if isinstance(inner, dict) and isinstance(inner.get("text"), str):
            return inner["text"]
        if isinstance(inner, str):
            return inner
    if isinstance(content, list):
        parts: List[str] = []
        for item in content:
            txt = _extract_acp_text(item)
            if txt:
                parts.append(txt)
        return "".join(parts)
    return ""


def _extract_acp_tool_meta(update: Dict[str, Any]) -> Dict[str, str]:
    """Normalize an ACP `tool_call` / `tool_call_update` payload into OWS tool metadata."""
    step_id = str(update.get("toolCallId") or update.get("tool_call_id") or "")
    raw_name = str(update.get("name") or update.get("title") or update.get("kind") or "tool")
    params = update.get("args")
    if not isinstance(params, dict):
        params = update.get("rawInput") if isinstance(update.get("rawInput"), dict) else {}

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
        path_val = (
            params.get("Path")
            or params.get("AbsolutePath")
            or params.get("TargetFile")
            or params.get("CommandLine")
        )
        if path_val:
            command = str(path_val).strip('"')
        else:
            command = json.dumps(params, ensure_ascii=False)
    elif isinstance(update.get("title"), str) and update.get("title") != raw_name:
        command = update["title"].strip()

    if len(command) > 220:
        command = command[:217] + "..."

    output = ""
    raw_out = update.get("rawOutput")
    if isinstance(raw_out, dict) and isinstance(raw_out.get("output"), str):
        output = raw_out["output"].strip()
    elif isinstance(raw_out, str) and raw_out.strip():
        output = raw_out.strip()
    else:
        extracted = _extract_acp_text(update.get("content"))
        if extracted.strip():
            output = extracted.strip()
    if len(output) > 1200:
        output = output[:1197] + "..."

    return {
        "step_id": step_id,
        "tool_name": display_name,
        "command": command,
        "output": output,
    }


def _choose_acp_permission_response(params: Dict[str, Any], *, plan_mode: bool) -> Dict[str, Any]:
    """Respond to an ACP `session/request_permission` request."""
    options = params.get("options") if isinstance(params.get("options"), list) else []
    if plan_mode:
        for opt in options:
            if isinstance(opt, dict) and opt.get("kind") in ("reject_once", "reject_always"):
                return {"outcome": {"outcome": "selected", "optionId": opt.get("optionId")}}
        return {"outcome": {"outcome": "cancelled"}}
    for preferred in ("allow_once", "allow_always"):
        for opt in options:
            if isinstance(opt, dict) and opt.get("kind") == preferred and opt.get("optionId"):
                return {"outcome": {"outcome": "selected", "optionId": opt["optionId"]}}
    if options and isinstance(options[0], dict) and options[0].get("optionId"):
        return {"outcome": {"outcome": "selected", "optionId": options[0]["optionId"]}}
    return {"outcome": {"outcome": "cancelled"}}


def _normalize_acp_usage(usage: Any) -> Dict[str, int]:
    """Map ACP camelCase (or snake_case) usage counters to OWS metric fields."""
    if not isinstance(usage, dict):
        return {"input_tokens": 0, "output_tokens": 0}
    in_tok = usage.get("inputTokens")
    if in_tok is None:
        in_tok = usage.get("input_tokens") or 0
    out_tok = usage.get("outputTokens")
    if out_tok is None:
        out_tok = usage.get("output_tokens") or 0
    try:
        in_val = int(in_tok)
    except (TypeError, ValueError):
        in_val = 0
    try:
        out_val = int(out_tok)
    except (TypeError, ValueError):
        out_val = 0
    return {"input_tokens": in_val, "output_tokens": out_val}


class _AgyAcpClient:
    """Persistent JSON-RPC/NDJSON ACP client backed by `agy acp --stdio`."""

    def __init__(self, *, exe: str, cwd: str, workspace: Optional[str] = None):
        self.exe = exe
        self.cwd = cwd
        self.workspace = workspace or None
        self.loop = asyncio.get_running_loop()
        self.proc: Optional[Any] = None
        self._reader_task: Optional[asyncio.Task] = None
        self._next_id = 1
        self._pending: Dict[int, asyncio.Future] = {}
        self._turn_queue: Optional[asyncio.Queue] = None
        self._write_lock = asyncio.Lock()
        self.replaying = False
        self.closed = False
        self.stderr_tail = ""
        self._stderr_task: Optional[asyncio.Task] = None

        self.acp_session_id: Optional[str] = None
        self.resumed = False
        self.current_model: Optional[str] = None
        self.current_mode: Optional[str] = None
        self.available_modes: List[str] = []
        self.agent_capabilities: Dict[str, Any] = {}
        self.active_plan_mode = False

    def is_alive(self) -> bool:
        return (
            not self.closed
            and self.proc is not None
            and self.proc.returncode is None
            and not self.loop.is_closed()
        )

    async def start(self, *, resume_id: Optional[str] = None) -> None:
        cmd: List[str] = [self.exe, "acp", "--stdio"]
        if OWS_AGY_APP_DATA_DIR:
            cmd.extend(["--app-data-dir", OWS_AGY_APP_DATA_DIR])
        cmd.append("--dangerously-skip-permissions")
        if self.workspace:
            cmd.extend(["--add-dir", self.workspace])

        self.proc = await asyncio.create_subprocess_exec(
            *cmd,
            cwd=self.cwd if os.path.isdir(self.cwd) else None,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            limit=4 * 1024 * 1024,
            **_no_window_kwargs(),
        )
        self._reader_task = asyncio.create_task(self._read_stdout_loop())
        self._stderr_task = asyncio.create_task(self._read_stderr_loop())

        init_res = await self.request(
            "initialize",
            {
                "protocolVersion": 1,
                "clientCapabilities": {},
                "clientInfo": {"name": "ows", "version": "1.0.0"},
            },
            timeout=20.0,
        )
        self.agent_capabilities = (
            init_res.get("agentCapabilities")
            if isinstance(init_res, dict) and isinstance(init_res.get("agentCapabilities"), dict)
            else {}
        )

        params: Dict[str, Any] = {"cwd": self.cwd, "mcpServers": []}
        session_res: Optional[Dict[str, Any]] = None
        sess_caps = (
            self.agent_capabilities.get("sessionCapabilities")
            if isinstance(self.agent_capabilities.get("sessionCapabilities"), dict)
            else {}
        )

        if resume_id:
            if isinstance(sess_caps.get("resume"), dict) or sess_caps.get("resume"):
                try:
                    res = await self.request(
                        "session/resume",
                        {**params, "sessionId": resume_id},
                        timeout=20.0,
                    )
                    if isinstance(res, dict):
                        session_res = {**res, "sessionId": res.get("sessionId") or resume_id}
                        self.resumed = True
                except Exception as exc:
                    logger.debug("ACP session/resume failed for %s: %s", resume_id, exc)
            elif self.agent_capabilities.get("loadSession"):
                self.replaying = True
                try:
                    res = await self.request(
                        "session/load",
                        {**params, "sessionId": resume_id},
                        timeout=20.0,
                    )
                    if isinstance(res, dict):
                        session_res = {**res, "sessionId": res.get("sessionId") or resume_id}
                        self.resumed = True
                except Exception as exc:
                    logger.debug("ACP session/load failed for %s: %s", resume_id, exc)
                finally:
                    self.replaying = False

        if session_res is None:
            res = await self.request("session/new", params, timeout=20.0)
            if not isinstance(res, dict) or not res.get("sessionId"):
                raise RuntimeError("ACP session/new did not return a sessionId.")
            session_res = res
            self.resumed = False

        self.acp_session_id = str(session_res["sessionId"])
        models_obj = session_res.get("models") if isinstance(session_res.get("models"), dict) else {}
        if models_obj.get("currentModelId"):
            self.current_model = str(models_obj["currentModelId"])
        modes_obj = session_res.get("modes") if isinstance(session_res.get("modes"), dict) else {}
        if modes_obj.get("currentModeId"):
            self.current_mode = str(modes_obj["currentModeId"])
        avail_modes = modes_obj.get("availableModes")
        if isinstance(avail_modes, list):
            self.available_modes = [str(m.get("id")) for m in avail_modes if isinstance(m, dict) and m.get("id")]

    async def _send_json(self, payload: Dict[str, Any]) -> None:
        if self.closed or self.proc is None or self.proc.stdin is None:
            raise RuntimeError("ACP process is closed.")
        data = (json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8")
        async with self._write_lock:
            self.proc.stdin.write(data)
            await self.proc.stdin.drain()

    async def request(self, method: str, params: Dict[str, Any], *, timeout: Optional[float] = None) -> Any:
        req_id = self._next_id
        self._next_id += 1
        fut = self.loop.create_future()
        self._pending[req_id] = fut
        try:
            await self._send_json({"jsonrpc": "2.0", "id": req_id, "method": method, "params": params})
            if timeout is not None:
                return await asyncio.wait_for(fut, timeout=timeout)
            return await fut
        except Exception:
            self._pending.pop(req_id, None)
            raise

    async def notify(self, method: str, params: Dict[str, Any]) -> None:
        await self._send_json({"jsonrpc": "2.0", "method": method, "params": params})

    async def _read_stderr_loop(self) -> None:
        if self.proc is None or self.proc.stderr is None:
            return
        try:
            while True:
                chunk = await self.proc.stderr.read(4096)
                if not chunk:
                    break
                self.stderr_tail = (self.stderr_tail + chunk.decode("utf-8", errors="replace"))[-8000:]
        except asyncio.CancelledError:
            pass
        except Exception:
            pass

    async def _read_stdout_loop(self) -> None:
        if self.proc is None or self.proc.stdout is None:
            return
        try:
            while True:
                raw_line = await self.proc.stdout.readline()
                if not raw_line:
                    break
                line = raw_line.decode("utf-8", errors="replace").strip()
                if not line or not line.startswith("{"):
                    continue
                try:
                    msg = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if not isinstance(msg, dict):
                    continue

                if "method" in msg and "id" in msg and msg["id"] is not None:
                    # Server -> client JSON-RPC request
                    asyncio.create_task(self._handle_server_request(msg))
                elif "method" in msg:
                    # Server -> client notification
                    if msg.get("method") == "session/update" and not self.replaying:
                        params = msg.get("params") if isinstance(msg.get("params"), dict) else {}
                        update = params.get("update")
                        if isinstance(update, dict) and self._turn_queue is not None:
                            self._turn_queue.put_nowait(update)
                elif "id" in msg and msg["id"] in self._pending:
                    fut = self._pending.pop(msg["id"])
                    if not fut.done():
                        if "error" in msg and msg["error"] is not None:
                            err_obj = msg["error"]
                            err_msg = err_obj.get("message") if isinstance(err_obj, dict) else str(err_obj)
                            fut.set_exception(RuntimeError(err_msg or "ACP request failed"))
                        else:
                            fut.set_result(msg.get("result"))
        except asyncio.CancelledError:
            pass
        except Exception as exc:
            logger.debug("ACP stdout reader error: %s", exc)
        finally:
            self._fail_pending("ACP connection closed.")

    async def _handle_server_request(self, msg: Dict[str, Any]) -> None:
        req_id = msg.get("id")
        method = msg.get("method")
        params = msg.get("params") if isinstance(msg.get("params"), dict) else {}
        try:
            if method == "session/request_permission":
                result = _choose_acp_permission_response(params, plan_mode=self.active_plan_mode)
                await self._send_json({"jsonrpc": "2.0", "id": req_id, "result": result})
            else:
                await self._send_json({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32601, "message": f"Method not supported: {method}"},
                })
        except Exception:
            pass

    def _fail_pending(self, reason: str) -> None:
        detail = self.stderr_tail.strip()
        full_msg = f"{reason} {detail[:400]}".strip() if detail else reason
        for req_id, fut in list(self._pending.items()):
            self._pending.pop(req_id, None)
            if not fut.done():
                fut.set_exception(RuntimeError(full_msg))
        if self._turn_queue is not None:
            self._turn_queue.put_nowait(None)

    async def ensure_model_and_mode(self, *, model: str, plan_mode: bool) -> None:
        if not self.acp_session_id:
            return
        clean_model = (model or "").strip()
        if clean_model and clean_model != self.current_model:
            try:
                await self.request(
                    "session/set_model",
                    {"sessionId": self.acp_session_id, "modelId": clean_model},
                    timeout=10.0,
                )
                self.current_model = clean_model
            except Exception as exc:
                logger.warning("ACP session/set_model(%s) failed: %s", clean_model, exc)

        self.active_plan_mode = bool(plan_mode)
        desired_mode = "plan" if plan_mode else "default"
        if self.available_modes and desired_mode not in self.available_modes:
            desired_mode = self.current_mode or self.available_modes[0]
        if desired_mode and desired_mode != self.current_mode:
            try:
                await self.request(
                    "session/set_mode",
                    {"sessionId": self.acp_session_id, "modeId": desired_mode},
                    timeout=10.0,
                )
                self.current_mode = desired_mode
            except Exception as exc:
                logger.warning("ACP session/set_mode(%s) failed: %s", desired_mode, exc)

    async def cancel(self) -> None:
        if self.acp_session_id and self.is_alive():
            try:
                await self.notify("session/cancel", {"sessionId": self.acp_session_id})
            except Exception:
                pass

    async def close(self) -> None:
        if self.closed:
            return
        self.closed = True
        proc = self.proc
        self.proc = None
        if self._reader_task and not self._reader_task.done():
            self._reader_task.cancel()
        if self._stderr_task and not self._stderr_task.done():
            self._stderr_task.cancel()
        self._fail_pending("ACP client closed.")
        _stop_process_tree(proc)

    def close_sync(self) -> None:
        if self.closed:
            return
        self.closed = True
        proc = self.proc
        self.proc = None
        _stop_process_tree(proc)


_ACP_CLIENTS_LOCK = threading.Lock()
_ACP_CLIENTS: Dict[str, _AgyAcpClient] = {}


def _close_acp_clients_by_conversation_ids(conv_ids: List[str]) -> None:
    targets = set(conv_ids)
    to_close: List[_AgyAcpClient] = []
    with _ACP_CLIENTS_LOCK:
        for sid, client in list(_ACP_CLIENTS.items()):
            if client.acp_session_id in targets:
                _ACP_CLIENTS.pop(sid, None)
                to_close.append(client)
    for client in to_close:
        client.close_sync()


def close_all_agy_sessions() -> None:
    """Stop every live persistent `agy acp` process (called on app exit)."""
    with _ACP_CLIENTS_LOCK:
        clients = list(_ACP_CLIENTS.values())
        _ACP_CLIENTS.clear()
    for client in clients:
        client.close_sync()


async def close_agy_session(session_id: str) -> None:
    """Close the persistent ACP process for a specific OWS session, if any."""
    with _ACP_CLIENTS_LOCK:
        client = _ACP_CLIENTS.pop(session_id, None)
    if client is not None:
        await client.close()


atexit.register(close_all_agy_sessions)


async def _get_or_create_acp_client(
    *,
    session_id: Optional[str],
    exe: str,
    cwd: str,
    workspace: Optional[str],
    resume_id: Optional[str],
) -> tuple[_AgyAcpClient, bool]:
    """Return `(client, is_persistent)` for an OWS chat session."""
    loop = asyncio.get_running_loop()
    if session_id:
        stale: Optional[_AgyAcpClient] = None
        with _ACP_CLIENTS_LOCK:
            existing = _ACP_CLIENTS.get(session_id)
            if existing is not None:
                same_target = (
                    existing.is_alive()
                    and existing.loop is loop
                    and existing.exe == exe
                    and existing.workspace == (workspace or None)
                    and (not resume_id or existing.acp_session_id == resume_id)
                )
                if same_target:
                    return existing, True
                stale = _ACP_CLIENTS.pop(session_id, None)
        if stale is not None:
            await stale.close()

    client = _AgyAcpClient(exe=exe, cwd=cwd, workspace=workspace)
    await client.start(resume_id=resume_id)
    if session_id:
        with _ACP_CLIENTS_LOCK:
            prev = _ACP_CLIENTS.get(session_id)
            _ACP_CLIENTS[session_id] = client
        if prev is not None and prev is not client:
            await prev.close()
        return client, True
    return client, False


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
    extra_instructions: Optional[str] = None,
) -> AsyncGenerator[str, None]:
    """Run a chat turn over persistent `agy acp --stdio` and translate ACP updates + live doc events into OWS SSE."""
    from core.database import get_session_agy_conversation_id, set_session_agy_conversation_id

    exe = find_agy_executable()
    if not exe:
        yield f'event: error\ndata: {json.dumps({"error": "Antigravity CLI (`agy`) tidak ditemukan di PATH maupun folder instalasi default. Pastikan `agy` sudah terinstal lalu restart OWS atau set `AGY_PATH`.", "status": 503})}\n\n'
        return

    lock = _session_lock_for(session_id or "_anon")
    async with lock:
        existing_conv_id = get_session_agy_conversation_id(session_id) if session_id else None
        cwd = workspace if (workspace and os.path.isdir(workspace)) else str(get_app_root())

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

        client: Optional[_AgyAcpClient] = None
        is_persistent = False
        prompt_task: Optional[asyncio.Task] = None
        update_task: Optional[asyncio.Task] = None
        doc_task: Optional[asyncio.Task] = None
        emitted_any_delta = False
        recorded_conv_id = existing_conv_id
        usage_metrics: Dict[str, int] = {"input_tokens": 0, "output_tokens": 0}
        round_num = 1
        saw_tool_in_round = False
        tool_names_by_step: Dict[str, str] = {}
        started_tools: set[str] = set()
        t_start = time.time()

        try:
            client, is_persistent = await _get_or_create_acp_client(
                session_id=session_id,
                exe=exe,
                cwd=cwd,
                workspace=workspace,
                resume_id=existing_conv_id,
            )
            acp_sid = client.acp_session_id
            if acp_sid and acp_sid != recorded_conv_id:
                recorded_conv_id = acp_sid
                if session_id:
                    set_session_agy_conversation_id(session_id, recorded_conv_id)
                yield f'data: {json.dumps({"type": "agy_session", "conversation_id": recorded_conv_id})}\n\n'
            elif acp_sid and existing_conv_id and not client.resumed:
                # Resumed id was gone on agy side; persist new session id
                recorded_conv_id = acp_sid
                if session_id:
                    set_session_agy_conversation_id(session_id, recorded_conv_id)
                yield f'data: {json.dumps({"type": "agy_session", "conversation_id": recorded_conv_id})}\n\n'

            await client.ensure_model_and_mode(model=model, plan_mode=plan_mode)

            prompt = _build_agy_prompt(
                messages,
                session_id=session_id,
                owner=owner,
                active_document=active_document,
                workspace=workspace,
                uploaded_files=uploaded_files,
                is_resume=bool(client.resumed),
                chat_mode=chat_mode,
                plan_mode=plan_mode,
                extra_instructions=extra_instructions,
            )
            # Subsequent turns on the same live ACP session are continuations.
            client.resumed = True

            turn_queue: asyncio.Queue = asyncio.Queue()
            client._turn_queue = turn_queue

            prompt_task = asyncio.create_task(
                client.request(
                    "session/prompt",
                    {
                        "sessionId": acp_sid,
                        "prompt": [{"type": "text", "text": prompt}],
                    },
                )
            )
            update_task = asyncio.create_task(turn_queue.get())
            doc_task = asyncio.create_task(doc_queue.get())

            def _format_update_events(update: Dict[str, Any]) -> List[Dict[str, Any]]:
                nonlocal emitted_any_delta, round_num, saw_tool_in_round
                out: List[Dict[str, Any]] = []
                kind = update.get("sessionUpdate")
                if kind == "agent_message_chunk":
                    text = _extract_acp_text(update.get("content"))
                    if text:
                        if saw_tool_in_round:
                            round_num += 1
                            saw_tool_in_round = False
                            out.append({"type": "agent_step", "round": round_num})
                        emitted_any_delta = True
                        out.append({"delta": text})
                elif kind == "agent_thought_chunk":
                    text = _extract_acp_text(update.get("content"))
                    if text:
                        if saw_tool_in_round:
                            round_num += 1
                            saw_tool_in_round = False
                            out.append({"type": "agent_step", "round": round_num})
                        out.append({"delta": text, "thinking": True})
                elif kind in ("tool_call", "tool_call_update"):
                    meta = _extract_acp_tool_meta(update)
                    step_id = meta["step_id"]
                    tool_name = meta["tool_name"]
                    status = str(update.get("status") or "").lower()
                    if status in ("completed", "failed", "cancelled"):
                        if step_id and step_id in tool_names_by_step:
                            tool_name = tool_names_by_step.pop(step_id)
                        started_tools.discard(step_id)
                        out_payload: Dict[str, Any] = {
                            "type": "tool_output",
                            "tool": tool_name,
                            "summary": "done" if status == "completed" else status,
                        }
                        if step_id:
                            out_payload["step_id"] = step_id
                        if meta["command"]:
                            out_payload["command"] = meta["command"]
                        if meta["output"]:
                            out_payload["output"] = meta["output"]
                        out.append(out_payload)
                        out.extend(
                            _collect_new_session_doc_events(
                                session_id,
                                owner,
                                known_doc_versions,
                                active_doc_id=active_doc_id,
                            )
                        )
                    elif kind == "tool_call" or (step_id and step_id not in started_tools and status in ("in_progress", "pending", "")):
                        saw_tool_in_round = True
                        if step_id:
                            started_tools.add(step_id)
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
                        out.append(payload)
                return out

            while True:
                wait_set = {doc_task, update_task}
                if not prompt_task.done():
                    wait_set.add(prompt_task)
                done, _ = await asyncio.wait(wait_set, return_when=asyncio.FIRST_COMPLETED)

                if doc_task in done:
                    doc_ev = doc_task.result()
                    _mark_emitted_doc(doc_ev)
                    yield f"data: {json.dumps(doc_ev)}\n\n"
                    doc_task = asyncio.create_task(doc_queue.get())

                if update_task in done:
                    upd = update_task.result()
                    if upd is None:
                        break
                    for ev_out in _format_update_events(upd):
                        yield f"data: {json.dumps(ev_out)}\n\n"
                    update_task = asyncio.create_task(turn_queue.get())

                if prompt_task in done:
                    # Drain any updates already queued before the prompt response landed.
                    while not turn_queue.empty():
                        upd = turn_queue.get_nowait()
                        if upd is None:
                            break
                        for ev_out in _format_update_events(upd):
                            yield f"data: {json.dumps(ev_out)}\n\n"
                    break

            prompt_res = await prompt_task
            if isinstance(prompt_res, dict):
                usage_metrics = _normalize_acp_usage(prompt_res.get("usage"))
                resp_text = prompt_res.get("response")
                if not emitted_any_delta and isinstance(resp_text, str) and resp_text:
                    if saw_tool_in_round:
                        round_num += 1
                        saw_tool_in_round = False
                        yield f'data: {json.dumps({"type": "agent_step", "round": round_num})}\n\n'
                    emitted_any_delta = True
                    yield f'data: {json.dumps({"delta": resp_text})}\n\n'

            # Cancel pending readers immediately so lingering queues never stall [DONE].
            if update_task and not update_task.done():
                update_task.cancel()
            if doc_task and not doc_task.done():
                doc_task.cancel()
            elif doc_task:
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
            if client is not None and client.is_alive():
                await client.cancel()
                if prompt_task and not prompt_task.done():
                    try:
                        await asyncio.wait_for(asyncio.shield(prompt_task), timeout=1.5)
                    except Exception:
                        await client.close()
                        if session_id:
                            with _ACP_CLIENTS_LOCK:
                                if _ACP_CLIENTS.get(session_id) is client:
                                    _ACP_CLIENTS.pop(session_id, None)
            raise
        except Exception as exc:
            logger.error("Antigravity ACP chat stream failed: %s", exc, exc_info=True)
            if client is not None:
                await client.close()
                if session_id:
                    with _ACP_CLIENTS_LOCK:
                        if _ACP_CLIENTS.get(session_id) is client:
                            _ACP_CLIENTS.pop(session_id, None)
            yield f'event: error\ndata: {json.dumps({"error": str(exc), "status": 502 if emitted_any_delta is False else 500})}\n\n'
        finally:
            if update_task and not update_task.done():
                update_task.cancel()
            if doc_task and not doc_task.done():
                doc_task.cancel()
            if prompt_task and not prompt_task.done():
                prompt_task.cancel()
            if client is not None:
                client._turn_queue = None
                if not is_persistent:
                    await client.close()
            if session_id:
                unregister_doc_event_queue(session_id, doc_queue)
