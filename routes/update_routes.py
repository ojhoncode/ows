"""OWS Update routes — check GitHub repo/releases and apply safe updates."""

from __future__ import annotations

import logging
import os
import sys
import threading
import time
import urllib.error
import uuid
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

import update_core
from core.middleware import require_admin

logger = logging.getLogger(__name__)

_JOBS_LOCK = threading.Lock()
_UPDATE_JOBS: dict[str, dict[str, Any]] = {}


def _is_frozen() -> bool:
    return bool(getattr(sys, "frozen", False))


def _requires_cli_update() -> bool:
    """True when running as a root-owned Linux system package (e.g. /opt/ows)."""
    if sys.platform == "win32" or _is_frozen():
        return False
    return not os.access(update_core.BASE_DIR, os.W_OK)


def _pick_installer_asset(release: dict | None) -> dict | None:
    if not release:
        return None
    wanted_ext = ".exe" if sys.platform == "win32" else ".deb"
    for asset in release.get("assets") or []:
        name = str(asset.get("name") or "").lower()
        if name.endswith(wanted_ext) and ("ows" in name or "setup" in name or "installer" in name):
            return asset
    return None


class RepoUpdateBody(BaseModel):
    repository: str


class ApplyUpdateBody(BaseModel):
    force: bool = False


def setup_update_routes() -> APIRouter:
    router = APIRouter(prefix="/api/update", tags=["update"])

    @router.get("/status")
    async def get_update_status(request: Request):
        require_admin(request)
        info = update_core.load_local_version()
        ver = str(info.get("version") or "3.0.0").lstrip("vV")
        repo = str(info.get("repository") or update_core.DEFAULT_REPO)
        return {
            "name": info.get("name", "OWS"),
            "version": ver,
            "displayVersion": update_core.format_display_version(ver),
            "releaseDate": info.get("release_date", ""),
            "repository": repo,
            "mode": "frozen" if _is_frozen() else "source",
        }

    @router.post("/repo")
    async def update_repo_url(body: RepoUpdateBody, request: Request):
        require_admin(request)
        try:
            saved = update_core.save_local_repo(body.repository)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except Exception as exc:
            logger.exception("Failed to save repository URL")
            raise HTTPException(status_code=500, detail=str(exc))
        ver = str(saved.get("version") or "3.0.0").lstrip("vV")
        return {
            "ok": True,
            "repository": saved.get("repository"),
            "version": ver,
            "displayVersion": update_core.format_display_version(ver),
        }

    @router.get("/check")
    async def check_for_updates(request: Request):
        require_admin(request)
        info = update_core.load_local_version()
        current_ver = str(info.get("version") or "3.0.0").lstrip("vV")
        repo_url = str(info.get("repository") or update_core.DEFAULT_REPO)

        try:
            _, canonical_repo = update_core.normalize_repo(repo_url)
        except ValueError as exc:
            return {
                "ok": False,
                "currentVersion": current_ver,
                "displayCurrentVersion": update_core.format_display_version(current_ver),
                "repository": repo_url,
                "mode": "frozen" if _is_frozen() else "source",
                "error": str(exc),
            }

        remote_info = None
        release_info = None
        errors: list[str] = []

        try:
            remote_info = update_core.check_remote_version(canonical_repo)
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                errors.append("version.json belum ditemukan di branch main repositori GitHub.")
            else:
                errors.append(f"HTTP {exc.code} saat membaca version.json.")
        except Exception as exc:
            errors.append(f"Tidak dapat terhubung ke GitHub: {exc}")

        try:
            release_info = update_core.check_github_release(canonical_repo)
        except urllib.error.HTTPError as exc:
            if exc.code != 404:
                logger.debug("GitHub release API error: %s", exc)
        except Exception as exc:
            logger.debug("GitHub release check skipped: %s", exc)

        if not remote_info and not release_info:
            return {
                "ok": False,
                "currentVersion": current_ver,
                "displayCurrentVersion": update_core.format_display_version(current_ver),
                "repository": canonical_repo,
                "mode": "frozen" if _is_frozen() else "source",
                "updateAvailable": False,
                "error": errors[0] if errors else "Tidak dapat memeriksa pembaruan.",
            }

        remote_ver = ""
        release_date = ""
        if remote_info:
            remote_ver = str(remote_info.get("version") or "").lstrip("vV")
            release_date = str(remote_info.get("release_date") or "")
        if release_info and (not remote_ver or update_core.is_newer_version(release_info.get("version", ""), remote_ver)):
            remote_ver = str(release_info.get("version") or "").lstrip("vV")
            if not release_date:
                release_date = str(release_info.get("publishedAt") or "")[:10]

        has_update = bool(remote_ver) and update_core.is_newer_version(remote_ver, current_ver)
        installer_asset = _pick_installer_asset(release_info)

        return {
            "ok": True,
            "currentVersion": current_ver,
            "displayCurrentVersion": update_core.format_display_version(current_ver),
            "remoteVersion": remote_ver or current_ver,
            "displayRemoteVersion": update_core.format_display_version(remote_ver or current_ver),
            "releaseDate": release_date,
            "repository": canonical_repo,
            "mode": "frozen" if _is_frozen() else "source",
            "updateAvailable": has_update,
            "releaseUrl": (release_info or {}).get("releaseUrl") or f"{canonical_repo}/releases",
            "releaseNotes": (release_info or {}).get("body") or "",
            "installerAsset": installer_asset,
        }

    @router.post("/apply")
    async def apply_update(body: ApplyUpdateBody, request: Request):
        require_admin(request)
        info = update_core.load_local_version()
        repo_url = str(info.get("repository") or update_core.DEFAULT_REPO)
        _, canonical_repo = update_core.normalize_repo(repo_url)
        mode = "frozen" if _is_frozen() else "source"

        job_id = uuid.uuid4().hex[:12]
        with _JOBS_LOCK:
            _UPDATE_JOBS[job_id] = {
                "jobId": job_id,
                "status": "running",
                "mode": mode,
                "percent": 0,
                "message": "Menyiapkan proses pembaruan...",
                "restartRequired": False,
                "installerPath": None,
                "releaseUrl": None,
                "error": None,
                "createdAt": time.time(),
                "updatedAt": time.time(),
            }

        def _worker():
            try:
                def _cb(pct: int, msg: str):
                    _set_job(job_id, percent=pct, message=msg)

                if _requires_cli_update():
                    _set_job(
                        job_id,
                        status="done",
                        percent=100,
                        message="OWS terpasang di /opt/ows (paket sistem Linux). Jalankan di terminal: sudo ows --update",
                        cliCommand="sudo ows --update",
                    )
                elif mode == "source":
                    result = update_core.perform_update(canonical_repo, progress_cb=_cb)
                    _set_job(
                        job_id,
                        status="done",
                        percent=100,
                        message="Pembaruan berhasil diterapkan. Silakan restart OWS.",
                        restartRequired=True,
                        newVersion=result.get("newVersion", ""),
                        updatedCount=result.get("updatedCount", 0),
                    )
                else:
                    _cb(5, "Mencari installer terbaru di GitHub Releases...")
                    release = update_core.check_github_release(canonical_repo)
                    asset = _pick_installer_asset(release)
                    if asset:
                        path = update_core.download_installer_asset(
                            asset["url"],
                            asset["name"],
                            progress_cb=_cb,
                        )
                        _set_job(
                            job_id,
                            status="done",
                            percent=100,
                            message=f"Installer berhasil diunduh ke {path}. Jalankan installer untuk memperbarui OWS.",
                            installerPath=path,
                            releaseUrl=(release or {}).get("releaseUrl"),
                        )
                    else:
                        rel_url = (release or {}).get("releaseUrl") or f"{canonical_repo}/releases"
                        ext_label = ".exe" if sys.platform == "win32" else ".deb"
                        _set_job(
                            job_id,
                            status="done",
                            percent=100,
                            message=f"Asset installer {ext_label} belum tersedia di GitHub Releases. Buka halaman rilis atau jalankan sudo ows --update di Linux.",
                            releaseUrl=rel_url,
                        )
            except Exception as exc:
                logger.exception("Update job %s failed", job_id)
                _set_job(
                    job_id,
                    status="error",
                    message=f"Gagal memperbarui: {exc}",
                    error=str(exc),
                )

        threading.Thread(target=_worker, daemon=True, name=f"ows-update-{job_id}").start()
        return {"ok": True, "jobId": job_id, "mode": mode}

    @router.get("/job/{job_id}")
    async def get_update_job(job_id: str, request: Request):
        require_admin(request)
        with _JOBS_LOCK:
            job = _UPDATE_JOBS.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job update tidak ditemukan.")
        return job

    return router
