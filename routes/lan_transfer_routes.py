# routes/lan_transfer_routes.py
"""
LAN Transfer (HotDrop) — Local Network File Transfer between PC and Phone.
Supports same Wi-Fi/LAN (auto-detected) and Windows Mobile Hotspot, plus
memory-safe multi-file ZIP downloads with filename deduplication.
"""

import json
import logging
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import threading
import time
import uuid
import zipfile
from datetime import datetime
from typing import Dict, List, Optional
from urllib.parse import quote, unquote

from fastapi import APIRouter, File, HTTPException, Query, Request, UploadFile, status
from fastapi.responses import FileResponse, HTMLResponse, Response
from starlette.background import BackgroundTask

logger = logging.getLogger(__name__)

router = APIRouter(tags=["lan_transfer"])

from src.constants import DATA_DIR as _APP_DATA_DIR

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(_APP_DATA_DIR, "lan_transfer")
SEND_DIR = os.path.join(DATA_DIR, "send")
RECEIVED_DIR = os.path.join(DATA_DIR, "received")
META_FILE = os.path.join(DATA_DIR, "metadata.json")

os.makedirs(SEND_DIR, exist_ok=True)
os.makedirs(RECEIVED_DIR, exist_ok=True)

_CACHED_IPS: Optional[dict] = None
_CACHED_IP_TIME: float = 0.0
_CONNECTED_CLIENTS: Dict[str, dict] = {}
_CLIENT_TTL_SECONDS: float = 20.0

_MIN_TOKEN_LEN = 12
_PIN_FAIL_MAX = 10
_PIN_FAIL_WINDOW = 60.0
_PIN_FAILURES: Dict[str, List[float]] = {}
_PIN_FAIL_LOCK = threading.Lock()
_PROXY_FWD_HEADERS = (
    "cf-connecting-ip", "cf-ray", "cf-visitor",
    "x-forwarded-for", "x-forwarded-host", "x-real-ip", "forwarded",
)

_VIRTUAL_KEYWORDS = (
    "vethernet",
    "wsl",
    "hyper-v",
    "docker",
    "virtualbox",
    "vbox",
    "vmware",
    "tailscale",
    "zerotier",
    "wireguard",
    "openvpn",
    "tap-",
    "tun",
    "loopback",
    "bluetooth",
    "teredo",
    "isatap",
    "npcap",
)


# ---------------------------------------------------------------------------
# State & Metadata Management
# ---------------------------------------------------------------------------

def _generate_transfer_token() -> str:
    return secrets.token_hex(6).upper()


def _is_trusted_loopback(request: Request) -> bool:
    host = request.client.host if request.client else None
    if host not in ("127.0.0.1", "::1"):
        return False
    for h in _PROXY_FWD_HEADERS:
        if request.headers.get(h):
            return False
    return True


def _is_pin_rate_limited(client_ip: str) -> bool:
    now = time.monotonic()
    with _PIN_FAIL_LOCK:
        cutoff = now - _PIN_FAIL_WINDOW
        hits = [t for t in _PIN_FAILURES.get(client_ip, []) if t > cutoff]
        if hits:
            _PIN_FAILURES[client_ip] = hits
        else:
            _PIN_FAILURES.pop(client_ip, None)
        return len(hits) >= _PIN_FAIL_MAX


def _record_pin_failure(client_ip: str) -> None:
    now = time.monotonic()
    with _PIN_FAIL_LOCK:
        cutoff = now - _PIN_FAIL_WINDOW
        hits = [t for t in _PIN_FAILURES.get(client_ip, []) if t > cutoff]
        hits.append(now)
        _PIN_FAILURES[client_ip] = hits


def _clear_pin_failures(client_ip: str) -> None:
    with _PIN_FAIL_LOCK:
        _PIN_FAILURES.pop(client_ip, None)


def _has_valid_ows_session(request: Request, *, require_admin_role: bool = False) -> bool:
    """Validate a genuine OWS session cookie or internal tool loopback token."""
    try:
        from core.middleware import INTERNAL_TOOL_HEADER, LEGACY_INTERNAL_TOOL_HEADER, INTERNAL_TOOL_TOKEN, INTERNAL_TOOL_USER
        hdr = request.headers.get(INTERNAL_TOOL_HEADER) or request.headers.get(LEGACY_INTERNAL_TOOL_HEADER)
        if hdr and secrets.compare_digest(hdr, INTERNAL_TOOL_TOKEN) and _is_trusted_loopback(request):
            return True
        if getattr(request.state, "current_user", None) == INTERNAL_TOOL_USER and _is_trusted_loopback(request):
            return True
    except Exception:
        pass

    if os.getenv("AUTH_ENABLED", "true").lower() == "false":
        return True

    if os.getenv("LOCALHOST_BYPASS", "false").lower() == "true" and _is_trusted_loopback(request):
        return True

    auth_mgr = getattr(request.app.state, "auth_manager", None)
    if not auth_mgr or not auth_mgr.is_configured:
        return False

    try:
        from routes.auth_routes import SESSION_COOKIE
    except Exception:
        SESSION_COOKIE = "odysseus_session"
    session_token = request.cookies.get(SESSION_COOKIE)
    if not session_token:
        return False
    username = auth_mgr.get_username_for_token(session_token)
    if not username:
        return False
    if require_admin_role:
        return bool(auth_mgr.is_admin(username))
    return True


def _require_pc_admin(request: Request) -> None:
    """Restrict PC-side management routes (QR, PIN, firewall, hotspot, queues) to admins."""
    if not _has_valid_ows_session(request, require_admin_role=True):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Akses khusus admin OWS dari PC.",
        )


def _load_metadata() -> dict:
    if os.path.exists(META_FILE):
        try:
            with open(META_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
                if "send_files" in data and "received_files" in data:
                    cur_tok = str(data.get("token") or "").strip()
                    if len(cur_tok) < _MIN_TOKEN_LEN:
                        data["token"] = _generate_transfer_token()
                        data["token_created_at"] = datetime.now().isoformat()
                        _save_metadata(data)
                    return data
        except Exception as e:
            logger.warning("Error reading metadata.json: %s", e)

    token = _generate_transfer_token()
    initial_data = {
        "token": token,
        "token_created_at": datetime.now().isoformat(),
        "send_files": {},
        "received_files": {},
    }
    _save_metadata(initial_data)
    return initial_data


def _save_metadata(data: dict) -> None:
    try:
        with open(META_FILE, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2, ensure_ascii=False)
    except Exception as e:
        logger.error("Error saving metadata.json: %s", e)


def _format_size(size_bytes: int) -> str:
    if size_bytes < 1024:
        return f"{size_bytes} B"
    if size_bytes < 1024 * 1024:
        return f"{size_bytes / 1024:.1f} KB"
    if size_bytes < 1024 * 1024 * 1024:
        return f"{size_bytes / (1024 * 1024):.1f} MB"
    return f"{size_bytes / (1024 * 1024 * 1024):.2f} GB"


def _is_virtual_alias(alias: str) -> bool:
    low = (alias or "").lower()
    return any(kw in low for kw in _VIRTUAL_KEYWORDS)


def _classify_adapter(alias: str, ip: str) -> tuple[str, str]:
    low = (alias or "").lower()
    if ip.startswith("192.168.137.") or "local area connection*" in low:
        return "hotspot", "Hotspot PC"
    if "wi-fi" in low or "wifi" in low or "wlan" in low or "wireless" in low:
        return "wifi", f"Wi-Fi ({ip})"
    if "ethernet" in low or low.startswith("eth") or low.startswith("en"):
        return "lan", f"LAN ({ip})"
    if alias:
        return "other", f"{alias} ({ip})"
    return "other", ip


def _probe_outbound_ip() -> Optional[str]:
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.settimeout(0.3)
        s.connect(("8.8.8.8", 80))
        cand = s.getsockname()[0]
        s.close()
        if cand and not cand.startswith("127.") and not cand.startswith("169.254."):
            return cand
    except Exception:
        pass
    return None


def _windows_ipv4_adapters() -> List[Dict[str, str]]:
    if sys.platform != "win32":
        return []
    ps_script = (
        "Get-NetIPAddress -AddressFamily IPv4 | "
        "Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } | "
        "Select-Object InterfaceAlias,IPAddress | ConvertTo-Json -Compress"
    )
    kwargs: dict = {
        "capture_output": True,
        "text": True,
        "timeout": 2.5,
        "encoding": "utf-8",
        "errors": "replace",
    }
    kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        res = subprocess.run(
            ["powershell.exe", "-NoProfile", "-Command", ps_script],
            **kwargs,
        )
        raw = (res.stdout or "").strip()
        if not raw:
            return []
        parsed = json.loads(raw)
        if isinstance(parsed, dict):
            parsed = [parsed]
        out: List[Dict[str, str]] = []
        for item in parsed:
            ip = str(item.get("IPAddress") or "").strip()
            alias = str(item.get("InterfaceAlias") or "").strip()
            if ip and not ip.startswith("127.") and not ip.startswith("169.254."):
                out.append({"ip": ip, "alias": alias})
        return out
    except Exception as e:
        logger.debug("PowerShell adapter probe failed: %s", e)
        return []


def _linux_ipv4_adapters() -> List[Dict[str, str]]:
    """Probe active IPv4 interfaces on Linux using `ip -j -4 addr show` (with text fallback)."""
    if sys.platform == "win32":
        return []
    out: List[Dict[str, str]] = []
    try:
        res = subprocess.run(
            ["ip", "-j", "-4", "addr", "show", "up"],
            capture_output=True,
            text=True,
            timeout=2.5,
            encoding="utf-8",
            errors="replace",
        )
        if res.returncode == 0 and (res.stdout or "").strip():
            data = json.loads(res.stdout)
            for iface in data:
                ifname = str(iface.get("ifname") or "").strip()
                if ifname == "lo":
                    continue
                for info in iface.get("addr_info") or []:
                    ip = str(info.get("local") or "").strip()
                    if ip and not ip.startswith("127.") and not ip.startswith("169.254."):
                        out.append({"ip": ip, "alias": ifname})
            if out:
                return out
    except Exception as e:
        logger.debug("Linux ip -j adapter probe note: %s", e)

    try:
        res = subprocess.run(
            ["ip", "-o", "-4", "addr", "show", "up"],
            capture_output=True,
            text=True,
            timeout=2.5,
            encoding="utf-8",
            errors="replace",
        )
        if res.returncode == 0:
            for line in (res.stdout or "").splitlines():
                parts = line.split()
                if len(parts) >= 4 and parts[2] == "inet":
                    ifname = parts[1]
                    ip = parts[3].split("/", 1)[0]
                    if ifname != "lo" and ip and not ip.startswith("127.") and not ip.startswith("169.254."):
                        out.append({"ip": ip, "alias": ifname})
    except Exception as e:
        logger.debug("Linux ip -o adapter probe note: %s", e)
    return out


def _get_network_ips(force_refresh: bool = False) -> dict:
    """
    Detects active IPv4 addresses prioritizing real Wi-Fi/LAN adapters
    over virtual/VPN adapters, while also recognizing Windows Mobile Hotspot.
    """
    global _CACHED_IPS, _CACHED_IP_TIME
    now = time.time()
    if not force_refresh and _CACHED_IPS and (now - _CACHED_IP_TIME < 20):
        return _CACHED_IPS

    outbound_ip = _probe_outbound_ip()
    raw_adapters = _windows_ipv4_adapters() if sys.platform == "win32" else _linux_ipv4_adapters()

    if not raw_adapters:
        try:
            hostname = socket.gethostname()
            _, _, addrs = socket.gethostbyname_ex(hostname)
            for addr in addrs:
                if addr and not addr.startswith("127.") and not addr.startswith("169.254."):
                    raw_adapters.append({"ip": addr, "alias": ""})
        except Exception as e:
            logger.debug("Host IP resolution note: %s", e)

    if outbound_ip and not any(a["ip"] == outbound_ip for a in raw_adapters):
        raw_adapters.append({"ip": outbound_ip, "alias": ""})

    pc_hotspot_ip = "192.168.137.1"
    pc_hotspot_active = False
    seen = set()
    candidates: List[Dict[str, object]] = []

    for item in raw_adapters:
        ip = item["ip"]
        alias = item.get("alias", "")
        if ip in seen:
            continue
        seen.add(ip)
        is_virtual = _is_virtual_alias(alias)
        kind, label = _classify_adapter(alias, ip)
        if kind == "hotspot":
            pc_hotspot_ip = ip
            pc_hotspot_active = True
            label = f"Hotspot PC ({ip})"
        candidates.append({
            "ip": ip,
            "alias": alias,
            "kind": kind,
            "label": label,
            "is_virtual": is_virtual,
            "is_primary": ip == outbound_ip,
        })

    def _sort_key(c: dict) -> tuple:
        kind_rank = {"wifi": 0, "lan": 1, "other": 2, "hotspot": 3}.get(c["kind"], 4)
        return (
            1 if c["is_virtual"] else 0,
            0 if c["is_primary"] else 1,
            kind_rank,
            c["ip"],
        )

    candidates.sort(key=_sort_key)

    lan_candidates = [c for c in candidates if c["kind"] != "hotspot" and not c["is_virtual"]]
    if not lan_candidates:
        lan_candidates = [c for c in candidates if c["kind"] != "hotspot"]

    primary_lan_ip = lan_candidates[0]["ip"] if lan_candidates else (
        outbound_ip or (pc_hotspot_ip if pc_hotspot_active else "127.0.0.1")
    )

    result = {
        "pc_hotspot_ip": pc_hotspot_ip,
        "mobile_hotspot_ip": primary_lan_ip,
        "primary_lan_ip": primary_lan_ip,
        "pc_hotspot_active": pc_hotspot_active,
        "candidates": [
            {"ip": c["ip"], "label": c["label"], "kind": c["kind"], "alias": c["alias"]}
            for c in candidates
            if not c["is_virtual"] or c["is_primary"]
        ],
    }
    _CACHED_IPS = result
    _CACHED_IP_TIME = now
    return result


def _resolve_active_ip(ips: dict, mode: Optional[str] = "auto", preferred_ip: Optional[str] = None) -> tuple[str, str]:
    """Resolve (selected_mode, active_ip) with Wi-Fi/LAN-first auto selection."""
    req_ip = (preferred_ip or "").strip()
    valid_ips = {c["ip"] for c in ips.get("candidates", [])}
    valid_ips.add(ips["pc_hotspot_ip"])
    valid_ips.add(ips["mobile_hotspot_ip"])

    if req_ip and req_ip in valid_ips:
        mode_out = "pc" if req_ip == ips["pc_hotspot_ip"] and ips["pc_hotspot_active"] else "wifi"
        return mode_out, req_ip

    raw_mode = (mode or "auto").strip().lower()
    if raw_mode == "pc":
        return "pc", ips["pc_hotspot_ip"]
    if raw_mode in ("mobile", "wifi", "lan"):
        return "wifi", ips["mobile_hotspot_ip"]

    # Auto mode: prefer active Wi-Fi/LAN IP; fall back to PC hotspot if active
    lan_ip = ips.get("primary_lan_ip") or ips["mobile_hotspot_ip"]
    if lan_ip and lan_ip != "127.0.0.1":
        return "wifi", lan_ip
    if ips.get("pc_hotspot_active"):
        return "pc", ips["pc_hotspot_ip"]
    return "wifi", lan_ip or "127.0.0.1"


def _is_firewall_allowed() -> bool:
    """Checks if port 7000 is allowed in Windows Defender Firewall."""
    if sys.platform != "win32":
        return True
    kwargs: dict = {
        "capture_output": True,
        "text": True,
        "timeout": 2,
        "encoding": "utf-8",
        "errors": "replace",
    }
    kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    for rule_name in ("Odysseus LAN Transfer", "OWS Web Interface"):
        try:
            res = subprocess.run(
                ["netsh", "advfirewall", "firewall", "show", "rule", f"name={rule_name}"],
                **kwargs,
            )
            out = (res.stdout or "").lower()
            if "enabled:" in out and "yes" in out and "action:" in out and "allow" in out:
                return True
        except Exception:
            continue
    return False


def _content_disposition(filename: str) -> str:
    safe_ascii = "".join(c if 32 <= ord(c) < 127 and c not in '"\\' else "_" for c in (filename or "file"))
    encoded = quote(filename or "file", safe="")
    return f"attachment; filename=\"{safe_ascii}\"; filename*=UTF-8''{encoded}"


def _deduplicate_arcname(name: str, used: set) -> str:
    clean = os.path.basename((name or "file").strip()) or "file"
    if clean not in used:
        used.add(clean)
        return clean
    stem, ext = os.path.splitext(clean)
    idx = 2
    while True:
        cand = f"{stem} ({idx}){ext}"
        if cand not in used:
            used.add(cand)
            return cand
        idx += 1


def _build_zip_response(file_entries: List[dict], zip_prefix: str) -> FileResponse:
    """
    Create a disk-backed ZIP archive using ZIP_STORED so large/multi-file
    downloads stay fast, use minimal RAM, send Content-Length, and auto-clean.
    """
    existing = [f for f in file_entries if f.get("path") and os.path.exists(f["path"])]
    if not existing:
        raise HTTPException(status_code=400, detail="Tidak ada file untuk diunduh.")

    tmp = tempfile.NamedTemporaryFile(prefix="hotdrop_", suffix=".zip", delete=False)
    tmp_path = tmp.name
    tmp.close()

    try:
        used_names = set()
        with zipfile.ZipFile(tmp_path, "w", compression=zipfile.ZIP_STORED, allowZip64=True) as zf:
            for finfo in existing:
                arcname = _deduplicate_arcname(finfo.get("name") or os.path.basename(finfo["path"]), used_names)
                zf.write(finfo["path"], arcname=arcname)
    except Exception as exc:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        logger.error("Failed to build HotDrop ZIP: %s", exc)
        raise HTTPException(status_code=500, detail="Gagal menyiapkan arsip ZIP.")

    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    zip_name = f"{zip_prefix}_{timestamp}.zip"

    def _cleanup() -> None:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass

    return FileResponse(
        path=tmp_path,
        filename=zip_name,
        media_type="application/zip",
        headers={"Content-Disposition": _content_disposition(zip_name)},
        background=BackgroundTask(_cleanup),
    )


def _get_windows_clipboard() -> Optional[str]:
    if sys.platform != "win32":
        import shutil as _shutil
        cmds = []
        if os.environ.get("WAYLAND_DISPLAY") and _shutil.which("wl-paste"):
            cmds.append(["wl-paste", "--no-newline"])
        if _shutil.which("xclip"):
            cmds.append(["xclip", "-selection", "clipboard", "-o"])
        if _shutil.which("xsel"):
            cmds.append(["xsel", "--clipboard", "--output"])
        for cmd in cmds:
            try:
                res = subprocess.run(cmd, capture_output=True, text=True, timeout=1.5)
                if res.returncode == 0:
                    return res.stdout
            except Exception:
                continue
        return None
    try:
        import win32clipboard
        import win32con
        win32clipboard.OpenClipboard()
        try:
            if win32clipboard.IsClipboardFormatAvailable(win32con.CF_UNICODETEXT):
                return win32clipboard.GetClipboardData(win32con.CF_UNICODETEXT)
        finally:
            win32clipboard.CloseClipboard()
    except Exception as e:
        logger.debug("Error reading Windows clipboard: %s", e)
    return None


def _client_label_from_ua(ua: str) -> str:
    low = (ua or "").lower()
    if "android" in low:
        os_name = "Android"
    elif "iphone" in low:
        os_name = "iPhone"
    elif "ipad" in low:
        os_name = "iPad"
    elif "windows" in low:
        os_name = "Windows"
    elif "mac os" in low or "macintosh" in low:
        os_name = "Mac"
    else:
        os_name = "Perangkat"
    if "edg/" in low:
        br = "Edge"
    elif "chrome/" in low and "safari/" in low:
        br = "Chrome"
    elif "firefox/" in low:
        br = "Firefox"
    elif "safari/" in low:
        br = "Safari"
    else:
        br = ""
    return f"{os_name} · {br}" if br else os_name


def _record_client(request: Request) -> None:
    ip = request.client.host if request.client else ""
    if not ip or ip in ("127.0.0.1", "::1", "localhost"):
        return
    try:
        ips = _get_network_ips()
        host_ips = {ips["pc_hotspot_ip"], ips["mobile_hotspot_ip"]}
        for c in ips.get("candidates", []):
            host_ips.add(c["ip"])
        if ip in host_ips:
            return
    except Exception:
        pass
    ua = request.headers.get("User-Agent", "")
    _CONNECTED_CLIENTS[ip] = {
        "ip": ip,
        "name": _client_label_from_ua(ua),
        "last_seen": time.time(),
    }


def _get_connected_devices() -> List[dict]:
    now = time.time()
    stale = [ip for ip, info in _CONNECTED_CLIENTS.items() if now - info.get("last_seen", 0) > _CLIENT_TTL_SECONDS]
    for ip in stale:
        _CONNECTED_CLIENTS.pop(ip, None)
    devs = [
        {"ip": info["ip"], "name": info["name"]}
        for info in sorted(_CONNECTED_CLIENTS.values(), key=lambda x: x.get("last_seen", 0), reverse=True)
    ]
    return devs


def _clear_windows_clipboard() -> bool:
    if sys.platform != "win32":
        return _set_windows_clipboard("")
    try:
        import win32clipboard
        win32clipboard.OpenClipboard()
        try:
            win32clipboard.EmptyClipboard()
            return True
        finally:
            win32clipboard.CloseClipboard()
    except Exception as e:
        logger.debug("Error clearing Windows clipboard: %s", e)
        return False


def _set_windows_clipboard(text: str) -> bool:
    if sys.platform != "win32":
        import shutil as _shutil
        cmds = []
        if os.environ.get("WAYLAND_DISPLAY") and _shutil.which("wl-copy"):
            cmds.append(["wl-copy"])
        if _shutil.which("xclip"):
            cmds.append(["xclip", "-selection", "clipboard"])
        if _shutil.which("xsel"):
            cmds.append(["xsel", "--clipboard", "--input"])
        for cmd in cmds:
            try:
                res = subprocess.run(cmd, input=text, text=True, capture_output=True, timeout=1.5)
                if res.returncode == 0:
                    return True
            except Exception:
                continue
        return False
    try:
        import win32clipboard
        import win32con
        win32clipboard.OpenClipboard()
        try:
            win32clipboard.EmptyClipboard()
            win32clipboard.SetClipboardData(win32con.CF_UNICODETEXT, text)
            return True
        finally:
            win32clipboard.CloseClipboard()
    except Exception as e:
        logger.warning("Error setting Windows clipboard: %s", e)
        return False


def _verify_access(request: Request, token: Optional[str] = None) -> bool:
    # 1. Valid logged-in OWS session (PC browser) or explicit dev localhost bypass.
    if _has_valid_ows_session(request, require_admin_role=False):
        return True

    # 2. Phone / QR pairing PIN check (constant-time + per-IP failure rate limit).
    client_ip = (request.client.host if request.client else "unknown") or "unknown"
    if _is_pin_rate_limited(client_ip):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Terlalu banyak percobaan PIN salah. Coba lagi dalam 1 menit.",
        )

    meta = _load_metadata()
    valid_token = str(meta.get("token") or "").strip().upper()
    req_token = str(
        token or request.query_params.get("token") or request.headers.get("X-Transfer-Token") or ""
    ).strip().upper()
    if req_token and valid_token and secrets.compare_digest(req_token, valid_token):
        _clear_pin_failures(client_ip)
        return True

    if req_token:
        _record_pin_failure(client_ip)
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="Token/PIN tidak valid. Pindai ulang QR code dari PC.",
    )


def _prune_missing_files(meta: dict) -> bool:
    changed = False
    for bucket in ("send_files", "received_files"):
        items = meta.get(bucket, {})
        cleaned = {fid: finfo for fid, finfo in items.items() if os.path.exists(finfo.get("path", ""))}
        if len(cleaned) != len(items):
            meta[bucket] = cleaned
            changed = True
    return changed


def _save_upload_file(upload: UploadFile, dest_dir: str, *, extra: Optional[dict] = None) -> dict:
    file_id = str(uuid.uuid4())
    original_filename = upload.filename or "unnamed_file"
    safe_name = "".join(c for c in original_filename if c.isalnum() or c in "._- ()[]").strip()
    if not safe_name:
        safe_name = f"file_{file_id[:8]}"
    dest_path = os.path.join(dest_dir, f"{file_id}_{safe_name}")
    return file_id, original_filename, safe_name, dest_path


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------

async def _handle_raw_stream_upload(
    request: Request,
    dest_dir: str,
    bucket: str,
    filename: Optional[str],
    token: Optional[str],
) -> dict:
    """
    Stream request body directly to disk with ZERO multipart temp-file copy.
    Handles multi-GB files cleanly and removes partial files on disconnect/error.
    """
    _verify_access(request, token)
    _record_client(request)

    raw_name = (
        unquote(request.headers.get("X-File-Name") or "")
        or filename
        or "unnamed_file"
    ).strip()
    original_filename = os.path.basename(raw_name) or "unnamed_file"
    file_id = str(uuid.uuid4())
    safe_name = "".join(c for c in original_filename if c.isalnum() or c in "._- ()[]").strip()
    if not safe_name:
        safe_name = f"file_{file_id[:8]}"
    dest_path = os.path.join(dest_dir, f"{file_id}_{safe_name}")

    size_bytes = 0
    try:
        with open(dest_path, "wb") as buffer:
            async for chunk in request.stream():
                if not chunk:
                    continue
                buffer.write(chunk)
                size_bytes += len(chunk)
    except Exception as exc:
        try:
            if os.path.exists(dest_path):
                os.remove(dest_path)
        except OSError:
            pass
        logger.warning("HotDrop raw upload interrupted for %s: %s", original_filename, exc)
        raise HTTPException(status_code=499, detail="Unggahan terputus atau dibatalkan.")

    if size_bytes == 0:
        try:
            if os.path.exists(dest_path):
                os.remove(dest_path)
        except OSError:
            pass
        raise HTTPException(status_code=400, detail="File kosong atau tidak diterima.")

    mimetype = (request.headers.get("X-File-Type") or request.headers.get("Content-Type") or "application/octet-stream").split(";")[0].strip()
    ts_key = "uploaded_at" if bucket == "send_files" else "received_at"
    file_info = {
        "id": file_id,
        "name": original_filename,
        "safe_name": safe_name,
        "path": dest_path,
        "size": size_bytes,
        "formatted_size": _format_size(size_bytes),
        "mimetype": mimetype or "application/octet-stream",
        ts_key: datetime.now().isoformat(),
    }
    if bucket == "send_files":
        file_info["downloads"] = 0

    meta = _load_metadata()
    meta.setdefault(bucket, {})[file_id] = file_info
    _save_metadata(meta)
    return {"success": True, "files": [file_info], "file": file_info}


def setup_lan_transfer_routes():
    """Builds and returns the LAN Transfer (HotDrop) APIRouter."""

    @router.get("/transfer", response_class=HTMLResponse)
    async def serve_mobile_portal(request: Request):
        mobile_path = os.path.join(BASE_DIR, "static", "transfer-mobile.html")
        from src.app_helpers import serve_html_with_nonce
        if os.path.exists(mobile_path):
            return serve_html_with_nonce(request, mobile_path)
        return HTMLResponse("<h2>Transfer Mobile Portal belum terinstal.</h2>", status_code=404)

    @router.get("/api/lan-transfer/info")
    async def get_transfer_info(
        request: Request,
        mode: Optional[str] = "auto",
        ip: Optional[str] = None,
        refresh: bool = False,
    ):
        _require_pc_admin(request)
        meta = _load_metadata()
        ips = _get_network_ips(force_refresh=refresh)
        port = int(os.getenv("APP_PORT", "7000"))
        token = meta.get("token", "")

        selected_mode, active_ip = _resolve_active_ip(ips, mode=mode, preferred_ip=ip)
        pc_hotspot_url = f"http://{ips['pc_hotspot_ip']}:{port}/transfer?token={token}"
        mobile_hotspot_url = f"http://{ips['mobile_hotspot_ip']}:{port}/transfer?token={token}"
        active_url = f"http://{active_ip}:{port}/transfer?token={token}"

        if _prune_missing_files(meta):
            _save_metadata(meta)

        return {
            "success": True,
            "mode": selected_mode,
            "active_ip": active_ip,
            "local_ip": active_ip,
            "pc_hotspot_ip": ips["pc_hotspot_ip"],
            "mobile_hotspot_ip": ips["mobile_hotspot_ip"],
            "pc_hotspot_active": ips["pc_hotspot_active"],
            "ip_candidates": ips.get("candidates", []),
            "connected_devices": _get_connected_devices(),
            "firewall_allowed": _is_firewall_allowed(),
            "port": port,
            "token": token,
            "transfer_url": active_url,
            "pc_hotspot_url": pc_hotspot_url,
            "mobile_hotspot_url": mobile_hotspot_url,
            "send_count": len(meta.get("send_files", {})),
            "received_count": len(meta.get("received_files", {})),
        }

    @router.get("/api/lan-transfer/qr.svg")
    async def get_qr_svg(
        request: Request,
        mode: Optional[str] = "auto",
        ip: Optional[str] = None,
    ):
        _require_pc_admin(request)
        try:
            import qrcode
            import qrcode.image.svg

            meta = _load_metadata()
            ips = _get_network_ips()
            port = int(os.getenv("APP_PORT", "7000"))
            token = meta.get("token", "")
            _, active_ip = _resolve_active_ip(ips, mode=mode, preferred_ip=ip)
            transfer_url = f"http://{active_ip}:{port}/transfer?token={token}"

            factory = qrcode.image.svg.SvgPathImage
            img = qrcode.make(transfer_url, image_factory=factory, box_size=10, border=1)
            svg_content = img.to_string()
            return Response(
                content=svg_content,
                media_type="image/svg+xml",
                headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
            )
        except Exception as e:
            logger.error("Error generating QR SVG: %s", e)
            raise HTTPException(status_code=500, detail="Gagal membuat QR Code")

    @router.post("/api/lan-transfer/token/refresh")
    async def refresh_token(
        request: Request,
        mode: Optional[str] = "auto",
        ip: Optional[str] = None,
    ):
        _require_pc_admin(request)
        meta = _load_metadata()
        new_token = _generate_transfer_token()
        meta["token"] = new_token
        meta["token_created_at"] = datetime.now().isoformat()
        _save_metadata(meta)

        ips = _get_network_ips()
        port = int(os.getenv("APP_PORT", "7000"))
        selected_mode, active_ip = _resolve_active_ip(ips, mode=mode, preferred_ip=ip)
        transfer_url = f"http://{active_ip}:{port}/transfer?token={new_token}"

        return {
            "success": True,
            "token": new_token,
            "mode": selected_mode,
            "active_ip": active_ip,
            "transfer_url": transfer_url,
            "pc_hotspot_url": f"http://{ips['pc_hotspot_ip']}:{port}/transfer?token={new_token}",
            "mobile_hotspot_url": f"http://{ips['mobile_hotspot_ip']}:{port}/transfer?token={new_token}",
        }

    @router.post("/api/lan-transfer/open-hotspot-settings")
    async def open_hotspot_settings(request: Request):
        _require_pc_admin(request)
        if sys.platform == "win32":
            try:
                subprocess.Popen(["cmd", "/c", "start", "ms-settings:network-mobilehotspot"])
                return {"success": True, "message": "Membuka pengaturan Hotspot Windows..."}
            except Exception as e:
                logger.error("Error opening hotspot settings: %s", e)
                return {"success": False, "message": str(e)}
        return {"success": False, "message": "Fitur ini khusus untuk Windows."}

    @router.post("/api/lan-transfer/allow-firewall")
    async def allow_firewall_route(request: Request):
        _require_pc_admin(request)
        global _CACHED_IPS, _CACHED_IP_TIME
        _CACHED_IPS = None
        _CACHED_IP_TIME = 0.0

        if sys.platform != "win32":
            port = os.getenv("APP_PORT", "7000")
            return {
                "success": True,
                "message": f"Di Ubuntu/Debian, izinkan port melalui terminal: sudo ufw allow {port}/tcp",
            }

        is_admin = False
        try:
            import ctypes
            is_admin = ctypes.windll.shell32.IsUserAnAdmin() != 0
        except Exception:
            pass

        if is_admin:
            try:
                subprocess.run(
                    ["netsh", "advfirewall", "firewall", "delete", "rule", "name=Odysseus LAN Transfer"],
                    capture_output=True, check=False,
                )
                subprocess.run(
                    ["netsh", "advfirewall", "firewall", "add", "rule", "name=Odysseus LAN Transfer", "dir=in", "action=allow", "protocol=TCP", "localport=7000", "profile=any"],
                    capture_output=True, check=False,
                )
                return {"success": True, "message": "Port 7000 diizinkan di Windows Firewall."}
            except Exception as e:
                logger.error("Error applying firewall rule directly: %s", e)

        bat_path = os.path.join(BASE_DIR, "allow_firewall.bat")
        if not os.path.exists(bat_path):
            raise HTTPException(status_code=404, detail="File allow_firewall.bat tidak ditemukan.")

        try:
            ps_cmd = f"Start-Process -FilePath '{bat_path}' -Verb RunAs"
            subprocess.Popen(["powershell.exe", "-WindowStyle", "Hidden", "-Command", ps_cmd])
            return {"success": True, "message": "Klik 'Yes' pada jendela Administrator untuk membuka port 7000."}
        except Exception as e:
            logger.error("Error launching allow_firewall.bat: %s", e)
            return {"success": False, "message": f"Gagal menjalankan firewall script: {e}"}

    # -----------------------------------------------------------------------
    # PC -> Phone
    # -----------------------------------------------------------------------

    @router.post("/api/lan-transfer/upload")
    async def upload_files(
        request: Request,
        files: List[UploadFile] = File(...),
        token: Optional[str] = Query(None),
    ):
        _require_pc_admin(request)
        meta = _load_metadata()
        added_files = []

        for upload in files:
            file_id, original_filename, safe_name, dest_path = _save_upload_file(upload, SEND_DIR)
            size_bytes = 0
            with open(dest_path, "wb") as buffer:
                while chunk := await upload.read(1024 * 1024):
                    buffer.write(chunk)
                    size_bytes += len(chunk)

            file_info = {
                "id": file_id,
                "name": original_filename,
                "safe_name": safe_name,
                "path": dest_path,
                "size": size_bytes,
                "formatted_size": _format_size(size_bytes),
                "mimetype": upload.content_type or "application/octet-stream",
                "uploaded_at": datetime.now().isoformat(),
                "downloads": 0,
            }
            meta["send_files"][file_id] = file_info
            added_files.append(file_info)

        _save_metadata(meta)
        return {"success": True, "files": added_files}

    @router.post("/api/lan-transfer/upload-raw")
    async def upload_raw_file(
        request: Request,
        filename: Optional[str] = Query(None),
        token: Optional[str] = Query(None),
    ):
        _require_pc_admin(request)
        return await _handle_raw_stream_upload(request, SEND_DIR, "send_files", filename, token)

    @router.get("/api/lan-transfer/files")
    async def list_send_files(request: Request, token: Optional[str] = None):
        _verify_access(request, token)
        _record_client(request)
        meta = _load_metadata()
        send_files = list(meta.get("send_files", {}).values())
        send_files.sort(key=lambda x: x.get("uploaded_at", ""), reverse=True)
        return {"success": True, "files": send_files}

    @router.get("/api/lan-transfer/download/{file_id}")
    async def download_file(file_id: str, request: Request, token: Optional[str] = None):
        _verify_access(request, token)
        meta = _load_metadata()
        file_info = meta.get("send_files", {}).get(file_id)

        if not file_info or not os.path.exists(file_info.get("path", "")):
            raise HTTPException(status_code=404, detail="File tidak ditemukan atau telah dihapus.")

        file_info["downloads"] = file_info.get("downloads", 0) + 1
        _save_metadata(meta)

        return FileResponse(
            path=file_info["path"],
            filename=file_info["name"],
            media_type=file_info.get("mimetype", "application/octet-stream"),
            headers={"Content-Disposition": _content_disposition(file_info["name"])},
        )

    @router.get("/api/lan-transfer/download-all")
    async def download_all_zip(request: Request, token: Optional[str] = None):
        _verify_access(request, token)
        meta = _load_metadata()
        send_files = list(meta.get("send_files", {}).values())
        if not send_files:
            raise HTTPException(status_code=400, detail="Tidak ada file untuk diunduh.")

        for finfo in send_files:
            if finfo.get("path") and os.path.exists(finfo["path"]):
                finfo["downloads"] = finfo.get("downloads", 0) + 1
        _save_metadata(meta)

        return _build_zip_response(send_files, "HotDrop_Kirim")

    @router.delete("/api/lan-transfer/files/{file_id}")
    async def delete_send_file(file_id: str, request: Request, token: Optional[str] = Query(None)):
        _require_pc_admin(request)
        meta = _load_metadata()
        file_info = meta.get("send_files", {}).pop(file_id, None)

        if file_info and os.path.exists(file_info.get("path", "")):
            try:
                os.remove(file_info["path"])
            except Exception as e:
                logger.error("Error deleting file %s: %s", file_info["path"], e)

        _save_metadata(meta)
        return {"success": True, "message": "File dihapus."}

    @router.post("/api/lan-transfer/clear-send")
    async def clear_send_files(request: Request):
        _require_pc_admin(request)
        meta = _load_metadata()
        for finfo in meta.get("send_files", {}).values():
            p = finfo.get("path")
            if p and os.path.exists(p):
                try:
                    os.remove(p)
                except Exception:
                    pass
        meta["send_files"] = {}
        _save_metadata(meta)
        return {"success": True, "message": "Antrean kirim dibersihkan."}

    # -----------------------------------------------------------------------
    # Phone -> PC
    # -----------------------------------------------------------------------

    @router.post("/api/lan-transfer/mobile-upload")
    async def mobile_upload(
        request: Request,
        files: List[UploadFile] = File(...),
        token: Optional[str] = Query(None),
    ):
        _verify_access(request, token)
        _record_client(request)
        meta = _load_metadata()
        uploaded_files = []

        for upload in files:
            file_id, original_filename, safe_name, dest_path = _save_upload_file(upload, RECEIVED_DIR)
            size_bytes = 0
            with open(dest_path, "wb") as buffer:
                while chunk := await upload.read(1024 * 1024):
                    buffer.write(chunk)
                    size_bytes += len(chunk)

            file_info = {
                "id": file_id,
                "name": original_filename,
                "safe_name": safe_name,
                "path": dest_path,
                "size": size_bytes,
                "formatted_size": _format_size(size_bytes),
                "mimetype": upload.content_type or "application/octet-stream",
                "received_at": datetime.now().isoformat(),
            }
            meta["received_files"][file_id] = file_info
            uploaded_files.append(file_info)

        _save_metadata(meta)
        return {"success": True, "message": f"{len(uploaded_files)} file diterima", "files": uploaded_files}

    @router.post("/api/lan-transfer/mobile-upload-raw")
    async def mobile_upload_raw(
        request: Request,
        filename: Optional[str] = Query(None),
        token: Optional[str] = Query(None),
    ):
        return await _handle_raw_stream_upload(request, RECEIVED_DIR, "received_files", filename, token)

    @router.get("/api/lan-transfer/received")
    async def list_received_files(request: Request):
        _require_pc_admin(request)
        meta = _load_metadata()
        received_files = list(meta.get("received_files", {}).values())
        received_files.sort(key=lambda x: x.get("received_at", ""), reverse=True)
        return {"success": True, "files": received_files}

    @router.get("/api/lan-transfer/download-received/{file_id}")
    async def download_received_file(file_id: str, request: Request):
        _require_pc_admin(request)
        meta = _load_metadata()
        file_info = meta.get("received_files", {}).get(file_id)

        if not file_info or not os.path.exists(file_info.get("path", "")):
            raise HTTPException(status_code=404, detail="File tidak ditemukan.")

        return FileResponse(
            path=file_info["path"],
            filename=file_info["name"],
            media_type=file_info.get("mimetype", "application/octet-stream"),
            headers={"Content-Disposition": _content_disposition(file_info["name"])},
        )

    @router.get("/api/lan-transfer/download-all-received")
    async def download_all_received_zip(request: Request):
        _require_pc_admin(request)
        meta = _load_metadata()
        received_files = list(meta.get("received_files", {}).values())
        if not received_files:
            raise HTTPException(status_code=400, detail="Tidak ada file untuk diunduh.")
        return _build_zip_response(received_files, "HotDrop_Terima")

    @router.delete("/api/lan-transfer/received/{file_id}")
    async def delete_received_file(file_id: str, request: Request):
        _require_pc_admin(request)
        meta = _load_metadata()
        file_info = meta.get("received_files", {}).pop(file_id, None)

        if file_info and os.path.exists(file_info.get("path", "")):
            try:
                os.remove(file_info["path"])
            except Exception:
                pass

        _save_metadata(meta)
        return {"success": True, "message": "File dihapus."}

    @router.post("/api/lan-transfer/clear-received")
    async def clear_received_files(request: Request):
        _require_pc_admin(request)
        meta = _load_metadata()
        for finfo in meta.get("received_files", {}).values():
            p = finfo.get("path")
            if p and os.path.exists(p):
                try:
                    os.remove(p)
                except Exception:
                    pass
        meta["received_files"] = {}
        _save_metadata(meta)
        return {"success": True, "message": "Daftar terima dibersihkan."}

    # -----------------------------------------------------------------------
    # Shared Clipboard: PC <-> Phone
    # -----------------------------------------------------------------------

    @router.get("/api/lan-transfer/clipboard")
    async def get_clipboard(request: Request, token: Optional[str] = Query(None)):
        _verify_access(request, token)
        _record_client(request)
        meta = _load_metadata()
        clip = meta.get("clipboard") or {}

        os_text = _get_windows_clipboard()
        if os_text is not None and os_text.strip() and os_text != clip.get("text"):
            clip = {
                "text": os_text,
                "updated_at": datetime.now().isoformat(),
                "source": "pc",
            }
            meta["clipboard"] = clip
            _save_metadata(meta)

        return {
            "success": True,
            "text": clip.get("text", ""),
            "updated_at": clip.get("updated_at", ""),
            "source": clip.get("source", "pc"),
        }

    @router.post("/api/lan-transfer/clipboard")
    async def set_clipboard(request: Request, token: Optional[str] = Query(None)):
        _verify_access(request, token)
        _record_client(request)
        try:
            body = await request.json()
        except Exception:
            body = {}

        text = body.get("text", "")
        source = body.get("source", "hp")

        meta = _load_metadata()
        clip = {
            "text": text,
            "updated_at": datetime.now().isoformat(),
            "source": source,
        }
        meta["clipboard"] = clip
        _save_metadata(meta)

        os_synced = _set_windows_clipboard(text) if text else False
        return {
            "success": True,
            "message": "Disalin ke clipboard PC" if os_synced else "Clipboard disinkronkan",
            "text": text,
            "updated_at": clip["updated_at"],
            "source": source,
            "os_synced": os_synced,
        }

    @router.post("/api/lan-transfer/clipboard/clear")
    async def clear_clipboard(request: Request, token: Optional[str] = Query(None)):
        _verify_access(request, token)
        _record_client(request)
        meta = _load_metadata()
        meta["clipboard"] = {
            "text": "",
            "updated_at": "",
            "source": "",
        }
        _save_metadata(meta)
        os_cleared = _clear_windows_clipboard()
        return {
            "success": True,
            "message": "Clipboard dibersihkan",
            "os_cleared": os_cleared,
        }

    return router
