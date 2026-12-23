from __future__ import annotations

from collections.abc import Sequence, Set as AbstractSet
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import Literal

from services.content_rewards.models import Campaign

MAX_USD_AMOUNT = Decimal("1000000000")
SortField = Literal["rate", "min_payout", "max_payout", "budget", "remaining_budget"]


def usd_to_cents(amount_usd: float | int | str | Decimal) -> int:
    """Convert a non-negative USD amount into integer cents using exact Decimal rounding."""
    try:
        dec = Decimal(str(amount_usd).strip())
    except (InvalidOperation, ValueError) as exc:
        raise ValueError(f"Invalid USD amount: {amount_usd!r}") from exc

    if not dec.is_finite() or dec < 0 or dec > MAX_USD_AMOUNT:
        raise ValueError(
            f"USD amount must be finite and between 0 and {MAX_USD_AMOUNT}, got {amount_usd!r}"
        )

    try:
        cents_dec = (dec * Decimal("100")).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
        return int(cents_dec)
    except (InvalidOperation, ArithmeticError, ValueError) as exc:
        raise ValueError(f"USD amount out of representable range: {amount_usd!r}") from exc


def cents_to_usd(cents: int | None) -> str:
    if cents is None:
        return "-"
    sign = "-" if cents < 0 else ""
    abs_cents = abs(cents)
    dollars, rem = divmod(abs_cents, 100)
    return f"{sign}${dollars:,}.{rem:02d}"


def cents_to_usd_float(cents: int | None) -> float | None:
    if cents is None:
        return None
    return float(Decimal(cents) / Decimal(100))


@dataclass(frozen=True, slots=True)
class FilterCriteria:
    min_payout_usd: Decimal | None = None
    max_min_payout_usd: Decimal | None = None
    min_rate_usd: Decimal | None = None
    min_max_payout_usd: Decimal | None = None
    min_budget_usd: Decimal | None = None
    only_active: bool = True
    require_remaining_budget: bool = True
    platforms: tuple[str, ...] = ()
    payout_types: tuple[str, ...] = ()
    exclude_requires_application: bool = False
    search: str = ""
    sort_field: SortField = "rate"
    sort_desc: bool = True


def get_sort_metric_cents(
    campaign: Campaign,
    field: SortField,
    platforms: AbstractSet[str] | None = None,
) -> int | None:
    if field == "rate":
        return campaign.rate_cents_for_platforms(platforms)
    if field == "min_payout":
        return campaign.min_payout_floor_for_platforms(platforms)
    if field == "max_payout":
        return campaign.max_payout_for_platforms(platforms)
    if field == "budget":
        return campaign.budget_cents
    if field == "remaining_budget":
        return campaign.remaining_budget_cents
    raise ValueError(f"Unsupported sort field: {field!r}")


def filter_campaigns(
    campaigns: Sequence[Campaign],
    criteria: FilterCriteria,
) -> list[Campaign]:
    min_payout_cents = (
        usd_to_cents(criteria.min_payout_usd)
        if criteria.min_payout_usd is not None
        else None
    )
    max_min_payout_cents = (
        usd_to_cents(criteria.max_min_payout_usd)
        if criteria.max_min_payout_usd is not None
        else None
    )
    min_rate_cents = (
        usd_to_cents(criteria.min_rate_usd)
        if criteria.min_rate_usd is not None
        else None
    )
    min_max_payout_cents = (
        usd_to_cents(criteria.min_max_payout_usd)
        if criteria.min_max_payout_usd is not None
        else None
    )
    min_budget_cents = (
        usd_to_cents(criteria.min_budget_usd)
        if criteria.min_budget_usd is not None
        else None
    )

    wanted_platforms = {p.strip().lower() for p in criteria.platforms if p.strip()}
    scoped_platforms = wanted_platforms or None
    wanted_types = {t.strip().lower() for t in criteria.payout_types if t.strip()}
    search_term = criteria.search.strip().lower()

    matched: list[Campaign] = []
    for campaign in campaigns:
        if criteria.only_active and not campaign.is_active:
            continue
        if criteria.require_remaining_budget and campaign.remaining_budget_cents <= 0:
            continue
        if criteria.exclude_requires_application and campaign.requires_application:
            continue

        if wanted_platforms:
            camp_platforms = {p.lower() for p in campaign.platforms}
            if not (camp_platforms & wanted_platforms):
                continue

        if wanted_types and campaign.payout_type.lower() not in wanted_types:
            continue

        if min_payout_cents is not None:
            floor = campaign.min_payout_floor_for_platforms(scoped_platforms)
            if floor is None or floor < min_payout_cents:
                continue

        if max_min_payout_cents is not None:
            floor = campaign.min_payout_floor_for_platforms(scoped_platforms)
            if floor is None or floor > max_min_payout_cents:
                continue

        if min_rate_cents is not None:
            rate = campaign.rate_cents_for_platforms(scoped_platforms)
            if rate is None or rate < min_rate_cents:
                continue

        if min_max_payout_cents is not None:
            cap = campaign.max_payout_for_platforms(scoped_platforms)
            if cap is None or cap < min_max_payout_cents:
                continue

        if min_budget_cents is not None and campaign.budget_cents < min_budget_cents:
            continue

        if search_term:
            haystack = " ".join(
                [campaign.name, campaign.organization_name, *campaign.category_names]
            ).lower()
            if search_term not in haystack:
                continue

        matched.append(campaign)

    if criteria.sort_desc:
        matched.sort(
            key=lambda c: (
                (val := get_sort_metric_cents(c, criteria.sort_field, scoped_platforms))
                is not None,
                val if val is not None else -1,
            ),
            reverse=True,
        )
    else:
        matched.sort(
            key=lambda c: (
                (val := get_sort_metric_cents(c, criteria.sort_field, scoped_platforms))
                is None,
                val if val is not None else 0,
            )
        )

    return matched
