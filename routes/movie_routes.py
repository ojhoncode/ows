# routes/movie_routes.py
"""
Movie & TV Series Streaming module for Odysseus.
Catalog & metadata powered by Cinemeta v3 and 2Embed JSON API, with VidLink
playback (VidLink Direct and VidLink Embed).
"""

import os
import re
import sys
import time
import uuid
import struct
import shutil
import base64
import asyncio
import logging
import subprocess
import concurrent.futures
from pathlib import Path
from typing import Optional, Dict, Any, List, Tuple
from datetime import datetime

from fastapi import APIRouter, HTTPException, Query, Request, Response, BackgroundTasks
from fastapi.responses import JSONResponse, StreamingResponse
from urllib.parse import quote, urljoin
from curl_cffi import requests

from core.middleware import require_admin
from src.url_security import validate_public_http_url

try:
    import nacl.secret
    _HAS_PYNACL = True
except ImportError:
    _HAS_PYNACL = False

from services.movie.catalog import (
    clear_catalog_cache,
    get_episode_detail as catalog_get_episode_detail,
    get_home_catalog as catalog_get_home,
    get_movie_detail as catalog_get_movie_detail,
    get_season_detail as catalog_get_season_detail,
    get_series_detail as catalog_get_series_detail,
    list_catalog as catalog_list,
    list_genres as catalog_list_genres,
    resolve_content_metadata as catalog_resolve_metadata,
    search_catalog as catalog_search,
)
from services.movie.idlix_playback import (
    build_turnstile_html,
    claim_idlix_playback,
    prepare_idlix_playback,
    probe_idlix_source,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/movie", tags=["movie"])

_ALLOWED_DOWNLOAD_HEADER_KEYS = {"referer", "origin", "user-agent", "accept-language"}


def _validate_movie_proxy_url(url: str) -> str:
    try:
        return validate_public_http_url(url, allow_doh_verify=True)
    except ValueError:
        raise HTTPException(status_code=403, detail="URL tidak diizinkan (SSRF protection)")


def _sanitize_download_headers(raw_headers: Optional[Dict[str, Any]]) -> Dict[str, str]:
    clean: Dict[str, str] = {}
    if not isinstance(raw_headers, dict):
        return clean
    for k, v in raw_headers.items():
        key = str(k or "").strip()
        if key.lower() not in _ALLOWED_DOWNLOAD_HEADER_KEYS:
            continue
        val = str(v or "").replace("\r", "").replace("\n", "").strip()
        if val:
            clean[key] = val[:500]
    return clean


def _sanitize_filename(name: str, fallback: str = "video.mp4") -> str:
    base = os.path.basename(str(name or "").replace("\r", "").replace("\n", ""))
    cleaned = "".join(c if 32 <= ord(c) < 127 and c not in '"\\;' else "_" for c in base).strip()
    return cleaned or fallback

_VIDLINK_KEY_HEX = "c75136c5668bbfe65a7ecad431a745db68b5f381555b38d8f6c699449cf11fcd"
CINEMA_DOWNLOAD_DIR = Path.home() / "Downloads" / "Cinema"
CINEMA_DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)
_CINEMA_DOWNLOADS: Dict[str, Dict[str, Any]] = {}

# ---------------------------------------------------------------------------
# In-Memory Cache (TTL based)
# ---------------------------------------------------------------------------
_CACHE: Dict[str, Dict[str, Any]] = {}

def _cache_get(key: str) -> Optional[Any]:
    entry = _CACHE.get(key)
    if not entry:
        return None
    if time.time() > entry["expires_at"]:
        _CACHE.pop(key, None)
        return None
    return entry["data"]

def _cache_set(key: str, data: Any, ttl_seconds: int = 900):
    _CACHE[key] = {
        "data": data,
        "expires_at": time.time() + ttl_seconds
    }

# ---------------------------------------------------------------------------
# HTTP Client Helper using curl_cffi (Chrome TLS fingerprint)
# ---------------------------------------------------------------------------
def _get_session(base_url: Optional[str] = None) -> requests.Session:
    """Returns a Session impersonating modern Chrome."""
    s = requests.Session(impersonate="chrome120")
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        "Accept": "application/json, text/plain, */*",
        "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
    }
    if base_url:
        target = base_url.rstrip("/")
        headers["Referer"] = f"{target}/"
        headers["Origin"] = target
    s.headers.update(headers)
    return s


# ---------------------------------------------------------------------------
# Stream Playback Resolver Core & Server Probes
# ---------------------------------------------------------------------------
def _probe_direct_stream_sync(url: str, referer: Optional[str] = None) -> bool:
    """Verifies that direct stream CDN actually serves video chunks without 429/428/403 blocks."""
    if not url:
        return False
    cache_key = f"probe:direct_stream:{url[:100]}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    headers = {"Range": "bytes=0-10"}
    if referer:
        headers["Referer"] = referer
    ok = False
    try:
        r = requests.get(url, headers=headers, impersonate="chrome110", timeout=3)
        if r.status_code in (200, 206):
            ok = True
    except Exception:
        pass

    _cache_set(cache_key, ok, ttl_seconds=600)
    return ok


def _probe_vidlink_embed_sync(tmdb_id: str, is_series: bool = False, season: int = 1, episode: int = 1) -> bool:
    """Probes VidLink embed page availability."""
    if not tmdb_id:
        return False
    cache_key = f"probe:vidlink_embed:{tmdb_id}:{is_series}:{season}:{episode}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    url = (
        f"https://vidlink.pro/tv/{tmdb_id}/{season}/{episode}"
        if is_series
        else f"https://vidlink.pro/movie/{tmdb_id}"
    )
    ok = False
    try:
        r = requests.get(url, impersonate="chrome110", timeout=4)
        if r.status_code == 200 and len(r.text) > 2000:
            ok = True
    except Exception:
        pass

    _cache_set(cache_key, ok, ttl_seconds=900)
    return ok


def _is_future_release_sync(tmdb_id: str, is_series: bool = False, season: int = 1, episode: int = 1) -> bool:
    """Returns True if the movie or episode has not yet been released."""
    if not tmdb_id:
        return False
    cache_key = f"probe:future_release:{tmdb_id}:{is_series}:{season}:{episode}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    is_future = False
    today_str = datetime.now().strftime("%Y-%m-%d")
    try:
        if is_series:
            r = requests.get(f"https://api.2embed.cc/season?tmdb_id={tmdb_id}&season={season}", timeout=5)
            if r.status_code == 200:
                data = r.json()
                ep_obj = next(
                    (e for e in (data.get("episodes") or []) if int(e.get("episode_number") or 0) == int(episode)),
                    None,
                )
                air_date = str((ep_obj or {}).get("air_date") or "").strip()[:10]
                if len(air_date) == 10 and air_date > today_str:
                    is_future = True
        else:
            r = requests.get(f"https://api.2embed.cc/movie?tmdb_id={tmdb_id}", timeout=5)
            if r.status_code == 200:
                data = r.json()
                status_str = str(data.get("status") or "").strip().lower()
                rel_date = str(data.get("release_date") or "").strip()[:10]
                if status_str in ("upcoming", "in production", "planned", "post production", "rumored"):
                    is_future = True
                elif len(rel_date) == 10 and rel_date > today_str:
                    is_future = True
    except Exception as ex:
        logger.debug(f"[MovieEngine] Future release check notice for {tmdb_id}: {ex}")

    _cache_set(cache_key, is_future, ttl_seconds=3600)
    return is_future


def _probe_external_servers(
    tmdb_id_str: Optional[str],
    is_series: bool,
    season: int,
    episode: int
) -> Tuple[Optional[Dict[str, Any]], bool]:
    """
    Probes VidLink direct stream, VidLink embed, and release date concurrently.
    Returns (direct_vidlink, is_vidlink_embed_ok).
    """
    direct_vidlink = None
    is_vidlink_embed_ok = False
    is_future = False
    if not tmdb_id_str:
        return direct_vidlink, is_vidlink_embed_ok

    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as executor:
        fut_v = executor.submit(_resolve_vidlink_direct, tmdb_id_str, is_series, season, episode)
        fut_ve = None if _HAS_PYNACL else executor.submit(_probe_vidlink_embed_sync, tmdb_id_str, is_series, season, episode)
        fut_rel = executor.submit(_is_future_release_sync, tmdb_id_str, is_series, season, episode)

        try:
            direct_vidlink = fut_v.result(timeout=10)
        except Exception as e_v:
            logger.warning(f"[MovieEngine] VidLink probe error: {e_v}")

        if fut_ve is not None:
            try:
                is_vidlink_embed_ok = fut_ve.result(timeout=10)
            except Exception as e_ve:
                logger.warning(f"[MovieEngine] VidLink embed probe error: {e_ve}")
        else:
            is_vidlink_embed_ok = bool(direct_vidlink)

        try:
            is_future = fut_rel.result(timeout=6)
        except Exception as e_rel:
            logger.debug(f"[MovieEngine] Release date check error: {e_rel}")

    if direct_vidlink:
        is_vidlink_embed_ok = True
    elif is_future:
        is_vidlink_embed_ok = False

    return direct_vidlink, is_vidlink_embed_ok


def _build_stream_sources(
    content_type: str,
    tmdb_id: Optional[Any],
    imdb_id: Optional[str] = None,
    season: int = 1,
    episode: int = 1,
    idlix_probe: Optional[Dict[str, Any]] = None,
    direct_vidlink: Optional[Dict[str, Any]] = None,
    is_vidlink_embed_ok: bool = False,
) -> List[Dict[str, Any]]:
    """
    Builds Hybrid Multi-Server options (Server 1 IDLIX Native HLS + Turnstile,
    Server 2 VidLink Direct MP4, Server 3 VidLink Embed) with health status.
    """
    sources: List[Dict[str, Any]] = []
    is_series = content_type in ("tv_series", "episode")

    # Server 1: IDLIX Native HLS (Turnstile)
    has_idlix = bool(idlix_probe and idlix_probe.get("available"))
    cached_idlix = (idlix_probe or {}).get("cachedPlayback") if has_idlix else None
    idlix_gate_req = bool(has_idlix and not cached_idlix and (idlix_probe or {}).get("gateRequired"))
    idlix_url = cached_idlix.get("hlsMasterUrl") if isinstance(cached_idlix, dict) else None
    idlix_raw = cached_idlix.get("rawHlsUrl", "") if isinstance(cached_idlix, dict) else ""

    sources.append({
        "id": "idlix_hls",
        "name": "Server 1: IDLIX Native HLS (Turnstile)",
        "type": "hls",
        "available": has_idlix,
        "gateRequired": idlix_gate_req,
        "idlixTarget": (idlix_probe or {}).get("target") if has_idlix else None,
        "badge": "🟢" if has_idlix else "🔴",
        "statusText": "Verifikasi Turnstile" if idlix_gate_req else ("Tersedia" if has_idlix else "Tidak Tersedia"),
        "url": idlix_url,
        "rawUrl": idlix_raw,
    })

    # Server 2: VidLink Direct HD (Native MP4)
    has_vidlink_direct = False
    v_url = None
    v_raw = ""
    v_qual = "HD"
    if direct_vidlink and "qualities" in direct_vidlink:
        raw_qualities = direct_vidlink["qualities"]
        for q_key in ["1080", "720", "360", "480"]:
            if q_key in raw_qualities:
                q_info = raw_qualities[q_key]
                q_stream = q_info.get("url")
                if q_stream:
                    q_headers = q_info.get("headers", {})
                    q_referer = q_headers.get("referer", "https://filmboom.top/")
                    if _probe_direct_stream_sync(q_stream, q_referer):
                        v_url = f"/api/movie/playback/stream.mp4?url={quote(q_stream, safe='')}&referer={quote(q_referer, safe='')}"
                        v_raw = q_stream
                        v_qual = f"{q_key}p"
                        has_vidlink_direct = True
                        break

    sources.append({
        "id": "vidlink_direct",
        "name": f"Server 2: VidLink Direct HD ({v_qual} Native)" if has_vidlink_direct else "Server 2: VidLink Direct HD (Native MP4)",
        "type": "direct",
        "available": has_vidlink_direct,
        "badge": "🟢" if has_vidlink_direct else "🔴",
        "statusText": "Tersedia" if has_vidlink_direct else "Tidak Tersedia",
        "url": v_url,
        "rawUrl": v_raw,
        "quality": v_qual
    })

    # Server 3: VidLink HD (Embed Iframe)
    has_vidlink_embed = bool(direct_vidlink or is_vidlink_embed_ok)
    vidlink_embed_url = (
        f"https://vidlink.pro/tv/{tmdb_id}/{season}/{episode}?primaryColor=e06c75"
        if is_series
        else f"https://vidlink.pro/movie/{tmdb_id}?primaryColor=e06c75"
    ) if tmdb_id else None

    sources.append({
        "id": "vidlink",
        "name": "Server 3: VidLink HD (Embed Iframe)",
        "type": "embed",
        "available": has_vidlink_embed,
        "badge": "🟢" if has_vidlink_embed else "🔴",
        "statusText": "Tersedia" if has_vidlink_embed else "Tidak Tersedia",
        "url": vidlink_embed_url if has_vidlink_embed else None
    })

    return sources


def _resolve_playback_sync(
    content_type: str,
    content_id: str,
    content_title: Optional[str] = None,
    slug: Optional[str] = None,
    season: int = 1,
    episode: int = 1,
    tmdb_id_param: Optional[Any] = None,
    imdb_id_param: Optional[str] = None
) -> dict:
    """
    Synchronous worker resolving metadata and probing Hybrid playback servers
    (IDLIX Native HLS + Turnstile, VidLink Direct, and VidLink Embed).
    """
    resolve_cache_key = f"cinema:playback:res:v5:{content_type}:{content_id}:{slug}:{season}:{episode}:{tmdb_id_param}"
    cached_resolve = _cache_get(resolve_cache_key)
    if cached_resolve is not None:
        return cached_resolve

    target_type = content_type
    tmdb_id = tmdb_id_param
    imdb_id = imdb_id_param
    title = content_title or "Video"

    # If tmdb_id not provided, check if content_id or slug is already numeric TMDB
    if not tmdb_id:
        if str(content_id).isdigit():
            tmdb_id = str(content_id)
        elif slug and str(slug).isdigit():
            tmdb_id = str(slug)
        elif slug and str(slug).startswith("tmdb-"):
            tmdb_id = str(slug)[5:]

    # Resolve TMDB/IMDb metadata from registered catalog providers when TMDB ID is missing
    if not tmdb_id:
        identifier = slug or content_id
        try:
            meta = catalog_resolve_metadata(
                content_type=target_type,
                identifier=identifier,
                season=season,
                episode=episode,
            )
            if meta:
                tmdb_id = meta.get("tmdbId") or tmdb_id
                imdb_id = meta.get("imdbId") or imdb_id
                title = meta.get("title") or title
        except Exception as ex:
            logger.warning(f"[MovieEngine] Metadata lookup notice for {identifier}: {ex}")

    is_series_flag = target_type in ("tv_series", "episode")
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
        fut_idlix = executor.submit(
            probe_idlix_source,
            target_type,
            content_id,
            title,
            slug,
            season,
            episode,
            tmdb_id,
            imdb_id,
        )
        fut_ext = executor.submit(
            _probe_external_servers,
            str(tmdb_id) if tmdb_id else None,
            is_series_flag,
            season,
            episode,
        )
        try:
            idlix_probe = fut_idlix.result(timeout=6)
        except Exception as e_id:
            logger.debug(f"[MovieEngine] IDLIX probe skipped: {e_id}")
            idlix_probe = {"available": False, "gateRequired": False, "cachedPlayback": None, "target": None}
        direct_vidlink, is_vidlink_embed_ok = fut_ext.result(timeout=12)

    sources = _build_stream_sources(
        content_type,
        tmdb_id,
        imdb_id,
        season,
        episode,
        idlix_probe=idlix_probe,
        direct_vidlink=direct_vidlink,
        is_vidlink_embed_ok=is_vidlink_embed_ok,
    )
    active_source = next(
        (s for s in sources if s.get("available") and (s.get("url") or s.get("gateRequired"))),
        None,
    )
    if not active_source:
        is_future = _is_future_release_sync(
            str(tmdb_id) if tmdb_id else "",
            is_series=is_series_flag,
            season=season,
            episode=episode,
        ) if tmdb_id else False
        detail_msg = (
            "Konten ini belum dirilis atau belum tersedia di server streaming manapun."
            if is_future
            else "Tidak ada server streaming yang tersedia untuk konten ini."
        )
        raise HTTPException(status_code=502, detail=detail_msg)

    parsed_subtitles = []
    cached_idlix = (idlix_probe or {}).get("cachedPlayback") if idlix_probe else None
    if isinstance(cached_idlix, dict) and cached_idlix.get("subtitles"):
        parsed_subtitles.extend(cached_idlix["subtitles"])

    if direct_vidlink and "captions" in direct_vidlink:
        for cap in direct_vidlink.get("captions", []):
            lang_name = cap.get("language", "Unknown")
            sub_url = cap.get("url")
            if not sub_url:
                continue
            is_indo = any(x in lang_name.lower() for x in ["indonesia", "indo", "bahasa indonesia"])
            is_eng = "english" in lang_name.lower()
            if is_indo or is_eng:
                parsed_subtitles.append({
                    "label": f"Bahasa {lang_name}",
                    "lang": "ind" if is_indo else "eng",
                    "url": f"/api/movie/playback/sub.vtt?url={quote(sub_url, safe='')}",
                    "rawUrl": sub_url,
                    "type": "vtt",
                    "is_default": is_indo
                })
        parsed_subtitles.sort(key=lambda x: 0 if x.get("is_default") else 1)

    hls_url = active_source.get("url") if active_source["type"] in ("hls", "direct") else None

    result = {
        "status": "ok",
        "streamType": active_source["type"],
        "gateRequired": bool(active_source.get("gateRequired")),
        "title": title,
        "activeSource": active_source,
        "sources": sources,
        "hlsMasterUrl": hls_url,
        "rawHlsUrl": active_source.get("rawUrl"),
        "subtitles": parsed_subtitles,
        "durationSec": int(cached_idlix.get("durationSec") or 0) if isinstance(cached_idlix, dict) else 0,
        "videoId": str(cached_idlix.get("videoId") or "") if isinstance(cached_idlix, dict) else "",
        "tmdbId": tmdb_id,
        "imdbId": imdb_id
    }
    if not result["gateRequired"]:
        _cache_set(resolve_cache_key, result, ttl_seconds=900)
    return result


# ---------------------------------------------------------------------------
# API Routes
# ---------------------------------------------------------------------------

@router.get("/status")
async def get_engine_status():
    """Returns engine health and active catalog/playback providers."""
    return {
        "status": "ok",
        "engine": "Python Cinemeta + 2Embed + VidLink Engine",
        "provider": "Cinemeta + 2Embed",
        "timestamp": datetime.now().isoformat()
    }


@router.get("/home")
async def get_cinema_home():
    """Returns curated home shelves powered by Cinemeta and 2Embed."""
    return await asyncio.to_thread(catalog_get_home)


@router.get("/movies")
async def list_movies(
    page: int = Query(1, ge=1),
    limit: int = Query(20, ge=1, le=50),
    sort: Optional[str] = Query(None),
    genre: Optional[str] = Query(None)
):
    """Fetches paginated movies list with caching."""
    return await asyncio.to_thread(catalog_list, "movie", page, limit, sort, genre)


@router.get("/series")
async def list_series(
    page: int = Query(1, ge=1),
    limit: int = Query(20, ge=1, le=50),
    sort: Optional[str] = Query(None),
    genre: Optional[str] = Query(None)
):
    """Fetches paginated TV series list with caching."""
    return await asyncio.to_thread(catalog_list, "series", page, limit, sort, genre)


@router.get("/detail/{slug}")
async def get_movie_detail(slug: str):
    """Fetches movie detail with overview, genres, and TMDB/IMDb IDs."""
    data = await asyncio.to_thread(catalog_get_movie_detail, slug)
    if isinstance(data, dict) and data.get("error"):
        raise HTTPException(status_code=int(data.get("status") or 404), detail=data["error"])
    return data


@router.get("/series/{slug}")
async def get_series_detail(slug: str):
    """Fetches TV series detail with seasons list and initial episodes."""
    data = await asyncio.to_thread(catalog_get_series_detail, slug)
    if isinstance(data, dict) and data.get("error"):
        raise HTTPException(status_code=int(data.get("status") or 404), detail=data["error"])
    return data


@router.get("/series/{slug}/season/{season}")
async def get_season_detail(slug: str, season: int):
    """Fetches episode list and details for a specific season of a series."""
    return await asyncio.to_thread(catalog_get_season_detail, slug, season)


@router.get("/series/{slug}/season/{season}/episode/{episode}")
async def get_episode_detail(slug: str, season: int, episode: int):
    """Fetches episode detail for a specific season and episode."""
    return await asyncio.to_thread(catalog_get_episode_detail, slug, season, episode)


@router.get("/genres")
async def list_genres():
    """Fetches all genres categories."""
    return catalog_list_genres()


@router.get("/search")
async def search_content(q: str = Query(..., min_length=1)):
    """Searches movies and series by title keyword."""
    return await asyncio.to_thread(catalog_search, q)


@router.get("/playback/resolve")
async def resolve_playback(
    contentType: str = Query(..., description="movie | episode | tv_series"),
    contentId: str = Query(..., description="ID or slug of the content"),
    contentTitle: Optional[str] = Query(None),
    slug: Optional[str] = Query(None),
    season: int = Query(1, description="Season number for TV series"),
    episode: int = Query(1, description="Episode number for TV series"),
    tmdbId: Optional[str] = Query(None, description="TMDB ID if already known"),
    imdbId: Optional[str] = Query(None, description="IMDB ID if already known")
):
    """
    High-performance stream resolver endpoint.
    Performs full token negotiation, countdown wait, and Multi-Stream failover.
    Returns direct master HLS .m3u8 URL or high-speed embed stream sources.
    """
    try:
        playback = await asyncio.to_thread(
            _resolve_playback_sync,
            contentType,
            contentId,
            contentTitle,
            slug,
            season,
            episode,
            tmdbId,
            imdbId
        )
        return playback
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[MovieEngine] Playback resolution failed: {e}", exc_info=True)
        raise HTTPException(
            status_code=500,
            detail=f"Gagal memuat video stream: {str(e)}"
        )


@router.get("/playback/idlix/prepare")
async def api_prepare_idlix_playback(
    contentType: str = Query("movie", description="movie | episode | tv_series"),
    contentId: str = Query(..., description="ID or slug of the content"),
    contentTitle: Optional[str] = Query(None),
    slug: Optional[str] = Query(None),
    season: int = Query(1),
    episode: int = Query(1),
    tmdbId: Optional[str] = Query(None),
    imdbId: Optional[str] = Query(None),
    testMode: Optional[str] = Query(None),
):
    """Negotiates IDLIX play-info gateToken, countdown, and Turnstile challenge metadata."""
    is_test = str(testMode or "").strip().lower() in ("1", "true", "yes")
    try:
        return await asyncio.to_thread(
            prepare_idlix_playback,
            content_type=contentType,
            content_id=contentId,
            content_title=contentTitle,
            slug=slug,
            season=season,
            episode=episode,
            tmdb_id=tmdbId,
            imdb_id=imdbId,
            test_mode=is_test,
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        logger.warning(f"[MovieEngine] IDLIX prepare failed: {exc}")
        raise HTTPException(status_code=502, detail=str(exc))


@router.post("/playback/idlix/claim")
async def api_claim_idlix_playback(body: Optional[Dict[str, Any]] = None):
    """Claims IDLIX playback session using user-completed Turnstile token and redeems HLS stream."""
    payload = body or {}
    session_id = str(payload.get("sessionId") or "").strip()
    verification_token = str(payload.get("verificationToken") or "").strip() or None
    if not session_id:
        raise HTTPException(status_code=400, detail="sessionId diperlukan untuk klaim sesi pemutaran.")
    try:
        return await asyncio.to_thread(
            claim_idlix_playback,
            session_id=session_id,
            verification_token=verification_token,
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        logger.warning(f"[MovieEngine] IDLIX claim failed: {exc}")
        raise HTTPException(status_code=502, detail=str(exc))


@router.get("/playback/turnstile-frame")
async def api_turnstile_verification_frame(
    request: Request,
    siteKey: str = Query(...),
    action: str = Query("play"),
):
    """Serves visible Cloudflare Turnstile widget frame for local/sandbox verification."""
    nonce = getattr(request.state, "csp_nonce", "") or ""
    html = build_turnstile_html(site_key=siteKey, action=action, nonce=nonce)
    return Response(
        content=html,
        media_type="text/html; charset=utf-8",
        headers={"Cache-Control": "no-store"},
    )


@router.get("/playback/manifest.m3u8")
async def proxy_and_rewrite_manifest(url: str = Query(..., description="Target M3U8 URL")):
    """
    Lightweight M3U8 manifest rewriter:
    Preserves Majorplay CDN security token (?t=...) across relative audio/video tracks
    and media segments, preventing 401 Authorization Required errors in browser HLS players.
    Zero video chunks are proxied; chunks stream directly from Majorplay CDN.
    """
    url = _validate_movie_proxy_url(url)
    token = url.split("?", 1)[1] if "?" in url else ""
    base_clean = url.split("?", 1)[0]
    base_dir = base_clean.rsplit("/", 1)[0] + "/"
    session = _get_session()

    try:
        resp = await asyncio.to_thread(session.get, url, timeout=15, allow_redirects=False)
        if resp.status_code in (301, 302, 303, 307, 308) and resp.headers.get("location"):
            redir = _validate_movie_proxy_url(urljoin(url, resp.headers["location"]))
            resp = await asyncio.to_thread(session.get, redir, timeout=15, allow_redirects=False)
        if resp.status_code != 200:
            logger.warning(f"[MovieEngine] Upstream CDN returned {resp.status_code} for manifest {url[:100]}")
            raise HTTPException(status_code=resp.status_code, detail="Gagal mengambil playlist dari CDN upstream")

        content = resp.text
        lines = []
        is_master = "#EXT-X-STREAM-INF" in content or "#EXT-X-MEDIA:TYPE=" in content

        for line in content.splitlines():
            line_str = line.strip()
            if not line_str:
                lines.append(line)
                continue

            if is_master:
                # Rewrite URI attributes in audio/sub tracks: URI="..."
                def _rewrite_uri_attr(m):
                    target = m.group(1)
                    if not target.startswith("http"):
                        target = urljoin(base_dir, target)
                    sep = '&' if '?' in target else '?'
                    full = f"{target}{sep}{token}" if token and token not in target else target
                    return f'URI="/api/movie/playback/manifest.m3u8?url={quote(full, safe="")}"'

                line = re.sub(r'URI="([^"]+)"', _rewrite_uri_attr, line)

                # Rewrite video stream variant lines (lines that do not start with #)
                if not line_str.startswith("#"):
                    full_child = urljoin(base_dir, line_str)
                    sep = '&' if '?' in full_child else '?'
                    full_with_token = f"{full_child}{sep}{token}" if token and token not in full_child else full_child
                    line = f"/api/movie/playback/manifest.m3u8?url={quote(full_with_token, safe='')}"
            else:
                # Media playlist: rewrite segment URIs and #EXT-X-MAP:URI
                def _rewrite_map_uri(m):
                    target = m.group(1)
                    if not target.startswith("http"):
                        target = urljoin(base_dir, target)
                    sep = '&' if '?' in target else '?'
                    full = f"{target}{sep}{token}" if token and token not in target else target
                    return f'URI="{full}"'

                line = re.sub(r'URI="([^"]+)"', _rewrite_map_uri, line)

                if not line_str.startswith("#"):
                    if line_str.startswith("http://") or line_str.startswith("https://"):
                        full_seg = line_str
                    else:
                        full_seg = urljoin(base_dir, line_str)
                    sep = '&' if '?' in full_seg else '?'
                    line = f"{full_seg}{sep}{token}" if token and token not in full_seg else full_seg

            lines.append(line)

        rewritten_manifest = "\n".join(lines)
        return Response(
            content=rewritten_manifest,
            media_type="application/vnd.apple.mpegurl",
            headers={
                "Access-Control-Allow-Origin": "*",
                "Access-Control-Allow-Methods": "GET, OPTIONS",
                "Cache-Control": "no-cache, no-store, must-revalidate"
            }
        )
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[MovieEngine] Failed to rewrite manifest: {e}", exc_info=True)
        raise HTTPException(status_code=502, detail=f"Manifest rewrite failed: {str(e)}")


@router.get("/playback/stream.mp4")
async def stream_video_proxy(
    request: Request,
    url: str = Query(..., description="Target video stream URL"),
    referer: Optional[str] = Query(None, description="Custom Referer header required by upstream CDN")
):
    """
    High-performance Range-supporting video proxy for HTML5 video playback.
    Streams video chunks while forwarding HTTP Range requests and injecting
    the required CDN Referer (e.g. https://filmboom.top/) to bypass 429/403 hotlink blocks.
    """
    import requests as std_requests

    url = _validate_movie_proxy_url(url)
    req_headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36",
    }
    if referer:
        clean_ref = referer.replace("\r", "").replace("\n", "").strip()
        if clean_ref.startswith(("http://", "https://")):
            req_headers["Referer"] = clean_ref
            req_headers["Origin"] = clean_ref.rstrip("/")

    range_header = request.headers.get("range")
    if range_header:
        req_headers["Range"] = range_header

    try:
        current_url = url
        upstream_resp = None
        for _ in range(4):
            upstream_resp = std_requests.get(current_url, headers=req_headers, stream=True, timeout=20, allow_redirects=False)
            if upstream_resp.status_code in (301, 302, 303, 307, 308) and upstream_resp.headers.get("location"):
                next_url = _validate_movie_proxy_url(urljoin(current_url, upstream_resp.headers["location"]))
                upstream_resp.close()
                current_url = next_url
                continue
            break
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Gagal menghubungi upstream server: {e}")

    status_code = upstream_resp.status_code
    if status_code not in (200, 206):
        raise HTTPException(status_code=status_code, detail=f"Upstream returned status {status_code}")

    def iterfile():
        try:
            for chunk in upstream_resp.iter_content(chunk_size=512 * 1024):
                if chunk:
                    yield chunk
        finally:
            upstream_resp.close()

    resp_headers = {
        "Content-Type": upstream_resp.headers.get("Content-Type", "video/mp4"),
        "Accept-Ranges": "bytes",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "public, max-age=3600"
    }
    for h in ["Content-Range", "Content-Length"]:
        if h in upstream_resp.headers:
            resp_headers[h] = upstream_resp.headers[h]

    return StreamingResponse(
        iterfile(),
        status_code=status_code,
        headers=resp_headers,
        media_type=resp_headers["Content-Type"]
    )


@router.get("/playback/sub.vtt")
async def serve_sub_vtt(url: str = Query(..., description="Target subtitle URL")):
    """Fetch remote SRT or VTT subtitle, convert to WebVTT, and return."""
    import requests as std_requests
    url = _validate_movie_proxy_url(url)
    try:
        r = std_requests.get(url, timeout=12, allow_redirects=False)
        if r.status_code in (301, 302, 303, 307, 308) and r.headers.get("location"):
            next_url = _validate_movie_proxy_url(urljoin(url, r.headers["location"]))
            r = std_requests.get(next_url, timeout=12, allow_redirects=False)
        if r.status_code != 200:
            raise HTTPException(status_code=404, detail="Subtitle not found")
        text = r.text
        if not text.strip().startswith("WEBVTT"):
            vtt_body = re.sub(r'(\d{2}:\d{2}:\d{2}),(\d{3})', r'\1.\2', text)
            text = f"WEBVTT\n\n{vtt_body}"
        return Response(
            content=text,
            media_type="text/vtt; charset=utf-8",
            headers={
                "Access-Control-Allow-Origin": "*",
                "Cache-Control": "public, max-age=7200"
            }
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ---------------------------------------------------------------------------
# Movie & TV Series External Subtitles API (OpenSubtitles, SubDL, Subsource)
# ---------------------------------------------------------------------------

_MOVIE_SUB_CACHE: Dict[str, Tuple[str, float]] = {}


@router.get("/subtitles/external")
async def api_search_movie_external_subtitles(
    q: str = Query(""),
    title: str = Query(""),
    imdb_id: str = Query(""),
    tmdb_id: str = Query(""),
    season: int = Query(0),
    ep: int = Query(0),
    lang: str = Query("id"),
    provider: str = Query("all"),
):
    """Cari daftar subtitle film & TV series dari OpenSubtitles, SubDL, dan Subsource."""
    try:
        from services.movie.subtitles import search_all_movie_subtitles
        search_query = (q or "").strip() or (title or "").strip()
        loop = asyncio.get_running_loop()

        items = await loop.run_in_executor(
            None,
            lambda: search_all_movie_subtitles(
                title=search_query,
                imdb_id=imdb_id,
                tmdb_id=tmdb_id,
                season=season,
                episode=ep,
                lang=lang or "id",
                provider=provider or "all",
            ),
        )

        return JSONResponse({
            "success": True,
            "data": {
                "items": items,
                "count": len(items),
                "title": search_query,
                "provider": provider,
                "season": season,
                "ep": ep,
            }
        })
    except Exception as e:
        logger.error(f"[MovieEngine] Search subtitles failed: {e}", exc_info=True)
        return JSONResponse({"success": False, "error": f"Gagal mencari subtitle film: {e}"}, status_code=500)


@router.post("/player/sub_external_merge")
async def api_merge_movie_external_subtitle(body: dict = None):
    """Unduh subtitle spesifik (OpenSubtitles, SubDL, Subsource), bersihkan iklan, dan siapkan WebVTT."""
    body = body or {}
    file_id = str(body.get("file_id") or body.get("id") or "").strip()
    sub_url = str(body.get("url") or body.get("os_url") or "").strip()
    backup_url = str(body.get("backup_url") or "").strip()
    source = str(body.get("source") or "OpenSubtitles").strip()
    filename = str(body.get("filename") or f"Subtitle_{file_id}.srt").strip()
    target_lang = str(body.get("lang") or "id").strip().lower()

    if not file_id and not sub_url:
        raise HTTPException(status_code=400, detail="file_id atau url subtitle wajib diisi")

    try:
        import hashlib
        from services.movie.subtitles import download_movie_subtitle_text, strip_subtitle_ads
        from services.anime.translate import parse_vtt, build_vtt

        loop = asyncio.get_running_loop()
        raw_txt = await loop.run_in_executor(
            None,
            lambda: download_movie_subtitle_text(
                source=source,
                file_id=file_id,
                url=sub_url,
                backup_url=backup_url,
            ),
        )

        if not raw_txt:
            raise HTTPException(status_code=502, detail="File subtitle kosong atau gagal diunduh")

        cues = strip_subtitle_ads(parse_vtt(raw_txt))
        if not cues:
            raise HTTPException(status_code=502, detail="Format subtitle tidak valid atau tidak memiliki dialog")

        norm_vtt = build_vtt(cues)
        sub_id = hashlib.sha1(f"movie_ext|{source}|{file_id}|{sub_url}".encode("utf-8")).hexdigest()[:16]
        _MOVIE_SUB_CACHE[sub_id] = (norm_vtt, time.time())

        return JSONResponse({
            "success": True,
            "data": {
                "id": sub_id,
                "url": f"/api/movie/player/sub_custom?id={sub_id}",
                "cues_count": len(cues),
                "lang": target_lang,
                "label": f"[{source}] {filename}",
            }
        })
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[MovieEngine] Subtitle merge failed: {e}", exc_info=True)
        return JSONResponse({"success": False, "error": f"Gagal memproses subtitle: {e}"}, status_code=500)


@router.post("/player/sub_custom")
async def upload_movie_custom_sub(body: dict = None):
    """Menerima upload teks subtitle (.srt, .vtt, .ass) lokal dari user dan menyimpannya sebagai WebVTT."""
    body = body or {}
    text = (body.get("text") or "").strip()
    filename = (body.get("filename") or "custom.srt").strip()
    lang = (body.get("lang") or "id").strip().lower()
    label = (body.get("label") or f"Custom ({filename})").strip()

    if not text:
        raise HTTPException(status_code=400, detail="Teks subtitle kosong")

    try:
        import hashlib
        from services.movie.subtitles import strip_subtitle_ads
        from services.anime.translate import parse_vtt, build_vtt

        cues = strip_subtitle_ads(parse_vtt(text))
        if not cues:
            raise HTTPException(status_code=400, detail="File subtitle tidak valid atau tidak berisi cue waktu")

        norm_vtt = build_vtt(cues)
        sub_id = hashlib.sha1(f"movie_upload|{filename}|{text[:100]}".encode("utf-8")).hexdigest()[:16]
        _MOVIE_SUB_CACHE[sub_id] = (norm_vtt, time.time())

        return JSONResponse({
            "success": True,
            "data": {
                "id": sub_id,
                "url": f"/api/movie/player/sub_custom?id={sub_id}",
                "cues_count": len(cues),
                "lang": lang,
                "label": label,
            }
        })
    except HTTPException:
        raise
    except Exception as e:
        return JSONResponse({"success": False, "error": f"Gagal upload subtitle: {e}"}, status_code=500)


@router.get("/player/sub_custom")
async def serve_movie_custom_sub(id: str = Query(...)):
    """Mengembalikan konten WebVTT subtitle yang telah dinormalisasi."""
    cached = _MOVIE_SUB_CACHE.get(id)
    if not cached:
        raise HTTPException(status_code=404, detail="Subtitle tidak ditemukan atau sudah kedaluwarsa")

    vtt_text = cached[0]
    return Response(
        content=vtt_text,
        media_type="text/vtt; charset=utf-8",
        headers={
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, OPTIONS",
            "Cache-Control": "public, max-age=7200",
        }
    )


# ---------------------------------------------------------------------------
# Cinema Download Engine & Stream Decryptor
# ---------------------------------------------------------------------------
def _get_cinema_ffmpeg_path() -> Optional[str]:
    """Menemukan binary FFmpeg dari system PATH, venv bin/Scripts, atau imageio_ffmpeg."""
    found = shutil.which("ffmpeg")
    if found:
        return found
    venv_exe = Path(sys.prefix) / ("Scripts" if os.name == "nt" else "bin") / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
    if venv_exe.exists():
        return str(venv_exe)
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        pass
    return None


def _resolve_vidlink_direct(
    tmdb_id: str,
    is_series: bool = False,
    season: int = 1,
    episode: int = 1
) -> Optional[Dict[str, Any]]:
    """Mendekripsi token VidLink dan mengambil direct stream URL serta subtitle."""
    if not _HAS_PYNACL or not tmdb_id:
        return None
    try:
        key = bytes.fromhex(_VIDLINK_KEY_HEX)
        box = nacl.secret.SecretBox(key)
        nonce = bytes(24)
        timestamp = int(time.time() + 480)
        msg = str(tmdb_id).encode("utf-8") + struct.pack(">Q", timestamp)
        encrypted = box.encrypt(msg, nonce)
        full_payload = nonce + encrypted.ciphertext
        token = base64.urlsafe_b64encode(full_payload).decode("utf-8").rstrip("=")

        if is_series:
            url = f"https://vidlink.pro/api/b/tv/{token}/{season}/{episode}?multiLang=1"
            referer = f"https://vidlink.pro/tv/{tmdb_id}/{season}/{episode}"
        else:
            url = f"https://vidlink.pro/api/b/movie/{token}?multiLang=1"
            referer = f"https://vidlink.pro/movie/{tmdb_id}"

        headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36",
            "Origin": "https://vidlink.pro",
            "Referer": referer,
        }
        resp = requests.get(url, headers=headers, impersonate="chrome110", timeout=12)
        if resp.status_code == 200:
            data = resp.json()
            if data and "stream" in data:
                return data["stream"]
    except Exception as e:
        logger.warning(f"[MovieEngine] VidLink direct resolution error for {tmdb_id}: {e}")
    return None


def _cinema_download_worker(
    download_id: str,
    title: str,
    video_url: str,
    video_type: str,
    quality: str,
    req_headers: Optional[Dict[str, str]] = None,
    subtitle_url: Optional[str] = None,
    subtitle_lang: str = "ind"
):
    """Background worker untuk mengunduh video dan menggabungkan subtitle."""
    task = _CINEMA_DOWNLOADS.get(download_id)
    if not task:
        return

    safe_title = re.sub(r'[\\/*?:"<>|]', "", title)[:100].strip() or f"movie_{download_id}"
    final_target = CINEMA_DOWNLOAD_DIR / f"{safe_title}.mp4"
    part_file = CINEMA_DOWNLOAD_DIR / f"{safe_title}.part.mp4"
    sub_file = CINEMA_DOWNLOAD_DIR / f"{safe_title}.srt" if subtitle_url else None

    try:
        task["status"] = "downloading"
        task["filename"] = final_target.name
        task["filepath"] = str(final_target)

        # 1. Unduh Subtitle jika disediakan
        if subtitle_url and sub_file:
            try:
                sub_headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
                sub_resp = requests.get(subtitle_url, headers=sub_headers, timeout=15)
                if sub_resp.status_code == 200:
                    sub_file.write_text(sub_resp.text, encoding="utf-8")
                    task["subtitle_saved"] = str(sub_file)
            except Exception as ex_sub:
                logger.warning(f"[CinemaDownload] Gagal mengunduh subtitle untuk {title}: {ex_sub}")

        # 2. Unduh Video
        if video_type == "hls" or ".m3u8" in video_url.lower():
            # Unduh HLS via FFmpeg
            ffmpeg_bin = _get_cinema_ffmpeg_path()
            if not ffmpeg_bin:
                raise Exception("FFmpeg diperlukan untuk mengunduh stream HLS")

            cmd = [ffmpeg_bin, "-y", "-protocol_whitelist", "http,https,tcp,tls,crypto", "-i", video_url]
            if sub_file and sub_file.exists():
                cmd.extend([
                    "-i", str(sub_file),
                    "-c", "copy",
                    "-c:s", "mov_text",
                    "-metadata:s:s:0", f"language={subtitle_lang}"
                ])
            else:
                cmd.extend(["-c", "copy"])
            cmd.append(str(final_target))

            task["speed_str"] = "Encoding / Streaming..."
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
            )
            while proc.poll() is None:
                if task.get("status") == "cancelled":
                    proc.kill()
                    if final_target.exists():
                        final_target.unlink()
                    return
                time.sleep(1)

            if proc.returncode != 0:
                err_out = proc.stderr.read().decode("utf-8", errors="ignore")
                raise Exception(f"FFmpeg error: {err_out[-200:]}")
        else:
            # Direct MP4 chunk download
            v_headers = {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36"
            }
            if req_headers:
                v_headers.update(req_headers)

            import requests as std_requests
            resp = std_requests.get(video_url, headers=v_headers, stream=True, timeout=20)
            if resp.status_code not in (200, 206):
                raise Exception(f"HTTP {resp.status_code} saat mengunduh video")

            total_bytes = int(resp.headers.get("content-length", 0))
            task["total_bytes"] = total_bytes

            downloaded = 0
            start_time = time.time()
            last_update = start_time

            with open(part_file, "wb") as f_out:
                for chunk in resp.iter_content(chunk_size=512 * 1024):
                    if task.get("status") == "cancelled":
                        f_out.close()
                        if part_file.exists():
                            part_file.unlink()
                        return
                    if chunk:
                        f_out.write(chunk)
                        downloaded += len(chunk)
                        now = time.time()
                        if now - last_update >= 0.5:
                            elapsed = max(0.001, now - start_time)
                            speed = downloaded / elapsed
                            pct = round((downloaded / total_bytes) * 100, 1) if total_bytes > 0 else 0
                            eta = int((total_bytes - downloaded) / speed) if speed > 0 else 0
                            task["downloaded_bytes"] = downloaded
                            task["progress"] = pct
                            task["speed_str"] = f"{speed / (1024 * 1024):.1f} MB/s"
                            task["eta_str"] = f"{eta}s"
                            last_update = now

            # Jika subtitle ada dan FFmpeg tersedia, muxing subtitle ke dalam MP4 container
            ffmpeg_bin = _get_cinema_ffmpeg_path()
            if sub_file and sub_file.exists() and ffmpeg_bin:
                task["status"] = "muxing"
                task["speed_str"] = "Muxing subtitle..."
                mux_cmd = [
                    ffmpeg_bin, "-y",
                    "-i", str(part_file),
                    "-i", str(sub_file),
                    "-c", "copy",
                    "-c:s", "mov_text",
                    "-metadata:s:s:0", f"language={subtitle_lang}",
                    str(final_target)
                ]
                res = subprocess.run(
                    mux_cmd,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
                )
                if res.returncode == 0:
                    if part_file.exists():
                        part_file.unlink()
                else:
                    logger.warning(f"[CinemaDownload] Subtitle muxing fallback to direct rename: {res.stderr.decode('utf-8', errors='ignore')[-100:]}")
                    if part_file.exists():
                        if final_target.exists():
                            final_target.unlink()
                        part_file.rename(final_target)
            else:
                if part_file.exists():
                    if final_target.exists():
                        final_target.unlink()
                    part_file.rename(final_target)

        task["status"] = "finished"
        task["progress"] = 100.0
        task["speed_str"] = "Finished"
        task["eta_str"] = "0s"
        logger.info(f"[CinemaDownload] Download berhasil untuk {title} -> {final_target}")

    except Exception as e:
        logger.error(f"[CinemaDownload] Download gagal untuk {title}: {e}", exc_info=True)
        task["status"] = "error"
        task["error"] = str(e)
        task["speed_str"] = "Error"
        if part_file.exists():
            try:
                part_file.unlink()
            except Exception:
                pass


@router.get("/download/options")
async def get_cinema_download_options(
    tmdb_id: Optional[str] = Query(None),
    imdb_id: Optional[str] = Query(None),
    content_type: str = Query("movie"),
    season: int = Query(1),
    episode: int = Query(1),
    title: str = Query(""),
    content_id: Optional[str] = Query(None)
):
    """Mengambil daftar resolusi video dan subtitle yang siap diunduh."""
    is_series = content_type in ("tv_series", "episode")
    qualities: List[Dict[str, Any]] = []
    subtitles: List[Dict[str, Any]] = []

    # 1. Prioritaskan resolusi direct VidLink jika TMDB ID tersedia
    if tmdb_id and _HAS_PYNACL:
        stream_data = await asyncio.to_thread(
            _resolve_vidlink_direct,
            tmdb_id=str(tmdb_id),
            is_series=is_series,
            season=season,
            episode=episode
        )
        if stream_data:
            raw_qualities = stream_data.get("qualities", {})
            for q_key in ["1080", "720", "480", "360"]:
                if q_key in raw_qualities:
                    q_info = raw_qualities[q_key]
                    label = f"{q_key}p Full HD" if q_key == "1080" else (f"{q_key}p HD" if int(q_key) >= 720 else f"{q_key}p SD")
                    qualities.append({
                        "label": label,
                        "quality": f"{q_key}p",
                        "type": q_info.get("type", "mp4"),
                        "url": q_info.get("url"),
                        "headers": q_info.get("headers", {})
                    })

            for cap in stream_data.get("captions", []):
                lang_name = cap.get("language", "Unknown")
                sub_url = cap.get("url")
                if not sub_url:
                    continue
                is_indo = any(x in lang_name.lower() for x in ["indonesia", "indo", "bahasa indonesia"])
                is_eng = "english" in lang_name.lower()
                if is_indo or is_eng:
                    subtitles.append({
                        "label": f"Subtitle {lang_name}",
                        "lang": "ind" if is_indo else "eng",
                        "url": sub_url,
                        "type": cap.get("type", "srt"),
                        "is_default": is_indo
                    })
            subtitles.sort(key=lambda x: 0 if x.get("is_default") else 1)

    # 2. Jika tidak ada direct VidLink MP4, coba fallback resolver stream
    if not qualities and (content_id or tmdb_id):
        try:
            playback = await asyncio.to_thread(
                _resolve_playback_sync,
                content_type=content_type,
                content_id=content_id or tmdb_id,
                season=season,
                episode=episode,
                tmdb_id_param=tmdb_id,
                imdb_id_param=imdb_id
            )
            if playback and playback.get("streamType") == "hls":
                qualities.append({
                    "label": "Direct HLS Stream (Auto Quality)",
                    "quality": "Original",
                    "type": "hls",
                    "url": playback.get("streamUrl"),
                    "headers": {}
                })
                for sub in playback.get("subtitles", []):
                    subtitles.append({
                        "label": sub.get("label", "Indonesian"),
                        "lang": sub.get("lang", "ind"),
                        "url": sub.get("url"),
                        "type": "vtt",
                        "is_default": True
                    })
        except Exception as ex_play:
            logger.warning(f"[CinemaDownload] Fallback stream resolution error: {ex_play}")

    return {
        "success": True,
        "title": title,
        "is_series": is_series,
        "season": season,
        "episode": episode,
        "qualities": qualities,
        "subtitles": subtitles
    }


@router.post("/download/start")
async def start_cinema_download(request: Request, background_tasks: BackgroundTasks):
    """Memulai proses unduhan video film atau episode serial ke folder Downloads/Cinema."""
    try:
        body = await request.json()
        title = body.get("title") or "Movie Download"
        video_url = body.get("url")
        video_type = body.get("type", "mp4")
        quality = body.get("quality", "HD")
        req_headers = body.get("headers")
        subtitle_url = body.get("subtitle_url")
        subtitle_lang = body.get("subtitle_lang", "ind")

        if not video_url:
            raise HTTPException(status_code=400, detail="Parameter URL video diperlukan")
        video_url = _validate_movie_proxy_url(video_url)
        if subtitle_url:
            subtitle_url = _validate_movie_proxy_url(subtitle_url)
        req_headers = _sanitize_download_headers(req_headers)

        download_id = str(uuid.uuid4())[:8]
        item = {
            "id": download_id,
            "title": title,
            "filename": "",
            "filepath": "",
            "quality": quality,
            "status": "queued",
            "progress": 0.0,
            "downloaded_bytes": 0,
            "total_bytes": 0,
            "speed_str": "Menunggu antrean...",
            "eta_str": "--",
            "error": None,
            "created_at": datetime.now().isoformat()
        }
        _CINEMA_DOWNLOADS[download_id] = item

        background_tasks.add_task(
            _cinema_download_worker,
            download_id=download_id,
            title=title,
            video_url=video_url,
            video_type=video_type,
            quality=quality,
            req_headers=req_headers,
            subtitle_url=subtitle_url,
            subtitle_lang=subtitle_lang
        )

        return {"success": True, "download_id": download_id, "download": item}
    except HTTPException:
        raise
    except Exception as e:
        return JSONResponse(status_code=500, content={"success": False, "error": str(e)})


@router.get("/download/tasks")
async def get_cinema_download_tasks():
    """Mengambil riwayat dan task unduhan Cinema yang sedang aktif."""
    tasks = list(_CINEMA_DOWNLOADS.values())[-20:]
    return {
        "success": True,
        "tasks": tasks,
        "download_dir": str(CINEMA_DOWNLOAD_DIR)
    }


@router.post("/download/cancel")
async def cancel_cinema_download(request: Request):
    """Membatalkan proses unduhan Cinema."""
    try:
        body = await request.json()
        task_id = body.get("id")
        if task_id in _CINEMA_DOWNLOADS:
            _CINEMA_DOWNLOADS[task_id]["status"] = "cancelled"
            _CINEMA_DOWNLOADS[task_id]["speed_str"] = "Dibatalkan"
            return {"success": True}
        return JSONResponse(status_code=404, content={"success": False, "error": "Task tidak ditemukan"})
    except Exception as e:
        return JSONResponse(status_code=500, content={"success": False, "error": str(e)})


@router.post("/download/open-folder")
async def open_cinema_download_folder(request: Request):
    """Membuka folder unduhan Cinema di File Explorer."""
    require_admin(request)
    try:
        folder_str = str(CINEMA_DOWNLOAD_DIR)
        if os.name == "nt":
            os.startfile(folder_str)
        elif sys.platform == "darwin":
            subprocess.Popen(["open", folder_str])
        else:
            if not (os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")):
                return {"success": False, "path": folder_str, "error": "Mode server headless: tidak ada sesi desktop grafis."}
            subprocess.Popen(["xdg-open", folder_str])
        return {"success": True, "path": folder_str}
    except Exception as e:
        return JSONResponse(status_code=500, content={"success": False, "error": f"Gagal membuka folder: {e}"})


@router.get("/download/proxy")
async def download_proxy_stream(
    url: str = Query(...),
    filename: str = Query("video.mp4"),
    referer: Optional[str] = Query(None),
    origin: Optional[str] = Query(None)
):
    """Proxy streaming video untuk unduhan langsung browser dengan header yang sesuai."""
    import requests as std_requests

    url = _validate_movie_proxy_url(url)
    v_headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36"
    }
    if referer:
        clean_ref = referer.replace("\r", "").replace("\n", "").strip()
        if clean_ref.startswith(("http://", "https://")):
            v_headers["Referer"] = clean_ref
    if origin:
        clean_ori = origin.replace("\r", "").replace("\n", "").strip()
        if clean_ori.startswith(("http://", "https://")):
            v_headers["Origin"] = clean_ori

    current_url = url
    req = None
    for _ in range(4):
        req = std_requests.get(current_url, headers=v_headers, stream=True, timeout=20, allow_redirects=False)
        if req.status_code in (301, 302, 303, 307, 308) and req.headers.get("location"):
            next_url = _validate_movie_proxy_url(urljoin(current_url, req.headers["location"]))
            req.close()
            current_url = next_url
            continue
        break
    if req is None or req.status_code not in (200, 206):
        raise HTTPException(status_code=req.status_code if req is not None else 502, detail="Gagal menyambung ke server video upstream")

    clean_ascii_fn = _sanitize_filename(filename, "video.mp4")
    safe_fn = quote(os.path.basename(str(filename or "video.mp4").replace("\r", "").replace("\n", "")), safe="")

    def iter_stream():
        try:
            for chunk in req.iter_content(chunk_size=1024 * 1024):
                if chunk:
                    yield chunk
        finally:
            req.close()

    resp_headers = {
        "Content-Disposition": f'attachment; filename="{clean_ascii_fn}"; filename*=UTF-8\'\'{safe_fn}',
        "Content-Type": req.headers.get("Content-Type", "video/mp4")
    }
    if "Content-Length" in req.headers:
        resp_headers["Content-Length"] = req.headers["Content-Length"]

    return StreamingResponse(
        iter_stream(),
        headers=resp_headers,
        media_type=req.headers.get("Content-Type", "video/mp4")
    )


def setup_movie_routes():
    """Factory function returning the APIRouter."""
    return router

