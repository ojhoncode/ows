import time
import asyncio
import logging
import httpx
from fastapi import APIRouter, HTTPException, Request
from src.auth_helpers import get_current_user
from routes.prefs_routes import _load_for_user, _save_for_user

logger = logging.getLogger(__name__)

_STOCK_CACHE = {
    "timestamp": 0.0,
    "symbols_key": "",
    "data": None
}
_CACHE_TTL_SECONDS = 30.0  # 30 seconds cache for live quotes

# Known names for top Indonesian stocks for fast reliable display
_INDONESIA_STOCK_NAMES = {
    "BBCA": "Bank Central Asia Tbk",
    "BBRI": "Bank Rakyat Indonesia Tbk",
    "BMRI": "Bank Mandiri (Persero) Tbk",
    "TLKM": "Telkom Indonesia Tbk",
    "ASII": "Astra International Tbk",
    "BBNI": "Bank Negara Indonesia Tbk",
    "GOTO": "GoTo Gojek Tokopedia Tbk",
    "ADRO": "Adaro Energy Indonesia Tbk",
    "UNVR": "Unilever Indonesia Tbk",
    "ICBP": "Indofood CBP Sukses Makmur Tbk",
    "INDF": "Indofood Sukses Makmur Tbk",
    "KLBF": "Kalbe Farma Tbk",
    "BRIS": "Bank Syariah Indonesia Tbk",
    "AMMN": "Amman Mineral Internasional Tbk",
    "BREN": "Barito Renewables Energy Tbk",
    "TPIA": "Chandra Asri Pacific Tbk",
    "PGAS": "Perusahaan Gas Negara Tbk",
    "ANTM": "Aneka Tambang Tbk",
    "PTBA": "Bukit Asam Tbk",
    "MEDC": "Medco Energi Internasional Tbk",
    "MDKA": "Merdeka Copper Gold Tbk",
    "INCO": "Vale Indonesia Tbk",
    "CPIN": "Charoen Pokphand Indonesia Tbk",
    "INKP": "Indah Kiat Pulp & Paper Tbk",
    "SMGR": "Semen Indonesia Tbk",
    "UNTR": "United Tractors Tbk",
}


def _normalize_symbol(code: str) -> str:
    """Normalize stock code: e.g. BBCA -> BBCA.JK, ^JKSE stays ^JKSE"""
    code = code.strip().upper()
    if not code:
        return ""
    if code.startswith("^"):
        return code
    if "." in code:
        return code
    # If 4 uppercase letters, assume Indonesia Stock Exchange (IDX)
    return f"{code}.JK"


async def _fetch_yahoo_chart(client: httpx.AsyncClient, symbol: str) -> dict | None:
    """Fetch intraday chart and quote metadata from Yahoo Finance v8 chart API."""
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?interval=15m&range=1d"
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept": "application/json",
    }
    try:
        r = await client.get(url, headers=headers)
        if r.status_code == 200:
            data = r.json()
            res_list = data.get("chart", {}).get("result")
            if res_list and len(res_list) > 0:
                result = res_list[0]
                meta = result.get("meta", {})
                price = meta.get("regularMarketPrice")
                prev_close = meta.get("chartPreviousClose") or meta.get("previousClose")

                if price is not None:
                    change = (price - prev_close) if prev_close else 0.0
                    change_pct = (change / prev_close * 100.0) if prev_close else 0.0
                    
                    # Sparkline close points
                    closes = []
                    indicators = result.get("indicators", {}).get("quote", [{}])[0]
                    raw_closes = indicators.get("close", [])
                    if raw_closes:
                        closes = [round(float(c), 2) for c in raw_closes if c is not None]

                    return {
                        "symbol": symbol,
                        "price": float(price),
                        "prev_close": float(prev_close) if prev_close else float(price),
                        "change": round(float(change), 2),
                        "change_percent": round(float(change_pct), 2),
                        "currency": meta.get("currency", "IDR"),
                        "shortName": meta.get("shortName") or meta.get("instrumentType") or symbol,
                        "sparkline": closes[-12:] if closes else [],
                        "market_state": meta.get("marketState", "REGULAR"),
                    }
    except Exception as e:
        logger.warning("Error fetching stock quote for %s: %s", symbol, e)
    return None


def setup_stock_routes():
    router = APIRouter()

    @router.get("/api/stocks/watchlist")
    async def get_stock_watchlist(request: Request):
        """Get monitored stocks list for current user."""
        user = get_current_user(request)
        prefs = _load_for_user(user)
        stocks = prefs.get("monitored_stocks")
        if not isinstance(stocks, list) or len(stocks) == 0:
            stocks = ["BBCA", "BBRI", "TLKM", "BMRI", "ASII"]
        return {"stocks": [str(s).strip().upper() for s in stocks if str(s).strip()]}

    @router.put("/api/stocks/watchlist")
    async def update_stock_watchlist(request: Request, body: dict):
        """Update monitored stocks list for current user."""
        user = get_current_user(request)
        stocks = body.get("stocks", [])
        if not isinstance(stocks, list):
            raise HTTPException(status_code=400, detail="stocks harus berupa list/array kode saham")
        clean_stocks = []
        for s in stocks:
            clean = str(s).strip().upper().split(".")[0]
            if clean and clean not in clean_stocks:
                clean_stocks.append(clean)
        global _STOCK_CACHE
        prefs = _load_for_user(user)
        prefs["monitored_stocks"] = clean_stocks
        _save_for_user(user, prefs)
        _STOCK_CACHE["timestamp"] = 0.0
        return {"stocks": clean_stocks}

    @router.get("/api/stocks/overview")
    async def get_stocks_overview(request: Request, symbols: str = "", refresh: bool = False):
        """Get IHSG index, USD/IDR currency exchange rate, and a list of monitored stocks."""
        global _STOCK_CACHE
        if not symbols.strip():
            user = get_current_user(request)
            prefs = _load_for_user(user)
            saved = prefs.get("monitored_stocks")
            if isinstance(saved, list) and len(saved) > 0:
                symbols = ",".join(saved)
            else:
                symbols = "BBCA,BBRI,TLKM,BMRI,ASII"

        raw_symbols = [s.strip().upper() for s in symbols.split(",") if s.strip()]
        symbols_key = ",".join(sorted(raw_symbols))
        now = time.time()

        if not refresh and (now - _STOCK_CACHE["timestamp"] < _CACHE_TTL_SECONDS and 
            _STOCK_CACHE["symbols_key"] == symbols_key and 
            _STOCK_CACHE["data"] is not None):
            return _STOCK_CACHE["data"]

        # Prepare symbols to query: IHSG (^JKSE) + USD/IDR (USDIDR=X) + user stocks
        ihsg_symbol = "^JKSE"
        usd_symbol = "USDIDR=X"
        stock_sym_map = {}
        for s in raw_symbols:
            norm = _normalize_symbol(s)
            clean_code = s.split(".")[0].upper()
            stock_sym_map[norm] = clean_code

        all_symbols = [ihsg_symbol, usd_symbol] + list(stock_sym_map.keys())

        async with httpx.AsyncClient(timeout=6.0) as client:
            tasks = [_fetch_yahoo_chart(client, sym) for sym in all_symbols]
            results = await asyncio.gather(*tasks, return_exceptions=True)

        ihsg_data = None
        usd_idr_data = None
        stocks_list = []

        # Process IHSG
        ihsg_res = results[0] if len(results) > 0 else None
        if isinstance(ihsg_res, dict) and ihsg_res:
            ihsg_data = {
                "symbol": "^JKSE",
                "name": "IHSG (Indeks Harga Saham Gabungan)",
                "price": ihsg_res["price"],
                "prev_close": ihsg_res["prev_close"],
                "change": ihsg_res["change"],
                "change_percent": ihsg_res["change_percent"],
                "sparkline": ihsg_res.get("sparkline", []),
                "currency": "IDR",
            }
        else:
            # Fallback if Yahoo temporarily unavailable
            ihsg_data = {
                "symbol": "^JKSE",
                "name": "IHSG (Indeks Harga Saham Gabungan)",
                "price": 7250.0,
                "prev_close": 7250.0,
                "change": 0.0,
                "change_percent": 0.0,
                "sparkline": [],
                "currency": "IDR",
                "fallback": True,
            }

        # Process USD/IDR
        usd_res = results[1] if len(results) > 1 else None
        if isinstance(usd_res, dict) and usd_res:
            usd_idr_data = {
                "symbol": "USDIDR=X",
                "name": "USD / IDR (Kurs Dolar)",
                "price": usd_res["price"],
                "prev_close": usd_res["prev_close"],
                "change": usd_res["change"],
                "change_percent": usd_res["change_percent"],
                "sparkline": usd_res.get("sparkline", []),
                "currency": "IDR",
            }
        else:
            usd_idr_data = {
                "symbol": "USDIDR=X",
                "name": "USD / IDR (Kurs Dolar)",
                "price": 16000.0,
                "prev_close": 16000.0,
                "change": 0.0,
                "change_percent": 0.0,
                "sparkline": [],
                "currency": "IDR",
                "fallback": True,
            }

        # Process user stocks
        for i, norm_sym in enumerate(stock_sym_map.keys(), start=2):
            res = results[i] if i < len(results) else None
            clean_code = stock_sym_map[norm_sym]
            name = _INDONESIA_STOCK_NAMES.get(clean_code, clean_code)

            if isinstance(res, dict) and res:
                # Use name from map or shortName
                display_name = _INDONESIA_STOCK_NAMES.get(clean_code) or res.get("shortName") or clean_code
                stocks_list.append({
                    "code": clean_code,
                    "symbol": norm_sym,
                    "name": display_name,
                    "price": res["price"],
                    "prev_close": res["prev_close"],
                    "change": res["change"],
                    "change_percent": res["change_percent"],
                    "currency": res.get("currency", "IDR"),
                    "sparkline": res.get("sparkline", []),
                })
            else:
                # Stock not found or offline
                stocks_list.append({
                    "code": clean_code,
                    "symbol": norm_sym,
                    "name": name,
                    "price": 0.0,
                    "prev_close": 0.0,
                    "change": 0.0,
                    "change_percent": 0.0,
                    "currency": "IDR",
                    "error": "Data belum tersedia",
                })

        output = {
            "ihsg": ihsg_data,
            "usd_idr": usd_idr_data,
            "stocks": stocks_list,
            "updated_at": int(now),
        }

        _STOCK_CACHE = {
            "timestamp": now,
            "symbols_key": symbols_key,
            "data": output,
        }
        return output

    @router.get("/api/stocks/quote/{code}")
    async def get_single_stock_quote(code: str):
        """Fetch quote for a single stock code to validate when adding."""
        clean_code = code.strip().upper()
        if not clean_code:
            raise HTTPException(status_code=400, detail="Kode saham tidak boleh kosong")

        norm = _normalize_symbol(clean_code)
        clean_key = clean_code.split(".")[0]

        async with httpx.AsyncClient(timeout=6.0) as client:
            res = await _fetch_yahoo_chart(client, norm)
            if not res and not norm.endswith(".JK"):
                # Try with .JK if not tried
                norm_jk = f"{norm}.JK"
                res = await _fetch_yahoo_chart(client, norm_jk)
                if res:
                    norm = norm_jk

        if not res or res.get("price") is None:
            raise HTTPException(
                status_code=404, 
                detail=f"Kode saham '{clean_code}' tidak ditemukan atau belum aktif di bursa"
            )

        display_name = _INDONESIA_STOCK_NAMES.get(clean_key) or res.get("shortName") or clean_key
        return {
            "code": clean_key,
            "symbol": norm,
            "name": display_name,
            "price": res["price"],
            "prev_close": res["prev_close"],
            "change": res["change"],
            "change_percent": res["change_percent"],
            "currency": res.get("currency", "IDR"),
            "sparkline": res.get("sparkline", []),
        }

    return router
