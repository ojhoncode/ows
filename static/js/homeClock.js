// static/js/homeClock.js
// Multi-version interactive Clock & Date widget for Home Dashboard.
// Supports 5 faces: Digital, Analog, Pixel (5x7 matrix), Flip, and Radial Ring.

export const CLOCK_MODES = [
  { id: 'digital', label: 'Digital' },
  { id: 'analog',  label: 'Analog' },
  { id: 'pixel',   label: 'Pixel' },
  { id: 'flip',    label: 'Flip' },
  { id: 'ring',    label: 'Ring' },
];

const CLOCK_STORAGE_KEY = 'odysseus_home_clock_prefs_v1';
const CLOCK_PREF_KEY = 'odysseus-home-clock';
const VALID_MODES = new Set(CLOCK_MODES.map(m => m.id));

const DAYS_ID = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const MONTHS_ID = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];
const MONTHS_SHORT_ID = [
  'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun',
  'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des',
];

// 5x7 crisp bitmap glyphs for Pixel clock mode
const PIXEL_FONT_5X7 = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '10000', '11110', '00001', '00001', '11110'],
  '6': ['01110', '10000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
  ':': ['00', '00', '11', '00', '11', '00', '00'],
};

let _prefs = {
  mode: 'digital',
  hour12: false,
  showSeconds: true,
};

let _tickTimer = null;
let _stageSignature = '';
let _stageRefs = {};
let _prevFlip = { h: '', m: '', s: '' };
let _saveTimer = null;
let _wired = false;

function _sanitizePrefs(raw) {
  if (!raw || typeof raw !== 'object') return { ..._prefs };
  return {
    mode: VALID_MODES.has(raw.mode) ? raw.mode : 'digital',
    hour12: Boolean(raw.hour12),
    showSeconds: raw.showSeconds !== false,
  };
}

function _loadLocalPrefs() {
  try {
    const raw = localStorage.getItem(CLOCK_STORAGE_KEY);
    if (raw) _prefs = _sanitizePrefs(JSON.parse(raw));
  } catch (_) {}
}

function _savePrefs(immediate = false) {
  try {
    localStorage.setItem(CLOCK_STORAGE_KEY, JSON.stringify(_prefs));
  } catch (_) {}
  const push = () => {
    fetch(`${window.location.origin}/api/prefs/${CLOCK_PREF_KEY}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ value: _prefs }),
    }).catch(() => {});
  };
  if (_saveTimer) clearTimeout(_saveTimer);
  if (immediate) push();
  else _saveTimer = setTimeout(push, 240);
}

async function _syncPrefsFromServer() {
  try {
    const res = await fetch(`${window.location.origin}/api/prefs/${CLOCK_PREF_KEY}`, { credentials: 'same-origin' });
    if (!res.ok) return;
    const json = await res.json();
    if (json && json.value && typeof json.value === 'object') {
      _prefs = _sanitizePrefs(json.value);
      try { localStorage.setItem(CLOCK_STORAGE_KEY, JSON.stringify(_prefs)); } catch (_) {}
      _syncToolbarState();
      renderClockTick();
    }
  } catch (_) {}
}

function _getIsoWeek(date) {
  const tmp = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
  return Math.ceil((((tmp - yearStart) / 86400000) + 1) / 7);
}

function _getTzLabel(date) {
  const offsetMin = -date.getTimezoneOffset();
  if (offsetMin === 420) return 'WIB';
  if (offsetMin === 480) return 'WITA';
  if (offsetMin === 540) return 'WIT';
  const sign = offsetMin >= 0 ? '+' : '-';
  const absH = Math.floor(Math.abs(offsetMin) / 60);
  const absM = Math.abs(offsetMin) % 60;
  return `UTC${sign}${absH}${absM ? ':' + String(absM).padStart(2, '0') : ''}`;
}

export function getClockSnapshot(now = new Date(), prefs = _prefs) {
  const rawHours = now.getHours();
  const minutes = now.getMinutes();
  const seconds = now.getSeconds();
  const isPM = rawHours >= 12;
  const displayHours = prefs.hour12 ? ((rawHours % 12) || 12) : rawHours;

  const hh = String(displayHours).padStart(2, '0');
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');

  const dayName = DAYS_ID[now.getDay()];
  const dayNum = String(now.getDate()).padStart(2, '0');
  const monthNum = String(now.getMonth() + 1).padStart(2, '0');
  const monthName = MONTHS_ID[now.getMonth()];
  const monthShort = MONTHS_SHORT_ID[now.getMonth()];
  const year = now.getFullYear();

  const secOfDay = rawHours * 3600 + minutes * 60 + seconds;
  const dayProgress = Math.min(1, Math.max(0, secOfDay / 86400));

  return {
    hh,
    mm,
    ss,
    rawHours,
    minutes,
    seconds,
    ampm: prefs.hour12 ? (isPM ? 'PM' : 'AM') : '',
    dayName,
    dateLong: `${dayName}, ${now.getDate()} ${monthName} ${year}`,
    dateCompact: `${dayName.slice(0, 3).toUpperCase()}, ${dayNum} ${monthShort.toUpperCase()} ${year}`,
    dateNumeric: `${dayNum}/${monthNum}/${year}`,
    tzLabel: _getTzLabel(now),
    weekLabel: `Mg ${String(_getIsoWeek(now)).padStart(2, '0')}`,
    dayProgress,
    dayPercent: Math.round(dayProgress * 100),
  };
}

function _buildDigitalHtml() {
  return `
    <div class="clock-face clock-face-digital">
      <div class="clock-digital-time-row">
        <span class="clock-digital-hm" data-ref="hm">00:00</span>
        <span class="clock-digital-sec-col">
          <span class="clock-digital-sec" data-ref="sec" ${!_prefs.showSeconds ? 'hidden' : ''}>00</span>
          <span class="clock-digital-ampm" data-ref="ampm" ${!_prefs.hour12 ? 'hidden' : ''}>AM</span>
        </span>
      </div>
      <div class="clock-date-block">
        <div class="clock-date-primary" data-ref="dateLong">-</div>
        <div class="clock-date-meta" data-ref="meta">-</div>
      </div>
    </div>
  `;
}

function _buildAnalogHtml() {
  let ticks = '';
  for (let i = 0; i < 60; i++) {
    const angle = i * 6;
    const isHour = i % 5 === 0;
    ticks += `<line x1="100" y1="${isHour ? 12 : 15}" x2="100" y2="${isHour ? 22 : 19}" class="${isHour ? 'clock-tick-hour' : 'clock-tick-min'}" transform="rotate(${angle} 100 100)" />`;
  }
  const numerals = [
    { label: '12', x: 100, y: 37 },
    { label: '3',  x: 164, y: 104 },
    { label: '6',  x: 100, y: 171 },
    { label: '9',  x: 36,  y: 104 },
  ].map(n => `<text x="${n.x}" y="${n.y}" class="clock-analog-numeral">${n.label}</text>`).join('');

  return `
    <div class="clock-face clock-face-analog">
      <div class="clock-analog-dial-wrap">
        <svg class="clock-analog-svg" viewBox="0 0 200 200" aria-hidden="true">
          <circle cx="100" cy="100" r="92" class="clock-analog-rim" />
          <circle cx="100" cy="100" r="88" class="clock-analog-face-bg" />
          ${ticks}
          ${numerals}
          <g class="clock-analog-date-window" transform="translate(125, 91)">
            <rect x="0" y="0" width="24" height="18" rx="4" class="clock-analog-date-box" />
            <text x="12" y="13" class="clock-analog-date-num" data-ref="dialDay">01</text>
          </g>
          <line x1="100" y1="108" x2="100" y2="54" class="clock-hand-hour" data-ref="hourHand" />
          <line x1="100" y1="112" x2="100" y2="34" class="clock-hand-min" data-ref="minHand" />
          <g class="clock-hand-sec-group" data-ref="secHand" ${!_prefs.showSeconds ? 'style="display:none"' : ''}>
            <line x1="100" y1="120" x2="100" y2="26" class="clock-hand-sec" />
            <circle cx="100" cy="100" r="3.5" class="clock-hand-cap-sec" />
          </g>
          <circle cx="100" cy="100" r="5" class="clock-hand-cap" />
        </svg>
      </div>
      <div class="clock-analog-side">
        <div class="clock-analog-digital-sub" data-ref="hmSub">00:00</div>
        <div class="clock-date-primary" data-ref="dateLong">-</div>
        <div class="clock-date-meta" data-ref="meta">-</div>
      </div>
    </div>
  `;
}

function _buildPixelHtml() {
  // Build SVG grid: digits HH : MM (+ optional : SS)
  const slots = _prefs.showSeconds
    ? ['d0', 'd1', 'c0', 'd2', 'd3', 'c1', 'd4', 'd5']
    : ['d0', 'd1', 'c0', 'd2', 'd3'];

  const cell = 6;
  const gap = 1;
  const step = cell + gap;
  const charGap = 5;
  let xCursor = 2;
  let rects = '';

  slots.forEach((slot) => {
    const isColon = slot.startsWith('c');
    const cols = isColon ? 2 : 5;
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < cols; c++) {
        const rx = xCursor + c * step;
        const ry = 2 + r * step;
        rects += `<rect x="${rx}" y="${ry}" width="${cell}" height="${cell}" rx="1.4" class="clock-px-cell" data-slot="${slot}" data-r="${r}" data-c="${c}" />`;
      }
    }
    xCursor += cols * step - gap + charGap;
  });

  const vw = xCursor - charGap + 2;
  const vh = 7 * step - gap + 4;

  return `
    <div class="clock-face clock-face-pixel">
      <div class="clock-pixel-screen">
        <svg class="clock-pixel-svg" viewBox="0 0 ${vw} ${vh}" shape-rendering="crispEdges" role="img" aria-label="Jam Pixel" data-ref="pixelSvg">
          ${rects}
        </svg>
        <span class="clock-pixel-ampm" data-ref="ampm" ${!_prefs.hour12 ? 'hidden' : ''}>AM</span>
      </div>
      <div class="clock-date-block clock-date-pixel">
        <div class="clock-date-primary" data-ref="dateCompact">-</div>
        <div class="clock-date-meta" data-ref="meta">-</div>
      </div>
    </div>
  `;
}

function _buildFlipHtml() {
  return `
    <div class="clock-face clock-face-flip">
      <div class="clock-flip-row">
        <div class="clock-flip-card" data-ref="flipHWrap">
          <span class="clock-flip-digits" data-ref="flipH">00</span>
          <span class="clock-flip-badge" data-ref="ampm" ${!_prefs.hour12 ? 'hidden' : ''}>AM</span>
        </div>
        <span class="clock-flip-sep">:</span>
        <div class="clock-flip-card" data-ref="flipMWrap">
          <span class="clock-flip-digits" data-ref="flipM">00</span>
        </div>
        <div class="clock-flip-card clock-flip-card-sec" data-ref="flipSWrap" ${!_prefs.showSeconds ? 'hidden' : ''}>
          <span class="clock-flip-digits" data-ref="flipS">00</span>
        </div>
      </div>
      <div class="clock-date-block">
        <div class="clock-date-primary" data-ref="dateLong">-</div>
        <div class="clock-date-meta" data-ref="meta">-</div>
      </div>
    </div>
  `;
}

function _buildRingHtml() {
  // Outer circle r=74 (C = 464.956), inner circle r=61 (C = 383.274)
  return `
    <div class="clock-face clock-face-ring">
      <div class="clock-ring-dial">
        <svg class="clock-ring-svg" viewBox="0 0 176 176" aria-hidden="true">
          <circle cx="88" cy="88" r="74" class="clock-ring-track" />
          <circle cx="88" cy="88" r="74" class="clock-ring-outer" data-ref="outerRing"
                  stroke-dasharray="464.96" stroke-dashoffset="464.96" transform="rotate(-90 88 88)" />
          <circle cx="88" cy="88" r="61" class="clock-ring-track-inner" />
          <circle cx="88" cy="88" r="61" class="clock-ring-inner" data-ref="innerRing"
                  stroke-dasharray="383.27" stroke-dashoffset="383.27" transform="rotate(-90 88 88)" />
        </svg>
        <div class="clock-ring-center">
          <div class="clock-ring-time" data-ref="hm">00:00</div>
          <div class="clock-ring-sub">
            <span data-ref="sec" ${!_prefs.showSeconds ? 'hidden' : ''}>00s</span>
            <span data-ref="ampm" ${!_prefs.hour12 ? 'hidden' : ''}>AM</span>
          </div>
        </div>
      </div>
      <div class="clock-ring-side">
        <div class="clock-date-primary" data-ref="dateLong">-</div>
        <div class="clock-ring-stats">
          <span class="clock-ring-chip" data-ref="dayPct">0% hari</span>
          <span class="clock-ring-chip" data-ref="tzBadge">WIB</span>
        </div>
        <div class="clock-date-meta" data-ref="meta">-</div>
      </div>
    </div>
  `;
}

function _ensureStageBuilt(stageEl) {
  const sig = `${_prefs.mode}:${_prefs.showSeconds ? 1 : 0}:${_prefs.hour12 ? 1 : 0}`;
  if (_stageSignature === sig && stageEl.firstElementChild) return;
  _stageSignature = sig;
  _prevFlip = { h: '', m: '', s: '' };

  let html = '';
  switch (_prefs.mode) {
    case 'analog':
      html = _buildAnalogHtml();
      break;
    case 'pixel':
      html = _buildPixelHtml();
      break;
    case 'flip':
      html = _buildFlipHtml();
      break;
    case 'ring':
      html = _buildRingHtml();
      break;
    case 'digital':
    default:
      html = _buildDigitalHtml();
      break;
  }

  stageEl.innerHTML = html;
  _stageRefs = {};
  stageEl.querySelectorAll('[data-ref]').forEach(node => {
    _stageRefs[node.getAttribute('data-ref')] = node;
  });

  if (_prefs.mode === 'pixel' && _stageRefs.pixelSvg) {
    const slotMap = {};
    _stageRefs.pixelSvg.querySelectorAll('rect[data-slot]').forEach(rect => {
      const slot = rect.getAttribute('data-slot');
      const r = Number(rect.getAttribute('data-r'));
      const c = Number(rect.getAttribute('data-c'));
      if (!slotMap[slot]) slotMap[slot] = [];
      slotMap[slot].push({ rect, r, c });
    });
    _stageRefs.pixelSlots = slotMap;
  }
}

function _applyPixelGlyph(cells, char, forceOff = false) {
  if (!cells) return;
  const matrix = PIXEL_FONT_5X7[char];
  if (!matrix) return;
  for (let i = 0; i < cells.length; i++) {
    const { rect, r, c } = cells[i];
    const on = !forceOff && matrix[r]?.[c] === '1';
    rect.classList.toggle('is-on', on);
  }
}

export function renderClockTick(now = new Date()) {
  const stageEl = document.getElementById('home-clock-stage');
  if (!stageEl) return;

  _ensureStageBuilt(stageEl);
  const snap = getClockSnapshot(now, _prefs);
  const r = _stageRefs;

  if (r.dateLong) r.dateLong.textContent = snap.dateLong;
  if (r.dateCompact) r.dateCompact.textContent = snap.dateCompact;
  if (r.meta) r.meta.textContent = `${snap.dateNumeric} · ${snap.tzLabel} · ${snap.weekLabel}`;
  if (r.ampm && _prefs.hour12) r.ampm.textContent = snap.ampm;

  if (_prefs.mode === 'digital') {
    if (r.hm) r.hm.textContent = `${snap.hh}:${snap.mm}`;
    if (r.sec && _prefs.showSeconds) r.sec.textContent = snap.ss;
    return;
  }

  if (_prefs.mode === 'analog') {
    const secDeg = snap.seconds * 6;
    const minDeg = snap.minutes * 6 + snap.seconds * 0.1;
    const hourDeg = ((snap.rawHours % 12) + snap.minutes / 60 + snap.seconds / 3600) * 30;
    r.hourHand?.setAttribute('transform', `rotate(${hourDeg.toFixed(2)} 100 100)`);
    r.minHand?.setAttribute('transform', `rotate(${minDeg.toFixed(2)} 100 100)`);
    if (r.secHand && _prefs.showSeconds) {
      r.secHand.setAttribute('transform', `rotate(${secDeg.toFixed(2)} 100 100)`);
    }
    if (r.dialDay) r.dialDay.textContent = String(now.getDate()).padStart(2, '0');
    if (r.hmSub) {
      const base = `${snap.hh}:${snap.mm}${_prefs.showSeconds ? ':' + snap.ss : ''}`;
      r.hmSub.textContent = snap.ampm ? `${base} ${snap.ampm}` : base;
    }
    return;
  }

  if (_prefs.mode === 'pixel' && r.pixelSlots) {
    const slots = r.pixelSlots;
    _applyPixelGlyph(slots.d0, snap.hh[0]);
    _applyPixelGlyph(slots.d1, snap.hh[1]);
    _applyPixelGlyph(slots.d2, snap.mm[0]);
    _applyPixelGlyph(slots.d3, snap.mm[1]);
    const blinkOff = _prefs.showSeconds && (snap.seconds % 2 === 1);
    _applyPixelGlyph(slots.c0, ':', blinkOff);
    if (_prefs.showSeconds) {
      _applyPixelGlyph(slots.c1, ':', blinkOff);
      _applyPixelGlyph(slots.d4, snap.ss[0]);
      _applyPixelGlyph(slots.d5, snap.ss[1]);
    }
    return;
  }

  if (_prefs.mode === 'flip') {
    const triggerFlip = (wrapEl, prev, next) => {
      if (!wrapEl || prev === next) return;
      wrapEl.classList.remove('is-flipping');
      void wrapEl.offsetWidth;
      wrapEl.classList.add('is-flipping');
    };
    if (r.flipH && r.flipH.textContent !== snap.hh) {
      triggerFlip(r.flipHWrap, _prevFlip.h, snap.hh);
      r.flipH.textContent = snap.hh;
      _prevFlip.h = snap.hh;
    }
    if (r.flipM && r.flipM.textContent !== snap.mm) {
      triggerFlip(r.flipMWrap, _prevFlip.m, snap.mm);
      r.flipM.textContent = snap.mm;
      _prevFlip.m = snap.mm;
    }
    if (r.flipS && _prefs.showSeconds && r.flipS.textContent !== snap.ss) {
      triggerFlip(r.flipSWrap, _prevFlip.s, snap.ss);
      r.flipS.textContent = snap.ss;
      _prevFlip.s = snap.ss;
    }
    return;
  }

  if (_prefs.mode === 'ring') {
    const outerCirc = 464.96;
    const innerCirc = 383.27;
    const outerRatio = _prefs.showSeconds ? (snap.seconds / 60) : (snap.minutes / 60);
    const outerOffset = outerCirc * (1 - outerRatio);
    const innerOffset = innerCirc * (1 - snap.dayProgress);
    r.outerRing?.setAttribute('stroke-dashoffset', outerOffset.toFixed(2));
    r.innerRing?.setAttribute('stroke-dashoffset', innerOffset.toFixed(2));
    if (r.hm) r.hm.textContent = `${snap.hh}:${snap.mm}`;
    if (r.sec && _prefs.showSeconds) r.sec.textContent = `${snap.ss}d`;
    if (r.dayPct) r.dayPct.textContent = `${snap.dayPercent}% hari`;
    if (r.tzBadge) r.tzBadge.textContent = snap.tzLabel;
  }
}

function _closeModeMenu() {
  const wrap = document.getElementById('home-clock-mode-wrap');
  const trigger = document.getElementById('home-clock-mode-trigger');
  const widget = document.getElementById('home-widget-clock');
  wrap?.classList.remove('open');
  trigger?.setAttribute('aria-expanded', 'false');
  widget?.classList.remove('has-mode-menu-open');
}

function _toggleModeMenu(forceOpen) {
  const wrap = document.getElementById('home-clock-mode-wrap');
  const trigger = document.getElementById('home-clock-mode-trigger');
  const widget = document.getElementById('home-widget-clock');
  if (!wrap) return;
  const nextOpen = typeof forceOpen === 'boolean' ? forceOpen : !wrap.classList.contains('open');
  wrap.classList.toggle('open', nextOpen);
  trigger?.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
  widget?.classList.toggle('has-mode-menu-open', nextOpen);
}

function _syncToolbarState() {
  const activeDef = CLOCK_MODES.find(m => m.id === _prefs.mode) || CLOCK_MODES[0];
  const curLabelEl = document.getElementById('home-clock-mode-current');
  if (curLabelEl) curLabelEl.textContent = activeDef.label;

  document.querySelectorAll('.home-clock-mode-item[data-clock-mode]').forEach(btn => {
    const mode = btn.getAttribute('data-clock-mode');
    const active = mode === _prefs.mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-checked', active ? 'true' : 'false');
  });

  const fmtBtn = document.getElementById('home-clock-format-btn');
  if (fmtBtn) {
    fmtBtn.textContent = _prefs.hour12 ? '12J' : '24J';
    fmtBtn.setAttribute('aria-pressed', _prefs.hour12 ? 'true' : 'false');
    fmtBtn.title = _prefs.hour12 ? 'Format 12 Jam (klik ke 24 Jam)' : 'Format 24 Jam (klik ke 12 Jam)';
  }

  const secBtn = document.getElementById('home-clock-sec-btn');
  if (secBtn) {
    secBtn.setAttribute('aria-pressed', _prefs.showSeconds ? 'true' : 'false');
    secBtn.classList.toggle('active', _prefs.showSeconds);
    secBtn.title = _prefs.showSeconds ? 'Sembunyikan detik' : 'Tampilkan detik';
  }
}

export function setClockMode(mode) {
  if (!VALID_MODES.has(mode)) return;
  _prefs.mode = mode;
  _syncToolbarState();
  _closeModeMenu();
  _savePrefs();
  renderClockTick();
}

export function startClockWidget() {
  renderClockTick();
  if (_tickTimer) return;
  _tickTimer = setInterval(() => {
    if (!document.hidden) renderClockTick();
  }, 1000);
}

export function stopClockWidget() {
  _closeModeMenu();
  if (_tickTimer) {
    clearInterval(_tickTimer);
    _tickTimer = null;
  }
}

export function initClockWidget() {
  _loadLocalPrefs();
  _syncToolbarState();

  const widget = document.getElementById('home-widget-clock');
  if (widget && !_wired) {
    _wired = true;

    const modeWrap = document.getElementById('home-clock-mode-wrap');
    const modeTrigger = document.getElementById('home-clock-mode-trigger');

    modeTrigger?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      _toggleModeMenu();
    });

    widget.querySelectorAll('.home-clock-mode-item[data-clock-mode]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const mode = btn.getAttribute('data-clock-mode');
        if (mode) setClockMode(mode);
      });
    });

    document.addEventListener('click', (e) => {
      if (modeWrap?.classList.contains('open') && !modeWrap.contains(e.target)) {
        _closeModeMenu();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && modeWrap?.classList.contains('open')) {
        _closeModeMenu();
        modeTrigger?.focus();
      }
    });

    document.getElementById('home-clock-format-btn')?.addEventListener('click', () => {
      _prefs.hour12 = !_prefs.hour12;
      _syncToolbarState();
      _savePrefs();
      renderClockTick();
    });

    document.getElementById('home-clock-sec-btn')?.addEventListener('click', () => {
      _prefs.showSeconds = !_prefs.showSeconds;
      _syncToolbarState();
      _savePrefs();
      renderClockTick();
    });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && _tickTimer) renderClockTick();
    });
  }

  _syncPrefsFromServer();
}
