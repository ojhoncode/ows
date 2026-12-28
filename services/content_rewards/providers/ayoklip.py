"""AyoKlip (https://ayoklip.com/misi) SSR HTML provider (IDR)."""

from __future__ import annotations

import asyncio
import csv
import html as html_lib
import io
import json
import math
import re
import time
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timezone
from html.parser import HTMLParser
from types import TracebackType
from typing import Any, Literal
from urllib.parse import quote

import httpx

from services.content_rewards.client import ScraperError
from services.content_rewards.providers.base import ProviderInfo
from services.content_rewards.service import sanitize_csv_cell

AYOKLIP_LIST_URL = "https://ayoklip.com/misi"
AYOKLIP_PUBLIC_URL_PREFIX = "https://ayoklip.com/misi/"
_RETRYABLE_STATUS_CODES = frozenset({429, 500, 502, 503, 504})
_SLUG_RE = re.compile(r"^/misi/([a-zA-Z0-9][a-zA-Z0-9_-]{0,160})$")
_RP_RE = re.compile(r"Rp\s*([0-9][0-9.,]*)")
_SLOT_RE = re.compile(r"Sisa\s+(\d+)\s+dari\s+(\d+)\s+slot", re.I)
_DAYS_RE = re.compile(r"(\d+\s+hari\s+lagi|Tenggat\s+lewat|Hari\s+terakhir)", re.I)
_LEVEL_RE = re.compile(r"Level\s+([A-Za-z0-9]+)", re.I)

AyoKlipSortField = Literal["pay", "slots", "newest"]
_ALLOWED_AYOKLIP_SORTS: frozenset[str] = frozenset({"pay", "slots", "newest"})

AYOKLIP_CSV_FIELDS: tuple[str, ...] = (
    "id",
    "name",
    "brand",
    "mission_type",
    "status",
    "pay_label",
    "pay_amount_idr",
    "bonus_views_idr",
    "slots_remaining",
    "slots_total",
    "deadline_text",
    "level",
    "platforms",
    "url",
)


def _default_ayoklip_headers() -> dict[str, str]:
    return {
        "Accept": "text/html,application/xhtml+xml",
        "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8",
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        ),
    }


def _parse_rp_amount(text: str) -> float | None:
    m = _RP_RE.search(text or "")
    if not m:
        return None
    digits = re.sub(r"[^0-9]", "", m.group(1))
    if not digits:
        return None
    try:
        return float(digits)
    except ValueError:
        return None


def _extract_platforms(text: str) -> list[str]:
    low = (text or "").lower()
    out: list[str] = []
    for needle, norm in (
        ("tiktok", "tiktok"),
        ("instagram", "instagram"),
        ("youtube", "youtube"),
        ("facebook", "facebook"),
        ("threads", "threads"),
    ):
        if needle in low and norm not in out:
            out.append(norm)
    return out


def _classify_mission_type(text: str) -> str:
    low = (text or "").lower()
    if "ugc" in low:
        return "ugc"
    if "kontes" in low:
        return "kontes"
    if "bounty" in low:
        return "bounty"
    return "other"


@dataclass(frozen=True, slots=True)
class AyoKlipMission:
    slug: str
    title: str
    brand: str
    mission_type: str
    status: str  # open | full | expired
    pay_label: str
    pay_amount_idr: float | None
    bonus_views_idr: float | None
    slots_remaining: int | None
    slots_total: int | None
    deadline_text: str
    level: str
    platforms: tuple[str, ...]

    @property
    def public_url(self) -> str:
        s = self.slug.strip()
        if not s:
            return ""
        return f"{AYOKLIP_PUBLIC_URL_PREFIX}{quote(s, safe='-_')}"


class _CardCollector(HTMLParser):
    """Collect structured text fragments from `<a class="ak-card ak-m" href="/misi/...">`."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.cards: list[dict[str, Any]] = []
        self._in_card = False
        self._depth = 0
        self._current: dict[str, Any] | None = None
        self._in_brand = False
        self._brand_depth = 0
        self._in_h3 = False
        self._in_pay = False
        self._pay_depth = 0
        self._in_badge = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        cls_tokens = set(attr_map.get("class", "").split())

        if not self._in_card:
            if tag == "a" and "ak-m" in cls_tokens and "ak-card" in cls_tokens:
                href = attr_map.get("href", "").strip()
                m = _SLUG_RE.match(href)
                if m:
                    self._in_card = True
                    self._depth = 1
                    self._current = {
                        "slug": m.group(1),
                        "brand_parts": [],
                        "title_parts": [],
                        "pay_parts": [],
                        "badges": [],
                        "badge_buf": [],
                        "text_parts": [],
                    }
            return

        self._depth += 1
        assert self._current is not None
        if "ak-m-brand" in cls_tokens and not self._in_brand:
            self._in_brand = True
            self._brand_depth = 1
        elif self._in_brand:
            self._brand_depth += 1

        if tag == "h3" and not self._in_h3:
            self._in_h3 = True
        if "pay" in cls_tokens and not self._in_pay:
            self._in_pay = True
            self._pay_depth = 1
        elif self._in_pay:
            self._pay_depth += 1
        if "ak-badge" in cls_tokens and not self._in_badge:
            self._in_badge = True
            self._current["badge_buf"] = []

    def handle_endtag(self, tag: str) -> None:
        if not self._in_card or self._current is None:
            return

        if self._in_brand:
            self._brand_depth -= 1
            if self._brand_depth <= 0:
                self._in_brand = False
        if tag == "h3" and self._in_h3:
            self._in_h3 = False
        if self._in_pay:
            self._pay_depth -= 1
            if self._pay_depth <= 0:
                self._in_pay = False
        if self._in_badge and tag == "span":
            txt = " ".join("".join(self._current["badge_buf"]).split()).strip()
            if txt:
                self._current["badges"].append(txt)
            self._current["badge_buf"] = []
            self._in_badge = False

        self._depth -= 1
        if self._depth <= 0:
            self.cards.append(self._current)
            self._current = None
            self._in_card = False

    def handle_data(self, data: str) -> None:
        if not self._in_card or self._current is None:
            return
        self._current["text_parts"].append(data)
        self._current["text_parts"].append(" ")
        if self._in_brand:
            self._current["brand_parts"].append(data)
        if self._in_h3:
            self._current["title_parts"].append(data)
        if self._in_pay:
            self._current["pay_parts"].append(data)
            self._current["pay_parts"].append(" ")
        if self._in_badge:
            self._current["badge_buf"].append(data)


def parse_ayoklip_missions_html(raw_html: str) -> list[AyoKlipMission]:
    """Parse AyoKlip `/misi` SSR HTML into structured mission records."""
    parser = _CardCollector()
    parser.feed(raw_html or "")
    parser.close()

    missions: list[AyoKlipMission] = []
    seen_slugs: set[str] = set()
    for card in parser.cards:
        slug = str(card.get("slug") or "").strip()
        if not slug or slug in seen_slugs:
            continue
        seen_slugs.add(slug)

        full_text = " ".join(html_lib.unescape("".join(card["text_parts"])).split())
        brand = " ".join(html_lib.unescape("".join(card["brand_parts"])).split())
        title = " ".join(html_lib.unescape("".join(card["title_parts"])).split())
        pay_raw = " ".join(html_lib.unescape("".join(card["pay_parts"])).split())
        badges = [str(b).strip() for b in card["badges"] if str(b).strip()]

        badge_text = " ".join(badges).lower()
        mission_type = _classify_mission_type(badges[0] if badges else full_text)

        if "tenggat" in badge_text and "lewat" in badge_text:
            status = "expired"
        elif "penuh" in badge_text:
            status = "full"
        else:
            status = "open"

        slot_m = _SLOT_RE.search(full_text)
        slots_rem = int(slot_m.group(1)) if slot_m else None
        slots_tot = int(slot_m.group(2)) if slot_m else None
        if status == "open" and slots_rem == 0 and slots_tot is not None and slots_tot > 0:
            status = "full"

        days_m = _DAYS_RE.search(full_text)
        deadline_text = days_m.group(1).strip() if days_m else ""

        level_m = _LEVEL_RE.search(full_text)
        level = level_m.group(1).strip() if level_m else ""

        bonus_m = re.search(r"Bonus\s+views\s+s\.d\.\s*(Rp\s*[0-9][0-9.,]*)", full_text, re.I)
        bonus_views_idr = _parse_rp_amount(bonus_m.group(1)) if bonus_m else None

        pay_amount_idr = _parse_rp_amount(pay_raw or full_text)
        pay_label = pay_raw.strip()
        if pay_label.lower().startswith("bayaran "):
            pay_label = pay_label[8:].strip()
        elif pay_label.lower().startswith("hadiah juara 1 "):
            pay_label = "Juara 1: " + pay_label[15:].strip()

        missions.append(
            AyoKlipMission(
                slug=slug,
                title=title or slug,
                brand=brand,
                mission_type=mission_type,
                status=status,
                pay_label=pay_label,
                pay_amount_idr=pay_amount_idr,
                bonus_views_idr=bonus_views_idr,
                slots_remaining=slots_rem,
                slots_total=slots_tot,
                deadline_text=deadline_text,
                level=level,
                platforms=tuple(_extract_platforms(full_text)),
            )
        )

    return missions


@dataclass(frozen=True, slots=True)
class AyoKlipConfig:
    list_url: str = AYOKLIP_LIST_URL
    timeout_s: float = 15.0
    max_retries: int = 2
    backoff_base_s: float = 0.5
    headers: dict[str, str] = field(default_factory=_default_ayoklip_headers)


@dataclass(frozen=True, slots=True)
class AyoKlipFilterCriteria:
    min_pay_idr: float | None = None
    mission_type: str = ""
    platforms: tuple[str, ...] = ()
    only_open: bool = False
    search: str = ""
    sort_field: AyoKlipSortField = "pay"
    sort_desc: bool = True


class AsyncAyoKlipClient:
    """Async HTTP client fetching and parsing AyoKlip's public SSR `/misi` page."""

    def __init__(
        self,
        config: AyoKlipConfig | None = None,
        http_client: httpx.AsyncClient | None = None,
        sleep_fn: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self.config = config or AyoKlipConfig()
        self._owns_client = http_client is None
        self._client = http_client or httpx.AsyncClient(
            headers=dict(self.config.headers),
            timeout=self.config.timeout_s,
            follow_redirects=False,
        )
        self._sleep = sleep_fn

    async def __aenter__(self) -> AsyncAyoKlipClient:
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    async def fetch_all(self) -> list[AyoKlipMission]:
        last_error = "Unknown error"
        for attempt in range(self.config.max_retries + 1):
            try:
                response = await self._client.get(self.config.list_url, headers=self.config.headers)
            except httpx.TransportError as exc:
                last_error = f"Network error: {exc}"
                if attempt < self.config.max_retries:
                    await self._sleep(self.config.backoff_base_s * (2**attempt))
                    continue
                raise ScraperError(f"AyoKlip request failed: {last_error}") from exc
            except httpx.HTTPError as exc:
                raise ScraperError(f"AyoKlip HTTP client error: {exc}") from exc

            if response.status_code in _RETRYABLE_STATUS_CODES:
                last_error = f"HTTP {response.status_code}"
                if attempt < self.config.max_retries:
                    await self._sleep(self.config.backoff_base_s * (2**attempt))
                    continue
                raise ScraperError(f"AyoKlip returned HTTP {response.status_code}")

            if response.status_code >= 400:
                raise ScraperError(f"AyoKlip returned HTTP {response.status_code}")

            missions = parse_ayoklip_missions_html(response.text)
            if not missions:
                raise ScraperError("Struktur halaman AyoKlip berubah (0 kartu misi ditemukan).")
            return missions

        raise ScraperError(last_error)


def filter_ayoklip_missions(
    missions: Sequence[AyoKlipMission],
    criteria: AyoKlipFilterCriteria,
) -> list[AyoKlipMission]:
    wanted_platforms = {p.strip().lower() for p in criteria.platforms if p.strip()}
    wanted_type = (criteria.mission_type or "").strip().lower()
    needle = (criteria.search or "").strip().lower()

    out: list[AyoKlipMission] = []
    for m in missions:
        if criteria.only_open and m.status != "open":
            continue
        if wanted_type and m.mission_type != wanted_type:
            continue
        if wanted_platforms and not wanted_platforms.intersection(m.platforms):
            continue
        if criteria.min_pay_idr is not None:
            if m.pay_amount_idr is None or m.pay_amount_idr < criteria.min_pay_idr:
                continue
        if needle:
            hay = " ".join([m.title, m.brand, m.mission_type, " ".join(m.platforms)]).lower()
            if needle not in hay:
                continue
        out.append(m)

    if criteria.sort_field == "newest":
        return out

    def _sort_val(m: AyoKlipMission) -> tuple[int, int, float]:
        # Always surface open missions first
        open_rank = 0 if m.status == "open" else 1
        if criteria.sort_field == "slots":
            v = float(m.slots_remaining) if m.slots_remaining is not None else -1.0
        else:
            v = float(m.pay_amount_idr) if m.pay_amount_idr is not None else -1.0
        return (open_rank, 0 if v >= 0 else 1, -v if criteria.sort_desc else v)

    out.sort(key=_sort_val)
    return out


def ayoklip_mission_to_record(m: AyoKlipMission) -> dict[str, Any]:
    return {
        "id": m.slug,
        "name": m.title,
        "brand": m.brand,
        "mission_type": m.mission_type,
        "status": m.status,
        "pay_label": m.pay_label,
        "pay_amount_idr": m.pay_amount_idr,
        "bonus_views_idr": m.bonus_views_idr,
        "slots_remaining": m.slots_remaining,
        "slots_total": m.slots_total,
        "deadline_text": m.deadline_text,
        "level": m.level,
        "platforms": list(m.platforms),
        "url": m.public_url,
    }


class AyoKlipService:
    """Async AyoKlip service with TTL caching and CSV/JSON export helpers."""

    def __init__(
        self,
        *,
        client_factory: Callable[[], AsyncAyoKlipClient] | None = None,
        cache_ttl_s: float = 90.0,
        clock_fn: Callable[[], float] = time.monotonic,
    ) -> None:
        self._client_factory = client_factory or (lambda: AsyncAyoKlipClient(AyoKlipConfig()))
        self._cache_ttl_s = max(0.0, cache_ttl_s)
        self._clock = clock_fn
        self._cached_missions: list[AyoKlipMission] | None = None
        self._cached_at_mono: float = 0.0
        self._cached_at_iso: str = ""
        self._lock = asyncio.Lock()

    async def _fetch_raw(self, *, refresh: bool) -> tuple[list[AyoKlipMission], bool, str]:
        now = self._clock()
        if not refresh and self._cache_ttl_s > 0 and self._cached_missions is not None:
            if (now - self._cached_at_mono) < self._cache_ttl_s:
                return self._cached_missions, True, self._cached_at_iso

        async with self._lock:
            now = self._clock()
            if not refresh and self._cache_ttl_s > 0 and self._cached_missions is not None:
                if (now - self._cached_at_mono) < self._cache_ttl_s:
                    return self._cached_missions, True, self._cached_at_iso
            async with self._client_factory() as client:
                missions = await client.fetch_all()
            iso = datetime.now(timezone.utc).isoformat()
            self._cached_missions = missions
            self._cached_at_mono = self._clock()
            self._cached_at_iso = iso
            return missions, False, iso

    async def list_campaigns(
        self,
        *,
        criteria: AyoKlipFilterCriteria,
        refresh: bool = False,
    ) -> dict[str, Any]:
        raw, cached, fetched_at = await self._fetch_raw(refresh=refresh)
        filtered = filter_ayoklip_missions(raw, criteria)
        records = [ayoklip_mission_to_record(m) for m in filtered]
        return {
            "provider": "ayoklip",
            "currency": "IDR",
            "campaigns": records,
            "totalFetched": len(raw),
            "totalMatched": len(records),
            "cached": cached,
            "fetchedAt": fetched_at,
        }

    @staticmethod
    def export_json_bytes(records: Sequence[dict[str, Any]]) -> bytes:
        return (json.dumps(list(records), indent=2, ensure_ascii=False) + "\n").encode("utf-8")

    @staticmethod
    def export_csv_bytes(records: Sequence[dict[str, Any]]) -> bytes:
        buf = io.StringIO()
        writer = csv.DictWriter(buf, fieldnames=list(AYOKLIP_CSV_FIELDS))
        writer.writeheader()
        for rec in records:
            row = dict(rec)
            row["platforms"] = ", ".join(str(p) for p in (row.get("platforms") or []))
            writer.writerow({k: sanitize_csv_cell(row.get(k, "")) for k in AYOKLIP_CSV_FIELDS})
        return buf.getvalue().encode("utf-8-sig")


def _parse_opt_float(raw: Any, field_name: str) -> float | None:
    if raw is None:
        return None
    s = str(raw).strip()
    if not s:
        return None
    try:
        val = float(s)
    except ValueError as exc:
        raise ValueError(f"Nilai {field_name} tidak valid: {raw!r}") from exc
    if not math.isfinite(val) or val < 0 or val > 1_000_000_000_000:
        raise ValueError(f"Nilai {field_name} di luar batas wajar: {raw!r}")
    return val


def _parse_bool(raw: Any) -> bool:
    if isinstance(raw, bool):
        return raw
    return str(raw or "").strip().lower() in ("1", "true", "yes", "on")


class AyoKlipProvider:
    """Adapter exposing AyoKlip missions via the unified Clipper provider contract."""

    info = ProviderInfo(
        id="ayoklip",
        label="AyoKlip",
        currency="IDR",
        public_url_prefix=AYOKLIP_PUBLIC_URL_PREFIX,
        description="Misi clipper dan UGC AyoKlip (IDR)",
    )

    def __init__(self, service: AyoKlipService | None = None) -> None:
        self.service = service or AyoKlipService()

    async def list_campaigns_from_params(self, params: dict[str, Any]) -> dict[str, Any]:
        sort_raw = str(params.get("sort_by") or "pay").strip()
        sort_field: AyoKlipSortField = sort_raw if sort_raw in _ALLOWED_AYOKLIP_SORTS else "pay"  # type: ignore[assignment]

        platforms_raw = params.get("platform") or []
        if isinstance(platforms_raw, str):
            platforms_raw = [platforms_raw]

        mission_type = str(params.get("mission_type") or "").strip().lower()
        if mission_type not in ("", "ugc", "bounty", "kontes"):
            raise ValueError(f"mission_type tidak valid: {mission_type!r}")

        criteria = AyoKlipFilterCriteria(
            min_pay_idr=_parse_opt_float(params.get("min_pay_idr"), "min_pay_idr"),
            mission_type=mission_type,
            platforms=tuple(str(p).strip() for p in platforms_raw if str(p).strip()),
            only_open=_parse_bool(params.get("only_open")),
            search=str(params.get("search") or "").strip()[:200],
            sort_field=sort_field,
            sort_desc=not _parse_bool(params.get("asc")),
        )
        return await self.service.list_campaigns(
            criteria=criteria,
            refresh=_parse_bool(params.get("refresh")),
        )

    def export_csv_bytes(self, records: list[dict[str, Any]]) -> bytes:
        return self.service.export_csv_bytes(records)

    def export_json_bytes(self, records: list[dict[str, Any]]) -> bytes:
        return self.service.export_json_bytes(records)
