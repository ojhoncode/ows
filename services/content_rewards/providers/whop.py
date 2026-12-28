"""Whop Content Rewards (USD) provider adapter."""

from __future__ import annotations

from decimal import Decimal, InvalidOperation
from typing import Any

from services.content_rewards.filters import FilterCriteria, SortField, usd_to_cents
from services.content_rewards.models import CAMPAIGN_PUBLIC_URL_TEMPLATE
from services.content_rewards.providers.base import ProviderInfo
from services.content_rewards.service import ContentRewardsService

_ALLOWED_SORT_FIELDS: frozenset[str] = frozenset(
    {"rate", "min_payout", "max_payout", "remaining_budget", "budget"}
)
_ALLOWED_API_SORTS: frozenset[str] = frozenset({"trending", "newest", "cpm", "budget"})


def _parse_optional_usd(raw: Any, field_name: str) -> Decimal | None:
    if raw is None:
        return None
    s = str(raw).strip()
    if not s:
        return None
    try:
        dec = Decimal(s)
        usd_to_cents(dec)
    except (InvalidOperation, ArithmeticError, ValueError) as exc:
        raise ValueError(
            f"Nilai {field_name} tidak valid: {raw!r}. Gunakan angka USD antara 0 hingga 1,000,000,000."
        ) from exc
    return dec


def _parse_bool(raw: Any) -> bool:
    if isinstance(raw, bool):
        return raw
    return str(raw or "").strip().lower() in ("1", "true", "yes", "on")


def _parse_int_clamped(raw: Any, default: int, lo: int, hi: int) -> int:
    if raw is None or str(raw).strip() == "":
        return default
    try:
        val = int(raw)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Nilai integer tidak valid: {raw!r}") from exc
    if not lo <= val <= hi:
        raise ValueError(f"Nilai harus antara {lo} dan {hi}: {val}")
    return val


class WhopProvider:
    """Adapter exposing Whop Content Rewards via the unified Clipper provider contract."""

    info = ProviderInfo(
        id="whop",
        label="Whop",
        currency="USD",
        public_url_prefix=CAMPAIGN_PUBLIC_URL_TEMPLATE.replace("{campaign_id}", ""),
        description="Content Rewards global (USD)",
    )

    def __init__(self, service: ContentRewardsService | None = None) -> None:
        self.service = service or ContentRewardsService()

    async def list_campaigns_from_params(self, params: dict[str, Any]) -> dict[str, Any]:
        sort_by_raw = str(params.get("sort_by") or "rate").strip()
        sort_by: SortField = sort_by_raw if sort_by_raw in _ALLOWED_SORT_FIELDS else "rate"  # type: ignore[assignment]
        api_sort = str(params.get("api_sort") or "trending").strip()
        if api_sort not in _ALLOWED_API_SORTS:
            api_sort = "trending"

        platforms_raw = params.get("platform") or []
        if isinstance(platforms_raw, str):
            platforms_raw = [platforms_raw]
        payout_types_raw = params.get("payout_type") or []
        if isinstance(payout_types_raw, str):
            payout_types_raw = [payout_types_raw]

        criteria = FilterCriteria(
            min_payout_usd=_parse_optional_usd(params.get("min_payout"), "min_payout"),
            max_min_payout_usd=_parse_optional_usd(params.get("max_min_payout"), "max_min_payout"),
            min_rate_usd=_parse_optional_usd(params.get("min_rate"), "min_rate"),
            min_max_payout_usd=_parse_optional_usd(params.get("min_max_payout"), "min_max_payout"),
            min_budget_usd=_parse_optional_usd(params.get("min_budget"), "min_budget"),
            only_active=True,
            require_remaining_budget=not _parse_bool(params.get("include_exhausted")),
            platforms=tuple(str(p).strip() for p in platforms_raw if str(p).strip()),
            payout_types=tuple(str(t).strip() for t in payout_types_raw if str(t).strip()),
            exclude_requires_application=_parse_bool(params.get("no_application")),
            search=str(params.get("search") or "").strip()[:200],
            sort_field=sort_by,
            sort_desc=not _parse_bool(params.get("asc")),
        )
        limit = _parse_int_clamped(params.get("limit"), 50, 1, 100)
        max_pages = _parse_int_clamped(params.get("max_pages"), 3, 1, 10)
        refresh = _parse_bool(params.get("refresh"))

        result = await self.service.list_campaigns(
            criteria=criteria,
            api_sort=api_sort,
            limit=limit,
            max_pages=max_pages,
            refresh=refresh,
        )
        result["provider"] = self.info.id
        result["currency"] = self.info.currency
        return result

    def export_csv_bytes(self, records: list[dict[str, Any]]) -> bytes:
        return self.service.export_csv_bytes(records)

    def export_json_bytes(self, records: list[dict[str, Any]]) -> bytes:
        return self.service.export_json_bytes(records)
