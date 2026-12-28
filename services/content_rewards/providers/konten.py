"""Konten.com (https://konten.com/campaigns) public JSON API provider (IDR)."""

from __future__ import annotations

import asyncio
import csv
import io
import json
import math
import time
from collections import OrderedDict
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from types import TracebackType
from typing import Any, Literal
from urllib.parse import quote

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from services.content_rewards.client import ScraperError
from services.content_rewards.providers.base import ProviderInfo
from services.content_rewards.service import sanitize_csv_cell

KONTEN_API_URL = "https://konten.com/api/campaigns"
KONTEN_PUBLIC_URL_PREFIX = "https://konten.com/campaigns/"
_RETRYABLE_STATUS_CODES = frozenset({429, 500, 502, 503, 504})
_MAX_RETRY_AFTER_S = 15.0

KontenSortField = Literal[
    "rate",
    "price_per_post",
    "remaining_budget_pct",
    "min_views",
    "clippers",
    "newest",
]

_ALLOWED_KONTEN_SORTS: frozenset[str] = frozenset(
    {"rate", "price_per_post", "remaining_budget_pct", "min_views", "clippers", "newest"}
)

KONTEN_CSV_FIELDS: tuple[str, ...] = (
    "id",
    "slug",
    "name",
    "brand",
    "category",
    "status",
    "payout_type",
    "rate_per_1k_idr",
    "price_per_post_idr",
    "min_views_for_payout",
    "max_views",
    "early_earn_enabled",
    "early_earn_views",
    "remaining_budget_pct",
    "clippers_joined",
    "platforms",
    "deadline",
    "url",
)


def _default_konten_headers() -> dict[str, str]:
    return {
        "Accept": "application/json",
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        ),
    }


def _to_opt_float(v: Any) -> float | None:
    if v is None or v == "" or isinstance(v, bool):
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def _to_opt_int(v: Any) -> int | None:
    if v is None or v == "" or isinstance(v, bool):
        return None
    try:
        return int(float(v))
    except (TypeError, ValueError):
        return None


class _KontenBase(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")


class KontenCampaign(_KontenBase):
    id: str
    slug: str = ""
    title: str = ""
    brand: str = ""
    category: str = ""
    platform: list[str] = Field(default_factory=list)
    status: str = ""
    campaign_type: str = "cpm"
    # Konten.com names this `rate_per_million`, but displays it as Rp / 1K Views on the site.
    rate_per_million: float | None = None
    cpm_tiktok: float | None = None
    cpm_instagram: float | None = None
    cpm_youtube: float | None = None
    cpm_threads: float | None = None
    cpm_facebook: float | None = None
    price_per_post: float | None = None
    clippers: int = 0
    min_views: int | None = None
    max_views: int | None = None
    early_earn_enabled: bool = False
    early_earn_views: int | None = None
    deadline: str | None = None
    created_at: str | None = None
    activated_at: str | None = None
    visibility: str = "public"
    budget_bar_percent_override: float | None = None
    emergency_stopped: bool = False

    @field_validator("slug", "title", "brand", "category", "status", "campaign_type", "visibility", mode="before")
    @classmethod
    def _none_to_str(cls, v: Any) -> str:
        return "" if v is None else str(v)

    @field_validator("platform", mode="before")
    @classmethod
    def _none_to_list(cls, v: Any) -> list[str]:
        if not isinstance(v, list):
            return []
        return [str(p).strip().lower() for p in v if str(p).strip()]

    @field_validator("clippers", mode="before")
    @classmethod
    def _none_to_zero_int(cls, v: Any) -> int:
        return _to_opt_int(v) or 0

    @field_validator("early_earn_enabled", "emergency_stopped", mode="before")
    @classmethod
    def _none_to_false(cls, v: Any) -> bool:
        return bool(v) if v is not None else False

    @field_validator(
        "rate_per_million",
        "cpm_tiktok",
        "cpm_instagram",
        "cpm_youtube",
        "cpm_threads",
        "cpm_facebook",
        "price_per_post",
        "budget_bar_percent_override",
        mode="before",
    )
    @classmethod
    def _safe_opt_float(cls, v: Any) -> float | None:
        return _to_opt_float(v)

    @field_validator("min_views", "max_views", "early_earn_views", mode="before")
    @classmethod
    def _safe_opt_int(cls, v: Any) -> int | None:
        return _to_opt_int(v)

    @property
    def payout_type(self) -> str:
        ct = self.campaign_type.strip().lower()
        return ct if ct in ("cpm", "cpp") else "other"

    @property
    def is_active(self) -> bool:
        return self.status.strip().lower() == "active" and not self.emergency_stopped

    @property
    def remaining_budget_pct(self) -> float | None:
        if self.budget_bar_percent_override is None:
            return None
        return round(max(0.0, min(100.0, self.budget_bar_percent_override)), 2)

    @property
    def effective_rate_per_1k_idr(self) -> float | None:
        if self.payout_type != "cpm":
            return None
        candidates = [
            v
            for v in (
                self.rate_per_million,
                self.cpm_tiktok,
                self.cpm_instagram,
                self.cpm_youtube,
                self.cpm_threads,
                self.cpm_facebook,
            )
            if v is not None and v > 0
        ]
        return round(max(candidates), 2) if candidates else None

    @property
    def public_url(self) -> str:
        slug = self.slug.strip()
        if not slug:
            return ""
        return f"{KONTEN_PUBLIC_URL_PREFIX}{quote(slug, safe='-_.')}"


class KontenEnvelope(_KontenBase):
    campaigns: list[KontenCampaign] = Field(default_factory=list)

    @field_validator("campaigns", mode="before")
    @classmethod
    def _none_to_list(cls, v: Any) -> list[Any]:
        return v if isinstance(v, list) else []


@dataclass(frozen=True, slots=True)
class KontenConfig:
    api_url: str = KONTEN_API_URL
    timeout_s: float = 15.0
    max_retries: int = 2
    backoff_base_s: float = 0.5
    headers: dict[str, str] = field(default_factory=_default_konten_headers)


@dataclass(frozen=True, slots=True)
class KontenFilterCriteria:
    min_rate_idr: float | None = None
    max_min_views: int | None = None
    payout_type: str = ""
    platforms: tuple[str, ...] = ()
    only_active: bool = True
    early_earn_only: bool = False
    search: str = ""
    sort_field: KontenSortField = "rate"
    sort_desc: bool = True


class AsyncKontenClient:
    """Async HTTP client for Konten.com's public campaigns JSON endpoint."""

    def __init__(
        self,
        config: KontenConfig | None = None,
        http_client: httpx.AsyncClient | None = None,
        sleep_fn: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self.config = config or KontenConfig()
        self._owns_client = http_client is None
        self._client = http_client or httpx.AsyncClient(
            headers=dict(self.config.headers),
            timeout=self.config.timeout_s,
            follow_redirects=False,
        )
        self._sleep = sleep_fn

    async def __aenter__(self) -> AsyncKontenClient:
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

    def _compute_retry_delay(self, attempt: int, response: httpx.Response | None) -> float:
        if response is not None and response.status_code in (429, 503):
            retry_after = response.headers.get("Retry-After")
            if retry_after:
                raw = retry_after.strip()
                try:
                    seconds = float(raw)
                    if math.isfinite(seconds):
                        return min(_MAX_RETRY_AFTER_S, max(0.0, seconds))
                except ValueError:
                    try:
                        dt = parsedate_to_datetime(raw)
                        if dt.tzinfo is None:
                            dt = dt.replace(tzinfo=timezone.utc)
                        return min(_MAX_RETRY_AFTER_S, max(0.0, (dt - datetime.now(timezone.utc)).total_seconds()))
                    except (TypeError, ValueError):
                        pass
        return self.config.backoff_base_s * (2**attempt)

    async def fetch_all(self) -> list[KontenCampaign]:
        last_error = "Unknown error"
        for attempt in range(self.config.max_retries + 1):
            try:
                response = await self._client.get(self.config.api_url, headers=self.config.headers)
            except httpx.TransportError as exc:
                last_error = f"Network error: {exc}"
                if attempt < self.config.max_retries:
                    await self._sleep(self._compute_retry_delay(attempt, None))
                    continue
                raise ScraperError(f"Konten.com request failed: {last_error}") from exc
            except httpx.HTTPError as exc:
                raise ScraperError(f"Konten.com HTTP client error: {exc}") from exc

            if response.status_code in _RETRYABLE_STATUS_CODES:
                last_error = f"HTTP {response.status_code}"
                if attempt < self.config.max_retries:
                    await self._sleep(self._compute_retry_delay(attempt, response))
                    continue
                raise ScraperError(f"Konten.com API returned {response.status_code}")

            if response.status_code >= 400:
                raise ScraperError(f"Konten.com API returned HTTP {response.status_code}")

            try:
                payload = response.json()
            except ValueError as exc:
                raise ScraperError("Invalid JSON from Konten.com API") from exc

            try:
                env = KontenEnvelope.model_validate(payload)
            except ValidationError as exc:
                raise ScraperError(f"Unexpected Konten.com API schema: {exc}") from exc

            return env.campaigns

        raise ScraperError(last_error)


def filter_konten_campaigns(
    campaigns: Sequence[KontenCampaign],
    criteria: KontenFilterCriteria,
) -> list[KontenCampaign]:
    wanted_platforms = {p.strip().lower() for p in criteria.platforms if p.strip()}
    wanted_type = (criteria.payout_type or "").strip().lower()
    needle = (criteria.search or "").strip().lower()

    out: list[KontenCampaign] = []
    for c in campaigns:
        if criteria.only_active and not c.is_active:
            continue
        if criteria.early_earn_only and not c.early_earn_enabled:
            continue
        if wanted_type and c.payout_type != wanted_type:
            continue
        if wanted_platforms and not wanted_platforms.intersection(c.platform):
            continue
        if criteria.min_rate_idr is not None:
            rate = c.effective_rate_per_1k_idr
            if rate is None or rate < criteria.min_rate_idr:
                continue
        if criteria.max_min_views is not None:
            mv = c.min_views
            if mv is None or mv > criteria.max_min_views:
                continue
        if needle:
            hay = " ".join([c.title, c.brand, c.category, " ".join(c.platform)]).lower()
            if needle not in hay:
                continue
        out.append(c)

    def _sort_key(c: KontenCampaign) -> tuple[int, Any]:
        sf = criteria.sort_field
        if sf == "rate":
            v = c.effective_rate_per_1k_idr
        elif sf == "price_per_post":
            v = c.price_per_post if c.payout_type == "cpp" else None
        elif sf == "remaining_budget_pct":
            v = c.remaining_budget_pct
        elif sf == "min_views":
            v = c.min_views
        elif sf == "clippers":
            v = c.clippers
        elif sf == "newest":
            v = c.activated_at or c.created_at or ""
        else:
            v = c.effective_rate_per_1k_idr
        if v is None or v == "":
            return (1, 0 if sf != "newest" else "")
        return (0, v)

    present = [c for c in out if _sort_key(c)[0] == 0]
    missing = [c for c in out if _sort_key(c)[0] == 1]
    present.sort(key=lambda c: _sort_key(c)[1], reverse=criteria.sort_desc)
    return present + missing


def konten_campaign_to_record(c: KontenCampaign) -> dict[str, Any]:
    return {
        "id": c.id,
        "slug": c.slug,
        "name": c.title,
        "brand": c.brand,
        "category": c.category,
        "status": "active" if c.is_active else (c.status or "inactive"),
        "payout_type": c.payout_type,
        "rate_per_1k_idr": c.effective_rate_per_1k_idr,
        "price_per_post_idr": c.price_per_post if c.payout_type == "cpp" else None,
        "min_views_for_payout": c.min_views,
        "max_views": c.max_views,
        "early_earn_enabled": c.early_earn_enabled,
        "early_earn_views": c.early_earn_views,
        "remaining_budget_pct": c.remaining_budget_pct,
        "clippers_joined": c.clippers,
        "platforms": list(c.platform),
        "deadline": c.deadline,
        "created_at": c.created_at,
        "url": c.public_url,
    }


@dataclass(slots=True)
class _CacheEntry:
    campaigns: list[KontenCampaign]
    fetched_at_mono: float
    fetched_at_iso: str


class KontenService:
    """Async Konten.com service with bounded TTL cache and export helpers."""

    def __init__(
        self,
        *,
        client_factory: Callable[[], AsyncKontenClient] | None = None,
        cache_ttl_s: float = 60.0,
        clock_fn: Callable[[], float] = time.monotonic,
    ) -> None:
        self._client_factory = client_factory or (lambda: AsyncKontenClient(KontenConfig()))
        self._cache_ttl_s = max(0.0, cache_ttl_s)
        self._clock = clock_fn
        self._cache: OrderedDict[str, _CacheEntry] = OrderedDict()
        self._lock = asyncio.Lock()

    def _get_cached(self, now: float) -> _CacheEntry | None:
        if self._cache_ttl_s <= 0:
            return None
        entry = self._cache.get("all")
        if entry is None:
            return None
        if (now - entry.fetched_at_mono) >= self._cache_ttl_s:
            self._cache.pop("all", None)
            return None
        return entry

    async def _fetch_raw(self, *, refresh: bool) -> tuple[list[KontenCampaign], bool, str]:
        now = self._clock()
        if not refresh:
            cached = self._get_cached(now)
            if cached is not None:
                return cached.campaigns, True, cached.fetched_at_iso

        async with self._lock:
            now = self._clock()
            if not refresh:
                cached = self._get_cached(now)
                if cached is not None:
                    return cached.campaigns, True, cached.fetched_at_iso
            async with self._client_factory() as client:
                campaigns = await client.fetch_all()
            iso = datetime.now(timezone.utc).isoformat()
            stored_at = self._clock()
            if self._cache_ttl_s > 0:
                self._cache["all"] = _CacheEntry(
                    campaigns=campaigns, fetched_at_mono=stored_at, fetched_at_iso=iso
                )
            return campaigns, False, iso

    async def list_campaigns(
        self,
        *,
        criteria: KontenFilterCriteria,
        refresh: bool = False,
    ) -> dict[str, Any]:
        raw, cached, fetched_at = await self._fetch_raw(refresh=refresh)
        active_total = sum(1 for c in raw if c.is_active)
        filtered = filter_konten_campaigns(raw, criteria)
        records = [konten_campaign_to_record(c) for c in filtered]
        return {
            "provider": "konten",
            "currency": "IDR",
            "campaigns": records,
            "totalFetched": active_total if criteria.only_active else len(raw),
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
        writer = csv.DictWriter(buf, fieldnames=list(KONTEN_CSV_FIELDS))
        writer.writeheader()
        for rec in records:
            row = dict(rec)
            row["platforms"] = ", ".join(str(p) for p in (row.get("platforms") or []))
            writer.writerow({k: sanitize_csv_cell(row.get(k, "")) for k in KONTEN_CSV_FIELDS})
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


def _parse_opt_int(raw: Any, field_name: str) -> int | None:
    if raw is None:
        return None
    s = str(raw).strip()
    if not s:
        return None
    try:
        val = int(s)
    except ValueError as exc:
        raise ValueError(f"Nilai {field_name} tidak valid: {raw!r}") from exc
    if val < 0 or val > 1_000_000_000:
        raise ValueError(f"Nilai {field_name} di luar batas wajar: {raw!r}")
    return val


def _parse_bool(raw: Any) -> bool:
    if isinstance(raw, bool):
        return raw
    return str(raw or "").strip().lower() in ("1", "true", "yes", "on")


class KontenProvider:
    """Adapter exposing Konten.com campaigns via the unified Clipper provider contract."""

    info = ProviderInfo(
        id="konten",
        label="Konten",
        currency="IDR",
        public_url_prefix=KONTEN_PUBLIC_URL_PREFIX,
        description="Campaign clipper Indonesia di Konten.com (IDR)",
    )

    def __init__(self, service: KontenService | None = None) -> None:
        self.service = service or KontenService()

    async def list_campaigns_from_params(self, params: dict[str, Any]) -> dict[str, Any]:
        sort_raw = str(params.get("sort_by") or "rate").strip()
        sort_field: KontenSortField = sort_raw if sort_raw in _ALLOWED_KONTEN_SORTS else "rate"  # type: ignore[assignment]

        platforms_raw = params.get("platform") or []
        if isinstance(platforms_raw, str):
            platforms_raw = [platforms_raw]

        payout_type = str(params.get("payment_type") or "").strip().lower()
        if payout_type not in ("", "cpm", "cpp"):
            raise ValueError(f"payment_type tidak valid: {payout_type!r}")

        criteria = KontenFilterCriteria(
            min_rate_idr=_parse_opt_float(params.get("min_rate_idr"), "min_rate_idr"),
            max_min_views=_parse_opt_int(params.get("max_min_views"), "max_min_views"),
            payout_type=payout_type,
            platforms=tuple(str(p).strip() for p in platforms_raw if str(p).strip()),
            only_active=not _parse_bool(params.get("include_completed")),
            early_earn_only=_parse_bool(params.get("early_earn_only")),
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
