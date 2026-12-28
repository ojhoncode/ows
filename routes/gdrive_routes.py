"""Google Drive integration routes - OAuth flow, file browsing, import."""

import asyncio
import html
import json
import logging
import os
import re
import secrets
import time
from typing import Optional
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, HTTPException, Query, Request, File, UploadFile, Form
from fastapi.responses import HTMLResponse
from pydantic import BaseModel

from core.atomic_io import atomic_write_json
from src.constants import DATA_DIR
from src.secret_storage import encrypt, decrypt

logger = logging.getLogger(__name__)

GDRIVE_CREDS_FILE = os.path.join(DATA_DIR, "gdrive_credentials.json")

# Google OAuth2 endpoints
GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_DRIVE_API = "https://www.googleapis.com/drive/v3"

SCOPES = "https://www.googleapis.com/auth/drive"


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

# Pending OAuth2 states -> (redirect_uri, expires_at) so /callback always
# exchanges the code using the exact redirect_uri sent to Google in /auth-url.
_PENDING_OAUTH_STATES: dict[str, tuple[str, float]] = {}
_OAUTH_STATE_TTL = 600.0
_OAUTH_STATE_MAX = 64

# Tracks the latest OAuth callback result so desktop WebView2 clients (where
# window.open hands off to an external browser and postMessage cannot reach
# the opener) can detect completion or errors via /api/gdrive/status polling.
_LAST_AUTH_EVENT: dict = {"at": 0.0, "ok": False, "email": "", "error": ""}


def _get_redirect_uri(request: Optional[Request] = None) -> str:
    env_base = (
        os.environ.get("OAUTH_REDIRECT_BASE_URL")
        or os.environ.get("APP_PUBLIC_URL")
        or ""
    ).strip().rstrip("/")
    if env_base:
        return f"{env_base}/api/gdrive/callback"

    if request is not None:
        fwd_proto = (request.headers.get("x-forwarded-proto") or "").split(",", 1)[0].strip().lower()
        scheme = fwd_proto if fwd_proto in ("http", "https") else (request.url.scheme or "http")
        fwd_host = (request.headers.get("x-forwarded-host") or "").split(",", 1)[0].strip()
        host = fwd_host or (request.headers.get("host") or "").strip() or (request.url.netloc or "").strip()
        # Reject hosts with whitespace or path/scheme characters
        if host and not any(ch in host for ch in ("/", "\\", "@", " ", "\r", "\n")):
            return f"{scheme}://{host}/api/gdrive/callback"

    return "http://localhost:7000/api/gdrive/callback"


def _remember_oauth_state(state: str, redirect_uri: str) -> None:
    now = time.time()
    expired = [k for k, (_, exp) in _PENDING_OAUTH_STATES.items() if exp < now]
    for k in expired:
        _PENDING_OAUTH_STATES.pop(k, None)
    _PENDING_OAUTH_STATES[state] = (redirect_uri, now + _OAUTH_STATE_TTL)
    if len(_PENDING_OAUTH_STATES) > _OAUTH_STATE_MAX:
        for k in list(_PENDING_OAUTH_STATES.keys())[:len(_PENDING_OAUTH_STATES) - _OAUTH_STATE_MAX]:
            _PENDING_OAUTH_STATES.pop(k, None)


def _pop_oauth_redirect_uri(state: Optional[str], fallback_uri: str) -> str:
    if not state:
        return fallback_uri
    entry = _PENDING_OAUTH_STATES.pop(state, None)
    if not entry:
        return fallback_uri
    uri, exp = entry
    if exp < time.time():
        return fallback_uri
    return uri


def _load_creds() -> dict:
    if not os.path.exists(GDRIVE_CREDS_FILE):
        return {}
    try:
        with open(GDRIVE_CREDS_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
            
            # Migration check: convert old single-account format to the new accounts dictionary
            if "client_id" in data and "accounts" not in data:
                accounts = {}
                active_email = None
                if "refresh_token" in data:
                    active_email = "default@gmail.com"
                    accounts[active_email] = {
                        "email": active_email,
                        "display_name": "Default Account",
                        "access_token": data.get("access_token"),
                        "refresh_token": data.get("refresh_token"),
                        "expires_at": data.get("expires_at", 0)
                    }
                data = {
                    "client_id": data.get("client_id", ""),
                    "client_secret": data.get("client_secret", ""),
                    "active_account": active_email,
                    "accounts": accounts
                }
                _save_creds(data)
            return data
    except Exception:
        return {}


def _save_creds(data: dict):
    os.makedirs(DATA_DIR, exist_ok=True)
    atomic_write_json(GDRIVE_CREDS_FILE, data)


def _decrypt_tokens(creds: dict) -> dict:
    """Decrypt client secret."""
    out = dict(creds)
    if out.get("client_secret"):
        out["client_secret"] = decrypt(out["client_secret"])
    return out


def _decrypt_account_tokens(acc: dict) -> dict:
    """Return a copy of the account credentials with decrypted tokens."""
    out = dict(acc)
    if out.get("access_token"):
        out["access_token"] = decrypt(out["access_token"])
    if out.get("refresh_token"):
        out["refresh_token"] = decrypt(out["refresh_token"])
    return out


async def _refresh_account_access_token(creds: dict, email: str) -> dict:
    """Use refresh_token to get a new access_token from Google for a specific account."""
    accounts = creds.get("accounts", {})
    acc = accounts.get(email)
    if not acc:
        raise HTTPException(404, f"Account {email} not found")

    client_id = creds.get("client_id", "")
    client_secret = decrypt(creds.get("client_secret", ""))
    
    decrypted_acc = _decrypt_account_tokens(acc)
    refresh_token = decrypted_acc.get("refresh_token")
    if not refresh_token or not client_id:
        raise HTTPException(401, f"Google Drive account {email} not authorized - missing refresh token")

    async with httpx.AsyncClient(timeout=15) as client:
        resp = await client.post(GOOGLE_TOKEN_URL, data={
            "client_id": client_id,
            "client_secret": client_secret,
            "refresh_token": refresh_token,
            "grant_type": "refresh_token",
        })
    if resp.status_code != 200:
        logger.error(f"Token refresh failed for {email}: {resp.status_code} {resp.text}")
        raise HTTPException(401, f"Failed to refresh access token for {email}")

    data = resp.json()
    acc["access_token"] = encrypt(data["access_token"])
    acc["expires_at"] = time.time() + data.get("expires_in", 3600)
    _save_creds(creds)
    return acc


async def _get_valid_account_access_token(creds: dict, email: str) -> str:
    """Return a decrypted, non-expired access token - refreshing if needed."""
    accounts = creds.get("accounts", {})
    acc = accounts.get(email)
    if not acc:
        raise HTTPException(401, f"Google Drive account {email} not connected")
        
    expires_at = acc.get("expires_at", 0)
    if time.time() >= expires_at - 60:
        acc = await _refresh_account_access_token(creds, email)
    return decrypt(acc["access_token"])


async def _fetch_account_quota(creds: dict, email: str) -> Optional[dict]:
    """Fetch storage quota for a single account."""
    try:
        token = await _get_valid_account_access_token(creds, email)
        async with httpx.AsyncClient(timeout=10) as client:
            resp = await client.get(
                "https://www.googleapis.com/drive/v3/about?fields=storageQuota",
                headers={"Authorization": f"Bearer {token}"}
            )
        if resp.status_code == 200:
            quota = resp.json().get("storageQuota", {})
            limit = int(quota.get("limit", 0))
            usage = int(quota.get("usage", 0))
            free = max(0, limit - usage) if limit > 0 else 0
            return {
                "email": email,
                "display_name": creds.get("accounts", {}).get(email, {}).get("display_name", email),
                "limit": limit,
                "usage": usage,
                "free": free,
                "status": "ok"
            }
        elif resp.status_code in (401, 403):
            return {
                "email": email,
                "display_name": creds.get("accounts", {}).get(email, {}).get("display_name", email),
                "limit": 0, "usage": 0, "free": 0,
                "status": "needs_auth",
                "error": "Token expired or unauthorized"
            }
    except HTTPException as he:
        if he.status_code in (401, 403):
            return {
                "email": email,
                "display_name": creds.get("accounts", {}).get(email, {}).get("display_name", email),
                "limit": 0, "usage": 0, "free": 0,
                "status": "needs_auth",
                "error": str(he.detail)
            }
    except Exception as e:
        logger.warning(f"Failed to fetch storage quota for {email}: {e}")
    return {
        "email": email,
        "display_name": creds.get("accounts", {}).get(email, {}).get("display_name", email),
        "limit": 0, "usage": 0, "free": 0,
        "status": "error"
    }


def _get_account_email(creds: dict, requested_email: Optional[str] = None) -> str:
    accounts = creds.get("accounts", {})
    if not accounts:
        raise HTTPException(401, "Google Drive account not authorized/connected")

    email = requested_email or creds.get("active_account")
    if not email or email == "all":
        return list(accounts.keys())[0]
    if email not in accounts:
        raise HTTPException(401, f"Account {email} is not connected")
    return email


async def _list_single_account(creds: dict, email: str, folder_id: str = "root", q: str = "") -> list:
    try:
        token = await _get_valid_account_access_token(creds, email)
        query_parts = [f"'{folder_id}' in parents", "trashed = false"]
        if q:
            query_parts.append(f"name contains '{q}'")
        params = {
            "q": " and ".join(query_parts),
            "fields": "nextPageToken,files(id,name,mimeType,size,modifiedTime,iconLink,webViewLink,thumbnailLink)",
            "pageSize": 50,
            "orderBy": "folder,name",
        }
        async with httpx.AsyncClient(timeout=15) as client:
            resp = await client.get(
                f"{GOOGLE_DRIVE_API}/files",
                params=params,
                headers={"Authorization": f"Bearer {token}"},
            )
        if resp.status_code == 200:
            files = resp.json().get("files", [])
            acc_name = creds.get("accounts", {}).get(email, {}).get("display_name", email)
            for f in files:
                f["account_email"] = email
                f["account_name"] = acc_name
            return files
        else:
            logger.warning(f"Failed to list files for {email}: {resp.status_code} {resp.text}")
    except Exception as e:
        logger.warning(f"Error listing files for {email}: {e}")
    return []


async def _search_single_account(creds: dict, email: str, q: str) -> list:
    try:
        token = await _get_valid_account_access_token(creds, email)
        params = {
            "q": f"name contains '{q}' and trashed = false",
            "fields": "files(id,name,mimeType,size,modifiedTime,iconLink,webViewLink,parents,thumbnailLink)",
            "pageSize": 30,
            "orderBy": "modifiedTime desc",
        }
        async with httpx.AsyncClient(timeout=15) as client:
            resp = await client.get(
                f"{GOOGLE_DRIVE_API}/files",
                params=params,
                headers={"Authorization": f"Bearer {token}"},
            )
        if resp.status_code == 200:
            files = resp.json().get("files", [])
            acc_name = creds.get("accounts", {}).get(email, {}).get("display_name", email)
            for f in files:
                f["account_email"] = email
                f["account_name"] = acc_name
            return files
    except Exception as e:
        logger.warning(f"Search failed for {email}: {e}")
    return []


async def _trash_single_account(creds: dict, email: str) -> list:
    try:
        token = await _get_valid_account_access_token(creds, email)
        params = {
            "q": "trashed = true",
            "fields": "nextPageToken,files(id,name,mimeType,size,modifiedTime,iconLink,webViewLink,thumbnailLink)",
            "pageSize": 50,
            "orderBy": "folder,name",
        }
        async with httpx.AsyncClient(timeout=15) as client:
            resp = await client.get(
                f"{GOOGLE_DRIVE_API}/files",
                params=params,
                headers={"Authorization": f"Bearer {token}"},
            )
        if resp.status_code == 200:
            files = resp.json().get("files", [])
            acc_name = creds.get("accounts", {}).get(email, {}).get("display_name", email)
            for f in files:
                f["account_email"] = email
                f["account_name"] = acc_name
            return files
    except Exception as e:
        logger.warning(f"Trash fetch failed for {email}: {e}")
    return []


async def _empty_trash_single_account(creds: dict, email: str):
    try:
        token = await _get_valid_account_access_token(creds, email)
        async with httpx.AsyncClient(timeout=60) as client:
            await client.delete(
                f"{GOOGLE_DRIVE_API}/files/trash",
                headers={"Authorization": f"Bearer {token}"}
            )
    except Exception as e:
        logger.warning(f"Empty trash failed for {email}: {e}")


async def _shared_single_account(creds: dict, email: str, page_token: str = "") -> dict:
    try:
        token = await _get_valid_account_access_token(creds, email)
        params = {
            "q": "sharedWithMe = true and trashed = false",
            "fields": "nextPageToken,files(id,name,mimeType,size,modifiedTime,sharedWithMeTime,iconLink,webViewLink,thumbnailLink,owners(displayName,emailAddress,photoLink))",
            "pageSize": 50,
            "orderBy": "sharedWithMeTime desc",
        }
        if page_token:
            params["pageToken"] = page_token
        async with httpx.AsyncClient(timeout=15) as client:
            resp = await client.get(
                f"{GOOGLE_DRIVE_API}/files",
                params=params,
                headers={"Authorization": f"Bearer {token}"},
            )
        if resp.status_code == 200:
            data = resp.json()
            files = data.get("files", [])
            acc_name = creds.get("accounts", {}).get(email, {}).get("display_name", email)
            for f in files:
                f["account_email"] = email
                f["account_name"] = acc_name
            return {"files": files, "nextPageToken": data.get("nextPageToken")}
        else:
            logger.warning(f"Shared fetch failed for {email}: {resp.status_code} {resp.text}")
    except Exception as e:
        logger.warning(f"Shared fetch failed for {email}: {e}")
    return {"files": [], "nextPageToken": None}


async def _recent_single_account(creds: dict, email: str, page_token: str = "") -> dict:
    try:
        token = await _get_valid_account_access_token(creds, email)
        params = {
            "q": "trashed = false and mimeType != 'application/vnd.google-apps.folder'",
            "fields": "nextPageToken,files(id,name,mimeType,size,modifiedTime,viewedByMeTime,iconLink,webViewLink,thumbnailLink,owners(displayName,emailAddress))",
            "pageSize": 50,
            "orderBy": "viewedByMeTime desc, modifiedTime desc",
        }
        if page_token:
            params["pageToken"] = page_token
        async with httpx.AsyncClient(timeout=15) as client:
            resp = await client.get(
                f"{GOOGLE_DRIVE_API}/files",
                params=params,
                headers={"Authorization": f"Bearer {token}"},
            )
        if resp.status_code == 200:
            data = resp.json()
            files = data.get("files", [])
            acc_name = creds.get("accounts", {}).get(email, {}).get("display_name", email)
            for f in files:
                f["account_email"] = email
                f["account_name"] = acc_name
            return {"files": files, "nextPageToken": data.get("nextPageToken")}
        else:
            logger.warning(f"Recent fetch failed for {email}: {resp.status_code} {resp.text}")
    except Exception as e:
        logger.warning(f"Recent fetch failed for {email}: {e}")
    return {"files": [], "nextPageToken": None}


async def _photos_single_account(creds: dict, email: str, media_type: str = "all", page_token: str = "") -> dict:
    try:
        token = await _get_valid_account_access_token(creds, email)
        if media_type == "image":
            q_filter = "mimeType contains 'image/' and trashed = false"
        elif media_type == "video":
            q_filter = "mimeType contains 'video/' and trashed = false"
        else:
            q_filter = "(mimeType contains 'image/' or mimeType contains 'video/') and trashed = false"

        params = {
            "q": q_filter,
            "fields": "nextPageToken,files(id,name,mimeType,size,modifiedTime,createdTime,iconLink,webViewLink,thumbnailLink,imageMediaMetadata(width,height,time,location),videoMediaMetadata(width,height,durationMillis))",
            "pageSize": 50,
            "orderBy": "createdTime desc, modifiedTime desc",
        }
        if page_token:
            params["pageToken"] = page_token
        async with httpx.AsyncClient(timeout=20) as client:
            resp = await client.get(
                f"{GOOGLE_DRIVE_API}/files",
                params=params,
                headers={"Authorization": f"Bearer {token}"},
            )
        if resp.status_code == 200:
            data = resp.json()
            files = data.get("files", [])
            acc_name = creds.get("accounts", {}).get(email, {}).get("display_name", email)
            for f in files:
                f["account_email"] = email
                f["account_name"] = acc_name
                # High-res thumbnail support
                if f.get("thumbnailLink"):
                    thumb = f["thumbnailLink"]
                    if "=s220" in thumb:
                        f["thumbnailLinkLarge"] = thumb.replace("=s220", "=s800")
                    elif "=s" in thumb:
                        f["thumbnailLinkLarge"] = re.sub(r"=s\d+", "=s800", thumb)
                    else:
                        f["thumbnailLinkLarge"] = thumb + "=s800"
                else:
                    f["thumbnailLinkLarge"] = None
            return {"files": files, "nextPageToken": data.get("nextPageToken")}
        else:
            logger.warning(f"Photos fetch failed for {email}: {resp.status_code} {resp.text}")
    except Exception as e:
        logger.warning(f"Photos fetch failed for {email}: {e}")
    return {"files": [], "nextPageToken": None}


# ---------------------------------------------------------------------------
# Request / Response models
# ---------------------------------------------------------------------------

class GDriveConfigRequest(BaseModel):
    client_id: str
    client_secret: str


class GDriveDownloadRequest(BaseModel):
    file_id: str
    file_name: str
    mime_type: str = ""
    account_email: Optional[str] = None


class GDriveCreateFolderRequest(BaseModel):
    name: str
    parent_id: str = "root"
    account_email: Optional[str] = None


class GDriveRenameRequest(BaseModel):
    file_id: str
    new_name: str
    account_email: Optional[str] = None


class GDriveDeleteRequest(BaseModel):
    file_id: str
    account_email: Optional[str] = None


class GDriveRestoreRequest(BaseModel):
    file_id: str
    account_email: Optional[str] = None


class GDriveDeletePermanentlyRequest(BaseModel):
    file_id: str
    account_email: Optional[str] = None


class GDriveEmptyTrashRequest(BaseModel):
    account_email: Optional[str] = None


class GDriveSelectAccountRequest(BaseModel):
    email: str


class GDriveDisconnectRequest(BaseModel):
    email: str


# ---------------------------------------------------------------------------
# Router
# ---------------------------------------------------------------------------

def setup_gdrive_routes() -> APIRouter:
    router = APIRouter(prefix="/api/gdrive", tags=["gdrive"])

    @router.get("/status")
    async def gdrive_status(request: Request):
        """Return whether GDrive is configured and authorized, along with connected accounts, storage quota, and unified multi-account pool."""
        creds = _load_creds()
        configured = bool(creds.get("client_id"))
        accounts = creds.get("accounts", {})
        active_account = creds.get("active_account")
        
        is_authorized = any(bool(acc.get("refresh_token")) for acc in accounts.values()) if accounts else False
        
        # Parallel quota fetch for all connected accounts
        quotas = []
        if accounts and is_authorized:
            tasks = [_fetch_account_quota(creds, email) for email in accounts.keys()]
            results = await asyncio.gather(*tasks, return_exceptions=True)
            quotas = [r for r in results if isinstance(r, dict)]
            
        total_limit = sum(q["limit"] for q in quotas)
        total_usage = sum(q["usage"] for q in quotas)
        total_free = sum(q["free"] for q in quotas)
        raw_pct = (total_usage / total_limit * 100) if total_limit > 0 else 0.0
        if raw_pct > 0 and raw_pct < 0.1:
            percent = round(raw_pct, 2)
        else:
            percent = round(raw_pct, 1)

        unified_storage = {
            "total_limit": total_limit,
            "total_usage": total_usage,
            "total_free": total_free,
            "percent": percent,
            "account_count": len(quotas),
            "accounts": quotas
        }
        
        storage_quota = None
        if active_account and active_account in accounts:
            acc_q = next((q for q in quotas if q["email"] == active_account), None)
            if acc_q:
                storage_quota = {"limit": acc_q["limit"], "usage": acc_q["usage"]}
        elif active_account == "all" or not active_account:
            storage_quota = {"limit": total_limit, "usage": total_usage}
            
        accounts_list = []
        for acc in accounts.values():
            email = acc["email"]
            acc_q = next((q for q in quotas if isinstance(q, dict) and q.get("email") == email), None)
            needs_auth = (
                not acc.get("refresh_token") or 
                (acc_q is not None and acc_q.get("status") == "needs_auth")
            )
            accounts_list.append({
                "email": email,
                "display_name": acc.get("display_name", email),
                "needs_auth": bool(needs_auth),
                "status": "needs_auth" if needs_auth else (acc_q.get("status", "ok") if acc_q else "ok")
            })
        
        return {
            "configured": configured,
            "authorized": is_authorized,
            "client_id": creds.get("client_id", ""),
            "active_account": active_account,
            "accounts": accounts_list,
            "storage": storage_quota,
            "unified_storage": unified_storage,
            "redirect_uri": _get_redirect_uri(request),
            "last_auth_at": _LAST_AUTH_EVENT["at"],
            "last_auth_ok": _LAST_AUTH_EVENT["ok"],
            "last_auth_error": _LAST_AUTH_EVENT["error"],
        }

    @router.post("/config")
    async def gdrive_config(body: GDriveConfigRequest):
        """Save client_id and client_secret."""
        creds = _load_creds()
        clean_id = body.client_id.strip().strip('"').strip("'")
        clean_secret = body.client_secret.strip().strip('"').strip("'")
        if not clean_id or not clean_secret:
            raise HTTPException(400, "Both Client ID and Client Secret are required")
        creds["client_id"] = clean_id
        creds["client_secret"] = encrypt(clean_secret)
        _save_creds(creds)
        return {"ok": True}

    @router.get("/auth-url")
    async def gdrive_auth_url(request: Request):
        """Generate Google OAuth2 authorization URL."""
        creds = _load_creds()
        client_id = creds.get("client_id")
        if not client_id:
            raise HTTPException(400, "Client ID not configured")

        redirect_uri = _get_redirect_uri(request)
        state = secrets.token_urlsafe(24)
        _remember_oauth_state(state, redirect_uri)

        params = {
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "response_type": "code",
            "scope": SCOPES,
            "access_type": "offline",
            "prompt": "consent",
            "state": state,
        }
        url = f"{GOOGLE_AUTH_URL}?{urlencode(params)}"
        return {"url": url, "redirect_uri": redirect_uri, "state": state}

    @router.get("/callback")
    async def gdrive_callback(
        request: Request,
        code: Optional[str] = Query(None),
        error: Optional[str] = Query(None),
        error_description: Optional[str] = Query(None),
        state: Optional[str] = Query(None),
    ):
        """Handle Google OAuth2 redirect. Exchange code for tokens, fetch user info, and store under email."""
        redirect_uri = _pop_oauth_redirect_uri(state, _get_redirect_uri(request))

        def _fail_html(title: str, detail: str, status_code: int = 400, hint: str = "") -> HTMLResponse:
            _LAST_AUTH_EVENT.update({"at": time.time(), "ok": False, "email": "", "error": f"{title}: {detail}".strip(": ")})
            hint_html = f"<p style='opacity:0.85;margin-top:12px;'>{html.escape(hint)}</p>" if hint else ""
            return HTMLResponse(
                "<html><body style='background:#1e1e2e;color:#cdd6f4;font-family:system-ui;display:flex;"
                "align-items:center;justify-content:center;height:100vh;margin:0;padding:24px;'>"
                "<div style='max-width:560px;text-align:center'>"
                f"<h2 style='color:#f38ba8'>{html.escape(title)}</h2>"
                f"<p style='word-break:break-word;opacity:0.9;'>{html.escape(detail)}</p>"
                f"{hint_html}"
                "<p style='opacity:0.65;margin-top:16px;'>You can close this window and return to OWS.</p>"
                "</div></body></html>",
                status_code=status_code,
            )

        if error:
            detail = f"{error} ({error_description})" if error_description else error
            hint = ""
            if "redirect_uri_mismatch" in detail.lower():
                hint = f"Pastikan Authorized redirect URI di Google Cloud Console sama persis: {redirect_uri}"
            elif "access_denied" in detail.lower():
                hint = "Jika status OAuth app masih Testing, tambahkan email Gmail Anda di Test users Google Cloud Console."
            return _fail_html("Authorization failed", detail, 400, hint)

        if not code:
            return _fail_html("Authorization failed", "Missing authorization code from Google.", 400)

        creds = _load_creds()
        dc = _decrypt_tokens(creds)
        client_id = dc.get("client_id", "")
        client_secret = dc.get("client_secret", "")

        try:
            async with httpx.AsyncClient(timeout=15) as client:
                resp = await client.post(GOOGLE_TOKEN_URL, data={
                    "code": code,
                    "client_id": client_id,
                    "client_secret": client_secret,
                    "redirect_uri": redirect_uri,
                    "grant_type": "authorization_code",
                })
        except Exception as exc:
            logger.error(f"GDrive token exchange network error: {exc}")
            return _fail_html("Token exchange failed", str(exc), 502)

        if resp.status_code != 200:
            logger.error(f"GDrive token exchange failed: {resp.status_code} {resp.text}")
            hint = ""
            if "redirect_uri_mismatch" in resp.text.lower():
                hint = f"Pastikan Authorized redirect URI di Google Cloud Console sama persis: {redirect_uri}"
            elif "invalid_client" in resp.text.lower():
                hint = "Periksa kembali Client ID dan Client Secret di Google Cloud Console."
            return _fail_html("Token exchange failed", resp.text, 400, hint)

        data = resp.json()
        access_token = data["access_token"]
        refresh_token = data.get("refresh_token")

        # Get authenticated user profile info (email + display name) from Drive about API
        async with httpx.AsyncClient(timeout=15) as client:
            user_resp = await client.get(
                "https://www.googleapis.com/drive/v3/about?fields=user",
                headers={"Authorization": f"Bearer {access_token}"}
            )

        if user_resp.status_code != 200:
            logger.error(f"GDrive user info fetch failed: {user_resp.status_code} {user_resp.text}")
            return _fail_html("Failed to fetch account info from Google Drive", user_resp.text, 400)

        user_info = user_resp.json().get("user", {})
        email = user_info.get("emailAddress")
        display_name = user_info.get("displayName") or email

        if not email:
            logger.error("Failed to obtain emailAddress from Google Drive API")
            return _fail_html("Authorization failed", "Failed to obtain email address from Google Drive account info.", 400)

        # Store account creds
        if "accounts" not in creds:
            creds["accounts"] = {}

        old_acc = creds["accounts"].get(email, {})
        new_refresh = encrypt(refresh_token) if refresh_token else old_acc.get("refresh_token")

        creds["accounts"][email] = {
            "email": email,
            "display_name": display_name,
            "access_token": encrypt(access_token),
            "refresh_token": new_refresh,
            "expires_at": time.time() + data.get("expires_in", 3600)
        }
        creds["active_account"] = email
        _save_creds(creds)

        _LAST_AUTH_EVENT.update({"at": time.time(), "ok": True, "email": email, "error": ""})
        safe_email = html.escape(email)

        return HTMLResponse(
            "<html><body style='background:#1e1e2e;color:#cdd6f4;font-family:system-ui;display:flex;"
            "align-items:center;justify-content:center;height:100vh;margin:0;'>"
            "<div style='text-align:center'>"
            "<h2 style='color:#a6e3a1'>✓ Google Account connected</h2>"
            f"<p style='opacity:0.9;font-weight:bold;'>Account: {safe_email}</p>"
            "<p style='opacity:0.7'>You can close this window and return to OWS.</p>"
            "<script>"
            "if (window.opener) { try { window.opener.postMessage({ type: 'gdrive-auth-success' }, '*'); } catch(e){} }"
            "setTimeout(()=>window.close(), 1500);"
            "</script>"
            "</div></body></html>"
        )

    @router.post("/select-account")
    async def gdrive_select_account(body: GDriveSelectAccountRequest):
        """Set the active account for file operations, or 'all' for union pool."""
        creds = _load_creds()
        email = body.email.strip()
        accounts = creds.get("accounts", {})
        if email != "all" and email not in accounts:
            raise HTTPException(404, f"Account {email} not connected")
        if email == "all" and not accounts:
            raise HTTPException(400, "No Google Drive accounts connected")
            
        creds["active_account"] = email
        _save_creds(creds)
        return {"ok": True, "active_account": email}

    @router.get("/list")
    async def gdrive_list(
        folder_id: str = Query("root"),
        q: str = Query(""),
        page_token: str = Query(""),
        account_email: Optional[str] = Query(None),
    ):
        """List files/folders from Google Drive for the specified account or all accounts (union)."""
        creds = _load_creds()
        target_email = account_email or creds.get("active_account")
        accounts = creds.get("accounts", {})

        if not accounts:
            return {"files": [], "nextPageToken": None, "union": False}

        if target_email == "all" or not target_email:
            tasks = [_list_single_account(creds, email, folder_id, q) for email in accounts.keys()]
            results = await asyncio.gather(*tasks, return_exceptions=True)
            all_files = []
            for r in results:
                if isinstance(r, list):
                    all_files.extend(r)
            return {
                "files": all_files,
                "nextPageToken": None,
                "union": True
            }
        else:
            email = _get_account_email(creds, target_email)
            token = await _get_valid_account_access_token(creds, email)

            # Build query
            query_parts = [f"'{folder_id}' in parents", "trashed = false"]
            if q:
                query_parts.append(f"name contains '{q}'")

            params = {
                "q": " and ".join(query_parts),
                "fields": "nextPageToken,files(id,name,mimeType,size,modifiedTime,iconLink,webViewLink,thumbnailLink)",
                "pageSize": 50,
                "orderBy": "folder,name",
            }
            if page_token:
                params["pageToken"] = page_token

            async with httpx.AsyncClient(timeout=15) as client:
                resp = await client.get(
                    f"{GOOGLE_DRIVE_API}/files",
                    params=params,
                    headers={"Authorization": f"Bearer {token}"},
                )

            if resp.status_code == 401:
                raise HTTPException(401, f"Access token expired for {email}, please re-authorize")
            if resp.status_code != 200:
                raise HTTPException(resp.status_code, f"Drive API error: {resp.text}")

            data = resp.json()
            files = data.get("files", [])
            acc_name = accounts.get(email, {}).get("display_name", email)
            for f in files:
                f["account_email"] = email
                f["account_name"] = acc_name

            return {
                "files": files,
                "nextPageToken": data.get("nextPageToken"),
                "union": False
            }

    @router.get("/search")
    async def gdrive_search(q: str = Query(...), account_email: Optional[str] = Query(None)):
        """Search files across the entire Drive (single account or all accounts)."""
        creds = _load_creds()
        target_email = account_email or creds.get("active_account")
        accounts = creds.get("accounts", {})

        if not accounts:
            return {"files": [], "union": False}

        if target_email == "all" or not target_email:
            tasks = [_search_single_account(creds, email, q) for email in accounts.keys()]
            results = await asyncio.gather(*tasks, return_exceptions=True)
            all_files = []
            for r in results:
                if isinstance(r, list):
                    all_files.extend(r)
            all_files.sort(key=lambda x: x.get("modifiedTime", ""), reverse=True)
            return {"files": all_files, "union": True}
        else:
            email = _get_account_email(creds, target_email)
            token = await _get_valid_account_access_token(creds, email)

            params = {
                "q": f"name contains '{q}' and trashed = false",
                "fields": "files(id,name,mimeType,size,modifiedTime,iconLink,webViewLink,parents,thumbnailLink)",
                "pageSize": 30,
                "orderBy": "modifiedTime desc",
            }

            async with httpx.AsyncClient(timeout=15) as client:
                resp = await client.get(
                    f"{GOOGLE_DRIVE_API}/files",
                    params=params,
                    headers={"Authorization": f"Bearer {token}"},
                )

            if resp.status_code != 200:
                raise HTTPException(resp.status_code, f"Drive API error: {resp.text}")

            files = resp.json().get("files", [])
            acc_name = accounts.get(email, {}).get("display_name", email)
            for f in files:
                f["account_email"] = email
                f["account_name"] = acc_name

            return {"files": files, "union": False}

    @router.get("/shared")
    async def gdrive_shared(
        account_email: Optional[str] = Query(None),
        page_token: Optional[str] = Query(None),
    ):
        """List files shared with the user across connected accounts or for a specific account."""
        creds = _load_creds()
        accounts = creds.get("accounts", {})
        if not accounts:
            return {"files": [], "nextPageToken": None, "union": False}

        target_email = account_email or creds.get("active_account")
        if target_email == "all" or not target_email:
            token_map = None
            if page_token:
                try:
                    token_map = json.loads(page_token)
                except Exception:
                    token_map = {}

            if token_map is not None:
                eligible_accounts = [e for e in accounts.keys() if token_map.get(e)]
            else:
                eligible_accounts = list(accounts.keys())

            if not eligible_accounts:
                return {"files": [], "nextPageToken": None, "union": True}

            tasks = [
                _shared_single_account(
                    creds, email, token_map.get(email, "") if token_map else ""
                )
                for email in eligible_accounts
            ]
            results = await asyncio.gather(*tasks, return_exceptions=True)
            all_files = []
            next_tokens = {}
            for email, r in zip(eligible_accounts, results):
                if isinstance(r, dict):
                    all_files.extend(r.get("files", []))
                    if r.get("nextPageToken"):
                        next_tokens[email] = r["nextPageToken"]

            all_files.sort(
                key=lambda x: (x.get("sharedWithMeTime") or x.get("modifiedTime") or ""),
                reverse=True,
            )
            next_token = json.dumps(next_tokens) if next_tokens else None
            return {"files": all_files, "nextPageToken": next_token, "union": True}
        else:
            email = _get_account_email(creds, target_email)
            res = await _shared_single_account(creds, email, page_token or "")
            return {
                "files": res.get("files", []),
                "nextPageToken": res.get("nextPageToken"),
                "union": False,
            }

    @router.get("/recent")
    async def gdrive_recent(
        account_email: Optional[str] = Query(None),
        page_token: Optional[str] = Query(None),
    ):
        """List recently viewed or modified files across connected accounts or for a specific account."""
        creds = _load_creds()
        accounts = creds.get("accounts", {})
        if not accounts:
            return {"files": [], "nextPageToken": None, "union": False}

        target_email = account_email or creds.get("active_account")
        if target_email == "all" or not target_email:
            token_map = None
            if page_token:
                try:
                    token_map = json.loads(page_token)
                except Exception:
                    token_map = {}

            if token_map is not None:
                eligible_accounts = [e for e in accounts.keys() if token_map.get(e)]
            else:
                eligible_accounts = list(accounts.keys())

            if not eligible_accounts:
                return {"files": [], "nextPageToken": None, "union": True}

            tasks = [
                _recent_single_account(
                    creds, email, token_map.get(email, "") if token_map else ""
                )
                for email in eligible_accounts
            ]
            results = await asyncio.gather(*tasks, return_exceptions=True)
            all_files = []
            next_tokens = {}
            for email, r in zip(eligible_accounts, results):
                if isinstance(r, dict):
                    all_files.extend(r.get("files", []))
                    if r.get("nextPageToken"):
                        next_tokens[email] = r["nextPageToken"]

            all_files.sort(
                key=lambda x: (x.get("viewedByMeTime") or x.get("modifiedTime") or ""),
                reverse=True,
            )
            next_token = json.dumps(next_tokens) if next_tokens else None
            return {"files": all_files, "nextPageToken": next_token, "union": True}
        else:
            email = _get_account_email(creds, target_email)
            res = await _recent_single_account(creds, email, page_token or "")
            return {
                "files": res.get("files", []),
                "nextPageToken": res.get("nextPageToken"),
                "union": False,
            }

    @router.get("/photos")
    async def gdrive_photos(
        account_email: Optional[str] = Query("all"),
        media_type: str = Query("all"),
        page_token: Optional[str] = Query(None),
    ):
        """List photos and videos combined across all accounts or for a specific account."""
        creds = _load_creds()
        accounts = creds.get("accounts", {})
        if not accounts:
            return {"files": [], "nextPageToken": None, "union": False}

        target_email = account_email or "all"
        if target_email == "all":
            token_map = None
            if page_token:
                try:
                    token_map = json.loads(page_token)
                except Exception:
                    token_map = {}

            if token_map is not None:
                eligible_accounts = [e for e in accounts.keys() if token_map.get(e)]
            else:
                eligible_accounts = list(accounts.keys())

            if not eligible_accounts:
                return {"files": [], "nextPageToken": None, "union": True}

            tasks = [
                _photos_single_account(
                    creds, email, media_type, token_map.get(email, "") if token_map else ""
                )
                for email in eligible_accounts
            ]
            results = await asyncio.gather(*tasks, return_exceptions=True)
            all_files = []
            next_tokens = {}
            for email, r in zip(eligible_accounts, results):
                if isinstance(r, dict):
                    all_files.extend(r.get("files", []))
                    if r.get("nextPageToken"):
                        next_tokens[email] = r["nextPageToken"]

            all_files.sort(
                key=lambda x: (x.get("createdTime") or x.get("modifiedTime") or ""),
                reverse=True,
            )
            next_token = json.dumps(next_tokens) if next_tokens else None
            return {"files": all_files, "nextPageToken": next_token, "union": True}
        else:
            email = _get_account_email(creds, target_email)
            res = await _photos_single_account(creds, email, media_type, page_token or "")
            return {
                "files": res.get("files", []),
                "nextPageToken": res.get("nextPageToken"),
                "union": False,
            }

    @router.post("/download")
    async def gdrive_download(body: GDriveDownloadRequest):
        """Download a file from Google Drive and save it to the local Downloads folder."""
        creds = _load_creds()
        email = _get_account_email(creds, body.account_email)
        token = await _get_valid_account_access_token(creds, email)

        mime = body.mime_type
        is_google_doc = mime.startswith("application/vnd.google-apps.")

        filename = body.file_name

        if is_google_doc:
            ext_map = {
                "application/vnd.google-apps.document": (".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
                "application/vnd.google-apps.spreadsheet": (".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
                "application/vnd.google-apps.presentation": (".pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
                "application/vnd.google-apps.drawing": (".png", "image/png"),
            }
            if mime in ext_map:
                ext, export_mime = ext_map[mime]
                url = f"{GOOGLE_DRIVE_API}/files/{body.file_id}/export?mimeType={export_mime}"
                if not filename.endswith(ext):
                    filename += ext
            else:
                # Fallback to PDF export
                url = f"{GOOGLE_DRIVE_API}/files/{body.file_id}/export?mimeType=application/pdf"
                if not filename.endswith(".pdf"):
                    filename += ".pdf"
        else:
            url = f"{GOOGLE_DRIVE_API}/files/{body.file_id}?alt=media"

        async with httpx.AsyncClient(timeout=60) as client:
            resp = await client.get(
                url,
                headers={"Authorization": f"Bearer {token}"},
            )

        if resp.status_code == 403:
            raise HTTPException(403, f"Insufficient permissions for {email}. Please disconnect and reconnect Google Drive in the workspace to authorize download.")
        elif resp.status_code != 200:
            raise HTTPException(resp.status_code, f"Failed to download: {resp.text[:500]}")

        # Save to user's local Downloads folder
        downloads_dir = os.path.join(os.path.expanduser("~"), "Downloads", "GDrive")
        try:
            os.makedirs(downloads_dir, exist_ok=True)
        except Exception as e:
            raise HTTPException(500, f"Cannot create downloads folder: {e}")

        # Handle filename collisions
        filepath = os.path.join(downloads_dir, filename)
        if os.path.exists(filepath):
            name_part, ext_part = os.path.splitext(filename)
            counter = 1
            while True:
                new_filename = f"{name_part} ({counter}){ext_part}"
                filepath = os.path.join(downloads_dir, new_filename)
                if not os.path.exists(filepath):
                    filename = new_filename
                    break
                counter += 1

        try:
            with open(filepath, "wb") as f:
                f.write(resp.content)
            return {"ok": True, "filepath": filepath, "filename": filename}
        except Exception as e:
            logger.exception(f"Failed to write downloaded file to Downloads folder: {e}")
            raise HTTPException(500, f"Failed to save file: {e}")

    @router.post("/create-folder")
    async def gdrive_create_folder(body: GDriveCreateFolderRequest):
        """Create a new folder in Google Drive."""
        creds = _load_creds()
        accounts = creds.get("accounts", {})
        if not accounts:
            raise HTTPException(401, "No Google Drive accounts connected")

        target_email = body.account_email or creds.get("active_account")
        if target_email in ("all", "auto", None):
            tasks = [_fetch_account_quota(creds, em) for em in accounts.keys()]
            quotas = await asyncio.gather(*tasks, return_exceptions=True)
            valid_quotas = [q for q in quotas if isinstance(q, dict)]
            if valid_quotas:
                valid_quotas.sort(key=lambda x: x["free"], reverse=True)
                chosen_email = valid_quotas[0]["email"]
            else:
                chosen_email = list(accounts.keys())[0]
        else:
            chosen_email = _get_account_email(creds, target_email)

        token = await _get_valid_account_access_token(creds, chosen_email)

        headers = {
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json"
        }
        payload = {
            "name": body.name,
            "mimeType": "application/vnd.google-apps.folder",
            "parents": [body.parent_id] if body.parent_id and body.parent_id != "root" else ["root"]
        }

        async with httpx.AsyncClient(timeout=30) as client:
            resp = await client.post(
                f"{GOOGLE_DRIVE_API}/files",
                json=payload,
                headers=headers
            )

        if resp.status_code == 403:
            raise HTTPException(403, f"Insufficient permissions for {chosen_email} to create folder. Please reconnect Google Drive.")
        elif resp.status_code != 200:
            logger.error(f"Google Drive create folder failed: {resp.status_code} {resp.text}")
            raise HTTPException(resp.status_code, f"Failed to create folder: {resp.text}")

        folder_data = resp.json()
        folder_data["account_email"] = chosen_email
        folder_data["account_name"] = accounts.get(chosen_email, {}).get("display_name", chosen_email)
        return {"ok": True, "folder": folder_data}

    @router.post("/rename")
    async def gdrive_rename(body: GDriveRenameRequest):
        """Rename a file or folder in Google Drive."""
        creds = _load_creds()
        email = _get_account_email(creds, body.account_email)
        token = await _get_valid_account_access_token(creds, email)

        headers = {
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json"
        }
        payload = {
            "name": body.new_name
        }

        async with httpx.AsyncClient(timeout=30) as client:
            resp = await client.patch(
                f"{GOOGLE_DRIVE_API}/files/{body.file_id}",
                json=payload,
                headers=headers
            )

        if resp.status_code == 403:
            raise HTTPException(403, f"Insufficient permissions for {email} to rename. Please reconnect Google Drive.")
        elif resp.status_code != 200:
            logger.error(f"Google Drive rename failed: {resp.status_code} {resp.text}")
            raise HTTPException(resp.status_code, f"Failed to rename: {resp.text}")

        return {"ok": True, "file": resp.json()}

    @router.post("/delete")
    async def gdrive_delete(body: GDriveDeleteRequest):
        """Safely move a file or folder to trash in Google Drive."""
        creds = _load_creds()
        email = _get_account_email(creds, body.account_email)
        token = await _get_valid_account_access_token(creds, email)

        headers = {
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json"
        }
        payload = {
            "trashed": True
        }

        async with httpx.AsyncClient(timeout=30) as client:
            resp = await client.patch(
                f"{GOOGLE_DRIVE_API}/files/{body.file_id}",
                json=payload,
                headers=headers
            )

        if resp.status_code == 403:
            raise HTTPException(403, f"Insufficient permissions for {email} to delete. Please reconnect Google Drive.")
        elif resp.status_code != 200:
            logger.error(f"Google Drive delete failed: {resp.status_code} {resp.text}")
            raise HTTPException(resp.status_code, f"Failed to delete: {resp.text}")

        return {"ok": True}

    @router.get("/trash")
    async def gdrive_trash(
        page_token: str = Query(""),
        account_email: Optional[str] = Query(None),
    ):
        """List files in Google Drive trash for the specified account or all accounts."""
        creds = _load_creds()
        target_email = account_email or creds.get("active_account")
        accounts = creds.get("accounts", {})

        if not accounts:
            return {"files": [], "nextPageToken": None, "union": False}

        if target_email == "all" or not target_email:
            tasks = [_trash_single_account(creds, email) for email in accounts.keys()]
            results = await asyncio.gather(*tasks, return_exceptions=True)
            all_files = []
            for r in results:
                if isinstance(r, list):
                    all_files.extend(r)
            return {
                "files": all_files,
                "nextPageToken": None,
                "union": True
            }
        else:
            email = _get_account_email(creds, target_email)
            token = await _get_valid_account_access_token(creds, email)

            params = {
                "q": "trashed = true",
                "fields": "nextPageToken,files(id,name,mimeType,size,modifiedTime,iconLink,webViewLink,thumbnailLink)",
                "pageSize": 50,
                "orderBy": "folder,name",
            }
            if page_token:
                params["pageToken"] = page_token

            async with httpx.AsyncClient(timeout=15) as client:
                resp = await client.get(
                    f"{GOOGLE_DRIVE_API}/files",
                    params=params,
                    headers={"Authorization": f"Bearer {token}"},
                )

            if resp.status_code == 401:
                raise HTTPException(401, f"Access token expired for {email}, please re-authorize")
            if resp.status_code != 200:
                raise HTTPException(resp.status_code, f"Drive API error: {resp.text}")

            data = resp.json()
            files = data.get("files", [])
            acc_name = accounts.get(email, {}).get("display_name", email)
            for f in files:
                f["account_email"] = email
                f["account_name"] = acc_name

            return {
                "files": files,
                "nextPageToken": data.get("nextPageToken"),
                "union": False
            }

    @router.post("/restore")
    async def gdrive_restore(body: GDriveRestoreRequest):
        """Restore a trashed file or folder in Google Drive."""
        creds = _load_creds()
        email = _get_account_email(creds, body.account_email)
        token = await _get_valid_account_access_token(creds, email)

        headers = {
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json"
        }
        payload = {
            "trashed": False
        }

        async with httpx.AsyncClient(timeout=30) as client:
            resp = await client.patch(
                f"{GOOGLE_DRIVE_API}/files/{body.file_id}",
                json=payload,
                headers=headers
            )

        if resp.status_code == 403:
            raise HTTPException(403, f"Insufficient permissions for {email} to restore. Please reconnect Google Drive.")
        elif resp.status_code != 200:
            logger.error(f"Google Drive restore failed: {resp.status_code} {resp.text}")
            raise HTTPException(resp.status_code, f"Failed to restore: {resp.text}")

        return {"ok": True}

    @router.post("/delete-permanently")
    async def gdrive_delete_permanently(body: GDriveDeletePermanentlyRequest):
        """Permanently delete a single file or folder from Google Drive trash."""
        creds = _load_creds()
        email = _get_account_email(creds, body.account_email)
        token = await _get_valid_account_access_token(creds, email)

        headers = {
            "Authorization": f"Bearer {token}"
        }

        async with httpx.AsyncClient(timeout=30) as client:
            resp = await client.delete(
                f"{GOOGLE_DRIVE_API}/files/{body.file_id}",
                headers=headers
            )

        if resp.status_code == 403:
            raise HTTPException(403, f"Insufficient permissions for {email} to delete permanently. Please reconnect Google Drive.")
        elif resp.status_code not in (200, 204):
            logger.error(f"Google Drive delete permanently failed: {resp.status_code} {resp.text}")
            raise HTTPException(resp.status_code, f"Failed to delete permanently: {resp.text}")

        return {"ok": True}

    @router.post("/empty-trash")
    async def gdrive_empty_trash(body: Optional[GDriveEmptyTrashRequest] = None):
        """Permanently empty the entire Google Drive trash bin."""
        creds = _load_creds()
        account_email = body.account_email if body else None
        target_email = account_email or creds.get("active_account")
        accounts = creds.get("accounts", {})

        if target_email == "all" or (not target_email and accounts):
            async def _empty_single(email: str):
                try:
                    token = await _get_valid_account_access_token(creds, email)
                    async with httpx.AsyncClient(timeout=60) as client:
                        await client.delete(
                            f"{GOOGLE_DRIVE_API}/files/trash",
                            headers={"Authorization": f"Bearer {token}"}
                        )
                except Exception as e:
                    logger.warning(f"Empty trash failed for {email}: {e}")

            tasks = [_empty_single(email) for email in accounts.keys()]
            await asyncio.gather(*tasks, return_exceptions=True)
            return {"ok": True, "union": True}
        else:
            email = _get_account_email(creds, target_email)
            token = await _get_valid_account_access_token(creds, email)

            headers = {
                "Authorization": f"Bearer {token}"
            }

            async with httpx.AsyncClient(timeout=60) as client:
                resp = await client.delete(
                    f"{GOOGLE_DRIVE_API}/files/trash",
                    headers=headers
                )

            if resp.status_code == 403:
                raise HTTPException(403, f"Insufficient permissions for {email} to empty trash. Please reconnect Google Drive.")
            elif resp.status_code not in (200, 204):
                logger.error(f"Google Drive empty trash failed: {resp.status_code} {resp.text}")
                raise HTTPException(resp.status_code, f"Failed to empty trash: {resp.text}")

            return {"ok": True}

    @router.post("/upload")
    async def gdrive_upload(
        file: UploadFile = File(...),
        parent_id: str = Form("root"),
        account_email: Optional[str] = Form(None)
    ):
        """Upload a file to Google Drive. In union mode or if account_email is 'auto', automatically routes to the account with most free space."""
        creds = _load_creds()
        accounts = creds.get("accounts", {})
        if not accounts:
            raise HTTPException(401, "No Google Drive accounts connected")

        target_email = account_email or creds.get("active_account")

        # If in union mode or auto is requested, pick account with most free space
        if target_email in ("auto", "all", None):
            tasks = [_fetch_account_quota(creds, email) for email in accounts.keys()]
            quotas = await asyncio.gather(*tasks, return_exceptions=True)
            valid_quotas = [q for q in quotas if isinstance(q, dict)]
            if valid_quotas:
                valid_quotas.sort(key=lambda x: x["free"], reverse=True)
                chosen_email = valid_quotas[0]["email"]
            else:
                chosen_email = list(accounts.keys())[0]
        else:
            chosen_email = _get_account_email(creds, target_email)

        token = await _get_valid_account_access_token(creds, chosen_email)

        # Read file content
        content = await file.read()
        filename = file.filename
        content_type = file.content_type or "application/octet-stream"

        # Construct multipart/related payload for simple upload (metadata + file data)
        boundary = "foo_bar_baz_odysseus"
        headers = {
            "Authorization": f"Bearer {token}",
            "Content-Type": f"multipart/related; boundary={boundary}"
        }

        # Google Drive expects a parent ID to put the file in the right folder
        metadata = json.dumps({
            "name": filename,
            "parents": [parent_id] if parent_id and parent_id != "root" else ["root"]
        })

        # Assemble the raw request body bytes
        body = (
            f"--{boundary}\r\n"
            f"Content-Type: application/json; charset=UTF-8\r\n\r\n"
            f"{metadata}\r\n"
            f"--{boundary}\r\n"
            f"Content-Type: {content_type}\r\n\r\n"
        ).encode("utf-8") + content + f"\r\n--{boundary}--\r\n".encode("utf-8")

        async with httpx.AsyncClient(timeout=60) as client:
            resp = await client.post(
                "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart",
                content=body,
                headers=headers
            )

        if resp.status_code == 403:
            raise HTTPException(
                403, 
                f"Insufficient permissions for {chosen_email}. Please disconnect and reconnect Google Drive in the workspace to authorize file upload."
            )
        elif resp.status_code != 200:
            logger.error(f"Google Drive file upload failed: {resp.status_code} {resp.text}")
            raise HTTPException(resp.status_code, f"Upload failed: {resp.text}")

        return {
            "ok": True, 
            "file": resp.json(),
            "target_account": chosen_email,
            "target_account_name": accounts.get(chosen_email, {}).get("display_name", chosen_email)
        }

    @router.post("/disconnect")
    async def gdrive_disconnect(body: GDriveDisconnectRequest):
        """Remove a specific connected Google Drive account."""
        creds = _load_creds()
        email = body.email.strip()
        
        accounts = creds.get("accounts", {})
        if email in accounts:
            accounts.pop(email)
            
        # If we disconnected the active account, pick another one or set to None
        if creds.get("active_account") == email:
            if accounts:
                creds["active_account"] = list(accounts.keys())[0]
            else:
                creds["active_account"] = None
                
        _save_creds(creds)
        return {"ok": True}

    return router
