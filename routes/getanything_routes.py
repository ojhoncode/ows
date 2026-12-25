# routes/getanything_routes.py
"""
getAnything - Universal media downloader and inspector module for Odysseus.
Inspired by OmniGet, powered by yt-dlp.
"""

import os
import re
import sys
import time
import json
import uuid
import shutil
import asyncio
import logging
import importlib
import threading
import subprocess
from pathlib import Path
from typing import Optional, Dict, Any, List
from datetime import datetime

from fastapi import APIRouter, HTTPException, Query, Request, Response, BackgroundTasks
from fastapi.responses import JSONResponse, FileResponse

from core.middleware import require_admin
from src.url_security import validate_public_http_url

logger = logging.getLogger(__name__)

_SAFE_FORMAT_RE = re.compile(r"^[A-Za-z0-9_+\[\]<>=./,\-]{1,200}$")

router = APIRouter(prefix="/api/getanything", tags=["getanything"])

# Ensure venv bin/Scripts directory is in os.environ['PATH'] so ffmpeg and other tools are discoverable
_venv_bin = str(Path(sys.prefix) / ("Scripts" if os.name == "nt" else "bin"))
if _venv_bin not in os.environ.get("PATH", ""):
    os.environ["PATH"] = _venv_bin + os.pathsep + os.environ.get("PATH", "")


def get_ffmpeg_path() -> Optional[str]:
    """Find ffmpeg binary from system PATH, venv bin/Scripts, or imageio_ffmpeg."""
    found = shutil.which("ffmpeg")
    if found:
        return found
    venv_exe = Path(sys.prefix) / ("Scripts" if os.name == "nt" else "bin") / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
    if venv_exe.is_file():
        return str(venv_exe)
    try:
        import imageio_ffmpeg
        exe = imageio_ffmpeg.get_ffmpeg_exe()
        if exe and Path(exe).is_file():
            try:
                if not venv_exe.is_file():
                    shutil.copy2(exe, venv_exe)
                    if os.name != "nt":
                        os.chmod(venv_exe, 0o755)
            except Exception:
                pass
            return str(exe)
    except Exception:
        pass
    return None

# Download destination folder
DOWNLOAD_DIR = Path.home() / "Downloads" / "Anyget"
DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)

# In-memory download queue and tracking
# download_id -> dict with info, progress, status, filepath, etc.
_DOWNLOADS: Dict[str, Dict[str, Any]] = {}
_LOCK = threading.Lock()

# History persistence file
HISTORY_FILE = DOWNLOAD_DIR / ".anyget_history.json"
_LEGACY_HISTORY = Path.home() / "Downloads" / "getAnything" / ".getanything_history.json"


def _load_history():
    global _DOWNLOADS
    target_file = HISTORY_FILE if HISTORY_FILE.exists() else (_LEGACY_HISTORY if _LEGACY_HISTORY.exists() else None)
    if not target_file or not target_file.exists():
        return
    try:
        with open(target_file, "r", encoding="utf-8") as f:
            data = json.load(f)
            if isinstance(data, list):
                with _LOCK:
                    for item in data[-50:]:
                        d_id = item.get("id")
                        if d_id and d_id not in _DOWNLOADS:
                            _DOWNLOADS[d_id] = item
    except Exception as e:
        logger.warning(f"[getAnything] Could not load history: {e}")


def _save_history():
    try:
        with _LOCK:
            items = list(_DOWNLOADS.values())[-50:]
        with open(HISTORY_FILE, "w", encoding="utf-8") as f:
            json.dump(items, f, indent=2, ensure_ascii=False)
    except Exception as e:
        logger.warning(f"[getAnything] Could not save history: {e}")


# Initialize history on module import
_load_history()

# Known platform patterns
PLATFORM_PATTERNS = [
    ("youtube", r"(?:https?:\/\/)?(?:www\.|m\.)?(?:youtube\.com|youtu\.be)\/"),
    ("tiktok", r"(?:https?:\/\/)?(?:www\.|vm\.|vt\.)?tiktok\.com\/"),
    ("instagram", r"(?:https?:\/\/)?(?:www\.)?instagram\.com\/(?:p|reel|tv|stories)\/"),
    ("twitter", r"(?:https?:\/\/)?(?:www\.)?(?:twitter\.com|x\.com)\/"),
    ("pinterest", r"(?:https?:\/\/)?(?:[a-z]{2}\.)?pinterest\.(?:com|it|fr|de|co\.uk)\/pin\/"),
    ("reddit", r"(?:https?:\/\/)?(?:www\.|v\.)?redd(?:\.it|it\.com)\/"),
    ("facebook", r"(?:https?:\/\/)?(?:www\.|m\.|fb\.)?(?:facebook\.com|fb\.watch)\/"),
    ("twitch", r"(?:https?:\/\/)?(?:www\.)?twitch\.tv\/"),
    ("bilibili", r"(?:https?:\/\/)?(?:www\.)?bilibili\.com\/video\/"),
    ("vimeo", r"(?:https?:\/\/)?(?:www\.)?vimeo\.com\/"),
    ("soundcloud", r"(?:https?:\/\/)?(?:www\.)?soundcloud\.com\/"),
    ("threads", r"(?:https?:\/\/)?(?:www\.)?threads\.net\/"),
]

SUPPORTED_PLATFORMS_META = [
    {"id": "youtube", "name": "YouTube", "icon": "youtube", "color": "#ff0000", "desc": "Video, Shorts, Audio"},
    {"id": "tiktok", "name": "TikTok", "icon": "tiktok", "color": "#00f2fe", "desc": "Video HD tanpa watermark"},
    {"id": "instagram", "name": "Instagram", "icon": "instagram", "color": "#e1306c", "desc": "Reels, Post, Story"},
    {"id": "twitter", "name": "X / Twitter", "icon": "twitter", "color": "#1da1f2", "desc": "Video & GIF"},
    {"id": "pinterest", "name": "Pinterest", "icon": "pinterest", "color": "#e60023", "desc": "Video & Pin"},
    {"id": "reddit", "name": "Reddit", "icon": "reddit", "color": "#ff4500", "desc": "Video & Audio embed"},
    {"id": "facebook", "name": "Facebook", "icon": "facebook", "color": "#1877f2", "desc": "Reels & Video publik"},
    {"id": "twitch", "name": "Twitch", "icon": "twitch", "color": "#9146ff", "desc": "Clips & VOD"},
    {"id": "vimeo", "name": "Vimeo", "icon": "vimeo", "color": "#1ab7ea", "desc": "Video resolusi tinggi"},
    {"id": "bilibili", "name": "Bilibili", "icon": "bilibili", "color": "#00aeec", "desc": "Video & Anime"},
    {"id": "soundcloud", "name": "SoundCloud", "icon": "soundcloud", "color": "#ff5500", "desc": "Audio Track MP3"},
    {"id": "generic", "name": "1,800+ Situs Lain", "icon": "globe", "color": "#10b981", "desc": "Media apa saja via link"}
]


def detect_platform_from_url(url: str) -> Dict[str, Any]:
    url_clean = (url or "").strip()
    for pid, pattern in PLATFORM_PATTERNS:
        if re.search(pattern, url_clean, re.IGNORECASE):
            for meta in SUPPORTED_PLATFORMS_META:
                if meta["id"] == pid:
                    return {**meta, "matched": True}
    return {
        "id": "generic",
        "name": "Media URL",
        "icon": "globe",
        "color": "#10b981",
        "desc": "Universal Web Extractor",
        "matched": bool(url_clean.startswith("http://") or url_clean.startswith("https://"))
    }


def format_bytes_human(num_bytes: Optional[int]) -> str:
    if num_bytes is None or num_bytes < 0:
        return "Unknown size"
    if num_bytes == 0:
        return "0 B"
    for unit in ["B", "KB", "MB", "GB", "TB"]:
        if num_bytes < 1024.0:
            return f"{num_bytes:.1f} {unit}"
        num_bytes /= 1024.0
    return f"{num_bytes:.1f} PB"


def format_duration_human(seconds: Optional[int]) -> str:
    if not seconds or seconds <= 0:
        return ""
    m, s = divmod(int(seconds), 60)
    h, m = divmod(m, 60)
    if h > 0:
        return f"{h}:{m:02d}:{s:02d}"
    return f"{m:02d}:{s:02d}"


@router.get("/supported")
async def get_supported_services():
    """Return list of featured supported platforms."""
    return JSONResponse({
        "success": True,
        "services": SUPPORTED_PLATFORMS_META,
        "download_dir": str(DOWNLOAD_DIR)
    })


@router.post("/detect")
async def detect_url_service(request: Request):
    """Detect platform from URL and validate."""
    body = await request.json()
    url = (body.get("url") or "").strip()
    if not url:
        return JSONResponse({"success": False, "error": "URL tidak boleh kosong"})
    platform = detect_platform_from_url(url)
    return JSONResponse({"success": True, "platform": platform, "url": url})


@router.post("/info")
async def extract_media_info(request: Request):
    """Inspect and extract metadata and format options from URL."""
    body = await request.json()
    url = (body.get("url") or "").strip()
    if not url:
        raise HTTPException(status_code=400, detail="URL tidak boleh kosong")
    try:
        url = validate_public_http_url(url)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=f"URL tidak diizinkan: {e}")

    platform = detect_platform_from_url(url)

    def _build_ydl_headers(target_url: str) -> dict:
        headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            "Accept-Language": "en-US,en;q=0.9,id;q=0.8",
        }
        url_lower = target_url.lower()
        if "tiktok.com" in url_lower:
            headers["Referer"] = "https://www.tiktok.com/"
        elif "instagram.com" in url_lower:
            headers["Referer"] = "https://www.instagram.com/"
        elif "twitter.com" in url_lower or "x.com" in url_lower:
            headers["Referer"] = "https://twitter.com/"
        elif "youtube.com" in url_lower or "youtu.be" in url_lower:
            headers["Referer"] = "https://www.youtube.com/"
        return headers

    # Run yt-dlp in thread to keep event loop non-blocking
    def _fetch_info():
        import yt_dlp
        ydl_opts = {
            "skip_download": True,
            "quiet": True,
            "no_warnings": True,
            "extract_flat": False,
            "socket_timeout": 25,
            "http_headers": _build_ydl_headers(url),
        }
        try:
            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                return ydl.extract_info(url, download=False)
        except Exception as first_err:
            err_msg = str(first_err).lower()
            if "rehydration" in err_msg or "challenge" in err_msg or "unable to extract" in err_msg:
                time.sleep(1.2)
                clean_opts = {
                    "skip_download": True,
                    "quiet": True,
                    "no_warnings": True,
                    "socket_timeout": 25,
                }
                with yt_dlp.YoutubeDL(clean_opts) as ydl:
                    return ydl.extract_info(url, download=False)
            raise first_err

    try:
        info = await asyncio.to_thread(_fetch_info)
    except Exception as e:
        logger.error(f"[getAnything] extract_info error: {e}")
        return JSONResponse(
            status_code=400,
            content={"success": False, "error": f"Failed to extract media information: {str(e)}"}
        )

    if not info:
        return JSONResponse(status_code=404, content={"success": False, "error": "Media information not found"})

    raw_title = info.get("title") or ""
    description = (info.get("description") or "")[:200].strip()
    uploader = info.get("uploader") or info.get("channel") or info.get("artist") or platform["name"]
    thumbnail = info.get("thumbnail") or ""
    duration = info.get("duration")
    view_count = info.get("view_count")

    # If title is a generic ID and description has text, use first line of description
    if (not raw_title or "TikTok video #" in raw_title) and description:
        first_line = description.split("\n")[0].strip()
        title = first_line[:90] if first_line else (raw_title or "TikTok Media")
    else:
        title = raw_title or "Media Download"

    # Parse and categorize available formats
    raw_formats = info.get("formats") or []
    has_ffmpeg = bool(get_ffmpeg_path())

    options = []
    # 1. Best video option (always has safe fallback chain)
    options.append({
        "id": "best_video",
        "label": "Kualitas Terbaik (Best Video)",
        "ext": "mp4",
        "format_id": "bestvideo+bestaudio/bestvideo/best[ext=mp4]/best",
        "type": "video",
        "is_default": True
    })

    # 2. Parse resolutions (supporting both landscape and portrait/vertical videos like TikTok/Reels)
    heights_found = set()
    for f in raw_formats:
        h = f.get("height")
        w = f.get("width")
        effective_res = min(h, w) if (h and w) else (h or w)
        if effective_res:
            target_res = None
            if effective_res >= 1000:
                target_res = 1080
            elif effective_res >= 700:
                target_res = 720
            elif effective_res >= 450:
                target_res = 480
            elif effective_res >= 300:
                target_res = 360

            if target_res and target_res not in heights_found:
                heights_found.add(target_res)
                # Resilient format string supporting portrait (width) and landscape (height) with fallback to best
                format_str = (
                    f"bestvideo[height<={target_res}]+bestaudio/"
                    f"bestvideo[width<={target_res}]+bestaudio/"
                    f"best[height<={target_res}]/"
                    f"best[width<={target_res}]/"
                    f"best"
                )
                options.append({
                    "id": f"res_{target_res}",
                    "label": f"Video {target_res}p",
                    "ext": "mp4",
                    "format_id": format_str,
                    "type": "video",
                    "resolution": f"{target_res}p"
                })

    # Sort resolutions descending
    video_opts = [opt for opt in options if opt["id"] != "best_video"]
    video_opts.sort(key=lambda x: int(x.get("resolution", "0").replace("p", "")), reverse=True)
    options = [options[0]] + video_opts

    # 3. Audio only options
    options.append({
        "id": "audio_best",
        "label": "Audio Saja (Best Audio)",
        "ext": "mp3",
        "format_id": "bestaudio[ext=mp3]/bestaudio[ext=m4a]/bestaudio/best",
        "type": "audio"
    })
    options.append({
        "id": "audio_mp3",
        "label": "Audio MP3",
        "ext": "mp3",
        "format_id": "bestaudio/best",
        "type": "audio"
    })

    return JSONResponse({
        "success": True,
        "platform": platform,
        "data": {
            "url": url,
            "title": title,
            "thumbnail": thumbnail,
            "duration": duration,
            "duration_formatted": format_duration_human(duration),
            "uploader": uploader,
            "description": description,
            "view_count": view_count,
            "formats": options,
            "has_ffmpeg": has_ffmpeg
        }
    })


@router.post("/download")
async def start_download(request: Request, background_tasks: BackgroundTasks):
    """Queue a media download."""
    body = await request.json()
    url = (body.get("url") or "").strip()
    format_id = body.get("format_id") or "best"
    ext = body.get("ext") or "mp4"
    title = body.get("title") or "download"
    thumbnail = body.get("thumbnail") or ""

    if not url:
        raise HTTPException(status_code=400, detail="URL tidak boleh kosong")
    try:
        url = validate_public_http_url(url)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=f"URL tidak diizinkan: {e}")
    if not _SAFE_FORMAT_RE.fullmatch(str(format_id)):
        format_id = "best"
    ext = re.sub(r"[^a-zA-Z0-9]", "", str(ext or "mp4")).lower()[:10] or "mp4"

    download_id = str(uuid.uuid4())[:8]

    # Clean filename
    safe_title = re.sub(r'[\\/*?:"<>|]', "", title)[:80].strip() or f"media_{download_id}"
    out_tmpl = str(DOWNLOAD_DIR / f"{safe_title}.%(ext)s")

    item = {
        "id": download_id,
        "url": url,
        "title": title,
        "thumbnail": thumbnail,
        "format_id": format_id,
        "ext": ext,
        "status": "queued",
        "percent": 0.0,
        "downloaded_bytes": 0,
        "total_bytes": 0,
        "speed_str": "Menghubungkan...",
        "eta_str": "--:--",
        "error": None,
        "filename": f"{safe_title}.{ext}",
        "filepath": None,
        "created_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    }

    with _LOCK:
        _DOWNLOADS[download_id] = item
    _save_history()

    # Background runner
    def _run():
        import yt_dlp

        def progress_hook(d):
            if d.get("status") == "downloading":
                total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                downloaded = d.get("downloaded_bytes") or 0
                speed = d.get("speed")
                eta = d.get("eta")

                pct = 0.0
                if total > 0:
                    pct = round((downloaded / total) * 100, 1)

                speed_str = f"{format_bytes_human(speed)}/s" if speed else "Mengunduh..."
                eta_str = f"{eta}s" if eta else "--:--"

                with _LOCK:
                    if download_id in _DOWNLOADS:
                        _DOWNLOADS[download_id]["status"] = "downloading"
                        _DOWNLOADS[download_id]["percent"] = pct
                        _DOWNLOADS[download_id]["downloaded_bytes"] = downloaded
                        _DOWNLOADS[download_id]["total_bytes"] = total
                        _DOWNLOADS[download_id]["speed_str"] = speed_str
                        _DOWNLOADS[download_id]["eta_str"] = eta_str

            elif d.get("status") == "finished":
                filename = d.get("filename")
                with _LOCK:
                    if download_id in _DOWNLOADS:
                        _DOWNLOADS[download_id]["status"] = "finished"
                        _DOWNLOADS[download_id]["percent"] = 100.0
                        _DOWNLOADS[download_id]["speed_str"] = "Finished"
                        _DOWNLOADS[download_id]["eta_str"] = "0s"
                        if filename:
                            _DOWNLOADS[download_id]["filepath"] = str(filename)
                            _DOWNLOADS[download_id]["filename"] = Path(filename).name

        # Always ensure format has a safe fallback chain so yt-dlp never raises "Requested format is not available"
        safe_format = format_id or "best"
        if not safe_format.endswith("/best"):
            safe_format = f"{safe_format}/bestvideo+bestaudio/best"

        ydl_opts = {
            "format": safe_format,
            "outtmpl": out_tmpl,
            "progress_hooks": [progress_hook],
            "quiet": True,
            "no_warnings": True,
            "socket_timeout": 30,
            "http_headers": {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
                "Accept-Language": "en-US,en;q=0.9,id;q=0.8",
                "Referer": "https://www.tiktok.com/" if "tiktok.com" in url.lower() else (
                    "https://www.instagram.com/" if "instagram.com" in url.lower() else (
                        "https://twitter.com/" if ("twitter.com" in url.lower() or "x.com" in url.lower()) else (
                            "https://www.youtube.com/" if ("youtube.com" in url.lower() or "youtu.be" in url.lower()) else "https://www.google.com/"
                        )
                    )
                )
            }
        }

        # Configure ffmpeg for muxing high-res streams (1080p/4K) and audio extraction
        ffmpeg_bin = get_ffmpeg_path()
        if ffmpeg_bin:
            ydl_opts["ffmpeg_location"] = ffmpeg_bin

        # If audio conversion requested and ffmpeg is available
        if ext == "mp3" and ffmpeg_bin:
            ydl_opts["postprocessors"] = [{
                "key": "FFmpegExtractAudio",
                "preferredcodec": "mp3",
                "preferredquality": "192",
            }]

        try:
            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                ydl.download([url])

            with _LOCK:
                if download_id in _DOWNLOADS:
                    _DOWNLOADS[download_id]["status"] = "finished"
                    _DOWNLOADS[download_id]["percent"] = 100.0
            _save_history()

        except Exception as first_err:
            logger.warning(f"[Anyget] Download attempt 1 failed for {download_id} with format {safe_format}: {first_err}. Attempting fallback to best...")
            try:
                # Fallback to simple best format without complex postprocessors
                ydl_opts["format"] = "best"
                if "postprocessors" in ydl_opts:
                    del ydl_opts["postprocessors"]
                with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                    ydl.download([url])

                with _LOCK:
                    if download_id in _DOWNLOADS:
                        _DOWNLOADS[download_id]["status"] = "finished"
                        _DOWNLOADS[download_id]["percent"] = 100.0
                _save_history()
            except Exception as final_err:
                logger.error(f"[Anyget] Download failed completely for {download_id}: {final_err}")
                with _LOCK:
                    if download_id in _DOWNLOADS:
                        _DOWNLOADS[download_id]["status"] = "error"
                        _DOWNLOADS[download_id]["error"] = str(final_err)
                _save_history()

    background_tasks.add_task(_run)

    return JSONResponse({
        "success": True,
        "message": "Pengunduhan dimulai",
        "download": item
    })


@router.get("/downloads")
async def list_downloads():
    """List all downloads (active & history)."""
    with _LOCK:
        items = list(_DOWNLOADS.values())
    items.sort(key=lambda x: x.get("created_at", ""), reverse=True)
    return JSONResponse({
        "success": True,
        "downloads": items,
        "download_dir": str(DOWNLOAD_DIR)
    })


@router.post("/cancel")
async def cancel_download(request: Request):
    """Mark a download as cancelled."""
    body = await request.json()
    download_id = body.get("id")
    with _LOCK:
        if download_id in _DOWNLOADS:
            _DOWNLOADS[download_id]["status"] = "cancelled"
            _DOWNLOADS[download_id]["speed_str"] = "Dibatalkan"
    _save_history()
    return JSONResponse({"success": True})


@router.post("/delete")
async def delete_download_item(request: Request):
    """Delete a single download item from history and queue."""
    global _DOWNLOADS
    try:
        data = await request.json()
    except Exception:
        data = {}
    download_id = data.get("id")
    if not download_id:
        return JSONResponse(status_code=400, content={"success": False, "error": "Missing download id"})

    with _LOCK:
        if download_id in _DOWNLOADS:
            item = _DOWNLOADS.pop(download_id)
            if item.get("status") in ["downloading", "queued"]:
                item["cancelled"] = True
    _save_history()
    return JSONResponse({"success": True, "id": download_id})


@router.post("/clear-history")
async def clear_download_history():
    """Clear completed and failed items from download history."""
    global _DOWNLOADS
    with _LOCK:
        _DOWNLOADS = {
            k: v for k, v in _DOWNLOADS.items()
            if v.get("status") in ["downloading", "queued"]
        }
    _save_history()
    return JSONResponse({"success": True})


@router.post("/open-folder")
async def open_download_folder(request: Request):
    """Open the downloads folder in Windows File Explorer."""
    require_admin(request)
    try:
        folder_str = str(DOWNLOAD_DIR)
        if sys.platform == "win32":
            os.startfile(folder_str)
        elif sys.platform == "darwin":
            subprocess.Popen(["open", folder_str])
        else:
            if not (os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")):
                return JSONResponse({"success": False, "path": folder_str, "error": "Mode server headless: tidak ada sesi desktop grafis."})
            subprocess.Popen(["xdg-open", folder_str])
        return JSONResponse({"success": True, "path": folder_str})
    except Exception as e:
        return JSONResponse(status_code=500, content={"success": False, "error": str(e)})


@router.get("/file/{download_id}")
async def serve_downloaded_file(download_id: str):
    """Directly stream or download the finished file."""
    with _LOCK:
        item = _DOWNLOADS.get(download_id)
    if not item or not item.get("filepath"):
        raise HTTPException(status_code=404, detail="Berkas tidak ditemukan")

    file_path = Path(item["filepath"])
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="Berkas fisik tidak ditemukan di disk")

    return FileResponse(
        path=str(file_path),
        filename=file_path.name,
        media_type="application/octet-stream"
    )


# ── System Maintenance & 1-Click Update ────────────────────────────────────

@router.get("/system/status")
async def get_system_maintenance_status():
    """Check yt-dlp version, ffmpeg availability, and temp files status."""
    import yt_dlp
    version = getattr(yt_dlp.version, "__version__", "Unknown")
    ffmpeg_path = get_ffmpeg_path()
    has_ffmpeg = bool(ffmpeg_path)

    # Count temp files in download dir
    temp_files = []
    total_temp_bytes = 0
    if DOWNLOAD_DIR.exists():
        for p in DOWNLOAD_DIR.iterdir():
            if p.is_file() and (p.suffix in [".part", ".ytdl"] or ".part-" in p.name):
                temp_files.append(p)
                try:
                    total_temp_bytes += p.stat().st_size
                except Exception:
                    pass

    return JSONResponse({
        "success": True,
        "engine": {
            "name": "yt-dlp",
            "version": version,
            "status": "ready"
        },
        "ffmpeg": {
            "installed": has_ffmpeg,
            "path": ffmpeg_path,
            "status_text": "Tersedia (Siap 1080p/4K & MP3)" if has_ffmpeg else "Belum Terpasang (Unduhan Standar Aktif)"
        },
        "temp_files": {
            "count": len(temp_files),
            "size_formatted": format_bytes_human(total_temp_bytes) if total_temp_bytes > 0 else "0 B",
            "bytes": total_temp_bytes
        },
        "download_dir": str(DOWNLOAD_DIR)
    })


@router.post("/system/install-ffmpeg")
async def install_system_ffmpeg(request: Request):
    """Install or setup FFmpeg using imageio-ffmpeg for high-resolution muxing and audio extraction."""
    require_admin(request)
    existing = get_ffmpeg_path()
    if existing:
        return JSONResponse({
            "success": True,
            "installed": True,
            "path": existing,
            "message": "FFmpeg sudah terpasang dan siap digunakan!"
        })

    def _do_install():
        if getattr(sys, "frozen", False):
            logger.info("[Anyget] Skipping pip install in standalone frozen build.")
            return
        try:
            logger.info("[Anyget] Installing imageio-ffmpeg via pip...")
            res = subprocess.run(
                [sys.executable, "-m", "pip", "install", "imageio-ffmpeg"],
                capture_output=True,
                text=True,
                check=False
            )
            logger.info(f"[Anyget] pip install imageio-ffmpeg output: {res.stdout}")
            try:
                import imageio_ffmpeg
                exe = imageio_ffmpeg.get_ffmpeg_exe()
                venv_exe = Path(sys.prefix) / ("Scripts" if os.name == "nt" else "bin") / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
                if exe and Path(exe).is_file() and not venv_exe.is_file():
                    shutil.copy2(exe, venv_exe)
                    if os.name != "nt":
                        os.chmod(venv_exe, 0o755)
            except Exception as copy_err:
                logger.warning(f"[Anyget] Could not copy ffmpeg to venv: {copy_err}")
        except Exception as e:
            logger.error(f"[Anyget] FFmpeg installation failed: {e}")

    await asyncio.to_thread(_do_install)

    final_path = get_ffmpeg_path()
    if final_path:
        return JSONResponse({
            "success": True,
            "installed": True,
            "path": final_path,
            "message": "FFmpeg successfully installed. Ready for 1080p, 4K, and MP3 downloads."
        })
    else:
        return JSONResponse({
            "success": False,
            "installed": False,
            "message": "Failed to install FFmpeg automatically. Please try again."
        }, status_code=500)


@router.post("/system/update-engine")
async def update_ytdlp_engine(request: Request):
    """Safely upgrade yt-dlp package using the active Python environment."""
    require_admin(request)
    import yt_dlp
    old_version = getattr(yt_dlp.version, "__version__", "Unknown")

    if getattr(sys, "frozen", False):
        return JSONResponse({
            "success": True,
            "is_updated": False,
            "version": old_version,
            "message": f"Mode standalone aktif — yt-dlp v{old_version} dibundel dalam aplikasi.",
        })

    def _do_upgrade():
        cmd = [sys.executable, "-m", "pip", "install", "--upgrade", "yt-dlp"]
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
        return result

    try:
        res = await asyncio.to_thread(_do_upgrade)
        importlib.reload(yt_dlp)
        importlib.reload(yt_dlp.version)
        new_version = getattr(yt_dlp.version, "__version__", old_version)

        is_updated = (old_version != new_version)
        if is_updated:
            msg = f"yt-dlp engine updated from v{old_version} to v{new_version}."
        else:
            msg = f"yt-dlp engine is up to date (v{new_version})."

        return JSONResponse({
            "success": True,
            "is_updated": is_updated,
            "old_version": old_version,
            "new_version": new_version,
            "message": msg,
            "output": res.stdout[:500] if res.stdout else ""
        })
    except Exception as e:
        logger.error(f"[Anyget] Failed to upgrade yt-dlp: {e}")
        return JSONResponse(status_code=500, content={
            "success": False,
            "error": f"Failed to update engine: {str(e)}",
            "current_version": old_version
        })


@router.post("/system/clean-temp")
async def clean_temp_download_files(request: Request):
    """Remove orphaned .part and .ytdl files from download directory."""
    require_admin(request)
    deleted_count = 0
    freed_bytes = 0

    if DOWNLOAD_DIR.exists():
        for p in list(DOWNLOAD_DIR.iterdir()):
            if p.is_file() and (p.suffix in [".part", ".ytdl"] or ".part-" in p.name):
                try:
                    freed_bytes += p.stat().st_size
                    p.unlink(missing_ok=True)
                    deleted_count += 1
                except Exception as e:
                    logger.warning(f"[Anyget] Could not delete temp file {p}: {e}")

    msg = (
        f"Cleaned {deleted_count} temporary files ({format_bytes_human(freed_bytes)} freed)."
        if deleted_count > 0
        else "No temporary files to clean."
    )
    return JSONResponse({
        "success": True,
        "deleted_count": deleted_count,
        "freed_bytes_formatted": format_bytes_human(freed_bytes),
        "message": msg
    })


def setup_getanything_routes():
    """Export router for app.include_router() integration."""
    return router
