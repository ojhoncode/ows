import asyncio
import html
import logging
import re
import time
import urllib.parse
import xml.etree.ElementTree as ET
from typing import Dict, Any, List, Optional

import httpx
from fastapi import APIRouter, Request

from services.search import get_search_config, comprehensive_web_search, PROVIDER_INFO
from services.search.core import _call_provider
from services.search.providers import _get_provider_key, _get_search_instance

logger = logging.getLogger(__name__)


async def _request_values(request: Request) -> Dict[str, Any]:
    """Accept JSON, form data, or query params for search endpoints.

    The browser UI posts FormData, while the agent's generic app_api tool
    posts JSON. FastAPI Form(...) rejects JSON with a 422 before our handler
    runs, which made the model think SearXNG was broken.
    """
    values: Dict[str, Any] = dict(request.query_params)
    content_type = (request.headers.get("content-type") or "").lower()
    try:
        if "application/json" in content_type:
            body = await request.json()
            if isinstance(body, dict):
                values.update(body)
        else:
            form = await request.form()
            values.update(dict(form))
    except Exception:
        pass
    return values


def setup_search_routes(config) -> APIRouter:
    router = APIRouter(tags=["search"])

    @router.get("/api/search/config")
    async def get_search_settings() -> Dict[str, Any]:
        return get_search_config()

    @router.post("/api/search")
    async def do_web_search(request: Request) -> Dict[str, Any]:
        """Standalone web search — returns context string + source list.

        Used by Compare mode to pre-search once and share results across panes.
        """
        values = await _request_values(request)
        query = str(values.get("query") or values.get("q") or "").strip()
        if not query:
            return {"context": "", "sources": [], "error": "query is required"}
        time_filter = values.get("time_filter") or values.get("freshness")
        if time_filter is not None:
            time_filter = str(time_filter).strip() or None
        try:
            context, sources = comprehensive_web_search(
                query, return_sources=True, time_filter=time_filter,
            )
            return {"context": context, "sources": sources}
        except Exception as e:
            logger.error(f"Standalone web search failed: {e}")
            return {"context": "", "sources": [], "error": str(e)}

    @router.get("/api/search/providers")
    async def list_search_providers():
        """Return available search providers with config status."""
        providers = []
        for pid, (label, needs_key, needs_url) in PROVIDER_INFO.items():
            if pid == "disabled":
                continue
            available = True
            if needs_key and not _get_provider_key(pid):
                available = False
            if needs_url and pid == "searxng" and not _get_search_instance():
                available = False
            providers.append({
                "id": pid,
                "label": label,
                "available": available,
            })
        return providers

    @router.post("/api/search/query")
    async def search_with_provider(request: Request) -> Dict[str, Any]:
        """Search using a specific provider. Used by compare search mode."""
        values = await _request_values(request)
        query = str(values.get("query") or values.get("q") or "").strip()
        provider = str(values.get("provider") or "").strip()
        try:
            count = int(values.get("count") or values.get("limit") or 10)
        except Exception:
            count = 10
        if not query:
            return {"results": [], "provider": provider, "error": "query is required"}
        if provider not in PROVIDER_INFO or provider == "disabled":
            return {"results": [], "provider": provider, "error": "Unknown provider"}
        t0 = time.time()
        try:
            results = _call_provider(provider, query, min(count, 20))
            elapsed = round(time.time() - t0, 2)
            return {"results": results, "provider": provider, "time": elapsed}
        except Exception as e:
            elapsed = round(time.time() - t0, 2)
            logger.error(f"Search provider {provider} failed: {e}")
            return {"results": [], "provider": provider, "time": elapsed, "error": str(e)}

    _news_cache: Dict[str, Any] = {}
    _news_cache_ttl = 180  # 3 minutes

    @router.get("/api/news")
    async def get_latest_news(category: str = "all", limit: int = 15, refresh: bool = False) -> Dict[str, Any]:
        """Fetch real-time RSS news items for the Home dashboard."""
        cat = (category or "all").lower().strip()
        now = time.time()
        cached = _news_cache.get(cat)
        if not refresh and cached and (now - cached.get("timestamp", 0) < _news_cache_ttl):
            cached_list = cached.get("items", [])[:limit]
            return {
                "category": cat,
                "news": cached_list,
                "items": cached_list,
                "total": len(cached.get("items", [])),
                "cached": True,
            }

        feeds = []
        if cat == "indonesia":
            feeds = [
                ("https://news.google.com/rss?hl=id&gl=ID&ceid=ID:id", "Google News ID"),
                ("https://www.cnnindonesia.com/nasional/rss", "CNN Indonesia"),
                ("https://www.cnbcindonesia.com/news/rss", "CNBC Indonesia"),
                ("https://www.cnbcindonesia.com/tech/rss", "CNBC Tech"),
                ("https://rss.tempo.co/nasional", "Tempo"),
                ("https://www.republika.co.id/rss", "Republika"),
                ("https://www.antaranews.com/rss/ekonomi.xml", "Antara Ekonomi"),
                ("https://www.antaranews.com/rss/tekno.xml", "Antara Tekno"),
            ]
        elif cat == "cyber":
            feeds = [
                # Nasional: Keamanan Siber Indonesia (BSSN, Insiden Siber, Kebocoran Data, Hacker)
                ("https://news.google.com/rss/search?q=keamanan+siber+OR+cybersecurity+OR+kebocoran+data+OR+BSSN&hl=id&gl=ID&ceid=ID:id", "Siber Nasional"),
                # Internasional: Global Threat Intel, Zero-Day, Malware & Ransomware
                ("https://feeds.feedburner.com/TheHackersNews", "The Hacker News"),
                ("https://news.google.com/rss/search?q=cybersecurity+OR+ransomware+OR+zero-day&hl=en-US&gl=US&ceid=US:en", "Cyber Global"),
                ("https://krebsonsecurity.com/feed/", "Krebs on Security"),
                ("https://threatpost.com/feed/", "Threatpost"),
            ]
        elif cat == "teknologi":
            feeds = [
                ("https://news.google.com/rss/headlines/section/topic/TECHNOLOGY?hl=id&gl=ID&ceid=ID:id", "Google News Tekno"),
                ("https://www.cnnindonesia.com/teknologi/rss", "CNN Teknologi"),
                ("https://www.cnbcindonesia.com/tech/rss", "CNBC Tech"),
                ("https://www.antaranews.com/rss/tekno.xml", "Antara Tekno"),
                ("https://jagatplay.com/feed/", "JagatPlay"),
            ]
        elif cat == "bisnis":
            feeds = [
                ("https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=id&gl=ID&ceid=ID:id", "Google News Bisnis"),
                ("https://www.cnbcindonesia.com/market/rss", "CNBC Market"),
                ("https://www.cnbcindonesia.com/news/rss", "CNBC Bisnis"),
                ("https://www.cnnindonesia.com/ekonomi/rss", "CNN Ekonomi"),
                ("https://rss.tempo.co/bisnis", "Tempo Bisnis"),
                ("https://www.republika.co.id/rss/ekonomi", "Republika Ekonomi"),
                ("https://www.antaranews.com/rss/ekonomi.xml", "Antara Ekonomi"),
            ]
        elif cat == "nasional":
            feeds = [
                ("https://news.google.com/rss/headlines/section/topic/NATION?hl=id&gl=ID&ceid=ID:id", "Google News Nasional"),
                ("https://www.cnnindonesia.com/nasional/rss", "CNN Indonesia"),
                ("https://www.cnbcindonesia.com/news/rss", "CNBC News"),
                ("https://rss.tempo.co/nasional", "Tempo"),
                ("https://www.republika.co.id/rss", "Republika"),
            ]
        elif cat == "sport":
            feeds = [
                ("https://news.google.com/rss/headlines/section/topic/SPORTS?hl=id&gl=ID&ceid=ID:id", "Google News Sport"),
                ("https://www.cnnindonesia.com/olahraga/rss", "CNN Olahraga"),
                ("https://www.antaranews.com/rss/olahraga.xml", "Antara Olahraga"),
                ("https://www.republika.co.id/rss/sepakbola", "Republika Bola"),
                ("https://feeds.bbci.co.uk/sport/rss.xml", "BBC Sport"),
            ]
        else:
            # Semua (Campuran Berimbang: Nasional, Bisnis/Saham, Teknologi, Cyber, dll.)
            feeds = [
                ("https://www.cnnindonesia.com/nasional/rss", "CNN Indonesia"),
                ("https://www.cnbcindonesia.com/market/rss", "CNBC Market"),
                ("https://www.antaranews.com/rss/tekno.xml", "Antara Tekno"),
                ("https://feeds.feedburner.com/TheHackersNews", "The Hacker News"),
                ("https://rss.tempo.co/nasional", "Tempo"),
                ("https://jagatplay.com/feed/", "JagatPlay"),
                ("https://www.cnbcindonesia.com/news/rss", "CNBC Bisnis"),
                ("https://www.gamingonlinux.com/article_rss.php", "GamingOnLinux"),
                ("https://www.antaranews.com/rss/ekonomi.xml", "Antara Ekonomi"),
                ("https://github.blog/feed/", "GitHub"),
            ]

        items = []
        # Prefer IPv4 to avoid multi-second IPv6 handshake stalls on Windows dual-stack networks
        try:
            transport = httpx.AsyncHTTPTransport(local_address="0.0.0.0")
        except Exception:
            transport = None
        async with httpx.AsyncClient(
            timeout=8.0,
            transport=transport,
            follow_redirects=True,
            headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"},
        ) as client:
            async def _fetch_one_feed(url: str, source: str) -> List[Dict[str, Any]]:
                feed_items = []
                try:
                    r = await client.get(url)
                    if r.status_code == 200:
                        root = ET.fromstring(r.content)
                        raw_items = root.findall(".//item")
                        is_atom = False
                        if not raw_items:
                            raw_items = root.findall(".//{http://www.w3.org/2005/Atom}entry")
                            is_atom = True

                        for it in raw_items[:10]:
                            title_el = it.find("{http://www.w3.org/2005/Atom}title") if is_atom else it.find("title")
                            title = html.unescape(title_el.text.strip()) if title_el is not None and title_el.text else ""

                            link = ""
                            if is_atom:
                                link_el = it.find("{http://www.w3.org/2005/Atom}link")
                                if link_el is not None:
                                    link = link_el.get("href") or link_el.text or ""
                            else:
                                link_el = it.find("link")
                                if link_el is not None:
                                    link = link_el.get("href") or (link_el.text.strip() if link_el.text else "")

                            pub = ""
                            pub_el = it.find("pubDate") if not is_atom else (it.find("{http://www.w3.org/2005/Atom}published") or it.find("{http://www.w3.org/2005/Atom}updated"))
                            if pub_el is not None and pub_el.text:
                                pub = pub_el.text.strip()

                            desc_text = ""
                            desc_el = it.find("description") if not is_atom else (it.find("{http://www.w3.org/2005/Atom}summary") or it.find("{http://www.w3.org/2005/Atom}content"))
                            if desc_el is not None and desc_el.text:
                                desc_text = desc_el.text

                            thumb = ""
                            enclosure = it.find("enclosure")
                            if enclosure is not None and enclosure.get("url"):
                                thumb = enclosure.get("url")
                            elif "<img" in desc_text:
                                m = re.search(r'src=["\']([^"\']+)["\']', desc_text)
                                if m:
                                    thumb = m.group(1)

                            if not thumb:
                                for elem in it:
                                    if elem.tag.endswith("content") or elem.tag.endswith("thumbnail"):
                                        if elem.get("url"):
                                            thumb = elem.get("url")
                                            break

                            clean_desc = html.unescape(re.sub(r"<[^>]+>", "", desc_text)).strip()
                            clean_desc = clean_desc.replace("\ufffd", "")
                            if len(clean_desc) > 160:
                                clean_desc = clean_desc[:160].rsplit(" ", 1)[0] + "..."

                            item_source = source
                            source_el = it.find("source")
                            if source_el is not None and source_el.text:
                                item_source = source_el.text.strip()
                            elif " - " in title:
                                parts = title.rsplit(" - ", 1)
                                if len(parts) == 2 and 2 <= len(parts[1]) <= 30:
                                    title = parts[0].strip()
                                    item_source = parts[1].strip()

                            if title and link:
                                feed_items.append({
                                    "title": title.replace("\ufffd", ""),
                                    "link": link,
                                    "pubDate": pub,
                                    "snippet": clean_desc,
                                    "source": item_source,
                                    "thumbnail": thumb,
                                })
                except Exception as err:
                    logger.warning("Failed to fetch news feed %s: %s", url, err)
                return feed_items

            results = await asyncio.gather(*(_fetch_one_feed(u, s) for u, s in feeds), return_exceptions=True)
            valid_lists = [r for r in results if isinstance(r, list) and r]
            if cat == "all":
                # Interleave round-robin across feeds so "Semua" has a balanced mix of every category
                max_len = max((len(r) for r in valid_lists), default=0)
                for i in range(max_len):
                    for r in valid_lists:
                        if i < len(r):
                            items.append(r[i])
            else:
                for r in valid_lists:
                    items.extend(r)

        seen = set()
        deduped = []
        for it in items:
            k = it["title"].lower()[:45]
            if k not in seen:
                seen.add(k)
                deduped.append(it)

        def _parse_pub_ts(pub_str: str) -> float:
            if not pub_str:
                return 0.0
            try:
                from email.utils import parsedate_to_datetime
                dt = parsedate_to_datetime(pub_str)
                return dt.timestamp() if dt else 0.0
            except Exception:
                try:
                    from datetime import datetime
                    return datetime.fromisoformat(pub_str.replace("Z", "+00:00")).timestamp()
                except Exception:
                    return 0.0

        if cat in ("indonesia", "nasional", "bisnis", "teknologi", "sport"):
            deduped.sort(key=lambda x: _parse_pub_ts(x.get("pubDate", "")), reverse=True)

        if deduped:
            _news_cache[cat] = {"timestamp": now, "items": deduped}
        elif cached:
            cached_list = cached.get("items", [])[:limit]
            return {
                "category": cat,
                "news": cached_list,
                "items": cached_list,
                "total": len(cached.get("items", [])),
                "cached": True,
            }

        result_list = deduped[:limit]
        return {
            "category": cat,
            "news": result_list,
            "items": result_list,
            "total": len(deduped),
            "cached": False,
        }

    # ── Football / Soccer Schedules & Scores (ESPN Public JSON API) ──
    _FOOTBALL_LEAGUES = [
        ("eng.1", "Premier League", "intl"),
        ("esp.1", "LaLiga", "intl"),
        ("ita.1", "Serie A", "intl"),
        ("uefa.champions", "UCL", "intl"),
        ("ger.1", "Bundesliga", "intl"),
        ("fra.1", "Ligue 1", "intl"),
        ("afc.champions", "ACL Elite", "intl"),
        ("afc.cup", "ACL Two", "local"),
        ("aff.championship", "ASEAN", "local"),
        ("fifa.friendly", "Friendly", "intl"),
    ]
    _football_cache: Dict[str, Any] = {}
    _football_cache_ttl = 120  # 2 minutes

    def _normalize_espn_event(ev: Dict[str, Any], league_code: str, league_name: str, scope: str) -> Dict[str, Any] | None:
        from datetime import datetime, timedelta, timezone

        comps = ev.get("competitions") or []
        if not comps:
            return None
        comp = comps[0]
        competitors = comp.get("competitors") or []
        home_c = next((c for c in competitors if c.get("homeAway") == "home"), None)
        away_c = next((c for c in competitors if c.get("homeAway") == "away"), None)
        if not home_c or not away_c:
            if len(competitors) >= 2:
                home_c, away_c = competitors[0], competitors[1]
            else:
                return None

        status_root = ev.get("status") or {}
        status_obj = status_root.get("type") or {}
        state = str(status_obj.get("state") or "pre").lower()
        short_detail = str(status_obj.get("shortDetail") or "").strip()
        display_clock = str(status_root.get("displayClock") or "").strip()
        if state == "in":
            norm_status = "live"
        elif state == "post":
            norm_status = "finished"
        else:
            norm_status = "scheduled"

        raw_date = str(ev.get("date") or "")
        wib = timezone(timedelta(hours=7))
        now_wib_year = datetime.now(wib).year
        kickoff_ts = 0.0
        kickoff_wib = ""
        time_only = ""
        day_label = ""
        date_key = ""
        date_heading = ""
        if raw_date:
            try:
                dt = datetime.fromisoformat(raw_date.replace("Z", "+00:00")).astimezone(wib)
                kickoff_ts = dt.timestamp()
                months = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"]
                days = ["Sen", "Sel", "Rab", "Kam", "Jum", "Sab", "Min"]
                day_label = f"{dt.day} {months[dt.month - 1]}"
                date_key = dt.strftime("%Y-%m-%d")
                year_suffix = f" {dt.year}" if dt.year != now_wib_year else ""
                date_heading = f"{days[dt.weekday()]}, {day_label}{year_suffix}"
                time_only = dt.strftime("%H:%M")
                kickoff_wib = f"{day_label} · {time_only} WIB"
            except Exception:
                pass

        if norm_status == "finished":
            status_label = short_detail or "FT"
        elif norm_status == "live":
            if short_detail.upper() == "HT":
                status_label = "HT"
            elif short_detail and short_detail.upper() not in ("IN PROGRESS", "LIVE"):
                status_label = f"LIVE {short_detail}"
            elif display_clock:
                status_label = f"LIVE {display_clock}"
            else:
                status_label = "LIVE"
        else:
            status_label = f"{time_only} WIB" if time_only else (short_detail or "Jadwal")

        def _team_info(c: Dict[str, Any]) -> Dict[str, Any]:
            t = c.get("team") or {}
            score_raw = c.get("score")
            score_val = None
            if norm_status in ("live", "finished") and score_raw not in (None, ""):
                try:
                    score_val = int(str(score_raw).strip())
                except Exception:
                    score_val = str(score_raw).strip()
            return {
                "name": str(t.get("shortDisplayName") or t.get("displayName") or t.get("name") or "TBA"),
                "short": str(t.get("abbreviation") or t.get("shortDisplayName") or "TBA")[:4].upper(),
                "logo": str(t.get("logo") or ""),
                "score": score_val,
                "winner": bool(c.get("winner")),
            }

        venue = ""
        v_obj = comp.get("venue") or {}
        if isinstance(v_obj, dict):
            venue = str(v_obj.get("fullName") or "")

        return {
            "id": f"{league_code}:{ev.get('id', '')}",
            "league": league_code,
            "leagueName": league_name,
            "scope": scope,
            "dateIso": raw_date,
            "dateKey": date_key,
            "dateHeading": date_heading,
            "dayLabel": day_label,
            "kickoffTs": kickoff_ts,
            "kickoffWib": kickoff_wib,
            "status": norm_status,
            "statusLabel": status_label,
            "home": _team_info(home_c),
            "away": _team_info(away_c),
            "venue": venue,
        }

    @router.get("/api/football")
    async def get_football_scores(
        scope: str = "all",
        league: str = "",
        mode: str = "all",
        refresh: bool = False,
    ) -> Dict[str, Any]:
        """Fetch local (Liga 1 ID) and international football schedules & scores via ESPN public API."""
        from datetime import datetime, timedelta, timezone

        sc = (scope or "all").lower().strip()
        lg = (league or "").lower().strip()
        md = (mode or "all").lower().strip()
        if sc not in ("all", "local", "intl"):
            sc = "all"
        if md not in ("all", "results", "upcoming", "live"):
            md = "all"

        selected_leagues = [
            item for item in _FOOTBALL_LEAGUES
            if (lg and item[0] == lg) or (not lg and (sc == "all" or item[2] == sc))
        ]
        if not selected_leagues:
            selected_leagues = [item for item in _FOOTBALL_LEAGUES if sc == "all" or item[2] == sc]

        cache_key = f"{sc}:{lg}:{md}"
        now = time.time()
        cached = _football_cache.get(cache_key)
        cache_ttl = 30 if (cached and cached.get("payload", {}).get("liveCount", 0) > 0) else _football_cache_ttl
        if not refresh and cached and (now - cached.get("timestamp", 0) < cache_ttl):
            return {**cached["payload"], "cached": True}

        wib = timezone(timedelta(hours=7))
        today_wib = datetime.now(wib).date()
        # ESPN soccer scoreboard rejects YYYYMMDD-YYYYMMDD ranges (HTTP 400).
        # Query the default matchday ("") plus specific single days in parallel
        # so Liga 1, live matches, recent completed scores, and upcoming weekend fixtures all appear.
        if md == "live":
            date_params = [""] + [(today_wib + timedelta(days=off)).strftime("%Y%m%d") for off in (-1, 0)]
        elif md == "results":
            date_params = [""] + [(today_wib + timedelta(days=off)).strftime("%Y%m%d") for off in (-2, -1)]
        elif md == "upcoming":
            date_params = [(today_wib + timedelta(days=off)).strftime("%Y%m%d") for off in (0, 1, 2, 3, 4, 5, 6)]
        else:
            date_params = [""] + [(today_wib + timedelta(days=off)).strftime("%Y%m%d") for off in (-2, -1, 0, 1, 2, 3, 4, 5, 6)]

        try:
            transport = httpx.AsyncHTTPTransport(local_address="0.0.0.0")
        except Exception:
            transport = None

        matches_by_id: Dict[str, Dict[str, Any]] = {}
        async with httpx.AsyncClient(
            timeout=9.0,
            transport=transport,
            follow_redirects=True,
            headers={"User-Agent": "OWS/3.0"},
        ) as client:
            async def _fetch_league_day(code: str, name: str, l_scope: str, d_param: str) -> List[Dict[str, Any]]:
                out: List[Dict[str, Any]] = []
                suffix = f"?dates={d_param}" if d_param else ""
                url = f"https://site.api.espn.com/apis/site/v2/sports/soccer/{code}/scoreboard{suffix}"
                try:
                    r = await client.get(url)
                    if r.status_code == 200:
                        data = r.json() or {}
                        for ev in data.get("events") or []:
                            norm = _normalize_espn_event(ev, code, name, l_scope)
                            if norm:
                                out.append(norm)
                except Exception as err:
                    logger.warning("Failed to fetch football %s (%s): %s", code, d_param, err)
                return out

            tasks = [
                _fetch_league_day(c, n, ls, dp)
                for c, n, ls in selected_leagues
                for dp in date_params
            ]
            fetched = await asyncio.gather(*tasks, return_exceptions=True)
            for res in fetched:
                if isinstance(res, list):
                    for m in res:
                        matches_by_id[m["id"]] = m

        # Keep current-year matches within a sensible recent window (last 14 days)
        # plus ALL upcoming scheduled matches so old archives don't bury new fixtures.
        min_date_key = (today_wib - timedelta(days=14)).strftime("%Y-%m-%d")
        matches: List[Dict[str, Any]] = [
            m for m in matches_by_id.values()
            if (not m.get("dateKey"))
            or (m["dateKey"].startswith(f"{today_wib.year}-") and (m["status"] != "finished" or m["dateKey"] >= min_date_key))
        ]

        live_all = [m for m in matches if m["status"] == "live"]
        live_count = len(live_all)
        if md == "live":
            matches = sorted(live_all, key=lambda m: -m["kickoffTs"])
        elif md == "results":
            matches = [m for m in matches if m["status"] in ("finished", "live")]
            matches.sort(key=lambda m: -m["kickoffTs"])
        elif md == "upcoming":
            matches = [m for m in matches if m["status"] in ("scheduled", "live")]
            matches.sort(key=lambda m: -m["kickoffTs"])
        else:
            matches = sorted(matches, key=lambda m: -m["kickoffTs"])

        # Cap at 120 without ever dropping live or upcoming matches
        if len(matches) > 120:
            keep = [m for m in matches if m["status"] in ("live", "scheduled")]
            past = [m for m in matches if m["status"] == "finished"]
            allow_past = max(0, 120 - len(keep))
            trimmed = keep + (past[:allow_past] if allow_past else [])
            matches = sorted(trimmed, key=lambda m: -m["kickoffTs"])

        payload = {
            "scope": sc,
            "league": lg,
            "mode": md,
            "year": today_wib.year,
            "liveCount": live_count,
            "leagues": [{"code": c, "name": n, "scope": s} for c, n, s in _FOOTBALL_LEAGUES],
            "matches": matches,
            "total": len(matches),
            "cached": False,
        }
        if matches:
            _football_cache[cache_key] = {"timestamp": now, "payload": payload}
        elif cached:
            return {**cached["payload"], "cached": True}
        return payload

    _github_cache = {
        "hype": {"timestamp": 0, "items": []},
        "new": {"timestamp": 0, "items": []},
    }
    _github_cache_ttl = 600  # 10 minutes cache

    @router.get("/api/github/trending")
    async def get_github_trending(tab: str = "hype", limit: int = 8, refresh: bool = False):
        nonlocal _github_cache
        active_tab = "new" if tab.lower() == "new" else "hype"
        now = time.time()
        tab_cache = _github_cache.get(active_tab, {"timestamp": 0, "items": []})

        if not refresh and (now - tab_cache["timestamp"] < _github_cache_ttl) and len(tab_cache["items"]) >= limit:
            return {
                "items": tab_cache["items"][:limit],
                "total": len(tab_cache["items"]),
                "cached": True,
                "tab": active_tab,
            }

        import datetime
        now_dt = datetime.datetime.now()
        if active_tab == "new":
            seven_days_ago = (now_dt - datetime.timedelta(days=7)).strftime("%Y-%m-%d")
            url = f"https://api.github.com/search/repositories?q=created:>{seven_days_ago}+stars:>5&sort=created&order=desc&per_page=15"
        else:
            thirty_days_ago = (now_dt - datetime.timedelta(days=30)).strftime("%Y-%m-%d")
            url = f"https://api.github.com/search/repositories?q=created:>{thirty_days_ago}&sort=stars&order=desc&per_page=15"

        repos = []
        try:
            async with httpx.AsyncClient(
                timeout=7.0,
                headers={"User-Agent": "Odysseus-App/1.0", "Accept": "application/vnd.github+json"},
            ) as client:
                r = await client.get(url)
                if r.status_code == 200:
                    data = r.json()
                    for it in data.get("items", []):
                        repos.append({
                            "name": it.get("name"),
                            "full_name": it.get("full_name"),
                            "owner": it.get("owner", {}).get("login"),
                            "avatar": it.get("owner", {}).get("avatar_url"),
                            "html_url": it.get("html_url"),
                            "description": it.get("description") or "Tidak ada deskripsi",
                            "language": it.get("language") or "Code",
                            "stars": it.get("stargazers_count", 0),
                            "forks": it.get("forks_count", 0),
                        })

                # Fallback jika repositori kurang dari 6
                if len(repos) < 6:
                    fallback_url = "https://api.github.com/search/repositories?q=stars:>5000&sort=stars&order=desc&per_page=15"
                    r2 = await client.get(fallback_url)
                    if r2.status_code == 200:
                        for it in r2.json().get("items", []):
                            fn = it.get("full_name")
                            if fn and not any(x["full_name"] == fn for x in repos):
                                repos.append({
                                    "name": it.get("name"),
                                    "full_name": fn,
                                    "owner": it.get("owner", {}).get("login"),
                                    "avatar": it.get("owner", {}).get("avatar_url"),
                                    "html_url": it.get("html_url"),
                                    "description": it.get("description") or "Tidak ada deskripsi",
                                    "language": it.get("language") or "Code",
                                    "stars": it.get("stargazers_count", 0),
                                    "forks": it.get("forks_count", 0),
                                })
        except Exception as err:
            logger.warning("Failed to fetch github %s: %s", active_tab, err)

        if repos:
            _github_cache[active_tab] = {"timestamp": now, "items": repos}
        elif tab_cache.get("items"):
            return {
                "items": tab_cache["items"][:limit],
                "total": len(tab_cache["items"]),
                "cached": True,
                "tab": active_tab,
            }

        return {
            "items": repos[:limit],
            "total": len(repos),
            "cached": False,
            "tab": active_tab,
        }

    return router
