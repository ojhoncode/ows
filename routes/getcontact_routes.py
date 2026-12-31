"""GetContact OSINT & number lookup routes (ported from xdreizein666/getcontact-cli)."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import io
import json
import logging
import os
import random
import re
import secrets
import time
import urllib.parse
from pathlib import Path
from typing import Any, Optional

import requests
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from core.atomic_io import atomic_write_json
from src.constants import DATA_DIR
from src.secret_storage import decrypt as secret_decrypt
from src.secret_storage import encrypt as secret_encrypt

logger = logging.getLogger(__name__)

# ── GetContact / VerifyKit protocol constants ─────────────────────────────
GTC_BASE = "https://pbssrv-centralevents.com"
VFK_BASE = "https://api.verifykit.com"
HMAC_KEY = (
    "31426764382a642f3a6665497235466f3d236d5d785b722b4c657457442a495b"
    "494524324866782a2364292478587a78662d7a7b7578593f71703e2b7e365762"
)
VFK_HMAC_KEY = (
    "3452235d713252604a35562d325f765238695738485863672a705e6841544d3c"
    "7e6e45463028266f372b544e596f3829236b392825262e534a7e774f37653932"
)
VFK_CLIENT_KEY = "bhvbd7ced119dc6ad6a0b35bd3cf836555d6f71930d9e5a405f32105c790d"
VFK_FINAL_KEY = "bd48d8c25293cfb537619cc93ae3d6e372eb2ddfffff4ab0eb000777144c7bfa"

APP_VERSION = "8.4.0"
ANDROID_OS = "android 9"
LANG = "en_US"
COUNTRY = "id"
DEVICE_NAME = "SM-G977N"
TIME_ZONE = "Asia/Bangkok"
BUNDLE_ID = "app.source.getcontact"
CARRIER = ("510", "Indosat Ooredoo", "01")

DH_P = 900719898367
DH_G = 7

GETCONTACT_DIR = os.path.join(DATA_DIR, "getcontact")
CRED_FILE = os.path.join(GETCONTACT_DIR, "credentials.json")
HISTORY_FILE = os.path.join(GETCONTACT_DIR, "history.json")
MAX_HISTORY = 40

# Ephemeral in-memory pending VerifyKit onboarding sessions and background start jobs.
_AUTH_SESSIONS: dict[str, dict[str, Any]] = {}
_AUTH_JOBS: dict[str, dict[str, Any]] = {}
_HTTP_SESSION = requests.Session()


class GtcError(Exception):
    """Protocol or API failure returned by GetContact / VerifyKit."""

    def __init__(self, message: str, *, status_code: int = 400, captcha_required: bool = False):
        super().__init__(message)
        self.status_code = status_code
        self.captcha_required = captcha_required


# ── Crypto helpers ────────────────────────────────────────────────────────
def _sig(ts: str, message: str, key_hex: str) -> str:
    mac = hmac.new(bytes.fromhex(key_hex), f"{ts}-{message}".encode(), hashlib.sha256)
    return base64.b64encode(mac.digest()).decode()


def _pad(b: bytes) -> bytes:
    n = 16 - len(b) % 16
    return b + bytes([n]) * n


def gtc_encrypt(data: str, key_hex: str) -> str:
    enc = Cipher(algorithms.AES(bytes.fromhex(key_hex)), modes.ECB()).encryptor()
    return base64.b64encode(enc.update(_pad(data.encode())) + enc.finalize()).decode()


def gtc_decrypt(data: str, key_hex: str) -> str:
    dec = Cipher(algorithms.AES(bytes.fromhex(key_hex)), modes.ECB()).decryptor()
    out = dec.update(base64.b64decode(data)) + dec.finalize()
    pad_len = out[-1]
    if pad_len < 1 or pad_len > 16:
        raise ValueError("Invalid PKCS7 padding")
    return out[:-pad_len].decode()


def dh_keypair() -> tuple[int, int]:
    priv = secrets.randbelow(10**8 - 10**6) + 10**6
    return priv, pow(DH_G, priv, DH_P)


def dh_final_key(priv: int, server_pub: int | str) -> str:
    return hashlib.sha256(str(pow(int(server_pub), priv, DH_P)).encode()).hexdigest()


def _ts() -> str:
    return str(int(time.time() * 1000))


def new_device_id() -> str:
    return secrets.token_hex(8)


def dig(obj: Any, path: str, default: Any = None) -> Any:
    for k in path.split("."):
        if not isinstance(obj, dict) or k not in obj:
            return default
        obj = obj[k]
    return obj


def normalize_phone(raw: str) -> str:
    cleaned = re.sub(r"[^\d+]", "", (raw or "").strip())
    if not cleaned:
        raise GtcError("Nomor telepon wajib diisi", status_code=400)
    if cleaned.startswith("+") and len(cleaned) >= 8:
        return cleaned
    if cleaned.startswith("0") and len(cleaned) >= 8:
        return "+62" + cleaned[1:]
    if cleaned.startswith("62") and len(cleaned) >= 9:
        return "+" + cleaned
    if len(cleaned) >= 8 and not cleaned.startswith("+"):
        # Indonesian subscriber numbers typed without leading 0/62 (e.g. 812...)
        if cleaned.startswith("8"):
            return "+62" + cleaned
        return "+" + cleaned
    raise GtcError(f"Format nomor telepon tidak valid: {raw}", status_code=400)


# ── Local encrypted store & history ───────────────────────────────────────
def _ensure_dir() -> None:
    os.makedirs(GETCONTACT_DIR, exist_ok=True)


def load_store() -> dict[str, Any]:
    if not os.path.exists(CRED_FILE):
        return {"active": None, "credentials": {}}
    try:
        with open(CRED_FILE, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        if not isinstance(data, dict):
            return {"active": None, "credentials": {}}
        data.setdefault("active", None)
        data.setdefault("credentials", {})
        return data
    except Exception as exc:
        logger.warning("Failed reading GetContact credentials store: %s", exc)
        return {"active": None, "credentials": {}}


def save_store(store: dict[str, Any]) -> None:
    _ensure_dir()
    atomic_write_json(CRED_FILE, store)


def _decode_cred(raw: dict[str, Any]) -> dict[str, Any]:
    return {
        **raw,
        "finalKey": secret_decrypt(raw.get("finalKey", "")),
        "token": secret_decrypt(raw.get("token", "")),
    }


def _encode_cred(raw: dict[str, Any]) -> dict[str, Any]:
    return {
        "description": str(raw.get("description") or "").strip(),
        "phoneNumber": str(raw.get("phoneNumber") or "").strip(),
        "clientDeviceId": str(raw.get("clientDeviceId") or new_device_id()).strip(),
        "finalKey": secret_encrypt(str(raw.get("finalKey") or "").strip()),
        "token": secret_encrypt(str(raw.get("token") or "").strip()),
        "validationDate": str(raw.get("validationDate") or "").strip(),
        "updatedAt": raw.get("updatedAt") or int(time.time()),
    }


def get_active_cred(store: dict[str, Any], account: str | None = None) -> tuple[str, dict[str, Any]]:
    name = (account or "").strip() or store.get("active")
    creds = store.get("credentials", {})
    if not name or name not in creds:
        raise GtcError(
            "Belum ada akun GetContact aktif. Tambahkan token atau buat akun via WhatsApp.",
            status_code=400,
        )
    return name, _decode_cred(creds[name])


def _mask_secret(value: str) -> str:
    if not value:
        return ""
    if len(value) <= 10:
        return "*" * len(value)
    return f"{value[:4]}...{value[-4:]}"


def _cli_cred_path() -> Path:
    custom = os.environ.get("GTC_CONFIG_DIR")
    base = Path(custom) if custom else (Path.home() / ".config" / "gtc")
    return base / "credentials.json"


def load_history() -> list[dict[str, Any]]:
    if not os.path.exists(HISTORY_FILE):
        return []
    try:
        with open(HISTORY_FILE, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, list) else []
    except Exception:
        return []


def save_history(items: list[dict[str, Any]]) -> None:
    _ensure_dir()
    atomic_write_json(HISTORY_FILE, items[:MAX_HISTORY])


def _record_history(entry: dict[str, Any]) -> None:
    items = load_history()
    items = [
        item
        for item in items
        if not (item.get("phone") == entry.get("phone") and item.get("mode") == entry.get("mode"))
    ]
    items.insert(0, entry)
    save_history(items[:MAX_HISTORY])


# ── HTTP transport ────────────────────────────────────────────────────────
def _post(url: str, body: str, headers: dict[str, str], timeout: int | tuple[int, int] = (10, 20)) -> requests.Response:
    return _HTTP_SESSION.post(url, data=body, headers=headers, timeout=timeout)


def gtc_call(
    endpoint: str,
    payload: dict[str, Any],
    *,
    token: str,
    final_key: str,
    device_id: str,
    encrypted: bool = True,
) -> tuple[int, dict[str, Any]]:
    raw = json.dumps(payload, ensure_ascii=False)
    ts = _ts()
    headers = {
        "Content-Type": "application/json",
        "x-os": ANDROID_OS,
        "x-app-version": APP_VERSION,
        "x-client-device-id": device_id,
        "x-lang": LANG,
        "x-req-timestamp": ts,
        "x-country-code": COUNTRY,
        "x-encrypted": "1" if encrypted else "0",
        "x-req-signature": _sig(ts, raw, HMAC_KEY),
    }
    if token:
        headers["x-token"] = token
    body = json.dumps({"data": gtc_encrypt(raw, final_key)}) if encrypted else raw
    try:
        r = _post(GTC_BASE + endpoint, body, headers)
    except requests.RequestException as exc:
        raise GtcError(f"Koneksi ke GetContact gagal: {exc}", status_code=502) from exc
    try:
        parsed = r.json()
    except ValueError as exc:
        raise GtcError(f"{endpoint}: respons non-JSON (HTTP {r.status_code})", status_code=502) from exc
    if encrypted and isinstance(parsed, dict) and "data" in parsed:
        try:
            parsed = json.loads(gtc_decrypt(parsed["data"], final_key))
        except Exception as exc:
            raise GtcError(
                f"Gagal dekripsi respons {endpoint} — periksa finalKey akun.",
                status_code=502,
            ) from exc
    return r.status_code, parsed if isinstance(parsed, dict) else {"raw": parsed}


def vfk_call(endpoint: str, payload: dict[str, Any], device_id: str) -> tuple[int, dict[str, Any]]:
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    ts = _ts()
    headers = {
        "Content-Type": "application/json",
        "X-VFK-Client-Device-Id": device_id,
        "X-VFK-Client-Key": VFK_CLIENT_KEY,
        "X-VFK-Sdk-Version": "0.11.4",
        "X-VFK-Os": "android 9.0",
        "X-VFK-App-Version": "8.16.0",
        "X-VFK-Encrypted": "1",
        "X-VFK-Lang": "in_ID",
        "X-VFK-Req-Timestamp": ts,
        "X-VFK-Req-Signature": _sig(ts, raw, VFK_HMAC_KEY),
    }
    body = json.dumps({"data": gtc_encrypt(raw, VFK_FINAL_KEY)}, separators=(",", ":"))
    try:
        r = _post(VFK_BASE + endpoint, body, headers)
    except requests.RequestException as exc:
        raise GtcError(f"Koneksi ke VerifyKit gagal: {exc}", status_code=502) from exc
    try:
        parsed = r.json()
    except ValueError as exc:
        raise GtcError(f"{endpoint}: respons non-JSON (HTTP {r.status_code})", status_code=502) from exc
    if isinstance(parsed, dict) and "data" in parsed:
        parsed = json.loads(gtc_decrypt(parsed["data"], VFK_FINAL_KEY))
    return r.status_code, parsed if isinstance(parsed, dict) else {"raw": parsed}


# ── Upstream GetContact operations ────────────────────────────────────────
def api_search(cred: dict[str, Any], phone: str, mode: str) -> dict[str, Any]:
    endpoint = "/v2.8/number-detail" if mode == "tags" else "/v2.8/search"
    payload = {
        "countryCode": COUNTRY,
        "phoneNumber": phone,
        "source": "profile" if mode == "tags" else "search",
        "token": cred["token"],
    }
    code, body = gtc_call(
        endpoint,
        payload,
        token=cred["token"],
        final_key=cred["finalKey"],
        device_id=cred["clientDeviceId"],
    )
    meta = dig(body, "meta.httpStatusCode")
    err_code = dig(body, "meta.errorCode")
    err_msg = dig(body, "meta.errorMessage", "unknown error")
    detail_msg = f"HTTP {code}/{meta}" + (f" [{err_code}]" if err_code else "") + f": {err_msg}"
    if code == 403 or meta == 403:
        raise GtcError(
            detail_msg,
            status_code=403,
            captcha_required=True,
        )
    if code != 200 or meta != 200:
        raise GtcError(detail_msg, status_code=400)
    return body


def api_subscription(cred: dict[str, Any]) -> dict[str, Any]:
    code, body = gtc_call(
        "/v2.8/subscription",
        {"token": cred["token"]},
        token=cred["token"],
        final_key=cred["finalKey"],
        device_id=cred["clientDeviceId"],
    )
    if code == 403:
        raise GtcError("Akun membutuhkan verifikasi captcha (HTTP 403).", status_code=403, captcha_required=True)
    if code != 200:
        raise GtcError(f"HTTP {code}: {dig(body, 'meta.errorMessage', 'unknown error')}", status_code=400)
    return body


def api_refresh_captcha(cred: dict[str, Any]) -> str | None:
    code, body = gtc_call(
        "/v2.8/refresh-code",
        {"token": cred["token"]},
        token=cred["token"],
        final_key=cred["finalKey"],
        device_id=cred["clientDeviceId"],
    )
    if code != 200:
        return None
    return dig(body, "result.image")


def api_verify_captcha(cred: dict[str, Any], validation_code: str) -> tuple[bool, str | None, str]:
    code, body = gtc_call(
        "/v2.8/verify-code",
        {"validationCode": validation_code.strip(), "token": cred["token"]},
        token=cred["token"],
        final_key=cred["finalKey"],
        device_id=cred["clientDeviceId"],
    )
    meta = dig(body, "meta.httpStatusCode")
    if code == 200 and meta == 200:
        return True, None, "Captcha terverifikasi."
    next_image = dig(body, "result.image")
    msg = dig(body, "meta.errorMessage", "Kode captcha salah.")
    return False, next_image, msg


def _parse_deeplink(deeplink: str) -> dict[str, Any]:
    parsed = urllib.parse.urlparse(deeplink or "")
    qs = urllib.parse.parse_qs(parsed.query)
    target_phone = (qs.get("phone") or [""])[0].strip()
    if not target_phone and parsed.netloc in ("wa.me", "api.whatsapp.com"):
        target_phone = parsed.path.strip("/")
    message_text = (qs.get("text") or [""])[0]
    digits = re.sub(r"[^\d]", "", target_phone)
    if digits:
        web_link = f"https://wa.me/{digits}"
        if message_text:
            web_link += f"?text={urllib.parse.quote(message_text)}"
        display_phone = target_phone if target_phone.startswith("+") else f"+{digits}"
    else:
        web_link = deeplink
        display_phone = ""

    unquoted = urllib.parse.unquote(deeplink or "")
    codes = re.findall(r"\*(.*?)\*", unquoted)
    verification = next((c for c in codes if re.fullmatch(r"[A-Za-z0-9]+(?:-[A-Za-z0-9]+)+", c)), None)
    return {
        "targetPhone": display_phone,
        "messageText": message_text,
        "webLink": web_link,
        "verificationCode": verification,
    }


def _qr_svg_data_uri(text: str) -> str | None:
    if not text:
        return None
    try:
        import qrcode
        import qrcode.image.svg

        img = qrcode.make(text, image_factory=qrcode.image.svg.SvgPathImage, box_size=8, border=2)
        buf = io.BytesIO()
        img.save(buf)
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")
        return f"data:image/svg+xml;base64,{b64}"
    except Exception:
        return None


def api_auth_start(
    raw_phone: str,
    name: str | None = None,
    description: str | None = None,
    progress_cb: Any = None,
) -> dict[str, Any]:
    def _progress(label: str) -> None:
        if callable(progress_cb):
            progress_cb(label)

    phone = normalize_phone(raw_phone)
    device_id = new_device_id()
    priv, pub = dh_keypair()

    _progress("Mendaftarkan perangkat ke GetContact...")
    ts = _ts()
    reg_body = {
        "carrierCountryCode": CARRIER[0],
        "carrierName": CARRIER[1],
        "carrierNetworkCode": CARRIER[2],
        "countryCode": COUNTRY,
        "deepLink": None,
        "deviceName": DEVICE_NAME,
        "deviceType": "Android",
        "email": None,
        "notificationToken": "",
        "oldToken": None,
        "peerKey": pub,
        "timeZone": TIME_ZONE,
        "token": "",
    }
    raw = json.dumps(reg_body, ensure_ascii=False)
    try:
        r = _post(
            GTC_BASE + "/v2.8/register",
            raw,
            {
                "Content-Type": "application/json",
                "x-os": ANDROID_OS,
                "x-app-version": APP_VERSION,
                "x-client-device-id": device_id,
                "x-lang": LANG,
                "x-req-timestamp": ts,
                "x-country-code": COUNTRY,
                "x-encrypted": "0",
                "x-req-signature": _sig(ts, raw, HMAC_KEY),
            },
        )
    except requests.RequestException as exc:
        raise GtcError(f"Register GetContact gagal: {exc}", status_code=502) from exc

    if r.status_code != 201:
        raise GtcError(f"Register gagal: HTTP {r.status_code} {r.text[:160]}", status_code=502)
    reg = r.json()
    token = dig(reg, "result.token")
    server_key = dig(reg, "result.serverKey")
    if not token or not server_key:
        raise GtcError("Register tidak mengembalikan token / serverKey.", status_code=502)
    final_key = dh_final_key(priv, server_key)

    common = {"token": token, "final_key": final_key, "device_id": device_id}
    base = {
        "carrierCountryCode": CARRIER[0],
        "carrierName": CARRIER[1],
        "carrierNetworkCode": CARRIER[2],
        "countryCode": COUNTRY,
        "deviceName": DEVICE_NAME,
        "notificationToken": "",
        "timeZone": TIME_ZONE,
        "token": token,
    }
    steps = [
        ("/v2.8/init-basic", base, 201),
        ("/v2.8/ad-settings", {"source": "init", "token": token}, 200),
        ("/v2.8/init-intro", {**base, "hasRouting": False}, 201),
        (
            "/v2.8/email-code-validate/start",
            {
                "email": f"user{random.randint(10**7, 10**8 - 1)}@gmail.com",
                "fullName": f"User{random.randint(1000, 999999)}",
                "token": token,
            },
            200,
        ),
        ("/v2.8/country", {"countryCode": COUNTRY.upper(), "token": token}, 200),
        (
            "/v2.8/validation-start",
            {"app": "verifykit", "countryCode": COUNTRY, "notificationToken": "", "token": token},
            200,
        ),
    ]
    _progress("Inisialisasi sesi GetContact...")
    for endpoint, payload, want in steps:
        code, _ = gtc_call(endpoint, payload, **common)
        if code != want:
            raise GtcError(f"Init step {endpoint} gagal (HTTP {code})", status_code=502)

    _progress("Menghubungi VerifyKit WhatsApp...")
    code, body = vfk_call(
        "/v2.0/init",
        {
            "isCallPermissionGranted": True,
            "countryCode": "ID",
            "deviceName": DEVICE_NAME,
            "installedApps": '{"whatsapp":0,"telegram":0,"viber":0}',
            "outsideCountryCode": "ID",
            "outsidePhoneNumber": raw_phone.strip(),
            "timezone": TIME_ZONE,
            "bundleId": BUNDLE_ID,
        },
        device_id,
    )
    if code != 200:
        raise GtcError(
            f"VerifyKit init gagal (HTTP {code}): {dig(body, 'message') or dig(body, 'error') or body}",
            status_code=502,
        )

    code, _ = vfk_call("/v2.0/country", {"countryCode": "ID", "bundleId": BUNDLE_ID}, device_id)
    if code != 200:
        raise GtcError(f"VerifyKit country gagal (HTTP {code})", status_code=502)

    code, body = vfk_call(
        "/v2.0/start",
        {
            "countryCode": "ID",
            "mcc": CARRIER[0],
            "mnc": CARRIER[2],
            "phoneNumber": phone,
            "app": "whatsapp",
            "bundleId": BUNDLE_ID,
        },
        device_id,
    )
    deeplink = dig(body, "result.deeplink")
    reference = dig(body, "result.reference")
    if not deeplink or not reference:
        raise GtcError(f"VerifyKit start gagal (HTTP {code})", status_code=502)

    parsed_dl = _parse_deeplink(deeplink)
    verification = parsed_dl["verificationCode"]

    gtc_call(
        "/v2.8/validation-start",
        {"app": "verifykit", "countryCode": COUNTRY, "notificationToken": "", "token": token},
        **common,
    )

    session_key = secrets.token_urlsafe(12)
    _AUTH_SESSIONS[session_key] = {
        "device_id": device_id,
        "final_key": final_key,
        "token": token,
        "phone": phone,
        "name": (name or "").strip() or phone,
        "description": (description or "").strip(),
        "reference": reference,
        "deeplink": deeplink,
        "verification_code": verification,
        "created_at": time.time(),
    }
    return {
        "sessionKey": session_key,
        "phone": phone,
        "deeplink": deeplink,
        "webLink": parsed_dl["webLink"],
        "targetPhone": parsed_dl["targetPhone"],
        "messageText": parsed_dl["messageText"],
        "verificationCode": verification,
        "qrDataUri": _qr_svg_data_uri(parsed_dl["webLink"] or deeplink),
    }


def api_auth_verify(session_key: str) -> dict[str, Any]:
    sess = _AUTH_SESSIONS.get(session_key)
    if not sess:
        raise GtcError("Sesi verifikasi tidak ditemukan atau sudah kedaluwarsa.", status_code=404)

    code, body = vfk_call(
        "/v2.0/check",
        {"reference": sess["reference"], "bundleId": BUNDLE_ID},
        sess["device_id"],
    )
    session_id = dig(body, "result.sessionId")
    if not session_id:
        raise GtcError(
            f"Verifikasi WhatsApp belum selesai (HTTP {code}). Pastikan pesan verifikasi sudah terkirim (centang dua).",
            status_code=409,
        )

    code, body = gtc_call(
        "/v2.8/verifykit-result",
        {"sessionId": session_id, "token": sess["token"]},
        token=sess["token"],
        final_key=sess["final_key"],
        device_id=sess["device_id"],
    )
    validation_date = dig(body, "result.validationDate")
    if not validation_date:
        raise GtcError(f"verifykit-result gagal (HTTP {code})", status_code=400)

    store = load_store()
    acct_name = sess["name"]
    store.setdefault("credentials", {})[acct_name] = _encode_cred(
        {
            "description": sess["description"] or f"Verified {validation_date}",
            "phoneNumber": sess["phone"],
            "clientDeviceId": sess["device_id"],
            "finalKey": sess["final_key"],
            "token": sess["token"],
            "validationDate": validation_date,
        }
    )
    store["active"] = acct_name
    save_store(store)
    _AUTH_SESSIONS.pop(session_key, None)
    return {
        "account": acct_name,
        "phone": sess["phone"],
        "validationDate": validation_date,
    }


def _format_lookup_result(phone: str, mode: str, body: dict[str, Any], tags_body: dict[str, Any] | None = None) -> dict[str, Any]:
    profile = dig(body, "result.profile") or {}
    tags = dig(tags_body or body, "result.tags") or []
    spam = dig(body, "result.spamInfo") or dig(tags_body or {}, "result.spamInfo") or {}
    if not profile and tags_body:
        profile = dig(tags_body, "result.profile") or {}
    return {
        "phone": phone,
        "mode": mode,
        "profile": {
            "displayName": profile.get("displayName") or "",
            "name": profile.get("name") or "",
            "surname": profile.get("surname") or "",
            "phoneNumber": profile.get("phoneNumber") or phone,
            "displayNumber": profile.get("displayNumber") or phone,
            "tagCount": profile.get("tagCount") if profile.get("tagCount") is not None else len(tags),
            "email": profile.get("email") or "",
            "country": profile.get("country") or "",
            "profileImage": profile.get("profileImage") or "",
        },
        "tags": [
            {"tag": t.get("tag", ""), "count": t.get("count", 1)}
            for t in tags
            if isinstance(t, dict) and t.get("tag")
        ],
        "spamInfo": spam if isinstance(spam, dict) else {},
        "checkedAt": int(time.time()),
    }


# ── Pydantic request models ───────────────────────────────────────────────
class CredentialIn(BaseModel):
    name: str
    finalKey: str
    token: str
    clientDeviceId: Optional[str] = None
    phoneNumber: Optional[str] = None
    description: Optional[str] = None
    setActive: bool = True


class CredentialUseIn(BaseModel):
    name: str


class AuthStartIn(BaseModel):
    phone: str
    name: Optional[str] = None
    description: Optional[str] = None


class AuthVerifyIn(BaseModel):
    sessionKey: str


class LookupIn(BaseModel):
    phone: str
    mode: str = "profile"  # "profile" | "tags" | "both"
    account: Optional[str] = None


class CaptchaRefreshIn(BaseModel):
    account: Optional[str] = None


class CaptchaVerifyIn(BaseModel):
    code: str
    account: Optional[str] = None


def setup_getcontact_routes() -> APIRouter:
    router = APIRouter(prefix="/api/getcontact", tags=["getcontact"])

    @router.get("/status")
    async def get_status():
        store = load_store()
        creds = store.get("credentials", {})
        accounts = []
        for name, raw in creds.items():
            dec = _decode_cred(raw)
            accounts.append(
                {
                    "name": name,
                    "phoneNumber": raw.get("phoneNumber") or "",
                    "description": raw.get("description") or "",
                    "clientDeviceId": raw.get("clientDeviceId") or "",
                    "validationDate": raw.get("validationDate") or "",
                    "tokenPreview": _mask_secret(dec.get("token", "")),
                    "finalKeyPreview": _mask_secret(dec.get("finalKey", "")),
                    "active": name == store.get("active"),
                }
            )
        cli_exists = _cli_cred_path().exists()
        return {
            "active": store.get("active"),
            "accounts": accounts,
            "hasCliStore": cli_exists,
        }

    @router.post("/credentials")
    async def save_credential(req: CredentialIn):
        name = req.name.strip()
        if not name:
            raise HTTPException(status_code=400, detail="Nama akun wajib diisi")
        if not req.finalKey.strip() or not req.token.strip():
            raise HTTPException(status_code=400, detail="token dan finalKey wajib diisi")
        store = load_store()
        store.setdefault("credentials", {})[name] = _encode_cred(
            {
                "description": req.description or "",
                "phoneNumber": req.phoneNumber or "",
                "clientDeviceId": req.clientDeviceId or new_device_id(),
                "finalKey": req.finalKey.strip(),
                "token": req.token.strip(),
            }
        )
        if req.setActive or not store.get("active"):
            store["active"] = name
        save_store(store)
        return {"ok": True, "active": store["active"], "name": name}

    @router.post("/credentials/use")
    async def use_credential(req: CredentialUseIn):
        store = load_store()
        if req.name not in store.get("credentials", {}):
            raise HTTPException(status_code=404, detail=f"Akun '{req.name}' tidak ditemukan")
        store["active"] = req.name
        save_store(store)
        return {"ok": True, "active": req.name}

    @router.delete("/credentials/{name}")
    async def delete_credential(name: str):
        store = load_store()
        creds = store.get("credentials", {})
        if name not in creds:
            raise HTTPException(status_code=404, detail=f"Akun '{name}' tidak ditemukan")
        creds.pop(name, None)
        if store.get("active") == name:
            store["active"] = next(iter(creds), None)
        save_store(store)
        return {"ok": True, "active": store.get("active")}

    @router.post("/credentials/import-cli")
    async def import_from_cli():
        cli_path = _cli_cred_path()
        if not cli_path.exists():
            raise HTTPException(status_code=404, detail="File ~/.config/gtc/credentials.json tidak ditemukan")
        try:
            cli_data = json.loads(cli_path.read_text("utf-8"))
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Gagal membaca kredensial CLI: {exc}") from exc
        cli_creds = cli_data.get("credentials", {})
        if not cli_creds:
            raise HTTPException(status_code=400, detail="Tidak ada akun di file kredensial CLI")

        store = load_store()
        dest = store.setdefault("credentials", {})
        imported = 0
        for name, item in cli_creds.items():
            if item.get("token") and item.get("finalKey"):
                dest[name] = _encode_cred(item)
                imported += 1
        if not store.get("active"):
            cli_active = cli_data.get("active")
            store["active"] = cli_active if cli_active in dest else next(iter(dest), None)
        save_store(store)
        return {"ok": True, "imported": imported, "active": store.get("active")}

    @router.post("/auth/start")
    async def auth_start(req: AuthStartIn):
        try:
            normalize_phone(req.phone)
        except GtcError as exc:
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

        job_id = secrets.token_urlsafe(10)
        _AUTH_JOBS[job_id] = {
            "status": "running",
            "step": "Memulai pendaftaran...",
            "result": None,
            "error": None,
            "created_at": time.time(),
        }

        async def _runner():
            def _on_progress(step_msg: str) -> None:
                if job_id in _AUTH_JOBS:
                    _AUTH_JOBS[job_id]["step"] = step_msg

            try:
                res = await asyncio.to_thread(
                    api_auth_start,
                    req.phone,
                    req.name,
                    req.description,
                    _on_progress,
                )
                _AUTH_JOBS[job_id]["status"] = "done"
                _AUTH_JOBS[job_id]["step"] = "Siap"
                _AUTH_JOBS[job_id]["result"] = res
            except Exception as exc:
                _AUTH_JOBS[job_id]["status"] = "error"
                _AUTH_JOBS[job_id]["error"] = str(exc)

        asyncio.create_task(_runner())
        return {"ok": True, "pending": True, "jobId": job_id, "step": "Memulai pendaftaran..."}

    @router.get("/auth/job/{job_id}")
    async def auth_job_status(job_id: str):
        job = _AUTH_JOBS.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job verifikasi tidak ditemukan")
        return {
            "ok": True,
            "status": job["status"],
            "step": job["step"],
            "result": job["result"],
            "error": job["error"],
        }

    @router.post("/auth/verify")
    async def auth_verify(req: AuthVerifyIn):
        try:
            res = await asyncio.to_thread(api_auth_verify, req.sessionKey)
            return {"ok": True, **res}
        except GtcError as exc:
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    @router.get("/quota")
    async def get_quota(account: Optional[str] = Query(default=None)):
        store = load_store()
        try:
            name, cred = get_active_cred(store, account)
            body = await asyncio.to_thread(api_subscription, cred)
        except GtcError as exc:
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
        usage = dig(body, "result.subscriptionInfo.usage") or {}
        search_u = usage.get("search") or {}
        detail_u = usage.get("numberDetail") or {}
        return {
            "ok": True,
            "account": name,
            "search": {
                "remaining": search_u.get("remainingCount"),
                "limit": search_u.get("limit"),
            },
            "numberDetail": {
                "remaining": detail_u.get("remainingCount"),
                "limit": detail_u.get("limit"),
            },
            "renewDate": dig(body, "result.subscriptionInfo.renewDate"),
        }

    @router.post("/lookup")
    async def lookup_number(req: LookupIn):
        store = load_store()
        mode = (req.mode or "profile").lower()
        if mode not in ("profile", "tags", "both"):
            raise HTTPException(status_code=400, detail="Mode harus profile, tags, atau both")
        try:
            name, cred = get_active_cred(store, req.account)
            phone = normalize_phone(req.phone)
            if mode == "both":
                body = await asyncio.to_thread(api_search, cred, phone, "profile")
                tags_body = None
                tags_warning = None
                try:
                    tags_body = await asyncio.to_thread(api_search, cred, phone, "tags")
                except GtcError as sub_exc:
                    if sub_exc.captcha_required:
                        raise
                    tags_warning = str(sub_exc)
                formatted = _format_lookup_result(phone, mode, body, tags_body)
                if tags_warning:
                    formatted["warning"] = tags_warning
            else:
                body = await asyncio.to_thread(api_search, cred, phone, mode)
                formatted = _format_lookup_result(phone, mode, body)
        except GtcError as exc:
            if exc.captcha_required:
                _, cred = get_active_cred(store, req.account)
                image = await asyncio.to_thread(api_refresh_captcha, cred)
                if image:
                    return {
                        "ok": False,
                        "captchaRequired": True,
                        "captchaImage": image,
                        "message": str(exc),
                    }
                detail = str(exc)
                if mode in ("tags", "both"):
                    try:
                        sub = await asyncio.to_thread(api_subscription, cred)
                        nd = dig(sub, "result.subscriptionInfo.usage.numberDetail") or {}
                        rem = nd.get("remainingCount")
                        lim = nd.get("limit")
                        if rem == 0 or lim == 0:
                            detail = (
                                f"Akses daftar Tags dibatasi oleh GetContact ({exc}). "
                                f"Kuota numberDetail akun Anda saat ini {rem}/{lim} (memerlukan GetContact Premium atau paket aktif)."
                            )
                    except Exception:
                        pass
                raise HTTPException(status_code=403, detail=detail) from exc
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

        formatted["account"] = name
        _record_history(formatted)
        return {"ok": True, **formatted}

    @router.post("/captcha/refresh")
    async def refresh_captcha(req: CaptchaRefreshIn):
        store = load_store()
        try:
            _, cred = get_active_cred(store, req.account)
            image = await asyncio.to_thread(api_refresh_captcha, cred)
        except GtcError as exc:
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
        if not image:
            raise HTTPException(status_code=400, detail="Tidak ada captcha yang dikembalikan (akun mungkin tidak terblokir).")
        return {"ok": True, "image": image}

    @router.post("/captcha/verify")
    async def verify_captcha(req: CaptchaVerifyIn):
        if not req.code.strip():
            raise HTTPException(status_code=400, detail="Kode captcha wajib diisi")
        store = load_store()
        try:
            _, cred = get_active_cred(store, req.account)
            ok, next_image, message = await asyncio.to_thread(api_verify_captcha, cred, req.code)
        except GtcError as exc:
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
        return {"ok": ok, "image": next_image, "message": message}

    @router.get("/history")
    async def get_history():
        return {"items": load_history()}

    @router.delete("/history")
    async def clear_history():
        save_history([])
        return {"ok": True}

    return router
