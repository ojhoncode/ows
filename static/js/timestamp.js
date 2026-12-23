// ==========================================================================
// static/js/timestamp.js — Timestamp & Geotag Photo module
// Odysseus / OWS
// ==========================================================================

import * as Modals from './modalManager.js';
import { makeWindowDraggable } from './windowDrag.js';
import uiModule from './ui.js';

let _open = false;
let _currentImage = null; // HTMLImageElement
let _imageFile = null;
let _customLogoImg = null;
let _customLogoUrl = '';
let _isRendering = false;
let _pendingRender = false;
let _cachedMapCanvas = null;
let _cachedMapKey = '';

// Default state with blank inputs by default
const _state = {
  lat: '',
  lon: '',
  dateStr: '',
  road: '',
  district: '',
  city: '',
  state: '',
  provider: 'google', // Always Google Satelit (Hybrid)
  zoom: 16,
  mapRatio: 22, // % of photo width
  mapOpacity: 88, // % opacity (slightly transparent)
  showLogo: true,
  logoSource: 'upload', // 'upload' | 'url'
  logoScale: 100, // % scale (50% - 150%)
  showMap: true,
  showText: true,
  dateFormat: 'MMM DD, YYYY HH:mm:ss',
  aspectRatio: 'original', // 'original' | '4:3' | '16:9' | '3:4' | '9:16' | '1:1'
  photoZoom: 100, // 100% to 300%
  panX: 0,
  panY: 0,
  fontScale: 100, // 70% to 160%
  bottomMargin: 35 // 15px to 90px (default 35px)
};

// ── Icons ─────────────────────────────────────────────────────────────────
const ICONS = {
  camera: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>`,
  mapPin: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>`,
  upload: `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>`,
  download: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
  copy: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
  refresh: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>`,
  crosshair: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="22" y1="12" x2="18" y2="12"/><line x1="6" y1="12" x2="2" y2="12"/><line x1="12" y1="6" x2="12" y2="2"/><line x1="12" y1="22" x2="12" y2="18"/></svg>`,
  image: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`,
  link: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`,
  trash: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`,
  layers: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>`
};

// ── Logo Management (Upload & Link Only) ───────────────────────────────────
function _getActiveLogo() {
  return _customLogoImg;
}

function _handleLogoUploadFile(file) {
  if (!file || !file.type.startsWith('image/')) {
    if (uiModule && uiModule.showToast) uiModule.showToast('Pilih file gambar logo (PNG, JPG, SVG, WebP)');
    return;
  }
  const reader = new FileReader();
  reader.onload = (e) => {
    const img = new Image();
    img.onload = () => {
      _customLogoImg = img;
      _customLogoUrl = e.target.result;
      _state.logoSource = 'upload';
      _updateLogoUI();
      _renderComposite();
      if (uiModule && uiModule.showToast) uiModule.showToast('Logo berhasil diunggah!');
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

async function _handleLogoUrlInput(url) {
  const trimmed = (url || '').trim();
  if (!trimmed) {
    if (uiModule && uiModule.showToast) uiModule.showToast('Masukkan link URL gambar logo');
    return;
  }
  if (!/^https?:\/\//i.test(trimmed)) {
    if (uiModule && uiModule.showToast) uiModule.showToast('URL harus diawali dengan http:// atau https://');
    return;
  }

  if (uiModule && uiModule.showToast) uiModule.showToast('Memuat logo dari URL...');

  const tryLoad = (srcUrl) => {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject();
      img.src = srcUrl;
    });
  };

  try {
    // Primary: load via CORS image proxy to avoid canvas tainting
    const proxyUrl = `/api/timestamp/proxy-image?url=${encodeURIComponent(trimmed)}`;
    const loadedImg = await tryLoad(proxyUrl);
    _customLogoImg = loadedImg;
    _customLogoUrl = trimmed;
    _state.logoSource = 'url';
    _updateLogoUI();
    _renderComposite();
    if (uiModule && uiModule.showToast) uiModule.showToast('Logo dari link URL berhasil diterapkan!');
  } catch (err) {
    // Fallback: direct load
    try {
      const loadedImg = await tryLoad(trimmed);
      _customLogoImg = loadedImg;
      _customLogoUrl = trimmed;
      _state.logoSource = 'url';
      _updateLogoUI();
      _renderComposite();
      if (uiModule && uiModule.showToast) uiModule.showToast('Logo dari link URL berhasil diterapkan!');
    } catch (err2) {
      if (uiModule && uiModule.showToast) uiModule.showToast('Gagal memuat gambar dari URL tersebut.');
    }
  }
}

function _clearLogo() {
  _customLogoImg = null;
  _customLogoUrl = '';
  _updateLogoUI();
  _renderComposite();
  if (uiModule && uiModule.showToast) uiModule.showToast('Logo berhasil dihapus');
}

// ── Format Helper ─────────────────────────────────────────────────────────
function _formatDateNow(date = new Date(), fmt = _state.dateFormat) {
  const monthsEn = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthsId = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

  const yyyy = date.getFullYear();
  const m = date.getMonth();
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');

  if (fmt === 'id') {
    return `${dd} ${monthsId[m]} ${yyyy} ${hh}:${mm}:${ss}`;
  } else if (fmt === 'iso') {
    return `${yyyy}-${String(m + 1).padStart(2, '0')}-${dd} ${hh}:${mm}:${ss}`;
  }
  // Default: Oct 27, 2026 09:44:16
  return `${monthsEn[m]} ${dd}, ${yyyy} ${hh}:${mm}:${ss}`;
}

function _formatCardinalCoords(lat, lon) {
  if (lat == null || lon == null || lat === '' || lon === '' || isNaN(lat) || isNaN(lon)) return '';
  const latNum = Number(lat);
  const lonNum = Number(lon);
  const latAbs = Math.abs(latNum).toFixed(8);
  const latCard = latNum < 0 ? 'S' : 'N';
  const lonAbs = Math.abs(lonNum).toFixed(8);
  const lonCard = lonNum < 0 ? 'W' : 'E';
  return `${latAbs}${latCard} ${lonAbs}${lonCard}`;
}

// ── EXIF Parser (Client-side zero dependency) ─────────────────────────────
async function _extractExif(file) {
  try {
    const buffer = await file.slice(0, 131072).arrayBuffer(); // Read first 128KB
    const view = new DataView(buffer);
    if (view.getUint16(0, false) !== 0xFFD8) return null; // Not JPEG

    let offset = 2;
    const length = view.byteLength;
    while (offset < length) {
      if (view.getUint8(offset) !== 0xFF) break;
      const marker = view.getUint8(offset + 1);
      if (marker === 0xE1) { // APP1 Exif marker
        return _parseExifData(view, offset + 4);
      }
      offset += 2 + view.getUint16(offset + 2, false);
    }
  } catch (err) {
    console.debug('EXIF parse error:', err);
  }
  return null;
}

function _parseExifData(view, start) {
  // Check "Exif\0\0"
  if (view.getUint32(start, false) !== 0x45786966) return null;
  const tiffOffset = start + 6;
  const littleEndian = view.getUint16(tiffOffset, false) === 0x4949;

  const firstIFDOffset = view.getUint32(tiffOffset + 4, littleEndian);
  if (firstIFDOffset < 8) return null;

  let gpsOffset = 0;
  let exifSubIFDOffset = 0;

  function readTags(offset) {
    const count = view.getUint16(tiffOffset + offset, littleEndian);
    for (let i = 0; i < count; i++) {
      const entry = tiffOffset + offset + 2 + i * 12;
      const tag = view.getUint16(entry, littleEndian);
      const valOffset = view.getUint32(entry + 8, littleEndian);
      if (tag === 0x8825) gpsOffset = valOffset;
      if (tag === 0x8769) exifSubIFDOffset = valOffset;
    }
  }

  readTags(firstIFDOffset);

  let dateResult = null;
  if (exifSubIFDOffset) {
    const count = view.getUint16(tiffOffset + exifSubIFDOffset, littleEndian);
    for (let i = 0; i < count; i++) {
      const entry = tiffOffset + exifSubIFDOffset + 2 + i * 12;
      const tag = view.getUint16(entry, littleEndian);
      if (tag === 0x9003 || tag === 0x9004) { // DateTimeOriginal / DateTimeDigitized
        const valOffset = view.getUint32(entry + 8, littleEndian);
        let s = '';
        for (let j = 0; j < 19; j++) s += String.fromCharCode(view.getUint8(tiffOffset + valOffset + j));
        dateResult = s;
        break;
      }
    }
  }

  let gpsResult = null;
  if (gpsOffset) {
    gpsResult = _parseGpsTags(view, tiffOffset, gpsOffset, littleEndian);
  }

  return { date: dateResult, gps: gpsResult };
}

function _parseGpsTags(view, tiffOffset, gpsOffset, littleEndian) {
  const count = view.getUint16(tiffOffset + gpsOffset, littleEndian);
  let latRef = 'N', lonRef = 'E';
  let latArr = null, lonArr = null;

  for (let i = 0; i < count; i++) {
    const entry = tiffOffset + gpsOffset + 2 + i * 12;
    const tag = view.getUint16(entry, littleEndian);
    const valOffset = view.getUint32(entry + 8, littleEndian);

    if (tag === 1) latRef = String.fromCharCode(view.getUint8(entry + 8));
    if (tag === 3) lonRef = String.fromCharCode(view.getUint8(entry + 8));

    if (tag === 2) { // Latitude rational[3]
      latArr = [
        view.getUint32(tiffOffset + valOffset, littleEndian) / view.getUint32(tiffOffset + valOffset + 4, littleEndian),
        view.getUint32(tiffOffset + valOffset + 8, littleEndian) / view.getUint32(tiffOffset + valOffset + 12, littleEndian),
        view.getUint32(tiffOffset + valOffset + 16, littleEndian) / view.getUint32(tiffOffset + valOffset + 20, littleEndian),
      ];
    }
    if (tag === 4) { // Longitude rational[3]
      lonArr = [
        view.getUint32(tiffOffset + valOffset, littleEndian) / view.getUint32(tiffOffset + valOffset + 4, littleEndian),
        view.getUint32(tiffOffset + valOffset + 8, littleEndian) / view.getUint32(tiffOffset + valOffset + 12, littleEndian),
        view.getUint32(tiffOffset + valOffset + 16, littleEndian) / view.getUint32(tiffOffset + valOffset + 20, littleEndian),
      ];
    }
  }

  if (latArr && lonArr) {
    let lat = latArr[0] + latArr[1] / 60 + latArr[2] / 3600;
    if (latRef === 'S') lat = -lat;
    let lon = lonArr[0] + lonArr[1] / 60 + lonArr[2] / 3600;
    if (lonRef === 'W') lon = -lon;
    return { lat, lon };
  }
  return null;
}

// ── Reverse Geocoding via Backend ─────────────────────────────────────────
async function _reverseGeocode(lat, lon) {
  if (lat == null || lon == null || lat === '' || lon === '') return null;
  try {
    const res = await fetch(`/api/timestamp/reverse-geocode?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return data;
  } catch (err) {
    console.warn('Reverse geocoding error:', err);
    return null;
  }
}

// ── Coordinate String Parser (Google Maps Copas & Cardinal Support) ───────
function _parseCoordinates(inputStr) {
  if (!inputStr || typeof inputStr !== 'string') return null;
  const s = inputStr.trim();
  if (!s) return null;

  // 1. Google Maps URL pattern: /@(-?\d+\.\d+),(-?\d+\.\d+) or [?&](?:q|ll|query)=(-?\d+\.\d+),(-?\d+\.\d+)
  const urlMatch = s.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/) || s.match(/[?&](?:q|ll|query)=(-?\d+\.\d+),(-?\d+\.\d+)/);
  if (urlMatch) {
    const lat = parseFloat(urlMatch[1]);
    const lon = parseFloat(urlMatch[2]);
    if (!isNaN(lat) && !isNaN(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
      return { lat, lon };
    }
  }

  // 2. Cardinal format: 6.33851197S, 106.67662662E or 6.338512 S 106.676627 E
  const cardMatch = s.match(/([0-9.]+)\s*°?\s*([NSns])[,\s]+([0-9.]+)\s*°?\s*([EWew])/);
  if (cardMatch) {
    let lat = parseFloat(cardMatch[1]);
    if (cardMatch[2].toUpperCase() === 'S') lat = -lat;
    let lon = parseFloat(cardMatch[3]);
    if (cardMatch[4].toUpperCase() === 'W') lon = -lon;
    if (!isNaN(lat) && !isNaN(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
      return { lat, lon };
    }
  }

  // 3. Direct Google Maps copy: "-6.174633962663953, 106.82264494478106" or "-6.174633 106.822644"
  const decMatch = s.match(/(-?\d+(?:\.\d+)?)[,\s/]+(-?\d+(?:\.\d+)?)/);
  if (decMatch) {
    const lat = parseFloat(decMatch[1]);
    const lon = parseFloat(decMatch[2]);
    if (!isNaN(lat) && !isNaN(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
      return { lat, lon };
    }
  }

  return null;
}

// ── Multi-Stage Geolocation Service ───────────────────────────────────────
async function _fetchLocation() {
  const locBtn = document.getElementById('ts-my-location-btn');
  const locText = document.getElementById('ts-my-location-text');
  if (locBtn) locBtn.disabled = true;
  if (locText) locText.textContent = 'Mendeteksi...';

  if (uiModule && uiModule.showToast) uiModule.showToast('Mencari posisi lokasi GPS / Wi-Fi presisi...');

  const getBrowserPosition = (highAccuracy, timeoutMs) => {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(new Error('Geolocation tidak didukung'));
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        enableHighAccuracy: highAccuracy,
        timeout: timeoutMs,
        maximumAge: 0
      });
    });
  };

  let coords = null;

  // 1. High accuracy GPS / Wi-Fi triangulation (essential for accurate Jakarta desktop location)
  try {
    const pos = await getBrowserPosition(true, 12000);
    if (pos && pos.coords) {
      coords = { lat: pos.coords.latitude, lon: pos.coords.longitude };
    }
  } catch (err1) {
    console.debug('High-accuracy GPS timeout/error, attempting standard browser geo...', err1);
    try {
      const pos2 = await getBrowserPosition(false, 6000);
      if (pos2 && pos2.coords) {
        coords = { lat: pos2.coords.latitude, lon: pos2.coords.longitude };
      }
    } catch (err2) {
      console.debug('Standard browser geo failed, falling back to IP...', err2);
    }
  }

  // 2. Fallback to IP geolocation if browser geo failed/denied
  if (!coords) {
    try {
      const res = await fetch('/api/timestamp/ip-location');
      if (res.ok) {
        const ipData = await res.json();
        if (ipData && ipData.lat && ipData.lon) {
          coords = { lat: Number(ipData.lat), lon: Number(ipData.lon) };
          if (ipData.city && !_state.city) _state.city = ipData.city;
          if (ipData.state && !_state.state) _state.state = ipData.state;
          if (uiModule && uiModule.showToast) {
            uiModule.showToast('Lokasi diperoleh dari perkiraan ISP. Disarankan copas koordinat dari Google Maps jika kurang akurat.');
          }
        }
      }
    } catch (err3) {
      console.warn('IP fallback failed:', err3);
    }
  }

  if (locBtn) locBtn.disabled = false;
  if (locText) locText.textContent = 'Lokasi Saya (GPS)';

  if (coords && coords.lat && coords.lon) {
    _state.lat = Number(coords.lat.toFixed(6));
    _state.lon = Number(coords.lon.toFixed(6));
    _updateInputsFromState();
    _renderComposite();
    if (uiModule && uiModule.showToast) uiModule.showToast('Lokasi berhasil didapatkan!');

    _reverseGeocode(_state.lat, _state.lon).then((addr) => {
      if (addr) _applyAddressData(addr);
    });
  } else {
    if (uiModule && uiModule.showToast) {
      uiModule.showToast('Tidak dapat mendeteksi lokasi otomatis. Silakan copas koordinat dari Google Maps.');
    }
  }
}

// ── Map Inset Generator (HD Stitched Slippy Map) ───────────────────────────
function _fetchTile(provider, zoom, tx, ty) {
  return new Promise((resolve) => {
    // scale=2 gives 512x512 retina tiles, hl=id gives Indonesian road and place names
    const sub = Math.abs(tx + ty) % 4;
    const primaryUrl = `https://mt${sub}.google.com/vt/lyrs=y&scale=2&hl=id&x=${tx}&y=${ty}&z=${zoom}`;

    const img = new Image();
    img.crossOrigin = 'anonymous';

    let resolved = false;
    const fallbackTimer = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        _tryBackendTile(provider, zoom, tx, ty).then(resolve);
      }
    }, 3500);

    img.onload = () => {
      if (!resolved) {
        resolved = true;
        clearTimeout(fallbackTimer);
        resolve(img);
      }
    };

    img.onerror = () => {
      if (!resolved) {
        resolved = true;
        clearTimeout(fallbackTimer);
        _tryBackendTile(provider, zoom, tx, ty).then(resolve);
      }
    };

    img.src = primaryUrl;
  });
}

function _tryBackendTile(provider, zoom, tx, ty) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = `/api/timestamp/tile?provider=${provider}&scale=2&z=${zoom}&x=${tx}&y=${ty}`;
  });
}

function _renderFallbackMapGrid(ctx, w, h, lat, lon) {
  const grad = ctx.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, '#1c2826');
  grad.addColorStop(1, '#131e1c');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = 'rgba(74, 144, 126, 0.25)';
  ctx.lineWidth = 1;
  const step = 40;
  for (let x = 0; x < w; x += step) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let y = 0; y < h; y += step) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  const cx = w / 2;
  const cy = h / 2;
  ctx.strokeStyle = 'rgba(234, 67, 53, 0.4)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(cx, cy, 50, 0, Math.PI * 2);
  ctx.arc(cx, cy, 100, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
  ctx.font = '10px monospace';
  const latStr = lat ? lat.toFixed(5) : '-';
  const lonStr = lon ? lon.toFixed(5) : '-';
  ctx.fillText(`GPS: ${latStr}, ${lonStr}`, 16, h - 20);
}

async function _generateMapInset(lat, lon, zoom = 16, provider = 'google', targetSize = 320) {
  if (lat == null || lon == null || lat === '' || lon === '') return null;

  const latNum = parseFloat(lat);
  const lonNum = parseFloat(lon);
  if (isNaN(latNum) || isNaN(lonNum)) return null;

  const canvas = document.createElement('canvas');
  canvas.width = targetSize;
  canvas.height = targetSize;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  // Slippy map coordinate math
  const n = 2 ** zoom;
  const xExact = ((lonNum + 180) / 360) * n;
  const latRad = (latNum * Math.PI) / 180;
  const yExact = ((1 - Math.asinh(Math.tan(latRad)) / Math.PI) / 2) * n;

  const centerTileX = Math.floor(xExact);
  const centerTileY = Math.floor(yExact);

  // Retina 512x512 tile pixel offset inside the center tile
  const TILE_PX = 512;
  const pixelXInTile = (xExact - centerTileX) * TILE_PX;
  const pixelYInTile = (yExact - centerTileY) * TILE_PX;

  // Grid radius: 1 gives 3x3 tiles = 1536px, 2 gives 5x5 tiles = 2560px
  const gridRadius = targetSize > 1200 ? 2 : 1;
  const gridSize = gridRadius * 2 + 1;
  const subCanvasWidth = gridSize * TILE_PX;

  const subCanvas = document.createElement('canvas');
  subCanvas.width = subCanvasWidth;
  subCanvas.height = subCanvasWidth;
  const subCtx = subCanvas.getContext('2d');
  subCtx.imageSmoothingEnabled = true;
  subCtx.imageSmoothingQuality = 'high';

  // Fill earthy dark base tone while loading
  subCtx.fillStyle = '#222b27';
  subCtx.fillRect(0, 0, subCanvas.width, subCanvas.height);

  let loadedCount = 0;
  const tilePromises = [];
  for (let dx = -gridRadius; dx <= gridRadius; dx++) {
    for (let dy = -gridRadius; dy <= gridRadius; dy++) {
      const tx = centerTileX + dx;
      const ty = centerTileY + dy;
      const posX = (dx + gridRadius) * TILE_PX;
      const posY = (dy + gridRadius) * TILE_PX;

      const p = _fetchTile('google', zoom, tx, ty).then((img) => {
        if (img) {
          subCtx.drawImage(img, posX, posY, TILE_PX, TILE_PX);
          loadedCount++;
        }
      });
      tilePromises.push(p);
    }
  }

  await Promise.all(tilePromises);

  if (loadedCount === 0) {
    _renderFallbackMapGrid(subCtx, subCanvas.width, subCanvas.height, latNum, lonNum);
  }

  // Exact center coordinate on subCanvas
  const centerSubX = gridRadius * TILE_PX + pixelXInTile;
  const centerSubY = gridRadius * TILE_PX + pixelYInTile;

  // 1:1 pixel crop centered on target coordinates (no digital zoom blur)
  const cropSize = Math.min(targetSize, subCanvasWidth);
  const cropX = Math.round(centerSubX - cropSize / 2);
  const cropY = Math.round(centerSubY - cropSize / 2);

  ctx.drawImage(
    subCanvas,
    cropX,
    cropY,
    cropSize,
    cropSize,
    0,
    0,
    targetSize,
    targetSize
  );

  // Draw Google-style Red Pin in the exact center (HD vector scaling)
  const pinX = targetSize / 2;
  const pinY = targetSize / 2;
  const pinScale = Math.max(1, targetSize / 320);

  // Pin shadow
  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
  ctx.beginPath();
  ctx.ellipse(pinX, pinY + Math.round(2 * pinScale), Math.round(8 * pinScale), Math.round(3.5 * pinScale), 0, 0, Math.PI * 2);
  ctx.fill();

  // Pin body
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = Math.round(4 * pinScale);
  ctx.fillStyle = '#EA4335'; // Google Red
  ctx.beginPath();
  ctx.arc(pinX, pinY - Math.round(16 * pinScale), Math.round(11 * pinScale), Math.PI, 0, false);
  ctx.lineTo(pinX, pinY);
  ctx.closePath();
  ctx.fill();

  // Pin inner dot
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.arc(pinX, pinY - Math.round(16 * pinScale), Math.round(4.5 * pinScale), 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Draw Google watermark at bottom-left of map
  ctx.save();
  const fontPt = Math.max(10, Math.round(12 * (targetSize / 320)));
  ctx.font = `bold ${fontPt}px 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, sans-serif`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.95)';
  ctx.shadowBlur = Math.round(3 * (targetSize / 320));
  ctx.fillText('Google', Math.round(9 * (targetSize / 320)), targetSize - Math.round(9 * (targetSize / 320)));
  ctx.restore();

  return canvas;
}

// ── Aspect Ratio & Output Canvas Dimension Helper ─────────────────────────
function _calculateOutputDimensions(naturalW, naturalH, aspectRatio) {
  if (!aspectRatio || aspectRatio === 'original') {
    return { outW: naturalW, outH: naturalH };
  }

  const maxDim = Math.max(naturalW, naturalH);

  switch (aspectRatio) {
    case '4:3': { // Landscape 4:3
      const outW = maxDim;
      const outH = Math.round(maxDim * (3 / 4));
      return { outW, outH };
    }
    case '16:9': { // Landscape 16:9
      const outW = maxDim;
      const outH = Math.round(maxDim * (9 / 16));
      return { outW, outH };
    }
    case '3:4': { // Portrait 3:4
      const outH = maxDim;
      const outW = Math.round(maxDim * (3 / 4));
      return { outW, outH };
    }
    case '9:16': { // Portrait 9:16
      const outH = maxDim;
      const outW = Math.round(maxDim * (9 / 16));
      return { outW, outH };
    }
    case '1:1': { // Square 1:1
      const size = Math.min(naturalW, naturalH);
      return { outW: size, outH: size };
    }
    default:
      return { outW: naturalW, outH: naturalH };
  }
}

// ── Compositor Engine (High-Definition Rendering) ─────────────────────────
async function _renderComposite() {
  if (!_currentImage) return;
  if (_isRendering) {
    _pendingRender = true;
    return;
  }
  _isRendering = true;

  const canvas = document.getElementById('timestamp-canvas');
  if (!canvas) {
    _isRendering = false;
    return;
  }

  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const naturalW = _currentImage.naturalWidth || _currentImage.width;
  const naturalH = _currentImage.naturalHeight || _currentImage.height;

  const { outW, outH } = _calculateOutputDimensions(naturalW, naturalH, _state.aspectRatio);
  canvas.width = outW;
  canvas.height = outH;

  const isPortrait = outH > outW;
  const refScale = isPortrait ? (outW / 768) : (outH / 768);
  const bottomMarginVal = _state.bottomMargin !== undefined ? _state.bottomMargin : 35;
  // In portrait mode, calibrate baseline so elements never drown into the bottom edge
  const baseMarginB = Math.round(bottomMarginVal * refScale * (isPortrait ? 1.25 : 1.0));
  const sideMargin = Math.round((isPortrait ? 26 : 28) * refScale);

  // 1. Draw base photo with scale (cover fit) + user zoom + pan
  const scaleBase = Math.max(outW / naturalW, outH / naturalH);
  const zoom = (_state.photoZoom || 100) / 100;
  const drawW = naturalW * scaleBase * zoom;
  const drawH = naturalH * scaleBase * zoom;

  const baseX = (outW - drawW) / 2;
  const baseY = (outH - drawH) / 2;

  const drawX = Math.round(baseX + (_state.panX || 0));
  const drawY = Math.round(baseY + (_state.panY || 0));

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, outW, outH);
  ctx.clip();
  ctx.drawImage(_currentImage, drawX, drawY, drawW, drawH);
  ctx.restore();

  // 2. Map Inset (Bottom Left) - slightly transparent as requested
  const hasValidCoords = _state.lat != null && _state.lon != null && _state.lat !== '' && _state.lon !== '';
  if (_state.showMap && hasValidCoords) {
    const ratio = _state.mapRatio || 22;
    // Map inset size based on canvas width, slightly larger in portrait
    const effectiveRatio = isPortrait ? Math.min(38, ratio * 1.15) : ratio;
    const mapSize = Math.round(outW * (effectiveRatio / 100));
    const mapX = sideMargin;
    const mapY = outH - mapSize - baseMarginB;

    try {
      const mapKey = `${_state.lat}:${_state.lon}:${_state.zoom}:${mapSize}:${_state.provider || 'google'}`;
      let mapCanvas = (_cachedMapKey === mapKey && _cachedMapCanvas) ? _cachedMapCanvas : null;
      if (!mapCanvas) {
        mapCanvas = await _generateMapInset(_state.lat, _state.lon, _state.zoom, 'google', mapSize);
        if (mapCanvas) {
          _cachedMapCanvas = mapCanvas;
          _cachedMapKey = mapKey;
        }
      }

      if (mapCanvas) {
        ctx.save();
        ctx.shadowColor = 'rgba(0, 0, 0, 0.6)';
        ctx.shadowBlur = Math.round(10 * refScale);
        ctx.shadowOffsetX = Math.round(2 * refScale);
        ctx.shadowOffsetY = Math.round(3 * refScale);

        const opacity = Math.max(0.2, Math.min(1.0, (_state.mapOpacity || 88) / 100));
        ctx.globalAlpha = opacity;
        ctx.drawImage(mapCanvas, mapX, mapY, mapSize, mapSize);

        // Map Border
        ctx.globalAlpha = Math.min(1.0, opacity + 0.1);
        ctx.lineWidth = Math.max(1, Math.round(1.5 * refScale));
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
        ctx.strokeRect(mapX, mapY, mapSize, mapSize);
        ctx.restore();
      }
    } catch (err) {
      console.warn('Map inset render error:', err);
    }
  }

  // 3. Custom Logo (Top Right) - only if user uploaded or linked a logo
  if (_state.showLogo && _customLogoImg) {
    const logoImg = _customLogoImg;
    const baseLogoW = Math.round(200 * refScale * (_state.logoScale / 100));
    const natW = logoImg.naturalWidth || 200;
    const natH = logoImg.naturalHeight || 200;
    const aspect = natH / natW;
    const logoW = baseLogoW;
    const logoH = Math.round(baseLogoW * aspect);
    const logoMargin = sideMargin;
    const logoX = outW - logoW - logoMargin;
    const logoY = logoMargin;

    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
    ctx.shadowBlur = Math.round(6 * refScale);
    ctx.shadowOffsetX = Math.round(1 * refScale);
    ctx.shadowOffsetY = Math.round(1.5 * refScale);
    ctx.drawImage(logoImg, logoX, logoY, logoW, logoH);
    ctx.restore();
  }

  // 4. Timestamp & Geotag Typography (Bottom Right) - Only render filled fields
  if (_state.showText) {
    const fontMultiplier = (_state.fontScale || 100) / 100;

    let primaryFontSize, secondaryFontSize, lineSpacing;

    if (isPortrait) {
      // In portrait mode, calibrate with width so text doesn't overflow horizontally
      primaryFontSize = Math.round(30 * refScale * fontMultiplier);
      secondaryFontSize = Math.round(25 * refScale * fontMultiplier);
      lineSpacing = Math.round(6 * refScale * fontMultiplier);
    } else {
      // In landscape mode, calibrate with height so text height is comfortably sized
      primaryFontSize = Math.round(34 * refScale * fontMultiplier);
      secondaryFontSize = Math.round(28 * refScale * fontMultiplier);
      lineSpacing = Math.round(7 * refScale * fontMultiplier);
    }

    const textX = outW - sideMargin;

    const dateLine = (_state.dateStr || '').trim();
    const coordLine = hasValidCoords ? _formatCardinalCoords(_state.lat, _state.lon) : '';
    const roadLine = (_state.road || '').trim();
    const districtLine = (_state.district || '').trim();
    const cityLine = (_state.city || '').trim();
    const stateLine = (_state.state || '').trim();

    const lines = [
      ...(dateLine ? [{ text: dateLine, isPrimary: true }] : []),
      ...(coordLine ? [{ text: coordLine, isPrimary: true }] : []),
      ...(roadLine ? [{ text: roadLine, isPrimary: false }] : []),
      ...(districtLine ? [{ text: districtLine, isPrimary: false }] : []),
      ...(cityLine ? [{ text: cityLine, isPrimary: false }] : []),
      ...(stateLine ? [{ text: stateLine, isPrimary: false }] : [])
    ];

    if (lines.length > 0) {
      ctx.save();
      ctx.textAlign = 'right';
      ctx.textBaseline = 'alphabetic';
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      // Offset by font descender depth (~22% of font size) so descenders ('g', 'j', 'p', 'y', ',')
      // sit cleanly at outH - baseMarginB without overflowing below the map bottom
      const descenderOffset = Math.round(secondaryFontSize * 0.22);
      let currentY = outH - baseMarginB - descenderOffset;

      for (let i = lines.length - 1; i >= 0; i--) {
        const item = lines[i];
        const fontSize = item.isPrimary ? primaryFontSize : secondaryFontSize;

        // Arial Reguler (clean, crisp, not bold)
        ctx.font = `normal ${fontSize}px Arial, Helvetica, sans-serif`;

        // Subtle drop shadow for clarity on varying backgrounds
        ctx.shadowColor = 'rgba(0, 0, 0, 0.9)';
        ctx.shadowBlur = Math.round(4 * refScale);
        ctx.shadowOffsetX = Math.round(1 * refScale);
        ctx.shadowOffsetY = Math.round(1.5 * refScale);

        // Slim anti-aliased outer stroke outline (preserves regular letterforms)
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.75)';
        ctx.lineWidth = Math.max(1, Math.round(1.5 * refScale));
        ctx.lineJoin = 'round';
        ctx.strokeText(item.text, textX, currentY);

        // Crisp White Text fill (drawn over stroke to keep Arial regular weight)
        ctx.fillStyle = '#FFFFFF';
        ctx.fillText(item.text, textX, currentY);

        currentY -= fontSize + lineSpacing;
      }
      ctx.restore();
    }
  }

  _isRendering = false;
  _updatePreviewUI();

  if (_pendingRender) {
    _pendingRender = false;
    _renderComposite();
  }
}

function _updatePreviewUI() {
  const placeholder = document.getElementById('ts-placeholder');
  const canvas = document.getElementById('timestamp-canvas');
  const container = canvas ? canvas.parentElement : null;
  const stage = container ? container.parentElement : null;
  const dlBtn = document.getElementById('ts-download-btn');

  if (_currentImage && canvas) {
    if (placeholder) placeholder.style.display = 'none';
    canvas.style.display = 'block';
    if (dlBtn) dlBtn.disabled = false;

    // Explicitly compute preview dimensions to prevent portrait canvas from overflowing / sinking
    if (stage && canvas.width && canvas.height) {
      const stageW = stage.clientWidth || stage.offsetWidth || 500;
      const stageH = stage.clientHeight || stage.offsetHeight || 500;
      const availW = Math.max(100, stageW - 32);
      const availH = Math.max(100, stageH - 32);

      const canvasRatio = canvas.width / canvas.height;
      const stageRatio = availW / availH;

      let displayW, displayH;
      if (canvasRatio > stageRatio) {
        displayW = availW;
        displayH = Math.round(availW / canvasRatio);
      } else {
        displayH = availH;
        displayW = Math.round(availH * canvasRatio);
      }

      canvas.style.width = `${displayW}px`;
      canvas.style.height = `${displayH}px`;

      if (container && container.classList.contains('ts-canvas-container')) {
        container.style.width = `${displayW}px`;
        container.style.height = `${displayH}px`;
      }
    }
  } else {
    if (placeholder) placeholder.style.display = 'flex';
    if (canvas) canvas.style.display = 'none';
    if (container && container.classList.contains('ts-canvas-container')) {
      container.style.width = '100%';
      container.style.height = '100%';
    }
    if (dlBtn) dlBtn.disabled = true;
  }
}

// ── Image Handling ────────────────────────────────────────────────────────
async function _handleImageFile(file) {
  if (!file || !file.type.startsWith('image/')) {
    if (uiModule && uiModule.showToast) uiModule.showToast('Pilih file gambar valid (JPG, PNG, WebP)');
    return;
  }

  _imageFile = file;

  // Reset photo pan and zoom for the new image
  _state.panX = 0;
  _state.panY = 0;
  _state.photoZoom = 100;
  const zoomSlider = document.getElementById('ts-photo-zoom-slider');
  const zoomVal = document.getElementById('ts-photo-zoom-val');
  if (zoomSlider) zoomSlider.value = 100;
  if (zoomVal) zoomVal.textContent = '100%';

  // 1. Try reading EXIF
  const exif = await _extractExif(file);
  if (exif) {
    if (exif.gps) {
      _state.lat = Number(exif.gps.lat.toFixed(6));
      _state.lon = Number(exif.gps.lon.toFixed(6));
      _updateInputsFromState();
      // Auto fetch address
      _reverseGeocode(_state.lat, _state.lon).then(addr => {
        if (addr) _applyAddressData(addr);
      });
      if (uiModule && uiModule.showToast) uiModule.showToast('Koordinat GPS berhasil dimuat dari foto!');
    }
    if (exif.date) {
      // e.g. "2026:10:27 09:44:16"
      const parts = exif.date.split(' ');
      if (parts.length === 2) {
        const d = parts[0].replace(/:/g, '-');
        const dt = new Date(`${d}T${parts[1]}`);
        if (!isNaN(dt.getTime())) {
          _state.dateStr = _formatDateNow(dt);
          const dateInput = document.getElementById('ts-date-input');
          if (dateInput) dateInput.value = _state.dateStr;
        }
      }
    }
  }

  // 2. Load image element
  const reader = new FileReader();
  reader.onload = (e) => {
    const img = new Image();
    img.onload = () => {
      _currentImage = img;
      _renderComposite();
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

function _applyAddressData(data) {
  if (!data) return;
  if (data.road) _state.road = data.road;
  if (data.district) _state.district = data.district;
  if (data.city) _state.city = data.city;
  if (data.state) _state.state = data.state;

  const roadInput = document.getElementById('ts-road-input');
  const distInput = document.getElementById('ts-district-input');
  const cityInput = document.getElementById('ts-city-input');
  const stateInput = document.getElementById('ts-state-input');

  if (roadInput) roadInput.value = _state.road;
  if (distInput) distInput.value = _state.district;
  if (cityInput) cityInput.value = _state.city;
  if (stateInput) stateInput.value = _state.state;

  _renderComposite();
}

function _updateInputsFromState() {
  const coordsInput = document.getElementById('ts-coords-input');
  if (coordsInput) {
    if (_state.lat != null && _state.lon != null && _state.lat !== '' && _state.lon !== '') {
      coordsInput.value = `${_state.lat}, ${_state.lon}`;
    } else {
      coordsInput.value = '';
    }
  }
}

function _updateLogoUI() {
  const btnUpload = document.getElementById('ts-logo-mode-upload');
  const btnUrl = document.getElementById('ts-logo-mode-url');

  const wrapUpload = document.getElementById('ts-logo-upload-wrap');
  const wrapUrl = document.getElementById('ts-logo-url-wrap');

  const thumbImg = document.getElementById('ts-logo-thumb-img');
  const thumbEmpty = document.getElementById('ts-logo-thumb-empty');
  const activeName = document.getElementById('ts-logo-active-name');
  const activeDesc = document.getElementById('ts-logo-active-desc');
  const clearBtn = document.getElementById('ts-logo-clear-btn');
  const scaleSlider = document.getElementById('ts-logo-scale-slider');
  const scaleVal = document.getElementById('ts-logo-scale-val');

  if (btnUpload) btnUpload.classList.toggle('active', _state.logoSource === 'upload');
  if (btnUrl) btnUrl.classList.toggle('active', _state.logoSource === 'url');

  if (wrapUpload) wrapUpload.style.display = _state.logoSource === 'upload' ? 'block' : 'none';
  if (wrapUrl) wrapUrl.style.display = _state.logoSource === 'url' ? 'flex' : 'none';

  if (thumbImg && thumbEmpty) {
    if (_customLogoImg && _customLogoUrl) {
      thumbImg.src = _customLogoUrl;
      thumbImg.style.display = 'block';
      thumbEmpty.style.display = 'none';
    } else {
      thumbImg.style.display = 'none';
      thumbEmpty.style.display = 'block';
    }
  }

  if (activeName) {
    if (_customLogoImg) {
      activeName.textContent = _state.logoSource === 'upload' ? 'Logo Kustom (File)' : 'Logo dari Link URL';
    } else {
      activeName.textContent = 'Belum ada logo (opsional)';
    }
  }

  if (activeDesc) {
    if (_customLogoImg) {
      activeDesc.textContent = `Pojok Kanan Atas • Skala ${_state.logoScale}%`;
    } else {
      activeDesc.textContent = 'Unggah file atau link untuk menambahkan logo';
    }
  }

  if (clearBtn) {
    clearBtn.style.display = _customLogoImg ? 'inline-flex' : 'none';
  }

  if (scaleSlider) scaleSlider.value = _state.logoScale;
  if (scaleVal) scaleVal.textContent = `${_state.logoScale}%`;
}

// ── Build Modal DOM ───────────────────────────────────────────────────────
function _buildModal() {
  const modal = document.createElement('div');
  modal.id = 'timestamp-modal';
  modal.className = 'modal hidden';

  modal.innerHTML = `
    <div class="modal-content timestamp-modal-content" role="dialog" aria-label="Timestamp Camera">
      <div class="modal-header">
        <h4 class="modal-title" style="display:flex;align-items:center;gap:8px;">
          ${ICONS.camera}
          Timestamp & Geotag Photo
        </h4>
        <button type="button" class="close-btn" id="close-timestamp-modal" title="Tutup" aria-label="Tutup"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
      </div>

      <div class="timestamp-modal-body">
        <!-- Left: Controls Pane -->
        <div class="timestamp-controls-pane">
          
          <!-- 1. Upload Card -->
          <div class="ts-card">
            <div class="ts-card-title">${ICONS.camera} 1. Pilih Gambar</div>
            <div class="ts-dropzone" id="ts-dropzone">
              <span class="ts-dropzone-icon">${ICONS.upload}</span>
              <span class="ts-dropzone-text">Klik atau seret foto ke sini</span>
              <span class="ts-dropzone-sub">Mendukung JPG, PNG, WebP (Deteksi EXIF otomatis)</span>
              <input type="file" id="ts-file-input" accept="image/*" style="display:none;">
            </div>
          </div>

          <!-- 2. Skala & Orientasi Foto Card -->
          <div class="ts-card">
            <div class="ts-card-title">${ICONS.layers} 2. Skala & Orientasi Foto</div>

            <!-- Pilihan Rasio / Skala -->
            <div class="ts-field-group">
              <div class="ts-label">
                <span>Rasio Potong & Bingkai</span>
                <span class="ts-coords-hint" id="ts-ratio-badge">Asli</span>
              </div>
              <div class="ts-ratio-grid">
                <button type="button" class="ts-ratio-btn active" data-ratio="original" title="Pertahankan rasio asli foto">
                  <span class="ts-ratio-icon">📐</span>
                  <span class="ts-ratio-label">Asli</span>
                </button>
                <button type="button" class="ts-ratio-btn" data-ratio="4:3" title="Landscape 4:3 (Kamera Standar)">
                  <span class="ts-ratio-box ratio-4-3"></span>
                  <span class="ts-ratio-label">4:3 Land</span>
                </button>
                <button type="button" class="ts-ratio-btn" data-ratio="16:9" title="Landscape 16:9 (Layar Lebar)">
                  <span class="ts-ratio-box ratio-16-9"></span>
                  <span class="ts-ratio-label">16:9 Land</span>
                </button>
                <button type="button" class="ts-ratio-btn" data-ratio="3:4" title="Portrait 3:4 (Vertikal)">
                  <span class="ts-ratio-box ratio-3-4"></span>
                  <span class="ts-ratio-label">3:4 Port</span>
                </button>
                <button type="button" class="ts-ratio-btn" data-ratio="9:16" title="Portrait 9:16 (Story / HP)">
                  <span class="ts-ratio-box ratio-9-16"></span>
                  <span class="ts-ratio-label">9:16 Port</span>
                </button>
                <button type="button" class="ts-ratio-btn" data-ratio="1:1" title="Persegi 1:1 (Square)">
                  <span class="ts-ratio-box ratio-1-1"></span>
                  <span class="ts-ratio-label">1:1 Persegi</span>
                </button>
              </div>
            </div>

            <!-- Zoom Foto Slider -->
            <div class="ts-field-group">
              <div class="ts-label">
                <span>Perbesar / Zoom Foto</span>
                <span class="ts-slider-val" id="ts-photo-zoom-val">${_state.photoZoom}%</span>
              </div>
              <div class="ts-slider-wrap">
                <input type="range" id="ts-photo-zoom-slider" class="ts-slider" min="100" max="300" step="5" value="${_state.photoZoom}">
              </div>
            </div>

            <!-- Petunjuk Geser & Reset -->
            <div class="ts-pan-hint-row">
              <span class="ts-input-subtext" style="margin:0;">💡 Klik & geser foto di preview untuk atur posisi</span>
              <button type="button" class="ts-btn-sm" id="ts-reset-transform-btn" style="flex:none;height:26px;padding:0 8px;" title="Reset posisi & zoom foto">
                ${ICONS.refresh} Reset
              </button>
            </div>
          </div>

          <!-- 3. Coordinates & Address Card -->
          <div class="ts-card">
            <div class="ts-card-title">${ICONS.mapPin} 3. Koordinat & Lokasi</div>
            
            <div class="ts-field-group">
              <label class="ts-label">
                <span>Titik Koordinat</span>
                <span class="ts-coords-hint">Langsung Copas dari Google Maps</span>
              </label>
              <div class="ts-coords-input-row">
                <input type="text" id="ts-coords-input" class="ts-input" placeholder="Paste koordinat: -6.174634, 106.822645" value="">
                <button type="button" class="ts-btn-sm ts-btn-accent" id="ts-geocode-btn" title="Cari alamat otomatis dari koordinat">
                  ${ICONS.refresh} Cari Alamat
                </button>
              </div>
              <div class="ts-input-subtext">Mendukung format <code>-6.174634, 106.822645</code> atau link Google Maps</div>
            </div>

            <div class="ts-btn-group">
              <button type="button" class="ts-btn-sm" id="ts-my-location-btn" title="Deteksi posisi GPS perangkat">
                ${ICONS.crosshair} <span id="ts-my-location-text">Lokasi Saya (GPS)</span>
              </button>
            </div>

            <div class="ts-field-group">
              <label class="ts-label">Nama Jalan / Gedung</label>
              <input type="text" id="ts-road-input" class="ts-input" placeholder="Nama Jalan / Gedung" value="">
            </div>

            <div class="ts-row-2">
              <div class="ts-field-group">
                <label class="ts-label">Kecamatan</label>
                <input type="text" id="ts-district-input" class="ts-input" placeholder="Kecamatan" value="">
              </div>
              <div class="ts-field-group">
                <label class="ts-label">Kota / Kabupaten</label>
                <input type="text" id="ts-city-input" class="ts-input" placeholder="Kota / Kabupaten" value="">
              </div>
            </div>

            <div class="ts-field-group">
              <label class="ts-label">Provinsi</label>
              <input type="text" id="ts-state-input" class="ts-input" placeholder="Provinsi" value="">
            </div>
          </div>

          <!-- 4. Timestamp, Format & Ukuran Font Card -->
          <div class="ts-card">
            <div class="ts-card-title">${ICONS.camera} 4. Waktu, Tanggal & Ukuran Font</div>
            <div class="ts-field-group">
              <div class="ts-label">
                <span>Teks Tanggal & Jam</span>
                <button type="button" class="ts-btn-sm" id="ts-now-btn" style="height:20px;padding:0 6px;font-size:10px;">Sekarang</button>
              </div>
              <input type="text" id="ts-date-input" class="ts-input" placeholder="Klik 'Sekarang' atau isi manual" value="">
            </div>
            <div class="ts-field-group">
              <label class="ts-label">Format Tanggal</label>
              <select id="ts-date-fmt-select" class="ts-select">
                <option value="MMM DD, YYYY HH:mm:ss">Oct 27, 2026 09:44:16 (Standar)</option>
                <option value="id">27 Okt 2026 09:44:16 (Indonesia)</option>
                <option value="iso">2026-10-27 09:44:16 (ISO)</option>
              </select>
            </div>
            <!-- Slider Ukuran Font Teks -->
            <div class="ts-field-group">
              <div class="ts-label">
                <span>Ukuran Font Teks</span>
                <span class="ts-slider-val" id="ts-font-scale-val">${_state.fontScale}%</span>
              </div>
              <div class="ts-slider-wrap">
                <input type="range" id="ts-font-scale-slider" class="ts-slider" min="70" max="160" step="5" value="${_state.fontScale}">
              </div>
            </div>
            <!-- Slider Jarak dari Bawah (Margin) -->
            <div class="ts-field-group">
              <div class="ts-label">
                <span>Jarak dari Bawah (Margin)</span>
                <span class="ts-slider-val" id="ts-margin-val">${_state.bottomMargin}px</span>
              </div>
              <div class="ts-slider-wrap">
                <input type="range" id="ts-margin-slider" class="ts-slider" min="15" max="90" step="3" value="${_state.bottomMargin}">
              </div>
            </div>
          </div>

          <!-- 5. Peta Inset Card (Google Satelit Otomatis) -->
          <div class="ts-card">
            <div class="ts-card-title" style="justify-content:space-between;">
              <span style="display:flex;align-items:center;gap:6px;">
                ${ICONS.mapPin} 5. Peta Inset (Kiri Bawah)
              </span>
              <span class="ts-badge-pill">Google Satelit</span>
            </div>

            <!-- Transparansi Peta -->
            <div class="ts-field-group">
              <div class="ts-label">
                <span>Transparansi Peta Inset</span>
                <span class="ts-slider-val" id="ts-opacity-val">${_state.mapOpacity}%</span>
              </div>
              <div class="ts-slider-wrap">
                <input type="range" id="ts-opacity-slider" class="ts-slider" min="30" max="100" value="${_state.mapOpacity}">
              </div>
            </div>

            <!-- Zoom Level -->
            <div class="ts-field-group">
              <div class="ts-label">
                <span>Zoom Level Peta</span>
                <span class="ts-slider-val" id="ts-zoom-val">${_state.zoom}</span>
              </div>
              <div class="ts-slider-wrap">
                <input type="range" id="ts-zoom-slider" class="ts-slider" min="13" max="18" value="${_state.zoom}">
              </div>
            </div>

            <!-- Ukuran Peta Inset -->
            <div class="ts-field-group">
              <div class="ts-label">
                <span>Ukuran Peta (% Lebar Foto)</span>
                <span class="ts-slider-val" id="ts-ratio-val">${_state.mapRatio}%</span>
              </div>
              <div class="ts-slider-wrap">
                <input type="range" id="ts-ratio-slider" class="ts-slider" min="15" max="35" value="${_state.mapRatio}">
              </div>
            </div>
          </div>

          <!-- 6. Logo Card (Upload & Link URL Saja) -->
          <div class="ts-card">
            <div class="ts-card-title">${ICONS.image} 6. Logo Pojok Kanan Atas</div>

            <div class="ts-logo-tabs">
              <button type="button" class="ts-logo-tab-btn active" id="ts-logo-mode-upload">${ICONS.upload} Upload File</button>
              <button type="button" class="ts-logo-tab-btn" id="ts-logo-mode-url">${ICONS.link} Link URL</button>
            </div>

            <!-- Upload File Area -->
            <div id="ts-logo-upload-wrap">
              <div class="ts-logo-dropzone" id="ts-logo-dropzone">
                <span class="ts-logo-dropzone-text">${ICONS.upload} Klik / Seret File Logo</span>
                <span class="ts-logo-dropzone-sub">PNG transparan, JPG, SVG, WebP</span>
                <input type="file" id="ts-logo-file-input" accept="image/*" style="display:none;">
              </div>
            </div>

            <!-- Link URL Area -->
            <div id="ts-logo-url-wrap" class="ts-logo-url-row" style="display:none;">
              <input type="url" id="ts-logo-url-input" class="ts-input" placeholder="https://domain.com/logo.png">
              <button type="button" class="ts-btn-sm" id="ts-logo-url-apply-btn" style="flex:none;padding:0 12px;">Terapkan</button>
            </div>

            <!-- Active Logo Preview Card -->
            <div class="ts-logo-active-preview">
              <div class="ts-logo-thumb-wrap" id="ts-logo-thumb-wrap">
                <img id="ts-logo-thumb-img" class="ts-logo-thumb-img" style="display:none;" alt="Preview Logo">
                <span id="ts-logo-thumb-empty" style="opacity:0.35;">${ICONS.image}</span>
              </div>
              <div class="ts-logo-meta">
                <span class="ts-logo-name" id="ts-logo-active-name">Belum ada logo (opsional)</span>
                <span class="ts-logo-desc" id="ts-logo-active-desc">Pojok Kanan Atas</span>
              </div>
              <button type="button" class="ts-btn-reset" id="ts-logo-clear-btn" style="display:none;" title="Hapus logo">
                ${ICONS.trash} Hapus
              </button>
            </div>

            <!-- Logo Scale Slider -->
            <div class="ts-field-group">
              <div class="ts-label">
                <span>Skala / Ukuran Logo</span>
                <span class="ts-slider-val" id="ts-logo-scale-val">${_state.logoScale}%</span>
              </div>
              <div class="ts-slider-wrap">
                <input type="range" id="ts-logo-scale-slider" class="ts-slider" min="50" max="150" value="${_state.logoScale}">
              </div>
            </div>
          </div>

          <!-- 7. Komponen Tampilan Card -->
          <div class="ts-card">
            <div class="ts-card-title">${ICONS.layers} 7. Visibilitas Elemen</div>
            <div class="ts-field-group" style="gap:8px;">
              <label class="ts-toggle-label">
                <span>Tampilkan Logo (Kanan Atas)</span>
                <input type="checkbox" id="ts-toggle-logo" class="ts-checkbox" ${_state.showLogo ? 'checked' : ''}>
              </label>
              <label class="ts-toggle-label">
                <span>Tampilkan Peta Inset (Kiri Bawah)</span>
                <input type="checkbox" id="ts-toggle-map" class="ts-checkbox" ${_state.showMap ? 'checked' : ''}>
              </label>
              <label class="ts-toggle-label">
                <span>Tampilkan Informasi Teks (Kanan Bawah)</span>
                <input type="checkbox" id="ts-toggle-text" class="ts-checkbox" ${_state.showText ? 'checked' : ''}>
              </label>
            </div>
          </div>

        </div>

        <!-- Right: Live Canvas Preview -->
        <div class="timestamp-preview-pane">
          <div class="ts-preview-stage">
            <div class="ts-canvas-container">
              <div class="ts-preview-placeholder" id="ts-placeholder">
                <span style="opacity:0.4;">${ICONS.upload}</span>
                <span>Unggah foto di sebelah kiri untuk membuat stempel timestamp & lokasi GPS</span>
              </div>
              <canvas id="timestamp-canvas" style="display:none;"></canvas>
            </div>
          </div>

          <!-- Bottom Action Toolbar -->
          <div class="ts-bottom-bar">
            <div class="ts-status-indicator">
              <span class="ts-status-dot" id="ts-status-dot"></span>
              <span id="ts-status-text">Siap unduh</span>
            </div>
            <div class="ts-actions-right">
              <button type="button" class="ts-btn-primary" id="ts-download-btn" disabled>
                ${ICONS.download} Unduh Foto
              </button>
            </div>
          </div>
        </div>

      </div>
    </div>
  `;

  document.body.appendChild(modal);

  // Modal Dragging
  const content = modal.querySelector('.modal-content');
  const header = modal.querySelector('.modal-header');
  if (content && header) {
    makeWindowDraggable(modal, {
      content,
      header,
      minWidth: 420,
      minHeight: 380,
      enableResize: true,
      resizeStorageKey: 'winsize-timestamp-modal',
    });
  }

  // Close button
  modal.querySelector('#close-timestamp-modal').addEventListener('click', closePanel);

  // Wire Dropzone & File Input
  const dropzone = modal.querySelector('#ts-dropzone');
  const fileInput = modal.querySelector('#ts-file-input');

  dropzone.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', (e) => {
    if (e.target.files && e.target.files[0]) {
      _handleImageFile(e.target.files[0]);
    }
  });

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      _handleImageFile(e.dataTransfer.files[0]);
    }
  });

  // Wire Aspect Ratio (Landscape / Portrait) Buttons
  const ratioBtns = modal.querySelectorAll('.ts-ratio-btn');
  const ratioBadge = modal.querySelector('#ts-ratio-badge');
  ratioBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const r = btn.dataset.ratio;
      _state.aspectRatio = r;
      ratioBtns.forEach(b => b.classList.toggle('active', b === btn));
      if (ratioBadge) {
        const labels = {
          'original': 'Asli',
          '4:3': '4:3 Landscape',
          '16:9': '16:9 Landscape',
          '3:4': '3:4 Portrait',
          '9:16': '9:16 Portrait',
          '1:1': '1:1 Persegi'
        };
        ratioBadge.textContent = labels[r] || r;
      }
      _renderComposite();
    });
  });

  // Wire Photo Zoom Slider
  const photoZoomSlider = modal.querySelector('#ts-photo-zoom-slider');
  const photoZoomVal = modal.querySelector('#ts-photo-zoom-val');
  if (photoZoomSlider) {
    photoZoomSlider.addEventListener('input', () => {
      _state.photoZoom = parseInt(photoZoomSlider.value, 10);
      if (photoZoomVal) photoZoomVal.textContent = `${_state.photoZoom}%`;
      _renderComposite();
    });
  }

  // Wire Reset Transform Button
  const resetTransformBtn = modal.querySelector('#ts-reset-transform-btn');
  if (resetTransformBtn) {
    resetTransformBtn.addEventListener('click', () => {
      _state.panX = 0;
      _state.panY = 0;
      _state.photoZoom = 100;
      if (photoZoomSlider) photoZoomSlider.value = 100;
      if (photoZoomVal) photoZoomVal.textContent = '100%';
      _renderComposite();
      if (uiModule && uiModule.showToast) uiModule.showToast('Posisi dan zoom foto direset');
    });
  }

  // Wire Interactive Drag/Pan & Wheel Zoom on Canvas
  const canvasEl = modal.querySelector('#timestamp-canvas');
  let isDragging = false;
  let startX = 0;
  let startY = 0;
  let initialPanX = 0;
  let initialPanY = 0;

  const onPointerDown = (e) => {
    if (!_currentImage) return;
    isDragging = true;
    startX = e.clientX;
    startY = e.clientY;
    initialPanX = _state.panX || 0;
    initialPanY = _state.panY || 0;
    try { canvasEl.setPointerCapture(e.pointerId); } catch (err) {}
    canvasEl.style.cursor = 'grabbing';
  };

  const onPointerMove = (e) => {
    if (!isDragging) return;
    const rect = canvasEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const scaleRatio = canvasEl.width / rect.width;
    const deltaX = (e.clientX - startX) * scaleRatio;
    const deltaY = (e.clientY - startY) * scaleRatio;

    _state.panX = initialPanX + deltaX;
    _state.panY = initialPanY + deltaY;

    _renderComposite();
  };

  const onPointerUp = (e) => {
    if (isDragging) {
      isDragging = false;
      try { canvasEl.releasePointerCapture(e.pointerId); } catch (err) {}
      canvasEl.style.cursor = 'grab';
    }
  };

  canvasEl.addEventListener('pointerdown', onPointerDown);
  canvasEl.addEventListener('pointermove', onPointerMove);
  canvasEl.addEventListener('pointerup', onPointerUp);
  canvasEl.addEventListener('pointercancel', onPointerUp);

  // Mouse wheel zoom over canvas
  canvasEl.addEventListener('wheel', (e) => {
    if (!_currentImage) return;
    e.preventDefault();
    const step = e.deltaY < 0 ? 5 : -5;
    const newZoom = Math.max(100, Math.min(300, _state.photoZoom + step));
    if (newZoom !== _state.photoZoom) {
      _state.photoZoom = newZoom;
      if (photoZoomSlider) photoZoomSlider.value = newZoom;
      if (photoZoomVal) photoZoomVal.textContent = `${newZoom}%`;
      _renderComposite();
    }
  }, { passive: false });

  // Wire Coordinate Input & Reverse Geocoding
  const coordsInput = modal.querySelector('#ts-coords-input');
  const geocodeBtn = modal.querySelector('#ts-geocode-btn');

  const _handleCoordsInput = (autoFetch = false) => {
    const raw = (coordsInput.value || '').trim();
    if (!raw) {
      _state.lat = '';
      _state.lon = '';
      _renderComposite();
      return;
    }
    const parsed = _parseCoordinates(raw);
    if (parsed) {
      _state.lat = Number(parsed.lat.toFixed(6));
      _state.lon = Number(parsed.lon.toFixed(6));
      coordsInput.value = `${_state.lat}, ${_state.lon}`;
      _renderComposite();

      if (autoFetch) {
        if (uiModule && uiModule.showToast) uiModule.showToast('Koordinat terdeteksi! Mengambil alamat...');
        _triggerGeocode();
      }
    }
  };

  coordsInput.addEventListener('paste', () => {
    setTimeout(() => _handleCoordsInput(true), 60);
  });
  coordsInput.addEventListener('change', () => _handleCoordsInput(true));
  coordsInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      _handleCoordsInput(true);
    }
  });

  const _triggerGeocode = async () => {
    if (coordsInput.value.trim()) {
      const parsed = _parseCoordinates(coordsInput.value.trim());
      if (parsed) {
        _state.lat = Number(parsed.lat.toFixed(6));
        _state.lon = Number(parsed.lon.toFixed(6));
        coordsInput.value = `${_state.lat}, ${_state.lon}`;
      }
    }

    if (_state.lat == null || _state.lon == null || _state.lat === '' || _state.lon === '') {
      if (uiModule && uiModule.showToast) uiModule.showToast('Paste koordinat terlebih dahulu atau klik "Lokasi Saya"');
      return;
    }

    geocodeBtn.disabled = true;
    geocodeBtn.innerHTML = `<span class="ts-spinner-sm"></span> Mencari...`;

    try {
      const data = await _reverseGeocode(_state.lat, _state.lon);
      if (data) {
        _applyAddressData(data);
        if (uiModule && uiModule.showToast) uiModule.showToast('Alamat berhasil diperbarui!');
      } else {
        if (uiModule && uiModule.showToast) uiModule.showToast('Alamat tidak ditemukan untuk koordinat ini.');
      }
    } catch (err) {
      if (uiModule && uiModule.showToast) uiModule.showToast('Gagal memuat alamat.');
    } finally {
      geocodeBtn.disabled = false;
      geocodeBtn.innerHTML = `${ICONS.refresh} Cari Alamat`;
    }
  };

  geocodeBtn.addEventListener('click', _triggerGeocode);

  // Wire My Location button
  modal.querySelector('#ts-my-location-btn').addEventListener('click', () => {
    _fetchLocation();
  });

  // Wire Text Fields
  const roadInput = modal.querySelector('#ts-road-input');
  const distInput = modal.querySelector('#ts-district-input');
  const cityInput = modal.querySelector('#ts-city-input');
  const stateInput = modal.querySelector('#ts-state-input');
  const dateInput = modal.querySelector('#ts-date-input');

  const onTextChange = () => {
    _state.road = roadInput.value;
    _state.district = distInput.value;
    _state.city = cityInput.value;
    _state.state = stateInput.value;
    _state.dateStr = dateInput.value;
    _renderComposite();
  };

  [roadInput, distInput, cityInput, stateInput, dateInput].forEach(inp => {
    inp.addEventListener('input', onTextChange);
  });

  // Wire "Now" Date button
  modal.querySelector('#ts-now-btn').addEventListener('click', () => {
    _state.dateStr = _formatDateNow(new Date(), _state.dateFormat);
    dateInput.value = _state.dateStr;
    _renderComposite();
  });

  // Wire Date Format Select
  const fmtSelect = modal.querySelector('#ts-date-fmt-select');
  fmtSelect.addEventListener('change', () => {
    _state.dateFormat = fmtSelect.value;
    if (_state.dateStr) {
      _state.dateStr = _formatDateNow(new Date(), _state.dateFormat);
      dateInput.value = _state.dateStr;
      _renderComposite();
    }
  });

  // Wire Font Scale Slider
  const fontScaleSlider = modal.querySelector('#ts-font-scale-slider');
  const fontScaleVal = modal.querySelector('#ts-font-scale-val');
  if (fontScaleSlider) {
    fontScaleSlider.addEventListener('input', () => {
      _state.fontScale = parseInt(fontScaleSlider.value, 10);
      if (fontScaleVal) fontScaleVal.textContent = `${_state.fontScale}%`;
      _renderComposite();
    });
  }

  // Wire Margin Slider (Jarak dari Bawah)
  const marginSlider = modal.querySelector('#ts-margin-slider');
  const marginVal = modal.querySelector('#ts-margin-val');
  if (marginSlider) {
    marginSlider.addEventListener('input', () => {
      _state.bottomMargin = parseInt(marginSlider.value, 10);
      if (marginVal) marginVal.textContent = `${_state.bottomMargin}px`;
      _renderComposite();
    });
  }

  // Wire Map Opacity Slider (Slightly Transparent Map)
  const opacitySlider = modal.querySelector('#ts-opacity-slider');
  const opacityVal = modal.querySelector('#ts-opacity-val');
  if (opacitySlider) {
    opacitySlider.addEventListener('input', () => {
      _state.mapOpacity = parseInt(opacitySlider.value, 10);
      if (opacityVal) opacityVal.textContent = `${_state.mapOpacity}%`;
      _renderComposite();
    });
  }

  // Wire Map Zoom Slider
  const zoomSlider = modal.querySelector('#ts-zoom-slider');
  const zoomVal = modal.querySelector('#ts-zoom-val');
  zoomSlider.addEventListener('input', () => {
    _state.zoom = parseInt(zoomSlider.value, 10);
    zoomVal.textContent = _state.zoom;
    _renderComposite();
  });

  // Wire Map Ratio Slider
  const ratioSlider = modal.querySelector('#ts-ratio-slider');
  const ratioVal = modal.querySelector('#ts-ratio-val');
  if (ratioSlider) {
    ratioSlider.addEventListener('input', () => {
      _state.mapRatio = parseInt(ratioSlider.value, 10);
      if (ratioVal) ratioVal.textContent = `${_state.mapRatio}%`;
      _renderComposite();
    });
  }

  // Wire Logo Modes (Upload & Link URL Only)
  const logoBtnUpload = modal.querySelector('#ts-logo-mode-upload');
  const logoBtnUrl = modal.querySelector('#ts-logo-mode-url');

  if (logoBtnUpload) {
    logoBtnUpload.addEventListener('click', () => {
      _state.logoSource = 'upload';
      _updateLogoUI();
      _renderComposite();
    });
  }
  if (logoBtnUrl) {
    logoBtnUrl.addEventListener('click', () => {
      _state.logoSource = 'url';
      _updateLogoUI();
      _renderComposite();
    });
  }

  const logoDropzone = modal.querySelector('#ts-logo-dropzone');
  const logoFileInput = modal.querySelector('#ts-logo-file-input');
  if (logoDropzone && logoFileInput) {
    logoDropzone.addEventListener('click', () => logoFileInput.click());
    logoFileInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files[0]) {
        _handleLogoUploadFile(e.target.files[0]);
      }
    });

    logoDropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      logoDropzone.classList.add('dragover');
    });
    logoDropzone.addEventListener('dragleave', () => logoDropzone.classList.remove('dragover'));
    logoDropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      logoDropzone.classList.remove('dragover');
      if (e.dataTransfer.files && e.dataTransfer.files[0]) {
        _handleLogoUploadFile(e.dataTransfer.files[0]);
      }
    });
  }

  const logoUrlInput = modal.querySelector('#ts-logo-url-input');
  const logoApplyBtn = modal.querySelector('#ts-logo-url-apply-btn');
  if (logoApplyBtn && logoUrlInput) {
    const applyUrl = () => {
      if (logoUrlInput.value) {
        _handleLogoUrlInput(logoUrlInput.value);
      }
    };
    logoApplyBtn.addEventListener('click', applyUrl);
    logoUrlInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        applyUrl();
      }
    });
  }

  const logoClearBtn = modal.querySelector('#ts-logo-clear-btn');
  if (logoClearBtn) {
    logoClearBtn.addEventListener('click', () => {
      _clearLogo();
    });
  }

  const logoScaleSlider = modal.querySelector('#ts-logo-scale-slider');
  const logoScaleVal = modal.querySelector('#ts-logo-scale-val');
  if (logoScaleSlider) {
    logoScaleSlider.addEventListener('input', () => {
      _state.logoScale = parseInt(logoScaleSlider.value, 10);
      if (logoScaleVal) logoScaleVal.textContent = `${_state.logoScale}%`;
      const desc = modal.querySelector('#ts-logo-active-desc');
      if (desc && _customLogoImg) desc.textContent = `Pojok Kanan Atas • Skala ${_state.logoScale}%`;
      _renderComposite();
    });
  }

  // Wire Toggles
  const toggleLogo = modal.querySelector('#ts-toggle-logo');
  const toggleMap = modal.querySelector('#ts-toggle-map');
  const toggleText = modal.querySelector('#ts-toggle-text');

  toggleLogo.addEventListener('change', () => {
    _state.showLogo = toggleLogo.checked;
    _renderComposite();
  });
  toggleMap.addEventListener('change', () => {
    _state.showMap = toggleMap.checked;
    _renderComposite();
  });
  toggleText.addEventListener('change', () => {
    _state.showText = toggleText.checked;
    _renderComposite();
  });

  // Wire Download Button (Preserves Original Format & Full Native Resolution)
  const dlBtn = modal.querySelector('#ts-download-btn');
  dlBtn.addEventListener('click', () => {
    const canvas = document.getElementById('timestamp-canvas');
    if (!canvas) return;

    // Detect format of original uploaded file
    const origType = (_imageFile && _imageFile.type) ? _imageFile.type : 'image/jpeg';
    const isPng = origType === 'image/png';
    const mimeType = isPng ? 'image/png' : 'image/jpeg';
    const quality = isPng ? undefined : 0.99; // Ultra HD near-lossless 99% JPEG quality

    dlBtn.disabled = true;
    dlBtn.innerHTML = `${ICONS.download} Memproses...`;

    canvas.toBlob((blob) => {
      dlBtn.disabled = false;
      dlBtn.innerHTML = `${ICONS.download} Unduh Foto`;

      if (!blob) {
        if (uiModule && uiModule.showToast) uiModule.showToast('Gagal memproses gambar untuk diunduh.');
        return;
      }

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const now = new Date();
      const ext = isPng ? 'png' : 'jpg';
      const tsName = `timestamp_${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}.${ext}`;
      a.href = url;
      a.download = tsName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      if (uiModule && uiModule.showToast) uiModule.showToast('Foto berhasil diunduh dalam kualitas penuh!');
    }, mimeType, quality);
  });

  return modal;
}

// ── Panel Lifecycle ───────────────────────────────────────────────────────
export function openPanel() {
  let modal = document.getElementById('timestamp-modal');
  if (!modal) modal = _buildModal();

  modal.classList.remove('hidden');
  modal.classList.remove('modal-minimized');
  modal.style.display = 'flex';
  _open = true;

  if (typeof Modals !== 'undefined' && Modals.isRegistered) {
    if (!Modals.isRegistered('timestamp-modal')) {
      Modals.register('timestamp-modal', {
        railBtnId: 'rail-timestamp',
        sidebarBtnId: 'tool-timestamp-btn',
        closeFn: () => closePanel(),
        restoreFn: () => {},
      });
      Modals.injectMinimizeButton(modal.querySelector('.modal-content'), 'timestamp-modal');
    }
  }

  _updateLogoUI();

  if (_currentImage) {
    _renderComposite();
  }
}

export function closePanel() {
  const modal = document.getElementById('timestamp-modal');
  if (modal) {
    modal.classList.add('hidden');
    modal.classList.remove('modal-minimized');
    modal.style.display = 'none';
  }
  _open = false;
}

export function isOpen() {
  const modal = document.getElementById('timestamp-modal');
  return !!(modal && !modal.classList.contains('hidden') && !modal.classList.contains('modal-minimized'));
}

export function togglePanel() {
  let modal = document.getElementById('timestamp-modal');
  if (!modal) {
    openPanel();
    return;
  }
  if (!modal.classList.contains('hidden') && !modal.classList.contains('modal-minimized') && modal.style.display !== 'none') {
    closePanel();
  } else {
    openPanel();
  }
}

// ── Auto-Bind Sidebar Triggers ─────────────────────────────────────────────
function _bindSidebarTriggers() {
  const section = document.getElementById('timestamp-section');
  const btn = document.getElementById('tool-timestamp-btn');
  const railBtn = document.getElementById('rail-timestamp');

  if (btn) {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      togglePanel();
    });
  }

  if (section) {
    section.addEventListener('click', (e) => {
      if (e.target.closest('#tool-timestamp-btn')) return;
      e.preventDefault();
      e.stopPropagation();
      togglePanel();
    });
  }

  if (railBtn) {
    railBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      togglePanel();
    });
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _bindSidebarTriggers);
  } else {
    _bindSidebarTriggers();
  }
}

const timestampModule = {
  openPanel,
  closePanel,
  isOpen,
  togglePanel
};

if (typeof window !== 'undefined') {
  window.timestampModule = timestampModule;
  window.openTimestamp = openPanel;
  window.toggleTimestamp = togglePanel;
  window.addEventListener('resize', () => {
    if (_open && _currentImage) {
      _updatePreviewUI();
    }
  });
}

export default timestampModule;

