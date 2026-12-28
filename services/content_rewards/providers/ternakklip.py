"""TernakKlip (https://ternakklip.com/id/discover) public JSON API provider (IDR)."""

from __future__ import annotations

import asyncio
import csv
import io
import json
import math
import re
import time
from collections import OrderedDict
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from types import TracebackType
from typing import Any, Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from services.content_rewards.client import ScraperError
from services.content_rewards.providers.base import ProviderInfo
from services.content_rewards.service import sanitize_csv_cell

TERNAKKLIP_API_URL = "https://ternakklip.com/api/campaigns"
TERNAKKLIP_PUBLIC_URL = "https://ternakklip.com/id/discover"
_RETRYABLE_STATUS_CODES = frozenset({429, 500, 502, 503, 504})
_MAX_RETRY_AFTER_S = 15.0
_PUBLIC_ID_RE = re.compile(r"^[A-Za-z0-9-]{8,64}$")

TERNAKKLIP_MODEL_MAP: dict[int, str] = {
    0: "cpm",
    1: "per_video",
}

TernakKlipSortField = Literal[
    "rate",
    "reward_per_video",
    "budget",
    "min_views",
    "participants",
    "newest",
]

_ALLOWED_TERNAKKLIP_SORTS: frozenset[str] = frozenset(
    {"rate", "reward_per_video", "budget", "min_views", "participants", "newest"}
)

TERNAKKLIP_CSV_FIELDS: tuple[str, ...] = (
    "id",
    "name",
    "brand",
    "status",
    "payout_type",
    "rate_per_1k_idr",
    "reward_per_video_idr",
    "budget_idr",
    "is_show_budget",
    "min_views_for_payout",
    "max_views",
    "participants",
    "is_umkm",
    "is_special_collab",
    "platforms",
    "created_at",
    "url",
)


def _default_ternakklip_headers() -> dict[str, str]:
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


class _TKBase(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")


class TernakKlipPlatformReward(_TKBase):
    provider: str = ""
    reward_rate: float | None = None
    reward_per_item: float | None = None

    @field_validator("provider", mode="before")
    @classmethod
    def _none_to_str(cls, v: Any) -> str:
        return "" if v is None else str(v).strip().lower()

    @field_validator("reward_rate", "reward_per_item", mode="before")
    @classmethod
    def _safe_float(cls, v: Any) -> float | None:
        return _to_opt_float(v)


class TernakKlipCampaign(_TKBase):
    public_id: str
    client_name: str = ""
    title: str = ""
    status: int = 0
    model: int = 0
    category: int | None = None
    total_prize: float | None = None
    current_prize: float | None = None
    platform_rewards: list[TernakKlipPlatformReward] = Field(default_factory=list)
    platform: list[str] = Field(default_factory=list)
    min_threshold: int | None = None
    max_threshold: int | None = None
    is_special_collab: bool = False
    is_umkm: bool = False
    is_gmv: bool = False
    is_show_budget: bool = False
    is_held: bool = False
    created_at: str | None = None
    total_participants: int = 0

    @field_validator("client_name", "title", mode="before")
    @classmethod
    def _none_to_str(cls, v: Any) -> str:
        return "" if v is None else str(v)

    @field_validator("status", "model", "total_participants", mode="before")
    @classmethod
    def _safe_int(cls, v: Any) -> int:
        return _to_opt_int(v) or 0

    @field_validator("min_threshold", "max_threshold", "category", mode="before")
    @classmethod
    def _safe_opt_int(cls, v: Any) -> int | None:
        return _to_opt_int(v)

    @field_validator("total_prize", "current_prize", mode="before")
    @classmethod
    def _safe_opt_float(cls, v: Any) -> float | None:
        return _to_opt_float(v)

    @field_validator("is_special_collab", "is_umkm", "is_gmv", "is_show_budget", "is_held", mode="before")
    @classmethod
    def _safe_bool(cls, v: Any) -> bool:
        return bool(v) if v is not None else False

    @field_validator("platform_rewards", mode="before")
    @classmethod
    def _safe_rewards(cls, v: Any) -> list[Any]:
        return v if isinstance(v, list) else []

    @field_validator("platform", mode="before")
    @classmethod
    def _safe_platforms(cls, v: Any) -> list[str]:
        if not isinstance(v, list):
            return []
        return [str(p).strip().lower() for p in v if str(p).strip()]

    @property
    def payout_type(self) -> str:
        return TERNAKKLIP_MODEL_MAP.get(self.model, "other")

    @property
    def is_active(self) -> bool:
        return self.status == 2 and not self.is_held

    @property
    def effective_rate_per_1k_idr(self) -> float | None:
        vals = [r.reward_rate for r in self.platform_rewards if r.reward_rate is not None and r.reward_rate > 0]
        return round(max(vals), 2) if vals else None

    @property
    def effective_reward_per_video_idr(self) -> float | None:
        vals = [r.reward_per_item for r in self.platform_rewards if r.reward_per_item is not None and r.reward_per_item > 0]
        return round(max(vals), 2) if vals else None

    @property
    def budget_idr(self) -> float | None:
        # When is_show_budget is False, TernakKlip sends dummy total_prize=100 (not IDR).
        if not self.is_show_budget:
            return None
        if self.total_prize is None or self.total_prize <= 0:
            return None
        return round(self.total_prize, 2)

    @property
    def platforms(self) -> list[str]:
        out: list[str] = []
        for p in self.platform:
            if p and p not in out:
                out.append(p)
        for r in self.platform_rewards:
            if r.provider and (r.reward_rate or r.reward_per_item) and r.provider not in out:
                out.append(r.provider)
        return out


class TernakKlipPageEnvelope(_TKBase):
    data: list[TernakKlipCampaign] = Field(default_factory=list)
    page: int = 1
    total_pages: int = Field(default=1, alias="totalPages")

    @field_validator("data", mode="before")
    @classmethod
    def _none_to_list(cls, v: Any) -> list[Any]:
        return v if isinstance(v, list) else []


@dataclass(frozen=True, slots=True)
class TernakKlipConfig:
    api_url: str = TERNAKKLIP_API_URL
    max_pages: int = 12
    concurrency: int = 4
    timeout_s: float = 15.0
    max_retries: int = 2
    backoff_base_s: float = 0.5
    headers: dict[str, str] = field(default_factory=_default_ternakklip_headers)


@dataclass(frozen=True, slots=True)
class TernakKlipFilterCriteria:
    min_rate_idr: float | None = None
    min_reward_per_video_idr: float | None = None
    max_min_views: int | None = None
    payment_type: str = ""
    platforms: tuple[str, ...] = ()
    only_active: bool = True
    show_budget_only: bool = False
    search: str = ""
    sort_field: TernakKlipSortField = "rate"
    sort_desc: bool = True


class AsyncTernakKlipClient:
    """Async HTTP client for TernakKlip's public campaigns JSON API."""

    def __init__(
        self,
        config: TernakKlipConfig | None = None,
        http_client: httpx.AsyncClient | None = None,
        sleep_fn: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self.config = config or TernakKlipConfig()
        self._owns_client = http_client is None
        self._client = http_client or httpx.AsyncClient(
            headers=dict(self.config.headers),
            timeout=self.config.timeout_s,
            follow_redirects=False,
        )
        self._sleep = sleep_fn

    async def __aenter__(self) -> AsyncTernakKlipClient:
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

    async def _get_json(self, url: str, params: dict[str, Any] | None = None) -> Any:
        last_error = "Unknown error"
        for attempt in range(self.config.max_retries + 1):
            try:
                response = await self._client.get(url, params=params, headers=self.config.headers)
            except httpx.TransportError as exc:
                last_error = f"Network error: {exc}"
                if attempt < self.config.max_retries:
                    await self._sleep(self._compute_retry_delay(attempt, None))
                    continue
                raise ScraperError(f"TernakKlip request failed: {last_error}") from exc
            except httpx.HTTPError as exc:
                raise ScraperError(f"TernakKlip HTTP client error: {exc}") from exc

            if response.status_code in _RETRYABLE_STATUS_CODES:
                last_error = f"HTTP {response.status_code}"
                if attempt < self.config.max_retries:
                    await self._sleep(self._compute_retry_delay(attempt, response))
                    continue
                raise ScraperError(f"TernakKlip API returned {response.status_code}")

            if response.status_code >= 400:
                raise ScraperError(f"TernakKlip API returned HTTP {response.status_code}")

            try:
                return response.json()
            except ValueError as exc:
                raise ScraperError("Invalid JSON from TernakKlip API") from exc

        raise ScraperError(last_error)

    async def fetch_page(self, *, page: int = 1) -> TernakKlipPageEnvelope:
        payload = await self._get_json(self.config.api_url, params={"page": page})
        try:
            return TernakKlipPageEnvelope.model_validate(payload)
        except ValidationError as exc:
            raise ScraperError(f"Unexpected TernakKlip API schema: {exc}") from exc

    async def fetch_all(self, *, max_pages: int | None = None) -> list[TernakKlipCampaign]:
        effective_max = max_pages if max_pages is not None else self.config.max_pages
        if not 1 <= effective_max <= 15:
            raise ValueError("max_pages must be between 1 and 15")

        first = await self.fetch_page(page=1)
        total_pages = min(effective_max, max(1, first.total_pages or 1))
        campaigns: list[TernakKlipCampaign] = []
        seen_ids: set[str] = set()

        def _append_batch(batch: Sequence[TernakKlipCampaign]) -> None:
            for item in batch:
                if item.public_id and item.public_id not in seen_ids:
                    seen_ids.add(item.public_id)
                    campaigns.append(item)

        _append_batch(first.data)

        if total_pages > 1:
            sem = asyncio.Semaphore(max(1, self.config.concurrency))

            async def _load(p: int) -> TernakKlipPageEnvelope:
                async with sem:
                    return await self.fetch_page(page=p)

            pages = await asyncio.gather(*[_load(p) for p in range(2, total_pages + 1)])
            for env in pages:
                _append_batch(env.data)

        return campaigns

    async def fetch_detail(self, public_id: str) -> dict[str, Any]:
        cid = (public_id or "").strip()
        if not _PUBLIC_ID_RE.match(cid):
            raise ValueError("public_id TernakKlip tidak valid.")
        payload = await self._get_json(f"{self.config.api_url}/{cid}")
        if not isinstance(payload, dict):
            raise ScraperError("Unexpected TernakKlip detail response")

        show_budget = bool(payload.get("is_show_budget"))
        total_prize = _to_opt_float(payload.get("total_prize")) if show_budget else None
        raw_rewards = payload.get("platform_rewards") if isinstance(payload.get("platform_rewards"), list) else []
        rewards: list[dict[str, Any]] = []
        for r in raw_rewards:
            if not isinstance(r, dict):
                continue
            rate = _to_opt_float(r.get("reward_rate"))
            per_item = _to_opt_float(r.get("reward_per_item"))
            if (rate and rate > 0) or (per_item and per_item > 0):
                rewards.append(
                    {
                        "platform": str(r.get("provider") or "").strip().lower(),
                        "rate_per_1k_idr": rate if (rate and rate > 0) else None,
                        "reward_per_video_idr": per_item if (per_item and per_item > 0) else None,
                    }
                )

        # Return plain-text fields only (no raw HTML injection risk)
        return {
            "id": str(payload.get("public_id") or cid),
            "name": str(payload.get("title") or ""),
            "brand": str(payload.get("client_name") or ""),
            "description": str(payload.get("description") or "").strip(),
            "payout_type": TERNAKKLIP_MODEL_MAP.get(_to_opt_int(payload.get("model")) or 0, "other"),
            "is_show_budget": show_budget,
            "budget_idr": round(total_prize, 2) if (total_prize is not None and total_prize > 0) else None,
            "min_views_for_payout": _to_opt_int(payload.get("min_threshold")),
            "max_views": _to_opt_int(payload.get("max_threshold")),
            "participants": _to_opt_int(payload.get("total_participants")) or 0,
            "platform_rewards": rewards,
            "url": TERNAKKLIP_PUBLIC_URL,
            "note": "Halaman detail langsung di app.ternakklip.com memerlukan login.",
        }


def filter_ternakklip_campaigns(
    campaigns: Sequence[TernakKlipCampaign],
    criteria: TernakKlipFilterCriteria,
) -> list[TernakKlipCampaign]:
    wanted_platforms = {p.strip().lower() for p in criteria.platforms if p.strip()}
    wanted_type = (criteria.payment_type or "").strip().lower()
    needle = (criteria.search or "").strip().lower()

    out: list[TernakKlipCampaign] = []
    for c in campaigns:
        if criteria.only_active and not c.is_active:
            continue
        if criteria.show_budget_only and not c.is_show_budget:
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
            rpv = c.effective_reward_per_video_idr
            if rpv is None or rpv < criteria.min_reward_per_video_idr:
                continue
        if criteria.max_min_views is not None:
            mv = c.min_threshold
            if mv is None or mv > criteria.max_min_views:
                continue
        if needle:
            hay = " ".join([c.title, c.client_name, " ".join(c.platforms)]).lower()
            if needle not in hay:
                continue
        out.append(c)

    def _sort_key(c: TernakKlipCampaign) -> tuple[int, Any]:
        sf = criteria.sort_field
        if sf == "rate":
            v = c.effective_rate_per_1k_idr
        elif sf == "reward_per_video":
            v = c.effective_reward_per_video_idr
        elif sf == "budget":
            v = c.budget_idr
        elif sf == "min_views":
            v = c.min_threshold
        elif sf == "participants":
            v = c.total_participants
        elif sf == "newest":
            v = c.created_at or ""
        else:
            v = c.effective_rate_per_1k_idr
        if v is None or v == "":
            return (1, 0 if sf != "newest" else "")
        return (0, v)

    present = [c for c in out if _sort_key(c)[0] == 0]
    missing = [c for c in out if _sort_key(c)[0] == 1]
    present.sort(key=lambda c: _sort_key(c)[1], reverse=criteria.sort_desc)
    return present + missing


def ternakklip_campaign_to_record(c: TernakKlipCampaign) -> dict[str, Any]:
    return {
        "id": c.public_id,
        "name": c.title,
        "brand": c.client_name,
        "status": "active" if c.is_active else f"status_{c.status}",
        "payout_type": c.payout_type,
        "rate_per_1k_idr": c.effective_rate_per_1k_idr,
        "reward_per_video_idr": c.effective_reward_per_video_idr,
        "budget_idr": c.budget_idr,
        "is_show_budget": c.is_show_budget,
        "min_views_for_payout": c.min_threshold,
        "max_views": c.max_threshold,
        "participants": c.total_participants,
        "is_umkm": c.is_umkm,
        "is_special_collab": c.is_special_collab,
        "platforms": c.platforms,
        "created_at": c.created_at,
        "url": TERNAKKLIP_PUBLIC_URL,
    }


@dataclass(slots=True)
class _CacheEntry:
    campaigns: list[TernakKlipCampaign]
    fetched_at_mono: float
    fetched_at_iso: str


class TernakKlipService:
    """Async TernakKlip service with bounded TTL LRU cache and detail preview."""

    def __init__(
        self,
        *,
        client_factory: Callable[[], AsyncTernakKlipClient] | None = None,
        cache_ttl_s: float = 90.0,
        max_cache_entries: int = 4,
        clock_fn: Callable[[], float] = time.monotonic,
    ) -> None:
        self._client_factory = client_factory or (lambda: AsyncTernakKlipClient(TernakKlipConfig()))
        self._cache_ttl_s = max(0.0, cache_ttl_s)
        self._max_cache_entries = max(1, max_cache_entries)
        self._clock = clock_fn
        self._cache: OrderedDict[int, _CacheEntry] = OrderedDict()
        self._detail_cache: OrderedDict[str, tuple[float, dict[str, Any]]] = OrderedDict()
        self._locks: dict[int, asyncio.Lock] = {}

    def _get_cached(self, key: int, now: float) -> _CacheEntry | None:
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

    def _set_cached(self, key: int, entry: _CacheEntry) -> None:
        if self._cache_ttl_s <= 0:
            return
        self._cache[key] = entry
        self._cache.move_to_end(key)
        while len(self._cache) > self._max_cache_entries:
            self._cache.popitem(last=False)

    async def _fetch_raw(self, *, max_pages: int, refresh: bool) -> tuple[list[TernakKlipCampaign], bool, str]:
        now = self._clock()
        if not refresh:
            cached = self._get_cached(max_pages, now)
            if cached is not None:
                return cached.campaigns, True, cached.fetched_at_iso

        lock = self._locks.setdefault(max_pages, asyncio.Lock())
        async with lock:
            now = self._clock()
            if not refresh:
                cached = self._get_cached(max_pages, now)
                if cached is not None:
                    return cached.campaigns, True, cached.fetched_at_iso
            async with self._client_factory() as client:
                campaigns = await client.fetch_all(max_pages=max_pages)
            iso = datetime.now(timezone.utc).isoformat()
            stored_at = self._clock()
            self._set_cached(max_pages, _CacheEntry(campaigns=campaigns, fetched_at_mono=stored_at, fetched_at_iso=iso))
            return campaigns, False, iso

    async def list_campaigns(
        self,
        *,
        criteria: TernakKlipFilterCriteria,
        max_pages: int = 12,
        refresh: bool = False,
    ) -> dict[str, Any]:
        raw, cached, fetched_at = await self._fetch_raw(max_pages=max_pages, refresh=refresh)
        filtered = filter_ternakklip_campaigns(raw, criteria)
        records = [ternakklip_campaign_to_record(c) for c in filtered]
        return {
            "provider": "ternakklip",
            "currency": "IDR",
            "campaigns": records,
            "totalFetched": len(raw),
            "totalMatched": len(records),
            "cached": cached,
            "fetchedAt": fetched_at,
        }

    async def get_detail(self, public_id: str) -> dict[str, Any]:
        cid = (public_id or "").strip()
        if not _PUBLIC_ID_RE.match(cid):
            raise ValueError("public_id TernakKlip tidak valid.")
        now = self._clock()
        if self._cache_ttl_s > 0:
            cached = self._detail_cache.get(cid)
            if cached is not None and (now - cached[0]) < self._cache_ttl_s:
                self._detail_cache.move_to_end(cid)
                return cached[1]
        async with self._client_factory() as client:
            detail = await client.fetch_detail(cid)
        if self._cache_ttl_s > 0:
            self._detail_cache[cid] = (self._clock(), detail)
            self._detail_cache.move_to_end(cid)
            while len(self._detail_cache) > 64:
                self._detail_cache.popitem(last=False)
        return detail

    @staticmethod
    def export_json_bytes(records: Sequence[dict[str, Any]]) -> bytes:
        return (json.dumps(list(records), indent=2, ensure_ascii=False) + "\n").encode("utf-8")

    @staticmethod
    def export_csv_bytes(records: Sequence[dict[str, Any]]) -> bytes:
        buf = io.StringIO()
        writer = csv.DictWriter(buf, fieldnames=list(TERNAKKLIP_CSV_FIELDS))
        writer.writeheader()
        for rec in records:
            row = dict(rec)
            row["platforms"] = ", ".join(str(p) for p in (row.get("platforms") or []))
            writer.writerow({k: sanitize_csv_cell(row.get(k, "")) for k in TERNAKKLIP_CSV_FIELDS})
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


class TernakKlipProvider:
    """Adapter exposing TernakKlip campaigns via the unified Clipper provider contract."""

    info = ProviderInfo(
        id="ternakklip",
        label="TernakKlip",
        currency="IDR",
        public_url_prefix=TERNAKKLIP_PUBLIC_URL,
        description="Campaign aktif TernakKlip (IDR, preview brief tersedia)",
    )

    def __init__(self, service: TernakKlipService | None = None) -> None:
        self.service = service or TernakKlipService()

    async def list_campaigns_from_params(self, params: dict[str, Any]) -> dict[str, Any]:
        sort_raw = str(params.get("sort_by") or "rate").strip()
        sort_field: TernakKlipSortField = sort_raw if sort_raw in _ALLOWED_TERNAKKLIP_SORTS else "rate"  # type: ignore[assignment]

        platforms_raw = params.get("platform") or []
        if isinstance(platforms_raw, str):
            platforms_raw = [platforms_raw]

        payment_type = str(params.get("payment_type") or "").strip().lower()
        if payment_type not in ("", "cpm", "per_video"):
            raise ValueError(f"payment_type tidak valid: {payment_type!r}")

        max_pages_raw = _parse_opt_int(params.get("max_pages"), "max_pages")
        max_pages = max_pages_raw if max_pages_raw is not None else 12
        if not 1 <= max_pages <= 15:
            raise ValueError("max_pages harus antara 1 dan 15")

        criteria = TernakKlipFilterCriteria(
            min_rate_idr=_parse_opt_float(params.get("min_rate_idr"), "min_rate_idr"),
            min_reward_per_video_idr=_parse_opt_float(
                params.get("min_reward_per_video_idr"), "min_reward_per_video_idr"
            ),
            max_min_views=_parse_opt_int(params.get("max_min_views"), "max_min_views"),
            payment_type=payment_type,
            platforms=tuple(str(p).strip() for p in platforms_raw if str(p).strip()),
            only_active=True,
            show_budget_only=_parse_bool(params.get("show_budget_only")),
            search=str(params.get("search") or "").strip()[:200],
            sort_field=sort_field,
            sort_desc=not _parse_bool(params.get("asc")),
        )
        return await self.service.list_campaigns(
            criteria=criteria,
            max_pages=max_pages,
            refresh=_parse_bool(params.get("refresh")),
        )

    async def get_detail(self, item_id: str) -> dict[str, Any]:
        return await self.service.get_detail(item_id)

    def export_csv_bytes(self, records: list[dict[str, Any]]) -> bytes:
        return self.service.export_csv_bytes(records)

    def export_json_bytes(self, records: list[dict[str, Any]]) -> bytes:
        return self.service.export_json_bytes(records)
