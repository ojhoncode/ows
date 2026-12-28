"""Clippo (https://app.clippo.id/campaigns) public JSON API provider (IDR)."""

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

CLIPPO_API_URL = "https://api.clippo.id/v1/campaigns"
CLIPPO_PUBLIC_URL_PREFIX = "https://app.clippo.id/campaigns/"
_RETRYABLE_STATUS_CODES = frozenset({429, 500, 502, 503, 504})
_MAX_RETRY_AFTER_S = 15.0

# Verified from app.clippo.id live requirementsV2 & frontend chunks
CLIPPO_PLATFORM_MAP: dict[int, str] = {
    0: "tiktok",
    1: "instagram",
    2: "facebook",
    3: "threads",
    4: "youtube",
}

CLIPPO_PAYMENT_TYPE_MAP: dict[int, str] = {
    0: "cpm",
    1: "per_video",
}

ClippoSortField = Literal[
    "rate",
    "reward_per_video",
    "remaining_budget_pct",
    "min_views",
    "clippers",
    "newest",
]

_ALLOWED_CLIPPO_SORTS: frozenset[str] = frozenset(
    {"rate", "reward_per_video", "remaining_budget_pct", "min_views", "clippers", "newest"}
)

CLIPPO_CSV_FIELDS: tuple[str, ...] = (
    "id",
    "name",
    "brand",
    "status",
    "payout_type",
    "rate_per_1k_idr",
    "reward_per_video_idr",
    "max_reward_per_batch_idr",
    "max_claim_per_account",
    "min_views_for_payout",
    "budget_used_pct",
    "remaining_budget_pct",
    "clippers_joined",
    "clip_batch_count",
    "is_yellow_cart",
    "platforms",
    "hashtags",
    "start_date",
    "end_date",
    "url",
)


def _default_clippo_headers() -> dict[str, str]:
    return {
        "Accept": "application/json",
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        ),
    }


class _ClippoBase(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")


class ClippoUser(_ClippoBase):
    name: str = ""

    @field_validator("name", mode="before")
    @classmethod
    def _none_to_str(cls, v: Any) -> Any:
        return "" if v is None else str(v)


class ClippoCreator(_ClippoBase):
    user: ClippoUser = Field(default_factory=ClippoUser)

    @field_validator("user", mode="before")
    @classmethod
    def _none_to_dict(cls, v: Any) -> Any:
        return {} if v is None else v


class ClippoRate(_ClippoBase):
    platform: int = -1
    rate_per_k_view: float | None = Field(default=None, alias="ratePerKView")
    rate_unit: int = Field(default=1000, alias="rateUnit")


class ClippoCampaign(_ClippoBase):
    id: str
    title: str = ""
    status: int = 0
    is_private: bool = Field(default=False, alias="isPrivate")
    is_yellow_cart: bool = Field(default=False, alias="isYellowCart")
    payment_type: int = Field(default=0, alias="paymentType")
    platform_supported: list[int] = Field(default_factory=list, alias="platformSupported")
    rate_per_k_view: float | None = Field(default=None, alias="ratePerKView")
    rate_unit: int = Field(default=1000, alias="rateUnit")
    reward_per_video: float | None = Field(default=None, alias="rewardPerVideo")
    max_reward_per_batch: float | None = Field(default=None, alias="maxRewardPerBatch")
    max_claim_per_account: int | None = Field(default=None, alias="maxClaimPerAccount")
    min_submission_views: int | None = Field(default=None, alias="minSubmissionViews")
    budget_percentage: float = Field(default=0.0, alias="budgetPercentage")
    clippers_joined_count: int = Field(default=0, alias="clippersJoinedCount")
    clip_batch_count: int = Field(default=0, alias="clipBatchCount")
    category: int | None = None
    hashtags: list[str] = Field(default_factory=list)
    start_date: str | None = Field(default=None, alias="startDate")
    end_date: str | None = Field(default=None, alias="endDate")
    created_at: str | None = Field(default=None, alias="createdAt")
    campaign_rates: list[ClippoRate] = Field(default_factory=list, alias="campaignRates")
    creator: ClippoCreator = Field(default_factory=ClippoCreator)

    @field_validator("title", mode="before")
    @classmethod
    def _none_to_str(cls, v: Any) -> Any:
        return "" if v is None else str(v)

    @field_validator("is_private", "is_yellow_cart", mode="before")
    @classmethod
    def _none_to_false(cls, v: Any) -> Any:
        return False if v is None else bool(v)

    @field_validator("status", "payment_type", "clippers_joined_count", "clip_batch_count", mode="before")
    @classmethod
    def _none_to_zero(cls, v: Any) -> Any:
        return 0 if v is None else v

    @field_validator("budget_percentage", mode="before")
    @classmethod
    def _none_to_zero_float(cls, v: Any) -> Any:
        return 0.0 if v is None else float(v)

    @field_validator("platform_supported", "hashtags", "campaign_rates", mode="before")
    @classmethod
    def _none_to_empty_list(cls, v: Any) -> Any:
        return [] if v is None else v

    @field_validator("creator", mode="before")
    @classmethod
    def _none_to_empty_creator(cls, v: Any) -> Any:
        return {} if v is None else v

    @property
    def payout_type(self) -> str:
        return CLIPPO_PAYMENT_TYPE_MAP.get(self.payment_type, "other")

    @property
    def platforms(self) -> list[str]:
        out: list[str] = []
        for code in self.platform_supported:
            name = CLIPPO_PLATFORM_MAP.get(code)
            if name and name not in out:
                out.append(name)
        return out

    @property
    def is_active(self) -> bool:
        return self.status == 3 and not self.is_private

    @property
    def remaining_budget_pct(self) -> float:
        used = max(0.0, min(100.0, float(self.budget_percentage or 0.0)))
        return round(max(0.0, 100.0 - used), 2)

    @property
    def public_url(self) -> str:
        cid = self.id.strip()
        if not cid:
            return ""
        return f"{CLIPPO_PUBLIC_URL_PREFIX}{quote(cid, safe='')}"

    @property
    def effective_rate_per_1k_idr(self) -> float | None:
        if self.payout_type != "cpm":
            return None
        candidates: list[float] = []
        if self.rate_per_k_view is not None and self.rate_per_k_view > 0:
            unit = self.rate_unit if self.rate_unit and self.rate_unit > 0 else 1000
            candidates.append(self.rate_per_k_view * (1000.0 / unit))
        for r in self.campaign_rates:
            if r.rate_per_k_view is not None and r.rate_per_k_view > 0:
                unit = r.rate_unit if r.rate_unit and r.rate_unit > 0 else 1000
                candidates.append(r.rate_per_k_view * (1000.0 / unit))
        return round(max(candidates), 2) if candidates else None

    @property
    def brand_name(self) -> str:
        return (self.creator.user.name or "").strip()


class ClippoPageData(_ClippoBase):
    limit: int = 50
    count: int = 0
    total: int = 0
    page: int = 1
    total_page: int = Field(default=1, alias="totalPage")
    data: list[ClippoCampaign] = Field(default_factory=list)

    @field_validator("data", mode="before")
    @classmethod
    def _none_to_list(cls, v: Any) -> Any:
        return [] if v is None else v


class ClippoPageEnvelope(_ClippoBase):
    status: int = 200
    message: str = ""
    data: ClippoPageData = Field(default_factory=ClippoPageData)


@dataclass(frozen=True, slots=True)
class ClippoConfig:
    api_url: str = CLIPPO_API_URL
    page_limit: int = 50
    max_pages: int = 3
    timeout_s: float = 15.0
    request_delay_s: float = 0.25
    max_retries: int = 2
    backoff_base_s: float = 0.5
    headers: dict[str, str] = field(default_factory=_default_clippo_headers)


@dataclass(frozen=True, slots=True)
class ClippoFilterCriteria:
    min_rate_idr: float | None = None
    min_reward_per_video_idr: float | None = None
    max_min_views: int | None = None
    payment_type: str = ""
    platforms: tuple[str, ...] = ()
    yellow_cart_only: bool = False
    only_active: bool = True
    require_remaining_budget: bool = True
    search: str = ""
    sort_field: ClippoSortField = "rate"
    sort_desc: bool = True


class AsyncClippoClient:
    """Async HTTP client for Clippo's public v1 campaigns JSON endpoint."""

    def __init__(
        self,
        config: ClippoConfig | None = None,
        http_client: httpx.AsyncClient | None = None,
        sleep_fn: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self.config = config or ClippoConfig()
        self._owns_client = http_client is None
        self._client = http_client or httpx.AsyncClient(
            headers=dict(self.config.headers),
            timeout=self.config.timeout_s,
            follow_redirects=False,
        )
        self._sleep = sleep_fn

    async def __aenter__(self) -> AsyncClippoClient:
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

    async def fetch_page(self, *, page: int = 1, limit: int | None = None) -> ClippoPageData:
        effective_limit = limit if limit is not None else self.config.page_limit
        if not 1 <= effective_limit <= 100:
            raise ValueError("limit must be between 1 and 100")

        last_error = "Unknown error"
        for attempt in range(self.config.max_retries + 1):
            try:
                response = await self._client.get(
                    self.config.api_url,
                    params={"page": page, "limit": effective_limit},
                    headers=self.config.headers,
                )
            except httpx.TransportError as exc:
                last_error = f"Network error: {exc}"
                if attempt < self.config.max_retries:
                    await self._sleep(self._compute_retry_delay(attempt, None))
                    continue
                raise ScraperError(f"Clippo request failed: {last_error}") from exc
            except httpx.HTTPError as exc:
                raise ScraperError(f"Clippo HTTP client error: {exc}") from exc

            if response.status_code in _RETRYABLE_STATUS_CODES:
                last_error = f"HTTP {response.status_code}"
                if attempt < self.config.max_retries:
                    await self._sleep(self._compute_retry_delay(attempt, response))
                    continue
                raise ScraperError(f"Clippo API returned {response.status_code}")

            if response.status_code >= 400:
                raise ScraperError(f"Clippo API returned HTTP {response.status_code}")

            try:
                payload = response.json()
            except ValueError as exc:
                raise ScraperError("Invalid JSON from Clippo API") from exc

            try:
                env = ClippoPageEnvelope.model_validate(payload)
            except ValidationError as exc:
                raise ScraperError(f"Unexpected Clippo API schema: {exc}") from exc

            return env.data

        raise ScraperError(last_error)

    async def fetch_all(self, *, limit: int | None = None, max_pages: int | None = None) -> list[ClippoCampaign]:
        effective_max_pages = max_pages if max_pages is not None else self.config.max_pages
        if not 1 <= effective_max_pages <= 10:
            raise ValueError("max_pages must be between 1 and 10")

        campaigns: list[ClippoCampaign] = []
        seen_ids: set[str] = set()

        for page_num in range(1, effective_max_pages + 1):
            if page_num > 1 and self.config.request_delay_s > 0:
                await self._sleep(self.config.request_delay_s)

            page_data = await self.fetch_page(page=page_num, limit=limit)
            added = 0
            for item in page_data.data:
                if item.id not in seen_ids:
                    seen_ids.add(item.id)
                    campaigns.append(item)
                    added += 1

            total_pages = max(1, page_data.total_page or 1)
            if page_num >= total_pages or (page_num > 1 and added == 0):
                break

        return campaigns


def filter_clippo_campaigns(
    campaigns: Sequence[ClippoCampaign],
    criteria: ClippoFilterCriteria,
) -> list[ClippoCampaign]:
    wanted_platforms = {p.strip().lower() for p in criteria.platforms if p.strip()}
    wanted_type = (criteria.payment_type or "").strip().lower()
    needle = (criteria.search or "").strip().lower()

    out: list[ClippoCampaign] = []
    for c in campaigns:
        if criteria.only_active and not c.is_active:
            continue
        if criteria.require_remaining_budget and c.remaining_budget_pct <= 0.0:
            continue
        if criteria.yellow_cart_only and not c.is_yellow_cart:
            continue
        if wanted_type and c.payout_type != wanted_type:
            continue
        if wanted_platforms and not wanted_platforms.intersection(c.platforms):
            continue
        if criteria.min_rate_idr is not None:
            rate = c.effective_rate_per_1k_idr
            if rate is None or rate < criteria.min_rate_idr:
                continue
        if criteria.min_reward_per_video_idr is not None:
            rpv = c.reward_per_video if c.payout_type == "per_video" else None
            if rpv is None or rpv < criteria.min_reward_per_video_idr:
                continue
        if criteria.max_min_views is not None:
            mv = c.min_submission_views
            if mv is None or mv > criteria.max_min_views:
                continue
        if needle:
            hay = " ".join(
                [c.title, c.brand_name, " ".join(c.hashtags), " ".join(c.platforms)]
            ).lower()
            if needle not in hay:
                continue
        out.append(c)

    def _sort_key(c: ClippoCampaign) -> tuple[int, Any]:
        sf = criteria.sort_field
        if sf == "rate":
            v = c.effective_rate_per_1k_idr
        elif sf == "reward_per_video":
            v = c.reward_per_video if c.payout_type == "per_video" else None
        elif sf == "remaining_budget_pct":
            v = c.remaining_budget_pct
        elif sf == "min_views":
            v = c.min_submission_views
        elif sf == "clippers":
            v = c.clippers_joined_count
        elif sf == "newest":
            v = c.created_at or c.start_date or ""
        else:
            v = c.effective_rate_per_1k_idr
        # Always push missing values to the bottom regardless of direction
        if v is None or v == "":
            return (1, 0 if sf != "newest" else "")
        return (0, v)

    present = [c for c in out if _sort_key(c)[0] == 0]
    missing = [c for c in out if _sort_key(c)[0] == 1]
    present.sort(key=lambda c: _sort_key(c)[1], reverse=criteria.sort_desc)
    return present + missing


def clippo_campaign_to_record(c: ClippoCampaign) -> dict[str, Any]:
    return {
        "id": c.id,
        "name": c.title,
        "brand": c.brand_name,
        "status": "active" if c.is_active else f"status_{c.status}",
        "payout_type": c.payout_type,
        "rate_per_1k_idr": c.effective_rate_per_1k_idr,
        "reward_per_video_idr": c.reward_per_video if c.payout_type == "per_video" else None,
        "max_reward_per_batch_idr": c.max_reward_per_batch,
        "max_claim_per_account": c.max_claim_per_account,
        "min_views_for_payout": c.min_submission_views,
        "budget_used_pct": round(float(c.budget_percentage or 0.0), 2),
        "remaining_budget_pct": c.remaining_budget_pct,
        "clippers_joined": c.clippers_joined_count,
        "clip_batch_count": c.clip_batch_count,
        "is_yellow_cart": c.is_yellow_cart,
        "platforms": c.platforms,
        "hashtags": list(c.hashtags),
        "start_date": c.start_date,
        "end_date": c.end_date,
        "url": c.public_url,
    }


@dataclass(slots=True)
class _CacheEntry:
    campaigns: list[ClippoCampaign]
    fetched_at_mono: float
    fetched_at_iso: str


class ClippoService:
    """Async Clippo service with bounded TTL LRU caching and export helpers."""

    def __init__(
        self,
        *,
        client_factory: Callable[[], AsyncClippoClient] | None = None,
        cache_ttl_s: float = 60.0,
        max_cache_entries: int = 8,
        clock_fn: Callable[[], float] = time.monotonic,
    ) -> None:
        self._client_factory = client_factory or (lambda: AsyncClippoClient(ClippoConfig()))
        self._cache_ttl_s = max(0.0, cache_ttl_s)
        self._max_cache_entries = max(1, max_cache_entries)
        self._clock = clock_fn
        self._cache: OrderedDict[tuple[int, int], _CacheEntry] = OrderedDict()
        self._key_locks: dict[tuple[int, int], asyncio.Lock] = {}

    def _get_cached(self, key: tuple[int, int], now: float) -> _CacheEntry | None:
        if self._cache_ttl_s <= 0:
            return None
        entry = self._cache.get(key)
        if entry is None:
            return None
        if (now - entry.fetched_at_mono) >= self._cache_ttl_s:
            self._cache.pop(key, None)
            return None
        self._cache.move_to_end(key)
        return entry

    def _set_cached(self, key: tuple[int, int], entry: _CacheEntry, now: float) -> None:
        if self._cache_ttl_s <= 0:
            return
        expired = [k for k, v in self._cache.items() if (now - v.fetched_at_mono) >= self._cache_ttl_s]
        for k in expired:
            self._cache.pop(k, None)
        self._cache[key] = entry
        self._cache.move_to_end(key)
        while len(self._cache) > self._max_cache_entries:
            evicted, _ = self._cache.popitem(last=False)
            lock = self._key_locks.get(evicted)
            if lock is not None and not lock.locked():
                self._key_locks.pop(evicted, None)

    async def _fetch_raw(self, *, limit: int, max_pages: int, refresh: bool) -> tuple[list[ClippoCampaign], bool, str]:
        key = (limit, max_pages)
        now = self._clock()
        if not refresh:
            cached = self._get_cached(key, now)
            if cached is not None:
                return cached.campaigns, True, cached.fetched_at_iso

        lock = self._key_locks.setdefault(key, asyncio.Lock())
        async with lock:
            now = self._clock()
            if not refresh:
                cached = self._get_cached(key, now)
                if cached is not None:
                    return cached.campaigns, True, cached.fetched_at_iso
            async with self._client_factory() as client:
                campaigns = await client.fetch_all(limit=limit, max_pages=max_pages)
            iso = datetime.now(timezone.utc).isoformat()
            stored_at = self._clock()
            self._set_cached(key, _CacheEntry(campaigns=campaigns, fetched_at_mono=stored_at, fetched_at_iso=iso), stored_at)
            return campaigns, False, iso

    async def list_campaigns(
        self,
        *,
        criteria: ClippoFilterCriteria,
        limit: int = 50,
        max_pages: int = 3,
        refresh: bool = False,
    ) -> dict[str, Any]:
        raw, cached, fetched_at = await self._fetch_raw(limit=limit, max_pages=max_pages, refresh=refresh)
        filtered = filter_clippo_campaigns(raw, criteria)
        records = [clippo_campaign_to_record(c) for c in filtered]
        return {
            "provider": "clippo",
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
        writer = csv.DictWriter(buf, fieldnames=list(CLIPPO_CSV_FIELDS))
        writer.writeheader()
        for rec in records:
            row = dict(rec)
            row["platforms"] = ", ".join(str(p) for p in (row.get("platforms") or []))
            row["hashtags"] = ", ".join(str(h) for h in (row.get("hashtags") or []))
            writer.writerow({k: sanitize_csv_cell(row.get(k, "")) for k in CLIPPO_CSV_FIELDS})
        return buf.getvalue().encode("utf-8-sig")


def _parse_optional_nonneg_float(raw: Any, field_name: str) -> float | None:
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


def _parse_optional_nonneg_int(raw: Any, field_name: str) -> int | None:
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


class ClippoProvider:
    """Adapter exposing Clippo campaigns via the unified Clipper provider contract."""

    info = ProviderInfo(
        id="clippo",
        label="Clippo",
        currency="IDR",
        public_url_prefix=CLIPPO_PUBLIC_URL_PREFIX,
        description="Campaign clipper Indonesia (IDR)",
    )

    def __init__(self, service: ClippoService | None = None) -> None:
        self.service = service or ClippoService()

    async def list_campaigns_from_params(self, params: dict[str, Any]) -> dict[str, Any]:
        sort_raw = str(params.get("sort_by") or "rate").strip()
        sort_field: ClippoSortField = sort_raw if sort_raw in _ALLOWED_CLIPPO_SORTS else "rate"  # type: ignore[assignment]

        platforms_raw = params.get("platform") or []
        if isinstance(platforms_raw, str):
            platforms_raw = [platforms_raw]

        payment_type = str(params.get("payment_type") or "").strip().lower()
        if payment_type not in ("", "cpm", "per_video"):
            raise ValueError(f"payment_type tidak valid: {payment_type!r}")

        limit_raw = _parse_optional_nonneg_int(params.get("limit"), "limit")
        limit = limit_raw if limit_raw is not None else 50
        if not 1 <= limit <= 100:
            raise ValueError("limit harus antara 1 dan 100")

        max_pages_raw = _parse_optional_nonneg_int(params.get("max_pages"), "max_pages")
        max_pages = max_pages_raw if max_pages_raw is not None else 3
        if not 1 <= max_pages <= 10:
            raise ValueError("max_pages harus antara 1 dan 10")

        criteria = ClippoFilterCriteria(
            min_rate_idr=_parse_optional_nonneg_float(params.get("min_rate_idr"), "min_rate_idr"),
            min_reward_per_video_idr=_parse_optional_nonneg_float(
                params.get("min_reward_per_video_idr"), "min_reward_per_video_idr"
            ),
            max_min_views=_parse_optional_nonneg_int(params.get("max_min_views"), "max_min_views"),
            payment_type=payment_type,
            platforms=tuple(str(p).strip() for p in platforms_raw if str(p).strip()),
            yellow_cart_only=_parse_bool(params.get("yellow_cart_only")),
            only_active=True,
            require_remaining_budget=not _parse_bool(params.get("include_exhausted")),
            search=str(params.get("search") or "").strip()[:200],
            sort_field=sort_field,
            sort_desc=not _parse_bool(params.get("asc")),
        )
        return await self.service.list_campaigns(
            criteria=criteria,
            limit=limit,
            max_pages=max_pages,
            refresh=_parse_bool(params.get("refresh")),
        )

    def export_csv_bytes(self, records: list[dict[str, Any]]) -> bytes:
        return self.service.export_csv_bytes(records)

    def export_json_bytes(self, records: list[dict[str, Any]]) -> bytes:
        return self.service.export_json_bytes(records)
