"""ArtCoding microstock settings, asset inspector, SVG cleaner, and CSV exporter.

Supports official bulk-upload CSV formats for Adobe Stock, Shutterstock, and
Vecteezy, plus technical quality checks for VectorCraft / EffectCraft outputs.
"""

from __future__ import annotations

import csv
import io
import json
import math
import os
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif"}
VECTOR_EXTS = {".svg", ".eps", ".pdf"}
VIDEO_EXTS = {".mp4", ".webm", ".mov"}
SOURCE_PROJECT_EXTS = {".vectorcraft", ".vctemplate", ".ecproj", ".ecp", ".ai", ".aep"}
PREVIEWABLE_EXTS = IMAGE_EXTS | VECTOR_EXTS | VIDEO_EXTS
EXPORTABLE_MEDIA_EXTS = PREVIEWABLE_EXTS | {".eps", ".pdf"}
ASSET_EXTS = PREVIEWABLE_EXTS | SOURCE_PROJECT_EXTS | {".json", ".txt", ".csv"}

RESOLUTION_PRESETS: List[Dict[str, Any]] = [
    {"id": "3mp", "label": "3 MP (2000 x 1500)", "megapixels": 3, "width": 2000, "height": 1500, "kind": "image"},
    {"id": "3mp_sq", "label": "3 MP Square (1732 x 1732)", "megapixels": 3, "width": 1732, "height": 1732, "kind": "image"},
    {"id": "4mp", "label": "4 MP (2560 x 1600)", "megapixels": 4, "width": 2560, "height": 1600, "kind": "image"},
    {"id": "12mp", "label": "12 MP (4000 x 3000)", "megapixels": 12, "width": 4000, "height": 3000, "kind": "image"},
    {"id": "16mp", "label": "16 MP (4000 x 4000)", "megapixels": 16, "width": 4000, "height": 4000, "kind": "image"},
    {"id": "16mp_wide", "label": "16 MP Wide (5333 x 3000)", "megapixels": 16, "width": 5333, "height": 3000, "kind": "image"},
    {"id": "25mp", "label": "25 MP (6000 x 4000)", "megapixels": 24, "width": 6000, "height": 4000, "kind": "image"},
    {"id": "fhd", "label": "Full HD Video (1920 x 1080)", "megapixels": 2, "width": 1920, "height": 1080, "kind": "video"},
    {"id": "4k_uhd", "label": "4K UHD Video (3840 x 2160)", "megapixels": 8, "width": 3840, "height": 2160, "kind": "video"},
    {"id": "custom", "label": "Custom (W x H)", "megapixels": 0, "width": 4000, "height": 4000, "kind": "any"},
]

ADOBE_CATEGORIES: List[Dict[str, Any]] = [
    {"id": 1, "name": "Animals"},
    {"id": 2, "name": "Buildings and Architecture"},
    {"id": 3, "name": "Business"},
    {"id": 4, "name": "Drinks"},
    {"id": 5, "name": "The Environment"},
    {"id": 6, "name": "States of Mind"},
    {"id": 7, "name": "Food"},
    {"id": 8, "name": "Graphic Resources"},
    {"id": 9, "name": "Hobbies and Leisure"},
    {"id": 10, "name": "Industry"},
    {"id": 11, "name": "Landscapes"},
    {"id": 12, "name": "Lifestyle"},
    {"id": 13, "name": "People"},
    {"id": 14, "name": "Plants and Flowers"},
    {"id": 15, "name": "Culture and Religion"},
    {"id": 16, "name": "Science"},
    {"id": 17, "name": "Social Issues"},
    {"id": 18, "name": "Sports"},
    {"id": 19, "name": "Technology"},
    {"id": 20, "name": "Transport"},
    {"id": 21, "name": "Travel"},
]

SHUTTERSTOCK_CATEGORIES: List[str] = [
    "Abstract",
    "Animals/Wildlife",
    "Arts",
    "Backgrounds/Textures",
    "Beauty/Fashion",
    "Buildings/Landmarks",
    "Business/Finance",
    "Celebrities",
    "Education",
    "Food and drink",
    "Healthcare/Medical",
    "Holidays",
    "Industrial",
    "Interiors",
    "Miscellaneous",
    "Nature",
    "Objects",
    "Parks/Outdoor",
    "People",
    "Religion",
    "Science",
    "Signs/Symbols",
    "Sports/Recreation",
    "Technology",
    "Transportation",
    "Vintage",
]

DEFAULT_SETTINGS: Dict[str, Any] = {
    "pure_vector": True,
    "no_raster_embed": True,
    "outline_text": True,
    "flatten_transparency": True,
    "clean_metadata": True,
    "microstock_guard": True,
    "rasterize": False,
    "include_background": True,
    "background_color": "#ffffff",
    "resolution_preset": "3mp",
    "megapixels": 3,
    "width": 2000,
    "height": 1500,
    "dpi": 300,
    "color_mode": "srgb",
    "formats": ["svg", "eps"],
    "video": {
        "fps": 30,
        "duration": 10,
        "seamless_loop": True,
        "strip_audio": True,
    },
    "csv_platforms": {
        "adobe": True,
        "shutterstock": True,
        "vecteezy": True,
    },
    "vecteezy_strip_ext": False,
    "ai_generated_disclosure": False,
    "save_csv_to_folder": True,
    "save_source_project": True,
}

DEFAULT_METADATA: Dict[str, Any] = {
    "title": "",
    "description": "",
    "keywords": [],
    "adobe_category": 8,
    "adobe_releases": "",
    "shutterstock_categories": ["Abstract", "Backgrounds/Textures"],
    "vecteezy_license": "pro",
    "illustration": True,
    "mature_content": False,
    "editorial": False,
}

ARTCODING_PRESETS: List[Dict[str, Any]] = [
    {
        "id": "clean_vector_3mp",
        "name": "Clean Vector 3 MP (No Raster)",
        "mcp_target": "vectorcraft",
        "settings": {
            "pure_vector": True,
            "no_raster_embed": True,
            "outline_text": True,
            "flatten_transparency": True,
            "clean_metadata": True,
            "rasterize": False,
            "include_background": True,
            "resolution_preset": "3mp",
            "megapixels": 3,
            "width": 2000,
            "height": 1500,
            "dpi": 300,
            "formats": ["svg", "eps"],
        },
    },
    {
        "id": "clean_vector_4mp",
        "name": "Clean Vector 4 MP (No Raster)",
        "mcp_target": "vectorcraft",
        "settings": {
            "pure_vector": True,
            "no_raster_embed": True,
            "outline_text": True,
            "flatten_transparency": True,
            "clean_metadata": True,
            "rasterize": False,
            "include_background": True,
            "resolution_preset": "4mp",
            "megapixels": 4,
            "width": 2560,
            "height": 1600,
            "dpi": 300,
            "formats": ["svg", "eps"],
        },
    },
    {
        "id": "icon_svg",
        "name": "Icon SVG",
        "mcp_target": "vectorcraft",
        "settings": {
            "pure_vector": True,
            "no_raster_embed": True,
            "outline_text": True,
            "flatten_transparency": True,
            "clean_metadata": True,
            "rasterize": False,
            "include_background": False,
            "resolution_preset": "3mp_sq",
            "megapixels": 3,
            "width": 1732,
            "height": 1732,
            "dpi": 300,
            "formats": ["svg", "eps"],
        },
    },
    {
        "id": "motion_clean_4k",
        "name": "Motion Clean 4K",
        "mcp_target": "effectcraft",
        "settings": {
            "pure_vector": False,
            "no_raster_embed": False,
            "outline_text": True,
            "flatten_transparency": False,
            "clean_metadata": True,
            "rasterize": True,
            "include_background": True,
            "resolution_preset": "4k_uhd",
            "megapixels": 8,
            "width": 3840,
            "height": 2160,
            "dpi": 72,
            "formats": ["mp4"],
            "video": {"fps": 30, "duration": 10, "seamless_loop": False, "strip_audio": True},
        },
    },
    {
        "id": "clean_vector_16mp",
        "name": "Clean Vector 16 MP",
        "mcp_target": "vectorcraft",
        "settings": {
            "pure_vector": True,
            "no_raster_embed": True,
            "outline_text": True,
            "flatten_transparency": True,
            "clean_metadata": True,
            "rasterize": False,
            "include_background": True,
            "resolution_preset": "16mp",
            "megapixels": 16,
            "width": 4000,
            "height": 4000,
            "dpi": 300,
            "formats": ["svg", "eps", "jpg"],
        },
    },
    {
        "id": "seamless_pattern",
        "name": "Seamless Pattern",
        "mcp_target": "vectorcraft",
        "settings": {
            "pure_vector": True,
            "no_raster_embed": True,
            "outline_text": True,
            "flatten_transparency": True,
            "clean_metadata": True,
            "rasterize": False,
            "include_background": True,
            "resolution_preset": "16mp",
            "megapixels": 16,
            "width": 4000,
            "height": 4000,
            "dpi": 300,
            "formats": ["svg", "eps", "png"],
        },
    },
    {
        "id": "raster_bg_25mp",
        "name": "Raster Background 25 MP",
        "mcp_target": "vectorcraft",
        "settings": {
            "pure_vector": False,
            "no_raster_embed": False,
            "outline_text": True,
            "flatten_transparency": True,
            "clean_metadata": True,
            "rasterize": True,
            "include_background": True,
            "resolution_preset": "25mp",
            "megapixels": 24,
            "width": 6000,
            "height": 4000,
            "dpi": 300,
            "formats": ["jpg", "png"],
        },
    },
    {
        "id": "motion_loop_4k",
        "name": "Motion Loop 4K",
        "mcp_target": "effectcraft",
        "settings": {
            "pure_vector": False,
            "no_raster_embed": False,
            "outline_text": True,
            "flatten_transparency": False,
            "clean_metadata": True,
            "rasterize": True,
            "include_background": True,
            "resolution_preset": "4k_uhd",
            "megapixels": 8,
            "width": 3840,
            "height": 2160,
            "dpi": 72,
            "formats": ["mp4"],
            "video": {"fps": 30, "duration": 10, "seamless_loop": True, "strip_audio": True},
        },
    },
    {
        "id": "transparent_overlay",
        "name": "Transparent Overlay",
        "mcp_target": "auto",
        "settings": {
            "pure_vector": True,
            "no_raster_embed": True,
            "outline_text": True,
            "flatten_transparency": False,
            "clean_metadata": True,
            "rasterize": False,
            "include_background": False,
            "resolution_preset": "16mp",
            "megapixels": 16,
            "width": 4000,
            "height": 4000,
            "dpi": 300,
            "formats": ["svg", "png"],
        },
    },
]

_VALID_FORMATS = ("svg", "eps", "pdf", "png", "jpg", "mp4", "webm", "mov")
_PRESET_MAP = {p["id"]: p for p in RESOLUTION_PRESETS}
_ADOBE_CAT_IDS = {c["id"] for c in ADOBE_CATEGORIES}


def normalize_settings(raw: Optional[Dict[str, Any]], base: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    out = json.loads(json.dumps(base if isinstance(base, dict) else DEFAULT_SETTINGS))
    if not isinstance(raw, dict):
        return out

    for key in (
        "pure_vector",
        "no_raster_embed",
        "outline_text",
        "flatten_transparency",
        "clean_metadata",
        "microstock_guard",
        "rasterize",
        "include_background",
        "vecteezy_strip_ext",
        "ai_generated_disclosure",
        "save_csv_to_folder",
        "save_source_project",
    ):
        if key in raw:
            out[key] = bool(raw[key])

    if "background_color" in raw and isinstance(raw["background_color"], str):
        color = raw["background_color"].strip()
        if re.fullmatch(r"#[0-9a-fA-F]{6}", color):
            out["background_color"] = color.lower()

    if "color_mode" in raw and str(raw["color_mode"]).lower() in ("srgb", "rgb"):
        out["color_mode"] = str(raw["color_mode"]).lower()

    if "dpi" in raw:
        try:
            out["dpi"] = max(72, min(600, int(raw["dpi"])))
        except (TypeError, ValueError):
            pass

    preset_id = raw.get("resolution_preset")
    if isinstance(preset_id, str) and preset_id in _PRESET_MAP:
        out["resolution_preset"] = preset_id
        if preset_id != "custom":
            p = _PRESET_MAP[preset_id]
            out["width"] = p["width"]
            out["height"] = p["height"]
            out["megapixels"] = p["megapixels"]

    if "width" in raw:
        try:
            out["width"] = max(128, min(12000, int(raw["width"])))
        except (TypeError, ValueError):
            pass
    if "height" in raw:
        try:
            out["height"] = max(128, min(12000, int(raw["height"])))
        except (TypeError, ValueError):
            pass

    out["megapixels"] = round((out["width"] * out["height"]) / 1_000_000.0, 2)

    if isinstance(raw.get("formats"), list):
        cleaned_fmts = [str(f).strip().lower().lstrip(".") for f in raw["formats"]]
        kept = [f for f in cleaned_fmts if f in _VALID_FORMATS]
        if kept:
            out["formats"] = list(dict.fromkeys(kept))

    if isinstance(raw.get("video"), dict):
        v = raw["video"]
        if "fps" in v:
            try:
                out["video"]["fps"] = max(12, min(120, int(v["fps"])))
            except (TypeError, ValueError):
                pass
        if "duration" in v:
            try:
                out["video"]["duration"] = max(1, min(120, int(v["duration"])))
            except (TypeError, ValueError):
                pass
        for vk in ("seamless_loop", "strip_audio"):
            if vk in v:
                out["video"][vk] = bool(v[vk])

    if isinstance(raw.get("csv_platforms"), dict):
        cp = raw["csv_platforms"]
        for pk in ("adobe", "shutterstock", "vecteezy"):
            if pk in cp:
                out["csv_platforms"][pk] = bool(cp[pk])

    return out


def normalize_keywords(raw: Any) -> List[str]:
    items: List[str] = []
    if isinstance(raw, str):
        items = [x.strip() for x in re.split(r"[,;\n]+", raw)]
    elif isinstance(raw, list):
        items = [str(x).strip() for x in raw]
    seen = set()
    cleaned: List[str] = []
    for kw in items:
        kw = re.sub(r"\s+", " ", kw).strip(" ,.")
        key = kw.lower()
        if not kw or key in seen:
            continue
        seen.add(key)
        cleaned.append(kw)
    return cleaned[:50]


def normalize_metadata(raw: Optional[Dict[str, Any]], base: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    out = json.loads(json.dumps(base if isinstance(base, dict) else DEFAULT_METADATA))
    if not isinstance(raw, dict):
        return out

    if "title" in raw:
        out["title"] = str(raw["title"] or "").strip()[:200]
    if "description" in raw:
        out["description"] = str(raw["description"] or "").strip()[:500]
    if "keywords" in raw:
        out["keywords"] = normalize_keywords(raw["keywords"])
    if "adobe_category" in raw:
        try:
            cid = int(raw["adobe_category"])
            if cid in _ADOBE_CAT_IDS:
                out["adobe_category"] = cid
        except (TypeError, ValueError):
            pass
    if "adobe_releases" in raw:
        out["adobe_releases"] = str(raw["adobe_releases"] or "").strip()[:200]
    if "shutterstock_categories" in raw:
        raw_cats = raw["shutterstock_categories"]
        if isinstance(raw_cats, str):
            raw_cats = [c.strip() for c in raw_cats.split(",") if c.strip()]
        if isinstance(raw_cats, list):
            valid = [c for c in raw_cats if c in SHUTTERSTOCK_CATEGORIES]
            out["shutterstock_categories"] = valid[:2]
    if "vecteezy_license" in raw:
        lic = str(raw["vecteezy_license"] or "pro").strip().lower()
        if lic in ("free", "pro", "editorial"):
            out["vecteezy_license"] = lic
    for bk in ("illustration", "mature_content", "editorial"):
        if bk in raw:
            out[bk] = bool(raw[bk])

    return out


def build_settings_prompt_block(
    settings: Dict[str, Any],
    *,
    mcp_target: str = "auto",
    output_dir: Optional[str] = None,
) -> str:
    """Render ArtCoding MCP & microstock constraints as clear instructions for `agy`."""
    s = normalize_settings(settings)
    fmts = ", ".join(f".{f}" for f in s["formats"])
    lines = [
        "[ArtCoding Studio Instructions]",
        "You are operating inside OWS ArtCoding, a visual design and motion workspace for microstock assets.",
    ]
    if mcp_target == "vectorcraft":
        lines.append("Primary MCP toolset: prefer `vectorcraft` MCP tools for vector design and export.")
    elif mcp_target == "effectcraft":
        lines.append("Primary MCP toolset: prefer `effectcraft` MCP tools for motion graphics, effects, and video rendering.")
    else:
        lines.append("Primary MCP toolsets: use `vectorcraft` for vector/SVG/illustration and `effectcraft` for motion/video/effects.")

    if output_dir:
        lines.append(f"MANDATORY output directory: save all final exported files directly inside `{output_dir}` (use clean filenames without spaces, e.g. `wave_bg_v1.svg`).")

    lines.append(f"Target output formats: {fmts}")
    lines.append(f"Target dimensions: {s['width']}x{s['height']} px (~{s['megapixels']} MP), {s['dpi']} DPI, color mode {s['color_mode'].upper()}.")

    if s["pure_vector"]:
        lines.append("Constraint: PURE VECTOR output (construct with clean editable vector paths and shapes).")
    if s["no_raster_embed"]:
        lines.append("Constraint: NO embedded raster images (`<image>` / base64 bitmaps) inside SVG/EPS.")
    if s["outline_text"]:
        lines.append("Constraint: outline/expand all text to paths and expand strokes for font-independent compatibility.")
    if s["flatten_transparency"]:
        lines.append("Constraint: avoid unsupported complex blend/mask/filter effects that break EPS 10 compatibility.")
    if s["rasterize"]:
        lines.append(f"Raster export enabled: also export rasterized PNG/JPG at {s['width']}x{s['height']} px.")
    else:
        lines.append("Rasterize vector toggle is OFF: prioritize editable vector source exports unless video/PNG is explicitly requested.")
    if s["include_background"]:
        lines.append(f"Background: include solid background color {s['background_color']}.")
    else:
        lines.append("Background: transparent background (no opaque background rectangle).")
    if s["clean_metadata"]:
        lines.append("Hygiene: strip unused hidden layers, off-canvas artifacts, XML comments, and unnecessary generator metadata.")
    if s["microstock_guard"]:
        lines.append("Microstock quality: avoid trademarked logos, watermarks, copyrighted characters, and placeholder text.")

    v = s.get("video") or {}
    if any(f in ("mp4", "webm", "mov") for f in s["formats"]) or mcp_target == "effectcraft":
        loop_note = "seamless loop (first and last frame match)" if v.get("seamless_loop") else "standard timeline"
        audio_note = "no audio track (strip audio)" if v.get("strip_audio") else "audio allowed"
        lines.append(
            f"Video settings: {s['width']}x{s['height']}, {v.get('fps', 30)} FPS, {v.get('duration', 10)}s duration, {loop_note}, {audio_note}, H.264 yuv420p for .mp4."
        )

    if s.get("save_source_project", True):
        if mcp_target == "vectorcraft":
            lines.append(
                "MANDATORY editable source project: you MUST call VectorCraft `save_file` with a `.vectorcraft` path "
                f"inside `{output_dir}` (e.g. `{output_dir}\\design.vectorcraft`) BEFORE finishing this turn. "
                "Verify the `.vectorcraft` file exists on disk."
            )
        elif mcp_target == "effectcraft":
            lines.append(
                "MANDATORY editable source project: you MUST call EffectCraft `save_project` with a `.ecproj` path "
                f"inside `{output_dir}` (e.g. `{output_dir}\\motion.ecproj`) BEFORE finishing this turn. "
                "Do NOT finish with only `.mp4`/`.png`: the editable `.ecproj` file MUST be saved on disk."
            )
        else:
            lines.append(
                "MANDATORY editable source project: whenever you create/edit a VectorCraft design you MUST call "
                f"`save_file` to save a `.vectorcraft` file inside `{output_dir}`; whenever you create/edit an "
                f"EffectCraft composition/video you MUST call `save_project` to save a `.ecproj` file inside `{output_dir}` "
                "BEFORE finishing this turn. Verify the native project file exists on disk."
            )
    else:
        lines.append("Source project toggle is OFF: do NOT save `.vectorcraft` or `.ecproj` source project files; export only the requested final output formats.")

    csv_plats = s.get("csv_platforms") or {}
    enabled_csvs = [label for key, label in (("adobe", "Adobe Stock"), ("shutterstock", "Shutterstock"), ("vecteezy", "Vecteezy")) if csv_plats.get(key)]
    if s.get("save_csv_to_folder", True) and enabled_csvs:
        lines.append(
            f"Microstock CSV enabled for: {', '.join(enabled_csvs)}. "
            "Use clean ASCII filenames without spaces so OWS can auto-write and validate the CSV files right after your turn finishes."
        )

    lines.append("After exporting, briefly state the exact saved filename(s) (including `.vectorcraft` / `.ecproj` if enabled) and key specs (dimensions, format, or duration/FPS).")
    return "\n".join(lines)


def _ffprobe_video_info(path: Path) -> Dict[str, Any]:
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        return {}
    kwargs: Dict[str, Any] = {
        "capture_output": True,
        "text": True,
        "timeout": 8,
        "encoding": "utf-8",
        "errors": "replace",
    }
    if os.name == "nt":
        kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        res = subprocess.run(
            [
                ffprobe,
                "-v", "error",
                "-print_format", "json",
                "-show_format",
                "-show_streams",
                str(path),
            ],
            **kwargs,
        )
        if res.returncode != 0 or not res.stdout.strip():
            return {}
        data = json.loads(res.stdout)
        streams = data.get("streams") or []
        vstream = next((st for st in streams if st.get("codec_type") == "video"), None)
        astream = next((st for st in streams if st.get("codec_type") == "audio"), None)
        info: Dict[str, Any] = {"has_audio": astream is not None}
        if vstream:
            w = int(vstream.get("width") or 0)
            h = int(vstream.get("height") or 0)
            if w and h:
                info["width"] = w
                info["height"] = h
                info["megapixels"] = round((w * h) / 1_000_000.0, 2)
            fps_raw = str(vstream.get("avg_frame_rate") or vstream.get("r_frame_rate") or "")
            if "/" in fps_raw:
                num, den = fps_raw.split("/", 1)
                try:
                    den_f = float(den)
                    if den_f > 0:
                        info["fps"] = round(float(num) / den_f, 2)
                except ValueError:
                    pass
            info["codec"] = str(vstream.get("codec_name") or "")
        dur = (data.get("format") or {}).get("duration")
        if dur is not None:
            try:
                info["duration"] = round(float(dur), 2)
            except ValueError:
                pass
        return info
    except Exception:
        return {}


def inspect_svg_content(text: str) -> Dict[str, Any]:
    has_raster = bool(re.search(r"<image\b|data:image/", text, re.IGNORECASE))
    has_text = bool(re.search(r"<text\b|<tspan\b", text, re.IGNORECASE))
    has_comments = "<!--" in text or "<metadata" in text.lower()
    has_filter = bool(re.search(r"<feGaussianBlur\b|<filter\b", text, re.IGNORECASE))
    path_count = len(re.findall(r"<(?:path|circle|rect|ellipse|polygon|polyline|line)\b", text, re.IGNORECASE))
    viewbox = ""
    m_vb = re.search(r'viewBox\s*=\s*["\']([^"\']+)["\']', text, re.IGNORECASE)
    width = 0
    height = 0
    if m_vb:
        viewbox = m_vb.group(1).strip()
        parts = re.split(r"[\s,]+", viewbox)
        if len(parts) == 4:
            try:
                width = int(round(float(parts[2])))
                height = int(round(float(parts[3])))
            except ValueError:
                pass
    if not width or not height:
        mw = re.search(r'\bwidth\s*=\s*["\']([0-9.]+)', text, re.IGNORECASE)
        mh = re.search(r'\bheight\s*=\s*["\']([0-9.]+)', text, re.IGNORECASE)
        if mw and mh:
            try:
                width = int(round(float(mw.group(1))))
                height = int(round(float(mh.group(1))))
            except ValueError:
                pass
    return {
        "svg_has_raster": has_raster,
        "svg_has_text": has_text,
        "svg_has_comments": has_comments,
        "svg_has_filter": has_filter,
        "svg_path_count": path_count,
        "viewbox": viewbox,
        "width": width,
        "height": height,
    }


def sanitize_svg_file(path: Path) -> Dict[str, Any]:
    """Strip XML comments, `<metadata>`, and editor namespaces from an SVG file."""
    raw = path.read_text(encoding="utf-8", errors="replace")
    cleaned = re.sub(r"<!--.*?-->", "", raw, flags=re.DOTALL)
    cleaned = re.sub(r"<metadata\b[^>]*>.*?</metadata>", "", cleaned, flags=re.DOTALL | re.IGNORECASE)
    cleaned = re.sub(r"<desc\b[^>]*>.*?</desc>", "", cleaned, flags=re.DOTALL | re.IGNORECASE)
    cleaned = re.sub(r'\s+(?:data-name|inkscape:[a-zA-Z0-9_-]+|sodipodi:[a-zA-Z0-9_-]+)="[^"]*"', "", cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip() + "\n"
    changed = cleaned != raw
    if changed:
        path.write_text(cleaned, encoding="utf-8")
    return {"changed": changed, "before_bytes": len(raw.encode("utf-8")), "after_bytes": len(cleaned.encode("utf-8"))}


def _format_aspect(width: int, height: int) -> str:
    if width <= 0 or height <= 0:
        return ""
    g = math.gcd(width, height)
    rw, rh = width // g, height // g
    if rw > 32 or rh > 32:
        return f"{width / height:.2f}:1"
    return f"{rw}:{rh}"


def inspect_asset(path: Path, settings: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    s = normalize_settings(settings)
    st = path.stat()
    ext = path.suffix.lower()
    if ext in VIDEO_EXTS:
        kind = "video"
    elif ext in VECTOR_EXTS:
        kind = "vector"
    elif ext in IMAGE_EXTS:
        kind = "image"
    else:
        kind = "project"

    info: Dict[str, Any] = {
        "name": path.name,
        "ext": ext.lstrip("."),
        "kind": kind,
        "size": st.st_size,
        "mtime": round(st.st_mtime, 3),
        "previewable": ext in PREVIEWABLE_EXTS,
        "width": 0,
        "height": 0,
        "megapixels": 0.0,
        "aspect_ratio": "",
        "duration": None,
        "fps": None,
        "has_audio": None,
        "codec": "",
        "svg_has_raster": False,
        "svg_has_text": False,
        "svg_has_comments": False,
        "svg_path_count": 0,
        "warnings": [],
        "checks_ok": True,
    }

    if ext in IMAGE_EXTS:
        try:
            from PIL import Image
            with Image.open(path) as im:
                w, h = im.size
                info["width"] = w
                info["height"] = h
                info["megapixels"] = round((w * h) / 1_000_000.0, 2)
                info["aspect_ratio"] = _format_aspect(w, h)
                info["has_alpha"] = "A" in im.getbands()
        except Exception:
            pass
        if info["megapixels"] and info["megapixels"] < 3.0:
            info["warnings"].append(f"Resolusi {info['megapixels']} MP di bawah 3 MP.")
        elif info["megapixels"] and info["megapixels"] < 4.0 and (s.get("csv_platforms", {}).get("adobe") or s.get("csv_platforms", {}).get("shutterstock")):
            info["warnings"].append(f"Resolusi {info['megapixels']} MP (OK untuk 3 MP; Adobe/Shutterstock mensyaratkan min 4 MP).")

    elif ext == ".svg":
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
            svg_meta = inspect_svg_content(text)
            info.update(svg_meta)
            if info["width"] and info["height"]:
                info["aspect_ratio"] = _format_aspect(info["width"], info["height"])
            if s["no_raster_embed"] and svg_meta["svg_has_raster"]:
                info["warnings"].append("SVG mengandung raster <image>/data:image/ yang di-embed.")
            if s["outline_text"] and svg_meta["svg_has_text"]:
                info["warnings"].append("SVG masih memiliki elemen <text> (belum di-outline ke path).")
            if s["clean_metadata"] and svg_meta["svg_has_comments"]:
                info["warnings"].append("SVG masih memiliki komentar/tag <metadata> (bisa dibersihkan).")
            if s["flatten_transparency"] and svg_meta["svg_has_filter"]:
                info["warnings"].append("SVG memakai filter/blur yang berisiko di EPS 10.")
        except Exception:
            pass

    elif ext in VIDEO_EXTS:
        vinfo = _ffprobe_video_info(path)
        info.update(vinfo)
        if info["width"] and info["height"]:
            info["aspect_ratio"] = _format_aspect(info["width"], info["height"])
            if info["width"] < 1920 and info["height"] < 1080:
                info["warnings"].append("Resolusi video di bawah Full HD (1920x1080).")
        if (s.get("video") or {}).get("strip_audio") and info.get("has_audio"):
            info["warnings"].append("Video masih memiliki track audio.")

    if " " in path.name:
        info["warnings"].append("Nama file mengandung spasi (disarankan underscore untuk Vecteezy/FTP).")

    info["checks_ok"] = len(info["warnings"]) == 0
    return info


def _csv_string(headers: List[str], rows: List[List[Any]]) -> str:
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\n", quoting=csv.QUOTE_MINIMAL)
    writer.writerow(headers)
    writer.writerows(rows)
    return buf.getvalue()


def build_adobe_csv(items: List[Tuple[str, Dict[str, Any]]]) -> str:
    """Adobe Stock official CSV: Filename,Title,Keywords,Category,Releases."""
    headers = ["Filename", "Title", "Keywords", "Category", "Releases"]
    rows: List[List[Any]] = []
    for filename, meta in items:
        m = normalize_metadata(meta)
        title = m["title"].replace(",", " ").strip()[:200]
        keywords = ", ".join(m["keywords"][:49])
        rows.append([filename, title, keywords, m["adobe_category"], m["adobe_releases"]])
    return _csv_string(headers, rows)


def build_shutterstock_csv(items: List[Tuple[str, Dict[str, Any]]]) -> str:
    """Shutterstock official CSV: Filename,Description,Keywords,Categories,Illustration,Mature Content,Editorial."""
    headers = [
        "Filename",
        "Description",
        "Keywords",
        "Categories",
        "Illustration",
        "Mature Content",
        "Editorial",
    ]
    rows: List[List[Any]] = []
    for filename, meta in items:
        m = normalize_metadata(meta)
        desc = (m["description"] or m["title"]).strip()[:500]
        keywords = ", ".join(m["keywords"][:50])
        cats = ",".join(m["shutterstock_categories"][:2])
        rows.append([
            filename,
            desc,
            keywords,
            cats,
            "Yes" if m["illustration"] else "No",
            "Yes" if m["mature_content"] else "No",
            "Yes" if m["editorial"] else "No",
        ])
    return _csv_string(headers, rows)


def build_vecteezy_csv(items: List[Tuple[str, Dict[str, Any]]], *, strip_ext: bool = False) -> str:
    """Vecteezy official CSV: Filename,Title,Description,Keywords,License (UTF-8 without BOM)."""
    headers = ["Filename", "Title", "Description", "Keywords", "License"]
    rows: List[List[Any]] = []
    for filename, meta in items:
        m = normalize_metadata(meta)
        fname = Path(filename).stem if strip_ext else filename
        fname = fname.replace(" ", "_")
        title = m["title"].strip()
        desc = (m["description"] or m["title"]).strip()
        keywords = ", ".join(m["keywords"][:50])
        rows.append([fname, title, desc, keywords, m["vecteezy_license"]])
    return _csv_string(headers, rows)


def sync_csv_files_to_dir(
    output_dir: Path,
    items: List[Tuple[str, Dict[str, Any]]],
    settings: Dict[str, Any],
) -> List[str]:
    """Write selected platform CSV files directly into `output_dir` (and remove unchecked ones)."""
    s = normalize_settings(settings)
    if not s.get("save_csv_to_folder", True):
        return []
    output_dir.mkdir(parents=True, exist_ok=True)
    platforms = s.get("csv_platforms") or {}
    mapping = [
        ("adobe", "adobe_stock.csv", lambda rows: build_adobe_csv(rows)),
        ("shutterstock", "shutterstock.csv", lambda rows: build_shutterstock_csv(rows)),
        ("vecteezy", "vecteezy.csv", lambda rows: build_vecteezy_csv(rows, strip_ext=bool(s.get("vecteezy_strip_ext")))),
    ]
    written: List[str] = []
    for key, fname, builder in mapping:
        fpath = output_dir / fname
        if platforms.get(key) and items:
            fpath.write_text(builder(items), encoding="utf-8")
            written.append(fname)
        elif not platforms.get(key) and fpath.exists():
            try:
                fpath.unlink()
            except OSError:
                pass
    return written


_TRADEMARK_TERMS = (
    "adobe", "photoshop", "illustrator", "indesign", "after effects", "premiere pro",
    "shutterstock", "vecteezy", "istock", "getty", "getty images", "freepik", "canva", "figma",
    "nike", "adidas", "puma", "gucci", "chanel", "prada", "louis vuitton", "rolex",
    "apple", "iphone", "ipad", "macbook", "airpods", "google", "android", "youtube",
    "meta", "facebook", "instagram", "tiktok", "whatsapp", "twitter", "snapchat", "linkedin",
    "microsoft", "windows", "xbox", "playstation", "nintendo", "pokemon", "lego",
    "disney", "marvel", "pixar", "netflix", "spotify", "amazon", "tesla", "bmw",
    "mercedes", "ferrari", "porsche", "toyota", "honda", "coca cola", "pepsi",
    "starbucks", "mcdonalds", "samsung", "sony",
)

_SENSITIVE_TERMS = (
    "nude", "naked", "porn", "nsfw", "xxx", "erotic", "sexual", "fetish",
    "gore", "bloody", "suicide", "self harm", "terrorist", "nazi", "swastika",
    "hate speech", "slur", "racist", "drug dealer", "cocaine", "heroin", "meth",
    "weapon", "gun", "rifle", "bomb", "explosive", "credit card number", "passport number",
    "ssn", "social security",
)

_SPAM_TERMS = (
    "free download", "download now", "best seller", "bestseller", "click here",
    "buy now", "cheap", "discount", "promo", "watermark", "copyright", "royalty free",
    "stock photo", "stock vector", "stock illustration", "vector file", "eps10",
    "svg file", "png file", "jpg file", "hd", "uhd", "4k", "8k", "300dpi", "dpi",
)

_INDONESIAN_TERMS = (
    "ilustrasi", "gambar", "desain", "tema", "untuk", "dengan", "yang", "dan", "atau",
    "bunga", "cinta", "surat", "merah", "putih", "biru", "hijau", "kuning", "hitam",
    "latar", "belakang", "kartu", "ucapan", "hari", "kasih", "sayang", "perayaan",
    "buat", "proyek", "aset", "warna", "bentuk", "vektor", "ikon", "animasi", "gerak",
)

_STOPWORDS = {
    "a", "an", "the", "and", "or", "but", "of", "in", "on", "at", "to", "for",
    "with", "by", "from", "as", "is", "are", "was", "were", "be", "into", "over",
}

_CHAR_REPLACEMENTS = str.maketrans({
    "\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"',
    "\u2013": " ", "\u2014": " ", "\u2026": " ", "\u00a0": " ",
})

_EXPECTED_CSV_HEADERS = {
    "adobe_stock.csv": ["Filename", "Title", "Keywords", "Category", "Releases"],
    "shutterstock.csv": [
        "Filename", "Description", "Keywords", "Categories",
        "Illustration", "Mature Content", "Editorial",
    ],
    "vecteezy.csv": ["Filename", "Title", "Description", "Keywords", "License"],
}


def _find_terms(text: str, terms: Tuple[str, ...]) -> List[str]:
    low = (text or "").lower()
    hits: List[str] = []
    for term in terms:
        if re.search(rf"(?<![a-z0-9]){re.escape(term)}(?![a-z0-9])", low):
            hits.append(term)
    return hits


def _find_special_chars(text: str, *, allow_sentence_punct: bool = False) -> List[str]:
    if not text:
        return []
    allowed = r"[A-Za-z0-9\s\.,]" if allow_sentence_punct else r"[A-Za-z0-9\s]"
    bad = re.findall(rf"(?!{allowed}).", text)
    seen = set()
    out: List[str] = []
    for ch in bad:
        if ch not in seen:
            seen.add(ch)
            out.append(ch)
    return out


def _simple_stem(word: str) -> str:
    w = word.lower()
    if len(w) <= 3:
        return w
    if w.endswith("ies") and len(w) > 4:
        return w[:-3] + "y"
    if w.endswith("es") and len(w) > 4 and w[-3] in "sxzho":
        return w[:-2]
    if w.endswith("s") and not w.endswith("ss"):
        return w[:-1]
    return w


def _find_repetitive_words_in_text(text: str) -> List[str]:
    words = [w.lower() for w in re.findall(r"[A-Za-z0-9]+", text or "")]
    counts: Dict[str, int] = {}
    for w in words:
        if w in _STOPWORDS or len(w) <= 2:
            continue
        stem = _simple_stem(w)
        counts[stem] = counts.get(stem, 0) + 1
    return [k for k, v in counts.items() if v >= 3]


def _find_repetitive_keyword_roots(keywords: List[str]) -> List[str]:
    root_counts: Dict[str, int] = {}
    for kw in keywords:
        tokens = set(_simple_stem(w) for w in re.findall(r"[A-Za-z0-9]+", kw.lower()) if w not in _STOPWORDS and len(w) > 2)
        for t in tokens:
            root_counts[t] = root_counts.get(t, 0) + 1
    return [k for k, v in sorted(root_counts.items(), key=lambda kv: -kv[1]) if v >= 4]


def sanitize_metadata_text(text: str, *, allow_sentence_punct: bool = False) -> str:
    s = str(text or "").translate(_CHAR_REPLACEMENTS)
    s = s.replace("'", "")
    if allow_sentence_punct:
        s = re.sub(r"[^A-Za-z0-9\s\.,]", " ", s)
        s = re.sub(r"\s*,\s*", ", ", s)
        s = re.sub(r"\.{2,}", ".", s)
        s = re.sub(r"\s+\.", ".", s)
    else:
        s = re.sub(r"[^A-Za-z0-9\s]", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    # Collapse immediate consecutive duplicate words (e.g. "rose rose" -> "rose").
    tokens = s.split(" ")
    deduped: List[str] = []
    for tok in tokens:
        if deduped and deduped[-1].lower() == tok.lower():
            continue
        deduped.append(tok)
    return " ".join(deduped).strip()


def sanitize_metadata_for_csv(metadata: Dict[str, Any]) -> Dict[str, Any]:
    """Clean title, description, and keywords to match microstock CSV rules."""
    m = normalize_metadata(metadata)
    title = sanitize_metadata_text(m["title"], allow_sentence_punct=False)
    desc = sanitize_metadata_text(m["description"], allow_sentence_punct=True)
    if desc and not desc.endswith("."):
        desc = f"{desc}."

    cleaned_kws: List[str] = []
    seen = set()
    for kw in m["keywords"]:
        ckw = sanitize_metadata_text(kw, allow_sentence_punct=False).lower()
        if len(ckw) < 2:
            continue
        if _find_terms(ckw, _TRADEMARK_TERMS) or _find_terms(ckw, _SENSITIVE_TERMS) or _find_terms(ckw, _SPAM_TERMS):
            continue
        if ckw in seen:
            continue
        seen.add(ckw)
        cleaned_kws.append(ckw)

    m["title"] = title[:200]
    m["description"] = desc[:500]
    m["keywords"] = cleaned_kws[:50]
    return m


def audit_csv_metadata(
    metadata: Dict[str, Any],
    csv_platforms: Dict[str, bool],
    *,
    filename: str = "",
) -> Dict[str, Any]:
    """Detailed pre-flight audit for microstock contextual metadata compliance."""
    m = normalize_metadata(metadata)
    title = m["title"]
    desc = m["description"]
    kws = m["keywords"]
    kw_text = ", ".join(kws)
    combined = " ".join(x for x in (title, desc, kw_text) if x)

    errors: List[str] = []
    warnings: List[str] = []
    checks: List[Dict[str, Any]] = []

    # 1. Required fields, lengths, and keyword counts
    len_issues: List[str] = []
    len_warns: List[str] = []
    kw_count = len(kws)
    if csv_platforms.get("adobe"):
        if not title:
            len_issues.append("Adobe Stock: Title wajib diisi.")
        elif len(title) > 70:
            len_warns.append(f"Adobe Stock: Title {len(title)} karakter (disarankan <= 70).")
        if kw_count < 5:
            len_issues.append(f"Adobe Stock: Minimal 5 keyword (saat ini {kw_count}).")
    if csv_platforms.get("shutterstock"):
        if not (desc or title):
            len_issues.append("Shutterstock: Description wajib diisi.")
        elif len(desc) < 15:
            len_warns.append("Shutterstock: Description terlalu singkat (disarankan 1 kalimat deskriptif).")
        if kw_count < 7:
            len_issues.append(f"Shutterstock: Minimal 7 keyword (saat ini {kw_count}).")
    if csv_platforms.get("vecteezy"):
        if not title:
            len_issues.append("Vecteezy: Title wajib diisi.")
        if kw_count < 5:
            len_warns.append(f"Vecteezy: Disarankan minimal 5 keyword (saat ini {kw_count}).")
    if kw_count > 49:
        len_warns.append(f"Jumlah keyword {kw_count} (Adobe Stock memotong di 49).")

    errors.extend(len_issues)
    warnings.extend(len_warns)
    checks.append({
        "id": "length_and_count",
        "label": "Title, Description & jumlah keyword",
        "ok": len(len_issues) == 0 and len(len_warns) == 0,
        "level": "error" if len_issues else ("warn" if len_warns else "ok"),
        "detail": "; ".join(len_issues + len_warns) if (len_issues or len_warns) else f"Title {len(title)} kar, {kw_count} keyword valid.",
    })

    # 2. Special characters / non-ASCII
    title_bad = _find_special_chars(title, allow_sentence_punct=False)
    desc_bad = _find_special_chars(desc, allow_sentence_punct=True)
    kw_bad = sorted({ch for kw in kws for ch in _find_special_chars(kw, allow_sentence_punct=False)})
    all_bad = sorted(set(title_bad + desc_bad + kw_bad))
    spec_msgs: List[str] = []
    if title_bad:
        spec_msgs.append(f"Title mengandung karakter spesial/simbol: {''.join(title_bad[:10])}")
    if desc_bad:
        spec_msgs.append(f"Description mengandung karakter spesial/simbol: {''.join(desc_bad[:10])}")
    if kw_bad:
        spec_msgs.append(f"Keywords mengandung karakter spesial/simbol: {''.join(kw_bad[:10])}")
    if spec_msgs:
        errors.extend(spec_msgs)
    checks.append({
        "id": "special_chars",
        "label": "Bebas karakter spesial & non-ASCII",
        "ok": not spec_msgs,
        "level": "error" if spec_msgs else "ok",
        "detail": "; ".join(spec_msgs) if spec_msgs else "Semua teks bersih (ASCII huruf/angka).",
    })

    # 3. English-only / leaked Indonesian words & simple grammar hints
    id_hits = _find_terms(combined, _INDONESIAN_TERMS)
    non_ascii = sorted({ch for ch in combined if ord(ch) > 127})
    lang_issues: List[str] = []
    lang_warns: List[str] = []
    if non_ascii:
        lang_issues.append(f"Ditemukan karakter non-Inggris/non-ASCII: {''.join(non_ascii[:8])}")
    if id_hits:
        lang_issues.append(f"Terdeteksi kata Bahasa Indonesia: {', '.join(id_hits[:8])}")
    if re.search(r"\bvalentine day\b", combined, re.IGNORECASE):
        lang_warns.append('Ejaan kurang natural: gunakan "Valentines Day" atau frasa deskriptif tanpa "Valentine Day".')
    errors.extend(lang_issues)
    warnings.extend(lang_warns)
    checks.append({
        "id": "english_only",
        "label": "Bahasa Inggris & ejaan",
        "ok": not lang_issues and not lang_warns,
        "level": "error" if lang_issues else ("warn" if lang_warns else "ok"),
        "detail": "; ".join(lang_issues + lang_warns) if (lang_issues or lang_warns) else "Tidak ada kata non-Inggris yang terdeteksi.",
    })

    # 4. Repetitive words/phrases
    rep_title = _find_repetitive_words_in_text(title)
    rep_desc = _find_repetitive_words_in_text(desc)
    rep_kw = _find_repetitive_keyword_roots(kws)
    rep_warns: List[str] = []
    rep_errs: List[str] = []
    if rep_title:
        rep_errs.append(f"Kata berulang di Title: {', '.join(rep_title[:6])}")
    if rep_desc:
        rep_warns.append(f"Kata berulang di Description: {', '.join(rep_desc[:6])}")
    if rep_kw:
        rep_warns.append(f"Akar kata berulang di >=4 keyword: {', '.join(rep_kw[:6])}")
    # Check immediate consecutive duplicate words in title/desc
    consec = re.findall(r"\b([A-Za-z0-9]+)\s+\1\b", f"{title} {desc}", re.IGNORECASE)
    if consec:
        rep_errs.append(f"Kata ganda berurutan: {', '.join(sorted(set(c.lower() for c in consec))[:5])}")
    errors.extend(rep_errs)
    warnings.extend(rep_warns)
    checks.append({
        "id": "repetitive_words",
        "label": "Bebas kata/frasa berulang",
        "ok": not rep_errs and not rep_warns,
        "level": "error" if rep_errs else ("warn" if rep_warns else "ok"),
        "detail": "; ".join(rep_errs + rep_warns) if (rep_errs or rep_warns) else "Tidak ada pengulangan berlebihan.",
    })

    # 5. Trademark / Offensive / Sensitive / Spam words
    tm_hits = _find_terms(combined, _TRADEMARK_TERMS)
    sens_hits = _find_terms(combined, _SENSITIVE_TERMS)
    spam_hits = _find_terms(combined, _SPAM_TERMS)
    safe_errs: List[str] = []
    safe_warns: List[str] = []
    if tm_hits:
        safe_errs.append(f"Berpotensi trademark/brand: {', '.join(tm_hits[:8])}")
    if sens_hits:
        safe_errs.append(f"Kata ofensif/sensitif: {', '.join(sens_hits[:8])}")
    if spam_hits:
        safe_warns.append(f"Kata promosi/spam microstock: {', '.join(spam_hits[:8])}")
    errors.extend(safe_errs)
    warnings.extend(safe_warns)
    checks.append({
        "id": "trademark_safety",
        "label": "Bebas trademark, sensitif & spam",
        "ok": not safe_errs and not safe_warns,
        "level": "error" if safe_errs else ("warn" if safe_warns else "ok"),
        "detail": "; ".join(safe_errs + safe_warns) if (safe_errs or safe_warns) else "Tidak ditemukan brand/kata terlarang.",
    })

    # 6. Platform categories
    cat_errs: List[str] = []
    cat_warns: List[str] = []
    if csv_platforms.get("shutterstock") and not m["shutterstock_categories"]:
        cat_errs.append("Shutterstock: Pilih minimal 1 kategori.")
    if m["shutterstock_categories"] == ["Abstract", "Backgrounds/Textures"] and "abstract" not in combined.lower() and "background" not in combined.lower():
        cat_warns.append("Kategori masih default (Abstract, Backgrounds/Textures) — pastikan sesuai subjek aset.")
    errors.extend(cat_errs)
    warnings.extend(cat_warns)
    checks.append({
        "id": "categories",
        "label": "Kategori platform",
        "ok": not cat_errs and not cat_warns,
        "level": "error" if cat_errs else ("warn" if cat_warns else "ok"),
        "detail": "; ".join(cat_errs + cat_warns) if (cat_errs or cat_warns) else "Kategori platform terisi.",
    })

    return {
        "filename": filename,
        "passed": len(errors) == 0,
        "status": "pass" if len(errors) == 0 else "fail",
        "error_count": len(errors),
        "warning_count": len(warnings),
        "errors": errors,
        "warnings": warnings,
        "checks": checks,
        "special_chars_found": all_bad,
        "blocked_terms_found": sorted(set(tm_hits + sens_hits + spam_hits)),
        "non_english_suspects": id_hits,
        "duplicate_words": sorted(set(rep_title + rep_desc + rep_kw)),
    }


def audit_project_csv_rows(
    items: List[Tuple[str, Dict[str, Any]]],
    csv_platforms: Dict[str, bool],
) -> Dict[str, Any]:
    """Audit metadata across all media rows, flagging duplicate titles across distinct asset stems."""
    if items:
        base_audit = audit_csv_metadata(items[0][1], csv_platforms, filename=items[0][0])
    else:
        base_audit = audit_csv_metadata({}, csv_platforms)

    stem_titles: Dict[str, str] = {}
    for fname, meta in items:
        stem = Path(fname).stem.lower()
        t = normalize_metadata(meta)["title"].strip().lower()
        if t and stem not in stem_titles:
            stem_titles[stem] = t

    dup_stems: List[str] = []
    if len(stem_titles) > 1:
        title_to_stems: Dict[str, List[str]] = {}
        for st, t in stem_titles.items():
            title_to_stems.setdefault(t, []).append(st)
        for stems in title_to_stems.values():
            if len(stems) > 1:
                dup_stems.extend(stems)

    if dup_stems:
        msg = (
            f"{len(set(dup_stems))} aset berbeda memakai Title/metadata yang sama "
            f"({', '.join(sorted(set(dup_stems))[:4])}). Pisahkan atau edit manual per aset sebelum upload."
        )
        base_audit["warnings"].append(msg)
        base_audit["warning_count"] = len(base_audit["warnings"])
        base_audit["checks"].append({
            "id": "unique_per_asset",
            "label": "Metadata unik antar aset",
            "ok": False,
            "level": "warn",
            "detail": msg,
        })
    elif len(stem_titles) > 1:
        base_audit["checks"].append({
            "id": "unique_per_asset",
            "label": "Metadata unik antar aset",
            "ok": True,
            "level": "ok",
            "detail": f"{len(stem_titles)} aset memiliki metadata unik.",
        })

    base_audit["distinct_assets"] = len(stem_titles)
    base_audit["total_rows"] = len(items)
    base_audit["passed"] = len(base_audit["errors"]) == 0
    base_audit["status"] = "pass" if base_audit["passed"] else "fail"
    return base_audit


def audit_csv_files_on_dir(output_dir: Path, settings: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Inspect generated .csv files on disk for header match, BOM (Vecteezy), and column integrity."""
    s = normalize_settings(settings)
    platforms = s.get("csv_platforms") or {}
    checks: List[Dict[str, Any]] = []
    mapping = [
        ("adobe", "adobe_stock.csv"),
        ("shutterstock", "shutterstock.csv"),
        ("vecteezy", "vecteezy.csv"),
    ]
    for pkey, fname in mapping:
        if not platforms.get(pkey):
            continue
        fpath = output_dir / fname
        if not fpath.is_file():
            checks.append({
                "file": fname,
                "exists": False,
                "ok": False,
                "rows": 0,
                "issues": ["File CSV belum dibuat (klik Simpan & Tulis CSV)."],
            })
            continue
        raw_bytes = fpath.read_bytes()
        issues: List[str] = []
        has_bom = raw_bytes.startswith(b"\xef\xbb\xbf")
        if pkey == "vecteezy" and has_bom:
            issues.append("Vecteezy CSV tidak boleh memakai UTF-8 BOM.")
        try:
            text = raw_bytes.decode("utf-8-sig" if has_bom else "utf-8")
        except UnicodeDecodeError:
            checks.append({"file": fname, "exists": True, "ok": False, "rows": 0, "issues": ["Encoding bukan UTF-8."]})
            continue
        parsed = list(csv.reader(io.StringIO(text)))
        expected = _EXPECTED_CSV_HEADERS[fname]
        if not parsed or parsed[0] != expected:
            issues.append("Header kolom tidak sesuai format resmi platform.")
        data_rows = parsed[1:] if len(parsed) > 1 else []
        if not data_rows:
            issues.append("CSV belum memiliki baris data aset.")
        bad_cols = sum(1 for r in data_rows if len(r) != len(expected))
        if bad_cols:
            issues.append(f"{bad_cols} baris memiliki jumlah kolom salah.")
        checks.append({
            "file": fname,
            "exists": True,
            "ok": len(issues) == 0,
            "rows": len(data_rows),
            "issues": issues,
        })
    return checks


def validate_csv_metadata(metadata: Dict[str, Any], csv_platforms: Dict[str, bool]) -> List[str]:
    audit = audit_csv_metadata(metadata, csv_platforms)
    return list(audit["errors"]) + list(audit["warnings"])
