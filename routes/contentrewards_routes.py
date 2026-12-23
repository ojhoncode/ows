"""Whop Content Rewards campaign scraper & filter API routes."""

from __future__ import annotations

import logging
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from typing import Literal

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response

from services.content_rewards import (
    ContentRewardsService,
    FilterCriteria,
    ScraperError,
    SortField,
    usd_to_cents,
)

logger = logging.getLogger(__name__)

_ApiSort = Literal["trending", "newest", "cpm", "budget"]
_ExportFormat = Literal["csv", "json"]


def _parse_optional_usd(raw: str | None, field_name: str) -> Decimal | None:
    if raw is None or not raw.strip():
        return None
    try:
        dec = Decimal(raw.strip())
        usd_to_cents(dec)
    except (InvalidOperation, ArithmeticError, ValueError) as exc:
        raise HTTPException(
            status_code=400,
            detail=f"Nilai {field_name} tidak valid: {raw!r}. Gunakan angka USD antara 0 hingga 1,000,000,000.",
        ) from exc
    return dec


def _build_criteria(
    *,
    min_payout: str | None,
    max_min_payout: str | None,
    min_rate: str | None,
    min_max_payout: str | None,
    min_budget: str | None,
    platform: list[str] | None,
    payout_type: list[str] | None,
    no_application: bool,
    include_exhausted: bool,
    search: str | None,
    sort_by: SortField,
    asc: bool,
) -> FilterCriteria:
    return FilterCriteria(
        min_payout_usd=_parse_optional_usd(min_payout, "min_payout"),
        max_min_payout_usd=_parse_optional_usd(max_min_payout, "max_min_payout"),
        min_rate_usd=_parse_optional_usd(min_rate, "min_rate"),
        min_max_payout_usd=_parse_optional_usd(min_max_payout, "min_max_payout"),
        min_budget_usd=_parse_optional_usd(min_budget, "min_budget"),
        only_active=True,
        require_remaining_budget=not include_exhausted,
        platforms=tuple(p for p in (platform or []) if p and p.strip()),
        payout_types=tuple(t for t in (payout_type or []) if t and t.strip()),
        exclude_requires_application=no_application,
        search=(search or "").strip(),
        sort_field=sort_by,
        sort_desc=not asc,
    )


def setup_contentrewards_routes(
    service: ContentRewardsService | None = None,
) -> APIRouter:
    router = APIRouter(prefix="/api/content-rewards", tags=["content-rewards"])
    svc = service or ContentRewardsService()

    @router.get("/campaigns")
    async def list_campaigns(
        min_payout: str | None = Query(default=None),
        max_min_payout: str | None = Query(default=None),
        min_rate: str | None = Query(default=None),
        min_max_payout: str | None = Query(default=None),
        min_budget: str | None = Query(default=None),
        platform: list[str] | None = Query(default=None),
        payout_type: list[str] | None = Query(default=None),
        no_application: bool = Query(default=False),
        include_exhausted: bool = Query(default=False),
        search: str | None = Query(default=None, max_length=200),
        api_sort: _ApiSort = Query(default="trending"),
        sort_by: SortField = Query(default="rate"),
        asc: bool = Query(default=False),
        limit: int = Query(default=50, ge=1, le=100),
        max_pages: int = Query(default=3, ge=1, le=10),
        refresh: bool = Query(default=False),
    ):
        criteria = _build_criteria(
            min_payout=min_payout,
            max_min_payout=max_min_payout,
            min_rate=min_rate,
            min_max_payout=min_max_payout,
            min_budget=min_budget,
            platform=platform,
            payout_type=payout_type,
            no_application=no_application,
            include_exhausted=include_exhausted,
            search=search,
            sort_by=sort_by,
            asc=asc,
        )
        try:
            return await svc.list_campaigns(
                criteria=criteria,
                api_sort=api_sort,
                limit=limit,
                max_pages=max_pages,
                refresh=refresh,
            )
        except ScraperError as exc:
            logger.warning("ContentRewards upstream failure: %s", exc)
            raise HTTPException(
                status_code=502,
                detail=f"Gagal mengambil data dari Content Rewards: {exc}",
            ) from exc

    @router.get("/export")
    async def export_campaigns(
        format: _ExportFormat = Query(default="csv"),
        min_payout: str | None = Query(default=None),
        max_min_payout: str | None = Query(default=None),
        min_rate: str | None = Query(default=None),
        min_max_payout: str | None = Query(default=None),
        min_budget: str | None = Query(default=None),
        platform: list[str] | None = Query(default=None),
        payout_type: list[str] | None = Query(default=None),
        no_application: bool = Query(default=False),
        include_exhausted: bool = Query(default=False),
        search: str | None = Query(default=None, max_length=200),
        api_sort: _ApiSort = Query(default="trending"),
        sort_by: SortField = Query(default="rate"),
        asc: bool = Query(default=False),
        limit: int = Query(default=50, ge=1, le=100),
        max_pages: int = Query(default=3, ge=1, le=10),
        refresh: bool = Query(default=False),
    ):
        criteria = _build_criteria(
            min_payout=min_payout,
            max_min_payout=max_min_payout,
            min_rate=min_rate,
            min_max_payout=min_max_payout,
            min_budget=min_budget,
            platform=platform,
            payout_type=payout_type,
            no_application=no_application,
            include_exhausted=include_exhausted,
            search=search,
            sort_by=sort_by,
            asc=asc,
        )
        try:
            result = await svc.list_campaigns(
                criteria=criteria,
                api_sort=api_sort,
                limit=limit,
                max_pages=max_pages,
                refresh=refresh,
            )
        except ScraperError as exc:
            logger.warning("ContentRewards export upstream failure: %s", exc)
            raise HTTPException(
                status_code=502,
                detail=f"Gagal mengekspor data dari Content Rewards: {exc}",
            ) from exc

        stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M")
        records = result["campaigns"]
        if format == "json":
            content = svc.export_json_bytes(records)
            return Response(
                content=content,
                media_type="application/json; charset=utf-8",
                headers={
                    "Content-Disposition": f'attachment; filename="content-rewards-{stamp}.json"'
                },
            )

        content = svc.export_csv_bytes(records)
        return Response(
            content=content,
            media_type="text/csv; charset=utf-8",
            headers={
                "Content-Disposition": f'attachment; filename="content-rewards-{stamp}.csv"'
            },
        )

    return router
