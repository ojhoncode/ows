"""Registry of all Clipper campaign providers.

To add a new website scraper:
1. Create a provider adapter module under `services/content_rewards/providers/<name>.py`.
2. Register it in `build_default_registry()` below.
3. Add matching UI filter/column config in `static/js/contentrewards.js` (`PROVIDER_DEFS`).
"""

from __future__ import annotations

from collections import OrderedDict

from services.content_rewards.providers.ayoklip import AyoKlipProvider, AyoKlipService
from services.content_rewards.providers.base import CampaignProvider
from services.content_rewards.providers.clippo import ClippoProvider, ClippoService
from services.content_rewards.providers.konten import KontenProvider, KontenService
from services.content_rewards.providers.ternakklip import TernakKlipProvider, TernakKlipService
from services.content_rewards.providers.whop import WhopProvider
from services.content_rewards.service import ContentRewardsService


class ProviderRegistry:
    def __init__(self, providers: list[CampaignProvider] | None = None) -> None:
        self._providers: OrderedDict[str, CampaignProvider] = OrderedDict()
        for p in providers or []:
            self.register(p)

    def register(self, provider: CampaignProvider) -> None:
        self._providers[provider.info.id] = provider

    def get(self, provider_id: str) -> CampaignProvider | None:
        return self._providers.get((provider_id or "").strip().lower())

    def list_info(self) -> list[dict[str, str]]:
        return [p.info.to_dict() for p in self._providers.values()]


def build_default_registry(
    *,
    whop_service: ContentRewardsService | None = None,
    clippo_service: ClippoService | None = None,
    konten_service: KontenService | None = None,
    ternakklip_service: TernakKlipService | None = None,
    ayoklip_service: AyoKlipService | None = None,
) -> ProviderRegistry:
    return ProviderRegistry(
        [
            WhopProvider(service=whop_service),
            ClippoProvider(service=clippo_service),
            KontenProvider(service=konten_service),
            TernakKlipProvider(service=ternakklip_service),
            AyoKlipProvider(service=ayoklip_service),
        ]
    )
