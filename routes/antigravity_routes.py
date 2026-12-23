"""Antigravity CLI (`agy`) provider setup, status, MCP sync, and internal doc-event routes."""

from __future__ import annotations

import json
import logging
import secrets
import uuid
from typing import Any, Dict, Optional

from fastapi import APIRouter, Body, HTTPException, Request

from core.database import ModelEndpoint, SessionLocal
from core.middleware import require_admin
from src import antigravity_cli
from src.auth_helpers import get_current_user

logger = logging.getLogger(__name__)


def _provision_antigravity_endpoint(owner: Optional[str], models: list[str]) -> Dict[str, Any]:
    base = antigravity_cli.ANTIGRAVITY_CLI_BASE_URL
    db = SessionLocal()
    try:
        ep = (
            db.query(ModelEndpoint)
            .filter(
                ModelEndpoint.base_url == base,
                ModelEndpoint.owner == owner,
            )
            .first()
        )
        if ep is None:
            ep = ModelEndpoint(
                id=str(uuid.uuid4())[:8],
                name="Antigravity CLI",
                base_url=base,
                model_type="llm",
                endpoint_kind="cli",
                owner=owner,
            )
            db.add(ep)
        ep.name = "Antigravity CLI"
        ep.base_url = base
        ep.api_key = None
        ep.is_enabled = True
        ep.supports_tools = True
        ep.model_type = "llm"
        ep.endpoint_kind = "cli"
        ep.model_refresh_mode = "manual"
        ep.cached_models = json.dumps(models)
        db.commit()
        return {
            "id": ep.id,
            "name": ep.name,
            "base_url": ep.base_url,
            "models": models,
        }
    finally:
        db.close()


def create_antigravity_routes() -> APIRouter:
    router = APIRouter(prefix="/api/antigravity-cli", tags=["antigravity-cli"])

    @router.get("/status")
    def agy_status(request: Request):
        require_admin(request)
        return antigravity_cli.check_cli_status()

    @router.post("/connect")
    def agy_connect(request: Request, body: Dict[str, Any] = Body(default_factory=dict)):
        require_admin(request)
        owner = get_current_user(request)
        status = antigravity_cli.check_cli_status()
        if not status.get("installed"):
            raise HTTPException(503, status.get("error") or "Antigravity CLI (`agy`) not found.")
        if not status.get("authenticated"):
            raise HTTPException(401, status.get("error") or "Run `agy login` in terminal first.")

        model_ids = [m["id"] for m in status.get("models", []) if m.get("id")]
        if not model_ids:
            raise HTTPException(502, "No models returned by `agy models`.")

        ep = _provision_antigravity_endpoint(owner=owner, models=model_ids)
        sync_mcp = bool(body.get("sync_mcp", True))
        include_builtin = bool(body.get("include_builtin_mcp", True))
        mcp_result = (
            antigravity_cli.sync_mcp_servers_to_agy(owner=owner, include_builtin=include_builtin)
            if sync_mcp else None
        )
        return {
            "ok": True,
            "endpoint": ep,
            "models_detailed": status.get("models", []),
            "mcp": mcp_result,
        }

    @router.post("/sync-mcp")
    def agy_sync_mcp(request: Request, body: Dict[str, Any] = Body(default_factory=dict)):
        require_admin(request)
        owner = get_current_user(request)
        include_builtin = bool(body.get("include_builtin_mcp", True))
        res = antigravity_cli.sync_mcp_servers_to_agy(owner=owner, include_builtin=include_builtin)
        if not res.get("ok") and not res.get("registered"):
            raise HTTPException(500, res.get("error") or "Failed to register OWS MCP servers to agy.")
        return res

    @router.post("/disconnect")
    def agy_disconnect(request: Request):
        require_admin(request)
        owner = get_current_user(request)
        db = SessionLocal()
        try:
            rows = (
                db.query(ModelEndpoint)
                .filter(
                    ModelEndpoint.base_url == antigravity_cli.ANTIGRAVITY_CLI_BASE_URL,
                    ModelEndpoint.owner == owner,
                )
                .all()
            )
            for ep in rows:
                ep.is_enabled = False
            db.commit()
            return {"ok": True, "disabled": len(rows)}
        finally:
            db.close()

    @router.post("/internal/doc-event")
    async def agy_internal_doc_event(request: Request, body: Dict[str, Any] = Body(default_factory=dict)):
        """Loopback webhook used by `mcp_servers/ows_server.py` for live Doc Panel updates."""
        client_host = request.client.host if request.client else None
        if client_host not in ("127.0.0.1", "::1"):
            raise HTTPException(403, "Loopback only")
        expected = antigravity_cli.get_doc_event_secret()
        provided = (request.headers.get("X-OWS-Doc-Event-Token") or "").strip()
        if not provided or not secrets.compare_digest(provided, expected):
            raise HTTPException(403, "Invalid internal token")
        session_id = str(body.get("session_id") or "").strip()
        event_payload = body.get("event")
        if not session_id or not isinstance(event_payload, dict):
            return {"delivered": 0}
        count = antigravity_cli.push_doc_event_for_session(session_id, event_payload)
        return {"delivered": count}

    return router
