# routes/chronicle_routes.py
"""Chronicle — personal journal / memoir stories with embedded music & photo gallery."""

import json
import uuid
import hashlib
import logging
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, Any, Optional, List

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel

from core.database import SessionLocal, ChronicleEntry
from src.auth_helpers import get_current_user, require_user
from src.constants import DATA_DIR

logger = logging.getLogger(__name__)

CHRONICLE_MEDIA_DIR = Path(DATA_DIR) / "chronicles" / "media"
CHRONICLE_AUDIO_DIR = CHRONICLE_MEDIA_DIR / "audio"
CHRONICLE_IMAGE_DIR = CHRONICLE_MEDIA_DIR / "images"

# Max upload sizes
CHRONICLE_IMAGE_MAX = 20 * 1024 * 1024   # 20 MB
CHRONICLE_AUDIO_MAX = 50 * 1024 * 1024   # 50 MB


# ---------------------------------------------------------------------------
# Request models
# ---------------------------------------------------------------------------

class ChronicleCreate(BaseModel):
    title: str = "Untitled Story"
    content: Optional[str] = None
    excerpt: Optional[str] = None
    mood: Optional[str] = None
    location: Optional[str] = None
    tags: Optional[str] = None
    category: Optional[str] = None
    is_draft: bool = True
    entry_date: Optional[str] = None  # ISO date string


class ChronicleUpdate(BaseModel):
    title: Optional[str] = None
    content: Optional[str] = None
    excerpt: Optional[str] = None
    mood: Optional[str] = None
    location: Optional[str] = None
    tags: Optional[str] = None
    category: Optional[str] = None
    is_pinned: Optional[bool] = None
    is_draft: Optional[bool] = None
    entry_date: Optional[str] = None
    audio_tracks: Optional[str] = None  # JSON string
    gallery: Optional[str] = None       # JSON string
    sort_order: Optional[int] = None


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _utcnow():
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _entry_to_dict(entry: ChronicleEntry) -> Dict[str, Any]:
    audio = None
    if entry.audio_tracks:
        try:
            audio = json.loads(entry.audio_tracks)
        except (json.JSONDecodeError, TypeError):
            audio = None
    gallery = None
    if entry.gallery:
        try:
            gallery = json.loads(entry.gallery)
        except (json.JSONDecodeError, TypeError):
            gallery = None
    return {
        "id": entry.id,
        "owner": entry.owner,
        "title": entry.title,
        "slug": entry.slug,
        "content": entry.content,
        "excerpt": entry.excerpt,
        "cover_image": entry.cover_image,
        "mood": entry.mood,
        "location": entry.location,
        "tags": entry.tags,
        "category": entry.category,
        "audio_tracks": audio or [],
        "gallery": gallery or [],
        "is_pinned": entry.is_pinned,
        "is_draft": entry.is_draft,
        "entry_date": entry.entry_date.isoformat() if entry.entry_date else None,
        "sort_order": entry.sort_order or 0,
        "created_at": entry.created_at.isoformat() if entry.created_at else None,
        "updated_at": entry.updated_at.isoformat() if entry.updated_at else None,
    }


def _sanitize_filename(filename: str) -> str:
    safe = re.sub(r"[^A-Za-z0-9._-]", "_", Path(str(filename or "")).name)[:128]
    if not safe or safe in {".", ".."}:
        safe = uuid.uuid4().hex[:12]
    return safe


def _slugify(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower().strip())
    return slug.strip("-")[:80]


def _owner_filter(query, owner):
    if owner:
        return query.filter(ChronicleEntry.owner == owner)
    return query


# ---------------------------------------------------------------------------
# Setup
# ---------------------------------------------------------------------------

def setup_chronicle_routes() -> APIRouter:
    router = APIRouter(prefix="/api/chronicles", tags=["chronicles"])

    def _owner(request: Request) -> Optional[str]:
        return require_user(request) or None

    # ---- GET /api/chronicles ----
    @router.get("")
    async def list_entries(
        request: Request,
        search: Optional[str] = Query(None),
        tag: Optional[str] = Query(None),
        mood: Optional[str] = Query(None),
        category: Optional[str] = Query(None),
        drafts: Optional[bool] = Query(None),
        sort: str = Query("recent"),
        offset: int = Query(0, ge=0),
        limit: int = Query(50, ge=1, le=200),
    ):
        owner = _owner(request)
        db = SessionLocal()
        try:
            q = db.query(ChronicleEntry)
            q = _owner_filter(q, owner)

            if search:
                term = f"%{search}%"
                from sqlalchemy import or_
                q = q.filter(or_(
                    ChronicleEntry.title.ilike(term),
                    ChronicleEntry.content.ilike(term),
                    ChronicleEntry.tags.ilike(term),
                    ChronicleEntry.location.ilike(term),
                ))
            if tag:
                q = q.filter(ChronicleEntry.tags.ilike(f"%{tag}%"))
            if mood:
                q = q.filter(ChronicleEntry.mood == mood)
            if category:
                q = q.filter(ChronicleEntry.category == category)
            if drafts is not None:
                q = q.filter(ChronicleEntry.is_draft == drafts)

            total = q.count()

            if sort == "oldest":
                q = q.order_by(ChronicleEntry.entry_date.asc().nullslast(), ChronicleEntry.created_at.asc())
            elif sort == "title":
                q = q.order_by(ChronicleEntry.title.asc())
            else:  # recent
                q = q.order_by(
                    ChronicleEntry.is_pinned.desc(),
                    ChronicleEntry.entry_date.desc().nullslast(),
                    ChronicleEntry.created_at.desc(),
                )

            entries = q.offset(offset).limit(limit).all()
            return {
                "entries": [_entry_to_dict(e) for e in entries],
                "total": total,
            }
        finally:
            db.close()

    # ---- POST /api/chronicles ----
    @router.post("")
    async def create_entry(request: Request, body: ChronicleCreate):
        owner = _owner(request)
        entry_id = str(uuid.uuid4())
        slug = _slugify(body.title) if body.title else None
        entry_date = None
        if body.entry_date:
            try:
                entry_date = datetime.fromisoformat(body.entry_date.replace("Z", "+00:00")).replace(tzinfo=None)
            except (ValueError, TypeError):
                entry_date = None

        db = SessionLocal()
        try:
            entry = ChronicleEntry(
                id=entry_id,
                owner=owner,
                title=body.title,
                slug=slug,
                content=body.content,
                excerpt=body.excerpt,
                mood=body.mood,
                location=body.location,
                tags=body.tags,
                category=body.category,
                is_draft=body.is_draft,
                entry_date=entry_date or _utcnow(),
            )
            db.add(entry)
            db.commit()
            db.refresh(entry)
            return {"ok": True, "entry": _entry_to_dict(entry)}
        finally:
            db.close()

    # ---- GET /api/chronicles/{id} ----
    @router.get("/{entry_id}")
    async def get_entry(request: Request, entry_id: str):
        owner = _owner(request)
        db = SessionLocal()
        try:
            entry = db.query(ChronicleEntry).filter(ChronicleEntry.id == entry_id).first()
            if not entry:
                raise HTTPException(404, "Entry not found")
            if owner and entry.owner and entry.owner != owner:
                raise HTTPException(404, "Entry not found")
            return _entry_to_dict(entry)
        finally:
            db.close()

    # ---- PATCH /api/chronicles/{id} ----
    @router.patch("/{entry_id}")
    async def update_entry(request: Request, entry_id: str, body: ChronicleUpdate):
        owner = _owner(request)
        db = SessionLocal()
        try:
            entry = db.query(ChronicleEntry).filter(ChronicleEntry.id == entry_id).first()
            if not entry:
                raise HTTPException(404, "Entry not found")
            if owner and entry.owner and entry.owner != owner:
                raise HTTPException(403, "Not your entry")

            if body.title is not None:
                entry.title = body.title
                entry.slug = _slugify(body.title)
            if body.content is not None:
                entry.content = body.content
            if body.excerpt is not None:
                entry.excerpt = body.excerpt
            if body.mood is not None:
                entry.mood = body.mood
            if body.location is not None:
                entry.location = body.location
            if body.tags is not None:
                entry.tags = body.tags
            if body.category is not None:
                entry.category = body.category
            if body.is_pinned is not None:
                entry.is_pinned = body.is_pinned
            if body.is_draft is not None:
                entry.is_draft = body.is_draft
            if body.audio_tracks is not None:
                entry.audio_tracks = body.audio_tracks
            if body.gallery is not None:
                entry.gallery = body.gallery
            if body.sort_order is not None:
                entry.sort_order = body.sort_order
            if body.entry_date is not None:
                try:
                    entry.entry_date = datetime.fromisoformat(
                        body.entry_date.replace("Z", "+00:00")
                    ).replace(tzinfo=None)
                except (ValueError, TypeError):
                    pass

            db.commit()
            db.refresh(entry)
            return {"ok": True, "entry": _entry_to_dict(entry)}
        finally:
            db.close()

    # ---- DELETE /api/chronicles/{id} ----
    @router.delete("/{entry_id}")
    async def delete_entry(request: Request, entry_id: str):
        owner = _owner(request)
        db = SessionLocal()
        try:
            entry = db.query(ChronicleEntry).filter(ChronicleEntry.id == entry_id).first()
            if not entry:
                raise HTTPException(404, "Entry not found")
            if owner and entry.owner and entry.owner != owner:
                raise HTTPException(403, "Not your entry")

            # Clean up media files
            _cleanup_entry_media(entry)

            db.delete(entry)
            db.commit()
            return {"ok": True}
        finally:
            db.close()

    # ---- POST /api/chronicles/upload/image ----
    @router.post("/upload/image")
    async def upload_image(request: Request):
        _owner(request)
        form = await request.form()
        file = form.get("file")
        if not file or not hasattr(file, "filename"):
            raise HTTPException(400, "No file provided")

        content = await file.read()
        if len(content) > CHRONICLE_IMAGE_MAX:
            raise HTTPException(413, f"Image too large (max {CHRONICLE_IMAGE_MAX // (1024*1024)} MB)")

        ext = file.filename.rsplit(".", 1)[-1].lower() if "." in file.filename else "png"
        allowed = {"png", "jpg", "jpeg", "webp", "gif"}
        if ext not in allowed:
            raise HTTPException(400, f"Unsupported image type: .{ext}")

        CHRONICLE_IMAGE_DIR.mkdir(parents=True, exist_ok=True)
        filename = f"{uuid.uuid4().hex[:12]}.{ext}"
        filepath = CHRONICLE_IMAGE_DIR / filename
        filepath.write_bytes(content)

        return {
            "ok": True,
            "filename": filename,
            "url": f"/api/chronicles/media/images/{filename}",
            "size": len(content),
        }

    # ---- POST /api/chronicles/upload/audio ----
    @router.post("/upload/audio")
    async def upload_audio(request: Request):
        _owner(request)
        form = await request.form()
        file = form.get("file")
        if not file or not hasattr(file, "filename"):
            raise HTTPException(400, "No file provided")

        content = await file.read()
        if len(content) > CHRONICLE_AUDIO_MAX:
            raise HTTPException(413, f"Audio too large (max {CHRONICLE_AUDIO_MAX // (1024*1024)} MB)")

        ext = file.filename.rsplit(".", 1)[-1].lower() if "." in file.filename else "mp3"
        allowed = {"mp3", "m4a", "wav", "ogg", "flac", "aac"}
        if ext not in allowed:
            raise HTTPException(400, f"Unsupported audio type: .{ext}")

        CHRONICLE_AUDIO_DIR.mkdir(parents=True, exist_ok=True)
        filename = f"{uuid.uuid4().hex[:12]}.{ext}"
        filepath = CHRONICLE_AUDIO_DIR / filename
        filepath.write_bytes(content)

        original_name = file.filename.rsplit(".", 1)[0] if "." in file.filename else file.filename
        return {
            "ok": True,
            "filename": filename,
            "title": original_name,
            "url": f"/api/chronicles/media/audio/{filename}",
            "size": len(content),
        }

    # ---- POST /api/chronicles/upload/cover ----
    @router.post("/upload/cover")
    async def upload_cover(request: Request):
        """Upload or replace cover image for an entry."""
        _owner(request)
        form = await request.form()
        file = form.get("file")
        entry_id = form.get("entry_id")
        if not file or not hasattr(file, "filename"):
            raise HTTPException(400, "No file provided")

        content = await file.read()
        if len(content) > CHRONICLE_IMAGE_MAX:
            raise HTTPException(413, "Cover image too large")

        ext = file.filename.rsplit(".", 1)[-1].lower() if "." in file.filename else "jpg"
        allowed = {"png", "jpg", "jpeg", "webp"}
        if ext not in allowed:
            raise HTTPException(400, f"Unsupported cover type: .{ext}")

        CHRONICLE_IMAGE_DIR.mkdir(parents=True, exist_ok=True)
        filename = f"cover_{uuid.uuid4().hex[:12]}.{ext}"
        filepath = CHRONICLE_IMAGE_DIR / filename
        filepath.write_bytes(content)

        # Update entry if entry_id provided
        if entry_id:
            db = SessionLocal()
            try:
                entry = db.query(ChronicleEntry).filter(ChronicleEntry.id == entry_id).first()
                if entry:
                    # Remove old cover
                    if entry.cover_image:
                        old_path = CHRONICLE_IMAGE_DIR / entry.cover_image
                        if old_path.exists():
                            try:
                                old_path.unlink()
                            except Exception:
                                pass
                    entry.cover_image = filename
                    db.commit()
            finally:
                db.close()

        return {
            "ok": True,
            "filename": filename,
            "url": f"/api/chronicles/media/images/{filename}",
        }

    # ---- GET /api/chronicles/media/images/{filename} ----
    @router.get("/media/images/{filename}")
    async def serve_image(filename: str):
        from fastapi.responses import FileResponse
        safe_name = _sanitize_filename(filename)
        filepath = CHRONICLE_IMAGE_DIR / safe_name
        if not filepath.exists():
            raise HTTPException(404, "Image not found")
        return FileResponse(filepath)

    # ---- GET /api/chronicles/media/audio/{filename} ----
    @router.get("/media/audio/{filename}")
    async def serve_audio(request: Request, filename: str):
        from fastapi.responses import FileResponse, StreamingResponse
        safe_name = _sanitize_filename(filename)
        filepath = CHRONICLE_AUDIO_DIR / safe_name
        if not filepath.exists():
            raise HTTPException(404, "Audio not found")

        # Support Range requests for audio seeking
        file_size = filepath.stat().st_size
        range_header = request.headers.get("range")
        if range_header:
            import re as _re
            m = _re.match(r"bytes=(\d+)-(\d*)", range_header)
            if m:
                start = int(m.group(1))
                end = int(m.group(2)) if m.group(2) else file_size - 1
                end = min(end, file_size - 1)
                length = end - start + 1

                def _stream():
                    with open(filepath, "rb") as f:
                        f.seek(start)
                        remaining = length
                        while remaining > 0:
                            chunk = f.read(min(8192, remaining))
                            if not chunk:
                                break
                            remaining -= len(chunk)
                            yield chunk

                # Determine content type
                ext = safe_name.rsplit(".", 1)[-1].lower()
                ct_map = {"mp3": "audio/mpeg", "m4a": "audio/mp4", "wav": "audio/wav",
                          "ogg": "audio/ogg", "flac": "audio/flac", "aac": "audio/aac"}
                ct = ct_map.get(ext, "application/octet-stream")

                return StreamingResponse(
                    _stream(),
                    status_code=206,
                    headers={
                        "Content-Range": f"bytes {start}-{end}/{file_size}",
                        "Accept-Ranges": "bytes",
                        "Content-Length": str(length),
                        "Content-Type": ct,
                    },
                )
        return FileResponse(filepath)

    # ---- GET /api/chronicles/tags ----
    @router.get("/meta/tags")
    async def list_tags(request: Request):
        owner = _owner(request)
        db = SessionLocal()
        try:
            q = db.query(ChronicleEntry.tags).filter(ChronicleEntry.tags != None, ChronicleEntry.tags != "")
            q = _owner_filter(q, owner)
            rows = q.all()
            tag_set = set()
            for (raw,) in rows:
                for t in raw.split(","):
                    t = t.strip()
                    if t:
                        tag_set.add(t)
            return {"tags": sorted(tag_set)}
        finally:
            db.close()

    # ---- GET /api/chronicles/moods ----
    @router.get("/meta/moods")
    async def list_moods(request: Request):
        owner = _owner(request)
        db = SessionLocal()
        try:
            q = db.query(ChronicleEntry.mood).filter(ChronicleEntry.mood != None, ChronicleEntry.mood != "")
            q = _owner_filter(q, owner)
            rows = q.distinct().all()
            return {"moods": [m for (m,) in rows if m]}
        finally:
            db.close()

    return router


def _cleanup_entry_media(entry: ChronicleEntry):
    """Remove media files associated with an entry."""
    # Cover image
    if entry.cover_image:
        p = CHRONICLE_IMAGE_DIR / entry.cover_image
        if p.exists():
            try:
                p.unlink()
            except Exception:
                pass
    # Gallery images
    if entry.gallery:
        try:
            photos = json.loads(entry.gallery)
            for photo in photos:
                fn = photo.get("filename")
                if fn:
                    p = CHRONICLE_IMAGE_DIR / fn
                    if p.exists():
                        try:
                            p.unlink()
                        except Exception:
                            pass
        except (json.JSONDecodeError, TypeError):
            pass
    # Audio tracks
    if entry.audio_tracks:
        try:
            tracks = json.loads(entry.audio_tracks)
            for track in tracks:
                fn = track.get("filename")
                if fn:
                    p = CHRONICLE_AUDIO_DIR / fn
                    if p.exists():
                        try:
                            p.unlink()
                        except Exception:
                            pass
        except (json.JSONDecodeError, TypeError):
            pass
