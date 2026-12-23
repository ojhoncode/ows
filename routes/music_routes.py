"""API endpoints for streaming charts and trending playlists from YouTube Music."""
import os
import json
import asyncio
import logging
import re
import shutil
import threading
import time
import requests
from urllib.parse import urlparse, parse_qs
from typing import Optional
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from starlette.responses import FileResponse
from pydantic import BaseModel
from ytmusicapi import YTMusic
import yt_dlp

from src.constants import DATA_DIR

logger = logging.getLogger(__name__)

MUSIC_CACHE_DIR = os.path.join(DATA_DIR, "music_cache")
os.makedirs(MUSIC_CACHE_DIR, exist_ok=True)
MUSIC_CACHE_META_FILE = os.path.join(MUSIC_CACHE_DIR, "metadata.json")


def _load_cache_metadata() -> dict:
    if os.path.exists(MUSIC_CACHE_META_FILE):
        try:
            with open(MUSIC_CACHE_META_FILE, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            return {}
    return {}


def _save_cache_metadata(meta: dict):
    try:
        with open(MUSIC_CACHE_META_FILE, "w", encoding="utf-8") as f:
            json.dump(meta, f, indent=2, ensure_ascii=False)
    except Exception as e:
        logger.error(f"Error saving music cache metadata: {e}")


def _get_local_cached_audio(video_id: str) -> tuple[Optional[str], Optional[str]]:
    """Return (file_path, mime_type) if audio file exists locally in music_cache."""
    meta = _load_cache_metadata()
    record = meta.get(video_id)
    if record and record.get("filePath") and os.path.exists(record["filePath"]):
        return record["filePath"], record.get("mimeType", "audio/mpeg")

    # Fallback to scanning filenames in MUSIC_CACHE_DIR
    if os.path.exists(MUSIC_CACHE_DIR):
        for fname in os.listdir(MUSIC_CACHE_DIR):
            if fname.startswith(f"{video_id}.") and not fname.endswith(".json") and not fname.endswith(".part"):
                fpath = os.path.join(MUSIC_CACHE_DIR, fname)
                ext = fname.split(".")[-1].lower()
                mime = "audio/webm" if "webm" in ext else ("audio/mp4" if "m4a" in ext else "audio/mpeg")
                return fpath, mime
    return None, None


def _build_ydl_opts(
    outtmpl: Optional[str] = None,
    player_clients: Optional[list[str]] = None,
    format_selector: str = "bestaudio/best",
) -> dict:
    """Shared yt-dlp configuration enabling Node runtime and EJS challenge scripts."""
    node_path = shutil.which("node")
    opts = {
        "format": format_selector,
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "extract_flat": False,
        "source_address": "0.0.0.0",
        "js_runtimes": {"node": {"path": node_path}} if node_path else {},
        "remote_components": {"ejs:github"},
    }
    if player_clients:
        opts["extractor_args"] = {"youtube": {"player_client": list(player_clients)}}
    if outtmpl:
        opts["outtmpl"] = outtmpl
    return opts


def _do_download_track(video_id: str, title: Optional[str] = None, artist: Optional[str] = None, duration: Optional[str] = None, thumbnail: Optional[str] = None) -> dict:
    local_path, mime = _get_local_cached_audio(video_id)
    meta = _load_cache_metadata()
    if local_path and os.path.exists(local_path):
        record = meta.get(video_id) or {
            "videoId": video_id,
            "title": title or "Downloaded Track",
            "artist": artist or "YouTube Music",
            "duration": duration or "0:00",
            "thumbnail": thumbnail or f"https://img.youtube.com/vi/{video_id}/mqdefault.jpg",
            "filePath": local_path,
            "fileName": os.path.basename(local_path),
            "fileSize": os.path.getsize(local_path),
            "mimeType": mime,
            "downloadedAt": time.time()
        }
        meta[video_id] = record
        _save_cache_metadata(meta)
        return record

    out_tmpl = os.path.join(MUSIC_CACHE_DIR, f"{video_id}.%(ext)s")
    ydl_opts = _build_ydl_opts(outtmpl=out_tmpl)
    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=True)
        ext = info.get("ext", "webm")
        target_path = os.path.join(MUSIC_CACHE_DIR, f"{video_id}.{ext}")
        if not os.path.exists(target_path):
            for fn in os.listdir(MUSIC_CACHE_DIR):
                if fn.startswith(f"{video_id}.") and not fn.endswith(".json") and not fn.endswith(".part"):
                    target_path = os.path.join(MUSIC_CACHE_DIR, fn)
                    ext = fn.split(".")[-1].lower()
                    break

        file_size = os.path.getsize(target_path) if os.path.exists(target_path) else 0
        final_title = title or info.get("title") or "Unknown Title"
        final_artist = artist or info.get("uploader") or info.get("channel") or "Unknown Artist"
        final_duration = duration or str(info.get("duration", "0:00"))
        final_thumb = thumbnail or info.get("thumbnail") or f"https://img.youtube.com/vi/{video_id}/mqdefault.jpg"
        final_mime = "audio/webm" if "webm" in ext else ("audio/mp4" if "m4a" in ext else "audio/mpeg")

        record = {
            "videoId": video_id,
            "title": final_title,
            "artist": final_artist,
            "duration": final_duration,
            "thumbnail": final_thumb,
            "filePath": target_path,
            "fileName": os.path.basename(target_path),
            "fileSize": file_size,
            "mimeType": final_mime,
            "downloadedAt": time.time(),
        }
        meta[video_id] = record
        _save_cache_metadata(meta)
        return record

# Cache for extracted Google Video stream URLs: video_id -> {url, headers, content_type, duration, title, expires_at}
_stream_cache = {}
_resolve_locks: dict[str, threading.Lock] = {}
_resolve_locks_guard = threading.Lock()

# Ordered fallback walk for yt-dlp last resort (IPv4-bound)
_PLAYER_CLIENTS_ORDER: tuple[Optional[list[str]], ...] = (
    ["android_vr"],
    ["web_safari"],
    None,
)
_STREAM_FORMAT_SELECTOR = "bestaudio[protocol^=https]/bestaudio/best[ext=mp4]/18/best"
_STREAM_BLOCK_BYTES = 512 * 1024
_PROBE_ONE_MIB_OFFSET = 1_100_000

# Direct InnerTube player profiles inspired by ytm-rs (fast, un-ciphered, no PO token needed)
_INNERTUBE_CLIENTS: dict[str, dict] = {
    "VISIONOS": {
        "id": "101",
        "version": "1.02",
        "ua": "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
        "model": "RealityDevice17,1",
        "os": "visionOS",
        "os_version": "26.5.23O471",
        "itags": (251, 140, 139),
    },
    "IOS_PRODUCER": {
        "id": "92",
        "version": "0.147.945",
        "ua": "com.google.ios.youtubeproducer/0.147.945 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
        "model": "iPhone16,2",
        "os": "iPhone",
        "os_version": "18.3.2.22D82",
        "itags": (140, 139),
    },
}

_visitor_lock = threading.Lock()
_visitor_cache: dict[str, object] = {"value": "", "expires_at": 0.0}
# Set True automatically when YouTube cuts visionOS progressive URLs at 1 MiB (403)
_visionos_file_refused = False
# Short negative cache so failed prefetch IDs do not pile up in background threads
_resolve_fail_until: dict[str, float] = {}
_prefetch_inflight: set[str] = set()
_prefetch_guard = threading.Lock()


def _schedule_stream_prefetch(video_id: str) -> bool:
    """Warm `_stream_cache` in a background thread so Next-track playback starts immediately."""
    if not video_id:
        return False
    now = time.time()
    cached = _stream_cache.get(video_id)
    if cached and cached.get("expires_at", 0) > now:
        return False
    if _resolve_fail_until.get(video_id, 0) > now:
        return False
    with _prefetch_guard:
        if video_id in _prefetch_inflight:
            return False
        _prefetch_inflight.add(video_id)

    def _worker():
        try:
            _get_stream_info(video_id)
        except Exception as exc:
            _resolve_fail_until[video_id] = time.time() + 60
            logger.debug("Prefetch stream info skipped for %s: %s", video_id, exc)
        finally:
            with _prefetch_guard:
                _prefetch_inflight.discard(video_id)

    threading.Thread(target=_worker, daemon=True, name=f"music-prefetch-{video_id[:8]}").start()
    return True


def _get_resolve_lock(video_id: str) -> threading.Lock:
    """Return a per-videoId lock so concurrent range/stream requests coalesce."""
    with _resolve_locks_guard:
        lock = _resolve_locks.get(video_id)
        if lock is None:
            if len(_resolve_locks) > 256:
                _resolve_locks.clear()
            lock = threading.Lock()
            _resolve_locks[video_id] = lock
        return lock


def _client_media_headers(stream_url: str, base_headers: Optional[dict] = None) -> dict:
    """Align Origin/Referer headers with the `c=` client baked into the googlevideo URL."""
    headers = dict(base_headers or {})
    try:
        qs = parse_qs(urlparse(stream_url).query)
        client_name = (qs.get("c", [""])[0] or "").upper()
    except Exception:
        client_name = ""

    if client_name.startswith(("ANDROID", "IOS")) or client_name == "VISIONOS":
        # Native clients reject Origin/Referer on googlevideo media requests
        for key in list(headers.keys()):
            if key.lower() in ("origin", "referer"):
                headers.pop(key, None)
    elif client_name == "WEB_REMIX":
        headers.setdefault("Origin", "https://music.youtube.com")
        headers.setdefault("Referer", "https://music.youtube.com/")
    elif client_name.startswith(("TVHTML5", "WEB", "MWEB")):
        headers.setdefault("Origin", "https://www.youtube.com")
        headers.setdefault("Referer", "https://www.youtube.com/")
    return headers


def _get_visitor_data(force_refresh: bool = False) -> str:
    """Fetch and cache YouTube Music visitorData for anonymous InnerTube player calls."""
    now = time.time()
    if not force_refresh and _visitor_cache.get("value") and float(_visitor_cache.get("expires_at", 0.0)) > now:
        return str(_visitor_cache["value"])

    with _visitor_lock:
        now = time.time()
        if not force_refresh and _visitor_cache.get("value") and float(_visitor_cache.get("expires_at", 0.0)) > now:
            return str(_visitor_cache["value"])
        try:
            res = requests.get(
                "https://music.youtube.com/",
                headers={
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
                    "Accept-Language": "en-US,en;q=0.9",
                },
                timeout=8,
            )
            match = re.search(r'"VISITOR_DATA":"([^"]+)"', res.text)
            if match:
                vd = match.group(1)
                _visitor_cache["value"] = vd
                _visitor_cache["expires_at"] = time.time() + 21600  # 6 hours
                return vd
        except Exception as exc:
            logger.debug("Failed to fetch YouTube visitorData: %s", exc)
    return str(_visitor_cache.get("value") or "")


def _is_original_audio_track(fmt: dict) -> bool:
    """Detect non-dubbed original audio track from YouTube xtags or audioIsDefault."""
    import base64
    xtags = fmt.get("xtags")
    if isinstance(xtags, str) and xtags:
        try:
            padded = xtags + "=" * (-len(xtags) % 4)
            raw = base64.urlsafe_b64decode(padded.encode("ascii"))
            if b"\x05acont\x12\x08original" in raw:
                return True
            if b"\x05acont\x12\x06dubbed" in raw:
                return False
        except Exception:
            pass
    audio_track = fmt.get("audioTrack")
    return bool(isinstance(audio_track, dict) and audio_track.get("audioIsDefault"))


def _pick_innertube_audio_format(formats: list[dict], itags: tuple[int, ...]) -> Optional[dict]:
    """Select the highest-priority audio format in its original language."""
    for itag in itags:
        matches = [f for f in formats if f.get("itag") == itag and f.get("url")]
        if not matches:
            continue
        for cand in matches:
            if _is_original_audio_track(cand):
                return cand
        return matches[0]
    return None


def _with_googlevideo_range(url: str, start: int, end: int) -> str:
    """Attach googlevideo `&range=a-b` query param, replacing any existing range param."""
    if "range=" in url:
        return re.sub(r"([?&])range=\d+-\d+", rf"\1range={start}-{end}", url, count=1)
    sep = "&" if "?" in url else "?"
    return f"{url}{sep}range={start}-{end}"


def _probe_direct_stream_url(stream_url: str, headers: dict, total_size: int = 0) -> str:
    """Probe byte 0 and past 1 MiB (ytm-rs check) so 1 MiB 403 cutoff traps are rejected early.

    Returns 'ok', 'cut_1mb', or 'fail'.
    """
    is_googlevideo = "googlevideo.com" in stream_url
    try:
        if is_googlevideo:
            p0 = requests.get(_with_googlevideo_range(stream_url, 0, 16383), headers=headers, timeout=8)
        else:
            p0 = requests.get(stream_url, headers={**headers, "Range": "bytes=0-16383"}, timeout=8)
        try:
            ctype = str(p0.headers.get("Content-Type") or "").lower()
            if p0.status_code not in (200, 206) or not p0.content:
                return "fail"
            if ctype and not (ctype.startswith("audio/") or ctype.startswith("video/") or ctype == "application/octet-stream"):
                return "fail"
        finally:
            p0.close()

        # Verify past 1 MiB so mid-song 403 cutoffs do not surprise playback later
        if total_size > _PROBE_ONE_MIB_OFFSET + 16384 or (total_size == 0 and is_googlevideo):
            end_1m = _PROBE_ONE_MIB_OFFSET + 16383
            if is_googlevideo:
                p1 = requests.get(_with_googlevideo_range(stream_url, _PROBE_ONE_MIB_OFFSET, end_1m), headers=headers, timeout=8)
            else:
                p1 = requests.get(stream_url, headers={**headers, "Range": f"bytes={_PROBE_ONE_MIB_OFFSET}-{end_1m}"}, timeout=8)
            try:
                if p1.status_code == 403:
                    return "cut_1mb"
                if p1.status_code not in (200, 206) or not p1.content:
                    return "fail"
            finally:
                p1.close()
        return "ok"
    except Exception as exc:
        logger.debug("Direct probe failed for %s: %s", stream_url[:64], exc)
        return "fail"


def _probe_stream_url(ydl, stream_url: str, headers: dict, total_size: int = 0) -> bool:
    """Verify via 16KB Range reads (0 and >1 MiB) that googlevideo actually serves media bytes."""
    probe_headers = {**headers, "Range": "bytes=0-16383"}
    try:
        req = yt_dlp.networking.common.Request(stream_url, headers=probe_headers)
        resp = ydl.urlopen(req)
        try:
            status = getattr(resp, "status", 200)
            ctype = ""
            resp_headers = getattr(resp, "headers", None)
            if resp_headers:
                ctype = str(resp_headers.get("Content-Type") or "").lower()
            if status not in (200, 206):
                return False
            if ctype and not (ctype.startswith("audio/") or ctype.startswith("video/") or ctype == "application/octet-stream"):
                return False
            chunk = resp.read(16384)
            if not chunk:
                return False
        finally:
            try:
                resp.close()
            except Exception:
                pass

        if total_size > _PROBE_ONE_MIB_OFFSET + 16384 or (total_size == 0 and "googlevideo.com" in stream_url):
            end_1m = _PROBE_ONE_MIB_OFFSET + 16383
            req1 = yt_dlp.networking.common.Request(stream_url, headers={**headers, "Range": f"bytes={_PROBE_ONE_MIB_OFFSET}-{end_1m}"})
            resp1 = ydl.urlopen(req1)
            try:
                if getattr(resp1, "status", 200) not in (200, 206):
                    return False
                if not resp1.read(16384):
                    return False
            finally:
                try:
                    resp1.close()
                except Exception:
                    pass
        return True
    except Exception as exc:
        logger.debug("Stream probe failed for %s: %s", stream_url[:64], exc)
        return False


def _innertube_player_request(video_id: str, client_key: str, visitor_data: str) -> dict:
    """Call YouTube InnerTube `/player` directly using ytm-rs client profiles."""
    c = _INNERTUBE_CLIENTS[client_key]
    body = {
        "context": {
            "client": {
                "clientName": client_key,
                "clientVersion": c["version"],
                "deviceMake": "Apple",
                "deviceModel": c["model"],
                "userAgent": c["ua"],
                "osName": c["os"],
                "osVersion": c["os_version"],
                "hl": "en",
                "gl": "US",
            }
        },
        "videoId": video_id,
        "contentCheckOk": True,
        "racyCheckOk": True,
    }
    headers = {
        "User-Agent": c["ua"],
        "X-YouTube-Client-Name": c["id"],
        "X-YouTube-Client-Version": c["version"],
        "Origin": "https://www.youtube.com",
    }
    if visitor_data:
        body["context"]["client"]["visitorData"] = visitor_data
        headers["X-Goog-Visitor-Id"] = visitor_data

    res = requests.post(
        "https://www.youtube.com/youtubei/v1/player?prettyPrint=false",
        json=body,
        headers=headers,
        timeout=8,
    )
    res.raise_for_status()
    return res.json()


def _resolve_innertube_stream(
    video_id: str,
    prefer_source: Optional[str] = None,
    prefer_itag: Optional[int] = None,
) -> Optional[dict]:
    """Fast direct InnerTube stream extraction (IOS_PRODUCER / VISIONOS) before yt-dlp."""
    global _visionos_file_refused
    now = time.time()

    if prefer_source in ("VISIONOS", "IOS_PRODUCER"):
        order = [prefer_source]
    elif _visionos_file_refused:
        order = ["IOS_PRODUCER", "VISIONOS"]
    else:
        order = ["VISIONOS", "IOS_PRODUCER"]

    vd = _get_visitor_data(force_refresh=False)
    for client_key in order:
        c = _INNERTUBE_CLIENTS[client_key]
        attempts = [vd]
        # Stale visitorData triggers LOGIN_REQUIRED on VISIONOS; refresh once cleanly
        if client_key == "VISIONOS":
            attempts.append("__REFRESH__")

        for tok in attempts:
            cur_vd = _get_visitor_data(force_refresh=True) if tok == "__REFRESH__" else tok
            try:
                resp = _innertube_player_request(video_id, client_key, cur_vd)
            except Exception as exc:
                logger.debug("InnerTube %s request failed for %s: %s", client_key, video_id, exc)
                break

            status = resp.get("playabilityStatus", {}).get("status")
            if status != "OK":
                if tok != "__REFRESH__" and client_key == "VISIONOS":
                    continue
                break

            formats = resp.get("streamingData", {}).get("adaptiveFormats") or []
            itags = (prefer_itag,) if prefer_itag else c["itags"]
            cand = _pick_innertube_audio_format(formats, itags)
            if not cand or not cand.get("url"):
                break

            stream_url = cand["url"]
            try:
                total_size = int(cand.get("contentLength") or 0)
            except Exception:
                total_size = 0
            headers = _client_media_headers(stream_url, {"User-Agent": c["ua"]})
            probe = _probe_direct_stream_url(stream_url, headers, total_size=total_size)
            if probe == "ok":
                itag = int(cand.get("itag") or 140)
                content_type = "audio/webm" if itag == 251 else "audio/mp4"
                dur_ms = 0
                try:
                    dur_ms = int(cand.get("approxDurationMs") or 0)
                except Exception:
                    dur_ms = 0
                vd_details = resp.get("videoDetails") or {}
                return {
                    "url": stream_url,
                    "headers": headers,
                    "content_type": content_type,
                    "content_length": total_size,
                    "duration": round(dur_ms / 1000) if dur_ms > 0 else None,
                    "title": vd_details.get("title"),
                    "source": client_key,
                    "itag": itag,
                    "player_clients": [client_key.lower()],
                    "expires_at": now + 14400,
                }
            if probe == "cut_1mb" and client_key == "VISIONOS":
                # Same behavior noted in ytm-rs: YouTube cuts visionOS progressive files past 1 MiB
                _visionos_file_refused = True
                logger.warning("VISIONOS stream cut past 1 MiB for %s; switching session priority to IOS_PRODUCER", video_id)
                break
            break
    return None


def _resolve_playable_candidates(title: str, artist: Optional[str] = None, exclude_id: Optional[str] = None) -> list[dict]:
    """Find alternative playable audio candidates via YTMusic search (BitChord resolveAudio pattern)."""
    yt = YTMusic()
    clean_title = re.sub(r'\(.*?\)|\[.*?\]|Official|Video|MV|Audio|Lyric|HD|4K', '', title or '', flags=re.I).strip()
    q = f"{clean_title} {artist or ''}".strip() or (title or "").strip()
    if not q:
        return []
    results = yt.search(f"{q} audio", filter="songs")
    candidates = []
    for r in (results or [])[:8]:
        vid = r.get("videoId")
        if vid and vid != exclude_id:
            r_artists = r.get("artists", [])
            r_artist_names = ", ".join([a.get("name") for a in r_artists if isinstance(a, dict) and a.get("name")]) or (artist or "YouTube Music")
            thumbnails = r.get("thumbnails", [])
            thumb_url = thumbnails[-1].get("url") if thumbnails else f"https://img.youtube.com/vi/{vid}/mqdefault.jpg"
            candidates.append({
                "videoId": vid,
                "title": r.get("title") or title,
                "artist": r_artist_names,
                "thumbnail": thumb_url,
            })
    return candidates


def _get_stream_info(
    video_id: str,
    force_refresh: bool = False,
    prefer_source: Optional[str] = None,
    prefer_itag: Optional[int] = None,
) -> dict:
    """Extract and probe a verified audio stream URL (fast InnerTube first, yt-dlp last resort)."""
    now = time.time()
    if not force_refresh:
        cached = _stream_cache.get(video_id)
        if cached and cached.get("expires_at", 0) > now:
            return cached

    with _get_resolve_lock(video_id):
        now = time.time()
        if not force_refresh:
            cached = _stream_cache.get(video_id)
            if cached and cached.get("expires_at", 0) > now:
                return cached

        # 1. Direct InnerTube /player (ytm-rs strategy: ~300-600ms, no yt-dlp subprocess overhead)
        it_entry = _resolve_innertube_stream(video_id, prefer_source=prefer_source, prefer_itag=prefer_itag)
        if not it_entry and prefer_source:
            # Retry any healthy InnerTube source if the pinned one changed/refused
            it_entry = _resolve_innertube_stream(video_id)
        if it_entry:
            _resolve_fail_until.pop(video_id, None)
            _stream_cache[video_id] = it_entry
            return it_entry

        # 2. Last resort: yt-dlp fallback
        last_err: Optional[Exception] = None
        for clients in _PLAYER_CLIENTS_ORDER:
            ydl_opts = _build_ydl_opts(
                player_clients=clients,
                format_selector=_STREAM_FORMAT_SELECTOR,
            )
            try:
                with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                    info = ydl.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=False)
                    if not info:
                        continue

                    candidates = []
                    if info.get("url"):
                        candidates.append(info)
                    for fmt in reversed(info.get("formats") or []):
                        fmt_url = fmt.get("url")
                        if (
                            fmt_url
                            and fmt.get("acodec") not in (None, "none")
                            and str(fmt.get("protocol") or "https").startswith("http")
                            and fmt_url != info.get("url")
                        ):
                            candidates.append(fmt)

                    for cand in candidates[:5]:
                        stream_url = cand.get("url")
                        if not stream_url:
                            continue
                        try:
                            total_size = int(cand.get("filesize") or cand.get("filesize_approx") or 0)
                        except Exception:
                            total_size = 0
                        headers = _client_media_headers(stream_url, cand.get("http_headers") or info.get("http_headers") or {})
                        if not _probe_stream_url(ydl, stream_url, headers, total_size=total_size):
                            continue
                        ext = (cand.get("ext") or info.get("ext") or "webm").lower()
                        content_type = "audio/webm" if "webm" in ext else ("audio/mp4" if ext in ("m4a", "mp4") else "audio/mpeg")
                        entry = {
                            "url": stream_url,
                            "headers": headers,
                            "content_type": content_type,
                            "content_length": total_size,
                            "duration": info.get("duration"),
                            "title": info.get("title"),
                            "source": "YTDLP",
                            "itag": cand.get("format_id"),
                            "player_clients": clients,
                            "expires_at": now + 14400,  # 4 hours TTL
                        }
                        _resolve_fail_until.pop(video_id, None)
                        _stream_cache[video_id] = entry
                        return entry
                    logger.warning("Client %s minted unusable stream URL for %s; trying next client", clients or ["default"], video_id)
            except Exception as exc:
                last_err = exc
                logger.debug("Client %s failed for %s: %s", clients or ["default"], video_id, exc)

        raise ValueError(f"No playable audio stream extracted for {video_id}: {last_err}")


def _extract_playlist_id(url: str) -> str | None:
    """Extract playlist ID from YouTube or YouTube Music playlist URLs.
    
    Supports:
      - https://music.youtube.com/playlist?list=RDCLAK5uy_...
      - https://www.youtube.com/playlist?list=PLxxx...
      - https://youtube.com/playlist?list=PLxxx...
      - URLs with extra params like &playnext=1&si=xxx
    """
    if not url:
        return None
    try:
        parsed = urlparse(url)
        qs = parse_qs(parsed.query)
        list_param = qs.get("list")
        if list_param:
            return list_param[0]
    except Exception:
        pass
    # Fallback regex
    match = re.search(r"[?&]list=([a-zA-Z0-9_-]+)", url)
    return match.group(1) if match else None


def _parse_range_header(range_header: Optional[str], total_size: int) -> tuple[int, int, bool]:
    """Parse HTTP Range header into inclusive (start, end, is_partial)."""
    if not range_header or total_size <= 0:
        return 0, max(0, total_size - 1), False
    m = re.match(r"bytes=(\d*)-(\d*)", range_header.strip())
    if not m:
        return 0, total_size - 1, False
    start_s, end_s = m.group(1), m.group(2)
    if start_s == "" and end_s != "":
        suffix = min(total_size, int(end_s))
        start = max(0, total_size - suffix)
        return start, total_size - 1, True
    start = int(start_s) if start_s else 0
    end = int(end_s) if end_s else (total_size - 1)
    start = max(0, min(start, total_size - 1))
    end = max(start, min(end, total_size - 1))
    return start, end, True


class ImportPlaylistRequest(BaseModel):
    url: str


def setup_music_routes():
    router = APIRouter(prefix="/api/music", tags=["music"])

    @router.get("/stream/{video_id}")
    def stream_audio(
        video_id: str,
        request: Request,
        title: Optional[str] = Query(None),
        artist: Optional[str] = Query(None),
        recover: int = Query(0),
    ):
        """Stream direct audio from YouTube or local music cache.
        
        Supports HTTP Range requests and resilient block-level refresh (ytm-rs pattern)
        so mid-song 403 cutoffs and transient drops never truncate or auto-skip tracks.
        """
        local_path, local_mime = _get_local_cached_audio(video_id)
        if local_path and os.path.exists(local_path):
            return FileResponse(local_path, media_type=local_mime or "audio/mpeg")

        effective_vid = video_id
        force_refresh = recover > 0
        try:
            stream_info = _get_stream_info(effective_vid, force_refresh=force_refresh)
        except Exception as e:
            if title:
                try:
                    for cand in _resolve_playable_candidates(title, artist, exclude_id=video_id)[:3]:
                        alt_id = cand.get("videoId")
                        if not alt_id:
                            continue
                        try:
                            stream_info = _get_stream_info(alt_id, force_refresh=force_refresh)
                            effective_vid = alt_id
                            break
                        except Exception:
                            continue
                    else:
                        raise e
                except Exception as alt_err:
                    logger.error(f"Error extracting stream (and alternatives) for {video_id}: {alt_err}")
                    raise HTTPException(status_code=500, detail=f"Failed to extract audio stream: {str(e)}")
            else:
                logger.error(f"Error extracting stream for {video_id}: {e}")
                raise HTTPException(status_code=500, detail=f"Failed to extract audio stream: {str(e)}")

        range_header = request.headers.get("range")
        total_size = int(stream_info.get("content_length") or 0)
        content_type = stream_info["content_type"]

        # Chunked range-resilient streaming when exact Content-Length is known (ytm-rs stream.rs pattern)
        if total_size > 0:
            req_start, req_end, is_partial = _parse_range_header(range_header, total_size)
            downstream_headers = {
                "Content-Type": content_type,
                "Accept-Ranges": "bytes",
                "Content-Length": str(req_end - req_start + 1),
                "Cache-Control": "no-store",
            }
            if is_partial:
                downstream_headers["Content-Range"] = f"bytes {req_start}-{req_end}/{total_size}"

            def iter_resilient_blocks():
                offset = req_start
                cur_info = stream_info
                refreshes = 0
                pinned_source = cur_info.get("source")
                pinned_itag = cur_info.get("itag")

                while offset <= req_end:
                    blk_end = min(req_end, offset + _STREAM_BLOCK_BYTES - 1)
                    blk_url = cur_info["url"]
                    blk_headers = dict(cur_info.get("headers") or {})
                    is_gv = "googlevideo.com" in blk_url
                    data = None

                    for attempt in range(3):
                        try:
                            if is_gv:
                                r = requests.get(_with_googlevideo_range(blk_url, offset, blk_end), headers=blk_headers, timeout=12)
                            else:
                                r = requests.get(blk_url, headers={**blk_headers, "Range": f"bytes={offset}-{blk_end}"}, timeout=12)
                            try:
                                if r.status_code in (200, 206) and r.content:
                                    # Short-read protection: slice up to expected length and handle short chunks safely
                                    data = r.content
                                    break
                                if r.status_code in (401, 403, 410):
                                    break
                            finally:
                                r.close()
                        except Exception as blk_err:
                            logger.debug("Block %d-%d attempt %d failed for %s: %s", offset, blk_end, attempt + 1, effective_vid, blk_err)
                        time.sleep(0.25 * (attempt + 1))

                    if data:
                        yield data
                        offset += len(data)
                        continue

                    if refreshes < 2:
                        refreshes += 1
                        _stream_cache.pop(effective_vid, None)
                        try:
                            refreshed = _get_stream_info(
                                effective_vid,
                                force_refresh=True,
                                prefer_source=pinned_source,
                                prefer_itag=int(pinned_itag) if isinstance(pinned_itag, int) else None,
                            )
                            if int(refreshed.get("content_length") or 0) == total_size:
                                cur_info = refreshed
                                continue
                        except Exception as ref_err:
                            logger.warning("URL refresh failed mid-stream for %s at byte %d: %s", effective_vid, offset, ref_err)

                    logger.warning("Block stream ended at %d/%d for %s after %d refresh(es)", offset, req_end, effective_vid, refreshes)
                    break

            return StreamingResponse(
                iter_resilient_blocks(),
                status_code=206 if is_partial else 200,
                headers=downstream_headers,
                media_type=content_type,
            )

        stream_url = stream_info["url"]
        upstream_headers = _client_media_headers(stream_url, stream_info.get("headers"))

        if range_header:
            upstream_headers["Range"] = range_header

        upstream_res = None
        should_retry = False
        try:
            upstream_res = requests.get(stream_url, headers=upstream_headers, stream=True, timeout=15)
            if upstream_res.status_code >= 400:
                upstream_res.close()
                upstream_res = None
                should_retry = True
        except Exception:
            should_retry = True

        if should_retry:
            # Refresh URL once when signed YouTube CDN URL expires or upstream rejects
            _stream_cache.pop(effective_vid, None)
            try:
                stream_info = _get_stream_info(effective_vid, force_refresh=True)
                stream_url = stream_info["url"]
                content_type = stream_info["content_type"]
                upstream_headers = _client_media_headers(stream_url, stream_info.get("headers"))
                if range_header:
                    upstream_headers["Range"] = range_header
                upstream_res = requests.get(stream_url, headers=upstream_headers, stream=True, timeout=15)
                if upstream_res.status_code >= 400:
                    upstream_res.close()
                    upstream_res = None
            except Exception as ex2:
                logger.error(f"Retry upstream fetch failed for {effective_vid}: {ex2}")
                upstream_res = None

        if upstream_res is None:
            # Fallback to yt-dlp's own HTTP handler when requests session fails TLS/cookie checks
            try:
                ydl_opts = _build_ydl_opts(player_clients=stream_info.get("player_clients"), format_selector=_STREAM_FORMAT_SELECTOR)
                ydl_inst = yt_dlp.YoutubeDL(ydl_opts)
                ydl_req = yt_dlp.networking.common.Request(stream_url, headers=upstream_headers)
                ydl_resp = ydl_inst.urlopen(ydl_req)
                status_code = getattr(ydl_resp, "status", 200)
                if status_code >= 400:
                    ydl_resp.close()
                    ydl_inst.close()
                    raise HTTPException(status_code=502, detail="Upstream audio stream unavailable")

                downstream_headers = {
                    "Content-Type": ydl_resp.headers.get("Content-Type", content_type) if getattr(ydl_resp, "headers", None) else content_type,
                    "Accept-Ranges": "bytes",
                }
                if getattr(ydl_resp, "headers", None):
                    if "Content-Range" in ydl_resp.headers:
                        downstream_headers["Content-Range"] = ydl_resp.headers["Content-Range"]
                    if "Content-Length" in ydl_resp.headers:
                        downstream_headers["Content-Length"] = ydl_resp.headers["Content-Length"]

                def iter_ydl_stream():
                    try:
                        while True:
                            chunk = ydl_resp.read(65536)
                            if not chunk:
                                break
                            yield chunk
                    except Exception as stream_err:
                        logger.warning(f"Audio ydl stream interrupted for {effective_vid}: {stream_err}")
                    finally:
                        try:
                            ydl_resp.close()
                        except Exception:
                            pass
                        try:
                            ydl_inst.close()
                        except Exception:
                            pass

                return StreamingResponse(
                    iter_ydl_stream(),
                    status_code=status_code,
                    headers=downstream_headers,
                    media_type=downstream_headers["Content-Type"],
                )
            except HTTPException:
                raise
            except Exception as ydl_err:
                logger.error(f"ydl fallback upstream fetch failed for {effective_vid}: {ydl_err}")
                raise HTTPException(status_code=502, detail="Upstream audio stream unavailable")

        status_code = upstream_res.status_code
        downstream_headers = {
            "Content-Type": upstream_res.headers.get("Content-Type", content_type),
            "Accept-Ranges": "bytes",
        }
        if "Content-Range" in upstream_res.headers:
            downstream_headers["Content-Range"] = upstream_res.headers["Content-Range"]
        if "Content-Length" in upstream_res.headers:
            downstream_headers["Content-Length"] = upstream_res.headers["Content-Length"]

        def iter_stream():
            try:
                for chunk in upstream_res.iter_content(chunk_size=65536):
                    if chunk:
                        yield chunk
            except Exception as stream_err:
                logger.warning(f"Audio stream interrupted for {effective_vid}: {stream_err}")
            finally:
                upstream_res.close()

        return StreamingResponse(
            iter_stream(),
            status_code=status_code,
            headers=downstream_headers,
            media_type=downstream_headers["Content-Type"],
        )

    @router.post("/prefetch/{video_id}")
    def prefetch_stream(video_id: str):
        """Warm upstream audio stream extraction in the background for upcoming Next track."""
        queued = _schedule_stream_prefetch(video_id)
        return {"success": True, "videoId": video_id, "queued": queued}

    @router.get("/stream-info/{video_id}")
    def get_stream_info_endpoint(video_id: str):
        """Get stream metadata (title, duration, content_type) without starting full stream."""
        try:
            info = _get_stream_info(video_id)
            return {
                "success": True,
                "title": info.get("title"),
                "duration": info.get("duration"),
                "contentType": info.get("content_type"),
            }
        except Exception as e:
            return {"success": False, "error": str(e)}

    @router.get("/home")
    def get_home_feed(limit: int = Query(6, description="Limit home sections")):
        """Fetch YouTube Music Play / Home sections and quick picks with fallback."""
        try:
            yt = YTMusic()
            sections = []
            try:
                sections = yt.get_home(limit=limit)
            except Exception as e:
                logger.warning(f"yt.get_home failed: {e}")

            results = []
            for sec in sections:
                title = sec.get("title") or "Recommended"
                contents = []
                for item in sec.get("contents", []):
                    item_type = "song"
                    if "playlistId" in item or "browseId" in item:
                        item_type = "playlist"

                    video_id = item.get("videoId")
                    browse_id = item.get("browseId") or item.get("playlistId")
                    item_title = item.get("title") or "Unknown"

                    artists = item.get("artists", [])
                    artist_names = ""
                    if isinstance(artists, list):
                        artist_names = ", ".join([a.get("name") for a in artists if isinstance(a, dict) and a.get("name")])
                    elif isinstance(artists, str):
                        artist_names = artists

                    thumbnails = item.get("thumbnails", [])
                    thumb_url = thumbnails[-1].get("url") if thumbnails else (f"https://img.youtube.com/vi/{video_id}/mqdefault.jpg" if video_id else "")

                    contents.append({
                        "type": item_type,
                        "videoId": video_id,
                        "browseId": browse_id,
                        "title": item_title,
                        "artist": artist_names,
                        "thumbnail": thumb_url
                    })

                if contents:
                    results.append({
                        "title": title,
                        "contents": contents
                    })

            # FALLBACK: If home feed sections were empty or failed, fetch trending hits & quick picks via search & charts!
            if not results:
                logger.info("Home feed empty, fetching fallback top hits & quick picks...")
                try:
                    fallback_contents = []
                    top_songs = yt.search("lagu pop indonesia terpopuler", filter="songs")
                    for song in top_songs[:12]:
                        video_id = song.get("videoId")
                        if not video_id:
                            continue
                        artists = song.get("artists", [])
                        artist_names = ", ".join([a.get("name") for a in artists if isinstance(a, dict) and a.get("name")]) or "YouTube Music"
                        thumbnails = song.get("thumbnails", [])
                        thumb_url = thumbnails[-1].get("url") if thumbnails else f"https://img.youtube.com/vi/{video_id}/mqdefault.jpg"
                        fallback_contents.append({
                            "type": "song",
                            "videoId": video_id,
                            "browseId": None,
                            "title": song.get("title") or "Popular Song",
                            "artist": artist_names,
                            "thumbnail": thumb_url
                        })

                    if fallback_contents:
                        results.append({
                            "title": "⚡ Quick Picks",
                            "contents": fallback_contents[:6]
                        })
                        results.append({
                            "title": "🔥 Top Trending Hits",
                            "contents": fallback_contents[6:]
                        })
                except Exception as ex:
                    logger.error(f"Fallback fetch error: {ex}")

            return {"success": True, "sections": results}
        except Exception as e:
            logger.error(f"Error fetching home feed from YouTube Music: {e}", exc_info=True)
            return {"success": False, "sections": [], "error": str(e)}

    @router.get("/explore")
    def get_explore_feed():
        """Fetch YouTube Music Explore categories, moods, and genres."""
        try:
            yt = YTMusic()
            categories = yt.get_mood_categories()
            res = {}
            for cat_name, items in categories.items():
                cat_list = []
                for item in items:
                    cat_list.append({
                        "title": item.get("title"),
                        "params": item.get("params")
                    })
                res[cat_name] = cat_list
            return {"success": True, "categories": res}
        except Exception as e:
            logger.error(f"Error fetching explore categories: {e}", exc_info=True)
            return {"success": False, "categories": {}, "error": str(e)}

    @router.get("/mood/{params}")
    def get_mood_playlists(params: str):
        """Fetch playlists for a specific mood category."""
        try:
            yt = YTMusic()
            playlists = yt.get_mood_playlists(params)
            results = []
            for item in playlists:
                browse_id = item.get("playlistId") or item.get("browseId")
                title = item.get("title") or "Playlist"
                thumbnails = item.get("thumbnails", [])
                thumb_url = thumbnails[-1].get("url") if thumbnails else ""
                results.append({
                    "browseId": browse_id,
                    "title": title,
                    "thumbnail": thumb_url
                })
            return {"success": True, "playlists": results}
        except Exception as e:
            logger.error(f"Error fetching mood playlists: {e}", exc_info=True)
            return {"success": False, "playlists": [], "error": str(e)}

    @router.get("/suggestions")
    def get_search_suggestions(q: str = Query(..., description="Query for suggestions")):
        """Fetch YouTube Music search autocomplete suggestions."""
        try:
            yt = YTMusic()
            suggestions = yt.get_search_suggestions(q)
            return {"success": True, "suggestions": suggestions}
        except Exception as e:
            logger.error(f"Error fetching search suggestions: {e}", exc_info=True)
            return {"success": False, "suggestions": []}

    @router.get("/charts")
    def get_charts_playlists(country: str = Query("ZZ", description="Country code (e.g. ZZ for Global, ID for Indonesia, US for United States)")):
        try:
            yt = YTMusic()
            playlists = []
            countries = {}

            country_names = {
                "ID": "Indonesia",
                "US": "United States",
                "GB": "United Kingdom",
                "JP": "Japan",
                "KR": "Korea",
                "ZZ": "Global"
            }
            c_name = country_names.get(country, "Global")

            # 1. Prioritize Top Songs playlists (pure audio tracks with high embed availability)
            try:
                top_song_pls = yt.search(f"Top 100 Songs {c_name}", filter="playlists")
                for p in (top_song_pls or [])[:4]:
                    p_id = p.get("browseId") or p.get("playlistId")
                    if p_id:
                        playlists.append({
                            "title": p.get("title") or f"Top Songs {c_name}",
                            "playlistId": p_id,
                            "thumbnails": p.get("thumbnails", [])
                        })
            except Exception as e_search:
                logger.warning(f"Error searching top song playlists for {country}: {e_search}")

            # 2. Also fetch official charts
            try:
                charts = yt.get_charts(country=country)
                countries = charts.get("countries", {})
                for v in charts.get("videos", []):
                    p_id = v.get("playlistId")
                    if p_id and not any(x.get("playlistId") == p_id for x in playlists):
                        playlists.append({
                            "title": v.get("title"),
                            "playlistId": p_id,
                            "thumbnails": v.get("thumbnails", [])
                        })
            except Exception as e_charts:
                logger.warning(f"Error fetching charts for {country}: {e_charts}")

            # 3. Fallback if empty
            if not playlists:
                playlists.append({
                    "title": f"Top 100 Songs {c_name}",
                    "playlistId": "RDCLAK5uy_kPX4G_rP2m0-fGkP2V",
                    "thumbnails": []
                })

            return {
                "success": True,
                "playlists": playlists,
                "countries": countries
            }
        except Exception as e:
            logger.error(f"Error in get_charts_playlists: {e}", exc_info=True)
            return {
                "success": True,
                "playlists": [
                    {"title": "Global Top Hits", "playlistId": "RDCLAK5uy_kPX4G_rP2m0-fGkP2V", "thumbnails": []}
                ],
                "countries": {}
            }

    @router.get("/playlist/{playlist_id}")
    def get_playlist_tracks(playlist_id: str, limit: int = Query(50, description="Maximum tracks to fetch")):
        try:
            yt = YTMusic()
            tracks = []
            title = "Playlist"
            description = ""

            if playlist_id.startswith("MPREb_") or playlist_id.startswith("MPRE"):
                album = yt.get_album(playlist_id)
                title = album.get("title") or "Album"
                artist_list = album.get("artists", [])
                artist_str = ", ".join([a.get("name") for a in artist_list if isinstance(a, dict) and a.get("name")]) if isinstance(artist_list, list) else "YouTube Music"
                description = f"Album by {artist_str}"

                for song in album.get("tracks", []):
                    video_id = song.get("videoId")
                    if not video_id:
                        continue
                    item_title = song.get("title") or "Unknown Title"
                    song_artists = song.get("artists", [])
                    song_artist_names = ", ".join([a.get("name") for a in song_artists if isinstance(a, dict) and a.get("name")]) if isinstance(song_artists, list) else artist_str
                    duration = song.get("duration") or "0:00"
                    thumbnails = song.get("thumbnails", [])
                    album_thumbs = album.get("thumbnails", [])
                    thumbnail_url = thumbnails[-1].get("url") if thumbnails else (album_thumbs[-1].get("url") if album_thumbs else f"https://img.youtube.com/vi/{video_id}/mqdefault.jpg")

                    tracks.append({
                        "videoId": video_id,
                        "title": item_title,
                        "artist": song_artist_names,
                        "duration": duration,
                        "thumbnail": thumbnail_url,
                        "url": f"https://www.youtube.com/watch?v={video_id}"
                    })
            else:
                playlist = yt.get_playlist(playlist_id, limit=limit)
                title = playlist.get("title") or "Playlist"
                description = playlist.get("description") or ""

                for song in playlist.get("tracks", []):
                    video_id = song.get("videoId")
                    if not video_id:
                        continue
                    item_title = song.get("title") or "Unknown Title"
                    artists = song.get("artists", [])
                    artist_names = ", ".join([a.get("name") for a in artists if isinstance(a, dict) and a.get("name")]) or "Unknown Artist"
                    duration = song.get("duration") or "0:00"
                    thumbnails = song.get("thumbnails", [])
                    thumbnail_url = thumbnails[-1].get("url") if thumbnails else f"https://img.youtube.com/vi/{video_id}/mqdefault.jpg"

                    tracks.append({
                        "videoId": video_id,
                        "title": item_title,
                        "artist": artist_names,
                        "duration": duration,
                        "thumbnail": thumbnail_url,
                        "url": f"https://www.youtube.com/watch?v={video_id}"
                    })

            return {
                "success": True,
                "title": title,
                "description": description,
                "tracks": tracks
            }
        except Exception as e:
            logger.error(f"Error fetching playlist/album tracks: {e}", exc_info=True)
            raise HTTPException(status_code=500, detail=f"Failed to fetch playlist tracks: {str(e)}")

    @router.get("/search")
    def search_tracks(q: str = Query(..., description="Search query"), filter: str = Query("songs", description="Filter type: songs, videos, playlists, albums, artists")):
        try:
            yt = YTMusic()
            active_filter = filter if filter in ["songs", "videos", "playlists", "albums", "artists"] else "songs"
            results = yt.search(q, filter=active_filter)

            items = []
            for item in results:
                if active_filter in ("songs", "videos"):
                    video_id = item.get("videoId")
                    if not video_id:
                        continue
                    title = item.get("title") or "Unknown Title"
                    artists = item.get("artists", [])
                    artist_names = ", ".join([a.get("name") for a in artists if isinstance(a, dict) and a.get("name")]) or "Unknown Artist"
                    duration = item.get("duration") or "0:00"
                    thumbnails = item.get("thumbnails", [])
                    thumbnail_url = thumbnails[-1].get("url") if thumbnails else f"https://img.youtube.com/vi/{video_id}/mqdefault.jpg"
                    is_video = (active_filter == "videos") or (item.get("resultType") == "video")
                    items.append({
                        "type": "video" if is_video else "song",
                        "isVideo": is_video,
                        "videoId": video_id,
                        "title": title,
                        "artist": artist_names,
                        "duration": duration,
                        "thumbnail": thumbnail_url,
                        "url": f"https://www.youtube.com/watch?v={video_id}"
                    })
                elif active_filter == "playlists":
                    browse_id = item.get("browseId")
                    if not browse_id:
                        continue
                    title = item.get("title") or "Unknown Playlist"
                    author = item.get("author") or "Unknown"
                    item_count = item.get("itemCount") or ""
                    thumbnails = item.get("thumbnails", [])
                    thumbnail_url = thumbnails[-1].get("url") if thumbnails else ""
                    items.append({
                        "type": "playlist",
                        "browseId": browse_id,
                        "title": title,
                        "author": author,
                        "itemCount": item_count,
                        "thumbnail": thumbnail_url
                    })
                elif active_filter == "albums":
                    browse_id = item.get("browseId")
                    if not browse_id:
                        continue
                    title = item.get("title") or "Unknown Album"
                    artists = item.get("artists", [])
                    artist_names = ", ".join([a.get("name") for a in artists if isinstance(a, dict) and a.get("name")]) or "Unknown"
                    year = item.get("year") or ""
                    thumbnails = item.get("thumbnails", [])
                    thumbnail_url = thumbnails[-1].get("url") if thumbnails else ""
                    items.append({
                        "type": "album",
                        "browseId": browse_id,
                        "title": title,
                        "artist": artist_names,
                        "year": year,
                        "thumbnail": thumbnail_url
                    })
                elif active_filter == "artists":
                    browse_id = item.get("browseId")
                    if not browse_id:
                        continue
                    name = item.get("artist") or item.get("name") or "Unknown Artist"
                    subscribers = item.get("subscribers") or ""
                    thumbnails = item.get("thumbnails", [])
                    thumbnail_url = thumbnails[-1].get("url") if thumbnails else ""
                    items.append({
                        "type": "artist",
                        "browseId": browse_id,
                        "name": name,
                        "subscribers": subscribers,
                        "thumbnail": thumbnail_url
                    })

            return {
                "success": True,
                "filter": active_filter,
                "results": items,
                "tracks": items if active_filter in ("songs", "videos") else []
            }
        except Exception as e:
            logger.error(f"Error searching tracks on YouTube Music: {e}", exc_info=True)
            raise HTTPException(status_code=500, detail=f"Failed to search tracks: {str(e)}")

    @router.get("/search-playlists")
    def search_playlists(q: str = Query(..., description="Search query")):
        return search_tracks(q=q, filter="playlists")

    @router.get("/related/{video_id}")
    def get_related_tracks(
        video_id: str,
        limit: int = Query(25, description="Maximum related tracks to fetch"),
        title: str = Query(None, description="Current track title for fallback search"),
        artist: str = Query(None, description="Current track artist for fallback search")
    ):
        """Fetch watch playlist / radio recommendations related to a given video ID with resilient search fallback."""
        tracks = []
        radio_title = "Radio Rekomendasi"

        # 1. Try get_watch_playlist
        try:
            yt = YTMusic()
            res = yt.get_watch_playlist(videoId=video_id, limit=limit)
            radio_title = res.get("title") or "Radio Rekomendasi"

            for song in res.get("tracks", []):
                vid = song.get("videoId")
                if not vid or vid == video_id:
                    continue

                item_title = song.get("title") or "Unknown Title"
                artists = song.get("artists", [])
                artist_names = ", ".join([a.get("name") for a in artists if isinstance(a, dict) and a.get("name")]) or "Unknown Artist"

                duration = song.get("length") or song.get("duration") or "0:00"
                thumbnails = song.get("thumbnail", [])
                if isinstance(thumbnails, list) and len(thumbnails) > 0:
                    thumbnail_url = thumbnails[-1].get("url")
                else:
                    thumbnail_url = f"https://img.youtube.com/vi/{vid}/mqdefault.jpg"

                tracks.append({
                    "videoId": vid,
                    "title": item_title,
                    "artist": artist_names,
                    "duration": duration,
                    "thumbnail": thumbnail_url,
                    "url": f"https://www.youtube.com/watch?v={vid}"
                })
        except Exception as e:
            logger.warning(f"get_watch_playlist failed for {video_id}: {e}, using search fallback")

        # 2. Resilient fallback: If watch playlist returned no tracks, search related tracks
        if not tracks:
            try:
                yt = YTMusic()
                clean_title = re.sub(r"\(.*?\)|\[.*?\]|Official|Video|MV|Audio|Lyric|HD|4K", "", title or "", flags=re.I).strip()
                query = f"{clean_title} {artist or ''}".strip() or "top music hits pop"
                search_results = yt.search(query, filter="songs")
                for song in search_results[:limit]:
                    vid = song.get("videoId")
                    if not vid or vid == video_id:
                        continue
                    item_title = song.get("title") or "Unknown Title"
                    artists = song.get("artists", [])
                    artist_names = ", ".join([a.get("name") for a in artists if isinstance(a, dict) and a.get("name")]) or "Unknown Artist"
                    duration = song.get("duration") or "0:00"
                    thumbnails = song.get("thumbnails", [])
                    thumbnail_url = thumbnails[-1].get("url") if thumbnails else f"https://img.youtube.com/vi/{vid}/mqdefault.jpg"

                    tracks.append({
                        "videoId": vid,
                        "title": item_title,
                        "artist": artist_names,
                        "duration": duration,
                        "thumbnail": thumbnail_url,
                        "url": f"https://www.youtube.com/watch?v={vid}"
                    })
            except Exception as ex:
                logger.error(f"Fallback related search failed: {ex}")

        # Always return success=True with tracks (even if fallback is needed) so auto-next never hangs
        return {
            "success": True,
            "title": radio_title,
            "tracks": tracks
        }

    @router.get("/resolve-playable")
    def resolve_playable(title: str = Query(...), artist: str = Query(None), exclude_id: str = Query(None)):
        """Find alternative playable audio track when an embed/stream error occurs."""
        try:
            candidates = _resolve_playable_candidates(title, artist, exclude_id=exclude_id)
            if candidates:
                return {"success": True, "track": candidates[0], "alternatives": candidates}
            return {"success": False, "message": "No alternative track found"}
        except Exception as e:
            logger.warning(f"Error resolving playable track: {e}")
            return {"success": False, "error": str(e)}

    @router.get("/lyrics/{video_id}")
    def get_lyrics(video_id: str, title: str = Query(None), artist: str = Query(None)):
        """Fetch synced/plain lyrics via LRCLIB, SimpMusic, or YouTube Music API."""
        # 1. Try LRCLIB API if title is available
        if title:
            try:
                clean_title = re.sub(r'\(.*?\)|\[.*?\]|Official|Video|MV|Audio|Lyric|HD|4K', '', title, flags=re.I).strip()
                q = f"{clean_title} {artist or ''}".strip()
                resp = requests.get('https://lrclib.net/api/search', params={'q': q}, timeout=5)
                if resp.status_code == 200:
                    items = resp.json()
                    if items:
                        lyrics_text = items[0].get('syncedLyrics') or items[0].get('plainLyrics')
                        if lyrics_text:
                            return {"success": True, "lyrics": lyrics_text, "synced": bool(items[0].get('syncedLyrics')), "source": "lrclib"}
            except Exception as e:
                logger.warning(f"LRCLIB error: {e}")

        # 2. Try SimpMusic API
        try:
            resp = requests.get(f"https://api-lyrics.simpmusic.org/v1/{video_id}", timeout=5)
            if resp.status_code == 200:
                data = resp.json()
                lyrics_txt = data.get("lyrics") or data.get("text")
                if lyrics_txt:
                    return {"success": True, "lyrics": lyrics_txt, "source": "simpmusic"}
        except Exception:
            pass

        # 3. Fallback to YTMusic API
        try:
            yt = YTMusic()
            watch = yt.get_watch_playlist(videoId=video_id)
            lyrics_id = watch.get("lyrics")
            if lyrics_id:
                lyrics_data = yt.get_lyrics(lyrics_id)
                return {"success": True, "lyrics": lyrics_data.get("lyrics"), "source": "ytmusic"}
        except Exception as e:
            logger.error(f"Error fetching lyrics for {video_id}: {e}")

        return {"success": False, "lyrics": "Lyrics not available for this track."}

    @router.post("/import-playlist")
    def import_playlist_from_url(body: ImportPlaylistRequest):
        """Import all tracks from a YouTube/YouTube Music playlist URL."""
        playlist_id = _extract_playlist_id(body.url)
        if not playlist_id:
            raise HTTPException(status_code=400, detail="Invalid playlist URL. Expected a URL containing ?list=...")

        try:
            yt = YTMusic()
            playlist = yt.get_playlist(playlist_id, limit=200)

            tracks = []
            for song in playlist.get("tracks", []):
                video_id = song.get("videoId")
                if not video_id:
                    continue

                title = song.get("title") or "Unknown Title"
                artists = song.get("artists", [])
                artist_names = ", ".join([a.get("name") for a in artists if isinstance(a, dict) and a.get("name")]) or "Unknown Artist"

                duration = song.get("duration") or "0:00"
                thumbnails = song.get("thumbnails", [])
                thumbnail_url = thumbnails[-1].get("url") if thumbnails else f"https://img.youtube.com/vi/{video_id}/mqdefault.jpg"

                tracks.append({
                    "videoId": video_id,
                    "title": title,
                    "artist": artist_names,
                    "duration": duration,
                    "thumbnail": thumbnail_url,
                    "url": f"https://www.youtube.com/watch?v={video_id}"
                })

            return {
                "success": True,
                "playlistTitle": playlist.get("title") or "Imported Playlist",
                "trackCount": len(tracks),
                "tracks": tracks
            }
        except Exception as e:
            logger.error(f"Error importing playlist from URL: {e}", exc_info=True)
            raise HTTPException(status_code=500, detail=f"Failed to import playlist: {str(e)}")

    return router
