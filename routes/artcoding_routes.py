"""ArtCoding routes: dedicated MCP art studio (VectorCraft / EffectCraft) backed by `agy acp`."""

from __future__ import annotations

import asyncio
import io
import json
import logging
import mimetypes
import os
import re
import shutil
import subprocess
import time
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Body, HTTPException, Request
from fastapi.responses import Response, StreamingResponse

from src import antigravity_cli
from src.artcoding_csv import (
    ADOBE_CATEGORIES,
    ARTCODING_PRESETS,
    ASSET_EXTS,
    DEFAULT_METADATA,
    DEFAULT_SETTINGS,
    EXPORTABLE_MEDIA_EXTS,
    PREVIEWABLE_EXTS,
    RESOLUTION_PRESETS,
    SHUTTERSTOCK_CATEGORIES,
    SOURCE_PROJECT_EXTS,
    audit_csv_files_on_dir,
    audit_project_csv_rows,
    build_adobe_csv,
    build_settings_prompt_block,
    build_shutterstock_csv,
    build_vecteezy_csv,
    inspect_asset,
    normalize_metadata,
    normalize_settings,
    sanitize_metadata_for_csv,
    sanitize_svg_file,
    sync_csv_files_to_dir,
    validate_csv_metadata,
)
from src.auth_helpers import effective_user, require_authenticated_request
from src.constants import DATA_DIR
from src.endpoint_resolver import _endpoint_enabled_models, resolve_endpoint_by_id

logger = logging.getLogger(__name__)

_SAFE_ID_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$")


def _default_artcoding_root() -> Path:
    env_override = (os.environ.get("ARTCODING_ROOT") or "").strip()
    if env_override:
        return Path(env_override)
    if os.name == "nt":
        return Path(r"C:\Users\gugum\Project\ArtCoding")
    return Path(DATA_DIR) / "artcoding"


_ARTCODING_ROOT = _default_artcoding_root()
_AGY_STATUS_CACHE: Dict[str, Any] = {"ts": 0.0, "data": None}
_AGY_CACHE_TTL = 30.0


def _get_agy_status_cached(force: bool = False) -> Dict[str, Any]:
    now = time.time()
    cached = _AGY_STATUS_CACHE.get("data")
    if not force and isinstance(cached, dict) and (now - float(_AGY_STATUS_CACHE.get("ts") or 0)) < _AGY_CACHE_TTL:
        return cached
    data = antigravity_cli.check_cli_status(timeout=6.0)
    _AGY_STATUS_CACHE["ts"] = now
    _AGY_STATUS_CACHE["data"] = data
    return data


def _detect_art_cli_hints() -> str:
    hints: List[str] = []
    vc = Path(r"C:\Program Files\ArtCraft\VectorCraft\vectorcraft-cli.exe")
    ec = Path(r"C:\Program Files\ArtCraft\EffectCraft\effectcraft-cli.exe")
    if vc.exists():
        hints.append(f"VectorCraft CLI: `{vc}`")
    if ec.exists():
        hints.append(f"EffectCraft CLI: `{ec}`")
    return "\n".join(hints)


def _list_available_agents(owner: Optional[str], *, force_agy: bool = False) -> tuple[List[Dict[str, Any]], Dict[str, Any]]:
    cli = _get_agy_status_cached(force=force_agy)
    agents: List[Dict[str, Any]] = [
        {
            "id": "agy",
            "name": "Antigravity CLI (MCP Native)",
            "kind": "agy",
            "available": bool(cli.get("installed") and cli.get("authenticated")),
            "installed": bool(cli.get("installed")),
            "authenticated": bool(cli.get("authenticated")),
            "models": cli.get("models") or [],
            "error": cli.get("error"),
        }
    ]
    try:
        from core.database import ModelEndpoint, SessionLocal
        db = SessionLocal()
        try:
            q = db.query(ModelEndpoint).filter(ModelEndpoint.is_enabled == True)
            if owner:
                from src.auth_helpers import owner_filter
                q = owner_filter(q, ModelEndpoint, owner)
            for ep in q.all():
                base_url = str(getattr(ep, "base_url", "") or "").strip()
                if not base_url or base_url.lower().startswith("agy://"):
                    continue
                if getattr(ep, "model_type", "llm") not in ("llm", None, ""):
                    continue
                models = [{"id": str(m), "label": str(m)} for m in _endpoint_enabled_models(ep)]
                if not models:
                    continue
                agents.append({
                    "id": f"ep:{ep.id}",
                    "name": f"{ep.name or base_url} (OWS Agent)",
                    "kind": "endpoint",
                    "available": True,
                    "installed": True,
                    "authenticated": True,
                    "models": models,
                    "error": None,
                })
        finally:
            db.close()
    except Exception as exc:
        logger.debug("Could not list OWS endpoints for ArtCoding: %s", exc)
    return agents, cli


def _default_agent_id(agents: List[Dict[str, Any]]) -> str:
    for a in agents:
        if a.get("available"):
            return str(a["id"])
    return "agy"

mimetypes.add_type("image/svg+xml", ".svg")
mimetypes.add_type("video/mp4", ".mp4")
mimetypes.add_type("video/webm", ".webm")
mimetypes.add_type("video/quicktime", ".mov")


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _art_root() -> Path:
    _ARTCODING_ROOT.mkdir(parents=True, exist_ok=True)
    return _ARTCODING_ROOT.resolve()


def _validate_project_id(project_id: str) -> str:
    pid = (project_id or "").strip()
    if not _SAFE_ID_RE.match(pid):
        raise HTTPException(400, "Invalid project id.")
    return pid


def _project_dir(project_id: str) -> Path:
    pid = _validate_project_id(project_id)
    root = _art_root()
    pdir = (root / pid).resolve()
    if not pdir.is_relative_to(root):
        raise HTTPException(400, "Invalid project path.")
    return pdir


def _project_output_dir(project_id: str) -> Path:
    pdir = _project_dir(project_id)
    out = (pdir / "output").resolve()
    if not out.is_relative_to(pdir):
        raise HTTPException(400, "Invalid output path.")
    return out


def _project_json_path(project_id: str) -> Path:
    return _project_dir(project_id) / "project.json"


def _load_project(project_id: str, owner: Optional[str]) -> Dict[str, Any]:
    meta_path = _project_json_path(project_id)
    if not meta_path.is_file():
        raise HTTPException(404, "ArtCoding project not found.")
    try:
        data = json.loads(meta_path.read_text(encoding="utf-8"))
    except Exception as exc:
        raise HTTPException(500, f"Could not read project metadata: {exc}") from exc
    proj_owner = data.get("owner")
    if owner and proj_owner and proj_owner != owner:
        raise HTTPException(403, "Forbidden.")
    data["settings"] = normalize_settings(data.get("settings"))
    data["metadata"] = normalize_metadata(data.get("metadata"))
    data.setdefault("messages", [])
    return data


def _save_project(data: Dict[str, Any]) -> Dict[str, Any]:
    pid = _validate_project_id(str(data.get("id") or ""))
    pdir = _project_dir(pid)
    pdir.mkdir(parents=True, exist_ok=True)
    _project_output_dir(pid).mkdir(parents=True, exist_ok=True)
    data["updated_at"] = _now_iso()
    tmp = pdir / "project.json.tmp"
    target = pdir / "project.json"
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(target)
    return data


def _safe_asset_path(project_id: str, filename: str) -> Path:
    out_dir = _project_output_dir(project_id)
    if not filename or filename in (".", "..") or "/" in filename or "\\" in filename:
        raise HTTPException(400, "Invalid filename.")
    if Path(filename).name != filename:
        raise HTTPException(400, "Invalid filename.")
    target = (out_dir / filename).resolve()
    if not target.is_relative_to(out_dir):
        raise HTTPException(400, "Invalid filename.")
    return target


def _snapshot_output_dir(out_dir: Path) -> Dict[str, tuple[int, float]]:
    snap: Dict[str, tuple[int, float]] = {}
    if not out_dir.is_dir():
        return snap
    for entry in out_dir.iterdir():
        if not entry.is_file():
            continue
        if entry.suffix.lower() not in ASSET_EXTS:
            continue
        try:
            st = entry.stat()
            snap[entry.name] = (st.st_size, st.st_mtime)
        except OSError:
            continue
    return snap


def _sync_project_csvs(project_id: str, proj: Dict[str, Any]) -> List[str]:
    out_dir = _project_output_dir(project_id)
    if not out_dir.is_dir():
        return []
    media_files = [
        f for f in sorted(out_dir.iterdir(), key=lambda p: p.name)
        if f.is_file() and f.suffix.lower() in EXPORTABLE_MEDIA_EXTS
    ]
    rows = [(f.name, proj["metadata"]) for f in media_files]
    return sync_csv_files_to_dir(out_dir, rows, proj["settings"])


def _build_csv_report(project_id: str, proj: Dict[str, Any], metadata_override: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    out_dir = _project_output_dir(project_id)
    meta = metadata_override if isinstance(metadata_override, dict) else proj["metadata"]
    rows: List[tuple[str, Dict[str, Any]]] = []
    if out_dir.is_dir():
        media_files = [
            f for f in sorted(out_dir.iterdir(), key=lambda p: p.name)
            if f.is_file() and f.suffix.lower() in EXPORTABLE_MEDIA_EXTS
        ]
        rows = [(f.name, meta) for f in media_files]
    report = audit_project_csv_rows(rows, proj["settings"]["csv_platforms"])
    report["csv_files"] = audit_csv_files_on_dir(out_dir, proj["settings"]) if out_dir.is_dir() else []
    return report


def _list_assets(project_id: str, settings: Dict[str, Any]) -> List[Dict[str, Any]]:
    out_dir = _project_output_dir(project_id)
    if not out_dir.is_dir():
        return []
    assets: List[Dict[str, Any]] = []
    for entry in out_dir.iterdir():
        if not entry.is_file() or entry.suffix.lower() not in ASSET_EXTS:
            continue
        try:
            assets.append(inspect_asset(entry, settings))
        except Exception:
            continue
    assets.sort(key=lambda a: a.get("mtime", 0), reverse=True)
    return assets


def _range_response(path: Path, media_type: str, range_header: Optional[str]) -> Response:
    file_size = path.stat().st_size
    base_headers = {
        "Accept-Ranges": "bytes",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
    }
    if not range_header or not range_header.startswith("bytes="):
        return Response(
            content=path.read_bytes(),
            media_type=media_type,
            headers={**base_headers, "Content-Length": str(file_size)},
        )

    spec = range_header[6:].split(",", 1)[0].strip()
    if "-" not in spec:
        raise HTTPException(416, "Invalid Range header.")
    start_s, end_s = spec.split("-", 1)
    try:
        if start_s == "":
            length = int(end_s)
            start = max(0, file_size - length)
            end = file_size - 1
        else:
            start = int(start_s)
            end = int(end_s) if end_s else file_size - 1
    except ValueError as exc:
        raise HTTPException(416, "Invalid Range header.") from exc

    if start >= file_size or end < start:
        return Response(
            status_code=416,
            headers={**base_headers, "Content-Range": f"bytes */{file_size}"},
        )
    end = min(end, file_size - 1)
    length = end - start + 1
    with path.open("rb") as fh:
        fh.seek(start)
        chunk = fh.read(length)
    return Response(
        content=chunk,
        status_code=206,
        media_type=media_type,
        headers={
            **base_headers,
            "Content-Range": f"bytes {start}-{end}/{file_size}",
            "Content-Length": str(len(chunk)),
        },
    )


def _extract_json_object(text: str) -> Optional[Dict[str, Any]]:
    raw = (text or "").strip()
    if not raw:
        return None
    fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", raw, re.DOTALL | re.IGNORECASE)
    if fenced:
        try:
            obj = json.loads(fenced.group(1))
            if isinstance(obj, dict):
                return obj
        except json.JSONDecodeError:
            pass
    start = raw.find("{")
    end = raw.rfind("}")
    if start >= 0 and end > start:
        try:
            obj = json.loads(raw[start : end + 1])
            if isinstance(obj, dict):
                return obj
        except json.JSONDecodeError:
            pass
    return None


def create_artcoding_routes() -> APIRouter:
    router = APIRouter(prefix="/api/artcoding", tags=["artcoding"])

    @router.get("/config")
    def get_artcoding_config(request: Request, refresh: bool = False):
        require_authenticated_request(request)
        owner = effective_user(request)
        agents, cli = _list_available_agents(owner, force_agy=bool(refresh))
        return {
            "presets": ARTCODING_PRESETS,
            "resolution_presets": RESOLUTION_PRESETS,
            "adobe_categories": ADOBE_CATEGORIES,
            "shutterstock_categories": SHUTTERSTOCK_CATEGORIES,
            "default_settings": DEFAULT_SETTINGS,
            "default_metadata": DEFAULT_METADATA,
            "agents": agents,
            "default_agent_id": _default_agent_id(agents),
            "agy": {
                "installed": cli.get("installed", False),
                "authenticated": cli.get("authenticated", False),
                "models": cli.get("models", []),
                "mcp_servers": cli.get("mcp_servers", []),
                "error": cli.get("error"),
            },
        }

    @router.get("/projects")
    def list_projects(request: Request):
        require_authenticated_request(request)
        owner = effective_user(request)
        root = _art_root()
        rows: List[Dict[str, Any]] = []
        for child in root.iterdir():
            if not child.is_dir():
                continue
            meta_file = child / "project.json"
            if not meta_file.is_file():
                continue
            try:
                data = json.loads(meta_file.read_text(encoding="utf-8"))
            except Exception:
                continue
            if owner and data.get("owner") and data.get("owner") != owner:
                continue
            out_dir = child / "output"
            asset_count = 0
            latest_preview = None
            if out_dir.is_dir():
                files = [
                    f for f in out_dir.iterdir()
                    if f.is_file() and f.suffix.lower() in PREVIEWABLE_EXTS
                ]
                asset_count = len(files)
                if files:
                    files.sort(key=lambda f: f.stat().st_mtime, reverse=True)
                    latest_preview = files[0].name
            rows.append({
                "id": data.get("id") or child.name,
                "name": data.get("name") or child.name,
                "preset": data.get("preset") or "clean_vector_3mp",
                "mcp_target": data.get("mcp_target") or "auto",
                "model": data.get("model") or "",
                "asset_count": asset_count,
                "latest_preview": latest_preview,
                "updated_at": data.get("updated_at") or data.get("created_at") or "",
            })
        rows.sort(key=lambda r: r.get("updated_at", ""), reverse=True)
        return {"projects": rows}

    @router.post("/projects")
    def create_project(request: Request, body: Dict[str, Any] = Body(default_factory=dict)):
        require_authenticated_request(request)
        owner = effective_user(request)
        name = str(body.get("name") or "Proyek ArtCoding Baru").strip()[:80] or "Proyek ArtCoding Baru"
        preset_id = str(body.get("preset") or "clean_vector_3mp").strip()
        preset_obj = next((p for p in ARTCODING_PRESETS if p["id"] == preset_id), ARTCODING_PRESETS[0])
        mcp_target = str(body.get("mcp_target") or preset_obj.get("mcp_target") or "auto").strip().lower()
        if mcp_target not in ("auto", "vectorcraft", "effectcraft"):
            mcp_target = "auto"

        merged_settings = normalize_settings(preset_obj.get("settings"), DEFAULT_SETTINGS)
        if isinstance(body.get("settings"), dict):
            merged_settings = normalize_settings(body["settings"], merged_settings)

        pid = f"art_{uuid.uuid4().hex[:8]}"
        now = _now_iso()
        proj = {
            "id": pid,
            "name": name,
            "owner": owner,
            "preset": preset_obj["id"],
            "mcp_target": mcp_target,
            "agent_id": str(body.get("agent_id") or "agy").strip() or "agy",
            "model": str(body.get("model") or "").strip(),
            "agy_conversation_id": None,
            "settings": merged_settings,
            "metadata": normalize_metadata(body.get("metadata")),
            "messages": [],
            "created_at": now,
            "updated_at": now,
        }
        _save_project(proj)
        return {"project": proj, "output_dir": str(_project_output_dir(pid))}

    @router.get("/projects/{project_id}")
    def get_project(project_id: str, request: Request):
        require_authenticated_request(request)
        owner = effective_user(request)
        proj = _load_project(project_id, owner)
        assets = _list_assets(project_id, proj["settings"])
        csv_report = _build_csv_report(project_id, proj)
        csv_warnings = list(csv_report["errors"]) + list(csv_report["warnings"])
        return {
            "project": proj,
            "output_dir": str(_project_output_dir(project_id)),
            "assets": assets,
            "csv_warnings": csv_warnings,
            "csv_report": csv_report,
        }

    @router.patch("/projects/{project_id}")
    def update_project(project_id: str, request: Request, body: Dict[str, Any] = Body(default_factory=dict)):
        require_authenticated_request(request)
        owner = effective_user(request)
        proj = _load_project(project_id, owner)
        if "name" in body:
            nm = str(body["name"] or "").strip()[:80]
            if nm:
                proj["name"] = nm
        if "preset" in body and isinstance(body["preset"], str):
            new_preset_id = body["preset"].strip()
            proj["preset"] = new_preset_id
            if not isinstance(body.get("settings"), dict):
                preset_obj = next((p for p in ARTCODING_PRESETS if p["id"] == new_preset_id), None)
                if preset_obj:
                    proj["settings"] = normalize_settings(preset_obj.get("settings"), proj["settings"])
        if "mcp_target" in body and str(body["mcp_target"]).lower() in ("auto", "vectorcraft", "effectcraft"):
            proj["mcp_target"] = str(body["mcp_target"]).lower()
        if "agent_id" in body and isinstance(body["agent_id"], str) and body["agent_id"].strip():
            proj["agent_id"] = body["agent_id"].strip()[:80]
        if "model" in body:
            proj["model"] = str(body["model"] or "").strip()
        if isinstance(body.get("settings"), dict):
            proj["settings"] = normalize_settings(body["settings"], proj["settings"])
        if isinstance(body.get("metadata"), dict):
            proj["metadata"] = normalize_metadata(body["metadata"], proj["metadata"])
        _save_project(proj)
        csv_written = _sync_project_csvs(project_id, proj)
        assets = _list_assets(project_id, proj["settings"])
        csv_report = _build_csv_report(project_id, proj)
        csv_warnings = list(csv_report["errors"]) + list(csv_report["warnings"])
        return {
            "project": proj,
            "assets": assets,
            "csv_warnings": csv_warnings,
            "csv_report": csv_report,
            "csv_written": csv_written,
            "output_dir": str(_project_output_dir(project_id)),
        }

    @router.delete("/projects/{project_id}")
    async def delete_project(project_id: str, request: Request):
        require_authenticated_request(request)
        owner = effective_user(request)
        proj = _load_project(project_id, owner)
        pdir = _project_dir(project_id)
        await antigravity_cli.close_agy_session(f"artcoding:{project_id}")
        conv_id = proj.get("agy_conversation_id")
        if conv_id:
            antigravity_cli.delete_agy_conversations([conv_id], background=True)
        if pdir.exists():
            shutil.rmtree(pdir, ignore_errors=True)
        return {"ok": True, "deleted": project_id}

    @router.get("/projects/{project_id}/assets")
    def list_project_assets(project_id: str, request: Request):
        require_authenticated_request(request)
        owner = effective_user(request)
        proj = _load_project(project_id, owner)
        assets = _list_assets(project_id, proj["settings"])
        return {"assets": assets, "output_dir": str(_project_output_dir(project_id))}

    @router.get("/projects/{project_id}/assets/{filename}")
    def serve_project_asset(project_id: str, filename: str, request: Request):
        require_authenticated_request(request)
        owner = effective_user(request)
        _load_project(project_id, owner)
        path = _safe_asset_path(project_id, filename)
        if not path.is_file():
            raise HTTPException(404, "Asset not found.")
        ext = path.suffix.lower()
        media_type = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        if ext in (".mp4", ".webm", ".mov"):
            return _range_response(path, media_type, request.headers.get("range"))
        headers = {
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        }
        if ext == ".svg":
            # Prevent embedded scripts from executing in the OWS origin.
            headers["Content-Security-Policy"] = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:;"
        if request.query_params.get("download") == "1":
            headers["Content-Disposition"] = f'attachment; filename="{path.name}"'
        return Response(content=path.read_bytes(), media_type=media_type, headers=headers)

    @router.post("/projects/{project_id}/assets/{filename}/sanitize")
    def sanitize_project_svg(project_id: str, filename: str, request: Request):
        require_authenticated_request(request)
        owner = effective_user(request)
        proj = _load_project(project_id, owner)
        path = _safe_asset_path(project_id, filename)
        if not path.is_file() or path.suffix.lower() != ".svg":
            raise HTTPException(400, "Only existing .svg files can be cleaned.")
        result = sanitize_svg_file(path)
        return {"ok": True, **result, "asset": inspect_asset(path, proj["settings"])}

    @router.delete("/projects/{project_id}/assets/{filename}")
    def delete_project_asset(project_id: str, filename: str, request: Request):
        require_authenticated_request(request)
        owner = effective_user(request)
        _load_project(project_id, owner)
        path = _safe_asset_path(project_id, filename)
        if not path.is_file():
            raise HTTPException(404, "Asset not found.")
        path.unlink()
        return {"ok": True, "deleted": filename}

    @router.post("/projects/{project_id}/assets/{filename}/open-app")
    def open_asset_in_app(project_id: str, filename: str, request: Request):
        require_authenticated_request(request)
        owner = effective_user(request)
        _load_project(project_id, owner)
        client_host = request.client.host if request.client else None
        if client_host not in ("127.0.0.1", "::1"):
            raise HTTPException(403, "Loopback only.")
        path = _safe_asset_path(project_id, filename)
        if not path.is_file():
            raise HTTPException(404, "Asset not found.")
        try:
            if os.name == "nt":
                os.startfile(str(path))  # type: ignore[attr-defined]
            else:
                opener = "open" if os.uname().sysname == "Darwin" else "xdg-open"
                subprocess.Popen([opener, str(path)], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except Exception as exc:
            raise HTTPException(500, f"Could not open file in desktop app: {exc}") from exc
        return {"ok": True, "path": str(path)}

    @router.post("/projects/{project_id}/open-folder")
    def open_project_folder(project_id: str, request: Request):
        require_authenticated_request(request)
        owner = effective_user(request)
        _load_project(project_id, owner)
        client_host = request.client.host if request.client else None
        if client_host not in ("127.0.0.1", "::1"):
            raise HTTPException(403, "Loopback only.")
        out_dir = _project_output_dir(project_id)
        out_dir.mkdir(parents=True, exist_ok=True)
        try:
            if os.name == "nt":
                os.startfile(str(out_dir))  # type: ignore[attr-defined]
            else:
                opener = "open" if os.uname().sysname == "Darwin" else "xdg-open"
                subprocess.Popen([opener, str(out_dir)], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except Exception as exc:
            raise HTTPException(500, f"Could not open folder: {exc}") from exc
        return {"ok": True, "path": str(out_dir)}

    @router.post("/projects/{project_id}/chat")
    async def artcoding_chat(project_id: str, request: Request, body: Dict[str, Any] = Body(default_factory=dict)):
        require_authenticated_request(request)
        owner = effective_user(request)
        proj = _load_project(project_id, owner)
        user_msg = str(body.get("message") or "").strip()
        if not user_msg:
            raise HTTPException(400, "Message is required.")

        if isinstance(body.get("settings"), dict):
            proj["settings"] = normalize_settings(body["settings"], proj["settings"])
        if isinstance(body.get("mcp_target"), str) and body["mcp_target"].lower() in ("auto", "vectorcraft", "effectcraft"):
            proj["mcp_target"] = body["mcp_target"].lower()
        agent_id = str(body.get("agent_id") or proj.get("agent_id") or "agy").strip() or "agy"
        proj["agent_id"] = agent_id
        model = str(body.get("model") or proj.get("model") or "").strip()
        if model:
            proj["model"] = model
        plan_mode = bool(body.get("plan_mode", False))

        out_dir = _project_output_dir(project_id)
        out_dir.mkdir(parents=True, exist_ok=True)

        proj["messages"].append({
            "role": "user",
            "content": user_msg,
            "ts": _now_iso(),
        })
        _save_project(proj)

        extra_instructions = build_settings_prompt_block(
            proj["settings"],
            mcp_target=proj["mcp_target"],
            output_dir=str(out_dir),
        )
        session_key = f"artcoding:{project_id}"
        before_snap = _snapshot_output_dir(out_dir)

        async def _event_stream():
            assistant_parts: List[str] = []
            tools_used: List[Dict[str, Any]] = []
            emitted_assets: List[str] = []
            seen_snap = dict(before_snap)

            def _scan_changes() -> List[Dict[str, Any]]:
                nonlocal seen_snap
                cur = _snapshot_output_dir(out_dir)
                changed: List[Dict[str, Any]] = []
                for fname, sig in cur.items():
                    if seen_snap.get(fname) != sig:
                        fpath = out_dir / fname
                        if proj["settings"].get("clean_metadata") and fpath.suffix.lower() == ".svg":
                            try:
                                sanitize_svg_file(fpath)
                                st = fpath.stat()
                                cur[fname] = (st.st_size, st.st_mtime)
                            except Exception:
                                pass
                        try:
                            changed.append(inspect_asset(fpath, proj["settings"]))
                            if fname not in emitted_assets:
                                emitted_assets.append(fname)
                        except Exception:
                            pass
                seen_snap = cur
                return changed

            try:
                if agent_id.startswith("ep:"):
                    ep_id = agent_id[3:].strip()
                    resolved = resolve_endpoint_by_id(ep_id, model=model or None, owner=owner)
                    if not resolved:
                        yield f'event: error\ndata: {json.dumps({"error": f"Endpoint agent ({ep_id}) tidak ditemukan atau nonaktif.", "status": 404})}\n\n'
                        return
                    ep_url, ep_model, ep_headers = resolved
                    cli_hints = _detect_art_cli_hints()
                    sys_prompt = extra_instructions + (f"\n\nLocal design CLI binaries:\n{cli_hints}" if cli_hints else "")
                    agent_messages = [{"role": "system", "content": sys_prompt}] + [
                        {"role": m["role"], "content": m["content"]} for m in proj["messages"]
                    ]
                    from src.agent_loop import stream_agent_loop
                    source_stream = stream_agent_loop(
                        ep_url,
                        ep_model,
                        agent_messages,
                        headers=ep_headers,
                        session_id=session_key,
                        owner=owner,
                        plan_mode=plan_mode,
                        workspace=str(out_dir),
                    )
                else:
                    source_stream = antigravity_cli.stream_agy_chat(
                        session_id=session_key,
                        model=model,
                        messages=[{"role": m["role"], "content": m["content"]} for m in proj["messages"]],
                        owner=owner,
                        workspace=str(out_dir),
                        chat_mode="agent",
                        plan_mode=plan_mode,
                        extra_instructions=extra_instructions,
                    )

                async for chunk in source_stream:
                    if await request.is_disconnected():
                        break
                    if chunk.startswith("data: ") and not chunk.startswith("data: [DONE]"):
                        try:
                            ev = json.loads(chunk[6:].strip())
                        except json.JSONDecodeError:
                            ev = None
                        if isinstance(ev, dict):
                            if ev.get("type") == "agy_session" and ev.get("conversation_id"):
                                proj["agy_conversation_id"] = ev["conversation_id"]
                            elif "delta" in ev and not ev.get("thinking"):
                                assistant_parts.append(str(ev["delta"]))
                            elif ev.get("type") == "tool_start":
                                tools_used.append({
                                    "step_id": ev.get("step_id"),
                                    "tool": ev.get("tool"),
                                    "command": ev.get("command") or "",
                                    "status": "running",
                                })
                            elif ev.get("type") == "tool_output":
                                sid = ev.get("step_id")
                                for t in reversed(tools_used):
                                    if sid and t.get("step_id") == sid:
                                        t["status"] = ev.get("summary") or "done"
                                        break
                                for asset in _scan_changes():
                                    yield f'data: {json.dumps({"type": "art_asset", "asset": asset})}\n\n'
                    if chunk.strip() == "data: [DONE]":
                        for asset in _scan_changes():
                            yield f'data: {json.dumps({"type": "art_asset", "asset": asset})}\n\n'
                        # Auto-generate metadata via AI, write CSVs, and validate when enabled.
                        cp = proj["settings"].get("csv_platforms") or {}
                        if proj["settings"].get("save_csv_to_folder", True) and any(cp.get(k) for k in ("adobe", "shutterstock", "vecteezy")):
                            meta_now = proj.get("metadata") or {}
                            has_media_changes = any(
                                Path(fn).suffix.lower() not in (".csv", ".vectorcraft", ".vctemplate", ".ecproj", ".ecp")
                                for fn in emitted_assets
                            )
                            needs_meta = has_media_changes or not (str(meta_now.get("title") or "").strip() and (meta_now.get("keywords") or []))
                            if needs_meta:
                                try:
                                    generated_meta = await _generate_metadata_via_agent(
                                        project_id=project_id,
                                        proj=proj,
                                        owner=owner,
                                        agent_id=agent_id,
                                        model=model,
                                        selected_name=emitted_assets[-1] if emitted_assets else "",
                                        context_note=(body.get("message") or "")[:300],
                                    )
                                    proj["metadata"] = generated_meta
                                    _save_project(proj)
                                except Exception as meta_exc:
                                    yield f'data: {json.dumps({"type": "art_notice", "level": "warn", "message": f"Metadata AI otomatis gagal dibuat: {meta_exc}. Klik Generate via Agent di Setting MCP & CSV."})}\n\n'
                            csv_written = _sync_project_csvs(project_id, proj)
                            csv_report = _build_csv_report(project_id, proj)
                            yield f'data: {json.dumps({"type": "art_csv_report", "metadata": proj["metadata"], "csv_written": csv_written, "csv_report": csv_report, "csv_warnings": list(csv_report["errors"]) + list(csv_report["warnings"])})}\n\n'
                            for cname in csv_written:
                                cpath = out_dir / cname
                                if cpath.is_file():
                                    try:
                                        yield f'data: {json.dumps({"type": "art_asset", "asset": inspect_asset(cpath, proj["settings"])})}\n\n'
                                    except Exception:
                                        pass
                        # Warn honestly if user checked save_source_project but agent skipped saving .ecproj / .vectorcraft.
                        if proj["settings"].get("save_source_project", True) and emitted_assets:
                            all_files = {p.suffix.lower() for p in out_dir.iterdir() if p.is_file()}
                            gen_exts = {Path(fn).suffix.lower() for fn in emitted_assets}
                            missing_src: List[str] = []
                            if gen_exts & {".mp4", ".webm", ".mov"} and ".ecproj" not in all_files and ".ecp" not in all_files:
                                missing_src.append(".ecproj (EffectCraft)")
                            if gen_exts & {".svg", ".eps"} and ".vectorcraft" not in all_files and ".vctemplate" not in all_files:
                                missing_src.append(".vectorcraft (VectorCraft)")
                            if missing_src:
                                yield f'data: {json.dumps({"type": "art_notice", "level": "warn", "message": "File proyek editable belum dibuat oleh agent: " + ", ".join(missing_src) + ". Minta agent menyimpan file proyeknya."})}\n\n'
                    yield chunk
            except asyncio.CancelledError:
                raise
            finally:
                reply_text = "".join(assistant_parts).strip()
                if reply_text or tools_used or emitted_assets:
                    proj["messages"].append({
                        "role": "assistant",
                        "content": reply_text,
                        "tools": tools_used,
                        "assets": emitted_assets,
                        "ts": _now_iso(),
                    })
                _save_project(proj)

        return StreamingResponse(
            _event_stream(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    async def _generate_metadata_via_agent(
        project_id: str,
        proj: Dict[str, Any],
        owner: str,
        agent_id: str,
        model: str,
        selected_name: str = "",
        context_note: str = "",
    ) -> Dict[str, Any]:
        assets = _list_assets(project_id, proj["settings"])
        asset_summary = [
            {"name": a["name"], "kind": a["kind"], "width": a["width"], "height": a["height"], "duration": a["duration"]}
            for a in assets[:10]
        ]
        cat_list = ", ".join(f"{c['id']}={c['name']}" for c in ADOBE_CATEGORIES)
        prompt = (
            "Generate SEO-friendly English microstock metadata as STRICT JSON only (no markdown, no explanation).\n"
            "STRICT COMPLIANCE RULES:\n"
            "- Must be in natural, grammatically correct English only (no Indonesian or non-ASCII characters).\n"
            "- No brand names, trademarks, company names, copyrighted characters, offensive/sensitive terms, or spam words (no free, download, hd, 4k, watermark, royalty free, stock vector).\n"
            "- No special characters in title or keywords (only letters, digits, spaces; no commas, apostrophes, quotes, hyphens, slashes, emojis).\n"
            "- No repetitive words or near-duplicate keyword variants.\n"
            "- Pick accurate categories matching the actual subject (do not default to Abstract unless it is abstract).\n"
            f"Project name: {proj['name']}\n"
            f"Primary asset: {selected_name or 'latest asset'}\n"
            f"Assets in project: {json.dumps(asset_summary, ensure_ascii=False)}\n"
            f"Recent chat/context: {context_note or json.dumps([m.get('content', '')[:200] for m in proj['messages'][-4:]], ensure_ascii=False)}\n"
            f"Adobe category IDs: {cat_list}\n"
            f"Shutterstock category names (pick 1-2 exact matches): {', '.join(SHUTTERSTOCK_CATEGORIES)}\n"
            "Return JSON with exact keys:\n"
            '{"title": "under 70 chars letters and spaces only no commas", "description": "clear 1 sentence English description", '
            '"keywords": ["15 to 30 unique relevant single or short English keywords"], '
            '"adobe_category": 8, "shutterstock_categories": ["Abstract", "Backgrounds/Textures"], '
            '"vecteezy_license": "pro", "illustration": true}'
        )

        chunks: List[str] = []
        if agent_id.startswith("ep:"):
            resolved = resolve_endpoint_by_id(agent_id[3:].strip(), model=model or None, owner=owner)
            if not resolved:
                raise HTTPException(404, "Selected agent endpoint is unavailable.")
            ep_url, ep_model, ep_headers = resolved
            from src.llm_core import stream_llm
            async for ev_chunk in stream_llm(
                ep_url,
                ep_model,
                [
                    {"role": "system", "content": "Return STRICT JSON only without markdown fences."},
                    {"role": "user", "content": prompt},
                ],
                headers=ep_headers,
                max_tokens=1024,
            ):
                if ev_chunk.startswith("data: ") and not ev_chunk.startswith("data: [DONE]"):
                    try:
                        obj = json.loads(ev_chunk[6:].strip())
                    except json.JSONDecodeError:
                        continue
                    if isinstance(obj, dict) and isinstance(obj.get("delta"), str) and not obj.get("thinking"):
                        chunks.append(obj["delta"])
        else:
            temp_sid = f"artcoding_meta_{uuid.uuid4().hex[:8]}"
            temp_conv_id: Optional[str] = None
            try:
                async for ev_chunk in antigravity_cli.stream_agy_chat(
                    session_id=temp_sid,
                    model=model,
                    messages=[{"role": "user", "content": prompt}],
                    owner=owner,
                    workspace=str(_project_output_dir(project_id)),
                    chat_mode="chat",
                    plan_mode=True,
                    extra_instructions="Do not modify any files or call design tools. Return JSON metadata only.",
                ):
                    if ev_chunk.startswith("data: ") and not ev_chunk.startswith("data: [DONE]"):
                        try:
                            obj = json.loads(ev_chunk[6:].strip())
                        except json.JSONDecodeError:
                            continue
                        if isinstance(obj, dict):
                            if obj.get("type") == "agy_session" and obj.get("conversation_id"):
                                temp_conv_id = obj["conversation_id"]
                            elif "delta" in obj and not obj.get("thinking"):
                                chunks.append(str(obj["delta"]))
            finally:
                await antigravity_cli.close_agy_session(temp_sid)
                if temp_conv_id:
                    antigravity_cli.delete_agy_conversations([temp_conv_id], background=True)

        parsed = _extract_json_object("".join(chunks))
        if not parsed:
            raise HTTPException(502, "Failed to parse JSON metadata returned by agent.")
        # Respect user's checkbox flags (illustration/mature_content/editorial) while taking AI text & categories.
        merged = normalize_metadata(parsed, proj["metadata"])
        for flag in ("mature_content", "editorial"):
            merged[flag] = bool((proj.get("metadata") or {}).get(flag, False))
        return merged

    @router.post("/projects/{project_id}/metadata/generate")
    async def generate_metadata(project_id: str, request: Request, body: Dict[str, Any] = Body(default_factory=dict)):
        require_authenticated_request(request)
        owner = effective_user(request)
        proj = _load_project(project_id, owner)
        selected_name = str(body.get("filename") or "").strip()
        context_note = str(body.get("context") or "").strip()
        agent_id = str(body.get("agent_id") or proj.get("agent_id") or "agy").strip() or "agy"
        model = str(body.get("model") or proj.get("model") or "").strip()

        proj["metadata"] = await _generate_metadata_via_agent(
            project_id=project_id,
            proj=proj,
            owner=owner,
            agent_id=agent_id,
            model=model,
            selected_name=selected_name,
            context_note=context_note,
        )
        _save_project(proj)
        csv_written = _sync_project_csvs(project_id, proj)
        csv_report = _build_csv_report(project_id, proj)
        return {
            "ok": True,
            "metadata": proj["metadata"],
            "csv_written": csv_written,
            "assets": _list_assets(project_id, proj["settings"]),
            "csv_warnings": list(csv_report["errors"]) + list(csv_report["warnings"]),
            "csv_report": csv_report,
        }

    @router.post("/projects/{project_id}/metadata/check")
    def check_project_metadata(project_id: str, request: Request, body: Dict[str, Any] = Body(default_factory=dict)):
        require_authenticated_request(request)
        owner = effective_user(request)
        proj = _load_project(project_id, owner)
        meta = normalize_metadata(body["metadata"], proj["metadata"]) if isinstance(body.get("metadata"), dict) else proj["metadata"]
        settings_copy = normalize_settings(body["settings"], proj["settings"]) if isinstance(body.get("settings"), dict) else proj["settings"]
        tmp_proj = {**proj, "settings": settings_copy, "metadata": meta}
        csv_report = _build_csv_report(project_id, tmp_proj, metadata_override=meta)
        return {
            "ok": True,
            "passed": csv_report["passed"],
            "csv_report": csv_report,
            "csv_warnings": list(csv_report["errors"]) + list(csv_report["warnings"]),
        }

    @router.post("/projects/{project_id}/metadata/sanitize")
    def sanitize_project_metadata(project_id: str, request: Request, body: Dict[str, Any] = Body(default_factory=dict)):
        require_authenticated_request(request)
        owner = effective_user(request)
        proj = _load_project(project_id, owner)
        raw_meta = normalize_metadata(body["metadata"], proj["metadata"]) if isinstance(body.get("metadata"), dict) else proj["metadata"]
        if isinstance(body.get("settings"), dict):
            proj["settings"] = normalize_settings(body["settings"], proj["settings"])
        proj["metadata"] = sanitize_metadata_for_csv(raw_meta)
        _save_project(proj)
        csv_written = _sync_project_csvs(project_id, proj)
        csv_report = _build_csv_report(project_id, proj)
        return {
            "ok": True,
            "metadata": proj["metadata"],
            "csv_written": csv_written,
            "csv_report": csv_report,
            "csv_warnings": list(csv_report["errors"]) + list(csv_report["warnings"]),
        }

    @router.post("/projects/{project_id}/export")
    def export_microstock_pack(project_id: str, request: Request, body: Dict[str, Any] = Body(default_factory=dict)):
        require_authenticated_request(request)
        owner = effective_user(request)
        proj = _load_project(project_id, owner)

        settings = normalize_settings(body.get("settings"), proj["settings"]) if isinstance(body.get("settings"), dict) else proj["settings"]
        metadata = normalize_metadata(body.get("metadata"), proj["metadata"]) if isinstance(body.get("metadata"), dict) else proj["metadata"]
        proj["settings"] = settings
        proj["metadata"] = metadata
        _save_project(proj)

        platforms = settings["csv_platforms"]
        selected_platforms = [k for k in ("adobe", "shutterstock", "vecteezy") if platforms.get(k)]
        if not selected_platforms:
            raise HTTPException(400, "Pilih minimal satu platform CSV (Adobe Stock, Shutterstock, atau Vecteezy).")

        include_assets = bool(body.get("include_assets", True))
        req_files = body.get("filenames")
        out_dir = _project_output_dir(project_id)
        if isinstance(req_files, list) and req_files:
            asset_paths = []
            for name in req_files:
                p = _safe_asset_path(project_id, str(name))
                if p.is_file():
                    asset_paths.append(p)
        else:
            asset_paths = [
                f for f in sorted(out_dir.iterdir(), key=lambda p: p.name)
                if f.is_file() and f.suffix.lower() in EXPORTABLE_MEDIA_EXTS
            ]

        if not asset_paths:
            # Allow exporting CSV template even before any render exists.
            rows = [(f"{proj['id']}.{settings['formats'][0]}", metadata)]
        else:
            rows = [(p.name, metadata) for p in asset_paths]

        sync_csv_files_to_dir(out_dir, rows, settings)

        csv_files: Dict[str, str] = {}
        if platforms.get("adobe"):
            csv_files["adobe_stock.csv"] = build_adobe_csv(rows)
        if platforms.get("shutterstock"):
            csv_files["shutterstock.csv"] = build_shutterstock_csv(rows)
        if platforms.get("vecteezy"):
            csv_files["vecteezy.csv"] = build_vecteezy_csv(rows, strip_ext=bool(settings.get("vecteezy_strip_ext")))

        if not include_assets and len(csv_files) == 1:
            fname, content = next(iter(csv_files.items()))
            return Response(
                content=content.encode("utf-8"),
                media_type="text/csv; charset=utf-8",
                headers={"Content-Disposition": f'attachment; filename="{fname}"'},
            )

        zip_buf = io.BytesIO()
        safe_slug = re.sub(r"[^a-zA-Z0-9_-]+", "_", proj["name"]).strip("_") or proj["id"]
        with zipfile.ZipFile(zip_buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for csv_name, csv_text in csv_files.items():
                zf.writestr(csv_name, csv_text.encode("utf-8"))
            if include_assets:
                for p in asset_paths:
                    zf.write(p, arcname=p.name)

        return Response(
            content=zip_buf.getvalue(),
            media_type="application/zip",
            headers={"Content-Disposition": f'attachment; filename="{safe_slug}_microstock.zip"'},
        )

    return router
