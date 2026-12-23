from __future__ import annotations

import asyncio
import csv
import io
import json
import time
from collections import OrderedDict
from collections.abc import Callable, Sequence, Set as AbstractSet
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from services.content_rewards.client import AsyncDiscoverClient, ScraperConfig
from services.content_rewards.filters import (
    FilterCriteria,
    cents_to_usd_float,
    filter_campaigns,
)
from services.content_rewards.models import Campaign

CSV_FIELDS: tuple[str, ...] = (
    "id",
    "name",
    "brand",
    "status",
    "payout_type",
    "rate_per_1k_usd",
    "min_payout_usd",
    "max_payout_usd",
    "min_views_for_payout",
    "budget_usd",
    "remaining_budget_usd",
    "requires_application",
    "platforms",
    "categories",
    "launch_date",
    "url",
)

_CSV_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def sanitize_csv_cell(value: Any) -> Any:
    """Neutralize spreadsheet formula triggers before writing string cells to CSV."""
    if not isinstance(value, str) or not value:
        return value
    stripped = value.lstrip(" ")
    if value[0] in _CSV_FORMULA_PREFIXES or (stripped and stripped[0] in _CSV_FORMULA_PREFIXES):
        return f"'{value}"
    return value


@dataclass(slots=True)
class _CacheEntry:
    campaigns: list[Campaign]
    fetched_at_mono: float
    fetched_at_iso: str


def campaign_to_record(
    campaign: Campaign,
    *,
    platforms: AbstractSet[str] | None = None,
) -> dict[str, Any]:
    return {
        "id": campaign.id,
        "name": campaign.name,
        "brand": campaign.organization_name,
        "status": campaign.status,
        "payout_type": campaign.payout_type,
        "rate_per_1k_usd": cents_to_usd_float(campaign.rate_cents_for_platforms(platforms)),
        "min_payout_usd": cents_to_usd_float(campaign.min_payout_floor_for_platforms(platforms)),
        "max_payout_usd": cents_to_usd_float(campaign.max_payout_for_platforms(platforms)),
        "min_views_for_payout": campaign.min_views_for_platforms(platforms),
        "budget_usd": cents_to_usd_float(campaign.budget_cents),
        "remaining_budget_usd": cents_to_usd_float(campaign.remaining_budget_cents),
        "requires_application": campaign.requires_application,
        "platforms": list(campaign.platforms),
        "categories": campaign.category_names,
        "launch_date": campaign.launch_date,
        "url": campaign.public_url,
    }


class ContentRewardsService:
    """High-level async service with bounded TTL LRU caching and export helpers."""

    def __init__(
        self,
        *,
        client_factory: Callable[[], AsyncDiscoverClient] | None = None,
        cache_ttl_s: float = 60.0,
        max_cache_entries: int = 16,
        clock_fn: Callable[[], float] = time.monotonic,
    ) -> None:
        self._client_factory = client_factory or (lambda: AsyncDiscoverClient(ScraperConfig()))
        self._cache_ttl_s = max(0.0, cache_ttl_s)
        self._max_cache_entries = max(1, max_cache_entries)
        self._clock = clock_fn
        self._cache: OrderedDict[tuple[str, int, int], _CacheEntry] = OrderedDict()
        self._key_locks: dict[tuple[str, int, int], asyncio.Lock] = {}

    def _prune_expired(self, now: float) -> None:
        if self._cache_ttl_s <= 0:
            self._cache.clear()
            return
        expired = [
            key
            for key, entry in self._cache.items()
            if (now - entry.fetched_at_mono) >= self._cache_ttl_s
        ]
        for key in expired:
            self._cache.pop(key, None)

    def _get_cached(self, cache_key: tuple[str, int, int], now: float) -> _CacheEntry | None:
        if self._cache_ttl_s <= 0:
            return None
        entry = self._cache.get(cache_key)
        if entry is None:
            return None
        if (now - entry.fetched_at_mono) >= self._cache_ttl_s:
            self._cache.pop(cache_key, None)
            return None
        self._cache.move_to_end(cache_key)
        return entry

    def _set_cached(self, cache_key: tuple[str, int, int], entry: _CacheEntry, now: float) -> None:
        if self._cache_ttl_s <= 0:
            return
        self._prune_expired(now)
        self._cache[cache_key] = entry
        self._cache.move_to_end(cache_key)
        while len(self._cache) > self._max_cache_entries:
            evicted_key, _ = self._cache.popitem(last=False)
            lock = self._key_locks.get(evicted_key)
            if lock is not None and not lock.locked():
                self._key_locks.pop(evicted_key, None)

    async def _fetch_raw(
        self,
        *,
        api_sort: str,
        limit: int,
        max_pages: int,
        refresh: bool,
    ) -> tuple[list[Campaign], bool, str]:
        cache_key = (api_sort, limit, max_pages)
        now = self._clock()

        if not refresh:
            entry = self._get_cached(cache_key, now)
            if entry is not None:
                return entry.campaigns, True, entry.fetched_at_iso

        lock = self._key_locks.setdefault(cache_key, asyncio.Lock())
        async with lock:
            now = self._clock()
            if not refresh:
                entry = self._get_cached(cache_key, now)
                if entry is not None:
                    return entry.campaigns, True, entry.fetched_at_iso

            async with self._client_factory() as client:
                campaigns = await client.fetch_all(
                    sort_by=api_sort,
                    limit=limit,
                    max_pages=max_pages,
                )

            fetched_at_iso = datetime.now(timezone.utc).isoformat()
            stored_at = self._clock()
            self._set_cached(
                cache_key,
                _CacheEntry(
                    campaigns=campaigns,
                    fetched_at_mono=stored_at,
                    fetched_at_iso=fetched_at_iso,
                ),
                stored_at,
            )
            return campaigns, False, fetched_at_iso

    async def list_campaigns(
        self,
        *,
        criteria: FilterCriteria,
        api_sort: str = "trending",
        limit: int = 50,
        max_pages: int = 3,
        refresh: bool = False,
    ) -> dict[str, Any]:
        raw_campaigns, cached, fetched_at = await self._fetch_raw(
            api_sort=api_sort,
            limit=limit,
            max_pages=max_pages,
            refresh=refresh,
        )
        filtered = filter_campaigns(raw_campaigns, criteria)
        scoped_platforms = {p.strip().lower() for p in criteria.platforms if p.strip()} or None
        records = [campaign_to_record(c, platforms=scoped_platforms) for c in filtered]
        return {
            "campaigns": records,
            "totalFetched": len(raw_campaigns),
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
        writer = csv.DictWriter(buf, fieldnames=list(CSV_FIELDS))
        writer.writeheader()
        for rec in records:
            row = dict(rec)
            row["platforms"] = ", ".join(str(p) for p in (row.get("platforms") or []))
            row["categories"] = ", ".join(str(cat) for cat in (row.get("categories") or []))
            writer.writerow({k: sanitize_csv_cell(row.get(k, "")) for k in CSV_FIELDS})
        return buf.getvalue().encode("utf-8-sig")
