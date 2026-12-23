from __future__ import annotations

import asyncio
import math
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from types import TracebackType

import httpx
from pydantic import ValidationError

from services.content_rewards.models import Campaign, DiscoverPage

DEFAULT_BASE_URL = "https://contentrewards.com/api/campaign"
DEFAULT_DISCOVER_PATH = "/campaigns/discover"
_RETRYABLE_STATUS_CODES = frozenset({429, 500, 502, 503, 504})
_MAX_RETRY_AFTER_S = 15.0


def _default_headers() -> dict[str, str]:
    return {
        "Accept": "application/json",
        "x-cr-app": "creators",
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        ),
    }


@dataclass(frozen=True, slots=True)
class ScraperConfig:
    base_url: str = DEFAULT_BASE_URL
    discover_path: str = DEFAULT_DISCOVER_PATH
    page_limit: int = 50
    max_pages: int = 5
    timeout_s: float = 15.0
    request_delay_s: float = 0.25
    max_retries: int = 2
    backoff_base_s: float = 0.5
    headers: dict[str, str] = field(default_factory=_default_headers)

    def __post_init__(self) -> None:
        if not 1 <= self.page_limit <= 100:
            raise ValueError("page_limit must be between 1 and 100")
        if not 1 <= self.max_pages <= 10:
            raise ValueError("max_pages must be between 1 and 10")
        if not math.isfinite(self.timeout_s) or self.timeout_s <= 0:
            raise ValueError("timeout_s must be finite and > 0")
        if not math.isfinite(self.request_delay_s) or self.request_delay_s < 0:
            raise ValueError("request_delay_s must be finite and >= 0")
        if self.max_retries < 0:
            raise ValueError("max_retries must be >= 0")
        if not math.isfinite(self.backoff_base_s) or self.backoff_base_s < 0:
            raise ValueError("backoff_base_s must be finite and >= 0")

    @property
    def discover_url(self) -> str:
        return f"{self.base_url.rstrip('/')}/{self.discover_path.lstrip('/')}"


class ScraperError(RuntimeError):
    """Raised when the Discover API cannot be fetched or parsed reliably."""


class AsyncDiscoverClient:
    """Async HTTP client for Whop Content Rewards' public Discover API."""

    def __init__(
        self,
        config: ScraperConfig | None = None,
        http_client: httpx.AsyncClient | None = None,
        sleep_fn: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self.config = config or ScraperConfig()
        self._owns_client = http_client is None
        self._client = http_client or httpx.AsyncClient(
            headers=dict(self.config.headers),
            timeout=self.config.timeout_s,
            follow_redirects=True,
        )
        self._sleep = sleep_fn

    async def __aenter__(self) -> AsyncDiscoverClient:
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
            if retry_after is not None:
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
                        delta = (dt - datetime.now(timezone.utc)).total_seconds()
                        return min(_MAX_RETRY_AFTER_S, max(0.0, delta))
                    except (TypeError, ValueError):
                        pass
        return self.config.backoff_base_s * (2**attempt)

    async def fetch_page(
        self,
        *,
        cursor: str | None = None,
        limit: int | None = None,
        sort_by: str | None = None,
    ) -> DiscoverPage:
        effective_limit = limit if limit is not None else self.config.page_limit
        if not 1 <= effective_limit <= 100:
            raise ValueError("limit must be between 1 and 100")

        params: dict[str, str | int] = {"limit": effective_limit}
        if cursor:
            params["cursor"] = cursor
        if sort_by:
            params["sortBy"] = sort_by

        last_error = "Unknown error"
        for attempt in range(self.config.max_retries + 1):
            try:
                response = await self._client.get(
                    self.config.discover_url,
                    params=params,
                    headers=self.config.headers,
                )
            except httpx.TransportError as exc:
                last_error = f"Network error: {exc}"
                if attempt < self.config.max_retries:
                    await self._sleep(self._compute_retry_delay(attempt, None))
                    continue
                raise ScraperError(
                    f"Request failed after {self.config.max_retries + 1} attempts: {last_error}"
                ) from exc
            except httpx.HTTPError as exc:
                raise ScraperError(f"HTTP client error: {exc}") from exc

            if response.status_code in _RETRYABLE_STATUS_CODES:
                last_error = f"HTTP {response.status_code}"
                if attempt < self.config.max_retries:
                    await self._sleep(self._compute_retry_delay(attempt, response))
                    continue
                raise ScraperError(
                    f"Discover API returned {response.status_code} after "
                    f"{self.config.max_retries + 1} attempts"
                )

            if response.status_code >= 400:
                snippet = response.text[:200].strip()
                raise ScraperError(
                    f"Discover API returned HTTP {response.status_code}: {snippet}"
                )

            try:
                payload = response.json()
            except ValueError as exc:
                snippet = response.text[:200].strip()
                raise ScraperError(
                    f"Invalid JSON from Discover API (HTTP {response.status_code}): {snippet}"
                ) from exc

            try:
                page = DiscoverPage.model_validate(payload)
            except ValidationError as exc:
                raise ScraperError(f"Unexpected Discover API schema: {exc}") from exc

            if not page.success:
                raise ScraperError(f"Discover API returned success=false: {page.error}")

            return page

        raise ScraperError(last_error)

    async def fetch_all(
        self,
        *,
        sort_by: str | None = None,
        limit: int | None = None,
        max_pages: int | None = None,
    ) -> list[Campaign]:
        effective_max_pages = max_pages if max_pages is not None else self.config.max_pages
        if not 1 <= effective_max_pages <= 10:
            raise ValueError("max_pages must be between 1 and 10")

        campaigns: list[Campaign] = []
        seen_ids: set[str] = set()
        seen_cursors: set[str] = set()
        cursor: str | None = None

        for page_num in range(effective_max_pages):
            if page_num > 0 and self.config.request_delay_s > 0:
                await self._sleep(self.config.request_delay_s)

            page = await self.fetch_page(cursor=cursor, limit=limit, sort_by=sort_by)

            new_count = 0
            for item in page.data:
                if item.id not in seen_ids:
                    seen_ids.add(item.id)
                    campaigns.append(item)
                    new_count += 1

            next_cursor = page.pagination.next_cursor
            if not next_cursor or next_cursor in seen_cursors:
                break
            if page_num > 0 and new_count == 0:
                break

            seen_cursors.add(next_cursor)
            cursor = next_cursor

        return campaigns
