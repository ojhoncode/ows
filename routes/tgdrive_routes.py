"""Telegram Drive integration routes: MTProto storage (Saved Messages + Channels) & 3-way Folder Sync."""

import asyncio
import base64
import hashlib
import io
import json
import logging
import mimetypes
import os
import re
import shutil
import string
import threading
import time
import uuid
from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import APIRouter, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel

from core.atomic_io import atomic_write_json
from src.constants import DATA_DIR
from src.secret_storage import decrypt, encrypt

try:
    from telethon import TelegramClient, functions, types
    from telethon.errors import FloodWaitError, SessionPasswordNeededError

    TELETHON_AVAILABLE = True
except ImportError:  # pragma: no cover - verified at runtime when dependency missing
    TelegramClient = None  # type: ignore
    functions = None  # type: ignore
    types = None  # type: ignore
    FloodWaitError = Exception  # type: ignore
    SessionPasswordNeededError = Exception  # type: ignore
    TELETHON_AVAILABLE = False

logger = logging.getLogger(__name__)

TGDRIVE_DIR = os.path.join(DATA_DIR, "tgdrive")
TGDRIVE_SESSIONS_DIR = os.path.join(TGDRIVE_DIR, "sessions")
TGDRIVE_THUMBS_DIR = os.path.join(TGDRIVE_DIR, "cache", "thumbs")
TGDRIVE_TMP_DIR = os.path.join(TGDRIVE_DIR, "cache", "tmp")
TGDRIVE_SYNC_STATE_DIR = os.path.join(TGDRIVE_DIR, "sync_state")
TGDRIVE_CONFIG_FILE = os.path.join(TGDRIVE_DIR, "tgdrive_config.json")
TGDRIVE_MAPPINGS_FILE = os.path.join(TGDRIVE_DIR, "sync_mappings.json")

MAX_TELEGRAM_FILE_BYTES = 2_000_000_000  # Telegram Drive strict 2,000,000,000 byte limit
SYNC_TMP_SUFFIX = ".td-sync-tmp"
PATH_TAG_RE = re.compile(r"\[td-path:([^\]]+)\]")
WINDOWS_RESERVED_NAMES = {
    "CON", "PRN", "AUX", "NUL",
    *(f"COM{i}" for i in range(1, 10)),
    *(f"LPT{i}" for i in range(1, 10)),
}
INVALID_PATH_CHARS = set('<>:"|?*')

# Runtime client & auth/transfer registries (bound to server event loop)
_client_lock: Optional[asyncio.Lock] = None
_active_client: Optional[Any] = None
_active_loop: Optional[asyncio.AbstractEventLoop] = None
_pending_qr_login: Optional[Any] = None
_pending_phone_hash: dict[str, str] = {}
_transfers: dict[str, dict[str, Any]] = {}
_transfers_guard = threading.Lock()
_sync_locks: dict[str, asyncio.Lock] = {}


def _ensure_dirs() -> None:
    for path in (
        TGDRIVE_DIR,
        TGDRIVE_SESSIONS_DIR,
        TGDRIVE_THUMBS_DIR,
        TGDRIVE_TMP_DIR,
        TGDRIVE_SYNC_STATE_DIR,
    ):
        os.makedirs(path, exist_ok=True)


def _get_client_lock() -> asyncio.Lock:
    global _client_lock
    loop = asyncio.get_running_loop()
    if _client_lock is None or _active_loop is not loop:
        _client_lock = asyncio.Lock()
    return _client_lock


def _load_config() -> dict[str, Any]:
    _ensure_dirs()
    if not os.path.exists(TGDRIVE_CONFIG_FILE):
        return {}
    try:
        with open(TGDRIVE_CONFIG_FILE, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def _save_config(data: dict[str, Any]) -> None:
    _ensure_dirs()
    atomic_write_json(TGDRIVE_CONFIG_FILE, data)


def _get_api_credentials() -> tuple[Optional[int], str]:
    cfg = _load_config()
    raw_id = cfg.get("api_id")
    raw_hash = cfg.get("api_hash") or ""
    api_hash = decrypt(raw_hash) if raw_hash else ""
    try:
        api_id = int(decrypt(str(raw_id))) if raw_id else None
    except Exception:
        try:
            api_id = int(raw_id) if raw_id else None
        except Exception:
            api_id = None
    return api_id, api_hash


def _get_session_path(session_name: str = "default") -> str:
    _ensure_dirs()
    safe_name = re.sub(r"[^a-zA-Z0-9_-]", "_", session_name or "default")
    return os.path.join(TGDRIVE_SESSIONS_DIR, safe_name)


def _require_telethon() -> None:
    if not TELETHON_AVAILABLE:
        raise HTTPException(
            status_code=503,
            detail="Telethon package is not installed in the backend environment.",
        )


async def _get_client(require_auth: bool = False) -> Any:
    """Return a connected Telethon client tied cleanly to the active event loop."""
    global _active_client, _active_loop
    _require_telethon()
    api_id, api_hash = _get_api_credentials()
    if not api_id or not api_hash:
        raise HTTPException(status_code=400, detail="Telegram API ID and API Hash are not configured.")

    loop = asyncio.get_running_loop()
    lock = _get_client_lock()
    async with lock:
        if _active_client is not None and _active_loop is not loop:
            try:
                await _active_client.disconnect()
            except Exception:
                pass
            _active_client = None

        if _active_client is None:
            cfg = _load_config()
            session_name = cfg.get("active_session") or "default"
            client = TelegramClient(
                _get_session_path(session_name),
                api_id,
                api_hash,
                device_model="OWS Desktop",
                system_version="Windows",
                app_version="4.2.0",
            )
            await client.connect()
            _active_client = client
            _active_loop = loop
        elif not _active_client.is_connected():
            await _active_client.connect()

        if require_auth and not await _active_client.is_user_authorized():
            raise HTTPException(status_code=401, detail="Telegram account is not signed in.")
        return _active_client


async def shutdown_tgdrive() -> None:
    """Cleanly disconnect active Telethon client during app shutdown."""
    global _active_client
    if _active_client is not None:
        try:
            await _active_client.disconnect()
        except Exception:
            pass
        _active_client = None


def _parse_folder_target(folder_id: str) -> Any:
    if not folder_id or folder_id == "me":
        return "me"
    try:
        return int(folder_id)
    except ValueError:
        return folder_id


def _infer_category(name: str, mime_type: str, is_photo: bool = False) -> str:
    if is_photo:
        return "image"
    mime = (mime_type or "").lower()
    ext = os.path.splitext(name or "")[1].lower()
    if mime.startswith("image/") or ext in {".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".svg", ".heic"}:
        return "image"
    if mime.startswith("video/") or ext in {".mp4", ".mkv", ".webm", ".mov", ".avi", ".m4v"}:
        return "video"
    if mime.startswith("audio/") or ext in {".mp3", ".wav", ".flac", ".ogg", ".m4a", ".aac", ".opus"}:
        return "audio"
    if mime == "application/pdf" or ext == ".pdf":
        return "pdf"
    if ext in {".zip", ".rar", ".7z", ".tar", ".gz", ".bz2", ".xz"} or "zip" in mime or "archive" in mime:
        return "archive"
    if ext in {".txt", ".md", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".csv", ".json", ".py", ".js", ".ts", ".html", ".css"} or mime.startswith("text/"):
        return "document"
    return "other"


def _strip_path_tag(caption: Optional[str]) -> tuple[str, Optional[str]]:
    if not caption:
        return "", None
    match = PATH_TAG_RE.search(caption)
    rel_path = match.group(1).strip() if match else None
    clean_caption = PATH_TAG_RE.sub("", caption).strip()
    return clean_caption, rel_path


def _extract_file_record(msg: Any, folder_id: str) -> Optional[dict[str, Any]]:
    """Convert a Telethon Message into a normalized Telegram Drive file object."""
    if not msg or not getattr(msg, "media", None):
        return None

    clean_caption, rel_path = _strip_path_tag(getattr(msg, "message", "") or "")
    doc = getattr(msg, "document", None)
    photo = getattr(msg, "photo", None)

    if doc:
        file_name = None
        width = None
        height = None
        duration = None
        for attr in getattr(doc, "attributes", []) or []:
            if hasattr(attr, "file_name") and attr.file_name:
                file_name = attr.file_name
            if hasattr(attr, "w") and hasattr(attr, "h"):
                width = getattr(attr, "w", None)
                height = getattr(attr, "h", None)
            if hasattr(attr, "duration"):
                duration = getattr(attr, "duration", None)

        mime_type = getattr(doc, "mime_type", None) or "application/octet-stream"
        ext = mimetypes.guess_extension(mime_type) or ""
        if not file_name:
            file_name = f"tg_file_{msg.id}{ext}"
        size = int(getattr(doc, "size", 0) or 0)
        has_thumb = bool(getattr(doc, "thumbs", None)) or _infer_category(file_name, mime_type) == "image"
        category = _infer_category(file_name, mime_type, is_photo=False)
        return {
            "id": msg.id,
            "folder_id": str(folder_id),
            "name": file_name,
            "rel_path": rel_path or file_name,
            "size": size,
            "mime_type": mime_type,
            "category": category,
            "date": msg.date.astimezone(timezone.utc).isoformat() if getattr(msg, "date", None) else "",
            "has_thumb": has_thumb,
            "width": width,
            "height": height,
            "duration": duration,
            "caption": clean_caption,
        }

    if photo:
        sizes = getattr(photo, "sizes", []) or []
        largest_size = 0
        width = None
        height = None
        for s in sizes:
            s_bytes = getattr(s, "size", None)
            if isinstance(s_bytes, int) and s_bytes > largest_size:
                largest_size = s_bytes
            elif getattr(s, "sizes", None) and isinstance(s.sizes, list) and s.sizes:
                largest_size = max(largest_size, int(s.sizes[-1]))
            if hasattr(s, "w") and hasattr(s, "h"):
                width = getattr(s, "w", None)
                height = getattr(s, "h", None)

        file_name = os.path.basename(rel_path) if rel_path else f"photo_{msg.id}.jpg"
        return {
            "id": msg.id,
            "folder_id": str(folder_id),
            "name": file_name,
            "rel_path": rel_path or file_name,
            "size": largest_size,
            "mime_type": "image/jpeg",
            "category": "image",
            "date": msg.date.astimezone(timezone.utc).isoformat() if getattr(msg, "date", None) else "",
            "has_thumb": True,
            "width": width,
            "height": height,
            "duration": None,
            "caption": clean_caption,
        }

    return None


def _record_transfer(
    transfer_id: str,
    kind: str,
    name: str,
    total_bytes: int,
    transferred_bytes: int = 0,
    status: str = "active",
    error: Optional[str] = None,
) -> None:
    with _transfers_guard:
        if len(_transfers) > 40:
            done_keys = [k for k, v in _transfers.items() if v.get("status") in ("done", "error")]
            for k in done_keys[:20]:
                _transfers.pop(k, None)
        pct = round((transferred_bytes / total_bytes) * 100, 1) if total_bytes > 0 else 0.0
        _transfers[transfer_id] = {
            "id": transfer_id,
            "kind": kind,
            "name": name,
            "total_bytes": total_bytes,
            "transferred_bytes": transferred_bytes,
            "percent": min(100.0, pct),
            "status": status,
            "error": error,
            "updated_at": time.time(),
        }


def _parse_range_header(range_header: Optional[str], total_size: int) -> tuple[int, int, bool]:
    """Return (start, end, is_partial) for HTTP Range header."""
    if total_size <= 0:
        return 0, 0, False
    if not range_header or not range_header.startswith("bytes="):
        return 0, total_size - 1, False

    spec = range_header[6:].split(",")[0].strip()
    if "-" not in spec:
        return 0, total_size - 1, False
    left, right = spec.split("-", 1)
    if left == "":
        suffix = int(right) if right.isdigit() else total_size
        start = max(0, total_size - suffix)
        end = total_size - 1
    else:
        start = max(0, int(left))
        end = min(total_size - 1, int(right)) if right.isdigit() else total_size - 1
    if start > end or start >= total_size:
        raise HTTPException(status_code=416, detail="Requested Range Not Satisfiable")
    return start, end, True


# ---------------------------------------------------------------------------
# Folder Sync Engine (Faithful 3-way reconciliation inspired by SYNC_GUIDE.md)
# ---------------------------------------------------------------------------

def _is_safe_sync_rel_path(rel_path: str) -> bool:
    """Validate relative POSIX sync path across desktop filesystems."""
    if not rel_path or rel_path.startswith("/") or "\\" in rel_path:
        return False
    parts = rel_path.split("/")
    for part in parts:
        if not part or part in (".", ".."):
            return False
        if part.endswith((".", " ")):
            return False
        if any(ord(ch) < 32 or ch in INVALID_PATH_CHARS for ch in part):
            return False
        stem = part.split(".", 1)[0].upper()
        if stem in WINDOWS_RESERVED_NAMES:
            return False
    return True


def _mappings_overlap(path_a: str, path_b: str) -> bool:
    """Return True if two local folder paths are equal or nested within one another."""
    norm_a = os.path.normcase(os.path.abspath(path_a))
    norm_b = os.path.normcase(os.path.abspath(path_b))
    if norm_a == norm_b:
        return True
    prefix_a = norm_a.rstrip("\\/") + os.sep
    prefix_b = norm_b.rstrip("\\/") + os.sep
    return norm_a.startswith(prefix_b) or norm_b.startswith(prefix_a)


def _compute_file_sha256(file_path: str) -> str:
    h = hashlib.sha256()
    with open(file_path, "rb") as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _scan_local_tree(root_dir: str, prev_local: Optional[dict[str, Any]] = None, skip_unchanged: bool = False) -> dict[str, dict[str, Any]]:
    tree: dict[str, dict[str, Any]] = {}
    if not os.path.isdir(root_dir):
        return tree
    prev_local = prev_local or {}
    for current_dir, dirnames, filenames in os.walk(root_dir):
        # Skip hidden metadata folders like .git cleanly
        dirnames[:] = [d for d in dirnames if not d.startswith(".")]
        for fname in filenames:
            if fname.endswith(SYNC_TMP_SUFFIX) or ".remote-conflict-" in fname:
                continue
            full_path = os.path.join(current_dir, fname)
            rel_path = os.path.relpath(full_path, root_dir).replace("\\", "/")
            if not _is_safe_sync_rel_path(rel_path):
                continue
            try:
                st = os.stat(full_path)
            except OSError:
                continue
            size = int(st.st_size)
            mtime = round(float(st.st_mtime), 3)
            cached = prev_local.get(rel_path)
            if skip_unchanged and cached and cached.get("size") == size and cached.get("mtime") == mtime:
                sha = cached.get("sha256")
            else:
                sha = _compute_file_sha256(full_path) if size <= MAX_TELEGRAM_FILE_BYTES else ""
            tree[rel_path] = {
                "path": rel_path,
                "size": size,
                "mtime": mtime,
                "sha256": sha,
            }
    return tree


def _compute_sync_plan(
    local_tree: dict[str, dict[str, Any]],
    remote_tree: dict[str, dict[str, Any]],
    synced_tree: dict[str, dict[str, Any]],
    match_same_size: bool = False,
    sync_mode: str = "sync",
) -> dict[str, Any]:
    """Build a safe reconciliation plan across Local, Remote, and Synced snapshots.

    When sync_mode == "backup", operates strictly 1-way (Local -> Telegram Channel):
    uploads new/modified local files, never downloads remote files, and never
    deletes remote messages when removed locally.
    """
    is_backup = str(sync_mode or "sync").strip().lower() == "backup"
    actions: list[dict[str, Any]] = []
    conflicts: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    already_synced: dict[str, dict[str, Any]] = {}

    all_paths = sorted(set(local_tree) | set(remote_tree) | set(synced_tree))
    for path in all_paths:
        if not _is_safe_sync_rel_path(path):
            skipped.append({"path": path, "reason": "invalid_filename"})
            continue

        loc = local_tree.get(path)
        rem = remote_tree.get(path)
        syn = synced_tree.get(path)

        if rem and rem.get("duplicate"):
            if not is_backup:
                conflicts.append({
                    "path": path,
                    "reason": "duplicate_remote_path",
                    "local": loc,
                    "remote": rem,
                })
                continue

        loc_changed = (
            (loc is not None and syn is None)
            or (loc is None and syn is not None)
            or (
                loc is not None and syn is not None and (
                    loc.get("size") != syn.get("local_size")
                    or (loc.get("sha256") and syn.get("local_sha256") and loc.get("sha256") != syn.get("local_sha256"))
                )
            )
        )

        if is_backup:
            if loc is None:
                # Local file removed or never existed locally: keep Telegram backup intact.
                if syn is not None and rem is not None:
                    already_synced[path] = syn
                continue
            if loc["size"] > MAX_TELEGRAM_FILE_BYTES:
                skipped.append({"path": path, "reason": "exceeds_2gb_limit", "size": loc["size"]})
                continue
            if rem is None:
                actions.append({"op": "upload", "path": path, "local": loc, "prev_remote": None})
                continue
            if syn is None:
                if match_same_size and loc.get("size") == rem.get("size"):
                    already_synced[path] = {
                        "local_size": loc["size"],
                        "local_mtime": loc["mtime"],
                        "local_sha256": loc.get("sha256", ""),
                        "remote_msg_id": rem["msg_id"],
                        "remote_size": rem["size"],
                    }
                else:
                    actions.append({"op": "upload", "path": path, "local": loc, "prev_remote": None})
                continue
            if loc_changed:
                actions.append({"op": "upload", "path": path, "local": loc, "prev_remote": syn})
            else:
                already_synced[path] = syn
            continue
        rem_changed = (
            (rem is not None and syn is None)
            or (rem is None and syn is not None)
            or (
                rem is not None and syn is not None and (
                    rem.get("msg_id") != syn.get("remote_msg_id")
                    or rem.get("size") != syn.get("remote_size")
                )
            )
        )

        # Neither changed since Synced snapshot
        if not loc_changed and not rem_changed and syn is not None:
            already_synced[path] = syn
            continue

        # Initial adoption: file exists in both places before Synced record exists
        if syn is None and loc is not None and rem is not None:
            if match_same_size and loc.get("size") == rem.get("size"):
                already_synced[path] = {
                    "local_size": loc["size"],
                    "local_mtime": loc["mtime"],
                    "local_sha256": loc.get("sha256", ""),
                    "remote_msg_id": rem["msg_id"],
                    "remote_size": rem["size"],
                }
            else:
                conflicts.append({
                    "path": path,
                    "reason": "both_exist_different" if loc.get("size") != rem.get("size") else "both_exist_unverified",
                    "local": loc,
                    "remote": rem,
                })
            continue

        # Concurrent modification/creation conflict
        if loc_changed and rem_changed:
            if loc is None and rem is None:
                continue  # Both deleted independently
            conflicts.append({
                "path": path,
                "reason": "both_modified",
                "local": loc,
                "remote": rem,
            })
            continue

        # Local only changed
        if loc_changed:
            if loc is not None:
                if loc["size"] > MAX_TELEGRAM_FILE_BYTES:
                    skipped.append({"path": path, "reason": "exceeds_2gb_limit", "size": loc["size"]})
                else:
                    actions.append({"op": "upload", "path": path, "local": loc, "prev_remote": syn})
            else:
                actions.append({"op": "delete_remote", "path": path, "synced": syn})
            continue

        # Remote only changed
        if rem_changed:
            if rem is not None:
                actions.append({"op": "download", "path": path, "remote": rem})
            else:
                actions.append({"op": "delete_local", "path": path, "synced": syn})

    # Mass-deletion guard: never wipe >50% of previously synced files automatically
    delete_count = sum(1 for a in actions if a["op"] in ("delete_local", "delete_remote"))
    mass_delete_blocked = len(synced_tree) >= 2 and delete_count > (len(synced_tree) / 2.0)

    return {
        "actions": actions,
        "conflicts": conflicts,
        "skipped": skipped,
        "unchanged_synced": already_synced,
        "mass_delete_blocked": mass_delete_blocked,
        "delete_count": delete_count,
    }


def _load_mappings() -> list[dict[str, Any]]:
    _ensure_dirs()
    if not os.path.exists(TGDRIVE_MAPPINGS_FILE):
        return []
    try:
        with open(TGDRIVE_MAPPINGS_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
            return data if isinstance(data, list) else []
    except Exception:
        return []


def _save_mappings(mappings: list[dict[str, Any]]) -> None:
    _ensure_dirs()
    atomic_write_json(TGDRIVE_MAPPINGS_FILE, mappings)


def _sync_state_file(mapping_id: str) -> str:
    safe = re.sub(r"[^a-zA-Z0-9_-]", "_", mapping_id)
    return os.path.join(TGDRIVE_SYNC_STATE_DIR, f"{safe}.json")


def _load_sync_state(mapping_id: str) -> dict[str, Any]:
    path = _sync_state_file(mapping_id)
    if not os.path.exists(path):
        return {"synced_tree": {}, "conflicts": [], "logs": []}
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {"synced_tree": {}, "conflicts": [], "logs": []}


def _save_sync_state(mapping_id: str, state: dict[str, Any]) -> None:
    _ensure_dirs()
    state["logs"] = (state.get("logs") or [])[-60:]
    atomic_write_json(_sync_state_file(mapping_id), state)


def _get_sync_lock(mapping_id: str) -> asyncio.Lock:
    lock = _sync_locks.get(mapping_id)
    if lock is None:
        lock = asyncio.Lock()
        _sync_locks[mapping_id] = lock
    return lock


def _append_sync_log(state: dict[str, Any], message: str, level: str = "info") -> None:
    logs = state.setdefault("logs", [])
    logs.append({
        "ts": datetime.now(timezone.utc).isoformat(),
        "level": level,
        "message": message,
    })


async def _scan_remote_tree(client: Any, channel_id: int) -> dict[str, dict[str, Any]]:
    entity = await client.get_entity(channel_id)
    remote_tree: dict[str, dict[str, Any]] = {}
    count = 0
    async for msg in client.iter_messages(entity, limit=2000):
        count += 1
        rec = _extract_file_record(msg, str(channel_id))
        if not rec:
            continue
        rel_path = rec["rel_path"]
        if rel_path in remote_tree:
            remote_tree[rel_path]["duplicate"] = True
            remote_tree[rel_path].setdefault("duplicate_ids", [remote_tree[rel_path]["msg_id"]]).append(rec["id"])
        else:
            remote_tree[rel_path] = {
                "path": rel_path,
                "msg_id": rec["id"],
                "size": rec["size"],
                "name": rec["name"],
                "duplicate": False,
            }
    return remote_tree


async def _atomic_sync_download(client: Any, entity: Any, msg_id: int, dest_path: str) -> None:
    tmp_path = dest_path + SYNC_TMP_SUFFIX
    if os.path.exists(tmp_path):
        raise RuntimeError(f"Stale temp file exists: {tmp_path}")
    os.makedirs(os.path.dirname(dest_path), exist_ok=True)
    msg = await client.get_messages(entity, ids=msg_id)
    if not msg or not msg.media:
        raise FileNotFoundError(f"Telegram message {msg_id} missing media")
    await client.download_media(msg, file=tmp_path)
    if not os.path.exists(tmp_path):
        raise RuntimeError(f"Download produced no file at {tmp_path}")
    os.replace(tmp_path, dest_path)


async def _run_mapping_sync(mapping_id: str) -> dict[str, Any]:
    lock = _get_sync_lock(mapping_id)
    async with lock:
        mappings = _load_mappings()
        mapping = next((m for m in mappings if m.get("id") == mapping_id), None)
        if not mapping:
            raise HTTPException(status_code=404, detail="Sync mapping not found")

        state = _load_sync_state(mapping_id)
        local_dir = mapping["local_path"]
        channel_id = int(mapping["channel_id"])

        if not os.path.isdir(local_dir):
            mapping["status"] = "warning"
            mapping["last_error"] = f"Local folder missing: {local_dir}"
            _save_mappings(mappings)
            _append_sync_log(state, mapping["last_error"], "warning")
            _save_sync_state(mapping_id, state)
            return {"mapping": mapping, "state": state}

        mapping["status"] = "syncing"
        mapping["last_error"] = None
        _save_mappings(mappings)

        try:
            client = await _get_client(require_auth=True)
            entity = await client.get_entity(channel_id)
            remote_tree = await _scan_remote_tree(client, channel_id)
        except HTTPException:
            raise
        except Exception as exc:
            mapping["status"] = "paused"
            mapping["last_error"] = f"Telegram unreachable: {exc}"
            _save_mappings(mappings)
            _append_sync_log(state, mapping["last_error"], "warning")
            _save_sync_state(mapping_id, state)
            return {"mapping": mapping, "state": state}

        synced_tree: dict[str, Any] = state.get("synced_tree") or {}
        prev_local = {
            k: {"size": v.get("local_size"), "mtime": v.get("local_mtime"), "sha256": v.get("local_sha256")}
            for k, v in synced_tree.items()
        }
        local_tree = _scan_local_tree(local_dir, prev_local, skip_unchanged=bool(mapping.get("skip_unchanged")))
        plan = _compute_sync_plan(
            local_tree,
            remote_tree,
            synced_tree,
            match_same_size=bool(mapping.get("match_same_size")),
            sync_mode=str(mapping.get("sync_mode") or "sync"),
        )

        new_synced = dict(plan["unchanged_synced"])
        if plan["mass_delete_blocked"]:
            mapping["status"] = "warning"
            mapping["last_error"] = f"Mass deletion guard aborted {plan['delete_count']} deletions (>50% of synced tree)."
            _append_sync_log(state, mapping["last_error"], "warning")
            state["conflicts"] = plan["conflicts"]
            _save_sync_state(mapping_id, state)
            mapping["last_sync"] = time.time()
            mapping["conflict_count"] = len(plan["conflicts"])
            _save_mappings(mappings)
            return {"mapping": mapping, "state": state, "plan_summary": {"blocked": True}}

        uploaded = 0
        downloaded = 0
        deleted = 0

        for action in plan["actions"]:
            op = action["op"]
            rel_path = action["path"]
            local_abs = os.path.join(local_dir, rel_path.replace("/", os.sep))

            try:
                if op == "upload":
                    caption = f"[td-path:{rel_path}]"
                    sent = await client.send_file(entity, local_abs, caption=caption, force_document=True)
                    prev_msg_id = (action.get("prev_remote") or {}).get("remote_msg_id")
                    if prev_msg_id:
                        try:
                            await client.delete_messages(entity, [prev_msg_id])
                        except Exception:
                            pass
                    rec = _extract_file_record(sent, str(channel_id))
                    new_synced[rel_path] = {
                        "local_size": action["local"]["size"],
                        "local_mtime": action["local"]["mtime"],
                        "local_sha256": action["local"]["sha256"],
                        "remote_msg_id": rec["id"] if rec else sent.id,
                        "remote_size": rec["size"] if rec else action["local"]["size"],
                    }
                    uploaded += 1
                elif op == "download":
                    rem = action["remote"]
                    await _atomic_sync_download(client, entity, rem["msg_id"], local_abs)
                    st = os.stat(local_abs)
                    new_synced[rel_path] = {
                        "local_size": int(st.st_size),
                        "local_mtime": round(float(st.st_mtime), 3),
                        "local_sha256": _compute_file_sha256(local_abs),
                        "remote_msg_id": rem["msg_id"],
                        "remote_size": rem["size"],
                    }
                    downloaded += 1
                elif op == "delete_remote":
                    syn_rec = action["synced"]
                    if syn_rec and syn_rec.get("remote_msg_id"):
                        await client.delete_messages(entity, [syn_rec["remote_msg_id"]])
                    deleted += 1
                elif op == "delete_local":
                    if os.path.exists(local_abs):
                        os.remove(local_abs)
                    deleted += 1
            except FloodWaitError as fw:
                wait_sec = getattr(fw, "seconds", 30)
                mapping["status"] = "paused"
                mapping["last_error"] = f"Telegram cooldown ({wait_sec}s): pausing sync"
                _append_sync_log(state, mapping["last_error"], "warning")
                break
            except Exception as act_err:
                _append_sync_log(state, f"{op} failed for {rel_path}: {act_err}", "error")
                if rel_path in synced_tree:
                    new_synced[rel_path] = synced_tree[rel_path]

        state["synced_tree"] = new_synced
        state["conflicts"] = plan["conflicts"]
        state["skipped"] = plan["skipped"]
        _append_sync_log(
            state,
            f"Sync done: {uploaded} uploaded, {downloaded} downloaded, {deleted} removed, {len(plan['conflicts'])} conflicts.",
            "warning" if plan["conflicts"] else "info",
        )
        _save_sync_state(mapping_id, state)

        if mapping.get("status") == "syncing":
            mapping["status"] = "conflict" if plan["conflicts"] else "idle"
        mapping["last_sync"] = time.time()
        mapping["synced_count"] = len(new_synced)
        mapping["conflict_count"] = len(plan["conflicts"])
        _save_mappings(mappings)
        return {"mapping": mapping, "state": state}


async def tgdrive_sync_loop() -> None:
    """Periodic background reconciler for enabled Telegram Drive Folder Sync mappings."""
    last_run_by_id: dict[str, float] = {}
    while True:
        await asyncio.sleep(30)
        try:
            mappings = _load_mappings()
            enabled = [m for m in mappings if m.get("enabled")]
            if not enabled:
                continue
            now = time.time()
            for m in enabled:
                mid = m.get("id")
                if not mid:
                    continue
                interval = 300 if m.get("skip_unchanged") else 30
                if now - last_run_by_id.get(mid, 0) < interval:
                    continue
                last_run_by_id[mid] = now
                try:
                    await _run_mapping_sync(mid)
                except Exception as exc:
                    logger.debug("Background tgdrive sync skipped for %s: %s", mid, exc)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.debug("tgdrive_sync_loop iteration error: %s", exc)


# ---------------------------------------------------------------------------
# Pydantic Models
# ---------------------------------------------------------------------------

class TgConfigRequest(BaseModel):
    api_id: str
    api_hash: str


class SendCodeRequest(BaseModel):
    phone: str


class VerifyCodeRequest(BaseModel):
    phone: str
    code: str
    phone_code_hash: Optional[str] = None


class VerifyPasswordRequest(BaseModel):
    password: str


class CreateFolderRequest(BaseModel):
    title: str
    about: Optional[str] = "OWS Telegram Drive Folder"


class DeleteFilesRequest(BaseModel):
    folder_id: str
    msg_ids: list[int]


class TransferFilesRequest(BaseModel):
    source_folder_id: str
    target_folder_id: str
    msg_ids: list[int]
    mode: str = "copy"  # copy | move


class SyncMappingRequest(BaseModel):
    local_path: str
    channel_id: str
    channel_title: Optional[str] = None
    sync_mode: str = "backup"  # "backup" (1-way Local -> Telegram) | "sync" (2-way)
    enabled: bool = True
    skip_unchanged: bool = False
    match_same_size: bool = False


class ResolveConflictRequest(BaseModel):
    path: str
    resolution: str  # keep_local | keep_remote | keep_both


# ---------------------------------------------------------------------------
# FastAPI Router Setup
# ---------------------------------------------------------------------------

def setup_tgdrive_routes() -> APIRouter:
    router = APIRouter(prefix="/api/tgdrive", tags=["tgdrive"])

    @router.get("/status")
    async def get_status():
        api_id, api_hash = _get_api_credentials()
        configured = bool(api_id and api_hash)
        authorized = False
        user_info = None

        if configured and TELETHON_AVAILABLE:
            try:
                client = await _get_client(require_auth=False)
                authorized = await client.is_user_authorized()
                if authorized:
                    me = await client.get_me()
                    user_info = {
                        "id": me.id,
                        "first_name": me.first_name or "",
                        "last_name": me.last_name or "",
                        "username": me.username or "",
                        "phone": me.phone or "",
                    }
            except Exception as exc:
                logger.debug("tgdrive status check failed: %s", exc)

        mappings = _load_mappings()
        return {
            "telethon_available": TELETHON_AVAILABLE,
            "configured": configured,
            "authorized": authorized,
            "api_id": str(api_id) if api_id else "",
            "user": user_info,
            "sync_mappings_count": len(mappings),
            "sync_conflicts_count": sum(int(m.get("conflict_count", 0) or 0) for m in mappings),
        }

    @router.post("/config")
    async def save_config(body: TgConfigRequest):
        clean_id = body.api_id.strip()
        clean_hash = body.api_hash.strip()
        if not clean_id.isdigit() or not clean_hash:
            raise HTTPException(status_code=400, detail="Valid numeric API ID and API Hash are required.")
        cfg = _load_config()
        cfg["api_id"] = encrypt(clean_id)
        cfg["api_hash"] = encrypt(clean_hash)
        cfg.setdefault("active_session", "default")
        _save_config(cfg)
        await shutdown_tgdrive()
        return {"success": True}

    @router.post("/auth/send-code")
    async def send_code(body: SendCodeRequest):
        phone = body.phone.strip()
        if not phone:
            raise HTTPException(status_code=400, detail="Phone number is required (e.g. +62812...).")
        client = await _get_client(require_auth=False)
        sent = await client.send_code_request(phone)
        _pending_phone_hash[phone] = sent.phone_code_hash
        return {"success": True, "phone_code_hash": sent.phone_code_hash}

    @router.post("/auth/verify-code")
    async def verify_code(body: VerifyCodeRequest):
        phone = body.phone.strip()
        code = body.code.strip()
        phone_hash = body.phone_code_hash or _pending_phone_hash.get(phone)
        client = await _get_client(require_auth=False)
        try:
            await client.sign_in(phone=phone, code=code, phone_code_hash=phone_hash)
            _pending_phone_hash.pop(phone, None)
            return {"success": True, "status": "authorized"}
        except SessionPasswordNeededError:
            return {"success": True, "status": "password_required"}
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Code verification failed: {exc}")

    @router.post("/auth/verify-password")
    async def verify_password(body: VerifyPasswordRequest):
        client = await _get_client(require_auth=False)
        try:
            await client.sign_in(password=body.password)
            return {"success": True, "status": "authorized"}
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"2FA password rejected: {exc}")

    @router.post("/auth/qr-start")
    async def qr_start():
        global _pending_qr_login
        client = await _get_client(require_auth=False)
        if await client.is_user_authorized():
            return {"success": True, "status": "authorized"}
        _pending_qr_login = await client.qr_login()
        qr_url = _pending_qr_login.url

        qr_b64 = ""
        try:
            import qrcode

            img = qrcode.make(qr_url)
            buf = io.BytesIO()
            img.save(buf, format="PNG")
            qr_b64 = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")
        except Exception:
            pass
        return {"success": True, "qr_url": qr_url, "qr_image": qr_b64}

    @router.get("/auth/qr-poll")
    async def qr_poll():
        global _pending_qr_login
        client = await _get_client(require_auth=False)
        if await client.is_user_authorized():
            _pending_qr_login = None
            return {"status": "authorized"}
        if _pending_qr_login is None:
            return {"status": "idle"}
        try:
            await asyncio.wait_for(_pending_qr_login.wait(), timeout=0.4)
            _pending_qr_login = None
            return {"status": "authorized"}
        except asyncio.TimeoutError:
            return {"status": "pending"}
        except SessionPasswordNeededError:
            _pending_qr_login = None
            return {"status": "password_required"}
        except Exception as exc:
            _pending_qr_login = None
            return {"status": "expired", "detail": str(exc)}

    @router.post("/logout")
    async def logout():
        global _pending_qr_login
        _pending_qr_login = None
        if TELETHON_AVAILABLE:
            try:
                client = await _get_client(require_auth=False)
                if await client.is_user_authorized():
                    await client.log_out()
                await shutdown_tgdrive()
            except Exception as exc:
                logger.warning("tgdrive logout warning: %s", exc)
        return {"success": True}

    @router.get("/folders")
    async def list_folders():
        client = await _get_client(require_auth=True)
        folders = [{"id": "me", "name": "Saved Messages", "type": "saved", "about": "Personal Telegram cloud storage"}]
        try:
            dialogs = await client.get_dialogs(limit=150)
            for dlg in dialogs:
                ent = dlg.entity
                if dlg.is_channel and (
                    getattr(ent, "creator", False)
                    or getattr(ent, "admin_rights", None)
                    or not getattr(ent, "broadcast", True)
                ):
                    folders.append({
                        "id": str(dlg.id),
                        "name": dlg.title or f"Channel {dlg.id}",
                        "type": "channel",
                        "username": getattr(ent, "username", None),
                        "about": "",
                    })
        except Exception as exc:
            logger.error("Error listing tgdrive folders: %s", exc)
            raise HTTPException(status_code=500, detail=f"Failed to list Telegram folders: {exc}")
        return {"folders": folders}

    @router.post("/folders")
    async def create_folder(body: CreateFolderRequest):
        title = body.title.strip()
        if not title:
            raise HTTPException(status_code=400, detail="Folder name is required.")
        client = await _get_client(require_auth=True)
        res = await client(
            functions.channels.CreateChannelRequest(
                title=title,
                about=(body.about or "OWS Telegram Drive Folder").strip(),
                megagroup=False,
            )
        )
        chats = getattr(res, "chats", []) or []
        if not chats:
            raise HTTPException(status_code=500, detail="Telegram did not return created channel details.")
        ch = chats[0]
        # Convert positive channel id into marked peer dialog id (-100...)
        peer_id = int(f"-100{ch.id}")
        return {
            "success": True,
            "folder": {
                "id": str(peer_id),
                "name": getattr(ch, "title", title),
                "type": "channel",
            },
        }

    @router.get("/files")
    async def list_files(
        folder_id: str = Query("me"),
        q: str = Query(""),
        category: str = Query("all"),
        offset_id: int = Query(0),
        limit: int = Query(60, ge=1, le=200),
    ):
        client = await _get_client(require_auth=True)
        entity = await client.get_entity(_parse_folder_target(folder_id))
        q_lower = q.strip().lower()
        cat_filter = category.strip().lower() or "all"

        items: list[dict[str, Any]] = []
        last_msg_id = 0
        scanned = 0
        max_scan = limit * 4

        async for msg in client.iter_messages(entity, limit=max_scan, offset_id=offset_id):
            scanned += 1
            last_msg_id = msg.id
            rec = _extract_file_record(msg, folder_id)
            if not rec:
                continue
            if cat_filter != "all" and rec["category"] != cat_filter:
                continue
            if q_lower and q_lower not in rec["name"].lower() and q_lower not in rec["rel_path"].lower() and q_lower not in (rec["caption"] or "").lower():
                continue
            items.append(rec)
            if len(items) >= limit:
                break

        return {
            "files": items,
            "folder_id": str(folder_id),
            "next_offset_id": last_msg_id if scanned >= max_scan or len(items) >= limit else 0,
        }

    @router.get("/thumb/{folder_id}/{msg_id}")
    async def get_thumbnail(folder_id: str, msg_id: int):
        _ensure_dirs()
        safe_folder = re.sub(r"[^a-zA-Z0-9_-]", "_", str(folder_id))
        thumb_path = os.path.join(TGDRIVE_THUMBS_DIR, f"{safe_folder}_{msg_id}.jpg")
        if os.path.exists(thumb_path) and os.path.getsize(thumb_path) > 0:
            with open(thumb_path, "rb") as f:
                return Response(content=f.read(), media_type="image/jpeg")

        client = await _get_client(require_auth=True)
        entity = await client.get_entity(_parse_folder_target(folder_id))
        msg = await client.get_messages(entity, ids=msg_id)
        if not msg or not msg.media:
            raise HTTPException(status_code=404, detail="Media message not found")

        saved = await client.download_media(msg, file=thumb_path, thumb=-1)
        if not saved or not os.path.exists(thumb_path):
            raise HTTPException(status_code=404, detail="Thumbnail unavailable")
        with open(thumb_path, "rb") as f:
            return Response(content=f.read(), media_type="image/jpeg")

    @router.get("/download/{folder_id}/{msg_id}")
    async def download_or_stream(
        folder_id: str,
        msg_id: int,
        request: Request,
        download: int = Query(0),
    ):
        client = await _get_client(require_auth=True)
        entity = await client.get_entity(_parse_folder_target(folder_id))
        msg = await client.get_messages(entity, ids=msg_id)
        rec = _extract_file_record(msg, folder_id)
        if not rec:
            raise HTTPException(status_code=404, detail="File not found in Telegram message")

        # Telegram Photos don't support byte-offset MTProto streaming the same way Documents do
        if getattr(msg, "photo", None) and not getattr(msg, "document", None):
            buf = io.BytesIO()
            await client.download_media(msg, file=buf)
            raw = buf.getvalue()
            headers = {}
            if download:
                headers["Content-Disposition"] = f'attachment; filename="{rec["name"]}"'
            return Response(content=raw, media_type="image/jpeg", headers=headers)

        total_size = rec["size"]
        range_header = request.headers.get("range")
        start, end, is_partial = _parse_range_header(range_header, total_size)
        chunk_bytes = (end - start + 1) if total_size > 0 else 0

        # Telethon iter_download requires offset to be 4KB-aligned when seeking
        aligned_offset = (start // 4096) * 4096
        leading_skip = start - aligned_offset

        async def _stream_gen():
            nonlocal leading_skip
            remaining = chunk_bytes
            try:
                async for chunk in client.iter_download(
                    msg.media,
                    offset=aligned_offset,
                    chunk_size=131072,
                ):
                    if not chunk:
                        break
                    if leading_skip > 0:
                        if len(chunk) <= leading_skip:
                            leading_skip -= len(chunk)
                            continue
                        chunk = chunk[leading_skip:]
                        leading_skip = 0
                    if total_size > 0 and len(chunk) > remaining:
                        chunk = chunk[:remaining]
                    if chunk:
                        yield chunk
                        remaining -= len(chunk)
                    if total_size > 0 and remaining <= 0:
                        break
            except asyncio.CancelledError:
                return
            except Exception as err:
                logger.warning("tgdrive stream interrupted for %s/%s: %s", folder_id, msg_id, err)

        def _content_disposition(kind: str, fname: str) -> str:
            safe_ascii = (fname or "file").encode("ascii", "ignore").decode("ascii").replace('"', "'").strip() or "file"
            from urllib.parse import quote
            utf8_name = quote(fname or safe_ascii, safe="")
            return f"{kind}; filename=\"{safe_ascii}\"; filename*=UTF-8''{utf8_name}"

        effective_mime = rec["mime_type"] or "application/octet-stream"
        if rec.get("category") == "pdf" or (rec.get("name") or "").lower().endswith(".pdf"):
            effective_mime = "application/pdf"

        headers: dict[str, str] = {
            "Accept-Ranges": "bytes",
            "Content-Type": effective_mime,
            "Content-Disposition": _content_disposition("attachment" if download else "inline", rec["name"]),
        }
        if total_size > 0:
            headers["Content-Length"] = str(chunk_bytes)
        if is_partial and total_size > 0:
            headers["Content-Range"] = f"bytes {start}-{end}/{total_size}"

        return StreamingResponse(
            _stream_gen(),
            status_code=206 if is_partial else 200,
            headers=headers,
            media_type=effective_mime,
        )

    @router.post("/upload")
    async def upload_file(
        folder_id: str = Form("me"),
        rel_path: str = Form(""),
        caption: str = Form(""),
        file: UploadFile = File(...),
    ):
        _ensure_dirs()
        client = await _get_client(require_auth=True)
        entity = await client.get_entity(_parse_folder_target(folder_id))

        orig_name = os.path.basename(file.filename or "upload.bin")
        tmp_path = os.path.join(TGDRIVE_TMP_DIR, f"{uuid.uuid4().hex}_{orig_name}")
        transfer_id = uuid.uuid4().hex[:12]
        written = 0

        try:
            with open(tmp_path, "wb") as out_f:
                while True:
                    chunk = await file.read(1024 * 1024)
                    if not chunk:
                        break
                    written += len(chunk)
                    if written > MAX_TELEGRAM_FILE_BYTES:
                        raise HTTPException(
                            status_code=413,
                            detail="File exceeds Telegram's 2,000,000,000 byte limit.",
                        )
                    out_f.write(chunk)

            _record_transfer(transfer_id, "upload", orig_name, written, 0, "active")

            def _progress(sent_bytes: int, total_bytes: int) -> None:
                _record_transfer(transfer_id, "upload", orig_name, total_bytes or written, sent_bytes, "active")

            tag = f"[td-path:{rel_path.strip()}]" if rel_path.strip() else ""
            full_caption = f"{caption.strip()} {tag}".strip()

            sent_msg = await client.send_file(
                entity,
                tmp_path,
                caption=full_caption,
                force_document=True,
                progress_callback=_progress,
            )
            _record_transfer(transfer_id, "upload", orig_name, written, written, "done")
            return {
                "success": True,
                "transfer_id": transfer_id,
                "file": _extract_file_record(sent_msg, folder_id),
            }
        except HTTPException:
            _record_transfer(transfer_id, "upload", orig_name, written, 0, "error", "Size limit exceeded")
            raise
        except Exception as exc:
            _record_transfer(transfer_id, "upload", orig_name, written, 0, "error", str(exc))
            raise HTTPException(status_code=500, detail=f"Telegram upload failed: {exc}")
        finally:
            try:
                if os.path.exists(tmp_path):
                    os.remove(tmp_path)
            except Exception:
                pass

    @router.get("/transfers")
    async def list_transfers():
        with _transfers_guard:
            items = sorted(_transfers.values(), key=lambda x: x.get("updated_at", 0), reverse=True)
        return {"transfers": items[:20]}

    @router.post("/files/delete")
    async def delete_files(body: DeleteFilesRequest):
        if not body.msg_ids:
            return {"success": True, "deleted": 0}
        client = await _get_client(require_auth=True)
        entity = await client.get_entity(_parse_folder_target(body.folder_id))
        await client.delete_messages(entity, body.msg_ids)
        return {"success": True, "deleted": len(body.msg_ids)}

    @router.post("/files/transfer")
    async def copy_or_move_files(body: TransferFilesRequest):
        if not body.msg_ids:
            return {"success": True, "count": 0}
        client = await _get_client(require_auth=True)
        src_entity = await client.get_entity(_parse_folder_target(body.source_folder_id))
        dst_entity = await client.get_entity(_parse_folder_target(body.target_folder_id))
        await client.forward_messages(dst_entity, body.msg_ids, from_peer=src_entity, drop_author=True)
        if body.mode == "move" and str(body.source_folder_id) != str(body.target_folder_id):
            await client.delete_messages(src_entity, body.msg_ids)
        return {"success": True, "count": len(body.msg_ids), "mode": body.mode}

    # --- Folder Sync endpoints ------------------------------------------------

    @router.get("/sync/browse")
    async def browse_local_folders(path: str = Query("")):
        """Browse local Windows/POSIX directories for selecting Folder Sync targets."""
        target = path.strip()
        if not target:
            drives = []
            if os.name == "nt":
                for letter in string.ascii_uppercase:
                    drive_path = f"{letter}:\\"
                    if os.path.exists(drive_path):
                        drives.append({"name": drive_path, "path": drive_path})
            else:
                drives.append({"name": "/", "path": "/"})
            home_dir = os.path.expanduser("~")
            return {"current": "", "parent": "", "dirs": [{"name": "Home Folder", "path": home_dir}, *drives]}

        abs_path = os.path.abspath(target)
        if not os.path.isdir(abs_path):
            raise HTTPException(status_code=400, detail="Directory does not exist")
        parent = os.path.dirname(abs_path.rstrip("\\/"))
        if parent == abs_path:
            parent = ""
        dirs = []
        try:
            with os.scandir(abs_path) as entries:
                for entry in entries:
                    if entry.is_dir(follow_symlinks=False) and not entry.name.startswith("."):
                        dirs.append({"name": entry.name, "path": entry.path})
        except PermissionError:
            pass
        dirs.sort(key=lambda d: d["name"].lower())
        return {"current": abs_path, "parent": parent, "dirs": dirs[:120]}

    @router.get("/sync/mappings")
    async def get_sync_mappings():
        mappings = _load_mappings()
        enriched = []
        for m in mappings:
            st = _load_sync_state(m["id"])
            enriched.append({
                **m,
                "conflicts": st.get("conflicts") or [],
                "skipped": st.get("skipped") or [],
                "logs": (st.get("logs") or [])[-15:],
            })
        return {"mappings": enriched}

    @router.post("/sync/mappings")
    async def create_sync_mapping(body: SyncMappingRequest):
        local_abs = os.path.abspath(body.local_path.strip())
        if not os.path.isdir(local_abs):
            raise HTTPException(status_code=400, detail="Local folder does not exist.")
        if body.channel_id == "me":
            raise HTTPException(status_code=400, detail="Folder Sync maps a Telegram Channel, not Saved Messages.")

        mappings = _load_mappings()
        for existing in mappings:
            if str(existing.get("channel_id")) == str(body.channel_id):
                raise HTTPException(status_code=400, detail="That Telegram channel is already mapped to a local folder.")
            if _mappings_overlap(existing["local_path"], local_abs):
                raise HTTPException(status_code=400, detail="Mapped folders cannot overlap or be nested inside another mapping.")

        mode = str(body.sync_mode or "sync").strip().lower()
        if mode not in ("backup", "sync"):
            raise HTTPException(status_code=400, detail="sync_mode must be 'backup' or 'sync'.")

        mapping_id = f"sync_{uuid.uuid4().hex[:10]}"
        record = {
            "id": mapping_id,
            "local_path": local_abs,
            "channel_id": str(body.channel_id),
            "channel_title": body.channel_title or f"Channel {body.channel_id}",
            "sync_mode": mode,
            "enabled": body.enabled,
            "skip_unchanged": body.skip_unchanged,
            "match_same_size": body.match_same_size,
            "status": "idle",
            "last_sync": None,
            "last_error": None,
            "synced_count": 0,
            "conflict_count": 0,
        }
        mappings.append(record)
        _save_mappings(mappings)
        _save_sync_state(mapping_id, {"synced_tree": {}, "conflicts": [], "logs": []})
        return {"success": True, "mapping": record}

    @router.delete("/sync/mappings/{mapping_id}")
    async def delete_sync_mapping(mapping_id: str):
        mappings = [m for m in _load_mappings() if m.get("id") != mapping_id]
        _save_mappings(mappings)
        st_file = _sync_state_file(mapping_id)
        if os.path.exists(st_file):
            os.remove(st_file)
        return {"success": True}

    @router.post("/sync/mappings/{mapping_id}/toggle")
    async def toggle_sync_mapping(mapping_id: str):
        mappings = _load_mappings()
        target = next((m for m in mappings if m.get("id") == mapping_id), None)
        if not target:
            raise HTTPException(status_code=404, detail="Mapping not found")
        target["enabled"] = not bool(target.get("enabled"))
        _save_mappings(mappings)
        return {"success": True, "mapping": target}

    @router.post("/sync/mappings/{mapping_id}/run")
    async def run_sync_mapping(mapping_id: str):
        return await _run_mapping_sync(mapping_id)

    @router.post("/sync/conflicts/{mapping_id}/resolve")
    async def resolve_sync_conflict(mapping_id: str, body: ResolveConflictRequest):
        if body.resolution not in ("keep_local", "keep_remote", "keep_both"):
            raise HTTPException(status_code=400, detail="Invalid resolution option.")

        mappings = _load_mappings()
        mapping = next((m for m in mappings if m.get("id") == mapping_id), None)
        if not mapping:
            raise HTTPException(status_code=404, detail="Mapping not found")

        state = _load_sync_state(mapping_id)
        conflicts = state.get("conflicts") or []
        conflict = next((c for c in conflicts if c.get("path") == body.path), None)
        if not conflict:
            raise HTTPException(status_code=404, detail="Conflict entry not found")

        client = await _get_client(require_auth=True)
        channel_id = int(mapping["channel_id"])
        entity = await client.get_entity(channel_id)
        local_abs = os.path.join(mapping["local_path"], body.path.replace("/", os.sep))
        synced_tree = state.setdefault("synced_tree", {})

        loc = conflict.get("local")
        rem = conflict.get("remote")

        if body.resolution == "keep_local":
            if loc and os.path.exists(local_abs):
                sent = await client.send_file(entity, local_abs, caption=f"[td-path:{body.path}]", force_document=True)
                if rem and rem.get("msg_id"):
                    try:
                        await client.delete_messages(entity, [rem["msg_id"]])
                    except Exception:
                        pass
                rec = _extract_file_record(sent, str(channel_id))
                synced_tree[body.path] = {
                    "local_size": loc["size"],
                    "local_mtime": loc["mtime"],
                    "local_sha256": loc.get("sha256", ""),
                    "remote_msg_id": rec["id"] if rec else sent.id,
                    "remote_size": rec["size"] if rec else loc["size"],
                }
            elif rem and rem.get("msg_id"):
                await client.delete_messages(entity, [rem["msg_id"]])
                synced_tree.pop(body.path, None)
        elif body.resolution == "keep_remote":
            if rem and rem.get("msg_id"):
                await _atomic_sync_download(client, entity, rem["msg_id"], local_abs)
                st = os.stat(local_abs)
                synced_tree[body.path] = {
                    "local_size": int(st.st_size),
                    "local_mtime": round(float(st.st_mtime), 3),
                    "local_sha256": _compute_file_sha256(local_abs),
                    "remote_msg_id": rem["msg_id"],
                    "remote_size": rem["size"],
                }
            else:
                if os.path.exists(local_abs):
                    os.remove(local_abs)
                synced_tree.pop(body.path, None)
        elif body.resolution == "keep_both":
            if rem and rem.get("msg_id"):
                stem, ext = os.path.splitext(local_abs)
                copy_dest = f"{stem}.remote-conflict-{rem['msg_id']}{ext}"
                await _atomic_sync_download(client, entity, rem["msg_id"], copy_dest)
            if loc and os.path.exists(local_abs):
                sent = await client.send_file(entity, local_abs, caption=f"[td-path:{body.path}]", force_document=True)
                rec = _extract_file_record(sent, str(channel_id))
                synced_tree[body.path] = {
                    "local_size": loc["size"],
                    "local_mtime": loc["mtime"],
                    "local_sha256": loc.get("sha256", ""),
                    "remote_msg_id": rec["id"] if rec else sent.id,
                    "remote_size": rec["size"] if rec else loc["size"],
                }

        state["conflicts"] = [c for c in conflicts if c.get("path") != body.path]
        _append_sync_log(state, f"Resolved conflict for {body.path}: {body.resolution}")
        _save_sync_state(mapping_id, state)

        mapping["conflict_count"] = len(state["conflicts"])
        mapping["status"] = "conflict" if state["conflicts"] else "idle"
        mapping["synced_count"] = len(synced_tree)
        _save_mappings(mappings)
        return {"success": True, "mapping": mapping, "conflicts": state["conflicts"]}

    return router
