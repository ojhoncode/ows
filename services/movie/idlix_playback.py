# -*- coding: utf-8 -*-
"""IDLIX Native HLS & Cloudflare Turnstile interactive playback service for OWS Cinema.

Ported from samdgea/idlix-androidtv (IdlixRepository, ApiClient, TurnstileVerificationView):
  1. Resolves movie or series episode identifiers against IDLIX JSON API.
  2. Negotiates /api/watch/play-info/{movie|episode}/{id} gateToken, origin, did cookie, and countdown.
  3. Surfaces Cloudflare Turnstile verification challenge (siteKey, action, originUrl) for visible user completion.
  4. Claims session (/api/watch/session/claim) with pending-retry and redeems Majorplay HLS master playlist.
"""

from __future__ import annotations

import base64
import json
import logging
import os
import re
import time
import uuid
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import quote, urlparse

import httpx

logger = logging.getLogger(__name__)

IDLIX_BASE_URL = os.getenv("IDLIX_BASE_URL", "https://z4.idlixku.com").rstrip("/")
IDLIX_MIRROR_URLS = [
    IDLIX_BASE_URL,
    "https://z4.idlixku.com",
    "https://z3.idlixku.com",
    "https://tv.idlixku.com",
]
MAJORPLAY_REDEEM_URL = os.getenv("MAJORPLAY_API_URL", "https://e2e.majorplay.net/api/play")

# Documented Cloudflare Turnstile interactive testing sitekey (always passes after widget render).
TURNSTILE_TEST_SITE_KEY = "1x00000000000000000000AA"
SANDBOX_TEST_HLS_URL = "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8"

CLIENT_USER_AGENT = "Idlix-Client/1.0"
PLAYBACK_CACHE_TTL_SEC = 3600
TARGET_CACHE_TTL_SEC = 1800
GATE_SESSION_TTL_SEC = 900

_DEVICE_ID: str = uuid.uuid4().hex
_ORIGIN_COOKIES: Dict[str, Dict[str, str]] = {}
_PLAYBACK_CACHE: Dict[str, Dict[str, Any]] = {}
_TARGET_CACHE: Dict[str, Dict[str, Any]] = {}
_GATE_SESSIONS: Dict[str, Dict[str, Any]] = {}


def clear_idlix_caches() -> None:
    """Clears in-memory target, gate session, and resolved playback caches."""
    _PLAYBACK_CACHE.clear()
    _TARGET_CACHE.clear()
    _GATE_SESSIONS.clear()


def get_device_id() -> str:
    return _DEVICE_ID


def set_device_id(new_did: str) -> None:
    global _DEVICE_ID
    cleaned = (new_did or "").strip()
    if cleaned:
        _DEVICE_ID = cleaned


def _extract_origin(url: str) -> str:
    parsed = urlparse(url)
    if not parsed.scheme or not parsed.netloc:
        return IDLIX_BASE_URL
    return f"{parsed.scheme}://{parsed.netloc}"


def _upsert_cookie(origin_or_url: str, name: str, value: str) -> None:
    if not name or not value:
        return
    origin = _extract_origin(origin_or_url)
    bucket = _ORIGIN_COOKIES.setdefault(origin, {})
    bucket[name] = value


def extract_did_from_gate_token(gate_token: str) -> Optional[str]:
    """Extracts device owner ID (`d:<did>`) from base64url segment 0 of gateToken."""
    raw = (gate_token or "").strip()
    if not raw or "." not in raw:
        return None
    seg0 = raw.split(".", 1)[0]
    pad = "=" * ((4 - (len(seg0) % 4)) % 4)
    try:
        decoded = base64.urlsafe_b64decode(seg0 + pad).decode("utf-8", errors="ignore")
        match = re.search(r'"owner"\s*:\s*"d:([^"]+)"', decoded)
        if match:
            return match.group(1).strip() or None
    except Exception:
        return None
    return None


def build_claim_payload(gate_token: str, verification_token: Optional[str] = None) -> Dict[str, Any]:
    """Builds ClaimRequest body, omitting verificationToken when absent."""
    payload: Dict[str, Any] = {"gateToken": gate_token}
    clean_tok = (verification_token or "").strip()
    if clean_tok:
        payload["verificationToken"] = clean_tok
    return payload


def build_redeem_candidate_urls(raw_redeem_url: str, base_url: str = IDLIX_BASE_URL) -> List[str]:
    """Builds ordered redeem endpoints matching IdlixRepository.buildRedeemCandidateUrls."""
    clean_base = (base_url or IDLIX_BASE_URL).strip().rstrip("/")
    trimmed = (raw_redeem_url or "").strip()
    candidates: List[str] = []

    def _add(u: str) -> None:
        if u and u not in candidates:
            candidates.append(u)

    if trimmed:
        lower = trimmed.lower()
        if lower.startswith("http://") or lower.startswith("https://"):
            if "idlix" in lower and "/watch/" in trimmed and "/api/watch/" not in trimmed:
                _add(trimmed.replace("/watch/", "/api/watch/", 1))
            _add(trimmed)
        elif trimmed.startswith("/api/"):
            _add(f"{clean_base}{trimmed}")
        elif trimmed.startswith("api/"):
            _add(f"{clean_base}/{trimmed}")
        elif trimmed.startswith("/"):
            _add(f"{clean_base}/api{trimmed}")
            _add(f"{clean_base}{trimmed}")
        else:
            _add(f"{clean_base}/api/{trimmed}")
            _add(f"{clean_base}/{trimmed}")

    _add(f"{clean_base}/api/watch/session/redeem")
    _add(MAJORPLAY_REDEEM_URL)
    return candidates


def _safe_js_json(val: str) -> str:
    return (
        json.dumps(val)
        .replace("<", "\\u003c")
        .replace(">", "\\u003e")
        .replace("&", "\\u0026")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")
    )


def build_turnstile_html(site_key: str, action: str = "play", nonce: str = "") -> str:
    """Builds visible Cloudflare Turnstile verification HTML for desktop WebView2 or sandbox frame."""
    raw_key = (site_key or "").strip()
    raw_action = ((action or "play").strip() or "play")
    safe_key = raw_key if re.fullmatch(r"[A-Za-z0-9_-]{1,128}", raw_key) else ""
    safe_action = raw_action if re.fullmatch(r"[A-Za-z0-9_-]{1,64}", raw_action) else "play"
    safe_nonce = re.sub(r"[^A-Za-z0-9+/=_-]", "", str(nonce or ""))
    nonce_attr = f' nonce="{safe_nonce}"' if safe_nonce else ""
    quoted_key = _safe_js_json(safe_key)
    quoted_action = _safe_js_json(safe_action)
    return f"""<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Verifikasi Pemutaran</title>
  <style>
    html, body {{
      margin: 0;
      padding: 0;
      background: #1e2227;
      color: #e6edf3;
      font-family: 'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
    }}
    .verify-card {{
      background: #252930;
      border: 1px solid #333842;
      border-radius: 10px;
      padding: 20px 22px;
      width: min(370px, calc(100vw - 28px));
      box-sizing: border-box;
      text-align: center;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.25);
    }}
    .verify-title {{
      margin: 0 0 6px;
      font-size: 16px;
      font-weight: 700;
      color: #e6edf3;
    }}
    .verify-desc {{
      margin: 0 0 16px;
      font-size: 13px;
      line-height: 1.45;
      color: #9da5b4;
    }}
    #turnstile-container {{
      min-height: 72px;
      display: flex;
      align-items: center;
      justify-content: center;
    }}
    .verify-status {{
      margin-top: 10px;
      font-size: 12px;
      color: #9da5b4;
      min-height: 18px;
    }}
    .verify-actions {{
      margin-top: 14px;
      display: flex;
      justify-content: center;
      gap: 10px;
    }}
    .verify-btn {{
      min-height: 40px;
      padding: 8px 16px;
      border-radius: 6px;
      border: 1px solid #333842;
      background: #1e2227;
      color: #e6edf3;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }}
    .verify-btn:hover {{
      border-color: #e06c75;
    }}
    .verify-btn:focus-visible {{
      outline: 2px solid #e06c75;
      outline-offset: 2px;
    }}
  </style>
  <script{nonce_attr}>
    var _delivered = false;
    function _notifyToken(token) {{
      if (_delivered || !token) return;
      _delivered = true;
      var st = document.getElementById("verify-status");
      if (st) st.textContent = "Verifikasi selesai. Melanjutkan pemutaran...";
      try {{
        if (window.pywebview && window.pywebview.api && typeof window.pywebview.api.on_token === "function") {{
          window.pywebview.api.on_token(token);
        }}
      }} catch (_) {{}}
      try {{
        if (window.IdlixTurnstile && typeof window.IdlixTurnstile.onToken === "function") {{
          window.IdlixTurnstile.onToken(token);
        }}
      }} catch (_) {{}}
      try {{
        if (window.parent && window.parent !== window) {{
          window.parent.postMessage({{ type: "OWS_TURNSTILE_TOKEN", token: token }}, "*");
        }}
      }} catch (_) {{}}
    }}

    function _notifyError(code) {{
      var clean = String(code || "verification_error");
      var st = document.getElementById("verify-status");
      if (st) st.textContent = "Verifikasi gagal (" + clean + "). Silakan coba lagi.";
      try {{
        if (window.pywebview && window.pywebview.api && typeof window.pywebview.api.on_error === "function") {{
          window.pywebview.api.on_error(clean);
        }}
      }} catch (_) {{}}
      try {{
        if (window.IdlixTurnstile && typeof window.IdlixTurnstile.onError === "function") {{
          window.IdlixTurnstile.onError(clean);
        }}
      }} catch (_) {{}}
      try {{
        if (window.parent && window.parent !== window) {{
          window.parent.postMessage({{ type: "OWS_TURNSTILE_ERROR", code: clean }}, "*");
        }}
      }} catch (_) {{}}
    }}

    function _cancelVerify() {{
      try {{
        if (window.pywebview && window.pywebview.api && typeof window.pywebview.api.on_cancel === "function") {{
          window.pywebview.api.on_cancel();
        }}
      }} catch (_) {{}}
      try {{
        if (window.parent && window.parent !== window) {{
          window.parent.postMessage({{ type: "OWS_TURNSTILE_CANCEL" }}, "*");
        }}
      }} catch (_) {{}}
    }}

    window.onTurnstileReady = function() {{
      try {{
        if (!window.turnstile) {{
          _notifyError("turnstile_unavailable");
          return;
        }}
        var st = document.getElementById("verify-status");
        if (st) st.textContent = "Silakan centang kotak verifikasi di atas.";
        var widgetId = window.turnstile.render("#turnstile-container", {{
          sitekey: {quoted_key},
          action: {quoted_action},
          theme: "dark",
          appearance: "always",
          callback: function(token) {{
            _notifyToken(token);
          }},
          "error-callback": function(code) {{
            _notifyError(code || "turnstile_error");
          }},
          "expired-callback": function() {{
            _notifyError("token_expired");
          }}
        }});
        var pollTimer = setInterval(function() {{
          if (_delivered) {{
            clearInterval(pollTimer);
            return;
          }}
          try {{
            var resp = window.turnstile && window.turnstile.getResponse ? window.turnstile.getResponse(widgetId) : "";
            if (resp) {{
              clearInterval(pollTimer);
              _notifyToken(resp);
            }}
          }} catch (_) {{}}
        }}, 400);
      }} catch (e) {{
        _notifyError(e && e.message ? e.message : "render_error");
      }}
    }};

    document.addEventListener("DOMContentLoaded", function() {{
      var reloadBtn = document.getElementById("verify-reload-btn");
      var cancelBtn = document.getElementById("verify-cancel-btn");
      var tsScript = document.getElementById("cf-turnstile-script");
      if (reloadBtn) reloadBtn.addEventListener("click", function() {{ location.reload(); }});
      if (cancelBtn) cancelBtn.addEventListener("click", function() {{ _cancelVerify(); }});
      if (tsScript) tsScript.addEventListener("error", function() {{ _notifyError("script_load_failed"); }});
    }});
  </script>
  <script id="cf-turnstile-script"{nonce_attr}
          src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onTurnstileReady"
          async defer></script>
</head>
<body>
  <div class="verify-card" role="dialog" aria-labelledby="verify-title" aria-describedby="verify-desc">
    <h1 class="verify-title" id="verify-title">Verifikasi Keamanan Pemutaran</h1>
    <p class="verify-desc" id="verify-desc">Selesaikan pemeriksaan Cloudflare Turnstile di bawah ini untuk memutar stream HLS.</p>
    <div id="turnstile-container"></div>
    <div class="verify-status" id="verify-status">Memuat widget verifikasi...</div>
    <div class="verify-actions">
      <button type="button" class="verify-btn" id="verify-reload-btn">Muat Ulang</button>
      <button type="button" class="verify-btn" id="verify-cancel-btn">Batalkan</button>
    </div>
  </div>
</body>
</html>"""


def _http_request_idlix(
    url: str,
    method: str = "GET",
    json_body: Optional[Dict[str, Any]] = None,
    origin: Optional[str] = None,
    referer: Optional[str] = None,
    did_cookie: Optional[str] = None,
    timeout: float = 8.0,
) -> Tuple[int, str, Dict[str, Any]]:
    """Executes an HTTP request to IDLIX or Majorplay API, syncing persistent did cookies."""
    host_origin = (origin or _extract_origin(url)).rstrip("/")
    headers: Dict[str, str] = {
        "Accept": "application/json, text/plain, */*",
        "User-Agent": CLIENT_USER_AGENT,
        "Origin": host_origin,
        "Referer": referer or f"{host_origin}/",
    }

    include_did = "idlix" in url.lower() or "/api/watch/" in url or "/api/playback/" in url
    cookies: Dict[str, str] = {}
    saved_cookies = _ORIGIN_COOKIES.get(host_origin) or {}
    cookies.update(saved_cookies)
    if include_did:
        effective_did = (did_cookie or cookies.get("did") or get_device_id()).strip()
        if effective_did:
            cookies["did"] = effective_did
            _upsert_cookie(host_origin, "did", effective_did)

    with httpx.Client(timeout=timeout, follow_redirects=True) as client:
        if method.upper() == "POST":
            resp = client.post(url, json=json_body, headers=headers, cookies=cookies)
        else:
            resp = client.get(url, headers=headers, cookies=cookies)

    final_url = str(resp.url)
    final_origin = _extract_origin(final_url)

    for sc in resp.headers.get_list("set-cookie"):
        m = re.search(r"did=([a-fA-F0-9]{16,64})", sc)
        if m:
            server_did = m.group(1)
            set_device_id(server_did)
            _upsert_cookie(final_origin, "did", server_did)

    try:
        data = resp.json()
        if not isinstance(data, dict):
            data = {"data": data}
    except Exception:
        data = {"error": resp.text[:300] if resp.text else f"HTTP {resp.status_code}"}

    return resp.status_code, final_url, data


def _clean_title_for_match(title: str) -> str:
    base = re.sub(r"\s*-\s*S\d+\s*:\s*E\d+.*$", "", str(title or ""), flags=re.IGNORECASE)
    base = re.sub(r"\(\d{4}\)", "", base)
    base = re.sub(r"[^a-z0-9]+", " ", base.lower())
    return " ".join(base.split())


def resolve_idlix_target(
    content_type: str,
    content_id: str,
    content_title: Optional[str] = None,
    slug: Optional[str] = None,
    season: int = 1,
    episode: int = 1,
    tmdb_id: Optional[Any] = None,
    imdb_id: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """Resolves a Cinema item (Cinemeta/2Embed or native IDLIX slug) to an IDLIX movie/episode ID."""
    is_series = content_type in ("tv_series", "series", "episode")
    cache_key = f"target:{is_series}:{content_id}:{slug}:{season}:{episode}:{tmdb_id}:{imdb_id}:{content_title}"
    cached_entry = _TARGET_CACHE.get(cache_key)
    if cached_entry and time.time() < cached_entry["expires_at"]:
        return cached_entry["data"]

    candidate_slug = (slug or content_id or "").strip()
    is_external_id = (
        not candidate_slug
        or candidate_slug.startswith("tt")
        or candidate_slug.startswith("tmdb-")
        or candidate_slug.startswith("tmdb:")
        or candidate_slug.isdigit()
    )

    matched_slug: Optional[str] = None
    matched_id: Optional[str] = None
    matched_title: str = (content_title or "").strip() or "Video"

    bases: List[str] = []
    for b in IDLIX_MIRROR_URLS:
        clean_b = b.rstrip("/")
        if clean_b and clean_b not in bases:
            bases.append(clean_b)

    active_base = bases[0]

    # 1. Direct IDLIX slug lookup when slug is already an IDLIX slug
    if not is_external_id:
        endpoint = f"/api/series/{quote(candidate_slug, safe='')}" if is_series else f"/api/movies/{quote(candidate_slug, safe='')}"
        for base in bases[:2]:
            try:
                code, final_url, data = _http_request_idlix(f"{base}{endpoint}", timeout=3.5)
                if code == 200 and isinstance(data, dict) and (data.get("id") or data.get("slug")):
                    active_base = _extract_origin(final_url)
                    matched_slug = str(data.get("slug") or candidate_slug)
                    matched_id = str(data.get("id") or "")
                    matched_title = str(data.get("title") or data.get("name") or matched_title)
                    break
            except Exception:
                continue

    # 2. Search IDLIX by title when coming from Cinemeta / TMDB / IMDb catalog
    if not matched_slug and content_title:
        clean_q = re.sub(r"\s*-\s*S\d+\s*:\s*E\d+.*$", "", content_title, flags=re.IGNORECASE).strip()
        norm_wanted = _clean_title_for_match(clean_q)
        if clean_q:
            for base in bases[:2]:
                try:
                    code, final_url, sdata = _http_request_idlix(
                        f"{base}/api/search?q={quote(clean_q)}",
                        timeout=3.5,
                    )
                    if code != 200 or not isinstance(sdata, dict):
                        continue
                    active_base = _extract_origin(final_url)
                    results = sdata.get("results") or sdata.get("data") or []
                    if not isinstance(results, list):
                        continue

                    best_item = None
                    best_rank = 99
                    for item in results:
                        if not isinstance(item, dict):
                            continue
                        itype = str(item.get("contentType") or item.get("type") or "").lower()
                        item_is_series = itype in ("tv_series", "series", "tv") or ("firstAirDate" in item and not item.get("releaseDate"))
                        if item_is_series != is_series:
                            continue

                        if tmdb_id and str(item.get("tmdbId") or item.get("tmdb_id") or "") == str(tmdb_id):
                            best_item = item
                            best_rank = 0
                            break
                        if imdb_id and str(item.get("imdbId") or item.get("imdb_id") or "") == str(imdb_id):
                            best_item = item
                            best_rank = 0
                            break

                        it_norm = _clean_title_for_match(str(item.get("title") or item.get("name") or ""))
                        if it_norm and it_norm == norm_wanted and best_rank > 1:
                            best_item = item
                            best_rank = 1
                        elif it_norm and norm_wanted and norm_wanted in it_norm and best_rank > 2:
                            best_item = item
                            best_rank = 2

                    if best_item:
                        matched_slug = str(best_item.get("slug") or "")
                        matched_id = str(best_item.get("id") or "")
                        matched_title = str(best_item.get("title") or best_item.get("name") or matched_title)
                        break
                except Exception:
                    continue

    if not matched_slug and not matched_id:
        _TARGET_CACHE[cache_key] = {"data": None, "expires_at": time.time() + 300}
        return None

    target_result: Optional[Dict[str, Any]] = None
    if not is_series:
        if not matched_id and matched_slug:
            try:
                code, _, mdata = _http_request_idlix(
                    f"{active_base}/api/movies/{quote(matched_slug, safe='')}",
                    timeout=3.5,
                )
                if code == 200 and isinstance(mdata, dict) and mdata.get("id"):
                    matched_id = str(mdata["id"])
                    matched_title = str(mdata.get("title") or matched_title)
            except Exception:
                pass
        if matched_id:
            target_result = {
                "targetType": "movie",
                "targetId": matched_id,
                "slug": matched_slug or matched_id,
                "title": matched_title,
                "baseOrigin": active_base,
            }
    else:
        ep_id: Optional[str] = None
        if matched_slug:
            try:
                code, _, ep_resp = _http_request_idlix(
                    f"{active_base}/api/series/{quote(matched_slug, safe='')}/season/{int(season)}/episode/{int(episode)}",
                    timeout=3.5,
                )
                if code == 200 and isinstance(ep_resp, dict):
                    ep_obj = ep_resp.get("episode") if isinstance(ep_resp.get("episode"), dict) else ep_resp
                    if isinstance(ep_obj, dict) and ep_obj.get("id"):
                        ep_id = str(ep_obj["id"])
            except Exception:
                pass

            if not ep_id:
                try:
                    code, _, s_resp = _http_request_idlix(
                        f"{active_base}/api/series/{quote(matched_slug, safe='')}",
                        timeout=3.5,
                    )
                    if code == 200 and isinstance(s_resp, dict):
                        def_eps = ((s_resp.get("defaultSeason") or {}).get("episodes")) or []
                        for ep_item in def_eps:
                            if isinstance(ep_item, dict) and int(ep_item.get("episodeNumber") or 0) == int(episode):
                                ep_id = str(ep_item.get("id") or "")
                                break
                        if not ep_id and def_eps and isinstance(def_eps[0], dict):
                            ep_id = str(def_eps[0].get("id") or "")
                except Exception:
                    pass

        if ep_id:
            target_result = {
                "targetType": "episode",
                "targetId": ep_id,
                "slug": matched_slug or ep_id,
                "title": f"{matched_title} - S{season}:E{episode}" if f"S{season}" not in matched_title else matched_title,
                "baseOrigin": active_base,
            }

    _TARGET_CACHE[cache_key] = {
        "data": target_result,
        "expires_at": time.time() + (TARGET_CACHE_TTL_SEC if target_result else 300),
    }
    return target_result


def _playback_cache_key(target_type: str, target_id: str) -> str:
    return f"guest:{target_type}:{target_id}"


def _get_cached_playback(target_type: str, target_id: str) -> Optional[Dict[str, Any]]:
    entry = _PLAYBACK_CACHE.get(_playback_cache_key(target_type, target_id))
    if not entry:
        return None
    if time.time() > entry["expires_at"]:
        _PLAYBACK_CACHE.pop(_playback_cache_key(target_type, target_id), None)
        return None
    return entry["data"]


def _set_cached_playback(target_type: str, target_id: str, playback: Dict[str, Any]) -> None:
    _PLAYBACK_CACHE[_playback_cache_key(target_type, target_id)] = {
        "data": playback,
        "expires_at": time.time() + PLAYBACK_CACHE_TTL_SEC,
    }


def probe_idlix_source(
    content_type: str,
    content_id: str,
    content_title: Optional[str] = None,
    slug: Optional[str] = None,
    season: int = 1,
    episode: int = 1,
    tmdb_id: Optional[Any] = None,
    imdb_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Fast pre-flight availability check for Hybrid Server 1 (IDLIX Native HLS)."""
    try:
        target = resolve_idlix_target(
            content_type=content_type,
            content_id=content_id,
            content_title=content_title,
            slug=slug,
            season=season,
            episode=episode,
            tmdb_id=tmdb_id,
            imdb_id=imdb_id,
        )
    except Exception as exc:
        logger.debug("[IdlixPlayback] Target probe skipped: %s", exc)
        target = None

    if not target:
        return {
            "available": False,
            "gateRequired": False,
            "cachedPlayback": None,
            "target": None,
        }

    cached = _get_cached_playback(target["targetType"], target["targetId"])
    if cached:
        return {
            "available": True,
            "gateRequired": False,
            "cachedPlayback": cached,
            "target": target,
        }

    return {
        "available": True,
        "gateRequired": True,
        "cachedPlayback": None,
        "target": target,
    }


def _format_limit_error(err: Dict[str, Any]) -> str:
    msg = str(err.get("error") or "").strip()
    if msg:
        return msg
    wait_sec = int(err.get("retryAfter") or 60)
    scope = str(err.get("scope") or "").strip()
    if scope == "guest":
        return f"Batas tontonan tamu tercapai. Coba lagi dalam {wait_sec} detik."
    if scope == "network":
        return f"Batas pemutaran jaringan tercapai. Coba lagi dalam {wait_sec} detik."
    if scope == "account_daily":
        return "Batas pemutaran harian akun tercapai."
    return "Batas pemutaran tercapai. Silakan coba lagi nanti."


def _normalize_subtitles(raw_subs: Any) -> List[Dict[str, Any]]:
    parsed: List[Dict[str, Any]] = []
    if not isinstance(raw_subs, list):
        return parsed
    for sub in raw_subs:
        if not isinstance(sub, dict):
            continue
        raw_path = str(sub.get("path") or sub.get("url") or "").strip()
        if not raw_path:
            continue
        lang_raw = str(sub.get("lang") or "id").strip().lower()
        label_raw = str(sub.get("label") or "Indonesian").strip()
        is_indo = lang_raw in ("id", "ind", "in") or "indo" in label_raw.lower()
        proxied = (
            raw_path
            if raw_path.startswith("/api/movie/")
            else f"/api/movie/playback/sub.vtt?url={quote(raw_path, safe='')}"
        )
        parsed.append({
            "label": label_raw,
            "lang": "ind" if is_indo else lang_raw,
            "url": proxied,
            "rawUrl": raw_path,
            "type": "vtt",
            "is_default": is_indo,
        })
    parsed.sort(key=lambda x: 0 if x.get("is_default") else 1)
    return parsed


def prepare_idlix_playback(
    content_type: str,
    content_id: str,
    content_title: Optional[str] = None,
    slug: Optional[str] = None,
    season: int = 1,
    episode: int = 1,
    tmdb_id: Optional[Any] = None,
    imdb_id: Optional[str] = None,
    test_mode: bool = False,
) -> Dict[str, Any]:
    """Step 1: Fetches play-info gateToken, countdown, resolved origin, and Turnstile challenge."""
    if test_mode:
        session_id = uuid.uuid4().hex[:16]
        did = get_device_id()
        gate_tok = "sandbox_gate_token"
        _GATE_SESSIONS[session_id] = {
            "sessionId": session_id,
            "testMode": True,
            "gateToken": gate_tok,
            "resolvedOrigin": "",
            "deviceId": did,
            "targetType": "movie",
            "targetId": content_id or "sandbox",
            "title": content_title or "Turnstile Sandbox Stream",
            "verification": {
                "siteKey": TURNSTILE_TEST_SITE_KEY,
                "action": "play",
            },
            "expiresAt": time.time() + GATE_SESSION_TTL_SEC,
        }
        return {
            "status": "gate",
            "testMode": True,
            "sessionId": session_id,
            "gateToken": gate_tok,
            "originUrl": "",
            "deviceId": did,
            "countdownSec": 3,
            "viewerTier": "guest",
            "maxHeight": 1080,
            "verification": {
                "required": True,
                "siteKey": TURNSTILE_TEST_SITE_KEY,
                "action": "play",
                "originUrl": "",
            },
        }

    target = resolve_idlix_target(
        content_type=content_type,
        content_id=content_id,
        content_title=content_title,
        slug=slug,
        season=season,
        episode=episode,
        tmdb_id=tmdb_id,
        imdb_id=imdb_id,
    )
    if not target:
        raise LookupError("Konten ini tidak ditemukan di katalog IDLIX.")

    target_type = target["targetType"]
    target_id = target["targetId"]
    cached = _get_cached_playback(target_type, target_id)
    if cached:
        return {
            "status": "ready",
            "testMode": False,
            "cached": True,
            "countdownSec": 0,
            "playback": cached,
        }

    base_origin = (target.get("baseOrigin") or IDLIX_BASE_URL).rstrip("/")
    play_info_path = (
        f"/api/watch/play-info/episode/{quote(target_id, safe='')}"
        if target_type == "episode"
        else f"/api/watch/play-info/movie/{quote(target_id, safe='')}"
    )

    code, final_url, play_info = _http_request_idlix(f"{base_origin}{play_info_path}", timeout=8.0)
    if code != 200 or not isinstance(play_info, dict):
        err_msg = str((play_info or {}).get("error") or f"Gagal memperoleh info pemutaran (HTTP {code})")
        raise RuntimeError(err_msg)

    gate_token = str(play_info.get("gateToken") or "").strip()
    if not gate_token:
        raise RuntimeError("Gagal memperoleh token pemutaran dari server.")

    resolved_origin = _extract_origin(final_url).rstrip("/")
    server_now = int(play_info.get("serverNow") or 0)
    unlock_at = int(play_info.get("unlockAt") or 0)
    if server_now > 0 and unlock_at > server_now:
        diff_ms = unlock_at - server_now
    else:
        diff_ms = 15000
    countdown_sec = max(0, min(60, int(diff_ms // 1000)))

    active_did = extract_did_from_gate_token(gate_token) or get_device_id()
    if active_did:
        _upsert_cookie(resolved_origin, "did", active_did)

    raw_verif = play_info.get("verification") if isinstance(play_info.get("verification"), dict) else {}
    site_key = str((raw_verif or {}).get("siteKey") or "").strip()
    action = str((raw_verif or {}).get("action") or "play").strip() or "play"

    session_id = uuid.uuid4().hex[:16]
    _GATE_SESSIONS[session_id] = {
        "sessionId": session_id,
        "testMode": False,
        "gateToken": gate_token,
        "resolvedOrigin": resolved_origin,
        "deviceId": active_did,
        "targetType": target_type,
        "targetId": target_id,
        "title": target.get("title") or content_title or "Video",
        "verification": {
            "siteKey": site_key,
            "action": action,
        },
        "expiresAt": time.time() + GATE_SESSION_TTL_SEC,
    }

    return {
        "status": "gate",
        "testMode": False,
        "sessionId": session_id,
        "gateToken": gate_token,
        "originUrl": f"{resolved_origin}/",
        "deviceId": active_did,
        "countdownSec": countdown_sec,
        "viewerTier": str(play_info.get("viewerTier") or "guest"),
        "maxHeight": int(play_info.get("maxHeight") or 720),
        "verification": {
            "required": bool(site_key),
            "siteKey": site_key,
            "action": action,
            "originUrl": f"{resolved_origin}/",
        },
    }


def claim_idlix_playback(
    session_id: str,
    verification_token: Optional[str] = None,
) -> Dict[str, Any]:
    """Step 2: Claims watch session (with user-completed Turnstile token) and redeems native HLS URL."""
    sess = _GATE_SESSIONS.get((session_id or "").strip())
    if not sess or time.time() > sess.get("expiresAt", 0):
        _GATE_SESSIONS.pop((session_id or "").strip(), None)
        raise LookupError("Sesi pemutaran tidak ditemukan atau sudah kedaluwarsa. Silakan ulangi pemutaran.")

    if sess.get("testMode"):
        clean_tok = (verification_token or "").strip()
        if not clean_tok:
            return {
                "status": "verification_required",
                "code": "VERIFICATION_REQUIRED",
                "error": "Selesaikan verifikasi Cloudflare Turnstile terlebih dahulu.",
                "deviceId": sess["deviceId"],
                "verification": {
                    "required": True,
                    "siteKey": TURNSTILE_TEST_SITE_KEY,
                    "action": "play",
                    "originUrl": "",
                },
            }
        _GATE_SESSIONS.pop(session_id, None)
        return {
            "status": "ok",
            "testMode": True,
            "streamType": "hls",
            "title": sess.get("title") or "Turnstile Sandbox Stream",
            "hlsMasterUrl": SANDBOX_TEST_HLS_URL,
            "rawHlsUrl": SANDBOX_TEST_HLS_URL,
            "subtitles": [],
            "durationSec": 634,
            "videoId": "sandbox-turnstile-hls",
            "viewerTier": "guest",
            "maxHeight": 1080,
        }

    resolved_origin = sess["resolvedOrigin"]
    gate_token = sess["gateToken"]
    active_did = sess["deviceId"]
    claim_url = f"{resolved_origin}/api/watch/session/claim"

    valid_claim: Optional[Dict[str, Any]] = None
    transient_failures = 0
    current_token = (verification_token or "").strip() or None

    for _attempt in range(1, 13):
        try:
            code, _, body = _http_request_idlix(
                claim_url,
                method="POST",
                json_body=build_claim_payload(gate_token, current_token),
                origin=resolved_origin,
                referer=f"{resolved_origin}/",
                did_cookie=active_did,
                timeout=10.0,
            )
        except Exception as exc:
            transient_failures += 1
            if transient_failures >= 3:
                raise RuntimeError(f"Gagal menghubungi server klaim pemutaran: {exc}") from exc
            time.sleep(0.6)
            continue

        if 200 <= code < 300:
            kind = str(body.get("kind") or "")
            claim_val = str(body.get("claim") or "").strip()
            if kind == "pentos" and claim_val:
                valid_claim = body
                break
            if kind == "pending":
                rem_ms = int(body.get("remainingMs") or 400)
                wait_s = max(0.25, min(5.0, (rem_ms + 125) / 1000.0))
                time.sleep(wait_s)
                continue
            time.sleep(0.6)
            continue

        err_code = str(body.get("code") or "").strip()
        if err_code == "VERIFICATION_REQUIRED":
            saved_verif = sess.get("verification") or {}
            site_key = str(saved_verif.get("siteKey") or body.get("siteKey") or "").strip()
            action = str(saved_verif.get("action") or "play").strip() or "play"
            if site_key:
                sess["verification"] = {"siteKey": site_key, "action": action}
                return {
                    "status": "verification_required",
                    "code": "VERIFICATION_REQUIRED",
                    "error": str(body.get("error") or "Verifikasi keamanan diperlukan untuk memutar video."),
                    "deviceId": active_did,
                    "verification": {
                        "required": True,
                        "siteKey": site_key,
                        "action": action,
                        "originUrl": f"{resolved_origin}/",
                    },
                }
            raise RuntimeError(str(body.get("error") or "Verifikasi keamanan diperlukan untuk memutar video."))

        if err_code == "VERIFICATION_UNAVAILABLE":
            raise RuntimeError(str(body.get("error") or "Verifikasi pemutaran sedang tidak tersedia. Silakan coba lagi."))

        if err_code == "PLAYBACK_TITLE_LIMIT":
            raise RuntimeError(_format_limit_error(body))

        if 400 <= code < 500 and code != 429:
            raise RuntimeError(str(body.get("error") or f"Gagal mengklaim sesi pemutaran (HTTP {code})."))

        transient_failures += 1
        if transient_failures >= 4:
            raise RuntimeError(str(body.get("error") or f"Gagal mengklaim sesi pemutaran (HTTP {code})."))
        time.sleep(0.6)

    if not valid_claim or not str(valid_claim.get("claim") or "").strip():
        raise RuntimeError("Gagal mengklaim sesi pemutaran. Silakan coba lagi.")

    redeem_candidates = build_redeem_candidate_urls(
        str(valid_claim.get("redeemUrl") or ""),
        base_url=resolved_origin,
    )
    redeem_res: Optional[Dict[str, Any]] = None
    for candidate_url in redeem_candidates:
        try:
            include_did = candidate_url.startswith(resolved_origin) or "idlix" in candidate_url.lower()
            r_code, _, r_body = _http_request_idlix(
                candidate_url,
                method="POST",
                json_body={"claim": str(valid_claim["claim"]), "mode": "browser"},
                origin=resolved_origin,
                referer=f"{resolved_origin}/",
                did_cookie=active_did if include_did else None,
                timeout=10.0,
            )
            if 200 <= r_code < 300 and str(r_body.get("url") or "").strip():
                redeem_res = r_body
                break
        except Exception:
            continue

    if not redeem_res or not str(redeem_res.get("url") or "").strip():
        raise RuntimeError("Gagal mengambil master playlist HLS dari CDN.")

    raw_hls_url = str(redeem_res["url"]).strip()
    proxied_hls_url = f"/api/movie/playback/manifest.m3u8?url={quote(raw_hls_url, safe='')}"
    subtitles = _normalize_subtitles(redeem_res.get("subtitles"))

    resolved_payload = {
        "status": "ok",
        "streamType": "hls",
        "title": str(valid_claim.get("title") or sess.get("title") or "Video"),
        "hlsMasterUrl": proxied_hls_url,
        "rawHlsUrl": raw_hls_url,
        "subtitles": subtitles,
        "durationSec": int(valid_claim.get("durationSec") or 0),
        "videoId": str(valid_claim.get("videoId") or redeem_res.get("videoId") or ""),
        "viewerTier": str(valid_claim.get("viewerTier") or "guest"),
        "maxHeight": int(valid_claim.get("maxHeight") or 720),
    }

    _set_cached_playback(sess["targetType"], sess["targetId"], resolved_payload)
    _GATE_SESSIONS.pop(session_id, None)
    return resolved_payload
