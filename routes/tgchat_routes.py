"""Telegram Chat integration routes (reuses TGDrive Telethon MTProto session).

Provides user-to-user messaging, community group member discovery, @username
search, file attachments, 1-click save to Telegram Drive, and SSE live updates
inside the OWS Telegram hub ([ Drive | Chat ]).
"""

from __future__ import annotations

import asyncio
import json
import logging
import mimetypes
import os
import re
import tempfile
import time
from datetime import timezone
from typing import Any, Optional
from urllib.parse import quote

from fastapi import APIRouter, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel

from core.atomic_io import atomic_write_json
from routes import tgdrive_routes as tgd
from src.constants import DATA_DIR

logger = logging.getLogger(__name__)

DEFAULT_OWS_GROUP = "https://t.me/+v2kw9zZ8eWAxNDNl"
DEFAULT_OWS_TITLE = "OWSquad"
TGCHAT_DIR = os.path.join(DATA_DIR, "tgchat")
TGCHAT_TMP_DIR = os.path.join(TGCHAT_DIR, "tmp")
TGCHAT_CONFIG_FILE = os.path.join(TGCHAT_DIR, "config.json")

MAX_CHAT_UPLOAD_BYTES = 100 * 1024 * 1024  # 100 MB per chat attachment
_MEMBERS_CACHE_TTL = 60.0

_subscribers_lock: Optional[asyncio.Lock] = None
_subscribers_loop: Optional[asyncio.AbstractEventLoop] = None
_sse_subscribers: set[asyncio.Queue] = set()
_handler_client_id: Optional[int] = None
_members_cache: dict[str, tuple[float, list[dict[str, Any]]]] = {}

_INVITE_RE = re.compile(r"(?:https?://)?(?:t\.me|telegram\.me)/(?:\+|joinchat/)([A-Za-z0-9_-]+)", re.I)
_TME_USER_RE = re.compile(r"(?:https?://)?(?:t\.me|telegram\.me)/([A-Za-z][A-Za-z0-9_]{3,31})/?$", re.I)


def _ensure_dirs() -> None:
    os.makedirs(TGCHAT_DIR, exist_ok=True)
    os.makedirs(TGCHAT_TMP_DIR, exist_ok=True)


def _get_sub_lock() -> asyncio.Lock:
    global _subscribers_lock, _subscribers_loop
    loop = asyncio.get_running_loop()
    if _subscribers_lock is None or _subscribers_loop is not loop:
        _subscribers_lock = asyncio.Lock()
        _subscribers_loop = loop
    return _subscribers_lock


def _marked_dialog_id(entity: Any) -> str:
    """Convert a Telethon Channel/Chat/User entity to its marked dialog ID string."""
    if not entity:
        return ""
    raw_id = str(getattr(entity, "id", "") or "")
    if not raw_id:
        return ""
    if hasattr(entity, "broadcast") or hasattr(entity, "megagroup"):
        return raw_id if raw_id.startswith("-100") else f"-100{raw_id.lstrip('-')}"
    if hasattr(entity, "participants_count") or type(entity).__name__ == "Chat":
        return raw_id if raw_id.startswith("-") else f"-{raw_id}"
    return raw_id


def _match_ows_dialog(
    did: str,
    title: str,
    uname: str,
    ows_group_id: str,
    ows_group_ref: str,
    is_deactivated: bool = False,
) -> bool:
    if is_deactivated:
        return False
    # Once the exact ID from the invite link is known, match strictly by ID so
    # old migrated or duplicate groups with the same title never appear twice.
    if ows_group_id:
        return did == ows_group_id
    if ows_group_ref and not ows_group_ref.startswith("http") and uname and uname.lower() == ows_group_ref:
        return True
    if title and title.strip().lower() == DEFAULT_OWS_TITLE.lower():
        return True
    return False


async def _resolve_ows_group_from_invite(client: Any, cfg: dict[str, Any]) -> tuple[str, str]:
    """Auto-detect if user already joined the configured invite-link group and cache its ID."""
    if cfg.get("ows_group_id"):
        return str(cfg["ows_group_id"]), str(cfg.get("ows_group_title") or DEFAULT_OWS_TITLE)
    raw_ref = str(cfg.get("ows_group") or DEFAULT_OWS_GROUP).strip()
    try:
        kind, norm = normalize_group_ref(raw_ref)
    except ValueError:
        return "", ""
    if kind == "invite" and tgd.functions is not None:
        try:
            inv = await client(tgd.functions.messages.CheckChatInviteRequest(norm))
            chat = getattr(inv, "chat", None)
            if chat is not None:
                mid = _marked_dialog_id(chat)
                title = _entity_display_name(chat) or DEFAULT_OWS_TITLE
                if mid:
                    cfg["ows_group"] = raw_ref
                    cfg["ows_group_id"] = mid
                    cfg["ows_group_title"] = title
                    _save_config(cfg)
                    return mid, title
        except Exception as exc:
            logger.debug("CheckChatInviteRequest auto-detect note: %s", exc)
    elif kind == "username":
        try:
            ent = await client.get_entity(norm)
            mid = _marked_dialog_id(ent)
            title = _entity_display_name(ent) or DEFAULT_OWS_TITLE
            if mid:
                cfg["ows_group_id"] = mid
                cfg["ows_group_title"] = title
                _save_config(cfg)
                return mid, title
        except Exception:
            pass
    return "", str(cfg.get("ows_group_title") or DEFAULT_OWS_TITLE)


def _load_config() -> dict[str, Any]:
    _ensure_dirs()
    default_cfg = {"ows_group": DEFAULT_OWS_GROUP, "ows_group_id": None, "ows_group_title": DEFAULT_OWS_TITLE}
    if not os.path.exists(TGCHAT_CONFIG_FILE):
        return default_cfg
    try:
        with open(TGCHAT_CONFIG_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
            if isinstance(data, dict):
                raw_grp = str(data.get("ows_group") or "").strip()
                # Upgrade legacy @OWSquad placeholder cleanly to real invite link.
                if not raw_grp or raw_grp.lower() == "@owsquad":
                    data["ows_group"] = DEFAULT_OWS_GROUP
                data.setdefault("ows_group_id", None)
                data.setdefault("ows_group_title", DEFAULT_OWS_TITLE)
                return data
    except Exception:
        pass
    return default_cfg


def _save_config(data: dict[str, Any]) -> None:
    _ensure_dirs()
    atomic_write_json(TGCHAT_CONFIG_FILE, data)


def normalize_group_ref(raw: str) -> tuple[str, str]:
    """Return (kind, normalized_value) for group username, invite link, or numeric ID.

    kind is one of: 'invite', 'username', 'id', 'empty'.
    """
    val = str(raw or "").strip()
    if not val:
        return "empty", ""
    m_inv = _INVITE_RE.search(val)
    if m_inv:
        return "invite", m_inv.group(1)
    if re.fullmatch(r"-?\d+", val):
        return "id", val
    m_usr = _TME_USER_RE.match(val)
    if m_usr:
        return "username", m_usr.group(1)
    clean = val.lstrip("@").strip()
    if re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{3,31}", clean):
        return "username", clean
    raise ValueError("Format grup Telegram tidak valid. Gunakan @username, ID angka, atau tautan t.me/+...")


def _parse_chat_id(raw: str | int) -> Any:
    s = str(raw or "").strip()
    if not s:
        raise HTTPException(status_code=400, detail="chat_id wajib diisi.")
    if s == "me":
        return "me"
    try:
        return int(s)
    except ValueError:
        return s.lstrip("@")


def _safe_filename(name: str, fallback: str = "attachment") -> str:
    base = os.path.basename((name or "").strip()) or fallback
    return re.sub(r"[\r\n\"\\]", "_", base)


def _content_disposition(filename: str, inline: bool = False) -> str:
    safe = _safe_filename(filename)
    ascii_name = "".join(c if 32 <= ord(c) < 127 and c not in '"\\' else "_" for c in safe)
    mode = "inline" if inline else "attachment"
    return f'{mode}; filename="{ascii_name}"; filename*=UTF-8\'\'{quote(safe, safe="")}'


def _entity_display_name(entity: Any) -> str:
    if not entity:
        return "Unknown"
    title = getattr(entity, "title", None)
    if title:
        return str(title)
    parts = [getattr(entity, "first_name", "") or "", getattr(entity, "last_name", "") or ""]
    full = " ".join(p.strip() for p in parts if p and p.strip())
    if full:
        return full
    uname = getattr(entity, "username", None)
    return f"@{uname}" if uname else f"User {getattr(entity, 'id', '')}".strip()


def _extract_media_info(msg: Any) -> Optional[dict[str, Any]]:
    if not msg or not getattr(msg, "media", None):
        return None
    doc = getattr(msg, "document", None)
    photo = getattr(msg, "photo", None)
    if doc:
        file_name = None
        for attr in getattr(doc, "attributes", []) or []:
            if hasattr(attr, "file_name") and attr.file_name:
                file_name = str(attr.file_name)
                break
        mime = str(getattr(doc, "mime_type", None) or "application/octet-stream")
        if not file_name:
            ext = mimetypes.guess_extension(mime) or ""
            file_name = f"file_{msg.id}{ext}"
        return {
            "name": file_name,
            "size": int(getattr(doc, "size", 0) or 0),
            "mime_type": mime,
            "category": tgd._infer_category(file_name, mime, is_photo=False),
            "has_thumb": bool(getattr(doc, "thumbs", None)),
        }
    if photo:
        return {
            "name": f"photo_{msg.id}.jpg",
            "size": 0,
            "mime_type": "image/jpeg",
            "category": "image",
            "has_thumb": True,
        }
    return None


def _extract_topic_id(msg: Any) -> Optional[int]:
    """Extract Telegram Forum topic ID from a Telethon Message reply header."""
    reply_header = getattr(msg, "reply_to", None)
    if not reply_header:
        return None
    top_id = getattr(reply_header, "reply_to_top_id", None)
    if top_id:
        return int(top_id)
    if getattr(reply_header, "forum_topic", False):
        r_msg_id = getattr(reply_header, "reply_to_msg_id", None)
        if r_msg_id:
            return int(r_msg_id)
    return None


def _color_int_to_hex(color_val: Any) -> str:
    try:
        c = int(color_val)
        return f"#{c & 0xFFFFFF:06x}"
    except Exception:
        return "#6fb9f0"


def _extract_created_topic_id(updates: Any) -> Optional[int]:
    """Extract newly created topic ID from CreateForumTopicRequest Updates response."""
    for u in (getattr(updates, "updates", None) or []):
        msg = getattr(u, "message", None)
        if msg is not None and getattr(msg, "id", None):
            action = getattr(msg, "action", None)
            if action is not None and "TopicCreate" in type(action).__name__:
                return int(msg.id)
        if getattr(u, "id", None) and "UpdateMessageID" in type(u).__name__:
            return int(u.id)
    for u in (getattr(updates, "updates", None) or []):
        msg = getattr(u, "message", None)
        if msg is not None and getattr(msg, "id", None):
            return int(msg.id)
    return None


def _serialize_message(msg: Any, chat_id: str | int, reply_map: Optional[dict[int, str]] = None) -> dict[str, Any]:
    sender = getattr(msg, "sender", None)
    sender_id = getattr(msg, "sender_id", None)
    reply_header = getattr(msg, "reply_to", None)
    reply_to_id = getattr(reply_header, "reply_to_msg_id", None) if reply_header else None
    topic_id = _extract_topic_id(msg)
    # In Telegram forums, a plain message in a topic sets reply_to_msg_id == topic_id.
    if topic_id and reply_to_id and int(reply_to_id) == int(topic_id):
        reply_to_id = None
    reply_preview = ""
    if reply_to_id and reply_map and reply_to_id in reply_map:
        reply_preview = reply_map[reply_to_id]
    dt = getattr(msg, "date", None)
    date_iso = dt.astimezone(timezone.utc).isoformat() if dt else ""
    text = str(getattr(msg, "message", None) or getattr(msg, "raw_text", None) or "")
    return {
        "id": int(getattr(msg, "id", 0) or 0),
        "chat_id": str(chat_id),
        "topic_id": topic_id,
        "sender_id": str(sender_id) if sender_id is not None else "",
        "sender_name": _entity_display_name(sender) if sender else ("Saya" if getattr(msg, "out", False) else ""),
        "sender_username": str(getattr(sender, "username", "") or "") if sender else "",
        "out": bool(getattr(msg, "out", False)),
        "text": text,
        "date": date_iso,
        "reply_to_id": int(reply_to_id) if reply_to_id else None,
        "reply_preview": reply_preview,
        "media": _extract_media_info(msg),
        "edited": bool(getattr(msg, "edit_date", None)),
    }


def _filter_dialogs(items: list[dict[str, Any]], filter_mode: str, query: str) -> list[dict[str, Any]]:
    mode = (filter_mode or "ows").strip().lower()
    q = (query or "").strip().lower()
    out = []
    for item in items:
        if mode == "ows" and not item.get("is_ows_group"):
            continue
        if mode == "groups" and item.get("type") not in ("group", "channel"):
            continue
        if q:
            hay = " ".join([
                str(item.get("title") or ""),
                str(item.get("username") or ""),
                str(item.get("last_message") or ""),
            ]).lower()
            if q not in hay:
                continue
        out.append(item)
    return out


async def _broadcast_event(event_type: str, payload: dict[str, Any]) -> None:
    lock = _get_sub_lock()
    async with lock:
        dead = []
        msg = (event_type, payload)
        for q in list(_sse_subscribers):
            try:
                q.put_nowait(msg)
            except asyncio.QueueFull:
                dead.append(q)
        for q in dead:
            _sse_subscribers.discard(q)


def _attach_message_listener(client: Any) -> None:
    """Attach a single Telethon NewMessage handler to push incoming chat messages over SSE."""
    global _handler_client_id
    if not tgd.TELETHON_AVAILABLE or client is None:
        return
    cid = id(client)
    if _handler_client_id == cid:
        return
    try:
        from telethon import events

        async def _on_new_message(event: Any) -> None:
            try:
                msg = getattr(event, "message", None)
                if not msg:
                    return
                chat_id = getattr(event, "chat_id", None)
                if chat_id is None:
                    return
                payload = _serialize_message(msg, str(chat_id))
                if not payload["sender_name"]:
                    try:
                        sender = await event.get_sender()
                        if sender:
                            payload["sender_name"] = _entity_display_name(sender)
                            payload["sender_username"] = str(getattr(sender, "username", "") or "")
                    except Exception:
                        pass
                await _broadcast_event("new_message", payload)
            except Exception as exc:
                logger.debug("tgchat NewMessage broadcast note: %s", exc)

        client.add_event_handler(_on_new_message, events.NewMessage())
        _handler_client_id = cid
    except Exception as exc:
        logger.debug("tgchat listener attach skipped: %s", exc)


async def _get_community_members_cached(client: Any, group_ref: str) -> list[dict[str, Any]]:
    key = str(group_ref or "").strip()
    if not key:
        return []
    now = time.time()
    cached = _members_cache.get(key)
    if cached and (now - cached[0]) < _MEMBERS_CACHE_TTL:
        return cached[1]
    target = _parse_chat_id(key)
    entity = await client.get_entity(target)
    participants = await client.get_participants(entity, limit=200)
    members: list[dict[str, Any]] = []
    for p in participants or []:
        if getattr(p, "bot", False) or getattr(p, "deleted", False):
            continue
        members.append({
            "id": str(getattr(p, "id", "")),
            "name": _entity_display_name(p),
            "username": str(getattr(p, "username", "") or ""),
            "is_self": bool(getattr(p, "is_self", False)),
        })
    members.sort(key=lambda m: (m["is_self"], m["name"].lower()))
    _members_cache[key] = (now, members)
    return members


class ConfigRequest(BaseModel):
    ows_group: str = ""


class JoinGroupRequest(BaseModel):
    group: str = ""


class CreateTopicRequest(BaseModel):
    chat_id: str
    title: str
    icon_color: int = 0x6FB9F0


class SendMessageRequest(BaseModel):
    chat_id: str
    text: str
    reply_to_id: Optional[int] = None
    topic_id: Optional[int] = None


class MarkReadRequest(BaseModel):
    chat_id: str
    max_id: Optional[int] = None
    topic_id: Optional[int] = None


class SaveToDriveRequest(BaseModel):
    chat_id: str
    msg_id: int
    folder_id: str = "me"


def setup_tgchat_routes() -> APIRouter:
    router = APIRouter(prefix="/api/tgchat", tags=["tgchat"])

    @router.get("/status")
    async def get_status():
        cfg = _load_config()
        if not tgd.TELETHON_AVAILABLE:
            return {
                "telethon_available": False,
                "configured": False,
                "authorized": False,
                "unread_total": 0,
                "ows_group": cfg.get("ows_group", ""),
                "ows_group_title": cfg.get("ows_group_title", ""),
            }
        api_id, api_hash = tgd._get_api_credentials()
        if not api_id or not api_hash:
            return {
                "telethon_available": True,
                "configured": False,
                "authorized": False,
                "unread_total": 0,
                "ows_group": cfg.get("ows_group", ""),
                "ows_group_title": cfg.get("ows_group_title", ""),
            }
        try:
            client = await tgd._get_client(require_auth=False)
            authorized = bool(await client.is_user_authorized())
            user_info = None
            unread_total = 0
            if authorized:
                _attach_message_listener(client)
                me = await client.get_me()
                if me:
                    user_info = {
                        "id": str(getattr(me, "id", "")),
                        "first_name": getattr(me, "first_name", "") or "",
                        "last_name": getattr(me, "last_name", "") or "",
                        "username": getattr(me, "username", "") or "",
                    }
                try:
                    ows_gid, _ = await _resolve_ows_group_from_invite(client, cfg)
                    ows_ref = str(cfg.get("ows_group") or DEFAULT_OWS_GROUP).lstrip("@").lower()
                    dialogs = await client.get_dialogs(limit=100)
                    unread_total = 0
                    for d in dialogs or []:
                        ent = getattr(d, "entity", None)
                        did = str(getattr(d, "id", ""))
                        title = _entity_display_name(ent) if ent else str(getattr(d, "name", "") or "")
                        uname = str(getattr(ent, "username", "") or "").lower()
                        is_dead = bool(getattr(ent, "deactivated", False) or getattr(ent, "migrated_to", None))
                        if _match_ows_dialog(did, title, uname, ows_gid, ows_ref, is_deactivated=is_dead):
                            unread_total += int(getattr(d, "unread_count", 0) or 0)
                except Exception:
                    unread_total = 0
            return {
                "telethon_available": True,
                "configured": True,
                "authorized": authorized,
                "user": user_info,
                "unread_total": unread_total,
                "ows_group": cfg.get("ows_group", ""),
                "ows_group_id": cfg.get("ows_group_id"),
                "ows_group_title": cfg.get("ows_group_title", ""),
            }
        except HTTPException:
            raise
        except Exception as exc:
            logger.warning("tgchat status error: %s", exc)
            return {
                "telethon_available": True,
                "configured": True,
                "authorized": False,
                "error": str(exc),
                "unread_total": 0,
                "ows_group": cfg.get("ows_group", ""),
                "ows_group_title": cfg.get("ows_group_title", ""),
            }

    @router.get("/config")
    async def get_config():
        return _load_config()

    @router.post("/config")
    async def save_config(body: ConfigRequest):
        # Default community group is locked to @OWSquad invite link.
        cfg = _load_config()
        cfg["ows_group"] = DEFAULT_OWS_GROUP
        cfg["ows_group_title"] = cfg.get("ows_group_title") or DEFAULT_OWS_TITLE
        _save_config(cfg)
        return {"success": True, "locked": True, "config": cfg}

    @router.post("/community/join")
    async def join_community_group(body: JoinGroupRequest):
        cfg = _load_config()
        raw = (body.group or cfg.get("ows_group") or "").strip()
        try:
            kind, norm = normalize_group_ref(raw)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        if kind == "empty":
            raise HTTPException(status_code=400, detail="Masukkan @username grup atau tautan undangan Telegram.")

        client = await tgd._get_client(require_auth=True)
        entity = None
        saved_ref = raw
        try:
            if kind == "invite":
                # Check first so users who already joined enter directly with zero error.
                inv = await client(tgd.functions.messages.CheckChatInviteRequest(norm))
                already_chat = getattr(inv, "chat", None)
                if already_chat is not None:
                    entity = already_chat
                else:
                    res = await client(tgd.functions.messages.ImportChatInviteRequest(norm))
                    chats = getattr(res, "chats", None) or []
                    entity = chats[0] if chats else None
                saved_ref = f"https://t.me/+{norm}"
            elif kind == "username":
                entity = await client.get_entity(norm)
                await client(tgd.functions.channels.JoinChannelRequest(entity))
                saved_ref = f"@{norm}"
            else:
                entity = await client.get_entity(int(norm))
                saved_ref = norm
        except tgd.FloodWaitError as fw:
            raise HTTPException(status_code=429, detail=f"Telegram membatasi sementara. Coba lagi dalam {getattr(fw, 'seconds', 30)} detik.")
        except Exception as exc:
            msg = str(exc)
            if "USER_ALREADY_PARTICIPANT" in msg.upper():
                if kind == "invite":
                    inv = await client(tgd.functions.messages.CheckChatInviteRequest(norm))
                    entity = getattr(inv, "chat", None)
                    saved_ref = f"https://t.me/+{norm}"
                else:
                    entity = await client.get_entity(norm if kind != "id" else int(norm))
                    saved_ref = f"@{norm}" if kind == "username" else raw
            else:
                raise HTTPException(status_code=400, detail=f"Gagal bergabung ke grup: {msg}")

        marked_id = _marked_dialog_id(entity)
        title = _entity_display_name(entity) if entity else DEFAULT_OWS_TITLE
        cfg["ows_group"] = saved_ref
        cfg["ows_group_id"] = marked_id
        cfg["ows_group_title"] = title
        _members_cache.clear()
        _save_config(cfg)
        return {
            "success": True,
            "group": {
                "id": marked_id,
                "title": title,
                "username": str(getattr(entity, "username", "") or "") if entity else "",
                "type": "group",
                "is_ows_group": True,
                "ref": saved_ref,
            },
        }

    @router.get("/dialogs")
    async def list_dialogs(
        filter: str = Query("ows"),
        q: str = Query(""),
        limit: int = Query(100, ge=1, le=200),
    ):
        client = await tgd._get_client(require_auth=True)
        _attach_message_listener(client)
        cfg = _load_config()
        ows_group_id, ows_title = await _resolve_ows_group_from_invite(client, cfg)
        ows_group_ref = str(cfg.get("ows_group") or DEFAULT_OWS_GROUP).lstrip("@").lower()
        ows_member_ids: set[str] = set()

        member_lookup_key = ows_group_id or cfg.get("ows_group") or ""
        if member_lookup_key and filter == "all":
            try:
                members = await _get_community_members_cached(client, member_lookup_key)
                ows_member_ids = {m["id"] for m in members if not m.get("is_self")}
            except Exception:
                pass

        dialogs = await client.get_dialogs(limit=limit)
        items: list[dict[str, Any]] = []
        for d in dialogs or []:
            ent = getattr(d, "entity", None)
            did = str(getattr(d, "id", ""))
            uname = str(getattr(ent, "username", "") or "")
            is_user = bool(getattr(d, "is_user", False))
            is_group = bool(getattr(d, "is_group", False))
            is_channel = bool(getattr(d, "is_channel", False)) and not is_group
            is_saved = bool(ent and getattr(ent, "is_self", False))
            dtype = "saved" if is_saved else ("dm" if is_user else ("group" if is_group else "channel"))
            if dtype == "saved":
                continue
            msg = getattr(d, "message", None)
            last_text = ""
            last_date = ""
            if msg:
                last_text = str(getattr(msg, "message", None) or "").strip()
                if not last_text and getattr(msg, "media", None):
                    m_info = _extract_media_info(msg)
                    last_text = f"[{m_info['name']}]" if m_info else "[Lampiran]"
                dt = getattr(msg, "date", None)
                last_date = dt.astimezone(timezone.utc).isoformat() if dt else ""
            raw_ent_id = str(getattr(ent, "id", "") or "")
            d_title = _entity_display_name(ent) if ent else str(getattr(d, "name", "") or did)
            is_dead = bool(getattr(ent, "deactivated", False) or getattr(ent, "migrated_to", None))
            if is_dead:
                continue
            is_ows_grp = _match_ows_dialog(did, d_title, uname, ows_group_id, ows_group_ref, is_deactivated=is_dead)
            if is_ows_grp and not ows_group_id and did:
                cfg["ows_group_id"] = did
                cfg["ows_group_title"] = d_title
                _save_config(cfg)
                ows_group_id = did
            is_ows_member = bool(dtype == "dm" and raw_ent_id in ows_member_ids)
            items.append({
                "id": did,
                "title": d_title,
                "username": uname,
                "type": dtype,
                "is_forum": bool(getattr(ent, "forum", False)),
                "unread_count": int(getattr(d, "unread_count", 0) or 0),
                "last_message": last_text[:120],
                "last_date": last_date,
                "pinned": bool(getattr(d, "pinned", False)),
                "is_ows_group": is_ows_grp,
                "is_ows_member": is_ows_member,
            })

        items.sort(key=lambda x: (not x["is_ows_group"], not x["pinned"], x["last_date"] == "", x["last_date"]), reverse=False)
        # Re-sort cleanly: OWS group first, then pinned, then newest message first.
        ows_first = [x for x in items if x["is_ows_group"]]
        rest = [x for x in items if not x["is_ows_group"]]
        rest.sort(key=lambda x: (1 if x["pinned"] else 0, x["last_date"] or ""), reverse=True)
        ordered = ows_first + rest

        filtered = _filter_dialogs(ordered, filter, q)
        if filter == "ows" and len(filtered) > 1:
            # Prefer supergroup (-100...) and newest message if Telegram returned duplicates.
            filtered.sort(
                key=lambda x: (1 if str(x["id"]).startswith("-100") else 0, x["last_date"] or ""),
                reverse=True,
            )
            filtered = filtered[:1]
        # Badge unread counts only the configured @OWSquad community group.
        ows_unread = sum(x["unread_count"] for x in ordered if x["is_ows_group"])
        return {
            "dialogs": filtered,
            "unread_total": ows_unread,
            "ows_group": cfg.get("ows_group", DEFAULT_OWS_GROUP),
            "ows_group_id": ows_group_id,
            "ows_group_title": cfg.get("ows_group_title", ""),
        }

    @router.get("/community/members")
    async def list_community_members(q: str = Query("")):
        cfg = _load_config()
        key = str(cfg.get("ows_group_id") or cfg.get("ows_group") or "").strip()
        if not key:
            return {"members": [], "configured": False}
        client = await tgd._get_client(require_auth=True)
        try:
            members = await _get_community_members_cached(client, key)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Gagal memuat anggota grup: {exc}")
        query = (q or "").strip().lower()
        if query:
            members = [m for m in members if query in m["name"].lower() or query in m["username"].lower()]
        return {"members": members, "configured": True}

    @router.get("/search-users")
    async def search_users(q: str = Query(..., min_length=2)):
        client = await tgd._get_client(require_auth=True)
        query = q.strip().lstrip("@")
        results: list[dict[str, Any]] = []
        seen: set[str] = set()
        try:
            res = await client(tgd.functions.contacts.SearchRequest(q=query, limit=15))
            for u in getattr(res, "users", []) or []:
                uid = str(getattr(u, "id", ""))
                if not uid or uid in seen or getattr(u, "bot", False):
                    continue
                seen.add(uid)
                results.append({
                    "id": uid,
                    "title": _entity_display_name(u),
                    "username": str(getattr(u, "username", "") or ""),
                    "type": "dm",
                })
            for ch in getattr(res, "chats", []) or []:
                cid = str(getattr(ch, "id", ""))
                marked = f"-100{cid}" if hasattr(ch, "broadcast") else f"-{cid}"
                if not cid or marked in seen:
                    continue
                seen.add(marked)
                results.append({
                    "id": marked,
                    "title": _entity_display_name(ch),
                    "username": str(getattr(ch, "username", "") or ""),
                    "type": "channel" if getattr(ch, "broadcast", False) else "group",
                })
        except tgd.FloodWaitError as fw:
            raise HTTPException(status_code=429, detail=f"Tunggu {getattr(fw, 'seconds', 30)} detik sebelum mencari lagi.")
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Pencarian gagal: {exc}")
        return {"results": results}

    @router.get("/topics")
    async def list_topics(
        chat_id: str = Query(...),
        limit: int = Query(50, ge=1, le=100),
    ):
        client = await tgd._get_client(require_auth=True)
        target = _parse_chat_id(chat_id)
        try:
            entity = await client.get_entity(target)
            if not getattr(entity, "forum", False):
                return {"is_forum": False, "topics": []}
            peer = await client.get_input_entity(entity)
            res = await client(tgd.functions.messages.GetForumTopicsRequest(
                peer=peer,
                offset_date=None,
                offset_id=0,
                offset_topic=0,
                limit=limit,
                q=None,
            ))
            topics = []
            for t in (getattr(res, "topics", None) or []):
                tid = int(getattr(t, "id", 0) or 0)
                if not tid or getattr(t, "hidden", False):
                    continue
                topics.append({
                    "id": tid,
                    "title": str(getattr(t, "title", None) or ("General" if tid == 1 else f"Topic {tid}")),
                    "icon_color": _color_int_to_hex(getattr(t, "icon_color", 0x6FB9F0)),
                    "unread_count": int(getattr(t, "unread_count", 0) or 0),
                    "pinned": bool(getattr(t, "pinned", False)),
                    "closed": bool(getattr(t, "closed", False)),
                    "is_general": tid == 1,
                })
            # Put General first, then pinned topics, then remaining order from Telegram.
            topics.sort(key=lambda x: (0 if x["is_general"] else (1 if x["pinned"] else 2)))
            return {"is_forum": True, "topics": topics}
        except tgd.FloodWaitError as fw:
            raise HTTPException(status_code=429, detail=f"Telegram membatasi sementara. Coba lagi dalam {getattr(fw, 'seconds', 30)} detik.")
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Gagal memuat daftar topic: {exc}")

    @router.post("/topics")
    async def create_topic(body: CreateTopicRequest):
        import random
        title = (body.title or "").strip()
        if not title:
            raise HTTPException(status_code=400, detail="Nama topic tidak boleh kosong.")
        if len(title) > 128:
            raise HTTPException(status_code=400, detail="Nama topic maksimal 128 karakter.")
        client = await tgd._get_client(require_auth=True)
        target = _parse_chat_id(body.chat_id)
        try:
            entity = await client.get_entity(target)
            if not getattr(entity, "forum", False):
                raise HTTPException(status_code=400, detail="Grup ini belum mengaktifkan fitur Topics di Telegram.")
            peer = await client.get_input_entity(entity)
            allowed_colors = {0x6FB9F0, 0xFFD67E, 0xCB86DB, 0x8EEE98, 0xFF93B2, 0xFB6F5F}
            icon_color = int(body.icon_color) if int(body.icon_color) in allowed_colors else 0x6FB9F0
            res = await client(tgd.functions.messages.CreateForumTopicRequest(
                peer=peer,
                title=title,
                icon_color=icon_color,
                random_id=random.getrandbits(63),
            ))
            topic_id = _extract_created_topic_id(res)
            return {
                "success": True,
                "topic": {
                    "id": topic_id or 0,
                    "title": title,
                    "icon_color": _color_int_to_hex(icon_color),
                    "unread_count": 0,
                    "pinned": False,
                    "closed": False,
                    "is_general": False,
                },
            }
        except HTTPException:
            raise
        except tgd.FloodWaitError as fw:
            raise HTTPException(status_code=429, detail=f"Terlalu cepat. Coba lagi dalam {getattr(fw, 'seconds', 30)} detik.")
        except Exception as exc:
            msg = str(exc)
            if "CHAT_ADMIN_REQUIRED" in msg.upper() or "RIGHT_FORBIDDEN" in msg.upper():
                raise HTTPException(status_code=403, detail="Izin membuat topic untuk anggota belum diaktifkan di pengaturan grup Telegram.")
            raise HTTPException(status_code=400, detail=f"Gagal membuat topic: {msg}")

    @router.get("/messages")
    async def get_messages(
        chat_id: str = Query(...),
        topic_id: Optional[int] = Query(None, ge=1),
        limit: int = Query(50, ge=1, le=100),
        offset_id: int = Query(0, ge=0),
    ):
        client = await tgd._get_client(require_auth=True)
        _attach_message_listener(client)
        target = _parse_chat_id(chat_id)
        try:
            entity = await client.get_entity(target)
            kwargs: dict[str, Any] = {"limit": limit}
            if offset_id > 0:
                kwargs["offset_id"] = offset_id
            if topic_id is not None and topic_id > 0 and getattr(entity, "forum", False):
                kwargs["reply_to"] = int(topic_id)
            msgs = await client.get_messages(entity, **kwargs)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Gagal memuat pesan: {exc}")

        raw_list = list(msgs or [])
        # Drop pure service records with no text/media so topic threads stay clean.
        msg_list = [
            m for m in raw_list
            if str(getattr(m, "message", None) or getattr(m, "raw_text", None) or "").strip()
            or getattr(m, "media", None)
        ]
        reply_map: dict[int, str] = {}
        for m in msg_list:
            txt = str(getattr(m, "message", None) or "").strip()
            if not txt and getattr(m, "media", None):
                mi = _extract_media_info(m)
                txt = f"[{mi['name']}]" if mi else "[Lampiran]"
            reply_map[int(getattr(m, "id", 0) or 0)] = txt[:80]

        serialized = [_serialize_message(m, chat_id, reply_map) for m in reversed(msg_list)]
        if topic_id is not None and getattr(entity, "forum", False):
            for s in serialized:
                if s.get("topic_id") is None:
                    s["topic_id"] = int(topic_id)
        oldest_id = int(getattr(raw_list[-1], "id", 0) or 0) if raw_list else 0
        return {
            "messages": serialized,
            "has_more": len(raw_list) >= limit,
            "next_offset_id": oldest_id,
        }

    @router.post("/messages/send")
    async def send_message(body: SendMessageRequest):
        text = (body.text or "").strip()
        if not text:
            raise HTTPException(status_code=400, detail="Pesan tidak boleh kosong.")
        client = await tgd._get_client(require_auth=True)
        target = _parse_chat_id(body.chat_id)
        reply_target = body.reply_to_id or (int(body.topic_id) if body.topic_id and int(body.topic_id) > 1 else None)
        try:
            sent = await client.send_message(target, text, reply_to=reply_target)
            me = await client.get_me()
            payload = _serialize_message(sent, body.chat_id)
            if body.topic_id and payload.get("topic_id") is None:
                payload["topic_id"] = int(body.topic_id)
            if me:
                payload["sender_name"] = _entity_display_name(me)
                payload["sender_username"] = str(getattr(me, "username", "") or "")
            payload["out"] = True
            return {"success": True, "message": payload}
        except tgd.FloodWaitError as fw:
            raise HTTPException(status_code=429, detail=f"Terlalu cepat. Coba lagi dalam {getattr(fw, 'seconds', 15)} detik.")
        except Exception as exc:
            msg = str(exc)
            if "TOPIC_CLOSED" in msg.upper():
                raise HTTPException(status_code=403, detail="Topic ini sedang dikunci di Telegram.")
            raise HTTPException(status_code=400, detail=f"Gagal mengirim pesan: {msg}")

    @router.post("/messages/send-file")
    async def send_file(
        chat_id: str = Form(...),
        caption: str = Form(""),
        reply_to_id: Optional[int] = Form(None),
        topic_id: Optional[int] = Form(None),
        file: UploadFile = File(...),
    ):
        _ensure_dirs()
        client = await tgd._get_client(require_auth=True)
        target = _parse_chat_id(chat_id)
        reply_target = reply_to_id or (int(topic_id) if topic_id and int(topic_id) > 1 else None)
        orig_name = _safe_filename(file.filename or "file")
        suffix = os.path.splitext(orig_name)[1]
        fd, tmp_path = tempfile.mkstemp(prefix="tgchat_", suffix=suffix, dir=TGCHAT_TMP_DIR)
        os.close(fd)
        total = 0
        try:
            with open(tmp_path, "wb") as out:
                while True:
                    chunk = await file.read(1024 * 1024)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > MAX_CHAT_UPLOAD_BYTES:
                        raise HTTPException(status_code=413, detail="Ukuran lampiran melebihi batas 100 MB.")
                    out.write(chunk)
            sent = await client.send_file(
                target,
                tmp_path,
                caption=(caption or "").strip() or None,
                reply_to=reply_target,
                attributes=None,
                force_document=False,
            )
            payload = _serialize_message(sent, chat_id)
            if topic_id and payload.get("topic_id") is None:
                payload["topic_id"] = int(topic_id)
            if payload.get("media"):
                payload["media"]["name"] = orig_name
            payload["out"] = True
            return {"success": True, "message": payload}
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Gagal mengirim lampiran: {exc}")
        finally:
            try:
                if os.path.exists(tmp_path):
                    os.remove(tmp_path)
            except OSError:
                pass

    @router.get("/media/{chat_id}/{msg_id}")
    async def download_media(chat_id: str, msg_id: int, inline: int = Query(0), download: int = Query(0)):
        client = await tgd._get_client(require_auth=True)
        target = _parse_chat_id(chat_id)
        try:
            msg = await client.get_messages(target, ids=msg_id)
            if not msg or not getattr(msg, "media", None):
                raise HTTPException(status_code=404, detail="Lampiran tidak ditemukan.")
            info = _extract_media_info(msg) or {"name": f"file_{msg_id}", "mime_type": "application/octet-stream"}
            raw = await client.download_media(msg, file=bytes)
            if not raw:
                raise HTTPException(status_code=404, detail="Gagal mengunduh lampiran.")
            is_inline = bool(inline) and not bool(download)
            headers = {
                "Content-Disposition": _content_disposition(info["name"], inline=is_inline),
                "Content-Length": str(len(raw)),
                "Cache-Control": "private, max-age=3600" if is_inline else "no-store",
            }
            return Response(
                content=raw,
                media_type=info["mime_type"],
                headers=headers,
            )
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Gagal memuat lampiran: {exc}")

    @router.post("/read")
    async def mark_read(body: MarkReadRequest):
        client = await tgd._get_client(require_auth=True)
        target = _parse_chat_id(body.chat_id)
        try:
            if body.max_id:
                await client.send_read_acknowledge(target, max_id=body.max_id)
            else:
                await client.send_read_acknowledge(target)
            return {"success": True}
        except Exception as exc:
            return {"success": False, "error": str(exc)}

    @router.post("/save-to-tgdrive")
    async def save_to_tgdrive(body: SaveToDriveRequest):
        client = await tgd._get_client(require_auth=True)
        src = _parse_chat_id(body.chat_id)
        dest = tgd._parse_folder_target(body.folder_id)
        try:
            msg = await client.get_messages(src, ids=body.msg_id)
            if not msg or not getattr(msg, "media", None):
                raise HTTPException(status_code=404, detail="Lampiran tidak ditemukan pada pesan ini.")
            forwarded = await client.send_file(dest, msg.media, caption=(getattr(msg, "message", "") or "").strip() or None)
            rec = tgd._extract_file_record(forwarded, body.folder_id or "me")
            return {"success": True, "file": rec}
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Gagal menyimpan ke Telegram Drive: {exc}")

    @router.get("/stream")
    async def stream_events(request: Request):
        # Best-effort attach listener if Telegram is already connected & authorized.
        try:
            if tgd._active_client is not None and await tgd._active_client.is_user_authorized():
                _attach_message_listener(tgd._active_client)
        except Exception:
            pass

        queue: asyncio.Queue = asyncio.Queue(maxsize=100)
        lock = _get_sub_lock()
        async with lock:
            _sse_subscribers.add(queue)

        async def event_gen():
            try:
                yield "event: connected\ndata: {}\n\n"
                while True:
                    if await request.is_disconnected():
                        break
                    try:
                        evt_name, payload = await asyncio.wait_for(queue.get(), timeout=20.0)
                        yield f"event: {evt_name}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"
                    except asyncio.TimeoutError:
                        yield ": keepalive\n\n"
            finally:
                async with _get_sub_lock():
                    _sse_subscribers.discard(queue)

        return StreamingResponse(
            event_gen(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    return router
