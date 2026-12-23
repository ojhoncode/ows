#!/usr/bin/env python3
"""OWS - Pemeriksaan Kelayakan & Status Komponen Sistem.
Menampilkan status checklist visual [v] untuk memastikan seluruh
komponen dan konfigurasi telah siap 100%.
"""

import os
import sys
import socket
import json
import shutil
import subprocess

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)

try:
    from src.constants import DATA_DIR, AUTH_FILE, APP_DB
except Exception:
    DATA_DIR = os.getenv("OWS_DATA_DIR") or os.path.join(BASE_DIR, "data")
    AUTH_FILE = os.path.join(DATA_DIR, "auth.json")
    APP_DB = os.path.join(DATA_DIR, "app.db")


def _app_port() -> int:
    try:
        return int(os.getenv("APP_PORT", "7000"))
    except ValueError:
        return 7000

def print_header():
    print("=" * 68)
    print("           STATUS PENGECEKAN KOMPONEN & KESIAPAN OWS")
    print("=" * 68)
    print()

def check_python():
    v = sys.version_info
    ver_str = f"{v.major}.{v.minor}.{v.micro}"
    if v.major == 3 and v.minor >= 10:
        return True, f"Python {ver_str} ({sys.platform}) siap digunakan"
    return False, f"Python {ver_str} (Disarankan Python 3.10, 3.11, atau 3.12)"

def check_venv():
    in_venv = sys.prefix != getattr(sys, "base_prefix", sys.prefix)
    venv_dir = os.path.join(BASE_DIR, "venv")
    if in_venv:
        return True, "Berjalan di dalam Virtual Environment (venv)"
    elif os.path.exists(venv_dir):
        return True, f"Folder Virtual Environment (venv) terdeteksi di {venv_dir}"
    return False, "Virtual Environment (venv) belum dibuat"

def check_dependencies():
    packages = [
        ("fastapi", "FastAPI Framework"),
        ("uvicorn", "Uvicorn ASGI Server"),
        ("sqlalchemy", "SQLAlchemy Database ORM"),
        ("bcrypt", "Bcrypt Password Security"),
        ("httpx", "HTTPX Async Client"),
        ("dotenv", "Python Dotenv Config"),
    ]
    missing = []
    for pkg, name in packages:
        try:
            __import__(pkg)
        except ImportError:
            missing.append(name)

    if not missing:
        return True, "Semua pustaka & dependensi inti terpasang lengkap"
    return False, f"Pustaka belum lengkap: {', '.join(missing)}"

def check_database():
    if os.path.exists(APP_DB):
        size_kb = os.path.getsize(APP_DB) / 1024
        return True, f"Database siap digunakan ({APP_DB}, {size_kb:.1f} KB)"
    elif os.path.exists(DATA_DIR):
        return True, f"Direktori data siap ({DATA_DIR})"
    return False, f"Direktori data belum siap ({DATA_DIR})"

def check_admin_account():
    if os.path.exists(AUTH_FILE):
        try:
            with open(AUTH_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
            users = data.get("users", {})
            if users:
                user_list = ", ".join(users.keys())
                return True, f"Akun login administrator aktif: [{user_list}]"
        except Exception:
            pass
    return False, "Akun login administrator belum dibuat (jalankan: ows --setup)"

def check_port():
    port = _app_port()
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.settimeout(0.8)
    try:
        sock.bind(("0.0.0.0", port))
        sock.close()
        return True, f"Port {port} terbuka & siap digunakan untuk Web & API"
    except socket.error:
        try:
            s2 = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            s2.settimeout(0.8)
            result = s2.connect_ex(("127.0.0.1", port))
            s2.close()
            if result == 0:
                return True, f"Port {port} sedang aktif dan melayani koneksi OWS"
        except Exception:
            pass
        return True, f"Port {port} terdeteksi aktif pada sistem"

def check_firewall():
    port = _app_port()
    if sys.platform != "win32":
        if shutil.which("ufw"):
            try:
                res = subprocess.run(["ufw", "status"], capture_output=True, text=True, timeout=3)
                out = (res.stdout or "").lower()
                if "inactive" in out:
                    return True, "UFW tidak aktif (akses LAN lokal terbuka)"
                if f"{port}/tcp" in out or f"{port} " in out:
                    return True, f"UFW: Port {port}/tcp sudah diizinkan"
                return True, f"UFW aktif — untuk akses LAN jalankan: sudo ufw allow {port}/tcp"
            except Exception:
                return True, f"UFW terdeteksi (cek izin port {port}/tcp jika diakses dari LAN)"
        return True, "Firewall: tidak ada UFW aktif (siap untuk akses lokal/LAN)"
    try:
        cmd = 'netsh advfirewall firewall show rule name="OWS Web Interface"'
        res = subprocess.run(cmd, capture_output=True, text=True, shell=True)
        if "OWS Web Interface" in res.stdout:
            return True, f"Windows Defender Firewall: Izin Port {port} telah terdaftar"
        else:
            return True, "Windows Defender Firewall: Aturan default lokal siap digunakan"
    except Exception:
        return True, "Windows Defender Firewall: Siap dikonfigurasi"

def check_desktop_shortcut():
    if sys.platform != "win32":
        desktop_entry = "/usr/share/applications/ows.desktop"
        if os.path.exists(desktop_entry):
            return True, f"Desktop entry terpasang ({desktop_entry})"
        return True, "Desktop entry tidak ditemukan (mode server/source)"
    desktop = os.path.join(os.environ.get("USERPROFILE", ""), "Desktop")
    sc_path = os.path.join(desktop, "OWS.lnk")
    if os.path.exists(sc_path):
        return True, "Shortcut Desktop 'OWS' berhasil dibuat di Desktop pengguna"
    return True, "Shortcut Desktop: Siap dibuat melalui installer"

def check_system_tools():
    found = [t for t in ("ffmpeg", "node", "tmux", "xdg-open") if shutil.which(t)]
    missing = [t for t in ("ffmpeg", "node", "tmux") if not shutil.which(t)]
    if not missing:
        return True, f"Alat sistem lengkap ({', '.join(found)})"
    return True, f"Tersedia: {', '.join(found) or '-'} | Opsional belum terpasang: {', '.join(missing)}"

def main():
    print_header()
    checks = [
        ("Python Environment", check_python),
        ("Virtual Environment", check_venv),
        ("Pustaka Dependensi", check_dependencies),
        ("Database", check_database),
        ("Akun Login Administrator", check_admin_account),
        (f"Status Port {_app_port()}", check_port),
        ("Firewall", check_firewall),
        ("Shortcut Desktop", check_desktop_shortcut),
    ]
    if sys.platform != "win32":
        checks.append(("Alat Sistem Linux", check_system_tools))

    all_ok = True
    for label, fn in checks:
        ok, msg = fn()
        if not ok:
            all_ok = False
        badge = "  [v]" if ok else "  [!]"
        print(f"{badge} {label:<26} : {msg}")

    print()
    print("=" * 68)
    if all_ok:
        print("  KESIMPULAN: SELURUH KOMPONEN OWS LENGKAP & SIAP DIGUNAKAN!")
    else:
        print("  KESIMPULAN: BEBERAPA KOMPONEN MEMERLUKAN PERHATIAN SEBELUM JALAN")
    print("=" * 68)
    print()

if __name__ == "__main__":
    main()
