import time
import logging
import httpx
from fastapi import APIRouter

logger = logging.getLogger(__name__)

_CURRENCY_CACHE = {
    "timestamp": 0.0,
    "data": None
}
_CACHE_TTL_SECONDS = 900.0  # 15 minutes cache

_FALLBACK_RATES = {
    "IDR": 16250.0,
    "EUR": 0.92,
    "GBP": 0.79,
    "JPY": 155.0,
    "SGD": 1.34,
    "CNY": 7.24,
    "AUD": 1.52,
    "MYR": 4.70,
    "THB": 36.5,
    "KRW": 1380.0,
}

_CURRENCY_META = [
    {"pair": "USD/IDR", "code": "IDR", "flag": "🇮🇩", "name": "Rupiah Indonesia", "is_idr": True, "direct_usd": True},
    {"pair": "EUR/USD", "code": "EUR", "flag": "🇪🇺", "name": "Euro", "is_idr": False, "direct_usd": False},
    {"pair": "GBP/USD", "code": "GBP", "flag": "🇬🇧", "name": "Poundsterling UK", "is_idr": False, "direct_usd": False},
    {"pair": "USD/JPY", "code": "JPY", "flag": "🇯🇵", "name": "Yen Jepang", "is_idr": False, "direct_usd": True},
    {"pair": "USD/SGD", "code": "SGD", "flag": "🇸🇬", "name": "Dolar Singapura", "is_idr": False, "direct_usd": True},
    {"pair": "USD/CNY", "code": "CNY", "flag": "🇨🇳", "name": "Yuan Tiongkok", "is_idr": False, "direct_usd": True},
    {"pair": "AUD/USD", "code": "AUD", "flag": "🇦🇺", "name": "Dolar Australia", "is_idr": False, "direct_usd": False},
    {"pair": "USD/MYR", "code": "MYR", "flag": "🇲🇾", "name": "Ringgit Malaysia", "is_idr": False, "direct_usd": True},
    {"pair": "USD/THB", "code": "THB", "flag": "🇹🇭", "name": "Baht Thailand", "is_idr": False, "direct_usd": True},
    {"pair": "USD/KRW", "code": "KRW", "flag": "🇰🇷", "name": "Won Korea Selatan", "is_idr": False, "direct_usd": True},
]


def _build_currency_list(rates: dict) -> list:
    results = []
    for item in _CURRENCY_META:
        code = item["code"]
        raw_rate = rates.get(code)
        if raw_rate is None or raw_rate <= 0:
            raw_rate = _FALLBACK_RATES.get(code, 1.0)

        # For USD/XXX, rate is raw_rate (e.g. 1 USD = 16250 IDR)
        # For XXX/USD, rate is 1 / raw_rate (e.g. 1 EUR = 1.08 USD)
        if item["direct_usd"]:
            rate = float(raw_rate)
        else:
            rate = float(1.0 / raw_rate)

        results.append({
            "pair": item["pair"],
            "name": item["name"],
            "flag": item["flag"],
            "rate": rate,
            "is_idr": item["is_idr"],
        })
    return results


def setup_forex_routes() -> APIRouter:
    router = APIRouter(prefix="/api/currencies", tags=["currencies"])

    @router.get("")
    @router.get("/")
    async def get_currencies():
        """Fetch forex exchange rates for currency converter without yfinance dependency."""
        now = time.time()
        if _CURRENCY_CACHE["data"] and (now - _CURRENCY_CACHE["timestamp"] < _CACHE_TTL_SECONDS):
            return {"success": True, "currencies": _CURRENCY_CACHE["data"]}

        rates = None
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                res = await client.get("https://open.er-api.com/v6/latest/USD")
                if res.status_code == 200:
                    payload = res.json()
                    if payload.get("result") == "success" and "rates" in payload:
                        rates = payload["rates"]
        except Exception as e:
            logger.warning("Failed to fetch live forex rates from open.er-api.com: %s", e)

        if not rates:
            if _CURRENCY_CACHE["data"]:
                return {"success": True, "currencies": _CURRENCY_CACHE["data"]}
            rates = _FALLBACK_RATES

        currencies = _build_currency_list(rates)
        _CURRENCY_CACHE["timestamp"] = now
        _CURRENCY_CACHE["data"] = currencies
        return {"success": True, "currencies": currencies}

    return router
