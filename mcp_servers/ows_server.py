"""
ows_server.py

MCP server exposing OWS (Odysseus) Document Panel (read, create, edit, update,
suggest) and OWS Skills library tools for Antigravity CLI (`agy`) sessions.
Also notifies the local OWS loopback webhook so Document Panel changes appear
live in the user's open chat UI.
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional

from mcp.server import Server
from mcp.server.stdio import stdio_server
from mcp.types import TextContent, Tool
import mcp.types as types

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from mcp_servers._common import MAX_READ_CHARS, patch_mcp_server_decorators, truncate

patch_mcp_server_decorators(Server, types)

server = Server("ows")


def _configured_owner(arguments: Optional[dict] = None) -> Optional[str]:
    if isinstance(arguments, dict):
        arg_owner = str(arguments.get("_odysseus_owner") or "").strip()
        if arg_owner:
            return arg_owner
    for key in ("ODYSSEUS_OWNER", "ODYSSEUS_MCP_OWNER"):
        val = os.environ.get(key, "").strip()
        if val:
            return val
    return None


def _text(payload: Any) -> List[TextContent]:
    if isinstance(payload, str):
        return [TextContent(type="text", text=truncate(payload, MAX_READ_CHARS))]
    return [TextContent(type="text", text=truncate(json.dumps(payload, ensure_ascii=False, indent=2), MAX_READ_CHARS))]


def _notify_live_doc_event(session_id: Optional[str], event_payload: Dict[str, Any]) -> None:
    if not session_id or not isinstance(event_payload, dict):
        return
    base = (os.environ.get("ODYSSEUS_INTERNAL_URL") or "http://127.0.0.1:7000").strip().rstrip("/")
    secret = os.environ.get("ODYSSEUS_DOC_EVENT_SECRET", "").strip()
    if not secret:
        try:
            from src.antigravity_cli import get_doc_event_secret
            secret = get_doc_event_secret()
        except Exception:
            secret = ""
    if not secret:
        return
    url = f"{base}/api/antigravity-cli/internal/doc-event"
    body = json.dumps({"session_id": session_id, "event": event_payload}).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={
            "Content-Type": "application/json",
            "X-OWS-Doc-Event-Token": secret,
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=2.5) as resp:
            resp.read()
    except Exception as exc:
        print(f"[ows_server] live doc webhook failed ({url}): {exc}", file=sys.stderr)


def _resolve_doc_session_id(doc_id: str, fallback_session_id: Optional[str] = None) -> Optional[str]:
    if fallback_session_id:
        return fallback_session_id
    try:
        from core.database import Document, SessionLocal
        db = SessionLocal()
        try:
            row = db.query(Document.session_id).filter(Document.id == doc_id).first()
            return row[0] if row and row[0] else None
        finally:
            db.close()
    except Exception:
        return None


def _doc_dict(doc) -> Dict[str, Any]:
    return {
        "doc_id": doc.id,
        "title": doc.title,
        "language": doc.language or "markdown",
        "version": doc.version_count or 1,
        "session_id": doc.session_id,
        "updated_at": doc.updated_at.isoformat() if getattr(doc, "updated_at", None) else None,
        "content": doc.current_content or "",
    }


def _query_owned_doc(db, doc_id: str, owner: Optional[str]):
    from core.database import Document
    q = db.query(Document).filter(Document.id == doc_id, Document.is_active == True)
    if owner is not None:
        q = q.filter(Document.owner == owner)
    else:
        has_owners = db.query(Document.id).filter(Document.owner.isnot(None)).first() is not None
        if has_owners:
            q = q.filter(Document.owner.is_(None))
    return q.first()


@server.list_tools()
async def list_tools() -> List[Tool]:
    return [
        Tool(
            name="doc_list",
            description="List documents in the user's OWS Document Library or a specific chat session.",
            inputSchema={
                "type": "object",
                "properties": {
                    "session_id": {"type": "string", "description": "Optional OWS chat session ID filter"},
                    "search": {"type": "string", "description": "Optional title/content substring filter"},
                    "limit": {"type": "integer", "description": "Maximum documents to return (default 20)"},
                },
            },
        ),
        Tool(
            name="doc_get_active",
            description="Read the currently active document in the OWS Document Panel for a chat session.",
            inputSchema={
                "type": "object",
                "properties": {
                    "session_id": {"type": "string", "description": "OWS chat session ID (from Runtime Context)"},
                },
            },
        ),
        Tool(
            name="doc_read",
            description="Read full content and metadata of an OWS Document Panel document by ID.",
            inputSchema={
                "type": "object",
                "properties": {
                    "doc_id": {"type": "string", "description": "Document ID"},
                },
                "required": ["doc_id"],
            },
        ),
        Tool(
            name="doc_create",
            description="Create a new document in the user's OWS Document Panel and display it live.",
            inputSchema={
                "type": "object",
                "properties": {
                    "session_id": {"type": "string", "description": "OWS chat session ID"},
                    "title": {"type": "string", "description": "Document title"},
                    "content": {"type": "string", "description": "Document body content"},
                    "language": {"type": "string", "description": "Editor language (markdown, python, html, etc.)"},
                },
                "required": ["session_id", "title", "content"],
            },
        ),
        Tool(
            name="doc_edit",
            description="Edit an existing OWS Document Panel document using targeted find/replace pairs and sync live.",
            inputSchema={
                "type": "object",
                "properties": {
                    "doc_id": {"type": "string", "description": "Document ID to edit"},
                    "session_id": {"type": "string", "description": "Optional OWS chat session ID for live UI sync"},
                    "edits": {
                        "type": "array",
                        "description": "List of exact find/replace changes",
                        "items": {
                            "type": "object",
                            "properties": {
                                "find": {"type": "string"},
                                "replace": {"type": "string"},
                            },
                            "required": ["find", "replace"],
                        },
                    },
                },
                "required": ["doc_id", "edits"],
            },
        ),
        Tool(
            name="doc_update",
            description="Replace the entire content of an OWS Document Panel document and sync live.",
            inputSchema={
                "type": "object",
                "properties": {
                    "doc_id": {"type": "string", "description": "Document ID to overwrite"},
                    "content": {"type": "string", "description": "Complete updated document content"},
                    "session_id": {"type": "string", "description": "Optional OWS chat session ID for live UI sync"},
                },
                "required": ["doc_id", "content"],
            },
        ),
        Tool(
            name="doc_suggest",
            description="Attach inline review suggestions to an OWS Document Panel document without modifying it directly.",
            inputSchema={
                "type": "object",
                "properties": {
                    "doc_id": {"type": "string", "description": "Document ID"},
                    "session_id": {"type": "string", "description": "Optional OWS chat session ID for live UI sync"},
                    "suggestions": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "find": {"type": "string"},
                                "replace": {"type": "string"},
                                "reason": {"type": "string"},
                            },
                            "required": ["find", "replace"],
                        },
                    },
                },
                "required": ["doc_id", "suggestions"],
            },
        ),
        Tool(
            name="skills_list",
            description="List all OWS skills (name, category, status, description).",
            inputSchema={
                "type": "object",
                "properties": {
                    "category": {"type": "string", "description": "Optional category filter"},
                    "query": {"type": "string", "description": "Optional search substring"},
                },
            },
        ),
        Tool(
            name="skills_read",
            description="Read the full SKILL.md content of a named OWS skill.",
            inputSchema={
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "Skill slug/name"},
                },
                "required": ["name"],
            },
        ),
        Tool(
            name="skills_read_ref",
            description="Read a reference sub-file inside an OWS skill directory.",
            inputSchema={
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "Skill slug/name"},
                    "path": {"type": "string", "description": "Relative sub-path (e.g. references/guide.md)"},
                },
                "required": ["name", "path"],
            },
        ),
        Tool(
            name="skills_search",
            description="Search published and draft OWS skills matching a query.",
            inputSchema={
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Search keywords"},
                },
                "required": ["query"],
            },
        ),
    ]


@server.call_tool()
async def call_tool(name: str, arguments: dict) -> List[TextContent]:
    args = arguments or {}
    owner = _configured_owner(args)

    # ── Document Panel Tools ──────────────────────────────────────────────────
    if name == "doc_list":
        from core.database import Document, SessionLocal
        db = SessionLocal()
        try:
            q = db.query(Document).filter(Document.is_active == True)
            if owner is not None:
                q = q.filter(Document.owner == owner)
            else:
                has_owners = db.query(Document.id).filter(Document.owner.isnot(None)).first() is not None
                if has_owners:
                    q = q.filter(Document.owner.is_(None))
            sid = str(args.get("session_id") or "").strip()
            if sid:
                q = q.filter(Document.session_id == sid)
            search = str(args.get("search") or "").strip().lower()
            limit = max(1, min(int(args.get("limit") or 20), 50))
            rows = q.order_by(Document.updated_at.desc()).limit(limit * 2 if search else limit).all()
            out = []
            for d in rows:
                if search and search not in (d.title or "").lower() and search not in (d.current_content or "").lower():
                    continue
                out.append({
                    "doc_id": d.id,
                    "title": d.title,
                    "language": d.language or "markdown",
                    "version": d.version_count or 1,
                    "session_id": d.session_id,
                    "updated_at": d.updated_at.isoformat() if d.updated_at else None,
                })
                if len(out) >= limit:
                    break
            return _text({"documents": out, "count": len(out)})
        finally:
            db.close()

    if name == "doc_get_active":
        from core.database import Document, SessionLocal
        sid = str(args.get("session_id") or "").strip()
        db = SessionLocal()
        try:
            q = db.query(Document).filter(Document.is_active == True)
            if owner is not None:
                q = q.filter(Document.owner == owner)
            else:
                has_owners = db.query(Document.id).filter(Document.owner.isnot(None)).first() is not None
                if has_owners:
                    q = q.filter(Document.owner.is_(None))
            doc = None
            if sid:
                doc = q.filter(Document.session_id == sid).order_by(Document.updated_at.desc()).first()
            if doc is None:
                doc = q.order_by(Document.updated_at.desc()).first()
            if doc is None:
                return _text({"error": "No active document found."})
            return _text(_doc_dict(doc))
        finally:
            db.close()

    if name == "doc_read":
        doc_id = str(args.get("doc_id") or "").strip()
        if not doc_id:
            return _text({"error": "doc_id is required"})
        from core.database import SessionLocal
        db = SessionLocal()
        try:
            doc = _query_owned_doc(db, doc_id, owner)
            if not doc:
                return _text({"error": f"Document {doc_id!r} not found or inaccessible."})
            return _text(_doc_dict(doc))
        finally:
            db.close()

    if name == "doc_create":
        from src.agent_tools.document_tools import CreateDocumentTool
        sid = str(args.get("session_id") or "").strip()
        title = str(args.get("title") or "Untitled").strip()
        lang = str(args.get("language") or "markdown").strip().lower()
        body = str(args.get("content") or "")
        if not sid:
            return _text({"error": "session_id is required to create a document in the Doc Panel."})
        payload = f"<title>{title}</title>\n<language>{lang}</language>\n<content>{body}</content>"
        res = await CreateDocumentTool().execute(payload, {"session_id": sid, "owner": owner})
        if res and not res.get("error"):
            _notify_live_doc_event(sid, {
                "type": "doc_update",
                "doc_id": res["doc_id"],
                "content": res["content"],
                "version": res["version"],
                "title": res.get("title", ""),
                "language": res.get("language"),
            })
        return _text(res)

    if name == "doc_edit":
        from src.agent_tools.document_tools import EditDocumentTool
        doc_id = str(args.get("doc_id") or "").strip()
        edits = args.get("edits") or []
        if not doc_id or not isinstance(edits, list) or not edits:
            return _text({"error": "doc_id and a non-empty edits list are required."})
        blocks = []
        for ed in edits:
            if isinstance(ed, dict) and "find" in ed and "replace" in ed:
                blocks.append(f"<<<FIND>>>\n{ed['find']}\n<<<REPLACE>>>\n{ed['replace']}\n<<<END>>>")
        if not blocks:
            return _text({"error": "No valid {find, replace} entries provided."})
        res = await EditDocumentTool().execute("\n".join(blocks), {"doc_id": doc_id, "owner": owner})
        if res and not res.get("error"):
            sid = _resolve_doc_session_id(res["doc_id"], str(args.get("session_id") or "").strip() or None)
            _notify_live_doc_event(sid, {
                "type": "doc_update",
                "doc_id": res["doc_id"],
                "content": res["content"],
                "version": res["version"],
                "title": res.get("title", ""),
                "language": res.get("language"),
            })
        return _text(res)

    if name == "doc_update":
        from src.agent_tools.document_tools import UpdateDocumentTool
        doc_id = str(args.get("doc_id") or "").strip()
        content = str(args.get("content") or "")
        if not doc_id:
            return _text({"error": "doc_id is required."})
        res = await UpdateDocumentTool().execute(content, {"doc_id": doc_id, "owner": owner})
        if res and not res.get("error"):
            sid = _resolve_doc_session_id(res["doc_id"], str(args.get("session_id") or "").strip() or None)
            _notify_live_doc_event(sid, {
                "type": "doc_update",
                "doc_id": res["doc_id"],
                "content": res["content"],
                "version": res["version"],
                "title": res.get("title", ""),
                "language": res.get("language"),
            })
        return _text(res)

    if name == "doc_suggest":
        from src.agent_tools.document_tools import SuggestDocumentTool
        doc_id = str(args.get("doc_id") or "").strip()
        suggestions = args.get("suggestions") or []
        if not doc_id or not isinstance(suggestions, list) or not suggestions:
            return _text({"error": "doc_id and a non-empty suggestions list are required."})
        blocks = []
        for s in suggestions:
            if isinstance(s, dict) and "find" in s and "replace" in s:
                reason = str(s.get("reason") or "Suggested improvement").strip()
                blocks.append(f"<<<FIND>>>\n{s['find']}\n<<<SUGGEST>>>\n{s['replace']}\n<<<REASON>>>\n{reason}\n<<<END>>>")
        if not blocks:
            return _text({"error": "No valid suggestion entries provided."})
        res = await SuggestDocumentTool().execute("\n".join(blocks), {"doc_id": doc_id, "owner": owner})
        if res and not res.get("error"):
            sid = _resolve_doc_session_id(res["doc_id"], str(args.get("session_id") or "").strip() or None)
            _notify_live_doc_event(sid, {
                "type": "doc_suggestions",
                "doc_id": res["doc_id"],
                "suggestions": res.get("suggestions", []),
            })
        return _text(res)

    # ── Skills OWS Tools ──────────────────────────────────────────────────────
    if name == "skills_list":
        from services.memory.skills import SkillsManager
        from src.constants import DATA_DIR
        sm = SkillsManager(DATA_DIR)
        cat_filter = str(args.get("category") or "").strip().lower()
        query = str(args.get("query") or "").strip().lower()
        skills = sm.load(owner=owner)
        out = []
        for s in skills:
            if cat_filter and (s.get("category") or "general").lower() != cat_filter:
                continue
            if query:
                hay = f"{s.get('name', '')} {s.get('description', '')} {' '.join(s.get('tags') or [])}".lower()
                if query not in hay:
                    continue
            out.append({
                "name": s.get("name"),
                "category": s.get("category", "general"),
                "status": s.get("status", "draft"),
                "description": s.get("description", ""),
                "tags": s.get("tags") or [],
            })
        return _text({"skills": out, "count": len(out)})

    if name == "skills_read":
        from services.memory.skills import SkillsManager
        from src.constants import DATA_DIR
        sname = str(args.get("name") or "").strip()
        if not sname:
            return _text({"error": "name is required."})
        sm = SkillsManager(DATA_DIR)
        md = sm.read_skill_md(sname, owner=owner)
        if md is None:
            return _text({"error": f"Skill {sname!r} not found."})
        return _text(md)

    if name == "skills_read_ref":
        from services.memory.skills import SkillsManager
        from src.constants import DATA_DIR
        sname = str(args.get("name") or "").strip()
        ref = str(args.get("path") or "").strip()
        if not sname or not ref:
            return _text({"error": "name and path are required."})
        sm = SkillsManager(DATA_DIR)
        txt = sm.read_skill_reference(sname, ref, owner=owner)
        if txt is None:
            return _text({"error": f"Reference {ref!r} not found under {sname!r}."})
        return _text(txt)

    if name == "skills_search":
        from src.tools.system import do_manage_skills
        q = str(args.get("query") or "").strip()
        res = await do_manage_skills(json.dumps({"action": "search", "query": q}), owner=owner)
        return _text(res)

    return _text({"error": f"Unknown tool: {name}"})


async def main() -> None:
    async with stdio_server() as (read_stream, write_stream):
        await server.run(read_stream, write_stream, server.create_initialization_options())


if __name__ == "__main__":
    asyncio.run(main())
