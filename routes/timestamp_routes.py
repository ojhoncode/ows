# routes/timestamp_routes.py
"""
Timestamp & Geotag Photo module.
Provides reverse geocoding and map tile proxy for stamping location metadata onto photos.
"""

import logging
import time
from typing import Dict, Any, Optional
from urllib.parse import urljoin
import httpx
from fastapi import APIRouter, HTTPException, Query, Response

from src.url_security import validate_public_http_url

logger = logging.getLogger(__name__)

router = APIRouter(tags=["timestamp"])

# In-memory geocode cache: (round(lat, 4), round(lon, 4)) -> result dict
_geocode_cache: Dict[str, Dict[str, Any]] = {}
# Simple tile memory cache: (provider, z, x, y) -> bytes
_tile_cache: Dict[str, bytes] = {}
_MAX_TILE_CACHE = 500

USER_AGENT = "Odysseus-Timestamp/1.0 (https://github.com/thetechman749/odysseus)"


def setup_timestamp_routes() -> APIRouter:
    @router.get("/api/timestamp/reverse-geocode")
    async def reverse_geocode(
        lat: float = Query(..., description="Latitude"),
        lon: float = Query(..., description="Longitude")
    ):
        """
        Reverse geocodes coordinates to street, district, city, province using OSM Nominatim.
        """
        if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
            raise HTTPException(status_code=400, detail="Invalid coordinates")

        cache_key = f"{round(lat, 4)}:{round(lon, 4)}"
        if cache_key in _geocode_cache:
            return _geocode_cache[cache_key]

        url = "https://nominatim.openstreetmap.org/reverse"
        params = {
            "lat": lat,
            "lon": lon,
            "format": "jsonv2",
            "addressdetails": 1,
            "zoom": 18
        }

        try:
            async with httpx.AsyncClient(timeout=10.0, headers={"User-Agent": USER_AGENT}) as client:
                res = await client.get(url, params=params)
                if res.status_code != 200:
                    raise HTTPException(status_code=res.status_code, detail="Nominatim service unavailable")
                data = res.json()
        except httpx.RequestError as e:
            logger.warning(f"Reverse geocode network error: {e}")
            raise HTTPException(status_code=502, detail=f"Geocoding request failed: {e}")

        address = data.get("address", {})

        # Extract road / building
        road = (
            address.get("road")
            or address.get("pedestrian")
            or address.get("street")
            or address.get("building")
            or address.get("amenity")
            or ""
        )
        house_number = address.get("house_number", "").strip()
        if house_number and road:
            road = f"{house_number} {road}"

        # Suburb / village / neighbourhood
        suburb = (
            address.get("suburb")
            or address.get("village")
            or address.get("neighbourhood")
            or address.get("quarter")
            or ""
        )

        raw_city = (
            address.get("city")
            or address.get("town")
            or address.get("county")
            or address.get("regency")
            or address.get("municipality")
            or ""
        )
        raw_district = address.get("city_district") or address.get("subdistrict") or address.get("district") or ""
        state = address.get("state") or address.get("province") or ""

        # Special handling for DKI Jakarta where Nominatim sets city to 'Daerah Khusus Ibukota Jakarta'
        if "daerah khusus ibukota jakarta" in raw_city.lower() or "dki jakarta" in raw_city.lower() or "jakarta" in raw_city.lower():
            state = "DKI Jakarta"
            city = raw_district if raw_district else "Jakarta"
            if city and not city.lower().startswith("kota") and not city.lower().startswith("kabupaten"):
                city = f"Kota {city}"
            district = suburb or address.get("subdistrict") or address.get("quarter") or ""
        else:
            district = raw_district or suburb
            city = raw_city

        if district and not district.lower().startswith("kecamatan"):
            district_display = f"Kecamatan {district}"
        else:
            district_display = district

        if city and not (city.lower().startswith("kota") or city.lower().startswith("kabupaten") or city.lower().startswith("daerah")):
            if address.get("county") or address.get("regency"):
                city = f"Kabupaten {city}"
            else:
                city = f"Kota {city}"

        country = address.get("country") or ""

        result = {
            "lat": lat,
            "lon": lon,
            "road": road,
            "district": district_display,
            "city": city,
            "state": state,
            "country": country,
            "display_name": data.get("display_name", "")
        }

        if len(_geocode_cache) > 200:
            _geocode_cache.clear()
        _geocode_cache[cache_key] = result
        return result

    @router.get("/api/timestamp/tile")
    async def get_map_tile(
        provider: str = Query("google", pattern="^(google|satellite|osm)$"),
        z: int = Query(..., ge=0, le=19),
        x: int = Query(..., ge=0),
        y: int = Query(..., ge=0),
        scale: int = Query(2, ge=1, le=2)
    ):
        """
        Proxies map tile requests to prevent canvas tainting (CORS) when exporting photos.
        """
        cache_key = f"{provider}:{z}:{x}:{y}:{scale}"
        if cache_key in _tile_cache:
            content_type = "image/png" if provider == "osm" else "image/jpeg"
            return Response(content=_tile_cache[cache_key], media_type=content_type, headers={"Cache-Control": "public, max-age=86400"})

        if provider == "google":
            # Google Hybrid (satellite + road labels in Indonesian, Retina 512px)
            tile_url = f"https://mt1.google.com/vt/lyrs=y&scale={scale}&hl=id&x={x}&y={y}&z={z}"
            media_type = "image/jpeg"
        elif provider == "satellite":
            # ESRI World Imagery (Satellite)
            tile_url = f"https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
            media_type = "image/jpeg"
        else:
            # OpenStreetMap (Streets)
            tile_url = f"https://tile.openstreetmap.org/{z}/{x}/{y}.png"
            media_type = "image/png"

        try:
            async with httpx.AsyncClient(timeout=8.0, headers={"User-Agent": USER_AGENT}) as client:
                res = await client.get(tile_url)
                if res.status_code != 200:
                    raise HTTPException(status_code=res.status_code, detail="Tile fetch failed")
                tile_bytes = res.content
        except httpx.RequestError as e:
            logger.warning(f"Tile proxy network error for {tile_url}: {e}")
            raise HTTPException(status_code=502, detail="Failed to fetch tile")

        if len(_tile_cache) >= _MAX_TILE_CACHE:
            # Clear oldest half
            keys_to_remove = list(_tile_cache.keys())[:100]
            for k in keys_to_remove:
                _tile_cache.pop(k, None)

        _tile_cache[cache_key] = tile_bytes
        return Response(
            content=tile_bytes,
            media_type=media_type,
            headers={
                "Cache-Control": "public, max-age=86400",
                "Access-Control-Allow-Origin": "*"
            }
        )

    @router.get("/api/timestamp/proxy-image")
    async def proxy_image(url: str = Query(..., description="External image URL")):
        """
        Proxies external logo/images with CORS headers to avoid canvas tainting during export.
        """
        try:
            current_url = validate_public_http_url(url.strip())
        except ValueError:
            raise HTTPException(status_code=403, detail="URL tidak diizinkan (SSRF protection)")

        try:
            async with httpx.AsyncClient(timeout=10.0, follow_redirects=False, headers={"User-Agent": USER_AGENT}) as client:
                res = None
                for _ in range(4):
                    res = await client.get(current_url)
                    if res.status_code in (301, 302, 303, 307, 308):
                        loc = res.headers.get("location")
                        if not loc:
                            break
                        next_url = urljoin(current_url, loc)
                        try:
                            current_url = validate_public_http_url(next_url)
                        except ValueError:
                            raise HTTPException(status_code=403, detail="Redirect URL tidak diizinkan (SSRF protection)")
                        continue
                    break
                if res is None or res.status_code != 200:
                    raise HTTPException(status_code=res.status_code if res is not None else 502, detail="Failed to fetch image")

                content_type = res.headers.get("Content-Type", "image/png").split(";")[0].strip()
                if not content_type.startswith("image/"):
                    content_type = "image/png"

                return Response(
                    content=res.content,
                    media_type=content_type,
                    headers={
                        "Cache-Control": "public, max-age=86400",
                        "Access-Control-Allow-Origin": "*"
                    }
                )
        except httpx.RequestError as e:
            logger.warning(f"Image proxy error for {current_url}: {e}")
            raise HTTPException(status_code=502, detail="Failed to reach external image URL")

    @router.get("/api/timestamp/ip-location")
    async def get_ip_location():
        """
        Fallback geolocation via IP lookup when client GPS is unavailable or blocked.
        """
        services = [
            ("https://ipwho.is/", "latitude", "longitude", "city", "region"),
            ("http://ip-api.com/json/", "lat", "lon", "city", "regionName"),
        ]
        for url, lat_key, lon_key, city_key, reg_key in services:
            try:
                async with httpx.AsyncClient(timeout=4.0, headers={"User-Agent": USER_AGENT}) as client:
                    res = await client.get(url)
                    if res.status_code == 200:
                        data = res.json()
                        lat = data.get(lat_key)
                        lon = data.get(lon_key)
                        if lat is not None and lon is not None:
                            return {
                                "lat": float(lat),
                                "lon": float(lon),
                                "city": data.get(city_key, "") or "",
                                "state": data.get(reg_key, "") or "",
                                "country": data.get("country", "") or ""
                            }
            except Exception as e:
                logger.debug(f"IP location service error ({url}): {e}")
                continue

        raise HTTPException(status_code=502, detail="Unable to retrieve IP location")

    return router
