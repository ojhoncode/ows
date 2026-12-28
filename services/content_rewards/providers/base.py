"""Base protocol and metadata for multi-provider Clipper campaign scrapers."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Protocol


@dataclass(frozen=True, slots=True)
class ProviderInfo:
    id: str
    label: str
    currency: str
    public_url_prefix: str
    description: str = ""

    def to_dict(self) -> dict[str, str]:
        return {
            "id": self.id,
            "label": self.label,
            "currency": self.currency,
            "publicUrlPrefix": self.public_url_prefix,
            "description": self.description,
        }


class CampaignProvider(Protocol):
    info: ProviderInfo

    async def list_campaigns_from_params(self, params: dict[str, Any]) -> dict[str, Any]:
        """Fetch, filter, and return normalized campaign response payload."""
        ...

    def export_csv_bytes(self, records: list[dict[str, Any]]) -> bytes:
        ...

    def export_json_bytes(self, records: list[dict[str, Any]]) -> bytes:
        ...
