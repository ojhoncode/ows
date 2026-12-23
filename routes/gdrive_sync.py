"""Google Drive 3-way Folder Sync routes & background reconciler.

Mirrors Telegram Drive's Folder Sync workflow:
- Local <-> Google Drive Folder 3-way reconciliation (local, remote, synced snapshot)
- Multi-account aware (each mapping binds to one connected Google Drive account + folder)
- Mass-deletion guard (>50% delete threshold), atomic temp downloads, safe remote Trash
- Explicit conflict resolution: keep_local, keep_remote, keep_both
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import mimetypes
import os
import re
import time
import uuid
from datetime import datetime, timezone
from typing import Any, Optional

import httpx
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from core.atomic_io import atomic_write_json
from routes.gdrive_routes import (
    GOOGLE_DRIVE_API,
    _fetch_account_quota,
    _get_valid_account_access_token,
    _load_creds,
)
from src.constants import DATA_DIR

logger = logging.getLogger(__name__)

GDRIVE_SYNC_DIR = os.path.join(DATA_DIR, "gdrive_sync")
GDRIVE_SYNC_STATE_DIR = os.path.join(GDRIVE_SYNC_DIR, "sync_state")
GDRIVE_MAPPINGS_FILE = os.path.join(GDRIVE_SYNC_DIR, "sync_mappings.json")

SYNC_TMP_SUFFIX = ".gd-sync-tmp"
CONFLICT_MARKER = ".remote-conflict-"
SIMPLE_UPLOAD_LIMIT = 5 * 1024 * 1024  # 5 MiB (use resumable upload above this)
MAX_SYNC_LOG_ENTRIES = 25
FOLDER_MIME = "application/vnd.google-apps.folder"
GOOGLE_APPS_PREFIX = "application/vnd.google-apps."

_sync_locks: dict[str, asyncio.Lock] = {}
_sync_locks_loop: Optional[asyncio.AbstractEventLoop] = None


def _ensure_dirs() -> None:
    os.makedirs(GDRIVE_SYNC_DIR, exist_ok=True)
    os.makedirs(GDRIVE_SYNC_STATE_DIR, exist_ok=True)


def _get_mapping_lock(mapping_id: str) -> asyncio.Lock:
    global _sync_locks_loop
    loop = asyncio.get_running_loop()
    if _sync_locks_loop is not loop:
        _sync_locks.clear()
        _sync_locks_loop = loop
    lock = _sync_locks.get(mapping_id)
    if lock is None:
        lock = asyncio.Lock()
        _sync_locks[mapping_id] = lock
    return lock


def _is_safe_sync_rel_path(rel_path: str) -> bool:
    """Validate relative POSIX sync path across Windows/Linux filesystems."""
    if not rel_path or rel_path.startswith("/") or rel_path.startswith("\\"):
        return False
    if "\x00" in rel_path or "\\" in rel_path:
        return False
    parts = rel_path.split("/")
    for part in parts:
        if not part or part in (".", ".."):
            return False
        if any(ord(ch) < 32 for ch in part):
            return False
    return True


def _mappings_overlap(path_a: str, path_b: str) -> bool:
    norm_a = os.path.normcase(os.path.realpath(path_a))
    norm_b = os.path.normcase(os.path.realpath(path_b))
    try:
        common = os.path.commonpath([norm_a, norm_b])
    except ValueError:
        return False
    return common in (norm_a, norm_b)


def _escape_drive_q(value: str) -> str:
    return value.replace("\\", "\\\\").replace("'", "\\'")


def _compute_file_md5(path: str) -> str:
    h = hashlib.md5()
    with open(path, "rb") as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _scan_local_tree(
    local_root: str,
    prev_synced: dict[str, dict[str, Any]],
    skip_unchanged: bool = True,
) -> dict[str, dict[str, Any]]:
    tree: dict[str, dict[str, Any]] = {}
    if not os.path.isdir(local_root):
        return tree
    for dp, dns, fns in os.walk(local_root):
        dns[:] = [d for d in dns if d not in ("__pycache__", ".git", ".Trash")]
        for fn in fns:
            if fn.endswith(SYNC_TMP_SUFFIX) or CONFLICT_MARKER in fn:
                continue
            if fn in (".DS_Store", "Thumbs.db", "desktop.ini"):
                continue
            full_path = os.path.join(dp, fn)
            if not os.path.isfile(full_path):
                continue
            rel_path = os.path.relpath(full_path, local_root).replace(os.sep, "/")
            if not _is_safe_sync_rel_path(rel_path):
                continue
            try:
                st = os.stat(full_path)
            except OSError:
                continue
            size = int(st.st_size)
            mtime = round(float(st.st_mtime), 3)
            cached = prev_synced.get(rel_path)
            if (
                skip_unchanged
                and cached
                and cached.get("local_size") == size
                and cached.get("local_mtime") == mtime
                and cached.get("local_md5")
            ):
                md5_hex = str(cached["local_md5"])
            else:
                try:
                    md5_hex = _compute_file_md5(full_path)
                except OSError:
                    continue
            tree[rel_path] = {
                "path": rel_path,
                "size": size,
                "mtime": mtime,
                "md5": md5_hex,
            }
    return tree


def _pick_pool_account(
    quotas: list[dict[str, Any]],
    file_size: int,
    preferred_email: Optional[str] = None,
    preferred_existing_size: int = 0,
) -> Optional[str]:
    """Select an eligible Storage Pool account with enough free space.

    Keeps an existing file on `preferred_email` when the incremental size delta fits.
    Otherwise chooses the healthy account with the largest free quota.
    """
    healthy = [q for q in quotas if isinstance(q, dict) and q.get("status") == "ok" and q.get("email")]
    if not healthy:
        return None
    if preferred_email:
        pref = next((q for q in healthy if q["email"] == preferred_email), None)
        if pref is not None:
            needed = max(0, int(file_size) - int(preferred_existing_size or 0))
            if int(pref.get("free") or 0) >= needed:
                return str(pref["email"])
    eligible = [q for q in healthy if int(q.get("free") or 0) >= int(file_size)]
    if not eligible:
        return None
    eligible.sort(key=lambda q: int(q.get("free") or 0), reverse=True)
    return str(eligible[0]["email"])


def _is_pool_mode(mapping: dict[str, Any]) -> bool:
    return str(mapping.get("account_email") or "").strip().lower() == "auto"


def _compute_account_breakdown(synced_tree: dict[str, dict[str, Any]], default_email: str) -> dict[str, int]:
    counts: dict[str, int] = {}
    for meta in (synced_tree or {}).values():
        em = str(meta.get("remote_account_email") or default_email or "").strip()
        if em and em != "auto":
            counts[em] = counts.get(em, 0) + 1
    return counts


async def _find_root_folder_by_name(client: httpx.AsyncClient, token: str, folder_name: str) -> Optional[str]:
    q = (
        f"'root' in parents and name = '{_escape_drive_q(folder_name)}' "
        f"and mimeType = '{FOLDER_MIME}' and trashed = false"
    )
    resp = await client.get(
        f"{GOOGLE_DRIVE_API}/files",
        params={"q": q, "fields": "files(id,name)", "pageSize": 10},
        headers={"Authorization": f"Bearer {token}"},
    )
    if resp.status_code != 200:
        raise RuntimeError(f"Drive folder lookup failed ({resp.status_code}): {resp.text[:200]}")
    files = resp.json().get("files") or []
    return str(files[0]["id"]) if files else None


async def _ensure_pool_root_folder(
    client: httpx.AsyncClient,
    token: str,
    email: str,
    pool_root_name: str,
    pool_root_ids: dict[str, str],
) -> str:
    cached = pool_root_ids.get(email)
    if cached:
        # Verify cached folder still exists and is not trashed
        check = await client.get(
            f"{GOOGLE_DRIVE_API}/files/{cached}",
            params={"fields": "id,trashed"},
            headers={"Authorization": f"Bearer {token}"},
        )
        if check.status_code == 200 and not check.json().get("trashed"):
            return cached
        pool_root_ids.pop(email, None)

    found = await _find_root_folder_by_name(client, token, pool_root_name)
    if found:
        pool_root_ids[email] = found
        return found

    resp = await client.post(
        f"{GOOGLE_DRIVE_API}/files",
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        params={"fields": "id,name"},
        json={"name": pool_root_name, "mimeType": FOLDER_MIME, "parents": ["root"]},
    )
    if resp.status_code not in (200, 201):
        raise RuntimeError(f"Failed to create pool folder '{pool_root_name}' on {email}: {resp.status_code} {resp.text[:200]}")
    fid = str(resp.json()["id"])
    pool_root_ids[email] = fid
    return fid


def _compute_sync_plan(
    local_tree: dict[str, dict[str, Any]],
    remote_tree: dict[str, dict[str, Any]],
    synced_tree: dict[str, dict[str, Any]],
    match_same_size: bool = False,
    sync_mode: str = "sync",
) -> dict[str, Any]:
    """Build a safe reconciliation plan across Local, Remote, and Synced snapshots.

    When sync_mode == "backup", operates strictly 1-way (Local -> Google Drive):
    uploads new/modified local files, never downloads remote files, and never
    deletes remote files when removed locally.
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
                loc is not None
                and syn is not None
                and (
                    loc.get("size") != syn.get("local_size")
                    or (
                        loc.get("md5")
                        and syn.get("local_md5")
                        and loc.get("md5") != syn.get("local_md5")
                    )
                )
            )
        )

        if is_backup:
            if loc is None:
                # Local file removed or never existed locally: preserve remote backup copy.
                if syn is not None and rem is not None:
                    already_synced[path] = syn
                continue
            if rem is None:
                # New local file (or remote copy missing): upload to Drive.
                actions.append({"op": "upload", "path": path, "local": loc, "prev_remote": None})
                continue
            if syn is None:
                same_md5 = bool(loc.get("md5") and rem.get("md5") and loc.get("md5") == rem.get("md5"))
                same_size = loc.get("size") == rem.get("size")
                if same_md5 or (match_same_size and same_size):
                    already_synced[path] = {
                        "local_size": loc["size"],
                        "local_mtime": loc["mtime"],
                        "local_md5": loc.get("md5", ""),
                        "remote_file_id": rem["file_id"],
                        "remote_account_email": rem.get("account_email", ""),
                        "remote_size": rem["size"],
                        "remote_md5": rem.get("md5", ""),
                        "remote_modified_time": rem.get("modified_time", ""),
                    }
                else:
                    actions.append({
                        "op": "upload",
                        "path": path,
                        "local": loc,
                        "prev_remote": {
                            "remote_file_id": rem["file_id"],
                            "remote_account_email": rem.get("account_email", ""),
                            "remote_size": rem["size"],
                        },
                    })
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
                rem is not None
                and syn is not None
                and (
                    rem.get("file_id") != syn.get("remote_file_id")
                    or rem.get("size") != syn.get("remote_size")
                    or (
                        rem.get("md5")
                        and syn.get("remote_md5")
                        and rem.get("md5") != syn.get("remote_md5")
                    )
                    or (
                        not rem.get("md5")
                        and rem.get("modified_time")
                        and syn.get("remote_modified_time")
                        and rem.get("modified_time") != syn.get("remote_modified_time")
                    )
                )
            )
        )

        # Neither changed since last synced snapshot
        if not loc_changed and not rem_changed and syn is not None:
            already_synced[path] = syn
            continue

        # Initial adoption when file exists in both places before snapshot exists
        if syn is None and loc is not None and rem is not None:
            same_md5 = bool(loc.get("md5") and rem.get("md5") and loc.get("md5") == rem.get("md5"))
            same_size = loc.get("size") == rem.get("size")
            if same_md5 or (match_same_size and same_size):
                already_synced[path] = {
                    "local_size": loc["size"],
                    "local_mtime": loc["mtime"],
                    "local_md5": loc.get("md5", ""),
                    "remote_file_id": rem["file_id"],
                    "remote_account_email": rem.get("account_email", ""),
                    "remote_size": rem["size"],
                    "remote_md5": rem.get("md5", ""),
                    "remote_modified_time": rem.get("modified_time", ""),
                }
            else:
                conflicts.append({
                    "path": path,
                    "reason": "both_exist_different" if not same_size else "both_exist_unverified",
                    "local": loc,
                    "remote": rem,
                })
            continue

        # Concurrent modification / creation conflict
        if loc_changed and rem_changed:
            if loc is None and rem is None:
                continue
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
    if not os.path.exists(GDRIVE_MAPPINGS_FILE):
        return []
    try:
        with open(GDRIVE_MAPPINGS_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
            return data if isinstance(data, list) else []
    except Exception:
        return []


def _save_mappings(mappings: list[dict[str, Any]]) -> None:
    _ensure_dirs()
    atomic_write_json(GDRIVE_MAPPINGS_FILE, mappings)


def _sync_state_file(mapping_id: str) -> str:
    safe = re.sub(r"[^a-zA-Z0-9_-]", "_", mapping_id)
    return os.path.join(GDRIVE_SYNC_STATE_DIR, f"{safe}.json")


def _load_sync_state(mapping_id: str) -> dict[str, Any]:
    path = _sync_state_file(mapping_id)
    if not os.path.exists(path):
        return {"synced_tree": {}, "conflicts": [], "logs": []}
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
            return data if isinstance(data, dict) else {"synced_tree": {}, "conflicts": [], "logs": []}
    except Exception:
        return {"synced_tree": {}, "conflicts": [], "logs": []}


def _save_sync_state(mapping_id: str, state: dict[str, Any]) -> None:
    _ensure_dirs()
    atomic_write_json(_sync_state_file(mapping_id), state)


def _append_log(state: dict[str, Any], message: str) -> None:
    logs = state.setdefault("logs", [])
    ts = datetime.now(timezone.utc).isoformat()
    logs.append({"ts": ts, "message": message})
    if len(logs) > MAX_SYNC_LOG_ENTRIES:
        del logs[:-MAX_SYNC_LOG_ENTRIES]


# ---------------------------------------------------------------------------
# Google Drive API helpers
# ---------------------------------------------------------------------------

async def _list_drive_children(client: httpx.AsyncClient, token: str, parent_id: str) -> list[dict[str, Any]]:
    files: list[dict[str, Any]] = []
    page_token: Optional[str] = None
    headers = {"Authorization": f"Bearer {token}"}
    q = f"'{_escape_drive_q(parent_id)}' in parents and trashed = false"
    while True:
        params: dict[str, Any] = {
            "q": q,
            "fields": "nextPageToken,files(id,name,mimeType,size,md5Checksum,modifiedTime)",
            "pageSize": 1000,
        }
        if page_token:
            params["pageToken"] = page_token
        resp = await client.get(f"{GOOGLE_DRIVE_API}/files", params=params, headers=headers)
        if resp.status_code != 200:
            raise RuntimeError(f"Drive list failed ({resp.status_code}): {resp.text[:250]}")
        data = resp.json()
        files.extend(data.get("files") or [])
        page_token = data.get("nextPageToken")
        if not page_token:
            break
    return files


async def _scan_remote_tree(
    client: httpx.AsyncClient,
    token: str,
    root_folder_id: str,
    account_email: str = "",
) -> tuple[dict[str, dict[str, Any]], dict[str, str]]:
    """Recursively scan a Google Drive folder.

    Returns (remote_files_by_rel_path, remote_folder_ids_by_rel_path).
    Google Docs/Sheets/Slides virtual files are skipped safely.
    """
    tree: dict[str, dict[str, Any]] = {}
    folder_map: dict[str, str] = {"": root_folder_id}

    async def _walk(parent_id: str, prefix: str) -> None:
        children = await _list_drive_children(client, token, parent_id)
        for item in children:
            name = str(item.get("name") or "")
            if not name or name.endswith(SYNC_TMP_SUFFIX) or CONFLICT_MARKER in name:
                continue
            rel = f"{prefix}/{name}" if prefix else name
            if not _is_safe_sync_rel_path(rel):
                continue
            mime = str(item.get("mimeType") or "")
            if mime == FOLDER_MIME:
                if rel not in folder_map:
                    folder_map[rel] = str(item["id"])
                await _walk(str(item["id"]), rel)
                continue
            if mime.startswith(GOOGLE_APPS_PREFIX):
                continue
            entry = {
                "path": rel,
                "file_id": str(item["id"]),
                "account_email": account_email,
                "size": int(item.get("size") or 0),
                "md5": str(item.get("md5Checksum") or "").lower(),
                "modified_time": str(item.get("modifiedTime") or ""),
                "mime_type": mime,
            }
            if rel in tree:
                tree[rel]["duplicate"] = True
            else:
                tree[rel] = entry

    await _walk(root_folder_id, "")
    return tree, folder_map


async def _ensure_remote_folder(
    client: httpx.AsyncClient,
    token: str,
    rel_dir: str,
    folder_map: dict[str, str],
    root_folder_id: str,
) -> str:
    if not rel_dir:
        return root_folder_id
    if rel_dir in folder_map:
        return folder_map[rel_dir]
    parts = rel_dir.split("/")
    parent_rel = "/".join(parts[:-1])
    parent_id = await _ensure_remote_folder(client, token, parent_rel, folder_map, root_folder_id)
    folder_name = parts[-1]
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    resp = await client.post(
        f"{GOOGLE_DRIVE_API}/files",
        headers=headers,
        params={"fields": "id,name"},
        json={"name": folder_name, "mimeType": FOLDER_MIME, "parents": [parent_id]},
    )
    if resp.status_code not in (200, 201):
        raise RuntimeError(f"Failed to create Drive folder '{rel_dir}': {resp.status_code} {resp.text[:200]}")
    fid = str(resp.json()["id"])
    folder_map[rel_dir] = fid
    return fid


async def _upload_local_file(
    client: httpx.AsyncClient,
    token: str,
    local_path: str,
    file_name: str,
    parent_id: str,
    existing_file_id: Optional[str] = None,
) -> dict[str, Any]:
    """Upload a new file or overwrite an existing Drive file_id. Uses resumable upload for >5 MiB."""
    size = os.path.getsize(local_path)
    mime_type = mimetypes.guess_type(file_name)[0] or "application/octet-stream"
    fields = "id,name,size,md5Checksum,modifiedTime"

    if size <= SIMPLE_UPLOAD_LIMIT:
        with open(local_path, "rb") as f:
            content = f.read()
        boundary = f"ows_gd_sync_{uuid.uuid4().hex}"
        meta: dict[str, Any] = {"name": file_name}
        if not existing_file_id:
            meta["parents"] = [parent_id]
        body = (
            f"--{boundary}\r\n"
            f"Content-Type: application/json; charset=UTF-8\r\n\r\n"
            f"{json.dumps(meta)}\r\n"
            f"--{boundary}\r\n"
            f"Content-Type: {mime_type}\r\n\r\n"
        ).encode("utf-8") + content + f"\r\n--{boundary}--\r\n".encode("utf-8")
        headers = {
            "Authorization": f"Bearer {token}",
            "Content-Type": f"multipart/related; boundary={boundary}",
        }
        if existing_file_id:
            url = f"https://www.googleapis.com/upload/drive/v3/files/{existing_file_id}?uploadType=multipart&fields={fields}"
            resp = await client.patch(url, content=body, headers=headers, timeout=120)
        else:
            url = f"https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields={fields}"
            resp = await client.post(url, content=body, headers=headers, timeout=120)
        if resp.status_code not in (200, 201):
            raise RuntimeError(f"Drive upload failed ({resp.status_code}): {resp.text[:250]}")
        return resp.json()

    # Resumable upload for large files
    meta = {"name": file_name}
    if not existing_file_id:
        meta["parents"] = [parent_id]
    init_headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": mime_type,
        "X-Upload-Content-Length": str(size),
    }
    if existing_file_id:
        init_url = f"https://www.googleapis.com/upload/drive/v3/files/{existing_file_id}?uploadType=resumable&fields={fields}"
        init_resp = await client.patch(init_url, json=meta, headers=init_headers, timeout=60)
    else:
        init_url = f"https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields={fields}"
        init_resp = await client.post(init_url, json=meta, headers=init_headers, timeout=60)
    if init_resp.status_code not in (200, 201):
        raise RuntimeError(f"Drive resumable init failed ({init_resp.status_code}): {init_resp.text[:250]}")
    upload_url = init_resp.headers.get("Location")
    if not upload_url:
        raise RuntimeError("Drive resumable init returned no upload Location")

    with open(local_path, "rb") as f:
        data = f.read()
    put_resp = await client.put(
        upload_url,
        content=data,
        headers={
            "Content-Type": mime_type,
            "Content-Length": str(size),
        },
        timeout=300,
    )
    if put_resp.status_code not in (200, 201):
        raise RuntimeError(f"Drive resumable upload failed ({put_resp.status_code}): {put_resp.text[:250]}")
    return put_resp.json()


async def _download_remote_file(
    client: httpx.AsyncClient,
    token: str,
    file_id: str,
    dest_path: str,
) -> dict[str, Any]:
    os.makedirs(os.path.dirname(dest_path), exist_ok=True)
    tmp_path = f"{dest_path}{SYNC_TMP_SUFFIX}"
    headers = {"Authorization": f"Bearer {token}"}
    async with client.stream("GET", f"{GOOGLE_DRIVE_API}/files/{file_id}?alt=media", headers=headers, timeout=300) as resp:
        if resp.status_code != 200:
            raise RuntimeError(f"Drive download failed ({resp.status_code})")
        with open(tmp_path, "wb") as out:
            async for chunk in resp.aiter_bytes(256 * 1024):
                out.write(chunk)
    os.replace(tmp_path, dest_path)
    st = os.stat(dest_path)
    return {
        "size": int(st.st_size),
        "mtime": round(float(st.st_mtime), 3),
        "md5": _compute_file_md5(dest_path),
    }


async def _trash_remote_file(client: httpx.AsyncClient, token: str, file_id: str) -> None:
    resp = await client.patch(
        f"{GOOGLE_DRIVE_API}/files/{file_id}",
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        json={"trashed": True},
        timeout=30,
    )
    if resp.status_code not in (200, 204, 404):
        raise RuntimeError(f"Drive trash failed ({resp.status_code}): {resp.text[:200]}")


# ---------------------------------------------------------------------------
# Sync execution engine
# ---------------------------------------------------------------------------

def _update_mapping_record(mapping_id: str, **fields: Any) -> Optional[dict[str, Any]]:
    mappings = _load_mappings()
    updated = None
    for m in mappings:
        if m.get("id") == mapping_id:
            m.update(fields)
            updated = m
            break
    if updated is not None:
        _save_mappings(mappings)
    return updated


async def _run_mapping_sync(mapping_id: str) -> dict[str, Any]:
    lock = _get_mapping_lock(mapping_id)
    if lock.locked():
        return {"ok": False, "status": "syncing", "message": "Sync already running for this mapping."}

    async with lock:
        mappings = _load_mappings()
        mapping = next((m for m in mappings if m.get("id") == mapping_id), None)
        if not mapping:
            raise HTTPException(status_code=404, detail="Sync mapping not found.")

        local_root = str(mapping.get("local_path") or "")
        account_email = str(mapping.get("account_email") or "")
        folder_id = str(mapping.get("folder_id") or "root")
        pool_mode = _is_pool_mode(mapping)
        pool_root_name = str(mapping.get("folder_name") or os.path.basename(local_root) or "OWS Sync").strip()

        if not os.path.isdir(local_root):
            _update_mapping_record(mapping_id, status="error", last_error=f"Local folder missing: {local_root}")
            return {"ok": False, "status": "error", "error": "Local folder missing."}

        creds = _load_creds()
        accounts = creds.get("accounts") or {}
        if pool_mode and not accounts:
            err = "No Google Drive accounts connected for Auto (Storage Pool)."
            _update_mapping_record(mapping_id, status="error", last_error=err)
            return {"ok": False, "status": "error", "error": err}

        tokens_by_email: dict[str, str] = {}
        quotas: list[dict[str, Any]] = []
        if pool_mode:
            quota_results = await asyncio.gather(
                *[_fetch_account_quota(creds, em) for em in accounts.keys()],
                return_exceptions=True,
            )
            quotas = [q for q in quota_results if isinstance(q, dict) and q.get("status") == "ok"]
            for q in quotas:
                em = str(q["email"])
                try:
                    tokens_by_email[em] = await _get_valid_account_access_token(creds, em)
                except HTTPException:
                    continue
            quotas = [q for q in quotas if q.get("email") in tokens_by_email]
            if not quotas:
                err = "No healthy Google Drive accounts available in Storage Pool."
                _update_mapping_record(mapping_id, status="error", last_error=err)
                return {"ok": False, "status": "error", "error": err}
        else:
            try:
                tokens_by_email[account_email] = await _get_valid_account_access_token(creds, account_email)
            except HTTPException as he:
                err = f"Auth required for {account_email}: {he.detail}"
                _update_mapping_record(mapping_id, status="error", last_error=err)
                return {"ok": False, "status": "error", "error": err}

        state = _load_sync_state(mapping_id)
        prev_synced: dict[str, dict[str, Any]] = dict(state.get("synced_tree") or {})
        pool_root_ids: dict[str, str] = dict(state.get("pool_root_ids") or {})
        _update_mapping_record(mapping_id, status="syncing", last_error="")

        try:
            local_tree = await asyncio.to_thread(
                _scan_local_tree,
                local_root,
                prev_synced,
                bool(mapping.get("skip_unchanged", True)),
            )

            async with httpx.AsyncClient(timeout=60) as client:
                folder_maps: dict[str, dict[str, str]] = {}
                root_ids_by_email: dict[str, str] = {}
                remote_tree: dict[str, dict[str, Any]] = {}

                if pool_mode:
                    for em, tok in tokens_by_email.items():
                        cached_rid = pool_root_ids.get(em)
                        found_rid = None
                        if cached_rid:
                            chk = await client.get(
                                f"{GOOGLE_DRIVE_API}/files/{cached_rid}",
                                params={"fields": "id,trashed"},
                                headers={"Authorization": f"Bearer {tok}"},
                            )
                            if chk.status_code == 200 and not chk.json().get("trashed"):
                                found_rid = cached_rid
                            else:
                                pool_root_ids.pop(em, None)
                        if not found_rid:
                            found_rid = await _find_root_folder_by_name(client, tok, pool_root_name)
                            if found_rid:
                                pool_root_ids[em] = found_rid
                        if not found_rid:
                            folder_maps[em] = {}
                            continue
                        root_ids_by_email[em] = found_rid
                        acc_tree, acc_fmap = await _scan_remote_tree(client, tok, found_rid, em)
                        folder_maps[em] = acc_fmap
                        for rel, entry in acc_tree.items():
                            if rel in remote_tree:
                                remote_tree[rel]["duplicate"] = True
                            else:
                                remote_tree[rel] = entry
                else:
                    tok = tokens_by_email[account_email]
                    remote_tree, single_fmap = await _scan_remote_tree(client, tok, folder_id, account_email)
                    folder_maps[account_email] = single_fmap
                    root_ids_by_email[account_email] = folder_id

                plan = _compute_sync_plan(
                    local_tree,
                    remote_tree,
                    prev_synced,
                    match_same_size=bool(mapping.get("match_same_size", False)),
                    sync_mode=str(mapping.get("sync_mode") or "sync"),
                )

                new_synced = dict(plan["unchanged_synced"])
                uploaded = 0
                downloaded = 0
                deleted = 0
                errors: list[str] = []

                if plan["mass_delete_blocked"]:
                    msg = f"Mass-deletion guard blocked {plan['delete_count']} pending deletions (>50% of synced files)."
                    _append_log(state, msg)
                    state["conflicts"] = plan["conflicts"]
                    state["synced_tree"] = {**prev_synced, **new_synced}
                    state["pool_root_ids"] = pool_root_ids
                    _save_sync_state(mapping_id, state)
                    _update_mapping_record(
                        mapping_id,
                        status="blocked",
                        last_error=msg,
                        last_sync=time.time(),
                    )
                    return {
                        "ok": False,
                        "status": "blocked",
                        "error": msg,
                        "conflicts": len(plan["conflicts"]),
                    }

                for act in plan["actions"]:
                    op = act["op"]
                    rel_path = act["path"]
                    local_fp = os.path.join(local_root, *rel_path.split("/"))
                    rel_dir = "/".join(rel_path.split("/")[:-1])
                    fname = rel_path.split("/")[-1]
                    try:
                        if op == "upload":
                            loc_meta = act["local"]
                            prev_rem = act.get("prev_remote") or {}
                            prev_fid = prev_rem.get("remote_file_id") if prev_rem else None
                            prev_em = str(prev_rem.get("remote_account_email") or ("" if pool_mode else account_email))
                            prev_sz = int(prev_rem.get("remote_size") or 0)

                            if pool_mode:
                                target_em = _pick_pool_account(quotas, loc_meta["size"], prev_em or None, prev_sz)
                                if not target_em:
                                    raise RuntimeError(
                                        f"All Storage Pool accounts are full for {fname} ({loc_meta['size']} bytes)"
                                    )
                                tok = tokens_by_email[target_em]
                                root_rid = await _ensure_pool_root_folder(client, tok, target_em, pool_root_name, pool_root_ids)
                                root_ids_by_email[target_em] = root_rid
                                fmap = folder_maps.setdefault(target_em, {"": root_rid})
                                if "" not in fmap:
                                    fmap[""] = root_rid
                                # Only PATCH in-place if staying on the same account; otherwise upload new & trash old
                                existing_id = prev_fid if (prev_fid and target_em == prev_em) else None
                            else:
                                target_em = account_email
                                tok = tokens_by_email[target_em]
                                root_rid = root_ids_by_email[target_em]
                                fmap = folder_maps[target_em]
                                existing_id = prev_fid

                            parent_id = await _ensure_remote_folder(client, tok, rel_dir, fmap, root_rid)
                            up = await _upload_local_file(client, tok, local_fp, fname, parent_id, existing_id)

                            if pool_mode:
                                quota_obj = next((q for q in quotas if q.get("email") == target_em), None)
                                if quota_obj is not None:
                                    consumed = max(0, loc_meta["size"] - (prev_sz if existing_id else 0))
                                    quota_obj["free"] = max(0, int(quota_obj.get("free") or 0) - consumed)
                                if prev_fid and prev_em and prev_em != target_em and prev_em in tokens_by_email:
                                    try:
                                        await _trash_remote_file(client, tokens_by_email[prev_em], str(prev_fid))
                                    except Exception as tr_exc:
                                        logger.warning("Failed to trash migrated file %s on %s: %s", rel_path, prev_em, tr_exc)

                            new_synced[rel_path] = {
                                "local_size": loc_meta["size"],
                                "local_mtime": loc_meta["mtime"],
                                "local_md5": loc_meta["md5"],
                                "remote_file_id": str(up["id"]),
                                "remote_account_email": target_em,
                                "remote_size": int(up.get("size") or loc_meta["size"]),
                                "remote_md5": str(up.get("md5Checksum") or loc_meta["md5"]).lower(),
                                "remote_modified_time": str(up.get("modifiedTime") or ""),
                            }
                            uploaded += 1
                        elif op == "download":
                            rem_meta = act["remote"]
                            target_em = str(rem_meta.get("account_email") or account_email)
                            tok = tokens_by_email.get(target_em)
                            if not tok:
                                tok = await _get_valid_account_access_token(creds, target_em)
                                tokens_by_email[target_em] = tok
                            dl = await _download_remote_file(client, tok, rem_meta["file_id"], local_fp)
                            new_synced[rel_path] = {
                                "local_size": dl["size"],
                                "local_mtime": dl["mtime"],
                                "local_md5": dl["md5"],
                                "remote_file_id": rem_meta["file_id"],
                                "remote_account_email": target_em,
                                "remote_size": rem_meta["size"],
                                "remote_md5": rem_meta.get("md5", ""),
                                "remote_modified_time": rem_meta.get("modified_time", ""),
                            }
                            downloaded += 1
                        elif op == "delete_remote":
                            syn = act.get("synced") or {}
                            fid = syn.get("remote_file_id")
                            target_em = str(syn.get("remote_account_email") or account_email)
                            if fid and target_em in tokens_by_email:
                                await _trash_remote_file(client, tokens_by_email[target_em], str(fid))
                            elif fid and target_em != "auto":
                                tok = await _get_valid_account_access_token(creds, target_em)
                                await _trash_remote_file(client, tok, str(fid))
                            deleted += 1
                        elif op == "delete_local":
                            if os.path.isfile(local_fp):
                                os.remove(local_fp)
                            deleted += 1
                    except Exception as exc:
                        logger.warning("gdrive sync action %s failed on %s: %s", op, rel_path, exc)
                        errors.append(f"{op} {rel_path}: {exc}")
                        if rel_path in prev_synced:
                            new_synced[rel_path] = prev_synced[rel_path]

                # Preserve snapshot entries for unresolved conflicts so we don't lose track
                for c in plan["conflicts"]:
                    cp = c["path"]
                    if cp in prev_synced and cp not in new_synced:
                        new_synced[cp] = prev_synced[cp]

                state["synced_tree"] = new_synced
                state["conflicts"] = plan["conflicts"]
                state["pool_root_ids"] = pool_root_ids
                summary = f"Sync done: {uploaded} up, {downloaded} down, {deleted} del, {len(plan['conflicts'])} conflict(s)"
                if errors:
                    summary += f", {len(errors)} error(s)"
                _append_log(state, summary)
                _save_sync_state(mapping_id, state)

                status = "conflict" if plan["conflicts"] else ("error" if errors else "idle")
                last_err = "; ".join(errors[:2]) if errors else ""
                _update_mapping_record(
                    mapping_id,
                    status=status,
                    last_sync=time.time(),
                    last_error=last_err,
                )
                return {
                    "ok": len(errors) == 0,
                    "status": status,
                    "uploaded": uploaded,
                    "downloaded": downloaded,
                    "deleted": deleted,
                    "conflicts": len(plan["conflicts"]),
                    "errors": errors,
                }
        except Exception as exc:
            err = str(exc)
            logger.exception("gdrive sync failed for %s", mapping_id)
            _append_log(state, f"Sync failed: {err}")
            _save_sync_state(mapping_id, state)
            _update_mapping_record(mapping_id, status="error", last_error=err, last_sync=time.time())
            return {"ok": False, "status": "error", "error": err}


async def _resolve_conflict(mapping_id: str, rel_path: str, resolution: str) -> dict[str, Any]:
    lock = _get_mapping_lock(mapping_id)
    async with lock:
        mappings = _load_mappings()
        mapping = next((m for m in mappings if m.get("id") == mapping_id), None)
        if not mapping:
            raise HTTPException(status_code=404, detail="Sync mapping not found.")

        state = _load_sync_state(mapping_id)
        conflicts = state.get("conflicts") or []
        target = next((c for c in conflicts if c.get("path") == rel_path), None)
        if not target:
            raise HTTPException(status_code=404, detail="Conflict entry not found.")

        local_root = str(mapping["local_path"])
        local_fp = os.path.join(local_root, *rel_path.split("/"))
        rel_dir = "/".join(rel_path.split("/")[:-1])
        fname = rel_path.split("/")[-1]
        pool_mode = _is_pool_mode(mapping)
        pool_root_name = str(mapping.get("folder_name") or os.path.basename(local_root) or "OWS Sync").strip()
        rem = target.get("remote") or {}
        loc = target.get("local")
        account_email = str(rem.get("account_email") or mapping["account_email"])
        root_folder_id = str(mapping.get("folder_id") or "root")

        creds = _load_creds()
        pool_root_ids: dict[str, str] = dict(state.get("pool_root_ids") or {})

        async with httpx.AsyncClient(timeout=120) as client:
            if account_email == "auto":
                accounts = creds.get("accounts") or {}
                q_res = await asyncio.gather(*[_fetch_account_quota(creds, em) for em in accounts.keys()], return_exceptions=True)
                quotas = [q for q in q_res if isinstance(q, dict) and q.get("status") == "ok"]
                fsize = int((loc or {}).get("size") or 0)
                picked = _pick_pool_account(quotas, fsize)
                if not picked:
                    raise HTTPException(status_code=400, detail="No healthy Google Drive account with free space.")
                account_email = picked

            token = await _get_valid_account_access_token(creds, account_email)
            if pool_mode:
                root_folder_id = await _ensure_pool_root_folder(client, token, account_email, pool_root_name, pool_root_ids)
                state["pool_root_ids"] = pool_root_ids

            synced_tree = state.setdefault("synced_tree", {})

            if resolution == "keep_local":
                if loc and os.path.isfile(local_fp):
                    _, folder_map = await _scan_remote_tree(client, token, root_folder_id, account_email)
                    parent_id = await _ensure_remote_folder(client, token, rel_dir, folder_map, root_folder_id)
                    existing_id = rem.get("file_id") if rem else None
                    up = await _upload_local_file(client, token, local_fp, fname, parent_id, existing_id)
                    st = os.stat(local_fp)
                    md5_hex = _compute_file_md5(local_fp)
                    synced_tree[rel_path] = {
                        "local_size": int(st.st_size),
                        "local_mtime": round(float(st.st_mtime), 3),
                        "local_md5": md5_hex,
                        "remote_file_id": str(up["id"]),
                        "remote_account_email": account_email,
                        "remote_size": int(up.get("size") or st.st_size),
                        "remote_md5": str(up.get("md5Checksum") or md5_hex).lower(),
                        "remote_modified_time": str(up.get("modifiedTime") or ""),
                    }
                elif rem and rem.get("file_id"):
                    await _trash_remote_file(client, token, str(rem["file_id"]))
                    synced_tree.pop(rel_path, None)
            elif resolution == "keep_remote":
                if rem and rem.get("file_id"):
                    dl = await _download_remote_file(client, token, str(rem["file_id"]), local_fp)
                    synced_tree[rel_path] = {
                        "local_size": dl["size"],
                        "local_mtime": dl["mtime"],
                        "local_md5": dl["md5"],
                        "remote_file_id": str(rem["file_id"]),
                        "remote_account_email": account_email,
                        "remote_size": int(rem.get("size") or dl["size"]),
                        "remote_md5": str(rem.get("md5") or "").lower(),
                        "remote_modified_time": str(rem.get("modified_time") or ""),
                    }
                else:
                    if os.path.isfile(local_fp):
                        os.remove(local_fp)
                    synced_tree.pop(rel_path, None)
            elif resolution == "keep_both":
                if rem and rem.get("file_id"):
                    stamp = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
                    stem, ext = os.path.splitext(fname)
                    conflict_name = f"{stem}{CONFLICT_MARKER}{stamp}{ext}"
                    conflict_fp = os.path.join(os.path.dirname(local_fp), conflict_name)
                    await _download_remote_file(client, token, str(rem["file_id"]), conflict_fp)
                if loc and os.path.isfile(local_fp):
                    _, folder_map = await _scan_remote_tree(client, token, root_folder_id, account_email)
                    parent_id = await _ensure_remote_folder(client, token, rel_dir, folder_map, root_folder_id)
                    existing_id = rem.get("file_id") if rem else None
                    up = await _upload_local_file(client, token, local_fp, fname, parent_id, existing_id)
                    st = os.stat(local_fp)
                    md5_hex = _compute_file_md5(local_fp)
                    synced_tree[rel_path] = {
                        "local_size": int(st.st_size),
                        "local_mtime": round(float(st.st_mtime), 3),
                        "local_md5": md5_hex,
                        "remote_file_id": str(up["id"]),
                        "remote_account_email": account_email,
                        "remote_size": int(up.get("size") or st.st_size),
                        "remote_md5": str(up.get("md5Checksum") or md5_hex).lower(),
                        "remote_modified_time": str(up.get("modifiedTime") or ""),
                    }

            state["conflicts"] = [c for c in conflicts if c.get("path") != rel_path]
            _append_log(state, f"Conflict resolved ({resolution}): {rel_path}")
            _save_sync_state(mapping_id, state)
            new_status = "conflict" if state["conflicts"] else "idle"
            _update_mapping_record(mapping_id, status=new_status, last_error="")
            return {"ok": True, "remaining_conflicts": len(state["conflicts"])}


# ---------------------------------------------------------------------------
# Background loop
# ---------------------------------------------------------------------------

async def gdrive_sync_loop() -> None:
    """Periodic background reconciler for enabled Google Drive Folder Sync mappings."""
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
                mid = str(m.get("id") or "")
                if not mid:
                    continue
                interval = 300 if m.get("skip_unchanged", True) else 30
                if now - last_run_by_id.get(mid, 0) < interval:
                    continue
                last_run_by_id[mid] = now
                try:
                    await _run_mapping_sync(mid)
                except Exception as exc:
                    logger.warning("gdrive_sync_loop error on %s: %s", mid, exc)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("gdrive_sync_loop outer error: %s", exc)


# ---------------------------------------------------------------------------
# FastAPI Router
# ---------------------------------------------------------------------------

class GDriveSyncMappingRequest(BaseModel):
    local_path: str
    account_email: str
    folder_id: str = "root"
    folder_name: str = "My Drive"
    sync_mode: str = "backup"  # "backup" (1-way Local -> Drive) | "sync" (2-way)
    enabled: bool = True
    skip_unchanged: bool = True
    match_same_size: bool = False


class GDriveResolveConflictRequest(BaseModel):
    path: str
    resolution: str


def setup_gdrive_sync_routes() -> APIRouter:
    router = APIRouter(prefix="/api/gdrive/sync", tags=["gdrive-sync"])

    @router.get("/browse")
    async def browse_local_folders(path: str = Query("")):
        """Browse local Windows/POSIX directories for selecting Folder Sync targets."""
        target = path.strip()
        if not target:
            if os.name == "nt":
                drives = []
                for letter in "CDEFGHIJKLMNOPQRSTUVWXYZ":
                    root = f"{letter}:\\"
                    if os.path.exists(root):
                        drives.append({"name": f"Local Disk ({letter}:)", "path": root})
                home = os.path.expanduser("~")
                dirs = [{"name": "Home", "path": home}] + drives
                return {"current": "", "parent": "", "dirs": dirs}
            target = os.path.expanduser("~")
        target = os.path.abspath(target)
        if not os.path.isdir(target):
            raise HTTPException(status_code=400, detail="Directory does not exist.")
        dirs = []
        try:
            with os.scandir(target) as it:
                for entry in sorted(it, key=lambda e: e.name.lower()):
                    try:
                        if entry.is_dir(follow_symlinks=False) and not entry.name.startswith("."):
                            dirs.append({"name": entry.name, "path": entry.path})
                    except OSError:
                        continue
        except PermissionError:
            raise HTTPException(status_code=403, detail="Permission denied for this directory.")
        parent = os.path.dirname(target)
        if parent == target:
            parent = ""
        return {"current": target, "parent": parent, "dirs": dirs}

    @router.get("/remote-folders")
    async def list_remote_folders(
        account_email: str = Query(...),
        parent_id: str = Query("root"),
    ):
        """List folders inside a Google Drive account for the Folder Sync target picker."""
        creds = _load_creds()
        token = await _get_valid_account_access_token(creds, account_email.strip())
        q = f"'{_escape_drive_q(parent_id)}' in parents and mimeType = '{FOLDER_MIME}' and trashed = false"
        async with httpx.AsyncClient(timeout=20) as client:
            resp = await client.get(
                f"{GOOGLE_DRIVE_API}/files",
                params={"q": q, "fields": "files(id,name)", "pageSize": 200, "orderBy": "name"},
                headers={"Authorization": f"Bearer {token}"},
            )
        if resp.status_code != 200:
            raise HTTPException(status_code=resp.status_code, detail=f"Failed to list Drive folders: {resp.text[:250]}")
        return {"folders": resp.json().get("files") or []}

    @router.get("/mappings")
    async def get_sync_mappings():
        mappings = _load_mappings()
        enriched = []
        for m in mappings:
            state = _load_sync_state(str(m.get("id") or ""))
            st_tree = state.get("synced_tree") or {}
            enriched.append({
                **m,
                "synced_count": len(st_tree),
                "account_breakdown": _compute_account_breakdown(st_tree, str(m.get("account_email") or "")),
                "conflicts": state.get("conflicts") or [],
                "logs": (state.get("logs") or [])[-6:],
            })
        return {"mappings": enriched}

    @router.post("/mappings")
    async def create_sync_mapping(body: GDriveSyncMappingRequest):
        local_abs = os.path.abspath(body.local_path.strip())
        if not os.path.isdir(local_abs):
            raise HTTPException(status_code=400, detail="Local folder does not exist.")
        email = body.account_email.strip()
        creds = _load_creds()
        accounts = creds.get("accounts") or {}
        if email.lower() == "auto":
            if not accounts:
                raise HTTPException(status_code=400, detail="Connect at least one Google Drive account first.")
            email = "auto"
            folder_id = "pool"
            folder_name = (body.folder_name or os.path.basename(local_abs) or "OWS Sync").strip()
        else:
            if email not in accounts:
                raise HTTPException(status_code=400, detail=f"Google Drive account '{email}' is not connected.")
            folder_id = (body.folder_id or "root").strip()
            folder_name = (body.folder_name or "My Drive").strip()

        mappings = _load_mappings()
        for existing in mappings:
            if _mappings_overlap(existing.get("local_path", ""), local_abs):
                raise HTTPException(
                    status_code=400,
                    detail=f"Local folder overlaps with existing mapping: {existing.get('local_path')}",
                )

        mode = str(body.sync_mode or "sync").strip().lower()
        if mode not in ("backup", "sync"):
            raise HTTPException(status_code=400, detail="sync_mode must be 'backup' or 'sync'.")

        mapping = {
            "id": uuid.uuid4().hex[:12],
            "local_path": local_abs,
            "account_email": email,
            "folder_id": folder_id,
            "folder_name": folder_name,
            "sync_mode": mode,
            "enabled": bool(body.enabled),
            "skip_unchanged": bool(body.skip_unchanged),
            "match_same_size": bool(body.match_same_size),
            "status": "idle",
            "last_sync": None,
            "last_error": "",
            "created_at": time.time(),
        }
        mappings.append(mapping)
        _save_mappings(mappings)
        return {"ok": True, "mapping": mapping}

    @router.delete("/mappings/{mapping_id}")
    async def delete_sync_mapping(mapping_id: str):
        mappings = _load_mappings()
        filtered = [m for m in mappings if m.get("id") != mapping_id]
        if len(filtered) == len(mappings):
            raise HTTPException(status_code=404, detail="Sync mapping not found.")
        _save_mappings(filtered)
        sf = _sync_state_file(mapping_id)
        if os.path.exists(sf):
            try:
                os.remove(sf)
            except OSError:
                pass
        return {"ok": True}

    @router.post("/mappings/{mapping_id}/toggle")
    async def toggle_sync_mapping(mapping_id: str):
        mappings = _load_mappings()
        target = next((m for m in mappings if m.get("id") == mapping_id), None)
        if not target:
            raise HTTPException(status_code=404, detail="Sync mapping not found.")
        target["enabled"] = not bool(target.get("enabled", True))
        _save_mappings(mappings)
        return {"ok": True, "enabled": target["enabled"]}

    @router.post("/mappings/{mapping_id}/run")
    async def run_sync_mapping(mapping_id: str):
        return await _run_mapping_sync(mapping_id)

    @router.post("/conflicts/{mapping_id}/resolve")
    async def resolve_sync_conflict(mapping_id: str, body: GDriveResolveConflictRequest):
        if body.resolution not in ("keep_local", "keep_remote", "keep_both"):
            raise HTTPException(status_code=400, detail="Invalid resolution option.")
        return await _resolve_conflict(mapping_id, body.path, body.resolution)

    return router
