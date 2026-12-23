from __future__ import annotations

from collections.abc import Set as AbstractSet
from typing import Any
from urllib.parse import quote

from pydantic import BaseModel, ConfigDict, Field, field_validator

CAMPAIGN_PUBLIC_URL_TEMPLATE = "https://contentrewards.com/c/campaigns/{campaign_id}"


class _BaseSchema(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")


class Category(_BaseSchema):
    id: str = ""
    name: str = ""

    @field_validator("id", "name", mode="before")
    @classmethod
    def _none_to_empty_str(cls, v: Any) -> Any:
        return "" if v is None else v


class PayoutTier(_BaseSchema):
    payout_type: str = Field(default="", alias="payoutType")
    platform: str = ""
    rate_cents: int | None = Field(default=None, alias="rateCents")
    min_payout_cents: int | None = Field(default=None, alias="minPayoutCents")
    max_payout_cents: int | None = Field(default=None, alias="maxPayoutCents")
    budget_cents: int | None = Field(default=None, alias="budgetCents")
    spent_cents: int | None = Field(default=None, alias="spentCents")

    @field_validator("payout_type", "platform", mode="before")
    @classmethod
    def _none_to_empty_str(cls, v: Any) -> Any:
        return "" if v is None else v


class CampaignMetrics(_BaseSchema):
    budget_spent_cents: int = Field(default=0, alias="budgetSpentCents")
    budget_progress_bps: int = Field(default=0, alias="budgetProgressBps")
    approved_submission_count: int = Field(default=0, alias="approvedSubmissionCount")
    total_views: int = Field(default=0, alias="totalViews")
    paid_out_cents: int = Field(default=0, alias="paidOutCents")

    @field_validator(
        "budget_spent_cents",
        "budget_progress_bps",
        "approved_submission_count",
        "total_views",
        "paid_out_cents",
        mode="before",
    )
    @classmethod
    def _none_to_zero(cls, v: Any) -> Any:
        return 0 if v is None else v


class Campaign(_BaseSchema):
    id: str
    name: str
    organization_name: str = Field(default="", alias="organizationName")
    organization_profile_handle: str | None = Field(
        default=None, alias="organizationProfileHandle"
    )
    organization_verified: bool = Field(default=False, alias="organizationVerified")
    status: str = ""
    private: bool = False
    payout_type: str = Field(default="", alias="payoutType")
    budget_cents: int = Field(default=0, alias="budgetCents")
    primary_payout_cents: int = Field(default=0, alias="primaryPayoutCents")
    cpm_min_rate_cents: int | None = Field(default=None, alias="cpmMinRateCents")
    cpm_max_rate_cents: int | None = Field(default=None, alias="cpmMaxRateCents")
    platforms: list[str] = Field(default_factory=list)
    categories: list[Category | str] = Field(default_factory=list)
    requires_application: bool = Field(default=False, alias="requiresApplication")
    launch_date: str | None = Field(default=None, alias="launchDate")
    metrics: CampaignMetrics = Field(default_factory=CampaignMetrics)
    payouts: list[PayoutTier] = Field(default_factory=list)

    @field_validator("organization_name", "status", "payout_type", mode="before")
    @classmethod
    def _none_to_empty_str(cls, v: Any) -> Any:
        return "" if v is None else v

    @field_validator("organization_verified", "private", "requires_application", mode="before")
    @classmethod
    def _none_to_false(cls, v: Any) -> Any:
        return False if v is None else v

    @field_validator("budget_cents", "primary_payout_cents", mode="before")
    @classmethod
    def _none_to_zero(cls, v: Any) -> Any:
        return 0 if v is None else v

    @field_validator("platforms", "categories", "payouts", mode="before")
    @classmethod
    def _none_to_empty_list(cls, v: Any) -> Any:
        return [] if v is None else v

    @field_validator("metrics", mode="before")
    @classmethod
    def _none_to_empty_metrics(cls, v: Any) -> Any:
        return {} if v is None else v

    @property
    def public_url(self) -> str:
        if not self.id.strip():
            return ""
        return CAMPAIGN_PUBLIC_URL_TEMPLATE.format(campaign_id=quote(self.id.strip(), safe=""))

    @property
    def is_active(self) -> bool:
        return self.status.lower() == "active" and not self.private

    @property
    def remaining_budget_cents(self) -> int:
        return max(0, self.budget_cents - self.metrics.budget_spent_cents)

    def _scoped_tiers(self, platforms: AbstractSet[str] | None) -> list[PayoutTier]:
        if not platforms:
            return self.payouts
        matched = [t for t in self.payouts if t.platform.lower() in platforms]
        return matched if matched else self.payouts

    def rate_cents_for_platforms(
        self, platforms: AbstractSet[str] | None = None
    ) -> int | None:
        if platforms:
            matched = [t for t in self.payouts if t.platform.lower() in platforms]
            if matched:
                cpm_rates = [
                    t.rate_cents
                    for t in matched
                    if t.payout_type.lower() == "cpm"
                    and t.rate_cents is not None
                    and t.rate_cents > 0
                ]
                if cpm_rates:
                    return max(cpm_rates)
                if any(t.payout_type.lower() == "cpm" for t in matched):
                    if self.cpm_max_rate_cents is not None and self.cpm_max_rate_cents > 0:
                        return self.cpm_max_rate_cents
                    if self.payout_type.lower() == "cpm" and self.primary_payout_cents > 0:
                        return self.primary_payout_cents
                return None

        candidates: list[int] = []
        if self.cpm_max_rate_cents is not None and self.cpm_max_rate_cents > 0:
            candidates.append(self.cpm_max_rate_cents)
        for tier in self.payouts:
            if (
                tier.payout_type.lower() == "cpm"
                and tier.rate_cents is not None
                and tier.rate_cents > 0
            ):
                candidates.append(tier.rate_cents)
        if (
            not candidates
            and self.payout_type.lower() == "cpm"
            and self.primary_payout_cents > 0
        ):
            candidates.append(self.primary_payout_cents)
        return max(candidates) if candidates else None

    def min_payout_floor_for_platforms(
        self, platforms: AbstractSet[str] | None = None
    ) -> int | None:
        tiers = self._scoped_tiers(platforms)
        values = [
            tier.min_payout_cents
            for tier in tiers
            if tier.min_payout_cents is not None
        ]
        return min(values) if values else None

    def max_payout_for_platforms(
        self, platforms: AbstractSet[str] | None = None
    ) -> int | None:
        tiers = self._scoped_tiers(platforms)
        values = [
            tier.max_payout_cents
            for tier in tiers
            if tier.max_payout_cents is not None
        ]
        return max(values) if values else None

    def min_views_for_platforms(
        self, platforms: AbstractSet[str] | None = None
    ) -> int | None:
        tiers = self._scoped_tiers(platforms)
        fallback_rate = self.rate_cents_for_platforms(platforms)
        floors: list[int] = []
        for tier in tiers:
            if tier.payout_type.lower() != "cpm" or tier.min_payout_cents is None:
                continue
            rate = (
                tier.rate_cents
                if (tier.rate_cents is not None and tier.rate_cents > 0)
                else fallback_rate
            )
            if rate is not None and rate > 0 and tier.min_payout_cents >= 0:
                floors.append((1000 * tier.min_payout_cents + rate - 1) // rate)
        return min(floors) if floors else None

    @property
    def effective_rate_cents(self) -> int | None:
        return self.rate_cents_for_platforms(None)

    @property
    def max_payout_per_submission_cents(self) -> int | None:
        return self.max_payout_for_platforms(None)

    @property
    def min_payout_floor_cents(self) -> int | None:
        return self.min_payout_floor_for_platforms(None)

    @property
    def min_views_for_payout(self) -> int | None:
        return self.min_views_for_platforms(None)

    @property
    def category_names(self) -> list[str]:
        return [
            cat.name if isinstance(cat, Category) else str(cat)
            for cat in self.categories
        ]


class PaginationInfo(_BaseSchema):
    count: int = 0
    limit: int = 50
    cursor: str | None = None
    next_cursor: str | None = Field(default=None, alias="nextCursor")
    page_index: int = Field(default=0, alias="pageIndex")
    serving_id: str | None = Field(default=None, alias="servingId")

    @field_validator("count", "page_index", mode="before")
    @classmethod
    def _none_to_zero(cls, v: Any) -> Any:
        return 0 if v is None else v

    @field_validator("limit", mode="before")
    @classmethod
    def _none_to_default_limit(cls, v: Any) -> Any:
        return 50 if v is None else v


class DiscoverPage(_BaseSchema):
    success: bool
    data: list[Campaign] = Field(default_factory=list)
    pagination: PaginationInfo = Field(default_factory=PaginationInfo)
    error: Any = None

    @field_validator("data", mode="before")
    @classmethod
    def _none_to_empty_list(cls, v: Any) -> Any:
        return [] if v is None else v

    @field_validator("pagination", mode="before")
    @classmethod
    def _none_to_empty_pagination(cls, v: Any) -> Any:
        return {} if v is None else v
