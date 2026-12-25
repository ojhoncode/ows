#!/usr/bin/env python3
"""OWS - Safe Auto-Update Engine (Zero Data Loss).
Downloads and updates application files from GitHub without touching
user databases, personal documents, auth accounts, or .env settings.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
import zipfile
from typing import Callable, Optional

if getattr(sys, "frozen", False):
    BASE_DIR = os.path.dirname(os.path.abspath(sys.executable))
    _INTERNAL_VERSION = os.path.join(BASE_DIR, "_internal", "version.json")
    VERSION_FILE = os.path.join(BASE_DIR, "version.json")
    if not os.path.exists(VERSION_FILE) and os.path.exists(_INTERNAL_VERSION):
        VERSION_FILE = _INTERNAL_VERSION
else:
    BASE_DIR = os.path.dirname(os.path.abspath(__file__))
    VERSION_FILE = os.path.join(BASE_DIR, "version.json")

DEFAULT_REPO = "https://github.com/ojhoncode/ows"

# Directories and files that must NEVER be overwritten during an update
PROTECTED_ITEMS = {
    "data",
    ".env",
    ".agy_doc_event_token",
    "metadata.json",
    "venv",
    ".git",
    "logs",
    "scratch",
    "bin",
}

_LINUX_SKIP_ITEMS = {"installer"}
_LINUX_SKIP_EXTS = {".exe", ".dll", ".bat", ".vbs", ".ps1", ".cmd", ".msi"}


def _fix_linux_permissions(base_dir: str) -> None:
    """Keep app files readable and scripts executable after updating on Linux."""
    if os.name == "nt":
        return
    _skip_dirs = ("venv", "data", "logs", ".git", "__pycache__", "bin")
    _non_exec_script_exts = (".py", ".md", ".txt", ".json", ".eml")
    _root_exec_files = ("app.py", "setup.py", "check_system.py", "update_core.py", "launcher.py")
    for dp, dns, fns in os.walk(base_dir):
        dns[:] = [d for d in dns if d not in _skip_dirs]
        rel_dir = os.path.relpath(dp, base_dir)
        in_scripts = rel_dir == "scripts" or rel_dir.startswith("scripts" + os.sep)
        for fn in fns:
            fp = os.path.join(dp, fn)
            try:
                is_exec = fn.endswith(".sh") or (
                    dp == base_dir and fn in _root_exec_files
                )
                if not is_exec and in_scripts and not fn.endswith(_non_exec_script_exts):
                    with open(fp, "rb") as f:
                        is_exec = f.read(2) == b"#!"
                os.chmod(fp, 0o755 if is_exec else 0o644)
            except OSError:
                pass


def _run_setup_safely(venv_py: str, setup_script: str) -> None:
    """Run setup.py after update without leaving root-owned DB files on Linux."""
    env = os.environ.copy()
    env["OWS_SKIP_ADMIN_PROMPT"] = "1"
    env["OWS_SKIP_RUN_HINT"] = "1"
    if os.name != "nt" and hasattr(os, "geteuid") and os.geteuid() == 0:
        try:
            import pwd
            pw = pwd.getpwnam("ows")
            data_dir = env.get("OWS_DATA_DIR") or "/var/lib/ows/data"
            env_file = env.get("OWS_ENV_FILE") or "/etc/ows/ows.env"
            cmd_str = (
                f"OWS_DATA_DIR='{data_dir}' OWS_ENV_FILE='{env_file}' "
                f"OWS_SKIP_ADMIN_PROMPT=1 OWS_SKIP_RUN_HINT=1 "
                f"'{venv_py}' '{setup_script}'"
            )
            subprocess.run(["su", "-s", "/bin/sh", pw.pw_name, "-c", cmd_str], capture_output=True, check=False)
            return
        except KeyError:
            pass
    subprocess.run([venv_py, setup_script], env=env, capture_output=True, check=False)

_GITHUB_SLUG_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")


def normalize_repo(repo_url: str) -> tuple[str, str]:
    """Return (owner/repo, https://github.com/owner/repo) or raise ValueError."""
    raw = str(repo_url or "").strip()
    if not raw:
        raise ValueError("URL repositori GitHub kosong.")
    for prefix in ("https://github.com/", "http://github.com/", "github.com/", "git@github.com:"):
        if raw.lower().startswith(prefix):
            raw = raw[len(prefix):]
            break
    raw = raw.strip("/").removesuffix(".git").strip("/")
    if not _GITHUB_SLUG_RE.match(raw):
        raise ValueError(f"Format repositori GitHub tidak valid: {repo_url}")
    return raw, f"https://github.com/{raw}"


def format_display_version(ver: str) -> str:
    clean = str(ver or "0.0.0").strip().lstrip("vV")
    return f"V{clean}" if clean else "V0.0.0"


def load_local_version() -> dict:
    if os.path.exists(VERSION_FILE):
        try:
            with open(VERSION_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
                if isinstance(data, dict):
                    return data
        except Exception:
            pass
    return {"version": "3.0.0", "repository": DEFAULT_REPO}


def save_local_repo(repo_url: str) -> dict:
    """Persist a validated GitHub repository URL into version.json."""
    _, canonical = normalize_repo(repo_url)
    data = load_local_version()
    data["repository"] = canonical
    target = os.path.join(BASE_DIR, "version.json")
    if getattr(sys, "frozen", False) and os.path.exists(VERSION_FILE):
        target = VERSION_FILE
    with open(target, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
    return data


def _version_tuple(v: str) -> tuple[int, ...]:
    clean = str(v or "").strip().lstrip("vV")
    # Drop pre-release/build suffix like -beta.1 or +build
    clean = re.split(r"[-+]", clean, maxsplit=1)[0]
    parts = []
    for x in clean.split("."):
        m = re.match(r"(\d+)", x.strip())
        parts.append(int(m.group(1)) if m else 0)
    while len(parts) < 3:
        parts.append(0)
    return tuple(parts)


def is_newer_version(remote_ver: str, local_ver: str) -> bool:
    try:
        return _version_tuple(remote_ver) > _version_tuple(local_ver)
    except Exception:
        return str(remote_ver).strip().lstrip("vV") != str(local_ver).strip().lstrip("vV")


def check_remote_version(repo_url: str) -> dict:
    clean_repo, _ = normalize_repo(repo_url)
    raw_url = f"https://raw.githubusercontent.com/{clean_repo}/main/version.json"
    req = urllib.request.Request(raw_url, headers={"User-Agent": "OWS-Updater/3.0"})
    with urllib.request.urlopen(req, timeout=12) as resp:
        return json.loads(resp.read().decode("utf-8"))


def check_github_release(repo_url: str) -> Optional[dict]:
    """Query GitHub Releases latest endpoint. Returns None when no release exists (404)."""
    clean_repo, _ = normalize_repo(repo_url)
    api_url = f"https://api.github.com/repos/{clean_repo}/releases/latest"
    req = urllib.request.Request(
        api_url,
        headers={
            "User-Agent": "OWS-Updater/3.0",
            "Accept": "application/vnd.github+json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=12) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise
    tag = str(data.get("tag_name") or "").strip()
    assets = []
    for a in data.get("assets") or []:
        name = str(a.get("name") or "")
        url = str(a.get("browser_download_url") or "")
        if name and url:
            assets.append({
                "name": name,
                "size": int(a.get("size") or 0),
                "url": url,
            })
    return {
        "tagName": tag,
        "version": tag.lstrip("vV"),
        "name": str(data.get("name") or tag),
        "body": str(data.get("body") or ""),
        "publishedAt": str(data.get("published_at") or ""),
        "releaseUrl": str(data.get("html_url") or f"https://github.com/{clean_repo}/releases/latest"),
        "assets": assets,
    }


def download_installer_asset(
    asset_url: str,
    filename: str,
    dest_dir: Optional[str] = None,
    progress_cb: Optional[Callable[[int, str], None]] = None,
) -> str:
    """Download a GitHub release installer asset to dest_dir (defaults to Downloads)."""
    if not dest_dir:
        dest_dir = os.path.join(os.path.expanduser("~"), "Downloads")
    os.makedirs(dest_dir, exist_ok=True)
    safe_name = os.path.basename(filename) or ("OWS-Installer.exe" if sys.platform == "win32" else "ows_latest_all.deb")
    dest_path = os.path.join(dest_dir, safe_name)

    if progress_cb:
        progress_cb(5, f"Mengunduh {safe_name}...")

    req = urllib.request.Request(asset_url, headers={"User-Agent": "OWS-Updater/3.0"})
    with urllib.request.urlopen(req, timeout=120) as resp, open(dest_path, "wb") as out:
        total = int(resp.headers.get("Content-Length") or 0)
        downloaded = 0
        while True:
            chunk = resp.read(256 * 1024)
            if not chunk:
                break
            out.write(chunk)
            downloaded += len(chunk)
            if progress_cb and total > 0:
                pct = min(98, 5 + int((downloaded / total) * 90))
                mb_done = downloaded / (1024 * 1024)
                mb_tot = total / (1024 * 1024)
                progress_cb(pct, f"Mengunduh {safe_name} ({mb_done:.1f} / {mb_tot:.1f} MB)...")

    if progress_cb:
        progress_cb(100, f"Installer tersimpan di {dest_path}")
    return dest_path


def perform_update(
    repo_url: str,
    progress_cb: Optional[Callable[[int, str], None]] = None,
) -> dict:
    clean_repo, _ = normalize_repo(repo_url)
    zip_url = f"https://github.com/{clean_repo}/archive/refs/heads/main.zip"

    def _emit(pct: int, msg: str):
        print(msg)
        if progress_cb:
            progress_cb(pct, msg)

    _emit(5, f"Mengunduh pembaruan dari {zip_url}...")
    temp_dir = tempfile.mkdtemp(prefix="ows_update_")
    zip_path = os.path.join(temp_dir, "update.zip")

    try:
        req = urllib.request.Request(zip_url, headers={"User-Agent": "OWS-Updater/3.0"})
        with urllib.request.urlopen(req, timeout=120) as resp, open(zip_path, "wb") as out_file:
            total = int(resp.headers.get("Content-Length") or 0)
            downloaded = 0
            while True:
                chunk = resp.read(128 * 1024)
                if not chunk:
                    break
                out_file.write(chunk)
                downloaded += len(chunk)
                if progress_cb and total > 0:
                    pct = min(45, 5 + int((downloaded / total) * 40))
                    progress_cb(pct, f"Mengunduh paket update ({pct}%)...")
        _emit(48, "Berkas pembaruan berhasil diunduh.")

        extract_dir = os.path.join(temp_dir, "extracted")
        os.makedirs(extract_dir, exist_ok=True)
        real_extract_dir = os.path.realpath(extract_dir)
        with zipfile.ZipFile(zip_path, "r") as zip_ref:
            for member in zip_ref.infolist():
                # Reject symlinks inside archive
                mode = (member.external_attr >> 16) & 0o170000
                if mode == 0o120000:
                    raise ValueError(f"Arsip update berisi symlink yang tidak diizinkan: {member.filename}")
                target_path = os.path.realpath(os.path.join(extract_dir, member.filename))
                if target_path != real_extract_dir and not target_path.startswith(real_extract_dir + os.sep):
                    raise ValueError(f"Path arsip update di luar direktori target: {member.filename}")
            zip_ref.extractall(extract_dir)
        _emit(62, "Ekstraksi berkas selesai.")

        extracted_roots = [
            os.path.join(extract_dir, d)
            for d in os.listdir(extract_dir)
            if os.path.isdir(os.path.join(extract_dir, d))
        ]
        source_root = extracted_roots[0] if extracted_roots else extract_dir

        _emit(68, "Menerapkan berkas program (data & .env tetap aman)...")
        updated_count = 0
        for item in os.listdir(source_root):
            if item in PROTECTED_ITEMS:
                continue
            if os.name != "nt":
                if item in _LINUX_SKIP_ITEMS or os.path.splitext(item)[1].lower() in _LINUX_SKIP_EXTS:
                    continue

            src_item = os.path.join(source_root, item)
            dst_item = os.path.join(BASE_DIR, item)

            if os.path.isdir(src_item):
                shutil.copytree(src_item, dst_item, dirs_exist_ok=True)
                updated_count += 1
            else:
                shutil.copy2(src_item, dst_item)
                updated_count += 1

        _fix_linux_permissions(BASE_DIR)

        _emit(80, f"{updated_count} modul/berkas program berhasil diperbarui.")

        venv_bin_dir = os.path.join(BASE_DIR, "venv", "Scripts" if os.name == "nt" else "bin")
        venv_pip = os.path.join(venv_bin_dir, "pip.exe" if os.name == "nt" else "pip")
        req_file = os.path.join(BASE_DIR, "requirements.txt")
        if os.name != "nt":
            linux_req = os.path.join(BASE_DIR, "requirements-linux.txt")
            if os.path.exists(linux_req):
                req_file = linux_req
        if os.path.exists(venv_pip) and os.path.exists(req_file):
            _emit(85, "Memeriksa dependensi Python...")
            pip_args = [venv_pip, "install", "-r", req_file, "--quiet"]
            if os.name != "nt":
                pip_args.append("--prefer-binary")
            subprocess.run(pip_args, check=False)

        venv_py = os.path.join(venv_bin_dir, "python.exe" if os.name == "nt" else "python")
        setup_script = os.path.join(BASE_DIR, "setup.py")
        if os.path.exists(venv_py) and os.path.exists(setup_script):
            _emit(93, "Memverifikasi struktur database...")
            _run_setup_safely(venv_py, setup_script)

        new_info = load_local_version()
        _emit(100, "Pembaruan selesai! Silakan restart OWS untuk menerapkan perubahan.")
        return {
            "updatedCount": updated_count,
            "newVersion": new_info.get("version", ""),
            "restartRequired": True,
        }
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)


def main():
    print("=" * 68)
    print("                PEMERIKSA PEMBARUAN OWS")
    print("=" * 68)
    print()

    local_info = load_local_version()
    current_ver = local_info.get("version", "3.0.0")
    repo_url = local_info.get("repository", DEFAULT_REPO)

    print(f"Versi OWS Terpasang : {format_display_version(current_ver)}")

    if not repo_url or "USERNAME" in repo_url:
        print("[INFO] Repositori GitHub resmi belum dikonfigurasi pada version.json.")
        if len(sys.argv) > 1 and sys.argv[1].startswith("http"):
            repo_url = sys.argv[1]
        else:
            return

    try:
        print(f"Memeriksa pembaruan ke {repo_url}...")
        remote_info = check_remote_version(repo_url)
        remote_ver = remote_info.get("version", current_ver)
        print(f"Versi Terbaru di Server : {format_display_version(remote_ver)}")
        print()

        if "--check" in sys.argv:
            has_update = is_newer_version(remote_ver, current_ver)
            if has_update:
                print(f"[UPDATE] Pembaruan tersedia: {format_display_version(current_ver)} -> {format_display_version(remote_ver)}")
                print("         Jalankan: sudo ows --update")
            else:
                print("[OK] Aplikasi OWS Anda sudah menggunakan versi paling mutakhir.")
            return

        if is_newer_version(remote_ver, current_ver) or "--force" in sys.argv:
            print("Pembaruan ditemukan! Memulai proses update otomatis...")
            perform_update(repo_url)
        else:
            print("[OK] Aplikasi OWS Anda sudah menggunakan versi paling mutakhir.")
    except Exception as ex:
        print(f"[CATATAN] Tidak dapat terhubung ke server pembaruan: {ex}")
        print("          Pastikan koneksi internet aktif.")


if __name__ == "__main__":
    main()
