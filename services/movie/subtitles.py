"""Unified Subtitle Search & Download Engine for Movies & TV Series.

Menggabungkan 3 penyedia subtitle terkemuka dunia untuk Film dan Serial TV:
  1. OpenSubtitles (Public Stremio v3 API & REST) - Tanpa API Key, jutaan rilis resmi
  2. SubDL API (api.subdl.com) - Database pengganti Subscene dengan koleksi lokal terlengkap
  3. Subsource API (api.subsource.net) - Rilis bioskop terbaru dengan ekstraksi ZIP in-memory

Dilengkapi fitur pembersihan watermark/iklan, auto-detect encoding, dan normalisasi WebVTT.
"""
import io
import json
import logging
import os
import re
import time
import urllib.parse
import zipfile
from typing import Dict, List, Optional, Tuple
import httpx

from services.anime.config import HI_UA
from services.anime.translate import parse_vtt, clean_ass_tags

logger = logging.getLogger(__name__)

SUBSOURCE_API_KEY = os.getenv(
    "SUBSOURCE_API_KEY",
    "sk_30dca8ca2d92943892b5cebc39715c526d863abee0de62834aa96259f1a5129a",
)
SUBDL_API_KEY = os.getenv(
    "SUBDL_API_KEY",
    "subdl_WawhqGBj8WK6UKmkkX6FvmwBTZ77k4FT8dQE1LvFuPo",
)

_SEARCH_CACHE: Dict[str, Tuple[List[dict], float]] = {}
_TEXT_CACHE: Dict[str, Tuple[str, float]] = {}
_IMDB_CACHE: Dict[str, str] = {}

# Watermark / Iklan OpenSubtitles & Subscene yang wajib dihilangkan
_AD_PATTERNS = [
    re.compile(r"iklankan\s+produk\s+atau\s+merek\s+dagang", re.I),
    re.compile(r"advertise\s+your\s+product\s+or\s+brand", re.I),
    re.compile(r"support\s+us\s+and\s+become\s+vip\s+member", re.I),
    re.compile(r"become\s+vip\s+member\s+to\s+remove\s+all\s+ads", re.I),
    re.compile(r"opensubtitles\.(?:org|com)", re.I),
    re.compile(r"osdb\.link", re.I),
    re.compile(r"subdl\.com", re.I),
    re.compile(r"subsource\.net", re.I),
    re.compile(r"americascardroom", re.I),
    re.compile(r"subtitles?\s+downloaded\s+from\s+opensubtitles", re.I),
]


def is_subtitle_ad_text(text: str) -> bool:
    """True jika baris teks cue adalah iklan atau watermark web subtitle."""
    if not text:
        return False
    cl = text.strip()
    return any(p.search(cl) for p in _AD_PATTERNS)


def strip_subtitle_ads(cues: list) -> list:
    """Bersihkan daftar cue dari iklan, karakter format tak terlihat (bidi), dan watermark."""
    if not cues:
        return []
    cleaned = []
    for c in cues:
        txt = (c.get("text") or "").strip()
        txt = re.sub(r"[\u200b-\u200f\u202a-\u202e\ufeff]", "", txt).strip()
        if not txt or is_subtitle_ad_text(txt):
            continue
        lines = [ln.strip() for ln in txt.split("\n") if ln.strip() and not is_subtitle_ad_text(ln)]
        if not lines:
            continue
        cleaned.append({
            "start": float(c["start"]),
            "end": float(c["end"]),
            "text": "\n".join(lines),
        })
    return cleaned


def resolve_imdb_id_from_title(title: str, is_series: bool = False) -> str:
    """Cari IMDb ID dari judul film/serial via Cinemeta v3 API."""
    clean_t = re.sub(r"\b(?:season\s*\d+|part\s*\d+|s\d+)\b", "", title or "", flags=re.I).strip(" -:")
    if not clean_t:
        return ""

    cache_key = f"{clean_t.lower()}|{'tv' if is_series else 'movie'}"
    if cache_key in _IMDB_CACHE:
        return _IMDB_CACHE[cache_key]

    try:
        q_enc = urllib.parse.quote(clean_t.lower())
        cat_type = "series" if is_series else "movie"
        url = f"https://v3-cinemeta.strem.io/catalog/{cat_type}/top/search={q_enc}.json"
        with httpx.Client(timeout=4.0) as client:
            r = client.get(url, headers={"User-Agent": HI_UA})
            if r.status_code == 200:
                metas = r.json().get("metas", [])
                if metas and metas[0].get("imdb_id"):
                    imdb_id = metas[0]["imdb_id"]
                    _IMDB_CACHE[cache_key] = imdb_id
                    return imdb_id
    except Exception as e:
        logger.warning(f"[Subtitles] Cinemeta IMDb lookup failed for {title}: {e}")

    return ""


# ─────────────────────────────────────────────────────────────────────────────
# 1. OpenSubtitles Provider (Stremio v3 API)
# ─────────────────────────────────────────────────────────────────────────────

def search_opensubtitles(
    title: str,
    imdb_id: str = "",
    season: int = 0,
    episode: int = 0,
    lang: str = "id"
) -> List[dict]:
    """Cari subtitle dari OpenSubtitles Public API (Stremio v3)."""
    target_imdb = (imdb_id or "").strip()
    is_series = bool(season > 0 or episode > 0)
    if not target_imdb:
        target_imdb = resolve_imdb_id_from_title(title, is_series=is_series)

    if not target_imdb:
        return []

    results = []
    target_lang = (lang or "id").lower()

    try:
        if is_series:
            s_num = max(1, int(season or 1))
            e_num = max(1, int(episode or 1))
            api_url = f"https://opensubtitles-v3.strem.io/subtitles/series/{target_imdb}:{s_num}:{e_num}.json"
        else:
            api_url = f"https://opensubtitles-v3.strem.io/subtitles/movie/{target_imdb}.json"

        with httpx.Client(timeout=4.5) as client:
            r = client.get(api_url, headers={"User-Agent": HI_UA})
            data = r.json().get("subtitles", []) if r.status_code == 200 else []
            # Fallback jika target_imdb awal (misal dari context lama) tidak menghasilkan subtitle
            if not data and imdb_id and title:
                alt_imdb = resolve_imdb_id_from_title(title, is_series=is_series)
                if alt_imdb and alt_imdb != target_imdb:
                    alt_url = f"https://opensubtitles-v3.strem.io/subtitles/series/{alt_imdb}:{s_num}:{e_num}.json" if is_series else f"https://opensubtitles-v3.strem.io/subtitles/movie/{alt_imdb}.json"
                    r_alt = client.get(alt_url, headers={"User-Agent": HI_UA})
                    if r_alt.status_code == 200:
                        data = r_alt.json().get("subtitles", [])
                        target_imdb = alt_imdb

        for it in data:
            raw_l = (it.get("lang") or "").lower()
            is_target = raw_l in ("id", "ind", "indonesian") if target_lang in ("id", "ind") else (raw_l == target_lang)
            is_eng = raw_l in ("en", "eng", "english")
            if not is_target and not is_eng:
                continue

            dl_url = (it.get("url") or "").strip()
            m_fid = re.search(r"/file/(\d+)", dl_url)
            fid = m_fid.group(1) if m_fid else str(it.get("id") or "")
            fname = it.get("subtitleFileName") or it.get("movieReleaseName") or f"OpenSubtitles_{target_imdb}_{fid}.srt"
            downloads = int(it.get("g") or 0)

            score = 150 if is_target else 90
            score += min(downloads // 50, 20)

            results.append({
                "id": f"os_{fid}",
                "file_id": fid,
                "filename": fname,
                "lang": "id" if is_target else "en",
                "lang_label": "Indonesia" if is_target else "English",
                "author": "OpenSubtitles",
                "source": "OpenSubtitles",
                "url": dl_url,
                "backup_url": f"https://dl.opensubtitles.org/en/download/subencoding-utf8/file/{fid}" if fid.isdigit() else dl_url,
                "downloads": downloads,
                "rating": 5.0,
                "score": score,
            })
    except Exception as e:
        logger.warning(f"[Subtitles] OpenSubtitles search error for {title}: {e}")

    results.sort(key=lambda x: (1 if x["lang"] == target_lang else 0, x["score"]), reverse=True)
    return results


# ─────────────────────────────────────────────────────────────────────────────
# 2. SubDL API Provider (api.subdl.com)
# ─────────────────────────────────────────────────────────────────────────────

def search_subdl(
    title: str,
    imdb_id: str = "",
    season: int = 0,
    episode: int = 0,
    lang: str = "id"
) -> List[dict]:
    """Cari subtitle dari SubDL API resmi."""
    if not SUBDL_API_KEY:
        return []

    clean_t = re.sub(r"\b(?:season\s*\d+|part\s*\d+|s\d+)\b", "", title or "", flags=re.I).strip(" -:")
    is_series = bool(season > 0 or episode > 0)
    target_lang = (lang or "id").lower()

    params = {
        "api_key": SUBDL_API_KEY,
        "languages": "ID,EN" if target_lang == "id" else target_lang.upper(),
        "type": "tv" if is_series else "movie",
    }
    if imdb_id and imdb_id.startswith("tt"):
        params["imdb_id"] = imdb_id
    elif clean_t:
        params["film_name"] = clean_t
    else:
        return []

    if is_series:
        params["season_number"] = max(1, int(season or 1))
        if episode:
            params["episode_number"] = int(episode)

    results = []
    try:
        with httpx.Client(timeout=6.0) as client:
            r = client.get("https://api.subdl.com/api/v1/subtitles", params=params, headers={"User-Agent": HI_UA})
            if r.status_code != 200:
                return []
            data = r.json()
            if not data.get("status"):
                return []
            items = data.get("subtitles", [])

        for idx, it in enumerate(items[:30]):
            sub_url = it.get("url")
            if not sub_url:
                continue

            full_dl = f"https://dl.subdl.com{sub_url}" if sub_url.startswith("/") else sub_url
            fname = it.get("name") or it.get("release_name") or f"SubDL_{idx}.srt"
            raw_l = (it.get("language") or it.get("lang") or "").lower()
            is_target = (raw_l in ("id", "ind", "indonesia", "indonesian"))
            is_eng = (raw_l in ("en", "eng", "english"))

            author = it.get("author") or "SubDL"
            score = 160 if is_target else 95
            if any(k in author.lower() for k in ("lebah ganteng", "pein akatsuki", "subdl ai", "retail")):
                score += 15

            results.append({
                "id": f"subdl_{idx}_{abs(hash(sub_url)) % 1000000}",
                "file_id": sub_url,
                "filename": fname,
                "lang": "id" if is_target else "en",
                "lang_label": "Indonesia" if is_target else "English",
                "author": author,
                "source": "SubDL",
                "url": full_dl,
                "backup_url": "",
                "downloads": 0,
                "rating": 5.0,
                "score": score,
            })
    except Exception as e:
        logger.warning(f"[Subtitles] SubDL search error for {title}: {e}")

    # Fallback ke film_name jika pencarian dengan IMDb ID kosong
    if not results and params.get("imdb_id") and clean_t:
        try:
            fb_params = dict(params)
            fb_params.pop("imdb_id", None)
            fb_params["film_name"] = clean_t
            with httpx.Client(timeout=6.0) as client:
                r = client.get("https://api.subdl.com/api/v1/subtitles", params=fb_params, headers={"User-Agent": HI_UA})
                if r.status_code == 200 and r.json().get("status"):
                    for idx, it in enumerate(r.json().get("subtitles", [])[:30]):
                        sub_url = it.get("url")
                        if not sub_url:
                            continue
                        full_dl = f"https://dl.subdl.com{sub_url}" if sub_url.startswith("/") else sub_url
                        fname = it.get("name") or it.get("release_name") or f"SubDL_{idx}.srt"
                        raw_l = (it.get("language") or it.get("lang") or "").lower()
                        is_target = (raw_l in ("id", "ind", "indonesia", "indonesian"))
                        is_eng = (raw_l in ("en", "eng", "english"))
                        author = it.get("author") or "SubDL"
                        score = 160 if is_target else 95
                        if any(k in author.lower() for k in ("lebah ganteng", "pein akatsuki", "subdl ai", "retail")):
                            score += 15
                        results.append({
                            "id": f"subdl_fb_{idx}_{abs(hash(sub_url)) % 1000000}",
                            "file_id": sub_url,
                            "filename": fname,
                            "lang": "id" if is_target else "en",
                            "lang_label": "Indonesia" if is_target else "English",
                            "author": author,
                            "source": "SubDL",
                            "url": full_dl,
                            "backup_url": "",
                            "downloads": 0,
                            "rating": 5.0,
                            "score": score,
                        })
        except Exception as fb_err:
            logger.debug(f"[Subtitles] SubDL fallback failed: {fb_err}")

    results.sort(key=lambda x: (1 if x["lang"] == target_lang else 0, x["score"]), reverse=True)
    return results


# ─────────────────────────────────────────────────────────────────────────────
# 3. Subsource API Provider (api.subsource.net)
# ─────────────────────────────────────────────────────────────────────────────

def search_subsource(
    title: str,
    imdb_id: str = "",
    season: int = 0,
    episode: int = 0,
    lang: str = "id"
) -> List[dict]:
    """Cari subtitle dari Subsource REST API resmi."""
    if not SUBSOURCE_API_KEY:
        return []

    clean_t = re.sub(r"\b(?:season\s*\d+|part\s*\d+|s\d+)\b", "", title or "", flags=re.I).strip(" -:")
    is_series = bool(season > 0 or episode > 0)
    target_lang = "indonesian" if (lang or "id").lower() in ("id", "ind", "indonesian") else "english"

    headers = {
        "X-API-Key": SUBSOURCE_API_KEY,
        "User-Agent": HI_UA,
        "Accept": "application/json",
    }

    results = []
    try:
        # Langkah 1: Cari Movie ID di Subsource (utamakan pencarian IMDb ID jika ada)
        search_params = {"searchType": "imdb", "imdb": imdb_id} if imdb_id and imdb_id.startswith("tt") else {"searchType": "text", "q": clean_t}
        with httpx.Client(timeout=6.0) as client:
            r = client.get("https://api.subsource.net/api/v1/movies/search", params=search_params, headers=headers)
            s_data = r.json().get("data", []) if r.status_code == 200 else []
            # Fallback ke text search jika pencarian IMDb tidak membuahkan hasil
            if not s_data and search_params.get("searchType") == "imdb" and clean_t:
                r = client.get("https://api.subsource.net/api/v1/movies/search", params={"searchType": "text", "q": clean_t}, headers=headers)
                if r.status_code == 200:
                    s_data = r.json().get("data", [])

            if not s_data:
                return []

            # Pilih entri yang paling cocok berdasarkan season jika konten adalah TV series
            chosen_movie = None
            if is_series:
                target_season = max(1, int(season or 1))
                for m in s_data:
                    m_season = m.get("season")
                    if m_season is not None and int(m_season) == target_season:
                        chosen_movie = m
                        break
                if not chosen_movie:
                    chosen_movie = next((m for m in s_data if m.get("type") == "tvseries"), s_data[0])
            else:
                chosen_movie = next((m for m in s_data if m.get("type") == "movie"), s_data[0])

            movie_id = chosen_movie.get("movieId")
            if not movie_id:
                return []

            # Langkah 2: Ambil daftar subtitle untuk Movie ID tersebut
            r_subs = client.get(
                "https://api.subsource.net/api/v1/subtitles",
                params={"movieId": movie_id, "language": target_lang},
                headers=headers,
            )
            if r_subs.status_code != 200:
                return []

            subs_data = r_subs.json().get("data", [])

        ep_target = int(episode) if episode else 0
        for s in subs_data:
            sub_id = s.get("subtitleId")
            if not sub_id:
                continue

            rel_info_list = s.get("releaseInfo") or []
            rel_name = rel_info_list[0] if rel_info_list else f"{title}.srt"

            # Jika serial TV dan nomor episode spesifik dicari, periksa apakah sesuai
            if is_series and ep_target > 0:
                rel_low = rel_name.lower()
                ep_pats = [
                    rf"\bs0*{season}e0*{ep_target}\b",
                    rf"\bep(?:isode)?[\s._-]*0*{ep_target}\b",
                    rf"[\s._\[\(-]0*{ep_target}[\s._\]\)-]",
                ]
                # Jika subtitle spesifik satu episode dan bukan episode yang dicari, lewati
                if bool(re.search(r"\be\d+\b", rel_low)) and not any(re.search(p, rel_low) for p in ep_pats):
                    continue

            uploader_obj = (s.get("contributors") or [{}])[0]
            author = uploader_obj.get("displayname") or "Subsource"
            downloads = int(s.get("downloads") or 0)
            good_rating = int((s.get("rating") or {}).get("good") or 0)

            score = 165 + min(downloads // 50, 25) + min(good_rating * 2, 10)
            dl_url = f"https://api.subsource.net/api/v1/subtitles/{sub_id}/download"

            results.append({
                "id": f"subsource_{sub_id}",
                "file_id": str(sub_id),
                "filename": rel_name,
                "lang": "id" if target_lang == "indonesian" else "en",
                "lang_label": "Indonesia" if target_lang == "indonesian" else "English",
                "author": author,
                "source": "Subsource",
                "url": dl_url,
                "backup_url": "",
                "downloads": downloads,
                "rating": good_rating,
                "score": score,
            })
    except Exception as e:
        logger.warning(f"[Subtitles] Subsource search error for {title}: {e}")

    results.sort(key=lambda x: x["score"], reverse=True)
    return results


# ─────────────────────────────────────────────────────────────────────────────
# 4. Aggregator & Parallel Multi-Provider Search
# ─────────────────────────────────────────────────────────────────────────────

def search_all_movie_subtitles(
    title: str,
    imdb_id: str = "",
    tmdb_id: str = "",
    season: int = 0,
    episode: int = 0,
    lang: str = "id",
    provider: str = "all",
) -> List[dict]:
    """Cari subtitle dari semua sumber secara paralel sesuai pilihan pengguna."""
    clean_title = (title or "").strip()
    target_provider = (provider or "all").lower().strip()
    cache_key = f"{clean_title.lower()}|{imdb_id}|{season}|{episode}|{lang}|{target_provider}"

    cached = _SEARCH_CACHE.get(cache_key)
    if cached and (time.time() - cached[1] < 600):
        return cached[0]

    from concurrent.futures import ThreadPoolExecutor

    tasks = {}
    with ThreadPoolExecutor(max_workers=4) as executor:
        if target_provider in ("all", "opensubtitles"):
            tasks["OpenSubtitles"] = executor.submit(
                search_opensubtitles, clean_title, imdb_id, season, episode, lang
            )
        if target_provider in ("all", "subdl"):
            tasks["SubDL"] = executor.submit(
                search_subdl, clean_title, imdb_id, season, episode, lang
            )
        if target_provider in ("all", "subsource"):
            tasks["Subsource"] = executor.submit(
                search_subsource, clean_title, imdb_id, season, episode, lang
            )

    combined = []
    seen_keys = set()

    for prov_name, future in tasks.items():
        try:
            items = future.result(timeout=8.0) or []
            for it in items:
                dedup_key = f"{it.get('source')}:{it.get('filename')}"
                if dedup_key in seen_keys:
                    continue
                seen_keys.add(dedup_key)
                combined.append(it)
        except Exception as ex:
            logger.warning(f"[Subtitles] Provider {prov_name} task failed: {ex}")

    target_lang = (lang or "id").lower()
    combined.sort(
        key=lambda x: (
            1 if x["lang"] == target_lang else 0,
            x["score"],
            x["downloads"],
        ),
        reverse=True,
    )

    if combined:
        _SEARCH_CACHE[cache_key] = (combined, time.time())

    return combined


# ─────────────────────────────────────────────────────────────────────────────
# 5. Universal Subtitle Downloader & Decompressor (ZIP in-memory + Plain Text)
# ─────────────────────────────────────────────────────────────────────────────

def _decode_subtitle_bytes(raw_bytes: bytes) -> str:
    """Dekode bytes file subtitle dengan auto-detect encoding (UTF-8, UTF-16, cp1252, latin-1)."""
    if not raw_bytes:
        return ""

    # Hapus BOM UTF-8
    if raw_bytes.startswith(b"\xef\xbb\xbf"):
        return raw_bytes[3:].decode("utf-8", errors="replace")

    # Deteksi UTF-16 LE / BE
    if raw_bytes.startswith(b"\xff\xfe"):
        return raw_bytes[2:].decode("utf-16-le", errors="replace")
    if raw_bytes.startswith(b"\xfe\xff"):
        return raw_bytes[2:].decode("utf-16-be", errors="replace")

    for enc in ("utf-8", "cp1252", "iso-8859-1", "latin-1"):
        try:
            return raw_bytes.decode(enc)
        except UnicodeDecodeError:
            continue

    return raw_bytes.decode("utf-8", errors="replace")


def download_movie_subtitle_text(
    source: str,
    file_id: str = "",
    url: str = "",
    backup_url: str = "",
) -> str:
    """Unduh file subtitle dari OpenSubtitles, Subsource, atau SubDL, ekstrak jika ZIP, dan kembalikan teks utuh."""
    src = (source or "").lower().strip()
    cache_key = f"{src}|{file_id}|{url}"

    if cache_key in _TEXT_CACHE:
        txt, ts = _TEXT_CACHE[cache_key]
        if time.time() - ts < 3600:
            return txt

    raw_content = b""

    # 1. Subsource: Memerlukan header X-API-Key
    if "subsource" in src:
        target_url = url or f"https://api.subsource.net/api/v1/subtitles/{file_id}/download"
        headers = {"X-API-Key": SUBSOURCE_API_KEY, "User-Agent": HI_UA}
        with httpx.Client(timeout=15.0) as client:
            r = client.get(target_url, headers=headers)
            if r.status_code == 200:
                raw_content = r.content

    # 2. SubDL: Mengunduh file zip dari dl.subdl.com
    elif "subdl" in src:
        target_url = url
        if not target_url.startswith("http"):
            target_url = f"https://dl.subdl.com{target_url}"
        with httpx.Client(timeout=15.0) as client:
            r = client.get(target_url, headers={"User-Agent": HI_UA})
            if r.status_code == 200:
                raw_content = r.content

    # 3. AnimeTosho
    elif "animetosho" in src or "tosho" in src:
        try:
            from services.anime.animetosho import download_animetosho_sub_text
            txt = download_animetosho_sub_text(url=url, file_id=file_id)
            if txt:
                _TEXT_CACHE[cache_key] = (txt, time.time())
                return txt
        except Exception as e:
            logger.warning(f"[Subtitles] AnimeTosho download failed: {e}")
            return ""

    # 4. OpenSubtitles: Download langsung atau backup URL
    else:
        urls_to_try = [u for u in [url, backup_url] if u]
        if file_id and file_id.isdigit():
            urls_to_try.append(f"https://subs5.strem.io/en/download/subencoding-stremio-utf8/src-api/file/{file_id}")
            urls_to_try.append(f"https://dl.opensubtitles.org/en/download/subencoding-utf8/file/{file_id}")

        with httpx.Client(follow_redirects=True, timeout=12.0) as client:
            for u in urls_to_try:
                try:
                    r = client.get(u, headers={"User-Agent": HI_UA})
                    if r.status_code == 200 and len(r.content) > 50:
                        raw_content = r.content
                        break
                except Exception:
                    continue

    if not raw_content:
        raise RuntimeError(f"Gagal mengunduh subtitle dari {source} ({url})")

    # Jika response berupa arsip ZIP (PK header b'PK\x03\x04'), ekstrak file subtitle pertama di dalamnya
    if raw_content[:4] == b"PK\x03\x04" or raw_content[:2] == b"PK":
        try:
            with zipfile.ZipFile(io.BytesIO(raw_content)) as z:
                target_names = [n for n in z.namelist() if n.lower().endswith((".srt", ".vtt", ".ass"))]
                if not target_names:
                    # Ambil file pertama apapun yang bukan direktori
                    target_names = [n for n in z.namelist() if not n.endswith("/")]
                if target_names:
                    # Prioritaskan file yang ada kata 'ind' jika ada banyak file di zip
                    ind_files = [n for n in target_names if "ind" in n.lower()]
                    chosen_file = ind_files[0] if ind_files else target_names[0]
                    raw_content = z.read(chosen_file)
        except Exception as ze:
            logger.warning(f"[Subtitles] ZIP extraction failed, trying direct decode: {ze}")

    # Dekompresi GZIP jika ada (header 1f 8b)
    if raw_content[:2] == b"\x1f\x8b":
        import gzip
        try:
            raw_content = gzip.decompress(raw_content)
        except Exception:
            pass

    text = _decode_subtitle_bytes(raw_content)
    text = text.lstrip("\ufeff")
    _TEXT_CACHE[cache_key] = (text, time.time())
    return text
