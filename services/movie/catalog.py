"""Movie & TV Series Catalog & Metadata Engine for Odysseus.

Uses registered upstream metadata/embed providers:
  1. Cinemeta v3 (v3-cinemeta.strem.io) - Fast catalog, genre, search, and IMDb->TMDB metadata
  2. 2Embed JSON API (api.2embed.cc) - Trending, search, movie/series/season details by TMDB/IMDb ID
"""

from __future__ import annotations

import concurrent.futures
import logging
import re
import time
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import quote

import httpx

logger = logging.getLogger(__name__)

CINEMETA_BASE_URL = "https://v3-cinemeta.strem.io"
TWOEMBED_API_URL = "https://api.2embed.cc"

# Canonical genre list matching https://z4.idlixku.com/api/genres (fallback when offline)
IDLIX_DEFAULT_GENRES = [
    {"name": "Action", "slug": "action", "tmdbId": 28},
    {"name": "Adventure", "slug": "adventure", "tmdbId": 12},
    {"name": "Animation", "slug": "animation", "tmdbId": 16},
    {"name": "Comedy", "slug": "comedy", "tmdbId": 35},
    {"name": "Crime", "slug": "crime", "tmdbId": 80},
    {"name": "Documentary", "slug": "documentary", "tmdbId": 99},
    {"name": "Drama", "slug": "drama", "tmdbId": 18},
    {"name": "Family", "slug": "family", "tmdbId": 10751},
    {"name": "Fantasy", "slug": "fantasy", "tmdbId": 14},
    {"name": "History", "slug": "history", "tmdbId": 36},
    {"name": "Horror", "slug": "horror", "tmdbId": 27},
    {"name": "Kids", "slug": "kids", "tmdbId": 10762},
    {"name": "Music", "slug": "music", "tmdbId": 10402},
    {"name": "Mystery", "slug": "mystery", "tmdbId": 9648},
    {"name": "Reality", "slug": "reality", "tmdbId": 10764},
    {"name": "Romance", "slug": "romance", "tmdbId": 10749},
    {"name": "Science Fiction", "slug": "science-fiction", "tmdbId": 878},
    {"name": "Soap", "slug": "soap", "tmdbId": 10766},
    {"name": "Talk", "slug": "talk", "tmdbId": 10767},
    {"name": "Thriller", "slug": "thriller", "tmdbId": 53},
    {"name": "TV Movie", "slug": "tv-movie", "tmdbId": 10770},
    {"name": "War", "slug": "war", "tmdbId": 10752},
    {"name": "Western", "slug": "western", "tmdbId": 37},
]

MOVIE_GENRES = [g["name"] for g in IDLIX_DEFAULT_GENRES]

_GENRE_SLUG_ALIASES = {
    "sci-fi": "science-fiction",
    "scifi": "science-fiction",
    "science fiction": "science-fiction",
    "tv movie": "tv-movie",
    "tvmovie": "tv-movie",
}


def _normalize_idlix_genre_slug(raw_genre: Optional[str]) -> str:
    clean = str(raw_genre or "").strip().lower()
    if not clean:
        return ""
    if clean in _GENRE_SLUG_ALIASES:
        return _GENRE_SLUG_ALIASES[clean]
    slug = re.sub(r"[^a-z0-9]+", "-", clean).strip("-")
    return _GENRE_SLUG_ALIASES.get(slug, slug)


def _map_idlix_sort(raw_sort: Optional[str]) -> str:
    s = str(raw_sort or "").strip().lower()
    if s in ("trending", "popular", "views", "top"):
        return "views"
    if s in ("rating", "imdb", "score"):
        return "rating"
    return "latest"

_CACHE: Dict[str, Dict[str, Any]] = {}


def _cache_get(key: str) -> Optional[Any]:
    entry = _CACHE.get(key)
    if not entry:
        return None
    if time.time() > entry["expires_at"]:
        _CACHE.pop(key, None)
        return None
    return entry["data"]


def _cache_set(key: str, data: Any, ttl_seconds: int = 900) -> None:
    _CACHE[key] = {"data": data, "expires_at": time.time() + ttl_seconds}


def clear_catalog_cache() -> None:
    """Clears in-memory catalog cache (used in tests or manual refresh)."""
    _CACHE.clear()


def _http_get_json(url: str, timeout: float = 8.0) -> Optional[Any]:
    """Performs a GET request returning parsed JSON or None on failure."""
    try:
        with httpx.Client(timeout=timeout, follow_redirects=True) as client:
            resp = client.get(url, headers={"Accept": "application/json"})
            if resp.status_code == 200:
                return resp.json()
            logger.debug(f"[MovieCatalog] HTTP {resp.status_code} for {url}")
    except Exception as exc:
        logger.debug(f"[MovieCatalog] Request failed for {url}: {exc}")
    return None


def _parse_identifier(identifier: str) -> Tuple[str, str]:
    """Classifies an identifier into ('imdb', id), ('tmdb', id), or ('slug', val)."""
    raw = str(identifier or "").strip()
    if raw.startswith("tt"):
        return "imdb", raw
    if raw.startswith("tmdb-"):
        return "tmdb", raw[5:]
    if raw.startswith("tmdb:"):
        return "tmdb", raw[5:]
    if raw.isdigit():
        return "tmdb", raw
    return "slug", raw


def _make_slug(imdb_id: Optional[str], tmdb_id: Optional[Any]) -> str:
    if imdb_id:
        return str(imdb_id)
    if tmdb_id:
        return f"tmdb-{tmdb_id}"
    return ""


def _extract_year(raw_val: Any) -> str:
    text = str(raw_val or "").strip()
    return text[:4] if len(text) >= 4 and text[:4].isdigit() else ""


def _extract_release_int(raw_val: Any) -> int:
    """Converts 'YYYY-MM-DD' or 'YYYY' into sortable YYYYMMDD integer (0 if missing)."""
    text = str(raw_val or "").strip()
    digits = re.findall(r"\d+", text)
    if not digits:
        return 0
    if len(digits[0]) >= 4:
        year = int(digits[0][:4])
        month = int(digits[1][:2]) if len(digits) >= 2 and 1 <= int(digits[1][:2]) <= 12 else 0
        day = int(digits[2][:2]) if len(digits) >= 3 and 1 <= int(digits[2][:2]) <= 31 else 0
        return year * 10000 + month * 100 + day
    return 0


def _normalize_match_text(text: Any) -> str:
    return " ".join(re.sub(r"[^a-z0-9]+", " ", str(text or "").lower()).split())


def _idlix_img_url(path: Any, size: str = "w500") -> str:
    raw = str(path or "").strip()
    if not raw:
        return ""
    if raw.startswith("http://") or raw.startswith("https://"):
        return raw
    return f"https://image.tmdb.org/t/p/{size}{raw if raw.startswith('/') else '/' + raw}"


def _idlix_get_json(endpoint: str, timeout: float = 7.0) -> Optional[Any]:
    """Requests JSON from IDLIX mirror pool using the Idlix-Client user agent."""
    try:
        from services.movie.idlix_playback import CLIENT_USER_AGENT, IDLIX_MIRROR_URLS
    except Exception:
        CLIENT_USER_AGENT = "Idlix-Client/1.0"
        IDLIX_MIRROR_URLS = ["https://z4.idlixku.com", "https://z3.idlixku.com"]

    seen = set()
    mirrors: List[str] = []
    for m in IDLIX_MIRROR_URLS:
        clean = str(m or "").strip().rstrip("/")
        if clean and clean not in seen:
            seen.add(clean)
            mirrors.append(clean)

    path = endpoint if endpoint.startswith("/") else f"/{endpoint}"
    for base in mirrors[:3]:
        url = f"{base}{path}"
        headers = {
            "Accept": "application/json, text/plain, */*",
            "User-Agent": CLIENT_USER_AGENT,
            "Origin": base,
            "Referer": f"{base}/",
        }
        try:
            with httpx.Client(timeout=timeout, follow_redirects=True) as client:
                resp = client.get(url, headers=headers)
                if resp.status_code == 200:
                    return resp.json()
                logger.debug(f"[MovieCatalog] IDLIX HTTP {resp.status_code} for {url}")
        except Exception as exc:
            logger.debug(f"[MovieCatalog] IDLIX request failed for {url}: {exc}")
    return None


def _normalize_idlix_item(raw: Dict[str, Any], default_type: str = "movie") -> Dict[str, Any]:
    """Maps an IDLIX movie/series/featured object to Odysseus Cinema item schema."""
    content = raw.get("content") if isinstance(raw.get("content"), dict) else raw
    raw_type = str(raw.get("contentType") or content.get("contentType") or default_type).lower()
    is_series = raw_type in ("tv_series", "series", "tv") or (
        bool(content.get("firstAirDate")) and not content.get("releaseDate")
    )
    ctype = "tv_series" if is_series else "movie"

    slug = str(content.get("slug") or content.get("id") or "").strip()
    poster = _idlix_img_url(content.get("posterPath") or content.get("poster"), "w500")
    backdrop_raw = raw.get("backdropOverride") or content.get("backdropPath") or content.get("backdrop")
    backdrop = _idlix_img_url(backdrop_raw, "w1280")
    logo = _idlix_img_url(content.get("logoPath"), "w500")

    rel_date = str(content.get("releaseDate") or "")[:10]
    first_air = str(content.get("firstAirDate") or "")[:10]
    if is_series and not first_air and rel_date:
        first_air = rel_date
    if not is_series and not rel_date and first_air:
        rel_date = first_air

    vote_raw = content.get("voteAverage")
    vote_str = ""
    if vote_raw not in (None, ""):
        try:
            v = float(vote_raw)
            if v > 0:
                vote_str = f"{v:.1f}"
        except (TypeError, ValueError):
            vote_str = str(vote_raw)

    quality = str(content.get("quality") or "").strip().upper() or ("SERIES" if is_series else "HD")
    networks_raw = content.get("networks") or []
    networks = [
        (n.get("name") if isinstance(n, dict) else str(n)).strip()
        for n in networks_raw
        if (n.get("name") if isinstance(n, dict) else str(n or "")).strip()
    ]

    return {
        "id": str(content.get("id") or slug),
        "idlixId": str(content.get("id") or "") or None,
        "slug": slug,
        "imdbId": content.get("imdbId") or None,
        "tmdbId": content.get("tmdbId") or None,
        "title": str(raw.get("title") or content.get("title") or content.get("name") or "Untitled").strip(),
        "poster": poster,
        "posterPath": poster,
        "backdrop": backdrop,
        "backdropPath": backdrop,
        "logoPath": logo,
        "voteAverage": vote_str,
        "releaseDate": rel_date if not is_series else "",
        "firstAirDate": first_air if is_series else "",
        "runtime": content.get("runtime") or None,
        "numberOfSeasons": content.get("numberOfSeasons") or None,
        "numberOfEpisodes": content.get("numberOfEpisodes") or None,
        "contentType": ctype,
        "quality": quality,
        "country": content.get("country") or "",
        "overview": str(raw.get("description") or content.get("overview") or "").strip(),
        "tagline": str(content.get("tagline") or "").strip(),
        "genres": _normalize_genres(content.get("genres")),
        "networks": networks,
        "viewCount": int(content.get("viewCount") or 0),
        "source": "idlix",
    }


def _normalize_idlix_episode(raw: Dict[str, Any]) -> Dict[str, Any]:
    """Maps an IDLIX latest-episode object to Odysseus Cinema episode shelf schema."""
    series_obj = raw.get("series") if isinstance(raw.get("series"), dict) else {}
    season_obj = raw.get("season") if isinstance(raw.get("season"), dict) else {}
    s_num = int(season_obj.get("seasonNumber") or raw.get("seasonNumber") or 1)
    ep_num = int(raw.get("episodeNumber") or 1)
    series_poster = _idlix_img_url(series_obj.get("posterPath"), "w500")
    still = _idlix_img_url(raw.get("stillPath"), "w500") or series_poster
    return {
        "id": str(raw.get("id") or f"{series_obj.get('slug')}:s{s_num}:e{ep_num}"),
        "name": str(raw.get("name") or f"Episode {ep_num}"),
        "episodeNumber": ep_num,
        "season": {"seasonNumber": s_num},
        "stillPath": still,
        "quality": str(raw.get("quality") or "").strip().upper() or "HD",
        "voteAverage": str(raw.get("voteAverage") or ""),
        "series": {
            "title": str(series_obj.get("title") or "Series"),
            "slug": str(series_obj.get("slug") or ""),
            "posterPath": series_poster,
            "firstAirDate": str(series_obj.get("firstAirDate") or "")[:10],
        },
        "source": "idlix",
    }


def _fetch_idlix_home_catalog() -> Optional[Dict[str, Any]]:
    """Fetches Featured, Trending Movies & Series, and Recent shelves directly from IDLIX."""
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as ex:
        f_home = ex.submit(_idlix_get_json, "/api/homepage", 7.0)
        f_movies = ex.submit(_idlix_get_json, "/api/movies?sort=views&limit=15", 6.0)
        f_series = ex.submit(_idlix_get_json, "/api/series?sort=views&limit=15", 6.0)
        home_raw = f_home.result()
        movies_raw = f_movies.result()
        series_raw = f_series.result()

    if not isinstance(home_raw, dict):
        return None

    sections: Dict[str, List[Any]] = {}
    for group in ("above", "below"):
        for sec in (home_raw.get(group) or []):
            if not isinstance(sec, dict):
                continue
            slug = str(sec.get("slug") or sec.get("type") or "").strip().lower()
            data = sec.get("data")
            if slug and isinstance(data, list):
                sections[slug] = data

    def _norm_list(items: Any, default_type: str = "movie", limit: int = 15) -> List[Dict[str, Any]]:
        if not isinstance(items, list):
            return []
        return [
            _normalize_idlix_item(it, default_type=default_type)
            for it in items[:limit]
            if isinstance(it, dict)
        ]

    featured = _norm_list(sections.get("featured"), "movie", 10)
    trending_now = _norm_list(sections.get("trending-now"), "movie", 15)
    trending_country = _norm_list(sections.get("trending-country"), "movie", 15)
    tmdb_trending = _norm_list(sections.get("tmdb-trending"), "series", 10)
    network_originals = _norm_list(sections.get("network-originals"), "series", 15)
    recent_movies = _norm_list(sections.get("latest-movies"), "movie", 15)
    recent_series = _norm_list(sections.get("latest-series"), "series", 15)
    recent_episodes = [
        _normalize_idlix_episode(ep)
        for ep in (sections.get("latest-episodes") or [])[:15]
        if isinstance(ep, dict)
    ]

    trending_movies_raw = movies_raw.get("data") if isinstance(movies_raw, dict) else []
    trending_series_raw = series_raw.get("data") if isinstance(series_raw, dict) else []
    trending_movies = _norm_list(trending_movies_raw, "movie", 15) or [
        it for it in trending_now if it.get("contentType") == "movie"
    ]
    trending_series = _norm_list(trending_series_raw, "series", 15) or [
        it for it in (tmdb_trending + trending_now) if it.get("contentType") == "tv_series"
    ][:15]

    if not featured and trending_now:
        featured = trending_now[:8]

    if not trending_now and not trending_movies and not trending_series:
        return None

    return {
        "status": "ok",
        "provider": "IDLIX",
        "featured": featured,
        "trending_now": trending_now or (trending_movies[:8] + trending_series[:7]),
        "trending_indonesia": trending_country,
        "trending_movies": trending_movies,
        "trending_series": trending_series,
        "netflix_originals": network_originals or recent_series,
        "recent_movies": recent_movies or trending_movies,
        "recent_series": recent_series or trending_series,
        "recent_episodes": recent_episodes,
    }


def _normalize_genres(raw_genres: Any) -> List[Dict[str, str]]:
    out: List[Dict[str, str]] = []
    for g in (raw_genres or []):
        if isinstance(g, dict):
            name = str(g.get("name") or g.get("title") or "").strip()
            slug = str(g.get("slug") or "").strip() or _normalize_idlix_genre_slug(name)
        else:
            name = str(g or "").strip()
            slug = _normalize_idlix_genre_slug(name)
        if name:
            out.append({"id": slug or name, "name": name, "slug": slug or name})
    return out


def _normalize_cinemeta_item(meta: Dict[str, Any], default_type: str = "movie") -> Dict[str, Any]:
    """Maps a Cinemeta catalog/meta object to Odysseus Cinema item schema."""
    imdb_id = str(meta.get("imdb_id") or meta.get("id") or "").strip()
    tmdb_id = meta.get("moviedb_id") or None
    is_series = meta.get("type") == "series" or default_type in ("series", "tv_series")
    ctype = "tv_series" if is_series else "movie"
    year = _extract_year(meta.get("releaseInfo") or meta.get("year") or meta.get("released"))
    poster = meta.get("poster") or (
        f"https://images.metahub.space/poster/medium/{imdb_id}/img" if imdb_id else ""
    )
    rating = meta.get("imdbRating") or ""
    slug = _make_slug(imdb_id, tmdb_id)

    return {
        "id": imdb_id or str(tmdb_id or ""),
        "slug": slug,
        "imdbId": imdb_id or None,
        "tmdbId": tmdb_id,
        "title": meta.get("name") or "Untitled",
        "poster": poster,
        "posterPath": poster,
        "backdrop": meta.get("background") or "",
        "voteAverage": rating,
        "releaseDate": year if not is_series else "",
        "firstAirDate": year if is_series else "",
        "contentType": ctype,
        "quality": "HD",
        "overview": meta.get("description") or "",
        "genres": _normalize_genres(meta.get("genres") or meta.get("genre")),
    }


def _normalize_2embed_item(item: Dict[str, Any], default_type: str = "movie") -> Dict[str, Any]:
    """Maps a 2Embed JSON API item to Odysseus Cinema item schema."""
    tmdb_id = item.get("tmdb_id")
    imdb_id = str(item.get("imdb_id") or "").strip()
    is_series = default_type in ("series", "tv_series") or (
        "name" in item and "title" not in item
    )
    ctype = "tv_series" if is_series else "movie"
    slug = _make_slug(imdb_id, tmdb_id)
    poster = item.get("poster") or ""
    backdrops = item.get("backdrops") or []
    backdrop = backdrops[0] if isinstance(backdrops, list) and backdrops else ""
    rel = (
        item.get("release_date")
        or item.get("first_air_date")
        or _extract_year(item.get("year") or item.get("first_air_year"))
    )

    return {
        "id": str(tmdb_id or imdb_id),
        "slug": slug,
        "imdbId": imdb_id or None,
        "tmdbId": tmdb_id,
        "title": item.get("title") or item.get("name") or "Untitled",
        "poster": poster,
        "posterPath": poster,
        "backdrop": backdrop,
        "voteAverage": item.get("vote_average") or "",
        "releaseDate": str(rel or "") if not is_series else "",
        "firstAirDate": str(rel or "") if is_series else "",
        "contentType": ctype,
        "quality": "HD",
        "overview": item.get("overview") or item.get("plot") or "",
        "genres": _normalize_genres(item.get("genres")),
    }


def _fetch_cinemeta_catalog(
    media_type: str,
    catalog_id: str = "top",
    genre: Optional[str] = None,
    search: Optional[str] = None,
    skip: int = 0,
) -> List[Dict[str, Any]]:
    c_type = "series" if media_type in ("series", "tv_series") else "movie"
    extras: List[str] = []
    if genre:
        extras.append(f"genre={quote(genre, safe='')}")
    if search:
        extras.append(f"search={quote(search, safe='')}")
    if skip > 0:
        extras.append(f"skip={skip}")

    extra_path = f"/{'&'.join(extras)}" if extras else ""
    url = f"{CINEMETA_BASE_URL}/catalog/{c_type}/{catalog_id}{extra_path}.json"
    data = _http_get_json(url, timeout=8.0)
    metas = data.get("metas", []) if isinstance(data, dict) else []
    return [_normalize_cinemeta_item(m, default_type=c_type) for m in metas if isinstance(m, dict)]


def _fetch_2embed_catalog(
    endpoint: str,
    default_type: str = "movie",
    timeout: float = 10.0,
) -> List[Dict[str, Any]]:
    data = _http_get_json(f"{TWOEMBED_API_URL}/{endpoint.lstrip('/')}", timeout=timeout)
    results = data.get("results", []) if isinstance(data, dict) else []
    return [_normalize_2embed_item(r, default_type=default_type) for r in results if isinstance(r, dict)]


def _extract_cinemeta_seasons(meta: Dict[str, Any], slug: str) -> Tuple[List[Dict[str, Any]], Dict[int, List[Dict[str, Any]]]]:
    """Groups Cinemeta `videos` list into sorted season metadata and per-season episode lists."""
    by_season: Dict[int, List[Dict[str, Any]]] = {}
    for v in (meta.get("videos") or []):
        if not isinstance(v, dict):
            continue
        s_num = int(v.get("season") if v.get("season") is not None else 1)
        ep_num = int(v.get("episode") or v.get("number") or 1)
        by_season.setdefault(s_num, []).append({
            "id": str(v.get("id") or f"{slug}:s{s_num}:e{ep_num}"),
            "episodeNumber": ep_num,
            "name": v.get("name") or f"Episode {ep_num}",
            "overview": v.get("overview") or v.get("description") or "",
            "stillPath": v.get("thumbnail") or "",
            "airDate": str(v.get("firstAired") or v.get("released") or "")[:10],
        })

    for eps in by_season.values():
        eps.sort(key=lambda e: e["episodeNumber"])

    regular_nums = sorted(s for s in by_season.keys() if s >= 1)
    ordered_nums = regular_nums if regular_nums else sorted(by_season.keys())
    seasons = [
        {
            "seasonNumber": s_num,
            "name": f"Season {s_num}" if s_num > 0 else "Specials",
            "episodeCount": len(by_season[s_num]),
        }
        for s_num in ordered_nums
    ]
    return seasons, by_season


def _build_recent_episodes(series_items: List[Dict[str, Any]], limit: int = 12) -> List[Dict[str, Any]]:
    """Fetches latest episodes from top trending series concurrently for the Home episode shelf."""
    candidates = [s for s in series_items if s.get("imdbId")][:5]
    if not candidates:
        return []

    def _fetch_latest_ep(series_item: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        imdb_id = series_item["imdbId"]
        raw = _http_get_json(f"{CINEMETA_BASE_URL}/meta/series/{quote(imdb_id, safe='')}.json", timeout=5.0)
        meta = raw.get("meta") if isinstance(raw, dict) else None
        if not isinstance(meta, dict):
            return None
        videos = [
            v for v in (meta.get("videos") or [])
            if isinstance(v, dict) and int(v.get("season") or 0) >= 1
        ]
        if not videos:
            return None
        latest = max(videos, key=lambda v: (int(v.get("season") or 0), int(v.get("episode") or v.get("number") or 0)))
        s_num = int(latest.get("season") or 1)
        ep_num = int(latest.get("episode") or latest.get("number") or 1)
        return {
            "id": str(latest.get("id") or f"{imdb_id}:s{s_num}:e{ep_num}"),
            "name": latest.get("name") or f"Episode {ep_num}",
            "episodeNumber": ep_num,
            "season": {"seasonNumber": s_num},
            "stillPath": latest.get("thumbnail") or series_item.get("posterPath") or "",
            "series": {
                "title": series_item.get("title") or meta.get("name") or "Series",
                "slug": series_item.get("slug") or imdb_id,
                "posterPath": series_item.get("posterPath") or "",
            },
        }

    episodes: List[Dict[str, Any]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as ex:
        futs = [ex.submit(_fetch_latest_ep, s) for s in candidates]
        for fut in futs:
            try:
                ep = fut.result(timeout=6.0)
                if ep:
                    episodes.append(ep)
            except Exception:
                pass
    return episodes[:limit]


def get_home_catalog() -> Dict[str, Any]:
    """Returns home shelves from IDLIX first, falling back to Cinemeta & 2Embed."""
    cache_key = "catalog:home:idlix:v1"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    idlix_home = _fetch_idlix_home_catalog()
    if idlix_home:
        _cache_set(cache_key, idlix_home, ttl_seconds=600)
        return idlix_home

    fallback_key = "catalog:home:curated"
    fallback_cached = _cache_get(fallback_key)
    if fallback_cached is not None:
        return fallback_cached

    cur_year = str(datetime.now().year)

    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as ex:
        f_top_movies = ex.submit(_fetch_cinemeta_catalog, "movie", "top")
        f_top_series = ex.submit(_fetch_cinemeta_catalog, "series", "top")
        f_recent_movies = ex.submit(_fetch_cinemeta_catalog, "movie", "year", cur_year)
        f_featured_series = ex.submit(_fetch_cinemeta_catalog, "series", "imdbRating")
        f_2embed_tv = ex.submit(_fetch_2embed_catalog, "trendingtv?time_window=week&page=1", "series", 5.0)

        top_movies = f_top_movies.result() or []
        top_series = f_top_series.result() or []
        recent_movies = f_recent_movies.result() or []
        featured_series = f_featured_series.result() or []
        trending_tv_2e = f_2embed_tv.result() or []

    if not recent_movies:
        recent_movies = _fetch_cinemeta_catalog("movie", "year", str(datetime.now().year - 1))

    if not top_movies:
        top_movies = _fetch_2embed_catalog("trending?time_window=week&page=1", "movie", 12.0)

    trending_now = top_movies[:20]
    trending_series = trending_tv_2e[:20] if trending_tv_2e else top_series[:20]
    netflix_originals = featured_series[:20] if featured_series else top_series[:20]
    recent_episodes = _build_recent_episodes(top_series or trending_series)

    result = {
        "status": "ok",
        "provider": "Cinemeta + 2Embed",
        "featured": trending_now[:8],
        "trending_now": trending_now,
        "trending_indonesia": trending_series,
        "trending_movies": trending_now,
        "trending_series": trending_series,
        "netflix_originals": netflix_originals,
        "recent_movies": (recent_movies or top_movies)[:20],
        "recent_series": top_series[:20],
        "recent_episodes": recent_episodes,
    }
    if trending_now or trending_series:
        _cache_set(fallback_key, result, ttl_seconds=900)
    return result


def list_catalog(
    media_type: str = "movie",
    page: int = 1,
    limit: int = 24,
    sort: Optional[str] = None,
    genre: Optional[str] = None,
) -> Dict[str, Any]:
    """Fetches paginated movie or TV series catalog from IDLIX (z4.idlixku.com) first, with Cinemeta/2Embed fallback."""
    c_type = "series" if media_type in ("series", "tv_series") else "movie"
    idlix_sort = _map_idlix_sort(sort)
    genre_slug = _normalize_idlix_genre_slug(genre)
    cache_key = f"catalog:list:idlix:v1:{c_type}:{page}:{limit}:{idlix_sort}:{genre_slug}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    # Primary: https://z4.idlixku.com/api/movies & /api/series
    base_ep = "/api/series" if c_type == "series" else "/api/movies"
    params = [f"page={int(page)}", f"limit={int(limit)}", f"sort={quote(idlix_sort, safe='')}"]
    if genre_slug:
        params.append(f"genre={quote(genre_slug, safe='')}")
    raw_idlix = _idlix_get_json(f"{base_ep}?{'&'.join(params)}", timeout=8.0)
    if isinstance(raw_idlix, dict) and isinstance(raw_idlix.get("data"), list) and raw_idlix["data"]:
        norm_items = [
            _normalize_idlix_item(it, default_type=c_type)
            for it in raw_idlix["data"][:limit]
            if isinstance(it, dict)
        ]
        if norm_items:
            result: Dict[str, Any] = {
                "data": norm_items,
                "page": page,
                "limit": limit,
                "provider": "IDLIX",
            }
            if isinstance(raw_idlix.get("pagination"), dict):
                result["pagination"] = raw_idlix["pagination"]
            _cache_set(cache_key, result, ttl_seconds=600)
            return result

    # Fallback: Cinemeta / 2Embed when IDLIX mirror pool is unreachable
    fallback_genre = genre
    if genre_slug == "science-fiction":
        fallback_genre = "Sci-Fi"
    elif genre and genre_slug == genre.lower():
        fallback_genre = genre.replace("-", " ").title()
    offset = (page - 1) * limit
    items = _fetch_cinemeta_catalog(c_type, "top", genre=fallback_genre, skip=offset)
    if not items and page == 1 and not genre:
        ep = "trendingtv?time_window=week&page=1" if c_type == "series" else "trending?time_window=week&page=1"
        items = _fetch_2embed_catalog(ep, default_type=c_type, timeout=12.0)

    sliced = items[:limit]
    result = {"data": sliced, "page": page, "limit": limit, "provider": "Cinemeta + 2Embed"}
    if sliced:
        _cache_set(cache_key, result, ttl_seconds=900)
    return result


def list_genres() -> Dict[str, Any]:
    """Returns live genre list from IDLIX (/api/genres) matching /movie and /series filters."""
    cache_key = "catalog:genres:idlix:v1"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    raw = _idlix_get_json("/api/genres", timeout=7.0)
    rows = raw.get("data") if isinstance(raw, dict) else (raw if isinstance(raw, list) else [])
    parsed: List[Dict[str, Any]] = []
    seen = set()
    for g in (rows or []):
        if not isinstance(g, dict):
            continue
        name = str(g.get("name") or "").strip()
        slug = str(g.get("slug") or "").strip().lower() or _normalize_idlix_genre_slug(name)
        if not name or not slug or slug in seen:
            continue
        seen.add(slug)
        parsed.append({
            "id": slug,
            "name": name,
            "slug": slug,
            "tmdbId": g.get("tmdbId"),
        })

    if parsed:
        result = {"data": parsed, "provider": "IDLIX"}
        _cache_set(cache_key, result, ttl_seconds=21600)
        return result

    return {
        "data": [
            {"id": g["slug"], "name": g["name"], "slug": g["slug"], "tmdbId": g["tmdbId"]}
            for g in IDLIX_DEFAULT_GENRES
        ],
        "provider": "IDLIX (default)",
    }


def _search_sort_key(item: Dict[str, Any], query: str) -> Tuple[int, int, str]:
    """Keeps keyword-matching titles first, then sorts strictly by newest release date."""
    q_norm = _normalize_match_text(query)
    title_norm = _normalize_match_text(item.get("title"))
    q_tokens = q_norm.split()
    matched = bool(q_norm) and (q_norm in title_norm or all(tok in title_norm for tok in q_tokens))
    tier = 0 if matched else 1
    rel_int = _extract_release_int(item.get("releaseDate") or item.get("firstAirDate"))
    return (tier, -rel_int, title_norm)


def search_catalog(query: str) -> Dict[str, Any]:
    """Searches movies and TV series concurrently via Cinemeta & 2Embed, sorted newest release first."""
    q = (query or "").strip()
    if not q:
        return {"results": []}

    cache_key = f"catalog:search:v3:{q.lower()}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as ex:
        f_cm_m = ex.submit(_fetch_cinemeta_catalog, "movie", "top", None, q)
        f_cm_s = ex.submit(_fetch_cinemeta_catalog, "series", "top", None, q)
        f_2e_m = ex.submit(_fetch_2embed_catalog, f"search?q={quote(q)}&page=1", "movie", 6.0)
        f_2e_s = ex.submit(_fetch_2embed_catalog, f"searchtv?q={quote(q)}&page=1", "series", 6.0)

        merged = (
            (f_cm_m.result() or [])
            + (f_cm_s.result() or [])
            + (f_2e_m.result() or [])
            + (f_2e_s.result() or [])
        )

    by_key: Dict[str, Dict[str, Any]] = {}
    deduped: List[Dict[str, Any]] = []
    for item in merged:
        year = _extract_year(item.get("releaseDate") or item.get("firstAirDate"))
        key = (
            str(item.get("imdbId") or "").strip()
            or (f"tmdb:{item['tmdbId']}" if item.get("tmdbId") else "")
            or f"{str(item.get('title') or '').strip().lower()}:{year}:{item.get('contentType')}"
        )
        existing = by_key.get(key)
        if existing is not None:
            if not existing.get("tmdbId") and item.get("tmdbId"):
                existing["tmdbId"] = item["tmdbId"]
            if not existing.get("poster") and item.get("poster"):
                existing["poster"] = item["poster"]
                existing["posterPath"] = item["posterPath"]
            # Prefer full YYYY-MM-DD date over bare 4-digit year when merging duplicate records
            for date_field in ("releaseDate", "firstAirDate"):
                cur_val = str(existing.get(date_field) or "")
                new_val = str(item.get(date_field) or "")
                if len(new_val) > len(cur_val):
                    existing[date_field] = new_val
            continue
        by_key[key] = item
        deduped.append(item)

    deduped.sort(key=lambda it: _search_sort_key(it, q))

    result = {"results": deduped}
    if deduped:
        _cache_set(cache_key, result, ttl_seconds=600)
    return result


def _fetch_2embed_detail(media_type: str, id_kind: str, id_val: str) -> Optional[Dict[str, Any]]:
    endpoint_base = "tv" if media_type in ("series", "tv_series") else "movie"
    param = "imdb_id" if id_kind == "imdb" else "tmdb_id"
    data = _http_get_json(f"{TWOEMBED_API_URL}/{endpoint_base}?{param}={quote(id_val, safe='')}", timeout=10.0)
    if not isinstance(data, dict) or ("tmdb_id" not in data and "imdb_id" not in data):
        return None
    return data


def get_movie_detail(slug: str) -> Dict[str, Any]:
    """Fetches detailed movie metadata including TMDB & IMDb IDs."""
    cache_key = f"catalog:movie_detail:{slug}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    id_kind, id_val = _parse_identifier(slug)
    result: Optional[Dict[str, Any]] = None

    if id_kind == "slug":
        raw_idlix = _idlix_get_json(f"/api/movies/{quote(id_val, safe='')}", timeout=7.0)
        if isinstance(raw_idlix, dict) and (raw_idlix.get("id") or raw_idlix.get("slug")):
            result = _normalize_idlix_item(raw_idlix, default_type="movie")

    if result is None and id_kind == "imdb":
        raw = _http_get_json(f"{CINEMETA_BASE_URL}/meta/movie/{quote(id_val, safe='')}.json", timeout=8.0)
        meta = raw.get("meta") if isinstance(raw, dict) else None
        if isinstance(meta, dict):
            result = _normalize_cinemeta_item(meta, default_type="movie")
            runtime_raw = str(meta.get("runtime") or "")
            digits = "".join(ch for ch in runtime_raw if ch.isdigit())
            if digits:
                result["runtime"] = int(digits)

    if result is None or not result.get("tmdbId"):
        fallback = _fetch_2embed_detail("movie", id_kind if id_kind in ("imdb", "tmdb") else "tmdb", id_val)
        if fallback:
            norm = _normalize_2embed_item(fallback, default_type="movie")
            if fallback.get("runtime"):
                norm["runtime"] = fallback["runtime"]
            if result:
                result["tmdbId"] = result.get("tmdbId") or norm.get("tmdbId")
                result["imdbId"] = result.get("imdbId") or norm.get("imdbId")
            else:
                result = norm

    if not result:
        return {"error": f"Movie '{slug}' tidak ditemukan", "status": 404}

    _cache_set(cache_key, result, ttl_seconds=1800)
    return result


def get_series_detail(slug: str) -> Dict[str, Any]:
    """Fetches TV series metadata, season list, and initial season episodes."""
    cache_key = f"catalog:series_detail:{slug}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    id_kind, id_val = _parse_identifier(slug)
    result: Optional[Dict[str, Any]] = None

    if id_kind == "slug":
        raw_idlix = _idlix_get_json(f"/api/series/{quote(id_val, safe='')}", timeout=7.0)
        if isinstance(raw_idlix, dict) and (raw_idlix.get("id") or raw_idlix.get("slug")):
            result = _normalize_idlix_item(raw_idlix, default_type="series")
            raw_seasons = [
                {
                    "seasonNumber": int(s.get("seasonNumber") if s.get("seasonNumber") is not None else 1),
                    "name": s.get("name") or f"Season {s.get('seasonNumber')}",
                    "episodeCount": int(s.get("episodeCount") or 0),
                }
                for s in (raw_idlix.get("seasons") or [])
                if isinstance(s, dict)
            ]
            regular = sorted((s for s in raw_seasons if s["seasonNumber"] >= 1), key=lambda x: x["seasonNumber"])
            ordered = regular if regular else sorted(raw_seasons, key=lambda x: x["seasonNumber"])
            result["seasons"] = ordered
            result["numberOfSeasons"] = len(ordered) or result.get("numberOfSeasons") or 1
            def_season = raw_idlix.get("defaultSeason")
            if isinstance(def_season, dict):
                s_num = int(def_season.get("seasonNumber") or 1)
                eps = [
                    {
                        "id": str(ep.get("id") or f"{slug}:s{s_num}:e{ep.get('episodeNumber') or 1}"),
                        "episodeNumber": int(ep.get("episodeNumber") or 1),
                        "name": ep.get("name") or f"Episode {ep.get('episodeNumber') or 1}",
                        "overview": ep.get("overview") or "",
                        "stillPath": _idlix_img_url(ep.get("stillPath"), "w500"),
                        "airDate": str(ep.get("airDate") or "")[:10],
                    }
                    for ep in (def_season.get("episodes") or [])
                    if isinstance(ep, dict)
                ]
                result["defaultSeason"] = {
                    "seasonNumber": s_num,
                    "name": def_season.get("name") or f"Season {s_num}",
                    "episodes": eps,
                }
                if eps:
                    _cache_set(
                        f"catalog:season:{slug}:{s_num}",
                        {"season": result["defaultSeason"], "episodes": eps},
                        ttl_seconds=1800,
                    )

    if result is None and id_kind == "imdb":
        raw = _http_get_json(f"{CINEMETA_BASE_URL}/meta/series/{quote(id_val, safe='')}.json", timeout=8.0)
        meta = raw.get("meta") if isinstance(raw, dict) else None
        if isinstance(meta, dict):
            result = _normalize_cinemeta_item(meta, default_type="series")
            seasons, by_season = _extract_cinemeta_seasons(meta, slug)
            result["seasons"] = seasons
            result["numberOfSeasons"] = len(seasons)
            if seasons:
                first_s = seasons[0]["seasonNumber"]
                result["defaultSeason"] = {
                    "seasonNumber": first_s,
                    "name": seasons[0]["name"],
                    "episodes": by_season.get(first_s, []),
                }
            for s_num, eps in by_season.items():
                _cache_set(
                    f"catalog:season:{slug}:{s_num}",
                    {"season": {"seasonNumber": s_num, "name": f"Season {s_num}", "episodes": eps}, "episodes": eps},
                    ttl_seconds=1800,
                )

    if result is None or not result.get("tmdbId"):
        fallback = _fetch_2embed_detail("series", id_kind if id_kind in ("imdb", "tmdb") else "tmdb", id_val)
        if fallback:
            norm = _normalize_2embed_item(fallback, default_type="series")
            raw_seasons = [
                {
                    "seasonNumber": int(s.get("season_number") or 0),
                    "name": s.get("name") or f"Season {s.get('season_number')}",
                    "episodeCount": int(s.get("episode_count") or 0),
                }
                for s in (fallback.get("seasons") or [])
                if isinstance(s, dict)
            ]
            regular = [s for s in raw_seasons if s["seasonNumber"] >= 1]
            ordered = regular if regular else raw_seasons
            if result:
                result["tmdbId"] = result.get("tmdbId") or norm.get("tmdbId")
                result["imdbId"] = result.get("imdbId") or norm.get("imdbId")
                if not result.get("seasons") and ordered:
                    result["seasons"] = ordered
                    result["numberOfSeasons"] = len(ordered)
            else:
                norm["seasons"] = ordered
                norm["numberOfSeasons"] = len(ordered)
                result = norm

    if not result:
        return {"error": f"Series '{slug}' tidak ditemukan", "status": 404}

    _cache_set(cache_key, result, ttl_seconds=1800)
    return result


def get_season_detail(slug: str, season: int) -> Dict[str, Any]:
    """Fetches episodes for a given series season."""
    cache_key = f"catalog:season:{slug}:{season}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    id_kind, id_val = _parse_identifier(slug)
    if id_kind == "slug":
        raw_season = _idlix_get_json(
            f"/api/series/{quote(id_val, safe='')}/season/{int(season)}",
            timeout=7.0,
        )
        if isinstance(raw_season, dict):
            s_obj = raw_season.get("season") if isinstance(raw_season.get("season"), dict) else raw_season
            eps = [
                {
                    "id": str(ep.get("id") or f"{slug}:s{season}:e{ep.get('episodeNumber') or 1}"),
                    "episodeNumber": int(ep.get("episodeNumber") or 1),
                    "name": ep.get("name") or f"Episode {ep.get('episodeNumber') or 1}",
                    "overview": ep.get("overview") or "",
                    "stillPath": _idlix_img_url(ep.get("stillPath"), "w500"),
                    "airDate": str(ep.get("airDate") or "")[:10],
                }
                for ep in (s_obj.get("episodes") or [])
                if isinstance(ep, dict)
            ]
            if eps:
                result = {
                    "season": {
                        "seasonNumber": season,
                        "name": s_obj.get("name") or f"Season {season}",
                        "episodes": eps,
                    },
                    "episodes": eps,
                }
                _cache_set(cache_key, result, ttl_seconds=1800)
                return result

    series_detail = get_series_detail(slug)
    cached_after = _cache_get(cache_key)
    if cached_after is not None:
        return cached_after

    tmdb_id = series_detail.get("tmdbId") if isinstance(series_detail, dict) else None
    id_kind, id_val = _parse_identifier(slug)
    query_param = f"tmdb_id={quote(str(tmdb_id), safe='')}" if tmdb_id else (
        f"imdb_id={quote(id_val, safe='')}" if id_kind == "imdb" else f"tmdb_id={quote(id_val, safe='')}"
    )

    data = _http_get_json(f"{TWOEMBED_API_URL}/season?{query_param}&season={season}", timeout=10.0)
    episodes: List[Dict[str, Any]] = []
    if isinstance(data, dict):
        for ep in (data.get("episodes") or []):
            if not isinstance(ep, dict):
                continue
            ep_num = int(ep.get("episode_number") or 1)
            episodes.append({
                "id": f"{slug}:s{season}:e{ep_num}",
                "episodeNumber": ep_num,
                "name": ep.get("name") or f"Episode {ep_num}",
                "overview": ep.get("overview") or "",
                "stillPath": ep.get("still") or "",
                "airDate": str(ep.get("air_date") or "")[:10],
            })

    result = {
        "season": {
            "seasonNumber": season,
            "name": f"Season {season}",
            "episodes": episodes,
        },
        "episodes": episodes,
    }
    if episodes:
        _cache_set(cache_key, result, ttl_seconds=1800)
    return result


def get_episode_detail(slug: str, season: int, episode: int) -> Dict[str, Any]:
    """Fetches metadata for a specific series episode."""
    series = get_series_detail(slug)
    season_data = get_season_detail(slug, season)
    eps = season_data.get("episodes", [])
    ep_obj = next((e for e in eps if int(e.get("episodeNumber") or 0) == int(episode)), None)
    return {
        "series": series if "error" not in series else {},
        "episode": ep_obj or {"episodeNumber": episode, "name": f"Episode {episode}"},
    }


def resolve_content_metadata(
    content_type: str,
    identifier: str,
    season: int = 1,
    episode: int = 1,
) -> Dict[str, Any]:
    """Resolves TMDB ID, IMDb ID, and title for playback resolution."""
    if content_type in ("tv_series", "episode"):
        ep_data = get_episode_detail(identifier, season, episode)
        series_info = ep_data.get("series") or {}
        if series_info:
            return {
                "tmdbId": series_info.get("tmdbId"),
                "imdbId": series_info.get("imdbId"),
                "title": f"{series_info.get('title', 'Series')} - S{season}:E{episode}",
            }
        return {}

    movie_detail = get_movie_detail(identifier)
    if movie_detail and "error" not in movie_detail:
        return {
            "tmdbId": movie_detail.get("tmdbId"),
            "imdbId": movie_detail.get("imdbId"),
            "title": movie_detail.get("title"),
        }
    return {}
