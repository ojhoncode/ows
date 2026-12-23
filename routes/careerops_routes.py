"""Cari Kerja (Career-Ops) routes: CV parsing, AI profile/keyword extraction & multi-portal job search."""

from __future__ import annotations

import asyncio
import html as html_lib
import json
import logging
import os
import re
import secrets
import shutil
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Optional
from urllib.parse import quote, urlparse

try:
    import fitz  # PyMuPDF
except ImportError:
    fitz = None
import httpx
from fastapi import APIRouter, File, HTTPException, Request, UploadFile
from pydantic import BaseModel

from core.atomic_io import atomic_write_json
from src.constants import DATA_DIR
from src.endpoint_resolver import resolve_endpoint, resolve_endpoint_by_id
from src.llm_core import llm_call_async
from src.runtime_paths import get_app_root

logger = logging.getLogger(__name__)

PROJECT_ROOT = Path(get_app_root())
RUNTIME_DIR = PROJECT_ROOT / "services" / "career_ops_runtime"
BRIDGE_SCRIPT = RUNTIME_DIR / "ows-bridge.mjs"


def _resolve_node_exe() -> Optional[str]:
    """Locate bundled Node.js first, then fall back to system PATH / standard install."""
    exe_dir = Path(sys.executable).resolve().parent
    if sys.platform == "win32":
        candidates = [
            PROJECT_ROOT / "runtime" / "node" / "node.exe",
            exe_dir / "runtime" / "node" / "node.exe",
            exe_dir / "_internal" / "runtime" / "node" / "node.exe",
            exe_dir / "node.exe",
        ]
    else:
        candidates = [
            PROJECT_ROOT / "runtime" / "node" / "bin" / "node",
            PROJECT_ROOT / "runtime" / "node" / "node",
            exe_dir / "runtime" / "node" / "bin" / "node",
            exe_dir / "node",
        ]
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)
    which_node = shutil.which("node")
    if which_node:
        return which_node
    if sys.platform == "win32":
        std_win = Path("C:/Program Files/nodejs/node.exe")
        if std_win.is_file():
            return str(std_win)
    else:
        for std_posix in ("/usr/local/bin/node", "/usr/bin/node"):
            if Path(std_posix).is_file():
                return std_posix
    return None

CAREEROPS_DIR = Path(DATA_DIR) / "career_ops"
DATA_SUBDIR = CAREEROPS_DIR / "data"
CV_MD_FILE = CAREEROPS_DIR / "cv.md"
PROFILE_JSON_FILE = CAREEROPS_DIR / "profile.json"
PORTALS_JSON_FILE = CAREEROPS_DIR / "portals.json"
JOBS_FILE = CAREEROPS_DIR / "jobs.json"
SCAN_META_FILE = CAREEROPS_DIR / "scan_meta.json"
MAX_KEYWORDS = 8

_CAREEROPS_JOBS: dict[str, dict[str, Any]] = {}


def _normalize_keywords(raw: Any, *, max_items: int = MAX_KEYWORDS) -> list[str]:
    items = raw if isinstance(raw, list) else re.split(r"[,;\n]+", str(raw or ""))
    out: list[str] = []
    seen: set[str] = set()
    for item in items:
        clean = str(item or "").strip()
        if not clean:
            continue
        low = clean.lower()
        if low in seen:
            continue
        seen.add(low)
        out.append(clean)
        if len(out) >= max_items:
            break
    return out


def _default_profile() -> dict[str, Any]:
    return {
        "full_name": "",
        "title": "",
        "email": "",
        "phone": "",
        "location": "",
        "years_of_experience": "",
        "target_roles": [],
        "skills": [],
        "summary": "",
        "linkedin": "",
        "portfolio_url": "",
    }


def _default_portals() -> dict[str, Any]:
    return {
        "searchQuery": "",
        "positiveKeywords": [],
        "negativeKeywords": ["intern", "magang"],
        "limitPerPortal": 25,
        "portals": [
            {
                "id": "dealls",
                "name": "Dealls",
                "provider": "dealls",
                "searchKeywords": "",
                "pageSize": 25,
                "enabled": True,
            },
            {
                "id": "lokerid",
                "name": "Loker.id",
                "provider": "lokerid",
                "searchKeywords": "",
                "pageSize": 25,
                "enabled": True,
            },
            {
                "id": "kalibrr",
                "name": "Kalibrr",
                "provider": "kalibrr",
                "searchKeywords": "",
                "pageSize": 25,
                "maxPages": 1,
                "enabled": True,
            },
            {
                "id": "techinasia",
                "name": "Tech in Asia",
                "provider": "techinasia",
                "maxPages": 1,
                "enabled": True,
            },
            {
                "id": "linkedin",
                "name": "LinkedIn",
                "provider": "linkedin",
                "searchKeywords": "",
                "searchLocation": "Indonesia",
                "enabled": True,
            },
            {
                "id": "glints",
                "name": "Glints",
                "provider": "glints",
                "countryCode": "ID",
                "searchKeywords": "",
                "pageSize": 25,
                "maxPages": 1,
                "enabled": True,
            },
            {
                "id": "jobicy",
                "name": "Jobicy",
                "provider": "jobicy",
                "enabled": False,
            },
            {
                "id": "arbeitnow",
                "name": "Arbeitnow",
                "provider": "arbeitnow",
                "enabled": False,
            },
            {
                "id": "remoteok",
                "name": "RemoteOK",
                "provider": "remoteok",
                "enabled": False,
            },
            {
                "id": "remotive",
                "name": "Remotive",
                "provider": "remotive",
                "enabled": False,
            },
            {
                "id": "himalayas",
                "name": "Himalayas",
                "provider": "himalayas",
                "enabled": False,
            },
        ],
    }


def _ensure_dirs() -> None:
    CAREEROPS_DIR.mkdir(parents=True, exist_ok=True)
    DATA_SUBDIR.mkdir(parents=True, exist_ok=True)


def _read_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text("utf-8"))
    except Exception as exc:
        logger.warning("Failed reading %s: %s", path, exc)
        return default


def _write_json(path: Path, data: Any) -> None:
    _ensure_dirs()
    atomic_write_json(str(path), data)


def load_profile() -> dict[str, Any]:
    base = _default_profile()
    stored = _read_json(PROFILE_JSON_FILE, {})
    if isinstance(stored, dict):
        for k in base:
            if k in stored and stored[k] is not None:
                base[k] = stored[k]
    return base


def save_profile(profile: dict[str, Any]) -> dict[str, Any]:
    merged = _default_profile()
    merged.update({k: v for k, v in profile.items() if k in merged and v is not None})
    _write_json(PROFILE_JSON_FILE, merged)
    return merged


def load_cv_text() -> str:
    if not CV_MD_FILE.exists():
        return ""
    return CV_MD_FILE.read_text("utf-8", errors="replace")


def save_cv_text(text: str) -> str:
    _ensure_dirs()
    cleaned = (text or "").strip()
    CV_MD_FILE.write_text(cleaned, encoding="utf-8")
    return cleaned


def load_portals() -> dict[str, Any]:
    stored = _read_json(PORTALS_JSON_FILE, None)
    defaults = _default_portals()
    if not isinstance(stored, dict):
        return defaults
    # Merge any newly added default portals (e.g. LinkedIn) while keeping user toggles.
    existing_by_id = {p.get("id"): p for p in (stored.get("portals") or []) if isinstance(p, dict)}
    merged_portals = []
    for d in defaults["portals"]:
        if d["id"] in existing_by_id:
            item = dict(d)
            item.update(existing_by_id[d["id"]])
            merged_portals.append(item)
        else:
            merged_portals.append(d)
    defaults.update({k: stored[k] for k in ("searchQuery", "positiveKeywords", "negativeKeywords", "limitPerPortal") if k in stored})
    defaults["positiveKeywords"] = _normalize_keywords(defaults.get("positiveKeywords") or [])
    defaults["portals"] = merged_portals
    return defaults


def save_portals(cfg: dict[str, Any]) -> dict[str, Any]:
    base = load_portals()
    for key in ("searchQuery", "positiveKeywords", "negativeKeywords", "limitPerPortal", "portals"):
        if key in cfg and cfg[key] is not None:
            if key == "positiveKeywords":
                base[key] = _normalize_keywords(cfg[key])
            else:
                base[key] = cfg[key]
    _write_json(PORTALS_JSON_FILE, base)
    return base


def load_jobs() -> list[dict[str, Any]]:
    data = _read_json(JOBS_FILE, [])
    return data if isinstance(data, list) else []


def save_jobs(jobs: list[dict[str, Any]]) -> None:
    _write_json(JOBS_FILE, jobs)


def load_scan_meta() -> dict[str, Any]:
    data = _read_json(SCAN_META_FILE, {"sources": [], "scannedAt": None})
    return data if isinstance(data, dict) else {"sources": [], "scannedAt": None}


def save_scan_meta(meta: dict[str, Any]) -> None:
    _write_json(SCAN_META_FILE, meta)


def _extract_pdf_text_bytes(raw_bytes: bytes) -> str:
    if fitz is not None:
        doc = fitz.open(stream=raw_bytes, filetype="pdf")
        try:
            pages = [page.get_text("text").strip() for page in doc]
            return "\n\n".join(p for p in pages if p).strip()
        finally:
            doc.close()
    import io
    from pypdf import PdfReader
    reader = PdfReader(io.BytesIO(raw_bytes))
    pages = [(page.extract_text() or "").strip() for page in reader.pages]
    return "\n\n".join(p for p in pages if p).strip()


def _strip_think_and_parse_json(raw_text: str) -> dict[str, Any]:
    text = re.sub(r"<think>.*?</think>", "", raw_text or "", flags=re.S).strip()
    fenced = re.search(r"```(?:json)?\s*(\{.*\})\s*```", text, flags=re.S)
    if fenced:
        text = fenced.group(1).strip()
    else:
        brace = re.search(r"(\{.*\})", text, flags=re.S)
        if brace:
            text = brace.group(1).strip()
    parsed = json.loads(text)
    if not isinstance(parsed, dict):
        raise ValueError("Respons AI bukan JSON object")
    return parsed


def _resolve_llm_target(
    request: Request,
    endpoint_id: Optional[str] = None,
    model: Optional[str] = None,
) -> tuple[str, str, Optional[dict[str, str]]]:
    owner = getattr(request.state, "current_user", None)
    ep_id = (endpoint_id or "").strip()
    mdl = (model or "").strip() or None
    if ep_id:
        resolved = resolve_endpoint_by_id(ep_id, model=mdl, owner=owner)
        if not resolved:
            raise HTTPException(
                status_code=400,
                detail="Model AI yang dipilih tidak ditemukan atau nonaktif.",
            )
        return resolved[0], resolved[1], resolved[2]

    url, fallback_model, headers = resolve_endpoint("utility", owner=owner)
    if not url or not fallback_model:
        raise HTTPException(
            status_code=400,
            detail="Pilih Model AI terlebih dahulu di bar atas atau atur Default Model di Settings.",
        )
    return url, fallback_model, headers


async def _run_bridge(args: list[str], *, timeout: int = 90) -> dict[str, Any]:
    node_exe = _resolve_node_exe()
    if not node_exe:
        raise RuntimeError("Node.js tidak ditemukan di bundle maupun PATH.")
    if not BRIDGE_SCRIPT.exists():
        raise RuntimeError("Bridge scanner (ows-bridge.mjs) tidak ditemukan.")

    _ensure_dirs()
    env = os.environ.copy()
    env["CAREER_OPS_DATA_DIR"] = str(CAREEROPS_DIR)
    creationflags = 0x08000000 if sys.platform == "win32" else 0  # CREATE_NO_WINDOW

    proc = await asyncio.create_subprocess_exec(
        node_exe,
        str(BRIDGE_SCRIPT),
        *args,
        cwd=str(RUNTIME_DIR),
        env=env,
        creationflags=creationflags,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError as exc:
        proc.kill()
        raise RuntimeError(f"Proses scan melebihi batas waktu {timeout}s.") from exc

    out_str = stdout.decode("utf-8", errors="replace").strip()
    err_str = stderr.decode("utf-8", errors="replace").strip()
    last_line = out_str.splitlines()[-1] if out_str else ""
    try:
        return json.loads(last_line)
    except ValueError as exc:
        raise RuntimeError(
            f"Output bridge tidak valid (exit {proc.returncode}): {err_str or out_str[:300]}"
        ) from exc


async def _analyze_cv_with_llm(
    llm_target: tuple[str, str, Optional[dict[str, str]]],
    cv_text: str,
) -> dict[str, Any]:
    url, model, headers = llm_target
    sys_prompt = (
        "Anda mengekstrak profil kandidat dan kata kunci pencarian lowongan kerja dari teks CV. "
        "Hanya ambil informasi yang benar-benar ada di CV. Jawab HANYA dengan JSON valid."
    )
    user_prompt = f"""Baca CV di bawah ini dan keluarkan JSON dengan struktur persis berikut:
{{
  "profile": {{
    "full_name": "nama lengkap kandidat",
    "title": "jabatan / spesialisasi utama kandidat",
    "email": "email jika ada atau kosong",
    "phone": "nomor hp jika ada atau kosong",
    "location": "kota/negara domisili jika ada (misal: Jakarta, Indonesia)",
    "years_of_experience": "perkiraan total pengalaman kerja (misal: 4 tahun)",
    "target_roles": ["3-5 nama jabatan yang cocok dilamar"],
    "skills": ["6-12 keahlian teknis / domain utama dari CV"],
    "summary": "ringkasan 2 kalimat profil kandidat",
    "linkedin": "url linkedin jika ada",
    "portfolio_url": "url github/portfolio jika ada"
  }},
  "searchQuery": "1 kata/frasa pencarian singkat paling efektif untuk job board (misal: backend engineer)",
  "positiveKeywords": ["6-10 kata kunci jabatan & keahlian inti untuk mencocokkan judul/isi lowongan terbaru"]
}}

TEKS CV:
{cv_text[:14000]}
"""
    raw = await llm_call_async(
        url=url,
        model=model,
        messages=[
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": user_prompt},
        ],
        temperature=0.15,
        max_tokens=1600,
        headers=headers,
        timeout=120,
    )
    parsed = _strip_think_and_parse_json(raw)
    prof = parsed.get("profile") if isinstance(parsed.get("profile"), dict) else {}
    pos_kw = [str(k).strip() for k in (parsed.get("positiveKeywords") or []) if str(k).strip()]
    roles = [str(r).strip() for r in (prof.get("target_roles") or []) if str(r).strip()]
    skills = [str(s).strip() for s in (prof.get("skills") or []) if str(s).strip()]
    search_q = str(parsed.get("searchQuery") or (roles[0] if roles else prof.get("title") or "")).strip()
    if not pos_kw:
        pos_kw = (roles[:4] + skills[:4])[:8]

    clean_profile = {
        "full_name": str(prof.get("full_name") or "").strip(),
        "title": str(prof.get("title") or "").strip(),
        "email": str(prof.get("email") or "").strip(),
        "phone": str(prof.get("phone") or "").strip(),
        "location": str(prof.get("location") or "").strip(),
        "years_of_experience": str(prof.get("years_of_experience") or "").strip(),
        "target_roles": roles,
        "skills": skills,
        "summary": str(prof.get("summary") or "").strip(),
        "linkedin": str(prof.get("linkedin") or "").strip(),
        "portfolio_url": str(prof.get("portfolio_url") or "").strip(),
    }
    return {
        "profile": clean_profile,
        "searchQuery": search_q,
        "positiveKeywords": pos_kw[:12],
        "modelUsed": model,
    }


_HTTPX_PORTAL_IDS = frozenset({"lokerid", "glints"})
_BROWSER_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
}
_TWO_WORD_CITIES = frozenset({
    "jakarta", "bandung", "tangerang", "bekasi", "bogor", "depok",
    "surabaya", "semarang", "medan", "makassar", "yogyakarta", "solo",
    "balikpapan", "batam", "palembang", "malang", "denpasar",
})


def _clean_html_text(raw: Any) -> str:
    txt = re.sub(r"<[^>]+>", " ", str(raw or ""))
    return " ".join(html_lib.unescape(txt).split()).strip()


def _to_epoch_ms(val: Any) -> Optional[int]:
    if val in (None, ""):
        return None
    if isinstance(val, (int, float)):
        num = int(val)
        return num if num > 10**12 else num * 1000
    raw = str(val).strip()
    try:
        iso = raw[:-1] + "+00:00" if raw.endswith("Z") else raw
        dt = datetime.fromisoformat(iso)
        return int(dt.timestamp() * 1000)
    except Exception:
        return None


def _location_from_lokerid_url(url: str) -> str:
    try:
        clean = urlparse(url).path
        clean = re.sub(r"\.html$", "", clean, flags=re.I)
        file_part = clean.split("/")[-1]
        tokens = [t for t in file_part.split("-") if t]
        if len(tokens) >= 2:
            last = tokens[-1]
            prev = tokens[-2]
            if prev.lower() in _TWO_WORD_CITIES:
                return f"{prev.capitalize()} {last.capitalize()}"
            return last.capitalize()
    except Exception:
        pass
    return "Indonesia"


def _is_excluded_job(title: str, company: str, negative: list[str]) -> bool:
    hay = f"{title} {company}".lower()
    return any(neg and neg.lower() in hay for neg in negative)


def _match_keywords(haystack: str, positive: list[str], fallback_kw: str = "") -> list[str]:
    low = haystack.lower()
    hits = [k for k in positive if k and k.lower() in low]
    if not hits and fallback_kw:
        hits.append(fallback_kw)
    return list(dict.fromkeys(hits))


def _format_glints_salary(salaries: Any) -> str:
    if not isinstance(salaries, dict):
        return ""
    mn = salaries.get("minAmount") or 0
    mx = salaries.get("maxAmount") or 0
    if not mn and not mx:
        return ""
    cur = str(salaries.get("CurrencyCode") or salaries.get("currencyCode") or "IDR").upper()
    prefix = "Rp" if cur == "IDR" else f"{cur} "

    def _fmt(v: Any) -> str:
        try:
            n = int(float(v))
            return f"{prefix}{n:,}".replace(",", ".") if cur == "IDR" else f"{prefix}{n:,}"
        except Exception:
            return ""

    if mn and mx and mn != mx:
        return f"{_fmt(mn)} - {_fmt(mx)}"
    return _fmt(mx or mn)


def _parse_lokerid_html(html_text: str, *, fallback_kw: str, positive: list[str], negative: list[str], limit: int) -> list[dict[str, Any]]:
    site_origin = "https://www.loker.id"
    company_by_url: dict[str, str] = {}
    card_re = re.compile(
        r'<span[^>]*class="[^"]*text-secondary-600[^"]*"[^>]*>([\s\S]*?)</span>\s*<a[^>]*href="([^"]+\.html)"',
        re.I,
    )
    for comp_raw, href_raw in card_re.findall(html_text):
        comp = _clean_html_text(comp_raw)
        href = href_raw if href_raw.startswith("http") else f"{site_origin}{href_raw}"
        if comp and href:
            company_by_url[href] = comp

    jobs: list[dict[str, Any]] = []
    seen: set[str] = set()

    ld_match = re.search(r'<script[^>]*type="application/ld\+json"[^>]*>([\s\S]*?)</script>', html_text, re.I)
    if ld_match:
        try:
            parsed = json.loads(ld_match.group(1))
            items = ((parsed.get("mainEntity") or {}).get("itemListElement") or []) if isinstance(parsed, dict) else []
            for it in items:
                if not isinstance(it, dict):
                    continue
                title = _clean_html_text(it.get("name"))
                job_url = str(it.get("url") or "").strip()
                if not title or not job_url or job_url in seen:
                    continue
                company = company_by_url.get(job_url, "Loker.id")
                if _is_excluded_job(title, company, negative):
                    continue
                loc = _location_from_lokerid_url(job_url)
                hits = _match_keywords(f"{title} {company} {loc}", positive, fallback_kw)
                seen.add(job_url)
                jobs.append({
                    "title": title,
                    "company": company,
                    "location": loc,
                    "url": job_url,
                    "provider": "lokerid",
                    "portalId": "lokerid",
                    "portalName": "Loker.id",
                    "workplaceType": "",
                    "salary": "",
                    "postedAt": None,
                    "matchedKeywords": hits,
                })
                if len(jobs) >= limit:
                    break
        except Exception:
            pass

    if not jobs:
        link_re = re.compile(r'<a[^>]*href="(/[^"]+/[^"]+/[^"]+\.html)"[^>]*>\s*<h3[^>]*>([\s\S]*?)</h3>', re.I)
        for path_raw, title_raw in link_re.findall(html_text):
            job_url = f"{site_origin}{path_raw}"
            title = _clean_html_text(title_raw)
            if not title or job_url in seen:
                continue
            company = company_by_url.get(job_url, "Loker.id")
            if _is_excluded_job(title, company, negative):
                continue
            loc = _location_from_lokerid_url(job_url)
            hits = _match_keywords(f"{title} {company} {loc}", positive, fallback_kw)
            seen.add(job_url)
            jobs.append({
                "title": title,
                "company": company,
                "location": loc,
                "url": job_url,
                "provider": "lokerid",
                "portalId": "lokerid",
                "portalName": "Loker.id",
                "workplaceType": "",
                "salary": "",
                "postedAt": None,
                "matchedKeywords": hits,
            })
            if len(jobs) >= limit:
                break

    return jobs


def _parse_glints_html(html_text: str, *, fallback_kw: str, positive: list[str], negative: list[str], limit: int) -> list[dict[str, Any]]:
    nd_match = re.search(r'<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)</script>', html_text, re.I)
    if not nd_match:
        return []
    try:
        nd = json.loads(nd_match.group(1))
    except Exception:
        return []

    raw_items = (((nd.get("props") or {}).get("pageProps") or {}).get("initialJobs") or {}).get("jobsInPage")
    if not isinstance(raw_items, list):
        apollo = ((nd.get("props") or {}).get("apolloCache") or {}).get("ROOT_QUERY") or {}
        raw_items = []
        for k, v in apollo.items():
            if k.startswith("searchJobsV3") and isinstance(v, dict) and isinstance(v.get("jobsInPage"), list):
                raw_items = v["jobsInPage"]
                break

    jobs: list[dict[str, Any]] = []
    seen: set[str] = set()
    for it in raw_items:
        if not isinstance(it, dict):
            continue
        job_id = str(it.get("id") or "").strip()
        title = str(it.get("title") or "").strip()
        if not job_id or not title:
            continue
        job_url = f"https://glints.com/id/opportunities/jobs/{job_id}"
        if job_url in seen:
            continue
        comp_obj = it.get("company") if isinstance(it.get("company"), dict) else {}
        company = str(comp_obj.get("name") or comp_obj.get("brandName") or "Glints").strip()
        if _is_excluded_job(title, company, negative):
            continue
        city_obj = it.get("city") if isinstance(it.get("city"), dict) else {}
        loc_obj = it.get("location") if isinstance(it.get("location"), dict) else {}
        location = str(city_obj.get("name") or loc_obj.get("formattedName") or "Indonesia").strip()
        skills_text = " ".join(
            str((s.get("skill") or {}).get("name") if isinstance(s, dict) else s)
            for s in (it.get("skills") or [])
        )
        hay = f"{title} {company} {location} {skills_text}"
        # Filter strictly against active keywords so sponsored off-topic cards don't pollute results
        if positive:
            hits = [k for k in positive if k and k.lower() in hay.lower()]
            if not hits:
                continue
        else:
            hits = [fallback_kw] if fallback_kw else []

        workplace = str(it.get("workArrangementOption") or "").strip().capitalize()
        posted_ms = _to_epoch_ms(it.get("updatedAt") or it.get("createdAt"))
        seen.add(job_url)
        jobs.append({
            "title": title,
            "company": company,
            "location": location,
            "url": job_url,
            "provider": "glints",
            "portalId": "glints",
            "portalName": "Glints",
            "workplaceType": workplace,
            "salary": _format_glints_salary(it.get("salaries")),
            "postedAt": posted_ms,
            "matchedKeywords": hits,
        })
        if len(jobs) >= limit:
            break

    return jobs


def _fetch_lokerid_jobs(entry: dict[str, Any], positive: list[str], negative: list[str], limit: int) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    queries = positive[:4] if positive else [str(entry.get("searchKeywords") or "").strip()]
    by_url: dict[str, dict[str, Any]] = {}
    fetched = 0
    last_err = ""
    try:
        with httpx.Client(timeout=15.0, follow_redirects=True, headers=_BROWSER_HEADERS) as client:
            for kw in queries:
                if len(by_url) >= limit:
                    break
                url = f"https://www.loker.id/cari-lowongan-kerja?q={quote(kw)}" if kw else "https://www.loker.id/cari-lowongan-kerja"
                resp = client.get(url)
                if resp.status_code != 200:
                    last_err = f"lokerid: HTTP {resp.status_code}"
                    if resp.status_code == 403:
                        break
                    continue
                parsed = _parse_lokerid_html(resp.text, fallback_kw=kw, positive=positive, negative=negative, limit=limit)
                fetched += len(parsed)
                for j in parsed:
                    existing = by_url.get(j["url"])
                    if existing:
                        existing["matchedKeywords"] = list(dict.fromkeys([*existing["matchedKeywords"], *j["matchedKeywords"]]))
                    elif len(by_url) < limit:
                        by_url[j["url"]] = j
    except Exception as exc:
        last_err = str(exc)[:180]

    jobs = list(by_url.values())
    status = "ok" if jobs or not last_err else "error"
    return jobs, {
        "id": entry.get("id") or "lokerid",
        "name": entry.get("name") or "Loker.id",
        "provider": "lokerid",
        "fetched": fetched,
        "kept": len(jobs),
        "status": status,
        "message": "" if jobs else last_err,
    }


def _fetch_glints_jobs(entry: dict[str, Any], positive: list[str], negative: list[str], limit: int) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    queries = positive[:4] if positive else [str(entry.get("searchKeywords") or "").strip()]
    country = str(entry.get("countryCode") or "ID").upper()
    by_url: dict[str, dict[str, Any]] = {}
    fetched = 0
    last_err = ""
    try:
        with httpx.Client(timeout=15.0, follow_redirects=True, headers=_BROWSER_HEADERS) as client:
            for kw in queries:
                if len(by_url) >= limit:
                    break
                q_part = f"keyword={quote(kw)}&" if kw else ""
                url = f"https://glints.com/id/opportunities/jobs/explore?{q_part}country={quote(country)}"
                resp = client.get(url)
                if resp.status_code != 200:
                    last_err = f"glints: HTTP {resp.status_code}"
                    if resp.status_code == 403:
                        break
                    continue
                parsed = _parse_glints_html(resp.text, fallback_kw=kw, positive=positive, negative=negative, limit=limit)
                fetched += len(parsed)
                for j in parsed:
                    existing = by_url.get(j["url"])
                    if existing:
                        existing["matchedKeywords"] = list(dict.fromkeys([*existing["matchedKeywords"], *j["matchedKeywords"]]))
                    elif len(by_url) < limit:
                        by_url[j["url"]] = j
    except Exception as exc:
        last_err = str(exc)[:180]

    jobs = list(by_url.values())
    status = "ok" if jobs or not last_err else "error"
    return jobs, {
        "id": entry.get("id") or "glints",
        "name": entry.get("name") or "Glints",
        "provider": "glints",
        "fetched": fetched,
        "kept": len(jobs),
        "status": status,
        "message": "" if jobs else last_err,
    }


def _recalc_cv_match(job: dict[str, Any], keywords: list[str]) -> dict[str, Any]:
    if not keywords:
        return job
    hay = f"{job.get('title', '')} {job.get('company', '')} {job.get('location', '')}".lower()
    hits = [k for k in keywords if k and k.lower() in hay]
    existing_hits = list(job.get("matchedKeywords") or [])
    merged_hits = list(dict.fromkeys([*hits, *existing_hits]))
    job["matchedKeywords"] = merged_hits
    job["matchCount"] = len(merged_hits)
    return job


# ── Request Models ────────────────────────────────────────────────────────
class ProfileIn(BaseModel):
    full_name: str = ""
    title: str = ""
    email: str = ""
    phone: str = ""
    location: str = ""
    years_of_experience: str = ""
    target_roles: list[str] = []
    skills: list[str] = []
    summary: str = ""
    linkedin: str = ""
    portfolio_url: str = ""


class CvIn(BaseModel):
    cvText: str


class AnalyzeCvIn(BaseModel):
    endpoint_id: Optional[str] = None
    model: Optional[str] = None


class PortalsIn(BaseModel):
    searchQuery: str = ""
    positiveKeywords: list[str] = []
    negativeKeywords: list[str] = []
    limitPerPortal: int = 30
    portals: list[dict[str, Any]] = []


class ScanStartIn(BaseModel):
    keywords: Optional[str] = None
    portalIds: Optional[list[str]] = None
    useCvKeywords: bool = True


def setup_careerops_routes() -> APIRouter:
    router = APIRouter(prefix="/api/career-ops", tags=["career-ops"])

    @router.get("/doctor")
    async def doctor():
        try:
            doc = await _run_bridge(["doctor"], timeout=15)
        except Exception as exc:
            doc = {"ok": False, "error": str(exc)}
        profile = load_profile()
        cv_text = load_cv_text()
        portals = load_portals()
        doc["cvReady"] = bool(cv_text.strip())
        doc["profileReady"] = bool((profile.get("full_name") or "").strip() or profile.get("target_roles"))
        doc["keywordsReady"] = bool(portals.get("positiveKeywords") or portals.get("searchQuery"))
        return doc

    @router.get("/state")
    async def get_state():
        portals = load_portals()
        keywords = list(portals.get("positiveKeywords") or [])
        jobs = [_recalc_cv_match(dict(j), keywords) for j in load_jobs()]
        scan_meta = load_scan_meta()
        return {
            "profile": load_profile(),
            "cvText": load_cv_text(),
            "portals": portals,
            "jobs": jobs,
            "scanMeta": scan_meta,
        }

    @router.put("/profile")
    async def update_profile(req: ProfileIn):
        saved = save_profile(req.model_dump())
        return {"ok": True, "profile": saved}

    @router.put("/cv")
    async def update_cv(req: CvIn):
        text = save_cv_text(req.cvText)
        return {"ok": True, "length": len(text), "cvReady": bool(text)}

    @router.post("/cv/upload")
    async def upload_cv(file: UploadFile = File(...)):
        raw = await file.read()
        if not raw:
            raise HTTPException(status_code=400, detail="File CV kosong")
        filename = (file.filename or "").lower()
        if filename.endswith(".pdf"):
            try:
                text = await asyncio.to_thread(_extract_pdf_text_bytes, raw)
            except Exception as exc:
                raise HTTPException(status_code=400, detail=f"Gagal membaca PDF CV: {exc}") from exc
        else:
            text = raw.decode("utf-8", errors="replace")
        saved = save_cv_text(text)
        if not saved:
            raise HTTPException(status_code=400, detail="Tidak ada teks yang berhasil diekstrak dari file CV")
        return {"ok": True, "cvText": saved, "length": len(saved)}

    @router.post("/cv/analyze")
    async def analyze_cv(request: Request, req: AnalyzeCvIn):
        cv_text = load_cv_text()
        if not cv_text.strip():
            raise HTTPException(status_code=400, detail="Unggah atau tempel CV terlebih dahulu sebelum mendefinisikan profil.")
        llm_target = _resolve_llm_target(request, req.endpoint_id, req.model)

        job_id = secrets.token_urlsafe(10)
        _CAREEROPS_JOBS[job_id] = {
            "status": "running",
            "step": f"Membaca CV & mengisi profil ({llm_target[1]})...",
            "result": None,
            "error": None,
        }

        async def _runner():
            try:
                extracted = await _analyze_cv_with_llm(llm_target, cv_text)
                saved_profile = save_profile(extracted["profile"])
                curr_portals = load_portals()
                curr_portals["searchQuery"] = extracted["searchQuery"]
                curr_portals["positiveKeywords"] = extracted["positiveKeywords"]
                for pt in curr_portals.get("portals") or []:
                    if pt.get("provider") in ("glints", "kalibrr", "linkedin", "lokerid"):
                        pt["searchKeywords"] = extracted["searchQuery"]
                saved_portals = save_portals(curr_portals)
                _CAREEROPS_JOBS[job_id]["status"] = "done"
                _CAREEROPS_JOBS[job_id]["step"] = "Selesai"
                _CAREEROPS_JOBS[job_id]["result"] = {
                    "profile": saved_profile,
                    "portals": saved_portals,
                    "searchQuery": extracted["searchQuery"],
                    "positiveKeywords": extracted["positiveKeywords"],
                    "modelUsed": extracted["modelUsed"],
                }
            except Exception as exc:
                _CAREEROPS_JOBS[job_id]["status"] = "error"
                _CAREEROPS_JOBS[job_id]["error"] = str(exc)

        asyncio.create_task(_runner())
        return {"ok": True, "pending": True, "jobId": job_id, "step": _CAREEROPS_JOBS[job_id]["step"]}

    @router.put("/portals")
    async def update_portals(req: PortalsIn):
        saved = save_portals(req.model_dump())
        return {"ok": True, "portals": saved}

    @router.post("/scan")
    async def start_scan(req: ScanStartIn):
        cfg = load_portals()
        profile = load_profile()
        selected = set(req.portalIds) if req.portalIds else None

        manual_kw = (req.keywords or "").strip()
        pos_kw = (
            _normalize_keywords(manual_kw)
            if manual_kw
            else _normalize_keywords(cfg.get("positiveKeywords") or [])
        )
        if not pos_kw and req.useCvKeywords:
            pos_kw = _normalize_keywords(
                list(profile.get("target_roles") or []) + list((profile.get("skills") or [])[:5])
            )

        # Persist active keywords so user doesn't have to retype them
        if manual_kw:
            cfg["positiveKeywords"] = pos_kw
            cfg["searchQuery"] = pos_kw[0] if pos_kw else ""
            save_portals(cfg)

        search_q = pos_kw[0] if pos_kw else (cfg.get("searchQuery") or "").strip()

        active_entries = []
        httpx_entries = []
        for entry in cfg.get("portals") or []:
            if not isinstance(entry, dict):
                continue
            item = dict(entry)
            if selected is not None:
                item["enabled"] = item.get("id") in selected
            if item.get("enabled", True):
                prov = item.get("provider")
                if prov in ("dealls", "lokerid", "glints", "kalibrr", "linkedin") and search_q:
                    item["searchKeywords"] = search_q
                if prov in _HTTPX_PORTAL_IDS:
                    httpx_entries.append(item)
                else:
                    active_entries.append(item)

        if not active_entries and not httpx_entries:
            raise HTTPException(status_code=400, detail="Aktifkan minimal satu portal sumber lowongan.")

        limit_per = int(cfg.get("limitPerPortal") or 25)
        neg_kw = list(cfg.get("negativeKeywords") or [])
        scan_payload = {
            "portals": active_entries,
            "positiveKeywords": pos_kw,
            "negativeKeywords": neg_kw,
            "limitPerPortal": limit_per,
        }

        total_portals = len(active_entries) + len(httpx_entries)
        job_id = secrets.token_urlsafe(10)
        _CAREEROPS_JOBS[job_id] = {
            "status": "running",
            "step": f"Memindai {total_portals} sumber lowongan...",
            "result": None,
            "error": None,
        }

        async def _runner():
            cfg_tmp = DATA_SUBDIR / f"scan_cfg_{job_id}.json"
            try:
                tasks = []
                if active_entries:
                    _write_json(cfg_tmp, scan_payload)
                    tasks.append(_run_bridge(["scan", "--config", str(cfg_tmp)], timeout=120))

                httpx_tasks = []
                for h_entry in httpx_entries:
                    if h_entry.get("provider") == "lokerid":
                        httpx_tasks.append(asyncio.to_thread(_fetch_lokerid_jobs, h_entry, pos_kw, neg_kw, limit_per))
                    elif h_entry.get("provider") == "glints":
                        httpx_tasks.append(asyncio.to_thread(_fetch_glints_jobs, h_entry, pos_kw, neg_kw, limit_per))

                bridge_res = {"ok": True, "jobs": [], "sourceSummary": []}
                if tasks or httpx_tasks:
                    results = await asyncio.gather(*tasks, *httpx_tasks, return_exceptions=True)
                    offset = 0
                    if tasks:
                        b_out = results[0]
                        offset = 1
                        if isinstance(b_out, Exception):
                            if not httpx_tasks:
                                raise b_out
                            logger.warning("Bridge scan warning: %s", b_out)
                        elif isinstance(b_out, dict):
                            if not b_out.get("ok"):
                                if not httpx_tasks:
                                    raise RuntimeError(b_out.get("error") or "Scan lowongan gagal")
                            else:
                                bridge_res = b_out
                    for h_out in results[offset:]:
                        if isinstance(h_out, Exception):
                            logger.warning("HTTPX portal scan error: %s", h_out)
                            continue
                        h_jobs, h_sum = h_out
                        bridge_res["jobs"].extend(h_jobs)
                        bridge_res["sourceSummary"].append(h_sum)

                scanned = bridge_res.get("jobs") or []
                now = int(time.time())
                jobs_out = []
                for item in scanned:
                    if not item.get("url"):
                        continue
                    rec = {
                        "id": f"job_{secrets.token_hex(5)}",
                        "title": item.get("title") or "",
                        "company": item.get("company") or "",
                        "location": item.get("location") or "",
                        "url": item.get("url"),
                        "provider": item.get("provider") or "",
                        "portalId": item.get("portalId") or item.get("provider") or "",
                        "portalName": item.get("portalName") or item.get("provider") or "",
                        "workplaceType": item.get("workplaceType") or "",
                        "salary": item.get("salary") or "",
                        "postedAt": item.get("postedAt"),
                        "matchedKeywords": item.get("matchedKeywords") or [],
                        "matchCount": len(item.get("matchedKeywords") or []),
                        "scannedAt": now,
                    }
                    jobs_out.append(_recalc_cv_match(rec, pos_kw))

                jobs_out.sort(key=lambda j: (j.get("postedAt") or 0, j.get("matchCount") or 0), reverse=True)
                save_jobs(jobs_out[:300])
                meta = {
                    "sources": bridge_res.get("sourceSummary") or [],
                    "scannedAt": now,
                    "queryUsed": search_q,
                    "keywordsUsed": pos_kw,
                }
                save_scan_meta(meta)

                _CAREEROPS_JOBS[job_id]["status"] = "done"
                _CAREEROPS_JOBS[job_id]["step"] = "Selesai"
                _CAREEROPS_JOBS[job_id]["result"] = {
                    "total": len(jobs_out),
                    "scanMeta": meta,
                }
            except Exception as exc:
                _CAREEROPS_JOBS[job_id]["status"] = "error"
                _CAREEROPS_JOBS[job_id]["error"] = str(exc)
            finally:
                try:
                    cfg_tmp.unlink(missing_ok=True)
                except Exception:
                    pass

        asyncio.create_task(_runner())
        return {"ok": True, "pending": True, "jobId": job_id, "step": _CAREEROPS_JOBS[job_id]["step"]}

    @router.get("/job/{job_id}")
    async def get_bg_job(job_id: str):
        job = _CAREEROPS_JOBS.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job proses tidak ditemukan")
        return {"ok": True, **job}

    @router.delete("/jobs")
    async def clear_jobs():
        save_jobs([])
        save_scan_meta({"sources": [], "scannedAt": None})
        return {"ok": True}

    return router
