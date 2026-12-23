// ==========================================================================
// static/js/movie.js  -  Cinema & TV Streaming Module (Odysseus Cinema)
// Option B: Native high-performance streaming with Hls.js
// ==========================================================================

import * as Modals from './modalManager.js';
import { makeWindowDraggable } from './windowDrag.js';
import uiModule from './ui.js';

let _open = false;
let _wasInPlayerViewBeforeLeave = false;
let _currentTab = 'home'; // 'home' | 'movies' | 'series' | 'watchlist' | 'history'
let _currentView = 'home'; // 'home' | 'catalog' | 'detail' | 'player' | 'history' | 'watchlist'
let _homeDataCache = null;
let _activeGenre = '';
let _searchQuery = '';
let _currentPage = 1;
let _totalPages = 1;
let _currentDetail = null;
let _currentPlaying = null;
let _hlsInstance = null;
let _resolveTimer = null;
let _hlsScriptLoading = null;
let _embedMode = false;
let _embedClockTime = 0;
let _embedClockDuration = 0;
let _embedClockPlaying = false;
let _embedClockLastTickMs = 0;
let _embedHasPostMessage = false;
let _embedSubTimer = null;
let _embedHistorySaveLastMs = 0;
let _embedPostMessageBound = false;
let _embedIframeFsTipPending = false;
let _embedManualPaused = false;
const HISTORY_KEY = 'odysseus_cinema_history';
const WATCHLIST_KEY = 'odysseus_cinema_watchlist';
const _loadedItemsMap = new Map();

function _getContainer() {
  return document.getElementById('cinema-container');
}

// ── Icons ─────────────────────────────────────────────────────────────────
const ICONS = {
  home: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>`,
  tag: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>`,
  chevronDown: `<svg class="movie-genre-chevron" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="6 9 12 15 18 9"/></svg>`,
  chevronLeft: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="15 18 9 12 15 6"/></svg>`,
  chevronRight: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 18 15 12 9 6"/></svg>`,
  clapper: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18"/><line x1="7" y1="2" x2="7" y2="22"/><line x1="17" y1="2" x2="17" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="2" y1="7" x2="7" y2="7"/><line x1="2" y1="17" x2="7" y2="17"/><line x1="17" y1="17" x2="22" y2="17"/><line x1="17" y1="7" x2="22" y2="7"/></svg>`,
  film: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18"/><line x1="7" y1="2" x2="7" y2="22"/><line x1="17" y1="2" x2="17" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/></svg>`,
  tv: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="7" width="20" height="15" rx="2" ry="2"/><polyline points="17 2 12 7 7 2"/></svg>`,
  anime: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2C9.5 5 9.5 8 12 10c2.5-2 2.5-5 0-8zm-2 10c-3-2.5-6-2.5-8 .5 3 2.5 6 2.5 8-.5zm4 0c2 3 5 3 8 0-2-3-5-3-8 0zm-5 2c-1 3 0 6 3 8 1-3 0-6-3-8zm6 0c-3 2-4 5-3 8 3-2 4-5 3-8z" fill="currentColor"/></svg>`,
  history: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`,
  heart: `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>`,
  heartOutline: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>`,
  heartFilled: `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>`,
  search: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="10" cy="10" r="7"/><path d="M21 21l-4.35-4.35"/></svg>`,
  play: `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>`,
  pause: `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>`,
  back: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>`,
  trash: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`,
  star: `<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`,
  subtitles: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M7 15h4M15 15h2M7 11h2M13 11h4"/></svg>`,
  prev: `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="19 20 9 12 19 4 19 20"/><line x1="5" y1="19" x2="5" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg>`,
  next: `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" y1="5" x2="19" y2="19" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg>`,
  minimize: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`,
  expand: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`,
  close: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
  download: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
  drag: `<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><circle cx="8.5" cy="5" r="1.8"/><circle cx="15.5" cy="5" r="1.8"/><circle cx="8.5" cy="12" r="1.8"/><circle cx="15.5" cy="12" r="1.8"/><circle cx="8.5" cy="19" r="1.8"/><circle cx="15.5" cy="19" r="1.8"/></svg>`
};

// ── Subtitle Styling & Customization Preferences ────────────────────────────
const SUB_PREFS_KEY = 'odysseus_subtitle_prefs';
const DEFAULT_SUB_PREFS = {
  enabled: true,
  fontSize: 20,
  color: '#ffeb3b', // Kuning Bioskop / Netflix
  bgStyle: 'outline', // 'outline' | 'semi' | 'solid' | 'none'
  fontWeight: '600',
  fontFamily: 'sans-serif'
};

let _subPrefs = getSubtitlePrefs();

function getSubtitlePrefs() {
  try {
    const raw = localStorage.getItem(SUB_PREFS_KEY);
    return raw ? { ...DEFAULT_SUB_PREFS, ...JSON.parse(raw) } : { ...DEFAULT_SUB_PREFS };
  } catch (e) {
    return { ...DEFAULT_SUB_PREFS };
  }
}

function saveSubtitlePrefs(prefs) {
  try {
    localStorage.setItem(SUB_PREFS_KEY, JSON.stringify(prefs));
  } catch (e) {}
}

// Global Custom Subtitle Presentation State (Bypasses Windows 11 Closed Caption Hijack)
window._currentSubCues = [];
window._currentSubDelay = 0.0;
window._subPrefs = _subPrefs;

export function parseVttCues(text) {
  const out = [];
  if (!text) return out;
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  if (lines[0] && lines[0].startsWith('WEBVTT')) i = 1;
  let start = -1, end = -1, buf = [];

  const cleanAss = (s) => String(s || '').replace(/\{[^}]*\}/g, '').replace(/\\N/g, '\n').replace(/\\n/g, '\n').replace(/\\h/g, ' ');
  const parseTime = (s) => {
    const m = /^(?:(\d+):)?([0-5]?\d):([0-5]\d)(?:[.,](\d{1,3}))?$/.exec((s || '').trim());
    if (!m) return -1;
    const ms = m[4] ? parseInt((m[4] + '000').slice(0, 3), 10) : 0;
    return (m[1] ? parseInt(m[1], 10) * 3600 : 0) + parseInt(m[2], 10) * 60 + parseInt(m[3], 10) + ms / 1000;
  };

  const flush = () => {
    if (start >= 0 && end > start && buf.length) {
      const cleaned = buf.map(cleanAss).join('\n').split('\n').map(x => x.trim()).filter(Boolean);
      if (cleaned.length) {
        const escFn = (window.uiModule && window.uiModule.esc) ? window.uiModule.esc : (x => x.replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m])));
        const html = cleaned.map(escFn).join('<br>');
        out.push({ start, end, html });
      }
    }
    start = -1; end = -1; buf = [];
  };

  for (; i < lines.length; i++) {
    const ln = lines[i].trim();
    if (!ln) { flush(); continue; }
    if (ln.includes('-->')) {
      flush();
      const p = ln.split('-->');
      start = parseTime(p[0]);
      end = parseTime((p[1] || '').trim().split(' ')[0]);
      continue;
    }
    if (/^(NOTE|STYLE|REGION)/.test(ln)) continue;
    if (start >= 0) buf.push(ln);
  }
  flush();
  return out;
}
window.parseVttCues = parseVttCues;

export function setMovieSubtitleCues(cues, delay = 0.0) {
  window._currentSubCues = Array.isArray(cues) ? cues : [];
  window._currentSubDelay = parseFloat(delay) || 0.0;
  if (_embedMode && !_embedHasPostMessage && window._currentSubCues.length > 0 && !_embedClockPlaying && !_embedManualPaused) {
    setEmbedClockState(_getCurrentPlaybackClockTime(), true);
    return;
  }
  paintMovieSubtitles();
  syncEmbedClockUI();
}
window.setMovieSubtitleCues = setMovieSubtitleCues;

// ── Movie Subtitle Engine (Multi-Provider Search, Upload, Track Switcher, Delay) ──
let _currentMovieSubContext = {
  title: '',
  imdbId: '',
  tmdbId: '',
  season: 0,
  episode: 0,
  contentType: 'movie',
  subtitles: [],
  activeProvider: 'all',
};

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
}

function showMovieToast(msg, duration = 3000) {
  if (window.uiModule && window.uiModule.showToast) {
    window.uiModule.showToast(msg);
  } else {
    let t = document.getElementById('movie-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'movie-toast';
      t.style.cssText = 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);background:rgba(18,24,38,0.92);backdrop-filter:blur(8px);border:1px solid rgba(255,255,255,0.15);color:#fff;padding:8px 16px;border-radius:8px;font-size:0.8rem;font-weight:600;z-index:999999;box-shadow:0 8px 24px rgba(0,0,0,0.5);transition:opacity 0.2s;pointer-events:none;';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.style.opacity = '1';
    t.style.display = 'block';
    clearTimeout(t._timer);
    t._timer = setTimeout(() => {
      t.style.opacity = '0';
      setTimeout(() => { t.style.display = 'none'; }, 200);
    }, duration);
  }
}

export function adjustMovieSubDelay(delta) {
  window._currentSubDelay = Math.round(((window._currentSubDelay || 0.0) + delta) * 100) / 100;
  const valEl = document.getElementById('movie-sub-delay-val');
  if (valEl) {
    const sign = window._currentSubDelay > 0 ? '+' : '';
    valEl.textContent = `${sign}${window._currentSubDelay.toFixed(2)}s`;
  }
  paintMovieSubtitles();
  const sign = window._currentSubDelay > 0 ? '+' : '';
  showMovieToast(`Delay Subtitle: ${sign}${window._currentSubDelay.toFixed(2)}s`);
}
window.adjustMovieSubDelay = adjustMovieSubDelay;

export function setMovieSubDelay(val) {
  window._currentSubDelay = parseFloat(val) || 0.0;
  const valEl = document.getElementById('movie-sub-delay-val');
  if (valEl) valEl.textContent = '0.0s';
  paintMovieSubtitles();
  showMovieToast('Delay Subtitle di-reset ke 0.0s');
}
window.setMovieSubDelay = setMovieSubDelay;

export async function loadAndApplyMovieSubtitleTrack(url, label = '') {
  if (!url || url === '__none__' || url === '__search_online__' || url === '__upload_file__') {
    setMovieSubtitleCues([], 0.0);
    return;
  }
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const txt = await r.text();
    const cues = parseVttCues(txt);
    setMovieSubtitleCues(cues, window._currentSubDelay || 0.0);
    if (label) showMovieToast(`Subtitle dimuat: ${label}`);
  } catch (err) {
    console.warn('[movie] failed to load track:', err);
    showMovieToast('Gagal memuat track subtitle: ' + err.message);
  }
}
window.loadAndApplyMovieSubtitleTrack = loadAndApplyMovieSubtitleTrack;

function _getCurrentPlaybackClockTime() {
  if (_embedMode) {
    let t = _embedClockTime;
    if (_embedClockPlaying && _embedClockLastTickMs > 0) {
      t += (performance.now() - _embedClockLastTickMs) / 1000;
    }
    if (_embedClockDuration > 0 && t > _embedClockDuration) {
      t = _embedClockDuration;
    }
    return Math.max(0, t);
  }
  const video = document.getElementById('movie-player-video');
  return video ? (video.currentTime || 0) : 0;
}

function _formatEmbedClock(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => (n < 10 ? '0' + n : String(n));
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function syncEmbedClockUI() {
  const cur = _getCurrentPlaybackClockTime();
  const formatted = _formatEmbedClock(cur);
  const group = document.getElementById('movie-embed-sub-sync-group');
  if (!group) return;
  group.style.display = _embedMode ? 'flex' : 'none';
  if (!_embedMode) return;

  const badge = document.getElementById('movie-embed-sync-badge');
  const valEl = document.getElementById('movie-embed-clock-val');
  const toggleBtn = document.getElementById('movie-embed-clock-toggle');
  if (valEl) {
    valEl.textContent = _embedClockDuration > 0
      ? `${formatted} / ${_formatEmbedClock(_embedClockDuration)}`
      : formatted;
  }
  if (badge) {
    badge.textContent = _embedHasPostMessage ? 'Auto Sync (Embed)' : 'Manual Timer';
  }
  if (toggleBtn) {
    toggleBtn.textContent = _embedClockPlaying ? 'Pause' : 'Play';
    toggleBtn.classList.toggle('active', _embedClockPlaying);
  }
}

function setEmbedClockState(nextTime, playing = _embedClockPlaying) {
  _embedClockTime = Math.max(0, Number(nextTime) || 0);
  _embedClockLastTickMs = performance.now();
  _embedClockPlaying = !!playing;
  paintMovieSubtitles();
  syncEmbedClockUI();
}

function stopEmbedSubtitleLoop() {
  if (_embedSubTimer) {
    clearInterval(_embedSubTimer);
    _embedSubTimer = null;
  }
}

function startEmbedSubtitleLoop() {
  stopEmbedSubtitleLoop();
  _embedSubTimer = setInterval(() => {
    if (!_embedMode) return;
    paintMovieSubtitles();
    syncEmbedClockUI();
  }, 200);
}

function handleEmbedPostMessage(event) {
  if (!_embedMode || !event || !event.data) return;

  let payload = event.data;
  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    if (!trimmed.startsWith('{')) return;
    try {
      payload = JSON.parse(trimmed);
    } catch (_) {
      return;
    }
  }
  if (!payload || typeof payload !== 'object') return;

  if (payload.type === 'PLAYER_EVENT' && payload.data && typeof payload.data === 'object') {
    const d = payload.data;
    _embedHasPostMessage = true;
    const t = Number(d.currentTime);
    const dur = Number(d.duration);
    if (Number.isFinite(t) && t >= 0) {
      _embedClockTime = t;
      _embedClockLastTickMs = performance.now();
    }
    if (Number.isFinite(dur) && dur > 0) {
      _embedClockDuration = dur;
    }
    if (d.event === 'play') {
      _embedClockPlaying = true;
      _embedClockLastTickMs = performance.now();
    } else if (d.event === 'pause' || d.event === 'ended') {
      _embedClockPlaying = false;
    } else if (d.event === 'timeupdate' && !_embedClockPlaying && Number.isFinite(t) && t > 0) {
      _embedClockPlaying = true;
      _embedClockLastTickMs = performance.now();
    }

    paintMovieSubtitles();
    syncEmbedClockUI();

    const now = Date.now();
    if (_currentPlaying && _embedClockDuration > 0 && now - _embedHistorySaveLastMs > 3500) {
      _embedHistorySaveLastMs = now;
      saveWatchHistoryItem({
        ..._currentPlaying,
        id: _currentPlaying.contentId || _currentPlaying.id,
        contentId: _currentPlaying.contentId || _currentPlaying.id,
        contentType: _currentPlaying.contentType || (_currentPlaying.isSeries ? 'episode' : 'movie'),
        currentTime: Math.floor(_embedClockTime),
        duration: Math.floor(_embedClockDuration),
      });
    }
    return;
  }

  if (payload.type === 'MEDIA_DATA' && payload.data && typeof payload.data === 'object') {
    const d = payload.data;
    const tmdbKey = _currentPlaying && _currentPlaying.tmdbId ? String(_currentPlaying.tmdbId) : '';
    const entry = (tmdbKey && d[tmdbKey]) || Object.values(d).find(v => v && typeof v === 'object' && v.progress);
    if (entry && entry.progress) {
      const watched = Number(entry.progress.watched);
      const dur = Number(entry.progress.duration);
      if (Number.isFinite(watched) && watched >= 0) {
        _embedHasPostMessage = true;
        const cur = _getCurrentPlaybackClockTime();
        if (!_embedClockPlaying || Math.abs(cur - watched) > 1.5) {
          _embedClockTime = watched;
          _embedClockLastTickMs = performance.now();
        }
      }
      if (Number.isFinite(dur) && dur > 0) {
        _embedClockDuration = dur;
      }
      paintMovieSubtitles();
      syncEmbedClockUI();
    }
    return;
  }

  // Fallback for JWPlayer / PlayerJS / generic HTML5 iframe bridges
  const evName = payload.event || payload.type;
  const rawPos = payload.currentTime ?? payload.position ?? (payload.data && (payload.data.currentTime ?? payload.data.position ?? payload.data.seconds));
  const rawDur = payload.duration ?? (payload.data && payload.data.duration);
  if (evName === 'time' || evName === 'timeupdate' || evName === 'play' || evName === 'pause' || evName === 'ended' || evName === 'seek' || evName === 'seeked') {
    const pos = Number(rawPos);
    const dur = Number(rawDur);
    if (Number.isFinite(pos) && pos >= 0) {
      _embedHasPostMessage = true;
      _embedClockTime = pos;
      _embedClockLastTickMs = performance.now();
    }
    if (Number.isFinite(dur) && dur > 0) {
      _embedClockDuration = dur;
    }
    if (evName === 'play') {
      _embedClockPlaying = true;
      _embedClockLastTickMs = performance.now();
    } else if (evName === 'pause' || evName === 'ended') {
      _embedClockPlaying = false;
    } else if ((evName === 'time' || evName === 'timeupdate') && Number.isFinite(pos) && pos > 0) {
      _embedHasPostMessage = true;
      _embedClockPlaying = true;
      _embedClockLastTickMs = performance.now();
    }
    if (_embedHasPostMessage) {
      paintMovieSubtitles();
      syncEmbedClockUI();
    }
  }
}

function initEmbedPostMessageListener() {
  if (_embedPostMessageBound) return;
  _embedPostMessageBound = true;
  window.addEventListener('message', handleEmbedPostMessage);
  window.addEventListener('blur', () => {
    setTimeout(() => {
      if (!_embedMode || _embedHasPostMessage || _embedClockPlaying || _embedManualPaused) return;
      const active = document.activeElement;
      if (active && active.id === 'movie-player-iframe') {
        setEmbedClockState(_getCurrentPlaybackClockTime(), true);
      }
    }, 60);
  });
}

export function initMovieSubtitleTracks(playback, meta) {
  const prevCid = _currentMovieSubContext ? String(_currentMovieSubContext.contentId || _currentMovieSubContext.imdbId || '') : '';
  const nextCid = String((meta && meta.contentId) || playback.imdbId || (meta && meta.imdbId) || '');

  _currentMovieSubContext = {
    contentId: (meta && meta.contentId) || '',
    title: playback.title || meta.title || '',
    imdbId: playback.imdbId || meta.imdbId || '',
    tmdbId: playback.tmdbId || meta.tmdbId || '',
    season: meta.season || 0,
    episode: meta.episode || 0,
    contentType: meta.contentType || 'movie',
    subtitles: playback.subtitles || [],
    activeProvider: 'all',
  };

  const sel = document.getElementById('movie-sub-track-select');
  if (!sel) return;

  // Preserve an already-loaded track when switching between servers for the same title
  if (prevCid && nextCid && prevCid === nextCid && window._currentSubCues && window._currentSubCues.length > 0 && sel.options.length > 0) {
    sel.style.display = 'inline-block';
    paintMovieSubtitles();
    return;
  }

  sel.innerHTML = '';
  sel.style.display = 'inline-block';

  let firstTrackUrl = '';
  const cdnSubs = (playback.subtitles && Array.isArray(playback.subtitles)) ? playback.subtitles : [];

  cdnSubs.forEach((sub, idx) => {
    const tUrl = sub.url || sub.path;
    if (!tUrl) return;
    const opt = document.createElement('option');
    opt.value = tUrl;
    const label = sub.label || sub.language || (idx === 0 ? 'Bahasa Indonesia' : `Track ${idx + 1}`);
    opt.textContent = `[Stream] ${label}`;
    sel.appendChild(opt);
    if (!firstTrackUrl) firstTrackUrl = tUrl;
  });

  // Action options
  const searchOpt = document.createElement('option');
  searchOpt.value = '__search_online__';
  searchOpt.textContent = '🔍 Search Online';
  sel.appendChild(searchOpt);

  const uploadOpt = document.createElement('option');
  uploadOpt.value = '__upload_file__';
  uploadOpt.textContent = '📁 Upload File';
  sel.appendChild(uploadOpt);

  if (firstTrackUrl) {
    sel.value = firstTrackUrl;
    sel._lastTrackVal = firstTrackUrl;
    loadAndApplyMovieSubtitleTrack(firstTrackUrl);
  } else {
    const noneOpt = document.createElement('option');
    noneOpt.value = '__none__';
    noneOpt.textContent = 'Off';
    sel.insertBefore(noneOpt, sel.firstChild);
    sel.value = '__none__';
    sel._lastTrackVal = '__none__';
  }
}
window.initMovieSubtitleTracks = initMovieSubtitleTracks;

export function isAnimeActive() {
  if (typeof window !== 'undefined' && window._currentAnimePlaying) return true;
  const cur = getCurrentPlaying();
  if (cur && (cur.isAnime || cur.contentType === 'anime')) return true;
  return _currentTab === 'anime';
}
window.isAnimeActive = isAnimeActive;

export function openMovieSubSearchModal(initialQuery = '') {
  openMovieSubSearchModalForced(initialQuery);
}
window.openMovieSubSearchModal = openMovieSubSearchModal;

export function openMovieSubSearchModalForced(initialQuery = '') {
  const modal = document.getElementById('movie-sub-search-modal');
  const input = document.getElementById('mssm-search-input');
  if (!modal) return;

  const defaultQuery = (initialQuery || _currentMovieSubContext.title || '').trim();
  if (input) input.value = defaultQuery;
  modal.classList.remove('hidden');

  executeMovieSubSearch(defaultQuery);
}
window.openMovieSubSearchModalForced = openMovieSubSearchModalForced;

export async function executeMovieSubSearch(query) {
  const statusEl = document.getElementById('mssm-status');
  const listEl = document.getElementById('mssm-results-list');
  if (!listEl) return;

  listEl.innerHTML = '';
  if (statusEl) {
    statusEl.classList.remove('hidden');
    statusEl.textContent = 'Searching subtitles...';
  }

  const inputEl = document.getElementById('mssm-search-input');
  const rawInput = (query !== undefined && query !== null && String(query).trim() !== '')
    ? String(query).trim()
    : (inputEl ? inputEl.value.trim() : '');
  const defaultTitle = (_currentMovieSubContext.title || '').trim();
  const q = rawInput || defaultTitle;

  // IMPORTANT: Jika pengguna mengetik kata kunci pencarian baru yang berbeda dari judul aktif,
  // JANGAN kirim imdb_id / tmdb_id / season lama agar API provider tidak mengunci hasil ke film sebelumnya!
  const isCustomNameSearch = Boolean(rawInput && rawInput.toLowerCase() !== defaultTitle.toLowerCase());
  const imdbId = isCustomNameSearch ? '' : (_currentMovieSubContext.imdbId || '');
  const tmdbId = isCustomNameSearch ? '' : (_currentMovieSubContext.tmdbId || '');
  const season = isCustomNameSearch ? 0 : (_currentMovieSubContext.season || 0);
  const ep = isCustomNameSearch ? 0 : (_currentMovieSubContext.episode || 0);
  const provider = _currentMovieSubContext.activeProvider || 'all';

  if (isCustomNameSearch) {
    _currentMovieSubContext.title = q;
  }

  try {
    const params = new URLSearchParams({
      q: q,
      title: q,
      imdb_id: imdbId,
      tmdb_id: tmdbId,
      season: String(season),
      ep: String(ep),
      lang: 'id',
      provider: provider,
    });

    const res = await fetch(`/api/movie/subtitles/external?${params.toString()}`);
    const json = await res.json();
    const data = json.data || {};
    const items = Array.isArray(data.items) ? data.items : [];

    if (items.length === 0) {
      if (statusEl) {
        statusEl.textContent = 'No subtitles found. Try different keywords or sources.';
      }
      return;
    }

    if (statusEl) {
      statusEl.textContent = `Found ${items.length} subtitles. Click "Apply" to load:`;
    }

    items.forEach(it => {
      const provTag = it.source || 'OpenSubtitles';
      const badgeCls = provTag.toLowerCase().includes('subsource') ? 'subsource' : (provTag.toLowerCase().includes('subdl') ? 'subdl' : 'opensub');
      const filename = it.filename || `Subtitle #${it.file_id || ''}`;
      const ext = filename.split('.').pop().toUpperCase() || 'SRT';
      const authorText = it.author ? ` · by ${it.author}` : '';
      const dlText = it.downloads ? ` · ${it.downloads} downloads` : '';

      const itemDiv = document.createElement('div');
      itemDiv.className = 'mssm-item';
      itemDiv.innerHTML = `
        <div class="mssm-info">
          <div class="mssm-item-title" title="${escapeHtml(filename)}">${escapeHtml(filename)}</div>
          <div class="mssm-meta-row">
            <span class="mssm-badge ${badgeCls}">${provTag}</span>
            <span class="mssm-badge" style="background:color-mix(in srgb, var(--fg) 10%, transparent);color:var(--fg);">${ext}</span>
            <span class="mssm-meta-text">${escapeHtml(it.lang_label || 'Indonesian')}${escapeHtml(authorText)}${dlText}</span>
          </div>
        </div>
        <button type="button" class="mssm-apply-btn">Apply</button>
      `;

      const applyBtn = itemDiv.querySelector('.mssm-apply-btn');
      applyBtn.addEventListener('click', async () => {
        applyBtn.disabled = true;
        applyBtn.textContent = 'Loading...';
        showMovieToast(`Loading subtitle from ${provTag}...`);

        try {
          const payload = {
            file_id: it.file_id,
            url: it.url,
            backup_url: it.backup_url,
            source: it.source,
            filename: it.filename,
            lang: it.lang || 'id',
          };

          const mergeRes = await fetch('/api/movie/player/sub_external_merge', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const mergeJson = await mergeRes.json();
          if (mergeJson && mergeJson.success && mergeJson.data) {
            const data = mergeJson.data;
            const newTrackUrl = data.url;
            const label = `[${provTag}] ${it.filename || data.label || 'Subtitle'}`;

            const sel = document.getElementById('movie-sub-track-select');
            if (sel) {
              const opt = document.createElement('option');
              opt.value = newTrackUrl;
              opt.textContent = label;
              sel.insertBefore(opt, sel.firstChild);
              sel.value = newTrackUrl;
              sel._lastTrackVal = newTrackUrl;
            }

            await loadAndApplyMovieSubtitleTrack(newTrackUrl, label);
            if (window.animeModule && typeof window.animeModule.loadAndApplySubtitleTrack === 'function') {
              try { window.animeModule.loadAndApplySubtitleTrack(newTrackUrl); } catch (_) {}
            }
            showMovieToast(`${provTag} subtitle loaded.`);

            const modal = document.getElementById('movie-sub-search-modal');
            if (modal) modal.classList.add('hidden');
          } else {
            throw new Error((mergeJson && mergeJson.error) || 'Failed to process subtitle');
          }
        } catch (err) {
          console.error('[movie] apply sub failed:', err);
          showMovieToast('Failed to load subtitle: ' + err.message);
          applyBtn.disabled = false;
          applyBtn.textContent = 'Apply';
        }
      });

      listEl.appendChild(itemDiv);
    });
  } catch (err) {
    console.error('[movie] search sub error:', err);
    if (statusEl) statusEl.textContent = 'Failed to search subtitles: ' + err.message;
  }
}
window.executeMovieSubSearch = executeMovieSubSearch;

export async function handleMovieCustomSubFileUpload(file) {
  if (!file) return;
  showMovieToast('Membaca file subtitle...');
  const reader = new FileReader();
  reader.onload = async (e) => {
    try {
      const text = e.target.result;
      if (!text || !text.trim()) throw new Error('File kosong');

      const cues = parseVttCues(text);
      if (!cues.length) throw new Error('Tidak ada cue waktu yang valid di dalam file');

      const payload = {
        text: text,
        filename: file.name,
        lang: 'id',
        label: `📁 [Lokal] ${file.name}`,
      };

      const res = await fetch('/api/movie/player/sub_custom', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      const customUrl = (json && json.data && json.data.url) ? json.data.url : '';

      setMovieSubtitleCues(cues, window._currentSubDelay || 0.0);

      const sel = document.getElementById('movie-sub-track-select');
      if (sel) {
        const opt = document.createElement('option');
        opt.value = customUrl || `custom:${Date.now()}`;
        opt.textContent = `📁 [Local] ${file.name}`;
        sel.insertBefore(opt, sel.firstChild);
        sel.value = opt.value;
        sel._lastTrackVal = opt.value;
      }

      showMovieToast(`Local subtitle active (${cues.length} lines)`);
    } catch (err) {
      console.error('[movie] upload sub error:', err);
      showMovieToast('Failed to load file: ' + err.message);
    }
  };
  reader.readAsText(file);
}
window.handleMovieCustomSubFileUpload = handleMovieCustomSubFileUpload;

export function paintMovieSubtitles() {
  const video = document.getElementById('movie-player-video');
  const textEl = document.getElementById('movie-sub-text');
  const overlay = document.getElementById('movie-sub-overlay');
  if (!textEl || !overlay || (!_embedMode && !video)) return;

  if (window._subPrefs && window._subPrefs.enabled === false) {
    if (textEl.innerHTML !== '') textEl.innerHTML = '';
    textEl._lastHtml = '';
    overlay.style.display = 'none';
    return;
  }

  const cues = window._currentSubCues || [];
  if (!cues.length) {
    if (textEl.innerHTML !== '') textEl.innerHTML = '';
    textEl._lastHtml = '';
    overlay.style.display = 'none';
    return;
  }

  const curTime = _getCurrentPlaybackClockTime() - (window._currentSubDelay || 0.0);
  const activeParts = [];
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    if (curTime >= c.start && curTime <= c.end) {
      if (!activeParts.includes(c.html)) activeParts.push(c.html);
    }
  }

  const newHtml = activeParts.join('<br>');
  if (textEl._lastHtml !== newHtml) {
    textEl.innerHTML = newHtml;
    textEl._lastHtml = newHtml;
    overlay.style.display = newHtml ? 'flex' : 'none';
  }
}
window.paintMovieSubtitles = paintMovieSubtitles;

function updateVideoTextTracks() {
  const video = document.getElementById('movie-player-video');
  if (!video || !video.textTracks) return;
  // Sembunyikan native text tracks agar Windows 11 Captions tidak terpanggil
  for (let i = 0; i < video.textTracks.length; i++) {
    video.textTracks[i].mode = 'disabled';
  }
}

export function applySubtitleStyles(prefs) {
  _subPrefs = prefs || _subPrefs;
  window._subPrefs = _subPrefs;

  // 1. Terapkan langsung ke elemen DOM presentation overlay (Kebal dari pembajakan Windows 11)
  const overlay = document.getElementById('movie-sub-overlay');
  const textEl = document.getElementById('movie-sub-text');

  if (overlay && textEl) {
    if (_subPrefs.enabled === false) {
      overlay.style.display = 'none';
      textEl.innerHTML = '';
    } else {
      overlay.style.display = textEl.innerHTML ? 'flex' : 'none';
      textEl.style.fontSize = `${_subPrefs.fontSize || 20}px`;
      textEl.style.color = _subPrefs.color || '#ffeb3b';
      textEl.style.fontWeight = String(_subPrefs.fontWeight || '600');
      textEl.style.fontFamily = _subPrefs.fontFamily || 'sans-serif';

      if (_subPrefs.bgStyle === 'outline') {
        textEl.style.background = 'transparent';
        textEl.style.backgroundColor = 'transparent';
        textEl.style.textShadow = '-2px -2px 0 #000, 2px -2px 0 #000, -2px 2px 0 #000, 2px 2px 0 #000, 0 0 6px #000';
      } else if (_subPrefs.bgStyle === 'solid') {
        textEl.style.background = '#000000';
        textEl.style.backgroundColor = '#000000';
        textEl.style.textShadow = 'none';
      } else if (_subPrefs.bgStyle === 'none') {
        textEl.style.background = 'transparent';
        textEl.style.backgroundColor = 'transparent';
        textEl.style.textShadow = '0 1px 2px rgba(0, 0, 0, 0.6)';
      } else {
        // Default / Semi-box
        textEl.style.background = 'rgba(0, 0, 0, 0.72)';
        textEl.style.backgroundColor = 'rgba(0, 0, 0, 0.72)';
        textEl.style.textShadow = '0 2px 4px rgba(0, 0, 0, 0.9)';
      }
    }
  }

  // 2. Suppress browser native cues
  let styleEl = document.getElementById('movie-sub-dynamic-style');
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = 'movie-sub-dynamic-style';
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = `
    .movie-player-video::cue,
    video::cue,
    :fullscreen video::cue,
    video:fullscreen::cue,
    video:-webkit-full-screen::cue,
    video::-webkit-media-text-track-container,
    video::-webkit-media-text-track-display {
      visibility: hidden !important;
      opacity: 0 !important;
      background: transparent !important;
      color: transparent !important;
      font-size: 0px !important;
      height: 0 !important;
      line-height: 0 !important;
      display: none !important;
    }
  `;

  updateSubtitlePreviewBox(_subPrefs);
}
window.applySubtitleStyles = applySubtitleStyles;

function updateSubtitlePreviewBox(prefs) {
  const preview = document.getElementById('movie-sub-preview-text');
  if (!preview) return;

  preview.style.fontSize = `${prefs.fontSize}px`;
  preview.style.color = prefs.color;
  preview.style.fontWeight = prefs.fontWeight || '600';
  preview.style.fontFamily = prefs.fontFamily || 'sans-serif';
  preview.style.opacity = prefs.enabled === false ? '0.25' : '1';

  if (prefs.bgStyle === 'outline') {
    preview.style.background = 'transparent';
    preview.style.backgroundColor = 'transparent';
    preview.style.textShadow = '-2px -2px 0 #000, 2px -2px 0 #000, -2px 2px 0 #000, 2px 2px 0 #000, 0 0 6px #000';
  } else if (prefs.bgStyle === 'semi') {
    preview.style.background = 'rgba(0, 0, 0, 0.65)';
    preview.style.backgroundColor = 'rgba(0, 0, 0, 0.65)';
    preview.style.textShadow = '0 2px 4px rgba(0, 0, 0, 0.9)';
  } else if (prefs.bgStyle === 'solid') {
    preview.style.background = 'rgba(0, 0, 0, 0.95)';
    preview.style.backgroundColor = 'rgba(0, 0, 0, 0.95)';
    preview.style.textShadow = 'none';
  } else if (prefs.bgStyle === 'none') {
    preview.style.background = 'transparent';
    preview.style.backgroundColor = 'transparent';
    preview.style.textShadow = '0 1px 2px rgba(0, 0, 0, 0.6)';
  }
}

// ── Dynamic HLS.js Loader ──────────────────────────────────────────────────
function ensureHlsLoaded() {
  if (typeof window !== 'undefined' && window.Hls) {
    return Promise.resolve(window.Hls);
  }
  if (_hlsScriptLoading) return _hlsScriptLoading;

  _hlsScriptLoading = new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = '/static/js/vendor/hls.min.js';
    script.async = true;
    script.onload = () => resolve(window.Hls);
    script.onerror = () => {
      const cdnScript = document.createElement('script');
      cdnScript.src = 'https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js';
      cdnScript.async = true;
      cdnScript.onload = () => resolve(window.Hls);
      cdnScript.onerror = () => resolve(window.Hls);
      document.head.appendChild(cdnScript);
    };
    document.head.appendChild(script);
  });
  return _hlsScriptLoading;
}

let _turnstileScriptLoading = null;
let _turnstileCancelHandler = null;
let _turnstileWidgetId = null;
let _idlixPlaybackRunId = 0;

function ensureTurnstileScriptLoaded() {
  if (typeof window !== 'undefined' && window.turnstile && typeof window.turnstile.render === 'function') {
    return Promise.resolve(window.turnstile);
  }
  if (_turnstileScriptLoading) return _turnstileScriptLoading;

  _turnstileScriptLoading = new Promise((resolve, reject) => {
    const cbName = '__owsOnTurnstileApiReady';
    window[cbName] = () => {
      resolve(window.turnstile);
    };
    const script = document.createElement('script');
    script.src = `https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=${cbName}`;
    script.async = true;
    script.defer = true;
    const existingNonce = document.querySelector('script[nonce]');
    if (existingNonce && existingNonce.nonce) {
      script.nonce = existingNonce.nonce;
    }
    script.onerror = () => {
      _turnstileScriptLoading = null;
      reject(new Error('Gagal memuat skrip Cloudflare Turnstile.'));
    };
    document.head.appendChild(script);
  });
  return _turnstileScriptLoading;
}

function _isLightThemeActive() {
  const docEl = document.documentElement;
  const body = document.body;
  if (docEl && docEl.getAttribute('data-theme') === 'light') return true;
  if (body && (body.classList.contains('light-mode') || body.classList.contains('theme-light'))) return true;
  return false;
}

function closeTurnstileModal(cancelReason = '') {
  if (cancelReason && typeof _turnstileCancelHandler === 'function') {
    const fn = _turnstileCancelHandler;
    _turnstileCancelHandler = null;
    fn(cancelReason);
    return;
  }
  const modal = document.getElementById('movie-turnstile-modal');
  const slot = document.getElementById('mtm-widget-slot');
  if (_turnstileWidgetId !== null && typeof window !== 'undefined' && window.turnstile && typeof window.turnstile.remove === 'function') {
    try { window.turnstile.remove(_turnstileWidgetId); } catch (_) {}
  }
  _turnstileWidgetId = null;
  if (slot) slot.innerHTML = '';
  if (modal) modal.classList.add('hidden');
}

export function promptTurnstileVerification(challenge, deviceId = '', options = {}) {
  const modal = document.getElementById('movie-turnstile-modal');
  const slot = document.getElementById('mtm-widget-slot');
  const statusEl = document.getElementById('mtm-status');
  const errorEl = document.getElementById('mtm-error');
  const retryBtn = document.getElementById('mtm-retry-btn');
  const fallbackBtn = document.getElementById('mtm-fallback-btn');
  const cancelBtn = document.getElementById('mtm-cancel-btn');
  const closeBtn = document.getElementById('mtm-close-btn');

  const siteKey = String((challenge && challenge.siteKey) || '').trim();
  const action = String((challenge && challenge.action) || 'play').trim() || 'play';
  const originUrl = String((challenge && challenge.originUrl) || '').trim();
  const hasFallback = Boolean(options && options.hasFallback);

  if (!siteKey) {
    return Promise.resolve({ status: 'error', code: 'missing_site_key' });
  }

  const hasDesktopBridge = Boolean(
    typeof window !== 'undefined' &&
    window.pywebview &&
    window.pywebview.api &&
    typeof window.pywebview.api.verify_turnstile === 'function'
  );
  const isCrossOriginChallenge = Boolean(
    originUrl &&
    typeof window !== 'undefined' &&
    window.location &&
    !originUrl.startsWith(window.location.origin)
  );

  // If modal DOM is absent, use desktop bridge directly when available
  if (!modal || !slot) {
    if (hasDesktopBridge && isCrossOriginChallenge) {
      return window.pywebview.api.verify_turnstile(siteKey, action, originUrl, deviceId || '');
    }
    return Promise.resolve({ status: 'error', code: 'modal_unavailable' });
  }

  const prevFocus = document.activeElement;

  return new Promise((resolve) => {
    let settled = false;
    let pollTimer = null;

    const cleanup = () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      _turnstileCancelHandler = null;
      document.removeEventListener('keydown', onKeyDown, true);
      if (_turnstileWidgetId !== null && window.turnstile && typeof window.turnstile.remove === 'function') {
        try { window.turnstile.remove(_turnstileWidgetId); } catch (_) {}
      }
      _turnstileWidgetId = null;
      slot.innerHTML = '';
      modal.classList.add('hidden');
      if (prevFocus && typeof prevFocus.focus === 'function') {
        try { prevFocus.focus(); } catch (_) {}
      }
    };

    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(outcome);
    };

    _turnstileCancelHandler = (reason) => {
      finish({ status: reason === 'fallback' ? 'fallback' : 'cancelled' });
    };

    const showError = (msg) => {
      if (errorEl) {
        errorEl.textContent = msg;
        errorEl.classList.remove('hidden');
      }
      if (retryBtn) retryBtn.classList.remove('hidden');
      if (fallbackBtn) {
        fallbackBtn.classList.toggle('hidden', !hasFallback);
      }
    };

    const startAttempt = async () => {
      if (settled) return;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (_turnstileWidgetId !== null && window.turnstile && typeof window.turnstile.remove === 'function') {
        try { window.turnstile.remove(_turnstileWidgetId); } catch (_) {}
      }
      _turnstileWidgetId = null;
      slot.innerHTML = '';
      if (errorEl) {
        errorEl.textContent = '';
        errorEl.classList.add('hidden');
      }
      if (retryBtn) retryBtn.classList.add('hidden');
      if (fallbackBtn) {
        fallbackBtn.classList.toggle('hidden', !hasFallback);
      }

      if (hasDesktopBridge && isCrossOriginChallenge) {
        slot.textContent = 'Menunggu penyelesaian verifikasi pada jendela popup OWS...';
        if (statusEl) {
          statusEl.textContent = 'Selesaikan kotak Cloudflare Turnstile di jendela verifikasi yang muncul.';
        }
        try {
          const res = await window.pywebview.api.verify_turnstile(siteKey, action, originUrl, deviceId || '');
          if (settled) return;
          if (res && res.status === 'ok' && res.token) {
            finish({ status: 'ok', token: res.token });
            return;
          }
          if (res && res.status === 'cancelled') {
            showError('Jendela verifikasi ditutup sebelum selesai. Klik Coba Verifikasi Lagi atau pilih Server Cadangan.');
            if (statusEl) statusEl.textContent = 'Verifikasi belum diselesaikan.';
            return;
          }
          showError(`Verifikasi gagal (${(res && res.code) || 'turnstile_error'}). Silakan ulangi.`);
        } catch (err) {
          if (!settled) {
            showError(`Gagal membuka jendela verifikasi: ${err.message || err}`);
          }
        }
        return;
      }

      if (statusEl) {
        statusEl.textContent = 'Memuat widget verifikasi Cloudflare Turnstile...';
      }

      try {
        const ts = await ensureTurnstileScriptLoaded();
        if (settled) return;
        if (!ts || typeof ts.render !== 'function') {
          showError('Widget Cloudflare Turnstile tidak tersedia.');
          return;
        }
        if (statusEl) {
          statusEl.textContent = 'Centang kotak verifikasi di atas untuk melanjutkan pemutaran.';
        }
        _turnstileWidgetId = ts.render(slot, {
          sitekey: siteKey,
          action: action,
          theme: _isLightThemeActive() ? 'light' : 'dark',
          appearance: 'always',
          callback: (token) => {
            if (token) {
              finish({ status: 'ok', token: String(token) });
            }
          },
          'error-callback': (code) => {
            const codeStr = String(code || 'turnstile_error');
            if (codeStr.startsWith('1102')) {
              showError('Domain siteKey terkunci ke origin provider. Jalankan melalui aplikasi desktop OWS (launcher.py), klik Uji Turnstile, atau pilih Server Cadangan.');
            } else {
              showError(`Verifikasi Turnstile gagal (${codeStr}). Klik Coba Verifikasi Lagi.`);
            }
          },
          'expired-callback': () => {
            showError('Token verifikasi kedaluwarsa. Klik Coba Verifikasi Lagi.');
          }
        });

        pollTimer = setInterval(() => {
          if (settled || _turnstileWidgetId === null) return;
          try {
            const resp = ts.getResponse ? ts.getResponse(_turnstileWidgetId) : '';
            if (resp) {
              finish({ status: 'ok', token: String(resp) });
            }
          } catch (_) {}
        }, 400);
      } catch (err) {
        if (!settled) {
          showError(err.message || 'Gagal memuat skrip Cloudflare Turnstile.');
        }
      }
    };

    const onKeyDown = (e) => {
      if (modal.classList.contains('hidden')) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish({ status: 'cancelled' });
        return;
      }
      if (e.key === 'Tab') {
        const focusables = Array.from(
          modal.querySelectorAll('button:not(.hidden):not(:disabled), [tabindex]:not([tabindex="-1"])')
        );
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    if (retryBtn) {
      retryBtn.onclick = () => startAttempt();
    }
    if (fallbackBtn) {
      fallbackBtn.onclick = () => finish({ status: 'fallback' });
    }
    if (cancelBtn) {
      cancelBtn.onclick = () => finish({ status: 'cancelled' });
    }
    if (closeBtn) {
      closeBtn.onclick = () => finish({ status: 'cancelled' });
    }

    modal.classList.remove('hidden');
    document.addEventListener('keydown', onKeyDown, true);
    if (cancelBtn) {
      setTimeout(() => { try { cancelBtn.focus(); } catch (_) {} }, 30);
    }
    startAttempt();
  });
}
window.promptTurnstileVerification = promptTurnstileVerification;

function _findFallbackSource(playback, excludeId = 'idlix_hls') {
  if (!playback || !Array.isArray(playback.sources)) return null;
  return playback.sources.find(s => s && s.id !== excludeId && s.available !== false && s.url) || null;
}

function _activateFallbackSource(playback, fallbackSource, meta) {
  const modal = _getContainer();
  const video = modal ? modal.querySelector('#movie-player-video') : document.getElementById('movie-player-video');
  const overlay = modal ? modal.querySelector('#movie-resolve-overlay') : document.getElementById('movie-resolve-overlay');
  if (overlay) overlay.style.display = 'none';

  const nextPlayback = {
    ...playback,
    activeSource: fallbackSource,
    streamType: fallbackSource.type,
    hlsMasterUrl: fallbackSource.type !== 'embed' ? fallbackSource.url : null,
  };
  if (fallbackSource.type === 'embed') {
    mountEmbedStreamToPlayer(nextPlayback, meta);
  } else {
    mountStreamToVideo(video, nextPlayback, meta);
  }
  showMovieToast(`Beralih ke ${fallbackSource.name}`);
}

export async function runIdlixTurnstilePlaybackFlow(playback, targetSource, meta, options = {}) {
  const runId = ++_idlixPlaybackRunId;
  const isTestMode = Boolean(options && options.testMode);
  const modal = _getContainer();
  if (!modal) return;

  const overlay = modal.querySelector('#movie-resolve-overlay');
  const timerText = modal.querySelector('#movie-resolve-timer');
  const progressFill = modal.querySelector('#movie-progress-bar-fill');
  const resolveTitle = modal.querySelector('#movie-resolve-title');
  const resolveMsg = modal.querySelector('#movie-resolve-msg');
  const video = modal.querySelector('#movie-player-video');
  const topbarSubBtn = modal.querySelector('#movie-topbar-sub');
  const topbarFsBtn = modal.querySelector('#movie-player-fullscreen-btn');
  if (topbarSubBtn) topbarSubBtn.style.display = 'none';
  if (topbarFsBtn) topbarFsBtn.style.display = 'none';
  const fallbackSource = _findFallbackSource(playback, (targetSource && targetSource.id) || 'idlix_hls');

  clearInterval(_resolveTimer);
  if (overlay) overlay.style.display = 'flex';
  if (resolveTitle) {
    resolveTitle.textContent = isTestMode
      ? 'Menyiapkan Sesi Uji Cloudflare Turnstile'
      : 'Menghubungkan ke Server IDLIX Native HLS';
  }
  if (resolveMsg) {
    resolveMsg.textContent = 'Mengambil gateToken pemutaran dan jadwal hitung mundur server...';
  }
  if (timerText) timerText.textContent = '...';
  if (progressFill) progressFill.style.width = '8%';

  try {
    await ensureHlsLoaded();
    if (runId !== _idlixPlaybackRunId) return;

    const params = new URLSearchParams({
      contentType: meta.contentType || (meta.isSeries ? 'episode' : 'movie'),
      contentId: String(meta.contentId || meta.id || 'sandbox'),
      contentTitle: meta.title || '',
      ...(meta.slug ? { slug: String(meta.slug) } : {}),
      season: String(meta.seasonNumber || 1),
      episode: String(meta.episodeNumber || 1),
      ...(meta.tmdbId ? { tmdbId: String(meta.tmdbId) } : {}),
      ...(meta.imdbId ? { imdbId: String(meta.imdbId) } : {}),
      ...(isTestMode ? { testMode: '1' } : {}),
    });

    const prepRes = await fetch(`/api/movie/playback/idlix/prepare?${params.toString()}`);
    const prepData = await prepRes.json().catch(() => ({}));
    if (runId !== _idlixPlaybackRunId) return;

    if (!prepRes.ok) {
      throw new Error(prepData.detail || `Gagal membuka sesi IDLIX (HTTP ${prepRes.status})`);
    }

    // Immediate 60-minute cache hit
    if (prepData.status === 'ready' && prepData.playback && prepData.playback.hlsMasterUrl) {
      const readyPb = prepData.playback;
      const resolvedSrc = {
        ...(targetSource || { id: 'idlix_hls', name: 'Server 1: IDLIX Native HLS (Turnstile)', type: 'hls', available: true }),
        gateRequired: false,
        url: readyPb.hlsMasterUrl,
        rawUrl: readyPb.rawHlsUrl || '',
      };
      const mergedSources = Array.isArray(playback && playback.sources)
        ? playback.sources.map(s => (s.id === resolvedSrc.id ? resolvedSrc : s))
        : [resolvedSrc];
      if (overlay) overlay.style.display = 'none';
      mountStreamToVideo(
        video,
        {
          ...playback,
          ...readyPb,
          activeSource: resolvedSrc,
          sources: mergedSources,
          streamType: 'hls',
        },
        meta
      );
      return;
    }

    // Server-synchronized gate countdown
    const totalSec = Math.max(0, Number(prepData.countdownSec) || 0);
    if (totalSec > 0) {
      let left = totalSec;
      if (resolveTitle) resolveTitle.textContent = 'Membuka Kunci Stream Native HLS';
      if (resolveMsg) resolveMsg.textContent = 'Menunggu sinkronisasi waktu gate server sebelum klaim sesi...';
      if (timerText) timerText.textContent = `${left}s`;
      if (progressFill) progressFill.style.width = '10%';

      await new Promise((doneWait) => {
        const started = Date.now();
        const totalMs = totalSec * 1000;
        clearInterval(_resolveTimer);
        _resolveTimer = setInterval(() => {
          if (runId !== _idlixPlaybackRunId) {
            clearInterval(_resolveTimer);
            doneWait();
            return;
          }
          const elapsed = Date.now() - started;
          left = Math.max(0, totalSec - Math.floor(elapsed / 1000));
          if (timerText) timerText.textContent = `${left}s`;
          if (progressFill) {
            progressFill.style.width = `${Math.min(92, 10 + (elapsed / totalMs) * 82)}%`;
          }
          if (elapsed >= totalMs) {
            clearInterval(_resolveTimer);
            doneWait();
          }
        }, 250);
      });
    }

    if (runId !== _idlixPlaybackRunId) return;
    if (timerText) timerText.textContent = '0s';
    if (progressFill) progressFill.style.width = '94%';

    let verificationToken = '';
    let promptCount = 0;
    let activeChallenge = prepData.verification;

    if (activeChallenge && activeChallenge.required && activeChallenge.siteKey) {
      promptCount++;
      if (resolveMsg) resolveMsg.textContent = 'Menunggu penyelesaian verifikasi Cloudflare Turnstile oleh pengguna...';
      const vRes = await promptTurnstileVerification(activeChallenge, prepData.deviceId || '', {
        hasFallback: Boolean(fallbackSource),
      });
      if (runId !== _idlixPlaybackRunId) return;
      if (vRes.status === 'fallback' && fallbackSource) {
        _activateFallbackSource(playback, fallbackSource, meta);
        return;
      }
      if (vRes.status !== 'ok' || !vRes.token) {
        throw new Error('Verifikasi Cloudflare Turnstile dibatalkan.');
      }
      verificationToken = vRes.token;
    }

    // Claim session (with automatic re-prompt if server returns VERIFICATION_REQUIRED)
    let claimedPlayback = null;
    for (let claimTry = 0; claimTry < 2; claimTry++) {
      if (resolveTitle) resolveTitle.textContent = 'Mengklaim Playlist Master HLS';
      if (resolveMsg) resolveMsg.textContent = 'Menukar token sesi pemutaran dengan stream CDN...';

      const claimRes = await fetch('/api/movie/playback/idlix/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: prepData.sessionId,
          ...(verificationToken ? { verificationToken } : {}),
        }),
      });
      const claimJson = await claimRes.json().catch(() => ({}));
      if (runId !== _idlixPlaybackRunId) return;

      if (!claimRes.ok) {
        throw new Error(claimJson.detail || `Gagal mengklaim stream HLS (HTTP ${claimRes.status})`);
      }

      if (claimJson.status === 'verification_required' && claimJson.verification && promptCount < 2) {
        promptCount++;
        verificationToken = '';
        const retryVerif = await promptTurnstileVerification(claimJson.verification, claimJson.deviceId || prepData.deviceId || '', {
          hasFallback: Boolean(fallbackSource),
        });
        if (runId !== _idlixPlaybackRunId) return;
        if (retryVerif.status === 'fallback' && fallbackSource) {
          _activateFallbackSource(playback, fallbackSource, meta);
          return;
        }
        if (retryVerif.status !== 'ok' || !retryVerif.token) {
          throw new Error('Verifikasi Cloudflare Turnstile dibatalkan.');
        }
        verificationToken = retryVerif.token;
        continue;
      }

      if (claimJson.status === 'ok' && claimJson.hlsMasterUrl) {
        claimedPlayback = claimJson;
        break;
      }

      throw new Error(claimJson.error || claimJson.detail || 'Gagal memperoleh URL master HLS.');
    }

    if (!claimedPlayback) {
      throw new Error('Verifikasi keamanan diperlukan untuk memutar stream ini.');
    }

    const updatedSource = {
      ...(targetSource || { id: 'idlix_hls', name: 'Server 1: IDLIX Native HLS (Turnstile)', type: 'hls', available: true }),
      available: true,
      gateRequired: false,
      statusText: 'Tersedia',
      url: claimedPlayback.hlsMasterUrl,
      rawUrl: claimedPlayback.rawHlsUrl || '',
    };
    const existingSources = Array.isArray(playback && playback.sources) && playback.sources.length > 0
      ? playback.sources.map(s => (s.id === updatedSource.id ? updatedSource : s))
      : [updatedSource];
    const existingSubs = Array.isArray(playback && playback.subtitles) ? playback.subtitles : [];
    const claimedSubs = Array.isArray(claimedPlayback.subtitles) ? claimedPlayback.subtitles : [];

    if (progressFill) progressFill.style.width = '100%';
    if (timerText) timerText.textContent = 'Siap';
    if (resolveTitle) resolveTitle.textContent = 'Stream Native HLS Siap';
    if (resolveMsg) resolveMsg.textContent = 'Memulai pemutaran master HLS...';

    setTimeout(() => {
      if (runId !== _idlixPlaybackRunId) return;
      if (overlay) overlay.style.display = 'none';
      mountStreamToVideo(
        video,
        {
          ...(playback || {}),
          ...claimedPlayback,
          title: claimedPlayback.title || meta.title || 'Video',
          streamType: 'hls',
          gateRequired: false,
          activeSource: updatedSource,
          sources: existingSources,
          subtitles: claimedSubs.length ? claimedSubs : existingSubs,
        },
        meta
      );
    }, 220);
  } catch (err) {
    clearInterval(_resolveTimer);
    if (runId !== _idlixPlaybackRunId) return;
    console.warn('[Cinema] IDLIX Turnstile playback notice:', err);

    if (fallbackSource && !isTestMode) {
      showMovieToast(`${err.message || 'Server 1 terkendala'}. Beralih ke ${fallbackSource.name}...`);
      _activateFallbackSource(playback, fallbackSource, meta);
      return;
    }

    if (resolveTitle) resolveTitle.textContent = 'Pemutaran Belum Dimulai';
    if (resolveMsg) resolveMsg.textContent = err.message || 'Gagal memverifikasi sesi pemutaran.';
    if (timerText) timerText.textContent = 'Batal';
    if (progressFill) progressFill.style.width = '0%';
    showMovieToast(err.message || 'Pemutaran dibatalkan.');
  }
}
window.runIdlixTurnstilePlaybackFlow = runIdlixTurnstilePlaybackFlow;

export function startTurnstileSandboxTest() {
  openPanel();
  const sandboxMeta = {
    id: 'turnstile-sandbox',
    contentId: 'turnstile-sandbox',
    contentType: 'movie',
    slug: 'turnstile-sandbox',
    title: 'Uji Native HLS + Cloudflare Turnstile',
    isSeries: false,
  };
  _currentPlaying = sandboxMeta;
  switchView('player');
  const modal = _getContainer();
  if (modal) {
    const titleEl = modal.querySelector('#movie-player-title');
    if (titleEl) titleEl.textContent = sandboxMeta.title;
  }
  stopPlayback(false);
  const sandboxSource = {
    id: 'idlix_hls',
    name: 'Server 1: IDLIX Native HLS (Turnstile Sandbox)',
    type: 'hls',
    available: true,
    gateRequired: true,
    url: null,
  };
  const sandboxPlayback = {
    status: 'ok',
    streamType: 'hls',
    gateRequired: true,
    title: sandboxMeta.title,
    activeSource: sandboxSource,
    sources: [sandboxSource],
    subtitles: [],
  };
  return runIdlixTurnstilePlaybackFlow(sandboxPlayback, sandboxSource, sandboxMeta, { testMode: true });
}
window.startTurnstileSandboxTest = startTurnstileSandboxTest;

// ── Watch History Helpers ──────────────────────────────────────────────────
function getWatchHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
}

function saveWatchHistoryItem(item) {
  try {
    let list = getWatchHistory();
    const itemId = item.contentId || item.id;
    // remove existing if same id (string-safe comparison)
    list = list.filter(x => String(x.id) !== String(itemId) && String(x.contentId) !== String(itemId));
    list.unshift({
      ...item,
      id: itemId,
      contentId: itemId,
      contentType: item.contentType || (item.isSeries ? 'episode' : 'movie'),
      updatedAt: Date.now()
    });
    // keep at most 30 items
    if (list.length > 30) list = list.slice(0, 30);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
  } catch (e) {
    console.warn('[Cinema] Failed to save history:', e);
  }
}

function removeWatchHistoryItem(id) {
  try {
    let list = getWatchHistory().filter(x => String(x.id) !== String(id) && String(x.contentId) !== String(id));
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
    renderHistory();
  } catch (e) {}
}

function clearAllWatchHistory() {
  try {
    localStorage.removeItem(HISTORY_KEY);
    renderHistory();
  } catch (e) {}
}

// ── Watchlist Helpers ──────────────────────────────────────────────────────
function getWatchlist() {
  try {
    const raw = localStorage.getItem(WATCHLIST_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
}

function isInWatchlist(slugOrId, secondaryId) {
  const list = getWatchlist();
  const s1 = String(slugOrId || '');
  const s2 = String(secondaryId || '');
  return list.some(x => {
    const xSlug = String(x.slug || '');
    const xId = String(x.id || '');
    const xContentId = String(x.contentId || '');
    return (s1 && (xSlug === s1 || xId === s1 || xContentId === s1)) ||
           (s2 && (xSlug === s2 || xId === s2 || xContentId === s2));
  });
}

function addToWatchlist(item) {
  try {
    let list = getWatchlist();
    const itemId = String(item.id || item.contentId || item.slug);
    const itemSlug = String(item.slug || itemId);

    // Filter out if already in list to avoid duplicates
    list = list.filter(x => {
      const xId = String(x.id || x.contentId || '');
      const xSlug = String(x.slug || '');
      return xId !== itemId && xSlug !== itemSlug;
    });

    const isAnime = !!item.isAnime || item.contentType === 'anime';
    const isSeries = !isAnime && (!!item.isSeries || item.contentType === 'tv_series' || item.contentType === 'series');
    const title = item.title || item.name || 'Tanpa Judul';
    const resolvedPoster = item.poster && (item.poster.startsWith('http') || item.poster.startsWith('data:') || item.poster.startsWith('/'))
      ? item.poster
      : (typeof getPosterUrl === 'function' ? getPosterUrl(item.posterPath || item.poster) : (item.poster || ''));

    list.unshift({
      id: itemId,
      contentId: itemId,
      slug: itemSlug,
      title: title,
      poster: resolvedPoster,
      posterPath: item.posterPath || item.poster || '',
      rating: item.rating || (item.voteAverage ? parseFloat(item.voteAverage).toFixed(1) : (item.score ? Number(item.score).toFixed(1) : 'N/A')),
      voteAverage: item.voteAverage || item.rating || item.score,
      year: item.year || (item.releaseDate || item.firstAirDate || '').slice(0, 4),
      quality: item.quality || (isAnime ? 'ANIME' : (isSeries ? 'SERIES' : 'HD')),
      contentType: isAnime ? 'anime' : (isSeries ? 'tv_series' : 'movie'),
      isAnime: isAnime,
      isSeries: isSeries,
      overview: item.overview || item.synopsis || '',
      addedAt: Date.now()
    });

    localStorage.setItem(WATCHLIST_KEY, JSON.stringify(list));
    if (uiModule && uiModule.showToast) {
      uiModule.showToast(`❤️ Ditambahkan ke Watchlist: ${title}`);
    }
  } catch (e) {
    console.warn('[Cinema] Failed to add to watchlist:', e);
  }
}

function removeFromWatchlist(slugOrId) {
  try {
    const s = String(slugOrId || '');
    let list = getWatchlist();
    const removedItem = list.find(x => String(x.slug) === s || String(x.id) === s || String(x.contentId) === s);
    list = list.filter(x => String(x.slug) !== s && String(x.id) !== s && String(x.contentId) !== s);
    localStorage.setItem(WATCHLIST_KEY, JSON.stringify(list));

    if (uiModule && uiModule.showToast) {
      const title = removedItem ? (removedItem.title || removedItem.name) : 'Tayangan';
      uiModule.showToast(`Dihapus dari Watchlist: ${title}`);
    }
  } catch (e) {
    console.warn('[Cinema] Failed to remove from watchlist:', e);
  }
}

function toggleWatchlist(item) {
  const idOrSlug = item.slug || item.id || item.contentId;
  if (isInWatchlist(idOrSlug, item.id)) {
    removeFromWatchlist(idOrSlug);
    return false;
  } else {
    addToWatchlist(item);
    return true;
  }
}

if (typeof window !== 'undefined') {
  window.movieWatchlist = {
    getWatchlist,
    isInWatchlist,
    addToWatchlist,
    removeFromWatchlist,
    toggleWatchlist,
  };
}

function clearAllWatchlist() {
  try {
    localStorage.removeItem(WATCHLIST_KEY);
    renderWatchlist();
    if (uiModule && uiModule.showToast) {
      uiModule.showToast('Watchlist berhasil dibersihkan.');
    }
  } catch (e) {}
}

// ── Poster & Backdrop URL Resolution ──────────────────────────────────────
function getPosterUrl(path) {
  if (!path) {
    return 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300" viewBox="0 0 200 300"><rect width="200" height="300" fill="%2313161d"/><text x="50%" y="50%" fill="%236b7280" font-size="14" font-family="sans-serif" text-anchor="middle">No Poster</text></svg>';
  }
  if (path.startsWith('http')) return path;
  return `https://image.tmdb.org/t/p/w342${path.startsWith('/') ? '' : '/'}${path}`;
}

function getBackdropUrl(path) {
  if (!path) return '';
  if (path.startsWith('http')) return path;
  return `https://image.tmdb.org/t/p/w1280${path.startsWith('/') ? '' : '/'}${path}`;
}

function getLogoUrl(path) {
  if (!path) return '';
  if (path.startsWith('http')) return path;
  return `https://image.tmdb.org/t/p/w500${path.startsWith('/') ? '' : '/'}${path}`;
}

// ── API Fetchers ──────────────────────────────────────────────────────────
async function fetchCatalog(type = 'movies', page = 1, genre = '') {
  const endpoint = type === 'series' ? '/api/movie/series' : '/api/movie/movies';
  const params = new URLSearchParams({ page: String(page), limit: '24' });
  if (genre) params.append('genre', genre);

  const res = await fetch(`${endpoint}?${params.toString()}`);
  if (!res.ok) throw new Error(`HTTP error ${res.status}`);
  return await res.json();
}

async function searchContent(query, page = 1) {
  const res = await fetch(`/api/movie/search?q=${encodeURIComponent(query)}`);
  if (!res.ok) throw new Error(`HTTP error ${res.status}`);
  return await res.json();
}

async function fetchGenres() {
  const res = await fetch('/api/movie/genres');
  if (!res.ok) return [];
  const data = await res.json();
  return Array.isArray(data) ? data : (data.data || []);
}

async function fetchMovieDetail(slug) {
  const res = await fetch(`/api/movie/detail/${encodeURIComponent(slug)}`);
  if (!res.ok) throw new Error(`Detail HTTP error ${res.status}`);
  return await res.json();
}

async function fetchSeriesDetail(slug) {
  const res = await fetch(`/api/movie/series/${encodeURIComponent(slug)}`);
  if (!res.ok) throw new Error(`Series HTTP error ${res.status}`);
  return await res.json();
}

async function fetchSeasonDetail(slug, season) {
  const res = await fetch(`/api/movie/series/${encodeURIComponent(slug)}/season/${encodeURIComponent(season)}`);
  if (!res.ok) throw new Error(`Season HTTP error ${res.status}`);
  return await res.json();
}

async function resolvePlaybackStream(contentType, contentId, contentTitle, slug, seasonNumber = 1, episodeNumber = 1, tmdbId = null, imdbId = null) {
  const params = new URLSearchParams({
    contentType,
    contentId,
    contentTitle: contentTitle || '',
    ...(slug ? { slug } : {}),
    season: String(seasonNumber || 1),
    episode: String(episodeNumber || 1),
    ...(tmdbId ? { tmdbId: String(tmdbId) } : {}),
    ...(imdbId ? { imdbId: String(imdbId) } : {})
  });
  const res = await fetch(`/api/movie/playback/resolve?${params.toString()}`);
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.detail || `Gagal memuat stream (HTTP ${res.status})`);
  }
  return await res.json();
}

// ── Build / Ensure Cinema Container (Dedicated Window View like Home) ─────
function _ensureContainer() {
  let container = document.getElementById('cinema-container');
  if (container && container._cinemaInitialized) {
    return container;
  }

  if (!container) {
    container = document.createElement('main');
    container.id = 'cinema-container';
    container.className = 'cinema-container hidden';
    container.setAttribute('aria-label', 'Cinema Dashboard');

    const chatContainer = document.getElementById('chat-container');
    if (chatContainer && chatContainer.parentNode) {
      chatContainer.parentNode.insertBefore(container, chatContainer);
    } else {
      document.body.appendChild(container);
    }
  }

  const modal = container;

  // If container is already populated from index.html, skip rewriting innerHTML
  if (!modal.querySelector('#movie-grid')) {
    modal.innerHTML = `
      <!-- Cinema Topbar (Dedicated Window Navigation) -->
      <header class="cinema-topbar">

        <!-- Navigation Tabs -->
        <div class="movie-tabs">
          <button type="button" class="movie-tab-btn active" data-tab="home">
            ${ICONS.home} <span>Home</span>
          </button>
          <button type="button" class="movie-tab-btn" data-tab="movies">
            ${ICONS.film} <span>Film</span>
          </button>
          <button type="button" class="movie-tab-btn" data-tab="series">
            ${ICONS.tv} <span>Serial TV</span>
          </button>
          <button type="button" class="movie-tab-btn" data-tab="anime" id="movie-tab-anime">
            ${ICONS.anime} <span>Anime</span>
          </button>
          <button type="button" class="movie-tab-btn" data-tab="watchlist">
            ${ICONS.heart} <span>Watchlist</span>
          </button>
          <button type="button" class="movie-tab-btn" data-tab="history">
            ${ICONS.history} <span>Riwayat</span>
          </button>
          <button type="button" class="movie-tab-btn movie-tab-playing" id="movie-tab-now-playing" data-tab="now-playing" style="display:none;" title="Kembali ke Layar Penuh Player">
            <span class="movie-playing-dot"></span>
            <span>Sedang Diputar</span>
          </button>
        </div>

        <!-- Search Box & Right Controls -->
        <div class="cinema-header-right">
          <!-- Genre Dropdown in Topbar -->
          <div class="movie-genre-dropdown" id="movie-genre-dropdown">
            <button type="button" class="movie-genre-dropdown-btn" id="movie-genre-dropdown-btn" aria-haspopup="true" aria-expanded="false" title="Pilih Genre">
              ${ICONS.tag}
              <span class="movie-genre-current" id="movie-genre-current-label">Semua Genre</span>
              ${ICONS.chevronDown}
            </button>
            <div class="movie-genre-menu" id="movie-genre-menu" role="menu"></div>
          </div>

          <button type="button" class="movie-page-btn movie-turnstile-test-btn" id="movie-turnstile-test-btn" title="Uji pemutaran native HLS dengan verifikasi Cloudflare Turnstile">
            <span>Uji Turnstile</span>
          </button>

          <div class="movie-search-box">
            <button type="button" class="movie-search-submit" id="movie-search-submit" title="Search" aria-label="Search">${ICONS.search}</button>
            <input type="text" id="movie-search-input" placeholder="Cari film atau serial tv..." autocomplete="off">
            <button type="button" class="movie-search-clear" id="movie-search-clear" style="display:none;">✕</button>
          </div>

        </div>
      </header>

      <!-- Genre Pills Bar -->
      <div class="movie-genre-bar" id="movie-genre-bar">
        <button type="button" class="movie-genre-pill active" data-genre="">Semua Genre</button>
      </div>

      <!-- Modal Body (Viewports) -->
      <div class="movie-modal-body" id="movie-modal-body">
        
        <!-- View 0: Home Shelves -->
        <div class="movie-view active" id="movie-view-home">
          <div class="cinema-home-loading" id="cinema-home-loading">
            <div class="movie-spinner"></div>
            <span>Memuat rekomendasi dan tayangan trending...</span>
          </div>
          <div class="cinema-shelves-container" id="cinema-shelves-container"></div>
        </div>

        <!-- View 1: Catalog Grid -->
        <div class="movie-view" id="movie-view-catalog">
          <div class="movie-catalog-header">
            <div class="movie-catalog-header-left">
              <h3 class="movie-catalog-title" id="movie-catalog-heading">Film Terbaru & Populer</h3>
              <span class="movie-catalog-meta" id="movie-catalog-meta">Memuat...</span>
            </div>
            <div class="movie-catalog-header-right">
              <div class="movie-genre-dropdown" id="movie-genre-dropdown">
                <button type="button" class="movie-genre-dropdown-btn" id="movie-genre-dropdown-btn" aria-haspopup="true" aria-expanded="false" title="Pilih Genre">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>
                  <span class="movie-genre-current" id="movie-genre-current-label">Semua Genre</span>
                  <svg class="movie-genre-chevron" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="6 9 12 15 18 9"/></svg>
                </button>
                <div class="movie-genre-menu" id="movie-genre-menu" role="menu"></div>
              </div>
            </div>
          </div>

          <div class="movie-grid" id="movie-grid"></div>

          <!-- Pagination -->
          <div class="movie-pagination" id="movie-pagination">
            <button type="button" class="movie-page-btn" id="movie-prev-page">← Sebelumnya</button>
            <span class="movie-page-indicator" id="movie-page-indicator">Halaman 1</span>
            <button type="button" class="movie-page-btn" id="movie-next-page">Selanjutnya →</button>
          </div>
        </div>

        <!-- View 2: Detail View -->
        <div class="movie-view" id="movie-view-detail">
          <button type="button" class="movie-detail-back-btn" id="movie-detail-back">
            ${ICONS.back} <span>Kembali ke Katalog</span>
          </button>
          <div id="movie-detail-content" style="margin-top:14px;"></div>
        </div>

        <!-- View 3: Player View -->
        <div class="movie-view" id="movie-view-player">
          <div class="movie-player-topbar">
            <span class="movie-mini-drag-handle" title="Geser pemutar video" style="display:none;">${ICONS.drag}</span>
            <button type="button" class="movie-detail-back-btn" id="movie-player-back">
              ${ICONS.back} <span>Back</span>
            </button>
            <h4 class="movie-player-title" id="movie-player-title">Now Playing</h4>
            <div class="movie-player-actions-group" style="display:flex;align-items:center;gap:6px;">
              <button type="button" class="movie-page-btn movie-topbar-nav-btn" id="movie-topbar-prev-ep" title="Previous Episode" style="display:none;">
                ${ICONS.prev}
                <span>Prev</span>
              </button>
              <button type="button" class="movie-page-btn movie-topbar-nav-btn" id="movie-topbar-next-ep" title="Next Episode" style="display:none;">
                <span>Next</span>
                ${ICONS.next}
              </button>
              <button type="button" class="movie-page-btn movie-topbar-download-btn movie-topbar-icon-btn" id="movie-topbar-download" title="Download Film / Episode" aria-label="Download">
                ${ICONS.download}
              </button>
              <button type="button" class="movie-page-btn movie-topbar-sub-btn movie-topbar-icon-btn" id="movie-topbar-sub" title="Subtitles & Sync" aria-label="Subtitles" style="display:none;">
                ${ICONS.subtitles}
              </button>
              <button type="button" class="movie-page-btn movie-topbar-fs-btn movie-topbar-icon-btn" id="movie-player-fullscreen-btn" title="Layar Penuh dengan Subtitle (F)" aria-label="Layar Penuh" style="display:none;">
                <svg class="fs-icon-enter" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>
                <svg class="fs-icon-exit" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="display:none;"><path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"/></svg>
              </button>
              <select class="movie-sub-track-select movie-server-select" id="movie-server-select" title="Server / Source" style="display:none;"></select>
            </div>
            <div class="movie-mini-player-actions" id="movie-mini-player-actions" style="display:none;">
              <button type="button" class="movie-mini-btn" id="movie-mini-play-btn" title="Play / Pause">
                <span class="mini-icon-play">${ICONS.play}</span>
                <span class="mini-icon-pause" style="display:none;">${ICONS.pause}</span>
              </button>
              <button type="button" class="movie-mini-btn" id="movie-mini-expand-btn" title="Expand">
                ${ICONS.expand}
              </button>
              <button type="button" class="movie-mini-btn movie-mini-close-btn" id="movie-mini-close-btn" title="Close">
                ${ICONS.close}
              </button>
            </div>
          </div>

          <div class="movie-player-wrapper" id="movie-player-wrapper" style="margin-top:10px;">
            <video class="movie-player-video" id="movie-player-video" playsinline crossorigin="anonymous"></video>
            <iframe class="movie-player-iframe" id="movie-player-iframe" style="display:none;width:100%;height:100%;min-height:520px;border:none;border-radius:12px;background:#000;" allowfullscreen allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"></iframe>
            
            <!-- Center Ripple Feedback (Play / Pause / Seek) -->
            <div class="movie-center-feedback" id="movie-center-feedback" aria-hidden="true">
              <div class="movie-feedback-icon"></div>
              <div class="movie-feedback-text"></div>
            </div>

            <!-- Custom Subtitle Presentation Overlay -->
            <div class="movie-sub-overlay" id="movie-sub-overlay" aria-live="polite">
              <span class="movie-sub-text" id="movie-sub-text"></span>
            </div>

            <!-- Embed Fullscreen Floating Toolbar (Visible only in Embed Wrapper Fullscreen) -->
            <div class="movie-embed-fs-bar" id="movie-embed-fs-bar">
              <button type="button" class="movie-embed-fs-btn" id="movie-embed-fs-sub-btn" title="Subtitles & Sync" aria-label="Subtitles">
                ${ICONS.subtitles}
              </button>
              <button type="button" class="movie-embed-fs-btn" id="movie-embed-fs-exit-btn" title="Keluar Layar Penuh (Esc / F)" aria-label="Keluar Layar Penuh">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"/></svg>
              </button>
            </div>

            <!-- Floating AniSkip Button (Skip OP/ED) -->
            <button type="button" class="anime-skip-btn" id="anime-skip-btn" style="display:none;" title="Skip (S)">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" y1="5" x2="19" y2="19"/></svg>
              <span id="anime-skip-label">Skip Intro</span>
              <kbd>S</kbd>
            </button>

            <!-- Custom HTML5 Video Player Controls -->
            <div class="movie-custom-controls" id="movie-custom-controls">
              <!-- Scrubber / Progress Bar -->
              <div class="movie-scrubber-wrap" id="movie-scrubber-wrap" title="Seek">
                <div class="movie-scrubber-track" id="movie-scrubber-track">
                  <div class="movie-scrubber-buffer" id="movie-scrubber-buffer"></div>
                  <div class="movie-scrubber-progress" id="movie-scrubber-progress"></div>
                  <div class="movie-scrubber-thumb" id="movie-scrubber-thumb"></div>
                </div>
                <div class="movie-scrubber-tooltip" id="movie-scrubber-tooltip" style="display:none;">00:00</div>
              </div>

              <!-- Bottom Control Action Bar -->
              <div class="movie-controls-bar">
                <!-- Left Actions: Play/Pause, -10s, +10s, Volume, Time -->
                <div class="movie-controls-left">
                  <button type="button" class="movie-ctrl-btn" id="movie-ctrl-play" title="Play / Pause">
                    <svg class="ctrl-icon-play" width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>
                    <svg class="ctrl-icon-pause" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" style="display:none;"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>
                  </button>

                  <button type="button" class="movie-ctrl-btn" id="movie-ctrl-rewind" title="-10s">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 17l-5-5 5-5M18 17l-5-5 5-5"/></svg>
                  </button>

                  <button type="button" class="movie-ctrl-btn" id="movie-ctrl-forward" title="+10s">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 17l5-5-5-5M6 17l5-5-5-5"/></svg>
                  </button>

                  <!-- Volume Group -->
                  <div class="movie-vol-group" id="movie-vol-group">
                    <button type="button" class="movie-ctrl-btn" id="movie-ctrl-vol" title="Mute">
                      <svg class="vol-icon-high" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>
                      <svg class="vol-icon-mute" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="display:none;"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>
                    </button>
                    <div class="movie-vol-slider-wrap">
                      <input type="range" class="movie-vol-slider" id="movie-vol-slider" min="0" max="1" step="0.05" value="1" title="Volume">
                    </div>
                  </div>

                  <!-- Time Counter -->
                  <div class="movie-time-display" id="movie-time-display">
                    <span id="movie-time-current">00:00</span>
                    <span class="movie-time-sep">/</span>
                    <span id="movie-time-duration">00:00</span>
                  </div>
                </div>

                <!-- Right Actions: Subtitle, Speed, Minimize, Fullscreen -->
                <div class="movie-controls-right">
                  <!-- Playback Speed -->
                  <div class="movie-speed-dropdown" id="movie-speed-dropdown">
                    <button type="button" class="movie-ctrl-btn movie-speed-btn" id="movie-ctrl-speed" title="Speed">
                      <span id="movie-speed-label">1x</span>
                    </button>
                    <div class="movie-speed-menu" id="movie-speed-menu" style="display:none;">
                      <button type="button" class="movie-speed-item" data-speed="0.5">0.5x</button>
                      <button type="button" class="movie-speed-item" data-speed="0.75">0.75x</button>
                      <button type="button" class="movie-speed-item active" data-speed="1">1x</button>
                      <button type="button" class="movie-speed-item" data-speed="1.25">1.25x</button>
                      <button type="button" class="movie-speed-item" data-speed="1.5">1.5x</button>
                      <button type="button" class="movie-speed-item" data-speed="2">2x</button>
                    </div>
                  </div>

                  <!-- Subtitle Settings Toggle -->
                  <button type="button" class="movie-ctrl-btn" id="movie-ctrl-sub" title="Subtitles">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M7 15h4M15 15h2M7 11h2M13 11h4"/></svg>
                  </button>

                  <!-- Fullscreen Toggle Button -->
                  <button type="button" class="movie-ctrl-btn" id="movie-ctrl-fullscreen" title="Fullscreen">
                    <svg class="fs-icon-enter" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>
                    <svg class="fs-icon-exit" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="display:none;"><path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"/></svg>
                  </button>
                </div>
              </div>
            </div>
            
            <!-- Subtitle Settings Popover Panel -->
            <div class="movie-sub-panel" id="movie-sub-panel" style="display:none;">
              <div class="movie-sub-header">
                <h5>${ICONS.subtitles} <span>Subtitles</span></h5>
                <div class="movie-sub-header-actions">
                  <button type="button" class="movie-sub-reset-btn" id="movie-sub-reset" title="Reset">Reset</button>
                  <button type="button" class="movie-modal-btn-icon" id="movie-sub-close" title="Close">${ICONS.close}</button>
                </div>
              </div>

              <!-- Subtitle Track Selector -->
              <div class="movie-sub-field-group">
                <div class="movie-sub-label">
                  <span>Subtitle</span>
                  <span class="movie-sub-slider-val" id="movie-sub-track-val" style="font-size:11px;opacity:0.8;">Auto</span>
                </div>
                <select class="movie-sub-select" id="movie-sub-track-select" style="width:100%;margin-top:2px;">
                  <option value="none">Off</option>
                </select>
                <input type="file" id="movie-sub-file-input" accept=".vtt,.srt,.ass,.ssa" style="display:none;" />
              </div>

              <!-- Sync Delay -->
              <div class="movie-sub-field-group">
                <div class="movie-sub-label">
                  <span>Sync</span>
                  <span class="movie-sub-delay-val" id="movie-sub-delay-val">0.0s</span>
                </div>
                <div class="movie-sub-delay-row" style="margin-top:2px;">
                  <button type="button" class="movie-sub-btn-option movie-sub-delay-btn" id="movie-sub-delay-minus" title="Delay -0.25s">-0.25s</button>
                  <button type="button" class="movie-sub-btn-option movie-sub-delay-btn" id="movie-sub-delay-reset" title="Reset offset to 0.0s">0.0s</button>
                  <button type="button" class="movie-sub-btn-option movie-sub-delay-btn" id="movie-sub-delay-plus" title="Advance +0.25s">+0.25s</button>
                </div>
              </div>

              <!-- Embed Clock Sync (Embed Mode) -->
              <div class="movie-sub-field-group" id="movie-embed-sub-sync-group" style="display:none;">
                <div class="movie-sub-label">
                  <span id="movie-embed-sync-badge">Embed Timer</span>
                  <span class="movie-sub-slider-val" id="movie-embed-clock-val">00:00</span>
                </div>
                <div class="movie-sub-delay-row">
                  <button type="button" class="movie-sub-btn-option" id="movie-embed-clock-toggle" title="Start / Pause subtitle timer">Play</button>
                  <button type="button" class="movie-sub-btn-option" id="movie-embed-clock-minus10" title="Back 10s">-10s</button>
                  <button type="button" class="movie-sub-btn-option" id="movie-embed-clock-plus10" title="Forward 10s">+10s</button>
                  <button type="button" class="movie-sub-btn-option" id="movie-embed-clock-reset" title="Reset timer to 00:00">0:00</button>
                </div>
              </div>

              <!-- 0. Status Subtitle -->
              <div class="movie-sub-field-group">
                <div class="movie-sub-label">
                  <span>Show</span>
                </div>
                <div class="movie-sub-btn-group" id="movie-sub-toggle-group">
                  <button type="button" class="movie-sub-btn-option active" data-enabled="true">On</button>
                  <button type="button" class="movie-sub-btn-option" data-enabled="false">Off</button>
                </div>
              </div>

              <!-- 1. Ukuran Font -->
              <div class="movie-sub-field-group">
                <div class="movie-sub-label">
                  <span>Size</span>
                  <span class="movie-sub-slider-val" id="movie-sub-size-val">20px</span>
                </div>
                <div class="movie-sub-slider-row">
                  <input type="range" class="movie-sub-slider" id="movie-sub-size-slider" min="12" max="32" step="1" value="20">
                </div>
                <div class="movie-sub-btn-group" id="movie-sub-size-presets" style="margin-top:2px;">
                  <button type="button" class="movie-sub-btn-option" data-size="14">S</button>
                  <button type="button" class="movie-sub-btn-option" data-size="18">M</button>
                  <button type="button" class="movie-sub-btn-option" data-size="22">L</button>
                  <button type="button" class="movie-sub-btn-option" data-size="28">XL</button>
                </div>
              </div>

              <!-- 2. Warna Teks -->
              <div class="movie-sub-field-group">
                <div class="movie-sub-label">
                  <span>Color</span>
                </div>
                <div class="movie-sub-color-swatches" id="movie-sub-swatches">
                  <div class="movie-sub-swatch" data-color="#ffffff" style="background:#ffffff;" title="White"></div>
                  <div class="movie-sub-swatch active" data-color="#ffeb3b" style="background:#ffeb3b;" title="Yellow"></div>
                  <div class="movie-sub-swatch" data-color="#00e5ff" style="background:#00e5ff;" title="Cyan"></div>
                  <div class="movie-sub-swatch" data-color="#a3e635" style="background:#a3e635;" title="Green"></div>
                </div>
              </div>

              <!-- 3. Gaya Background / Kontras -->
              <div class="movie-sub-field-group">
                <div class="movie-sub-label">
                  <span>Background</span>
                </div>
                <div class="movie-sub-btn-group" id="movie-sub-bg-group">
                  <button type="button" class="movie-sub-btn-option active" data-bg="outline">Outline</button>
                  <button type="button" class="movie-sub-btn-option" data-bg="semi">Dim</button>
                  <button type="button" class="movie-sub-btn-option" data-bg="solid">Solid</button>
                  <button type="button" class="movie-sub-btn-option" data-bg="none">None</button>
                </div>
              </div>

              <!-- 4. Ketebalan Font -->
              <div class="movie-sub-field-group">
                <div class="movie-sub-label">
                  <span>Text</span>
                </div>
                <div class="movie-sub-btn-group" id="movie-sub-weight-group">
                  <button type="button" class="movie-sub-btn-option" data-weight="400">Normal</button>
                  <button type="button" class="movie-sub-btn-option active" data-weight="600">Semi</button>
                  <button type="button" class="movie-sub-btn-option" data-weight="700">Bold</button>
                </div>
              </div>

              <!-- 5. Gaya / Jenis Huruf -->
              <div class="movie-sub-field-group">
                <div class="movie-sub-label">
                  <span>Font</span>
                </div>
                <div class="movie-sub-btn-group" id="movie-sub-font-group">
                  <button type="button" class="movie-sub-btn-option active" data-font="sans-serif">Sans</button>
                  <button type="button" class="movie-sub-btn-option" data-font="Georgia, serif">Serif</button>
                  <button type="button" class="movie-sub-btn-option" data-font="'Fira Code', Consolas, monospace">Mono</button>
                </div>
              </div>
            </div>

            <!-- Subtitle Online Search Modal (Inside Player Wrapper for Fullscreen Compatibility) -->
            <div class="movie-sub-search-modal anime-modal-overlay hidden" id="movie-sub-search-modal" role="dialog" aria-modal="true" aria-label="Search Subtitles">
              <div class="anime-modal-sheet" style="max-width:540px;">
                <div class="anime-modal-head">
                  <h3 class="anime-modal-title">Search Subtitles</h3>
                  <button type="button" class="anime-modal-close-btn" id="mssm-close-btn" title="Close">✕</button>
                </div>
                <div class="anime-modal-body" style="padding:16px;">
                  <div style="display:flex;gap:8px;margin-bottom:12px;">
                    <input type="text" class="anime-search-input" id="mssm-search-input" placeholder="Search title..." style="flex:1;" />
                    <button type="button" class="anime-btn-primary" id="mssm-search-btn" style="padding:0 16px;">Search</button>
                  </div>
                  <div style="display:flex;align-items:center;gap:6px;margin-bottom:12px;font-size:11px;">
                    <span style="opacity:0.6;">Source:</span>
                    <button type="button" class="mssm-pill active" data-provider="all">All</button>
                    <button type="button" class="mssm-pill" data-provider="opensubtitles">OpenSubtitles</button>
                    <button type="button" class="mssm-pill" data-provider="subdl">SubDL</button>
                    <button type="button" class="mssm-pill" data-provider="subsource">Subsource</button>
                  </div>
                  <div class="anime-sub-status" id="mssm-status" style="font-size:12px;margin-bottom:10px;"></div>
                  <div class="mssm-results-list" id="mssm-results-list" style="display:flex;flex-direction:column;gap:8px;max-height:280px;overflow-y:auto;"></div>
                </div>
              </div>
            </div>

            <!-- Interactive Cloudflare Turnstile Verification Modal -->
            <div class="movie-turnstile-modal hidden" id="movie-turnstile-modal" role="dialog" aria-modal="true" aria-labelledby="mtm-title" aria-describedby="mtm-desc">
              <div class="movie-turnstile-card">
                <div class="movie-turnstile-head">
                  <h4 class="movie-turnstile-title" id="mtm-title"><span>Verifikasi Keamanan Pemutaran</span></h4>
                  <button type="button" class="movie-turnstile-close-btn" id="mtm-close-btn" aria-label="Tutup dialog verifikasi" title="Tutup">✕</button>
                </div>
                <div class="movie-turnstile-body">
                  <p class="movie-turnstile-desc" id="mtm-desc">Selesaikan verifikasi Cloudflare Turnstile di bawah ini untuk memulai pemutaran stream native HLS.</p>
                  <div class="movie-turnstile-widget-slot" id="mtm-widget-slot"></div>
                  <div class="movie-turnstile-status" id="mtm-status" aria-live="polite">Memuat widget verifikasi...</div>
                  <div class="movie-turnstile-error hidden" id="mtm-error" role="alert"></div>
                  <div class="movie-turnstile-actions">
                    <button type="button" class="movie-turnstile-btn movie-turnstile-btn-primary hidden" id="mtm-retry-btn">Coba Verifikasi Lagi</button>
                    <button type="button" class="movie-turnstile-btn movie-turnstile-btn-secondary hidden" id="mtm-fallback-btn">Putar Server Cadangan</button>
                    <button type="button" class="movie-turnstile-btn movie-turnstile-btn-ghost" id="mtm-cancel-btn">Batalkan</button>
                  </div>
                </div>
              </div>
            </div>

            <!-- Stream Resolving Overlay -->
            <div class="movie-resolve-overlay" id="movie-resolve-overlay" style="display:none;">
              <div class="movie-resolve-icon">${ICONS.clapper}</div>
              <h4 class="movie-resolve-title" id="movie-resolve-title">Connecting to Stream Server</h4>
              <p class="movie-resolve-msg" id="movie-resolve-msg">Negotiating playback token and stream CDN...</p>
              <div class="movie-resolve-timer" id="movie-resolve-timer">15s</div>
              <div class="movie-progress-bar-wrap">
                <div class="movie-progress-bar-fill" id="movie-progress-bar-fill"></div>
              </div>
            </div>
          </div>
        </div>

        <!-- View 4: Watch History View -->
        <div class="movie-view" id="movie-view-history">
          <div class="movie-history-header">
            <h3 class="movie-catalog-title">Watch History</h3>
            <button type="button" class="movie-page-btn" id="movie-clear-history" style="display:flex;align-items:center;gap:6px;">
              ${ICONS.trash} <span>Clear All</span>
            </button>
          </div>
          <div class="movie-history-list" id="movie-history-list"></div>
        </div>

        <!-- View 5: Watchlist View -->
        <div class="movie-view" id="movie-view-watchlist">
          <div class="movie-history-header">
            <h3 class="movie-catalog-title" id="movie-watchlist-title">Watchlist</h3>
            <div style="display:flex;align-items:center;gap:10px;">
              <span class="movie-catalog-meta" id="movie-watchlist-meta" style="font-size:12px;opacity:0.7;">0 Items</span>
              <button type="button" class="movie-page-btn" id="movie-clear-watchlist" style="display:flex;align-items:center;gap:6px;">
                ${ICONS.trash} <span>Clear All</span>
              </button>
            </div>
          </div>
          <div class="movie-grid" id="movie-watchlist-grid"></div>
        </div>

      </div>
    </div>
  `;
  }

  modal._cinemaInitialized = true;

  // Home / Exit button
  const homeBtn = modal.querySelector('#cinema-back-home-btn');
  if (homeBtn) {
    homeBtn.addEventListener('click', () => {
      if (window.homeModule && window.homeModule.showHome) {
        window.homeModule.showHome();
      } else {
        closePanel();
      }
    });
  }

  const closeBtn = modal.querySelector('#close-movie-modal');
  if (closeBtn) {
    closeBtn.addEventListener('click', closePanel);
  }

  const turnstileHeaderBtn = modal.querySelector('#movie-turnstile-test-btn');
  if (turnstileHeaderBtn) {
    turnstileHeaderBtn.addEventListener('click', () => {
      startTurnstileSandboxTest();
    });
  }

  // Bind Tabs
  modal.querySelectorAll('.movie-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const tab = btn.getAttribute('data-tab');
      switchTab(tab);
    });
  });

  // Bind Search (Submit on Enter or search icon click; no live typing fetch)
  const searchInput = modal.querySelector('#movie-search-input');
  const searchSubmit = modal.querySelector('#movie-search-submit');
  const searchClear = modal.querySelector('#movie-search-clear');

  const triggerCinemaSearch = () => {
    const val = (searchInput.value || '').trim();
    _searchQuery = val;
    _currentPage = 1;
    searchClear.style.display = val ? 'inline-block' : 'none';
    if (_currentTab === 'anime') {
      if (window.animeModule && window.animeModule.search) {
        window.animeModule.search(_searchQuery);
      }
    } else if (_currentTab === 'watchlist') {
      renderWatchlist(_searchQuery);
    } else if (_searchQuery) {
      switchView('catalog');
      loadSearchResults();
    } else if (_currentTab === 'home') {
      switchView('home');
      loadCinemaHome();
    } else {
      loadCurrentCatalog();
    }
  };

  searchInput.addEventListener('input', (e) => {
    const val = e.target.value.trim();
    searchClear.style.display = val ? 'inline-block' : 'none';
  });

  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      triggerCinemaSearch();
    }
  });

  if (searchSubmit) {
    searchSubmit.addEventListener('click', () => {
      triggerCinemaSearch();
    });
  }

  searchClear.addEventListener('click', () => {
    searchInput.value = '';
    triggerCinemaSearch();
    searchInput.focus();
  });

  // Pagination buttons
  modal.querySelector('#movie-prev-page').addEventListener('click', () => {
    if (_currentPage > 1) {
      _currentPage--;
      loadCurrentCatalog();
    }
  });

  modal.querySelector('#movie-next-page').addEventListener('click', () => {
    _currentPage++;
    loadCurrentCatalog();
  });

  // Back from Detail
  modal.querySelector('#movie-detail-back').addEventListener('click', () => {
    if (_currentTab === 'home') {
      switchView('home');
    } else if (_currentTab === 'anime') {
      switchView('anime');
    } else if (_currentTab === 'watchlist') {
      switchView('watchlist');
      renderWatchlist(_searchQuery);
    } else if (_currentTab === 'history') {
      switchView('history');
      renderHistory();
    } else {
      switchView('catalog');
    }
  });

  // Back from Player
  modal.querySelector('#movie-player-back').addEventListener('click', () => {
    stopPlayback(true);
    if (_currentTab === 'anime') {
      if (window._currentAnimeDetailSlug && window.animeModule && typeof window.animeModule.openDetail === 'function') {
        window.animeModule.openDetail(window._currentAnimeDetailSlug);
      } else {
        switchView('anime');
      }
    } else if (_currentDetail) {
      switchView('detail');
    } else if (_currentTab === 'home') {
      switchView('home');
    } else if (_currentTab === 'watchlist') {
      switchView('watchlist');
      renderWatchlist(_searchQuery);
    } else if (_currentTab === 'history') {
      switchView('history');
      renderHistory();
    } else {
      switchView('catalog');
    }
  });

  // Minimize to Mini-Player button
  const playerMinimizeBtn = modal.querySelector('#movie-player-minimize-btn');
  if (playerMinimizeBtn) {
    playerMinimizeBtn.addEventListener('click', () => {
      minimizePlayer();
    });
  }

  // Floating Mini-Player Play/Pause Button
  const miniPlayBtn = modal.querySelector('#movie-mini-play-btn');
  if (miniPlayBtn) {
    miniPlayBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const vid = modal.querySelector('#movie-player-video');
      if (!vid) return;
      if (vid.paused || vid.ended) {
        vid.play().catch(() => {});
      } else {
        vid.pause();
      }
    });
  }

  // Floating Mini-Player Expand Button
  const miniExpandBtn = modal.querySelector('#movie-mini-expand-btn');
  if (miniExpandBtn) {
    miniExpandBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      restoreFullPlayer();
    });
  }

  // Floating Mini-Player Close / Stop Button
  const miniCloseBtn = modal.querySelector('#movie-mini-close-btn');
  if (miniCloseBtn) {
    miniCloseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      stopPlayback(true);
    });
  }

  // Topbar Sedang Diputar Tab Button
  const nowPlayingTab = modal.querySelector('#movie-tab-now-playing');
  if (nowPlayingTab) {
    nowPlayingTab.addEventListener('click', () => {
      restoreFullPlayer();
    });
  }

  // Double-click topbar in mini-player mode to expand & setup drag
  const playerTopbar = modal.querySelector('#movie-view-player .movie-player-topbar');
  if (playerTopbar) {
    setupMiniPlayerDrag(modal.querySelector('#movie-view-player'), playerTopbar);
    playerTopbar.addEventListener('dblclick', () => {
      if (_miniPlayerJustDragged) return;
      const pView = modal.querySelector('#movie-view-player');
      if (pView && pView.classList.contains('mini-player-mode')) {
        restoreFullPlayer();
      }
    });
  }

  // Clear History button
  modal.querySelector('#movie-clear-history').addEventListener('click', () => {
    if (confirm('Hapus seluruh riwayat tontonan?')) {
      clearAllWatchHistory();
    }
  });

  // Clear Watchlist button
  modal.querySelector('#movie-clear-watchlist').addEventListener('click', () => {
    if (confirm('Hapus seluruh tayangan dari watchlist?')) {
      clearAllWatchlist();
    }
  });

  // Video timeupdate for resume save
  const video = modal.querySelector('#movie-player-video');
  if (video) {
    let lastSave = 0;
    video.addEventListener('timeupdate', () => {
      const now = Date.now();
      if (_currentPlaying && now - lastSave > 3500 && video.duration > 0) {
        lastSave = now;
        saveWatchHistoryItem({
          ..._currentPlaying,
          id: _currentPlaying.contentId || _currentPlaying.id,
          contentId: _currentPlaying.contentId || _currentPlaying.id,
          contentType: _currentPlaying.contentType || (_currentPlaying.isSeries ? 'episode' : 'movie'),
          currentTime: Math.floor(video.currentTime),
          duration: Math.floor(video.duration)
        });
      }
    });

    video.addEventListener('ended', () => {
      if (_currentPlaying && _currentPlaying.isSeries) {
        if (_currentPlaying.isAnime) {
          const nextEp = (Number(_currentPlaying.episodeNumber) || 1) + 1;
          if (window.animeModule && typeof window.animeModule.playAnimeEpisode === 'function' && _currentPlaying.slug) {
            if (uiModule && uiModule.showToast) {
              uiModule.showToast(`Episode selesai. Memutar Episode ${nextEp}...`);
            }
            setTimeout(() => {
              window.animeModule.playAnimeEpisode(_currentPlaying.slug, nextEp);
            }, 1200);
            return;
          }
        }
        if (uiModule && uiModule.showToast) {
          uiModule.showToast('Episode selesai. Memutar episode berikutnya...');
        }
        setTimeout(() => {
          playNeighborEpisode('next');
        }, 1200);
      } else if (_currentPlaying) {
        stopPlayback(true);
        if (_currentView === 'player') {
          switchView('home');
        }
      }
    });
  }

  // Wire Series Next / Prev Episode buttons (in topbar)
  const topbarPrevBtn = modal.querySelector('#movie-topbar-prev-ep');
  const topbarNextBtn = modal.querySelector('#movie-topbar-next-ep');

  if (topbarPrevBtn) {
    topbarPrevBtn.addEventListener('click', () => playNeighborEpisode('prev'));
  }
  if (topbarNextBtn) {
    topbarNextBtn.addEventListener('click', () => playNeighborEpisode('next'));
  }

  // Wire Topbar Download Button
  const topbarDownloadBtn = modal.querySelector('#movie-topbar-download');
  if (topbarDownloadBtn) {
    topbarDownloadBtn.addEventListener('click', () => {
      const activeMeta = _currentPlaying || _currentDetail;
      if (activeMeta) {
        openMovieDownloadModal({
          title: activeMeta.title || (activeMeta.name || 'Untitled'),
          poster: activeMeta.poster || getPosterUrl(activeMeta.posterPath || activeMeta.poster),
          tmdbId: activeMeta.tmdbId || activeMeta.tmdb_id,
          imdbId: activeMeta.imdbId || activeMeta.imdb_id,
          contentId: activeMeta.contentId || activeMeta.id || activeMeta.slug,
          contentType: activeMeta.contentType || (activeMeta.isSeries ? 'tv_series' : 'movie'),
          isSeries: !!activeMeta.isSeries,
          seasonNumber: activeMeta.seasonNumber || 1,
          episodeNumber: activeMeta.episodeNumber || 1,
          allSeasons: activeMeta.allSeasons || (activeMeta.seasons || []),
          episodesList: activeMeta.episodesList || []
        });
      } else {
        _showToast('Pilih film atau episode untuk diunduh.');
      }
    });
  }

  // Wire Subtitle Settings Popover
  const subBtn = modal.querySelector('#movie-btn-sub-settings');
  const topbarSubBtn = modal.querySelector('#movie-topbar-sub');
  const embedFsSubBtn = modal.querySelector('#movie-embed-fs-sub-btn');
  const embedFsExitBtn = modal.querySelector('#movie-embed-fs-exit-btn');
  const subPanel = modal.querySelector('#movie-sub-panel');
  const subClose = modal.querySelector('#movie-sub-close');
  const subReset = modal.querySelector('#movie-sub-reset');
  const sizeSlider = modal.querySelector('#movie-sub-size-slider');
  const sizeVal = modal.querySelector('#movie-sub-size-val');

  function syncSubtitleUI() {
    if (!subPanel) return;
    sizeSlider.value = _subPrefs.fontSize;
    sizeVal.textContent = `${_subPrefs.fontSize}px`;

    modal.querySelectorAll('#movie-sub-toggle-group .movie-sub-btn-option').forEach(btn => {
      const isEn = btn.getAttribute('data-enabled') === 'true';
      btn.classList.toggle('active', isEn === (_subPrefs.enabled !== false));
    });

    modal.querySelectorAll('#movie-sub-size-presets .movie-sub-btn-option').forEach(btn => {
      btn.classList.toggle('active', parseInt(btn.getAttribute('data-size')) === _subPrefs.fontSize);
    });

    modal.querySelectorAll('.movie-sub-swatch').forEach(sw => {
      sw.classList.toggle('active', sw.getAttribute('data-color') === _subPrefs.color);
    });

    modal.querySelectorAll('#movie-sub-bg-group .movie-sub-btn-option').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-bg') === _subPrefs.bgStyle);
    });

    modal.querySelectorAll('#movie-sub-weight-group .movie-sub-btn-option').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-weight') === String(_subPrefs.fontWeight));
    });

    modal.querySelectorAll('#movie-sub-font-group .movie-sub-btn-option').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-font') === _subPrefs.fontFamily);
    });

    applySubtitleStyles(_subPrefs);
    syncEmbedClockUI();
  }

  function toggleSubtitlePanel(e) {
    if (e) e.stopPropagation();
    if (!subPanel) return;
    const isVisible = subPanel.style.display !== 'none' && subPanel.style.display !== '';
    subPanel.style.display = isVisible ? 'none' : 'flex';
    if (!isVisible) {
      syncSubtitleUI();
    }
  }

  if (subPanel) {
    if (subBtn) {
      subBtn.addEventListener('click', toggleSubtitlePanel);
    }
    if (topbarSubBtn) {
      topbarSubBtn.addEventListener('click', toggleSubtitlePanel);
    }
    if (embedFsSubBtn) {
      embedFsSubBtn.addEventListener('click', toggleSubtitlePanel);
    }
    if (embedFsExitBtn) {
      embedFsExitBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        togglePlayerFullscreen();
      });
    }

    if (subClose) {
      subClose.addEventListener('click', (e) => {
        e.stopPropagation();
        subPanel.style.display = 'none';
      });
    }

    // Close when clicking outside panel
    document.addEventListener('click', (e) => {
      if (subPanel && subPanel.style.display !== 'none') {
        const ctrlSub = modal.querySelector('#movie-ctrl-sub');
        const clickedSub =
          (subBtn && subBtn.contains(e.target)) ||
          (topbarSubBtn && topbarSubBtn.contains(e.target)) ||
          (embedFsSubBtn && embedFsSubBtn.contains(e.target)) ||
          (ctrlSub && ctrlSub.contains(e.target));
        if (!subPanel.contains(e.target) && !clickedSub) {
          subPanel.style.display = 'none';
        }
      }
    });

    modal.querySelectorAll('#movie-sub-toggle-group .movie-sub-btn-option').forEach(btn => {
      btn.addEventListener('click', () => {
        const en = btn.getAttribute('data-enabled') === 'true';
        _subPrefs.enabled = en;
        modal.querySelectorAll('#movie-sub-toggle-group .movie-sub-btn-option').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        updateVideoTextTracks();
        applySubtitleStyles(_subPrefs);
        saveSubtitlePrefs(_subPrefs);
      });
    });

    if (sizeSlider) {
      sizeSlider.addEventListener('input', (e) => {
        _subPrefs.fontSize = parseInt(e.target.value);
        if (sizeVal) sizeVal.textContent = `${_subPrefs.fontSize}px`;
        modal.querySelectorAll('#movie-sub-size-presets .movie-sub-btn-option').forEach(btn => {
          btn.classList.toggle('active', parseInt(btn.getAttribute('data-size')) === _subPrefs.fontSize);
        });
        applySubtitleStyles(_subPrefs);
        saveSubtitlePrefs(_subPrefs);
      });
    }

    modal.querySelectorAll('#movie-sub-size-presets .movie-sub-btn-option').forEach(btn => {
      btn.addEventListener('click', () => {
        const s = parseInt(btn.getAttribute('data-size'));
        _subPrefs.fontSize = s;
        if (sizeSlider) sizeSlider.value = s;
        if (sizeVal) sizeVal.textContent = `${s}px`;
        modal.querySelectorAll('#movie-sub-size-presets .movie-sub-btn-option').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        applySubtitleStyles(_subPrefs);
        saveSubtitlePrefs(_subPrefs);
      });
    });

    modal.querySelectorAll('.movie-sub-swatch').forEach(sw => {
      sw.addEventListener('click', () => {
        modal.querySelectorAll('.movie-sub-swatch').forEach(s => s.classList.remove('active'));
        sw.classList.add('active');
        _subPrefs.color = sw.getAttribute('data-color');
        applySubtitleStyles(_subPrefs);
        saveSubtitlePrefs(_subPrefs);
      });
    });

    modal.querySelectorAll('#movie-sub-bg-group .movie-sub-btn-option').forEach(btn => {
      btn.addEventListener('click', () => {
        modal.querySelectorAll('#movie-sub-bg-group .movie-sub-btn-option').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        _subPrefs.bgStyle = btn.getAttribute('data-bg');
        applySubtitleStyles(_subPrefs);
        saveSubtitlePrefs(_subPrefs);
      });
    });

    modal.querySelectorAll('#movie-sub-weight-group .movie-sub-btn-option').forEach(btn => {
      btn.addEventListener('click', () => {
        modal.querySelectorAll('#movie-sub-weight-group .movie-sub-btn-option').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        _subPrefs.fontWeight = btn.getAttribute('data-weight');
        applySubtitleStyles(_subPrefs);
        saveSubtitlePrefs(_subPrefs);
      });
    });

    modal.querySelectorAll('#movie-sub-font-group .movie-sub-btn-option').forEach(btn => {
      btn.addEventListener('click', () => {
        modal.querySelectorAll('#movie-sub-font-group .movie-sub-btn-option').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        _subPrefs.fontFamily = btn.getAttribute('data-font');
        applySubtitleStyles(_subPrefs);
        saveSubtitlePrefs(_subPrefs);
      });
    });

    if (subReset) {
      subReset.addEventListener('click', (e) => {
        e.stopPropagation();
        _subPrefs = { ...DEFAULT_SUB_PREFS };
        saveSubtitlePrefs(_subPrefs);
        syncSubtitleUI();
        updateVideoTextTracks();
        applySubtitleStyles(_subPrefs);
      });
    }

    // Subtitle Delay & Quick Action Buttons
    const dMinus = modal.querySelector('#movie-sub-delay-minus');
    const dReset = modal.querySelector('#movie-sub-delay-reset');
    const dPlus = modal.querySelector('#movie-sub-delay-plus');
    if (dMinus) dMinus.addEventListener('click', () => {
      if (isAnimeActive()) {
        if (typeof window.adjustAnimeSubDelay === 'function') window.adjustAnimeSubDelay(-0.25);
      } else {
        adjustMovieSubDelay(-0.25);
      }
    });
    if (dReset) dReset.addEventListener('click', () => {
      if (isAnimeActive()) {
        if (typeof window.setAnimeSubDelay === 'function') window.setAnimeSubDelay(0.0);
      } else {
        setMovieSubDelay(0.0);
      }
    });
    if (dPlus) dPlus.addEventListener('click', () => {
      if (isAnimeActive()) {
        if (typeof window.adjustAnimeSubDelay === 'function') window.adjustAnimeSubDelay(+0.25);
      } else {
        adjustMovieSubDelay(+0.25);
      }
    });

    const embedClockToggle = modal.querySelector('#movie-embed-clock-toggle');
    const embedClockMinus10 = modal.querySelector('#movie-embed-clock-minus10');
    const embedClockPlus10 = modal.querySelector('#movie-embed-clock-plus10');
    const embedClockReset = modal.querySelector('#movie-embed-clock-reset');
    if (embedClockToggle) {
      embedClockToggle.addEventListener('click', () => {
        const nextPlay = !_embedClockPlaying;
        _embedManualPaused = !nextPlay;
        setEmbedClockState(_getCurrentPlaybackClockTime(), nextPlay);
      });
    }
    if (embedClockMinus10) {
      embedClockMinus10.addEventListener('click', () => {
        setEmbedClockState(_getCurrentPlaybackClockTime() - 10, _embedClockPlaying);
      });
    }
    if (embedClockPlus10) {
      embedClockPlus10.addEventListener('click', () => {
        setEmbedClockState(_getCurrentPlaybackClockTime() + 10, _embedClockPlaying);
      });
    }
    if (embedClockReset) {
      embedClockReset.addEventListener('click', () => {
        _embedManualPaused = true;
        setEmbedClockState(0, false);
      });
    }

    const btnSearchOnline = modal.querySelector('#movie-sub-btn-search') || modal.querySelector('#movie-btn-search-online-sub');
    if (btnSearchOnline) {
      btnSearchOnline.addEventListener('click', () => {
        if (isAnimeActive()) {
          if (typeof window.openAnimeSubSearchModal === 'function') {
            window.openAnimeSubSearchModal();
          }
        } else {
          openMovieSubSearchModal();
        }
      });
    }

    const btnUploadLocal = modal.querySelector('#movie-sub-btn-upload') || modal.querySelector('#movie-btn-upload-local-sub');
    const fileInput = modal.querySelector('#movie-sub-file-input');
    if (btnUploadLocal && fileInput) {
      btnUploadLocal.addEventListener('click', () => fileInput.click());
    }
    if (fileInput) {
      fileInput.addEventListener('change', (e) => {
        const file = e.target.files ? e.target.files[0] : null;
        if (!file) return;
        if (isAnimeActive()) {
          if (typeof window.handleCustomSubFileUpload === 'function') {
            window.handleCustomSubFileUpload(file);
          }
        } else {
          handleMovieCustomSubFileUpload(file);
        }
        fileInput.value = '';
      });
    }

    // Subtitle Track Select Dropdown
    const subTrackSelect = modal.querySelector('#movie-sub-track-select');
    if (subTrackSelect) {
      subTrackSelect.addEventListener('change', (e) => {
        // Jika sedang aktif di sesi Anime, jangan jalankan movie handler (serahkan ke anime.js)
        if (isAnimeActive()) return;

        const val = e.target.value;
        if (val === '__search_online__') {
          openMovieSubSearchModal();
          subTrackSelect.value = subTrackSelect._lastTrackVal || '__none__';
        } else if (val === '__upload_file__') {
          if (fileInput) fileInput.click();
          subTrackSelect.value = subTrackSelect._lastTrackVal || '__none__';
        } else {
          subTrackSelect._lastTrackVal = val;
          const selOpt = subTrackSelect.options[subTrackSelect.selectedIndex];
          loadAndApplyMovieSubtitleTrack(val, selOpt ? selOpt.textContent : '');
        }
      });
    }
  }

  // Hook Modal Pencarian Subtitle Online (#movie-sub-search-modal)
  const sModal = document.getElementById('movie-sub-search-modal');
  if (sModal && !sModal._boundEvents) {
    sModal._boundEvents = true;
    const sClose = document.getElementById('mssm-close');
    const sBtn = document.getElementById('mssm-search-btn');
    const sInput = document.getElementById('mssm-search-input');
    if (sClose) sClose.addEventListener('click', () => sModal.classList.add('hidden'));
    if (sBtn) sBtn.addEventListener('click', () => executeMovieSubSearch(sInput ? sInput.value : ''));
    if (sInput) {
      sInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          executeMovieSubSearch(sInput.value);
        }
      });
    }
    sModal.querySelectorAll('.mssm-pill').forEach(pill => {
      pill.addEventListener('click', () => {
        sModal.querySelectorAll('.mssm-pill').forEach(p => p.classList.remove('active'));
        pill.classList.add('active');
        _currentMovieSubContext.activeProvider = pill.getAttribute('data-src') || 'all';
        executeMovieSubSearch(sInput ? sInput.value : '');
      });
    });
  }

  // Fullscreen Buttons Wiring
  const fsTopbarBtn = modal.querySelector('#movie-player-fullscreen-btn');
  if (fsTopbarBtn) {
    fsTopbarBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      togglePlayerFullscreen();
    });
  }

  const fsFloatBtn = modal.querySelector('#movie-player-fs-toggle-btn');
  if (fsFloatBtn) {
    fsFloatBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      togglePlayerFullscreen();
    });
  }

  // Initialize Embed postMessage listener for iframe subtitle sync
  initEmbedPostMessageListener();

  // Initialize Custom HTML5 Video Player Controls Engine
  initCustomPlayerControls(modal, typeof syncSubtitleUI === 'function' ? syncSubtitleUI : null);

  // Drag & Drop Subtitle File on Video Wrapper
  const playerWrapper = modal.querySelector('#movie-player-wrapper');
  if (playerWrapper && !playerWrapper._subDropBound) {
    playerWrapper._subDropBound = true;
    playerWrapper.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    playerWrapper.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const files = e.dataTransfer ? e.dataTransfer.files : null;
      if (files && files.length > 0) {
        handleMovieCustomSubFileUpload(files[0]);
      }
    });
  }

  document.addEventListener('fullscreenchange', syncPlayerFullscreenUI);
  document.addEventListener('webkitfullscreenchange', syncPlayerFullscreenUI);
  document.addEventListener('mozfullscreenchange', syncPlayerFullscreenUI);

  // Initial subtitle style injection
  applySubtitleStyles(_subPrefs);

  // Load genres asynchronously
  initGenres();

  return modal;
}

export function togglePlayerFullscreen() {
  const wrapper = document.getElementById('movie-player-wrapper');
  if (!wrapper) return;

  const isFs = !!(document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || document.msFullscreenElement);
  if (isFs) {
    if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
    else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
    else if (document.mozCancelFullScreen) document.mozCancelFullScreen();
  } else {
    if (wrapper.requestFullscreen) {
      wrapper.requestFullscreen().catch(() => {});
    } else if (wrapper.webkitRequestFullscreen) {
      wrapper.webkitRequestFullscreen();
    } else if (wrapper.mozRequestFullScreen) {
      wrapper.mozRequestFullScreen();
    }
  }
}
window.togglePlayerFullscreen = togglePlayerFullscreen;

function syncPlayerFullscreenUI() {
  const isFs = !!(document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement);

  // 1. Topbar Button
  const fsLabel = document.getElementById('movie-player-fs-label');
  const topbarBtn = document.getElementById('movie-player-fullscreen-btn');
  if (topbarBtn) {
    const enterIcon = topbarBtn.querySelector('.fs-icon-enter');
    const exitIcon = topbarBtn.querySelector('.fs-icon-exit');
    if (enterIcon) enterIcon.style.display = isFs ? 'none' : 'inline-block';
    if (exitIcon) exitIcon.style.display = isFs ? 'inline-block' : 'none';
    if (fsLabel) fsLabel.textContent = isFs ? 'Keluar Penuh' : 'Layar Penuh';
    topbarBtn.title = isFs ? 'Keluar Layar Penuh (Esc / F)' : 'Layar Penuh dengan Subtitle (F)';
    topbarBtn.setAttribute('aria-label', isFs ? 'Keluar Layar Penuh' : 'Layar Penuh');
  }

  // 2. In-Player Floating Button (Legacy stub)
  const floatBtn = document.getElementById('movie-player-fs-toggle-btn');
  if (floatBtn) {
    const enterIcon = floatBtn.querySelector('.fs-icon-enter');
    const exitIcon = floatBtn.querySelector('.fs-icon-exit');
    if (enterIcon) enterIcon.style.display = isFs ? 'none' : 'inline-block';
    if (exitIcon) exitIcon.style.display = isFs ? 'inline-block' : 'none';
    floatBtn.title = isFs ? 'Keluar Layar Penuh (F / Esc / Klik Ganda)' : 'Layar Penuh (F / Klik Ganda)';
  }

  // 3. Custom Controls Fullscreen Button
  const ctrlFsBtn = document.getElementById('movie-ctrl-fullscreen');
  if (ctrlFsBtn) {
    const enterIcon = ctrlFsBtn.querySelector('.fs-icon-enter');
    const exitIcon = ctrlFsBtn.querySelector('.fs-icon-exit');
    if (enterIcon) enterIcon.style.display = isFs ? 'none' : 'inline-block';
    if (exitIcon) exitIcon.style.display = isFs ? 'inline-block' : 'none';
    ctrlFsBtn.title = isFs ? 'Keluar Layar Penuh (F / Esc / Klik Ganda)' : 'Layar Penuh (F / Klik Ganda)';
  }

  // 4. JIKA browser mem-fullscreen elemen <video> atau <iframe> langsung,
  // alihkan ke #movie-player-wrapper agar overlay subtitle tetap tampil di atas video/iframe
  const video = document.getElementById('movie-player-video');
  const iframe = document.getElementById('movie-player-iframe');
  const wrapper = document.getElementById('movie-player-wrapper');
  const fsEl = document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement;
  if (fsEl && wrapper && fsEl === video) {
    try {
      document.exitFullscreen().then(() => {
        wrapper.requestFullscreen().catch(() => {});
      }).catch(() => {});
    } catch (e) {}
  } else if (fsEl && wrapper && fsEl === iframe) {
    try {
      const req = wrapper.requestFullscreen ? wrapper.requestFullscreen() : (wrapper.webkitRequestFullscreen ? wrapper.webkitRequestFullscreen() : null);
      if (req && typeof req.then === 'function') {
        req.then(() => {
          _embedIframeFsTipPending = false;
        }).catch(() => {
          _embedIframeFsTipPending = true;
        });
      }
    } catch (e) {
      _embedIframeFsTipPending = true;
    }
  } else if (!fsEl && _embedIframeFsTipPending) {
    _embedIframeFsTipPending = false;
    if (uiModule && uiModule.showToast) {
      uiModule.showToast('Gunakan tombol "Layar Penuh" di bar atas (atau tekan F) agar subtitle tampil saat fullscreen.');
    }
  }

  // Repaint subtitle & reapply styles
  applySubtitleStyles(_subPrefs);
  paintMovieSubtitles();
}

// ── Custom HTML5 Video Player Controls Engine ───────────────────────────────
function initCustomPlayerControls(modal, syncSubUiCallback) {
  const video = modal.querySelector('#movie-player-video');
  const playerWrapper = modal.querySelector('#movie-player-wrapper');
  const customControls = modal.querySelector('#movie-custom-controls');
  if (!video || !playerWrapper || !customControls) return;

  // Pastikan kontrol bawaan browser tidak pernah aktif
  video.controls = false;
  video.removeAttribute('controls');
  try {
    Object.defineProperty(video, 'controls', {
      get() { return false; },
      set() { /* cegah library lain mengaktifkan kembali kontrol bawaan */ },
      configurable: true
    });
  } catch (e) {}

  try {
    const observer = new MutationObserver(() => {
      if (video.hasAttribute('controls')) {
        video.removeAttribute('controls');
      }
    });
    observer.observe(video, { attributes: true, attributeFilter: ['controls'] });
  } catch (e) {}

  let _feedbackTimer = null;
  function showCenterFeedback(type, text) {
    const fb = modal.querySelector('#movie-center-feedback');
    if (!fb) return;
    const icon = fb.querySelector('.movie-feedback-icon');
    const txt = fb.querySelector('.movie-feedback-text');
    if (type === 'play') {
      if (icon) icon.innerHTML = '<svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>';
    } else if (type === 'pause') {
      if (icon) icon.innerHTML = '<svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>';
    } else if (type === 'rewind') {
      if (icon) icon.innerHTML = '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M11 17l-5-5 5-5M18 17l-5-5 5-5"/></svg>';
    } else if (type === 'forward') {
      if (icon) icon.innerHTML = '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M13 17l5-5-5-5M6 17l5-5-5-5"/></svg>';
    }
    if (txt) txt.textContent = text || '';
    fb.classList.remove('show');
    void fb.offsetWidth;
    fb.classList.add('show');
    clearTimeout(_feedbackTimer);
    _feedbackTimer = setTimeout(() => {
      fb.classList.remove('show');
    }, 600);
  }

  function togglePlayPause() {
    if (!video) return;
    if (video.paused || video.ended) {
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  }

  // Play / Pause Button & Video Click
  const playBtn = modal.querySelector('#movie-ctrl-play');
  if (playBtn) {
    playBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      togglePlayPause();
    });
  }

  function updatePlayState() {
    const isPaused = video.paused || video.ended;
    if (playBtn) {
      const iconPlay = playBtn.querySelector('.ctrl-icon-play');
      const iconPause = playBtn.querySelector('.ctrl-icon-pause');
      if (iconPlay) iconPlay.style.display = isPaused ? 'inline-block' : 'none';
      if (iconPause) iconPause.style.display = isPaused ? 'none' : 'inline-block';
      playBtn.title = isPaused ? 'Putar (Spasi / K)' : 'Jeda (Spasi / K)';
    }

    const miniPlayBtn = modal.querySelector('#movie-mini-play-btn');
    if (miniPlayBtn) {
      const miniIconPlay = miniPlayBtn.querySelector('.mini-icon-play');
      const miniIconPause = miniPlayBtn.querySelector('.mini-icon-pause');
      if (miniIconPlay) miniIconPlay.style.display = isPaused ? 'inline-block' : 'none';
      if (miniIconPause) miniIconPause.style.display = isPaused ? 'none' : 'inline-block';
      miniPlayBtn.title = isPaused ? 'Putar' : 'Jeda';
    }
  }

  video.addEventListener('play', () => {
    updatePlayState();
    showCenterFeedback('play', '');
  });
  video.addEventListener('pause', () => {
    updatePlayState();
    showCenterFeedback('pause', '');
  });
  video.addEventListener('ended', updatePlayState);

  let _videoClickTimer = null;
  video.addEventListener('click', () => {
    clearTimeout(_videoClickTimer);
    _videoClickTimer = setTimeout(() => {
      togglePlayPause();
    }, 220);
  });
  video.addEventListener('dblclick', (e) => {
    clearTimeout(_videoClickTimer);
    e.preventDefault();
    togglePlayerFullscreen();
  });

  // Rewind & Forward (-10s / +10s)
  const rewindBtn = modal.querySelector('#movie-ctrl-rewind');
  if (rewindBtn) {
    rewindBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      video.currentTime = Math.max(0, video.currentTime - 10);
      showCenterFeedback('rewind', '-10s');
    });
  }

  const forwardBtn = modal.querySelector('#movie-ctrl-forward');
  if (forwardBtn) {
    forwardBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const dur = video.duration || 0;
      video.currentTime = dur > 0 ? Math.min(dur, video.currentTime + 10) : video.currentTime + 10;
      showCenterFeedback('forward', '+10s');
    });
  }

  // Time & Scrubber Format
  function formatPlayerTime(sec) {
    if (isNaN(sec) || sec < 0) return '00:00';
    sec = Math.floor(sec);
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const pad = (n) => (n < 10 ? '0' + n : String(n));
    if (h > 0) return `${h}:${pad(m)}:${pad(s)}`;
    return `${pad(m)}:${pad(s)}`;
  }

  const timeCurrent = modal.querySelector('#movie-time-current');
  const timeDuration = modal.querySelector('#movie-time-duration');
  const scrubberWrap = modal.querySelector('#movie-scrubber-wrap');
  const scrubberProgress = modal.querySelector('#movie-scrubber-progress');
  const scrubberThumb = modal.querySelector('#movie-scrubber-thumb');
  const scrubberBuffer = modal.querySelector('#movie-scrubber-buffer');
  const scrubberTooltip = modal.querySelector('#movie-scrubber-tooltip');
  let _isScrubbing = false;

  function updateTimeAndProgress() {
    const dur = video.duration || 0;
    const cur = video.currentTime || 0;
    if (timeCurrent) timeCurrent.textContent = formatPlayerTime(cur);
    if (timeDuration) timeDuration.textContent = formatPlayerTime(dur);

    if (!_isScrubbing && dur > 0) {
      const pct = Math.max(0, Math.min(100, (cur / dur) * 100));
      if (scrubberProgress) scrubberProgress.style.width = `${pct}%`;
      if (scrubberThumb) scrubberThumb.style.left = `${pct}%`;
    }
  }

  function updateBuffer() {
    if (!scrubberBuffer) return;
    const dur = video.duration || 0;
    if (dur <= 0 || !video.buffered.length) {
      scrubberBuffer.style.width = '0%';
      return;
    }
    const cur = video.currentTime || 0;
    let bufEnd = 0;
    for (let i = 0; i < video.buffered.length; i++) {
      if (video.buffered.start(i) <= cur && cur <= video.buffered.end(i)) {
        bufEnd = video.buffered.end(i);
        break;
      }
      if (video.buffered.end(i) > bufEnd) {
        bufEnd = video.buffered.end(i);
      }
    }
    const pct = Math.max(0, Math.min(100, (bufEnd / dur) * 100));
    scrubberBuffer.style.width = `${pct}%`;
  }

  video.addEventListener('timeupdate', updateTimeAndProgress);
  video.addEventListener('durationchange', updateTimeAndProgress);
  video.addEventListener('progress', updateBuffer);

  // Scrubber Seeking via Pointer Drag
  if (scrubberWrap) {
    function seekToClientX(clientX) {
      const rect = scrubberWrap.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const dur = video.duration || 0;
      if (dur > 0) {
        video.currentTime = ratio * dur;
      }
      const pct = ratio * 100;
      if (scrubberProgress) scrubberProgress.style.width = `${pct}%`;
      if (scrubberThumb) scrubberThumb.style.left = `${pct}%`;
    }

    scrubberWrap.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      _isScrubbing = true;
      scrubberWrap.classList.add('dragging');
      seekToClientX(e.clientX);

      const onPointerMove = (ev) => {
        if (!_isScrubbing) return;
        seekToClientX(ev.clientX);
      };
      const onPointerUp = () => {
        _isScrubbing = false;
        scrubberWrap.classList.remove('dragging');
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerUp);
      };
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerUp);
    });

    scrubberWrap.addEventListener('mousemove', (e) => {
      const rect = scrubberWrap.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const dur = video.duration || 0;
      if (scrubberTooltip) {
        scrubberTooltip.textContent = formatPlayerTime(ratio * dur);
        scrubberTooltip.style.left = `${ratio * 100}%`;
        scrubberTooltip.style.display = 'block';
      }
    });

    scrubberWrap.addEventListener('mouseleave', () => {
      if (scrubberTooltip) scrubberTooltip.style.display = 'none';
    });
  }

  // Volume & Mute Controls
  const volBtn = modal.querySelector('#movie-ctrl-vol');
  const volSlider = modal.querySelector('#movie-vol-slider');
  const volGroup = modal.querySelector('#movie-vol-group');
  let _lastVolume = 1;

  function updateVolumeUI() {
    const isMuted = video.muted || video.volume === 0;
    if (volSlider) volSlider.value = isMuted ? 0 : video.volume;
    if (volBtn) {
      const iconHigh = volBtn.querySelector('.vol-icon-high');
      const iconMute = volBtn.querySelector('.vol-icon-mute');
      if (iconHigh) iconHigh.style.display = isMuted ? 'none' : 'inline-block';
      if (iconMute) iconMute.style.display = isMuted ? 'inline-block' : 'none';
      volBtn.title = isMuted ? 'Bunyikan (M)' : 'Bisukan (M)';
    }
  }

  if (volBtn) {
    volBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (video.muted || video.volume === 0) {
        video.muted = false;
        video.volume = _lastVolume > 0 ? _lastVolume : 1;
      } else {
        _lastVolume = video.volume;
        video.muted = true;
      }
      updateVolumeUI();
    });
  }

  if (volSlider) {
    volSlider.addEventListener('input', (e) => {
      e.stopPropagation();
      const val = parseFloat(volSlider.value);
      video.volume = val;
      video.muted = (val === 0);
      if (val > 0) _lastVolume = val;
      updateVolumeUI();
    });
  }

  if (volGroup) {
    volGroup.addEventListener('wheel', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const delta = e.deltaY < 0 ? 0.05 : -0.05;
      let nextVol = Math.max(0, Math.min(1, video.volume + delta));
      video.volume = nextVol;
      video.muted = (nextVol === 0);
      if (nextVol > 0) _lastVolume = nextVol;
      updateVolumeUI();
    }, { passive: false });
  }

  video.addEventListener('volumechange', updateVolumeUI);

  // Playback Speed Selector
  const speedBtn = modal.querySelector('#movie-ctrl-speed');
  const speedMenu = modal.querySelector('#movie-speed-menu');
  const speedLabel = modal.querySelector('#movie-speed-label');
  const speedDropdown = modal.querySelector('#movie-speed-dropdown');

  if (speedBtn && speedMenu) {
    speedBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const isHidden = speedMenu.style.display === 'none' || !speedMenu.style.display;
      speedMenu.style.display = isHidden ? 'flex' : 'none';
    });

    speedMenu.querySelectorAll('.movie-speed-item').forEach(item => {
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        const sp = parseFloat(item.getAttribute('data-speed')) || 1;
        video.playbackRate = sp;
        if (speedLabel) speedLabel.textContent = sp === 1 ? '1x' : `${sp}x`;
        speedMenu.querySelectorAll('.movie-speed-item').forEach(it => it.classList.toggle('active', it === item));
        speedMenu.style.display = 'none';
      });
    });

    document.addEventListener('click', (e) => {
      if (speedDropdown && !speedDropdown.contains(e.target)) {
        speedMenu.style.display = 'none';
      }
    });
  }

  // Subtitle Settings Toggle Button
  const subBtn = modal.querySelector('#movie-ctrl-sub');
  if (subBtn) {
    subBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const subPanel = modal.querySelector('#movie-sub-panel');
      if (subPanel) {
        const isHidden = subPanel.style.display === 'none' || !subPanel.style.display;
        subPanel.style.display = isHidden ? 'flex' : 'none';
        if (isHidden && typeof syncSubUiCallback === 'function') {
          syncSubUiCallback();
        }
      }
    });
  }

  // Minimize (Mini Player)
  const miniBtn = modal.querySelector('#movie-ctrl-minimize');
  if (miniBtn) {
    miniBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      minimizePlayer();
    });
  }

  // Picture in Picture (Optional / Fallback)
  const pipBtn = modal.querySelector('#movie-ctrl-pip');
  if (pipBtn) {
    if (!document.pictureInPictureEnabled && !video.webkitSupportsPresentationMode) {
      pipBtn.style.display = 'none';
    } else {
      pipBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          if (document.pictureInPictureElement) {
            await document.exitPictureInPicture();
          } else if (document.pictureInPictureEnabled) {
            await video.requestPictureInPicture();
          } else if (video.webkitSetPresentationMode) {
            const curMode = video.webkitPresentationMode;
            video.webkitSetPresentationMode(curMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture');
          }
        } catch (err) {
          console.warn('[Cinema] PiP error:', err);
        }
      });
    }
  }

  // Fullscreen Toggle
  const fsBtn = modal.querySelector('#movie-ctrl-fullscreen');
  if (fsBtn) {
    fsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      togglePlayerFullscreen();
    });
  }

  // Mouse Idle Auto-hide with Hover Detection
  let _controlsHovered = false;
  customControls.addEventListener('mouseenter', () => { _controlsHovered = true; });
  customControls.addEventListener('mouseleave', () => { _controlsHovered = false; });

  let idleTimer = null;
  const isSubActive = () => {
    const sp = playerWrapper ? playerWrapper.querySelector('#movie-sub-panel') : null;
    return sp && sp.style.display !== 'none' && sp.style.display !== '';
  };
  const resetIdle = () => {
    playerWrapper.classList.remove('mouse-idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (video && !video.paused && !_controlsHovered && !_isScrubbing && !isSubActive()) {
        playerWrapper.classList.add('mouse-idle');
      }
    }, 2500);
  };

  playerWrapper.addEventListener('mousemove', resetIdle);
  playerWrapper.addEventListener('mouseenter', resetIdle);
  playerWrapper.addEventListener('mouseleave', () => {
    clearTimeout(idleTimer);
    if (video && !video.paused && !isSubActive()) {
      playerWrapper.classList.add('mouse-idle');
    }
  });

  video.addEventListener('play', () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (!_controlsHovered && !_isScrubbing && !isSubActive()) {
        playerWrapper.classList.add('mouse-idle');
      }
    }, 2000);
  });

  video.addEventListener('pause', () => {
    playerWrapper.classList.remove('mouse-idle');
    clearTimeout(idleTimer);
  });

  // Fullscreen hook agar .movie-player-wrapper yang masuk fullscreen sehingga custom overlay & controls tetap tampil di atas video
  const origFs = video.requestFullscreen || video.webkitRequestFullscreen || video.mozRequestFullScreen || video.msRequestFullscreen;
  const fsHandler = function(options) {
    if (playerWrapper && (playerWrapper.requestFullscreen || playerWrapper.webkitRequestFullscreen)) {
      const p = playerWrapper.requestFullscreen ? playerWrapper.requestFullscreen(options) : playerWrapper.webkitRequestFullscreen(options);
      if (p && p.catch) return p.catch(() => origFs ? origFs.call(video, options) : null);
      return p;
    }
    return origFs ? origFs.call(video, options) : null;
  };
  if (video.requestFullscreen) video.requestFullscreen = fsHandler;
  if (video.webkitRequestFullscreen) video.webkitRequestFullscreen = fsHandler;
  if (video.mozRequestFullScreen) video.mozRequestFullScreen = fsHandler;

  // Subtitle presentation events
  if (!video._subOverlayBound) {
    video._subOverlayBound = true;
    video.addEventListener('timeupdate', paintMovieSubtitles);
    video.addEventListener('seeked', paintMovieSubtitles);
  }

  // Keyboard Shortcuts for Active Player
  window.addEventListener('keydown', (e) => {
    const tag = document.activeElement ? document.activeElement.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

    const playerView = document.getElementById('movie-view-player');
    const isPlayerActive = playerView && playerView.classList.contains('active');
    if (!isPlayerActive) return;

    const vid = document.getElementById('movie-player-video');
    if (_embedMode) {
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        togglePlayerFullscreen();
      } else if (e.key === '[' || e.key === '{') {
        e.preventDefault();
        adjustMovieSubDelay(-0.25);
      } else if (e.key === ']' || e.key === '}') {
        e.preventDefault();
        adjustMovieSubDelay(+0.25);
      }
      return;
    }
    if (!vid) return;

    if (e.key === ' ' || e.key === 'k' || e.key === 'K') {
      e.preventDefault();
      togglePlayPause();
    } else if (e.key === 'j' || e.key === 'J' || e.key === 'ArrowLeft') {
      e.preventDefault();
      vid.currentTime = Math.max(0, vid.currentTime - 10);
      showCenterFeedback('rewind', '-10s');
    } else if (e.key === 'l' || e.key === 'L' || e.key === 'ArrowRight') {
      e.preventDefault();
      const dur = vid.duration || 0;
      vid.currentTime = dur > 0 ? Math.min(dur, vid.currentTime + 10) : vid.currentTime + 10;
      showCenterFeedback('forward', '+10s');
    } else if (e.key === 'm' || e.key === 'M') {
      e.preventDefault();
      if (vid.muted || vid.volume === 0) {
        vid.muted = false;
        vid.volume = _lastVolume > 0 ? _lastVolume : 1;
      } else {
        _lastVolume = vid.volume;
        vid.muted = true;
      }
      updateVolumeUI();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      vid.volume = Math.min(1, vid.volume + 0.1);
      vid.muted = false;
      _lastVolume = vid.volume;
      updateVolumeUI();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      vid.volume = Math.max(0, vid.volume - 0.1);
      if (vid.volume > 0) _lastVolume = vid.volume;
      updateVolumeUI();
    } else if (e.key === 'f' || e.key === 'F') {
      e.preventDefault();
      togglePlayerFullscreen();
    } else if (e.key === '[' || e.key === '{') {
      e.preventDefault();
      adjustMovieSubDelay(-0.25);
    } else if (e.key === ']' || e.key === '}') {
      e.preventDefault();
      adjustMovieSubDelay(+0.25);
    }
  });
}

let _miniPlayerPos = null;
let _miniPlayerJustDragged = false;

function setupMiniPlayerDrag(playerView, topbar) {
  if (!playerView || playerView._miniDragBound) return;
  playerView._miniDragBound = true;

  let isDragging = false;
  let startX = 0, startY = 0;
  let initialLeft = 0, initialTop = 0;
  let hasMoved = false;

  const onPointerDown = (e) => {
    if (!playerView.classList.contains('mini-player-mode')) return;
    // Do not initiate drag if clicking on interactive controls
    if (e.target.closest('button, select, input, a, .movie-mini-btn, .movie-ctrl-btn, .movie-scrubber-wrap')) return;

    // Allowed drag regions: topbar, drag handle, title, or the player outer border
    const isTopbar = !!e.target.closest('.movie-player-topbar');
    const isDragHandle = !!e.target.closest('.movie-mini-drag-handle');
    const isOuterFrame = e.target === playerView;
    if (!isTopbar && !isDragHandle && !isOuterFrame) return;

    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    if (typeof clientX !== 'number' || typeof clientY !== 'number') return;

    isDragging = true;
    hasMoved = false;
    startX = clientX;
    startY = clientY;

    const rect = playerView.getBoundingClientRect();
    initialLeft = rect.left;
    initialTop = rect.top;

    window.addEventListener('mousemove', onPointerMove, { passive: false });
    window.addEventListener('mouseup', onPointerUp);
    window.addEventListener('touchmove', onPointerMove, { passive: false });
    window.addEventListener('touchend', onPointerUp);
    window.addEventListener('touchcancel', onPointerUp);
  };

  const onPointerMove = (e) => {
    if (!isDragging) return;
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    if (typeof clientX !== 'number' || typeof clientY !== 'number') return;

    const dx = clientX - startX;
    const dy = clientY - startY;

    if (!hasMoved && (Math.abs(dx) > 3 || Math.abs(dy) > 3)) {
      hasMoved = true;
      _miniPlayerJustDragged = true;
      playerView.classList.add('mini-player-dragging', 'has-custom-pos');
      document.body.classList.add('mini-player-dragging-active');
    }

    if (hasMoved) {
      if (e.cancelable && e.preventDefault) e.preventDefault();
      const pad = 10;
      const maxLeft = Math.max(pad, window.innerWidth - playerView.offsetWidth - pad);
      const maxTop = Math.max(pad, window.innerHeight - playerView.offsetHeight - pad);
      const newLeft = Math.min(Math.max(pad, initialLeft + dx), maxLeft);
      const newTop = Math.min(Math.max(pad, initialTop + dy), maxTop);

      playerView.style.setProperty('left', `${newLeft}px`, 'important');
      playerView.style.setProperty('top', `${newTop}px`, 'important');
      playerView.style.setProperty('bottom', 'auto', 'important');
      playerView.style.setProperty('right', 'auto', 'important');
      _miniPlayerPos = { left: newLeft, top: newTop };
    }
  };

  const onPointerUp = () => {
    if (!isDragging) return;
    isDragging = false;
    window.removeEventListener('mousemove', onPointerMove);
    window.removeEventListener('mouseup', onPointerUp);
    window.removeEventListener('touchmove', onPointerMove);
    window.removeEventListener('touchend', onPointerUp);
    window.removeEventListener('touchcancel', onPointerUp);

    playerView.classList.remove('mini-player-dragging');
    document.body.classList.remove('mini-player-dragging-active');

    if (hasMoved) {
      const swallow = (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => {
        _miniPlayerJustDragged = false;
        window.removeEventListener('click', swallow, { capture: true });
      }, 150);
    } else {
      _miniPlayerJustDragged = false;
    }
  };

  if (topbar) {
    topbar.addEventListener('mousedown', onPointerDown);
    topbar.addEventListener('touchstart', onPointerDown, { passive: true });
  }
  playerView.addEventListener('mousedown', onPointerDown);
  playerView.addEventListener('touchstart', onPointerDown, { passive: true });

  window.addEventListener('resize', () => {
    if (!playerView.classList.contains('mini-player-mode') || !playerView.classList.contains('has-custom-pos')) return;
    const pad = 10;
    const rect = playerView.getBoundingClientRect();
    const maxLeft = Math.max(pad, window.innerWidth - rect.width - pad);
    const maxTop = Math.max(pad, window.innerHeight - rect.height - pad);
    const curLeft = parseFloat(playerView.style.left) || rect.left;
    const curTop = parseFloat(playerView.style.top) || rect.top;
    const clampedLeft = Math.min(Math.max(pad, curLeft), maxLeft);
    const clampedTop = Math.min(Math.max(pad, curTop), maxTop);
    playerView.style.setProperty('left', `${clampedLeft}px`, 'important');
    playerView.style.setProperty('top', `${clampedTop}px`, 'important');
    _miniPlayerPos = { left: clampedLeft, top: clampedTop };
  });
}

// ── Player View Restorer & Minimizer ─────────────────────────────────────────
export function restoreFullPlayer() {
  const isPlaying = !!(_currentPlaying || (typeof window !== 'undefined' && window._currentAnimePlaying));
  if (!isPlaying) return;
  _wasInPlayerViewBeforeLeave = false;
  document.body.classList.remove('cinema-mini-active');
  const container = _getContainer();
  if (container) {
    container.classList.remove('cinema-mini-docked');
  }
  if (!_open) {
    openPanel();
  }
  switchView('player');
}

export function minimizePlayer() {
  const isPlaying = !!(_currentPlaying || (typeof window !== 'undefined' && window._currentAnimePlaying));
  if (!isPlaying) return;
  const isAnime = (_currentPlaying && _currentPlaying.isAnime) || (typeof window !== 'undefined' && !!window._currentAnimePlaying) || _currentTab === 'anime';
  if (isAnime) {
    _currentTab = 'anime';
    const modal = _getContainer();
    if (modal) {
      modal.querySelectorAll('.movie-tab-btn').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-tab') === 'anime');
      });
    }
    if (window._currentAnimeDetailSlug) {
      switchView('detail');
    } else {
      switchView('anime');
      if (window.animeModule && !window.animeModule._initialized && window.animeModule.open) {
        window.animeModule.open();
      }
    }
  } else if (_currentDetail) {
    switchView('detail');
  } else if (_currentTab === 'home') {
    switchView('home');
  } else if (_currentTab === 'watchlist') {
    switchView('watchlist');
    renderWatchlist(_searchQuery);
  } else if (_currentTab === 'history') {
    switchView('history');
    renderHistory();
  } else {
    switchView('catalog');
  }
}

export function setCurrentPlaying(meta) {
  _currentPlaying = meta;
  if (typeof window !== 'undefined') {
    window._currentPlaying = meta;
  }
  if (meta && (meta.isAnime || meta.contentType === 'anime')) {
    _currentTab = 'anime';
    if (typeof window !== 'undefined') {
      window._currentAnimePlaying = meta;
    }
    // Sinkronkan context subtitle agar bebas dari residu pencarian film sebelumnya
    _currentMovieSubContext = {
      title: meta.seriesTitle || meta.title || '',
      imdbId: '',
      tmdbId: '',
      season: 1,
      episode: meta.episodeNumber || 1,
      contentType: 'anime',
      subtitles: [],
      activeProvider: 'all',
    };
  } else if (meta) {
    if (typeof window !== 'undefined') {
      window._currentAnimePlaying = null;
    }
  }
}

export function getCurrentPlaying() {
  return _currentPlaying || (typeof window !== 'undefined' ? window._currentAnimePlaying : null);
}

// ── View Switcher ──────────────────────────────────────────────────────────
function switchView(viewName) {
  _currentView = viewName;
  const modal = _getContainer();
  if (!modal) return;

  const playerView = modal.querySelector('#movie-view-player');
  const nowPlayingTab = modal.querySelector('#movie-tab-now-playing');
  const isPlaying = !!(_currentPlaying || (typeof window !== 'undefined' && window._currentAnimePlaying));

  if (viewName === 'player') {
    // Return to full player view
    if (playerView) {
      playerView.classList.remove('mini-player-mode', 'has-custom-pos', 'mini-player-dragging');
      playerView.classList.add('active');
      playerView.style.left = '';
      playerView.style.top = '';
      playerView.style.bottom = '';
      playerView.style.right = '';
    }
    modal.querySelectorAll('.movie-view').forEach(v => {
      if (v !== playerView) {
        v.classList.remove('active');
      }
    });
    modal.querySelectorAll('.movie-tab-btn').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === 'now-playing');
    });
    if (nowPlayingTab) {
      nowPlayingTab.style.display = 'inline-flex';
    }
  } else {
    // Non-player view (home, catalog, detail, history, watchlist, anime)
    modal.querySelectorAll('.movie-view').forEach(v => {
      if (v !== playerView) {
        v.classList.remove('active');
      }
    });
    const target = modal.querySelector(`#movie-view-${viewName}`);
    if (target) target.classList.add('active');

    if (isPlaying) {
      // Seamlessly keep playing inside floating mini-player
      if (playerView) {
        playerView.classList.remove('active');
        playerView.classList.add('mini-player-mode');
        if (_miniPlayerPos) {
          const pad = 10;
          const maxLeft = Math.max(pad, window.innerWidth - (playerView.offsetWidth || 360) - pad);
          const maxTop = Math.max(pad, window.innerHeight - (playerView.offsetHeight || 240) - pad);
          const left = Math.min(Math.max(pad, _miniPlayerPos.left), maxLeft);
          const top = Math.min(Math.max(pad, _miniPlayerPos.top), maxTop);
          playerView.classList.add('has-custom-pos');
          playerView.style.setProperty('left', `${left}px`, 'important');
          playerView.style.setProperty('top', `${top}px`, 'important');
          playerView.style.setProperty('bottom', 'auto', 'important');
          playerView.style.setProperty('right', 'auto', 'important');
        } else {
          playerView.classList.remove('has-custom-pos');
          playerView.style.left = '';
          playerView.style.top = '';
          playerView.style.bottom = '';
          playerView.style.right = '';
        }
      }
      if (nowPlayingTab) {
        nowPlayingTab.style.display = 'inline-flex';
        nowPlayingTab.classList.remove('active');
      }
    } else {
      if (playerView) {
        playerView.classList.remove('active', 'mini-player-mode', 'has-custom-pos', 'mini-player-dragging');
        playerView.style.left = '';
        playerView.style.top = '';
        playerView.style.bottom = '';
        playerView.style.right = '';
      }
      if (nowPlayingTab) {
        nowPlayingTab.style.display = 'none';
        nowPlayingTab.classList.remove('active');
      }
    }
  }

  const genreBar = modal.querySelector('#movie-genre-bar');
  if (genreBar) {
    genreBar.style.display = 'none';
  }
}

// ── Tab Switcher ───────────────────────────────────────────────────────────
function switchTab(tabName) {
  if (tabName === 'now-playing') {
    restoreFullPlayer();
    return;
  }
  _currentTab = tabName;
  _currentPage = 1;

  const modal = _getContainer();
  if (!modal) return;

  modal.querySelectorAll('.movie-tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-tab') === tabName);
  });

  if (tabName === 'home') {
    switchView('home');
    loadCinemaHome();
  } else if (tabName === 'history') {
    switchView('history');
    renderHistory();
  } else if (tabName === 'watchlist') {
    switchView('watchlist');
    renderWatchlist();
  } else if (tabName === 'anime') {
    switchView('anime');
    if (window.animeModule && window.animeModule.open) {
      window.animeModule.open();
    }
  } else {
    switchView('catalog');
    loadCurrentCatalog();
  }
  updateTopbarGenres(tabName);
}

// ── Topbar Genre Dynamic Per Session (Film, Series, Anime) ─────────────────
let _currentMovieGenre = '';
let _currentSeriesGenre = '';
let _currentAnimeGenre = '';
let _movieGenresCache = null;
let _animeGenresCache = null;

export async function updateTopbarGenres(tab) {
  const modal = _getContainer();
  if (!modal) return;
  const menu = modal.querySelector('#movie-genre-menu');
  const dropdown = modal.querySelector('#movie-genre-dropdown');
  const label = modal.querySelector('#movie-genre-current-label');
  if (!menu || !dropdown) return;

  const activeTab = tab || _currentTab || 'movies';

  if (activeTab === 'anime') {
    dropdown.style.display = 'inline-block';
    let animeList = _animeGenresCache;
    if (!animeList) {
      try {
        const res = await fetch('/api/anime/genres');
        const data = await res.json();
        animeList = data?.data?.list || data?.list || [];
        _animeGenresCache = animeList;
      } catch (_) {
        animeList = [];
      }
    }

    const cur = _currentAnimeGenre || '';
    let curLabel = 'Semua Genre Anime';
    const items = [
      `<button type="button" class="movie-genre-item ${!cur ? 'active' : ''}" data-genre="" data-source="anime"><span>Semua Genre Anime</span></button>`
    ];
    (animeList || []).forEach(g => {
      const name = g.title || g.name || g.slug;
      const slug = g.slug || name.toLowerCase();
      const isActive = cur === slug;
      if (isActive) curLabel = name;
      items.push(`<button type="button" class="movie-genre-item ${isActive ? 'active' : ''}" data-genre="${slug}" data-source="anime"><span>${name}</span></button>`);
    });
    menu.innerHTML = items.join('');
    if (label) label.textContent = curLabel;

  } else if (activeTab === 'series') {
    dropdown.style.display = 'inline-block';
    let genres = _movieGenresCache;
    if (!genres) {
      genres = await fetchGenres();
      _movieGenresCache = genres;
    }
    const cur = _currentSeriesGenre || '';
    let curLabel = 'Semua Genre Series';
    const items = [
      `<button type="button" class="movie-genre-item ${!cur ? 'active' : ''}" data-genre="" data-source="series"><span>Semua Genre Series</span></button>`
    ];
    (genres || []).forEach(g => {
      const name = g.name || g.title || g;
      const slug = g.slug || g.id || name.toLowerCase();
      const isActive = cur === slug;
      if (isActive) curLabel = name;
      items.push(`<button type="button" class="movie-genre-item ${isActive ? 'active' : ''}" data-genre="${slug}" data-source="series"><span>${name}</span></button>`);
    });
    menu.innerHTML = items.join('');
    if (label) label.textContent = curLabel;

  } else if (activeTab === 'movies') {
    dropdown.style.display = 'inline-block';
    let genres = _movieGenresCache;
    if (!genres) {
      genres = await fetchGenres();
      _movieGenresCache = genres;
    }
    const cur = _currentMovieGenre || '';
    let curLabel = 'Semua Genre Film';
    const items = [
      `<button type="button" class="movie-genre-item ${!cur ? 'active' : ''}" data-genre="" data-source="movies"><span>Semua Genre Film</span></button>`
    ];
    (genres || []).forEach(g => {
      const name = g.name || g.title || g;
      const slug = g.slug || g.id || name.toLowerCase();
      const isActive = cur === slug;
      if (isActive) curLabel = name;
      items.push(`<button type="button" class="movie-genre-item ${isActive ? 'active' : ''}" data-genre="${slug}" data-source="movies"><span>${name}</span></button>`);
    });
    menu.innerHTML = items.join('');
    if (label) label.textContent = curLabel;

  } else {
    // home, watchlist, history
    dropdown.style.display = 'inline-block';
    let genres = _movieGenresCache;
    if (!genres) {
      genres = await fetchGenres();
      _movieGenresCache = genres;
    }
    const items = [
      `<button type="button" class="movie-genre-item active" data-genre="" data-source="movies"><span>Semua Genre</span></button>`
    ];
    (genres || []).forEach(g => {
      const name = g.name || g.title || g;
      const slug = g.slug || g.id || name.toLowerCase();
      items.push(`<button type="button" class="movie-genre-item" data-genre="${slug}" data-source="movies"><span>${name}</span></button>`);
    });
    menu.innerHTML = items.join('');
    if (label) label.textContent = 'Semua Genre';
  }

  // Bind click handler for each genre item
  menu.querySelectorAll('.movie-genre-item').forEach(item => {
    item.addEventListener('click', (e) => {
      e.stopPropagation();
      const src = item.getAttribute('data-source');
      const gSlug = item.getAttribute('data-genre') || '';
      const gName = item.querySelector('span')?.textContent || 'Semua Genre';

      menu.querySelectorAll('.movie-genre-item').forEach(m => m.classList.remove('active'));
      item.classList.add('active');
      if (label) label.textContent = gName;
      dropdown.classList.remove('open');

      if (src === 'anime') {
        _currentAnimeGenre = gSlug;
        if (_currentTab !== 'anime') {
          switchTab('anime');
        }
        if (window.animeModule && typeof window.animeModule.setGenre === 'function') {
          window.animeModule.setGenre(gSlug, gName);
        }
      } else if (src === 'series') {
        _currentSeriesGenre = gSlug;
        _activeGenre = gSlug;
        if (_currentTab !== 'series') {
          switchTab('series');
        } else {
          _currentPage = 1;
          loadCurrentCatalog();
        }
      } else {
        _currentMovieGenre = gSlug;
        _activeGenre = gSlug;
        if (_currentTab !== 'movies') {
          switchTab('movies');
        } else {
          _currentPage = 1;
          loadCurrentCatalog();
        }
      }
    });
  });
}
window.updateTopbarGenres = updateTopbarGenres;

// ── Initialize Genres (Topbar Dropdown) ──────────────────────────────────
async function initGenres() {
  const modal = _getContainer();
  if (!modal) return;
  const dropdown = modal.querySelector('#movie-genre-dropdown');
  const btn = modal.querySelector('#movie-genre-dropdown-btn');

  if (!btn || !dropdown) return;

  // Toggle dropdown on button click
  btn.onclick = (e) => {
    e.stopPropagation();
    dropdown.classList.toggle('open');
    btn.setAttribute('aria-expanded', dropdown.classList.contains('open') ? 'true' : 'false');
  };

  // Close when clicking outside
  if (!modal._genreOutsideBound) {
    modal._genreOutsideBound = true;
    document.addEventListener('click', (e) => {
      const dd = modal.querySelector('#movie-genre-dropdown');
      const b = modal.querySelector('#movie-genre-dropdown-btn');
      if (dd && !dd.contains(e.target)) {
        dd.classList.remove('open');
        if (b) b.setAttribute('aria-expanded', 'false');
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const dd = modal.querySelector('#movie-genre-dropdown');
        const b = modal.querySelector('#movie-genre-dropdown-btn');
        if (dd && dd.classList.contains('open')) {
          dd.classList.remove('open');
          if (b) b.setAttribute('aria-expanded', 'false');
        }
      }
    });
  }

  await updateTopbarGenres(_currentTab || 'home');
}

// ── Cinema Home View Loader (5 Curated Horizontal Shelves) ────────────────
async function loadCinemaHome(forceRefresh = false) {
  const modal = _getContainer();
  if (!modal) return;

  const container = modal.querySelector('#cinema-shelves-container');
  const heroContainer = modal.querySelector('#cinema-hero-container');
  const loading = modal.querySelector('#cinema-home-loading');
  if (!container) return;

  if (_homeDataCache && !forceRefresh) {
    if (loading) loading.style.display = 'none';
    renderCinemaHero(_homeDataCache.featured || _homeDataCache.trending_now || []);
    renderCinemaShelves(_homeDataCache);
    return;
  }

  if (loading) loading.style.display = 'flex';
  if (heroContainer) heroContainer.innerHTML = '';
  container.innerHTML = '';

  try {
    let data = null;
    const res = await fetch('/api/movie/home');
    if (res.ok) {
      data = await res.json();
    } else {
      console.warn(`[Cinema] /api/movie/home returned status ${res.status}, using catalog fallback.`);
      const [moviesResp, seriesResp, netflixResp] = await Promise.allSettled([
        fetch('/api/movie/movies?page=1&limit=20&sort=trending').then(r => r.json()),
        fetch('/api/movie/series?page=1&limit=20&sort=trending').then(r => r.json()),
        fetch('/api/movie/series?network=netflix&limit=20').then(r => r.json())
      ]);

      const moviesData = moviesResp.status === 'fulfilled' ? (moviesResp.value?.data || []) : [];
      const seriesData = seriesResp.status === 'fulfilled' ? (seriesResp.value?.data || []) : [];
      const netflixData = netflixResp.status === 'fulfilled' ? (netflixResp.value?.data || []) : [];

      data = {
        status: 'ok',
        featured: moviesData.slice(0, 6),
        trending_now: moviesData.length ? moviesData.slice(0, 15) : seriesData.slice(0, 15),
        trending_indonesia: seriesData.length ? seriesData.slice(0, 15) : moviesData.slice(0, 15),
        trending_movies: moviesData.slice(0, 15),
        trending_series: seriesData.slice(0, 15),
        netflix_originals: netflixData.length ? netflixData : seriesData.slice(0, 15),
        recent_movies: moviesData.slice(0, 15),
        recent_series: seriesData.slice(0, 15),
        recent_episodes: []
      };
    }

    _homeDataCache = data;
    if (loading) loading.style.display = 'none';
    renderCinemaHero(data.featured || data.trending_now || []);
    renderCinemaShelves(data);
  } catch (err) {
    console.error('[Cinema] Failed to load home shelves:', err);
    if (loading) {
      loading.innerHTML = `
        <div style="text-align:center;color:#ef4444;padding:24px;">
          <p style="margin:0 0 10px;font-weight:600;">Failed to load cinema recommendations.</p>
          <button type="button" class="cinema-shelf-nav-btn" style="margin:0 auto;padding:6px 16px;width:auto;height:auto;font-size:12px;" id="cinema-home-retry-btn">Retry</button>
        </div>
      `;
      const retryBtn = loading.querySelector('#cinema-home-retry-btn');
      if (retryBtn) retryBtn.addEventListener('click', () => loadCinemaHome(true));
    }
  }
}

let _heroItems = [];
let _heroIndex = 0;

function renderCinemaHero(items) {
  const modal = _getContainer();
  if (!modal) return;
  const heroContainer = modal.querySelector('#cinema-hero-container');
  if (!heroContainer) return;

  const list = (Array.isArray(items) ? items : []).filter(it => it && (it.slug || it.id)).slice(0, 10);
  _heroItems = list;
  if (!list.length) {
    heroContainer.innerHTML = '';
    return;
  }

  list.forEach(item => {
    const slug = String(item.slug || item.id || '');
    if (slug) _loadedItemsMap.set(slug, item);
    if (item.id) _loadedItemsMap.set(String(item.id), item);
  });

  if (_heroIndex >= list.length || _heroIndex < 0) _heroIndex = 0;

  const paintSlide = () => {
    const item = _heroItems[_heroIndex];
    if (!item) return;
    const isSeries = item.contentType === 'tv_series' || !!item.numberOfSeasons;
    const slug = String(item.slug || item.id || '');
    const title = String(item.title || item.name || 'Untitled');
    const backdrop = getBackdropUrl(item.backdropPath || item.backdrop) || getPosterUrl(item.posterPath || item.poster);
    const logo = getLogoUrl(item.logoPath);
    const ratingNum = parseFloat(item.voteAverage);
    const rating = Number.isFinite(ratingNum) && ratingNum > 0 ? ratingNum.toFixed(1) : '';
    const year = String(item.releaseDate || item.firstAirDate || '').slice(0, 4);
    const runtime = !isSeries && item.runtime ? `${item.runtime} min` : (isSeries && item.numberOfSeasons ? `${item.numberOfSeasons} Season${item.numberOfSeasons > 1 ? 's' : ''}` : '');
    const quality = String(item.quality || (isSeries ? 'SERIES' : 'HD')).toUpperCase();
    const genres = (Array.isArray(item.genres) ? item.genres : []).slice(0, 3)
      .map(g => (typeof g === 'object' && g ? g.name : g))
      .filter(Boolean);
    const overview = String(item.overview || item.tagline || '').trim();
    const isLoved = isInWatchlist(slug, item.id);

    const dotsHtml = _heroItems.length > 1
      ? _heroItems.map((s, idx) => `
          <button type="button" class="idlix-hero-dot ${idx === _heroIndex ? 'active' : ''}" data-hero-idx="${idx}" aria-label="Slide ${idx + 1}: ${escapeHtml(s.title || '')}"></button>
        `).join('')
      : '';

    heroContainer.innerHTML = `
      <section class="idlix-hero" aria-label="Featured Spotlight">
        ${backdrop ? `<img class="idlix-hero-bg" src="${escapeHtml(backdrop)}" alt="" width="1280" height="720">` : ''}
        <div class="idlix-hero-scrim"></div>
        <div class="idlix-hero-content">
          <div class="idlix-hero-badges">
            <span class="idlix-hero-eyebrow">SPOTLIGHT</span>
            <span class="idlix-hero-type">${isSeries ? 'SERIES' : 'MOVIE'}</span>
            ${quality && quality !== 'SERIES' ? `<span class="idlix-hero-quality">${escapeHtml(quality)}</span>` : ''}
          </div>
          ${logo
            ? `<div class="idlix-hero-logo-wrap"><img class="idlix-hero-logo" src="${escapeHtml(logo)}" alt="${escapeHtml(title)}" onerror="this.style.display='none';this.nextElementSibling.style.display='block'"><h2 class="idlix-hero-title" style="display:none;">${escapeHtml(title)}</h2></div>`
            : `<h2 class="idlix-hero-title">${escapeHtml(title)}</h2>`}
          <div class="idlix-hero-meta">
            ${rating ? `<span class="idlix-hero-rating">${ICONS.star} ${escapeHtml(rating)}</span>` : ''}
            ${year ? `<span>${escapeHtml(year)}</span>` : ''}
            ${runtime ? `<span>${escapeHtml(runtime)}</span>` : ''}
            ${genres.map(g => `<span class="idlix-hero-genre">${escapeHtml(g)}</span>`).join('')}
          </div>
          ${overview ? `<p class="idlix-hero-overview">${escapeHtml(overview)}</p>` : ''}
          <div class="idlix-hero-actions">
            <button type="button" class="idlix-hero-btn-primary" data-hero-open="1">
              ${ICONS.play}
              <span>${isSeries ? 'Tonton Series' : 'Putar Sekarang'}</span>
            </button>
            <button type="button" class="idlix-hero-btn-secondary" data-hero-open="1">
              <span>Detail</span>
            </button>
            <button type="button" class="idlix-hero-btn-icon movie-card-btn-love ${isLoved ? 'active' : ''}" data-slug="${escapeHtml(slug)}" data-id="${escapeHtml(item.id || '')}" aria-label="${isLoved ? 'Hapus dari Watchlist' : 'Tambah ke Watchlist'}" title="${isLoved ? 'Remove from Watchlist' : 'Add to Watchlist'}">
              ${isLoved ? ICONS.heartFilled : ICONS.heartOutline}
            </button>
          </div>
        </div>
        ${_heroItems.length > 1 ? `
          <div class="idlix-hero-controls">
            <div class="idlix-hero-dots" role="tablist" aria-label="Pilih sorotan">${dotsHtml}</div>
            <div class="idlix-hero-arrows">
              <button type="button" class="idlix-hero-arrow" data-hero-step="-1" aria-label="Sorotan sebelumnya">${ICONS.chevronLeft}</button>
              <button type="button" class="idlix-hero-arrow" data-hero-step="1" aria-label="Sorotan berikutnya">${ICONS.chevronRight}</button>
            </div>
          </div>
        ` : ''}
      </section>
    `;

    heroContainer.querySelectorAll('[data-hero-open]').forEach(btn => {
      btn.addEventListener('click', () => openDetail(slug, isSeries ? 'series' : 'movie'));
    });

    const loveBtn = heroContainer.querySelector('.idlix-hero-btn-icon');
    if (loveBtn) {
      loveBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const willBeLoved = !loveBtn.classList.contains('active');
        const payload = {
          ...item,
          slug,
          id: item.id || slug,
          contentId: item.id || slug,
          isSeries
        };
        if (willBeLoved) addToWatchlist(payload);
        else removeFromWatchlist(slug || item.id);

        document.querySelectorAll(`.movie-card-btn-love[data-slug="${CSS.escape(slug)}"]`).forEach(b => {
          b.classList.toggle('active', willBeLoved);
          b.innerHTML = willBeLoved ? ICONS.heartFilled : ICONS.heartOutline;
          b.title = willBeLoved ? 'Remove from Watchlist' : 'Add to Watchlist';
        });
      });
    }

    heroContainer.querySelectorAll('[data-hero-idx]').forEach(dot => {
      dot.addEventListener('click', () => {
        _heroIndex = parseInt(dot.getAttribute('data-hero-idx'), 10) || 0;
        paintSlide();
      });
    });

    heroContainer.querySelectorAll('[data-hero-step]').forEach(arrow => {
      arrow.addEventListener('click', () => {
        const delta = parseInt(arrow.getAttribute('data-hero-step'), 10) || 1;
        _heroIndex = (_heroIndex + delta + _heroItems.length) % _heroItems.length;
        paintSlide();
      });
    });
  };

  paintSlide();
}

function renderCinemaShelves(data) {
  const modal = _getContainer();
  if (!modal) return;
  const container = modal.querySelector('#cinema-shelves-container');
  if (!container) return;

  const isIdlix = String(data.provider || '').toUpperCase().includes('IDLIX');
  const trendingNow = Array.isArray(data.trending_now) ? data.trending_now : [];
  const trendingId = Array.isArray(data.trending_indonesia) ? data.trending_indonesia : [];
  const nowKeys = trendingNow.slice(0, 6).map(x => x.slug || x.id).join('|');
  const idKeys = trendingId.slice(0, 6).map(x => x.slug || x.id).join('|');
  const hasDistinctCountry = trendingId.length > 0 && idKeys !== nowKeys;

  const shelvesConfig = [
    {
      id: 'trending-now',
      title: 'Trending Now',
      tag: isIdlix ? 'IDLIX' : 'Popular',
      subtitle: '',
      items: trendingNow,
      isEpisode: false,
      ranked: true
    },
    ...(hasDistinctCountry ? [{
      id: 'trending-indonesia',
      title: 'Trending in Indonesia',
      tag: 'ID',
      subtitle: '',
      items: trendingId,
      isEpisode: false
    }] : []),
    {
      id: 'trending-movies',
      title: 'Trending Movies',
      tag: 'Movies',
      subtitle: '',
      items: data.trending_movies || [],
      isEpisode: false
    },
    {
      id: 'trending-series',
      title: 'Trending Series',
      tag: 'Series',
      subtitle: '',
      items: data.trending_series || [],
      isEpisode: false
    },
    {
      id: 'network-originals',
      title: isIdlix ? 'Network Originals' : 'Netflix Originals',
      tag: 'Originals',
      subtitle: '',
      items: data.netflix_originals || [],
      isEpisode: false
    },
    {
      id: 'recently-added-movie',
      title: 'Recently Added Movies',
      tag: 'New',
      subtitle: '',
      items: data.recent_movies || [],
      isEpisode: false
    },
    {
      id: 'recently-added-series',
      title: 'Recently Added Series',
      tag: 'New',
      subtitle: '',
      items: data.recent_series || [],
      isEpisode: false
    },
    {
      id: 'recently-added-episode',
      title: 'Recently Added Episodes',
      tag: 'Episodes',
      subtitle: '',
      items: data.recent_episodes || [],
      isEpisode: true
    }
  ].filter(cfg => Array.isArray(cfg.items) && cfg.items.length > 0);

  const html = shelvesConfig.map(cfg => {
    const trackId = `shelf-${cfg.id}-track`;
    const cardsHtml = cfg.isEpisode
      ? renderEpisodeShelfCards(cfg.items)
      : renderShelfCards(cfg.items, cfg.id, { ranked: !!cfg.ranked });

    return `
      <section class="cinema-shelf ${cfg.ranked ? 'cinema-shelf-ranked' : ''}" data-shelf="${cfg.id}">
        <div class="cinema-shelf-header">
          <div class="cinema-shelf-title-wrap">
            <h3 class="cinema-shelf-title">${escapeHtml(cfg.title)}</h3>
            ${cfg.tag ? `<span class="cinema-shelf-tag">${escapeHtml(cfg.tag)}</span>` : ''}
          </div>
          <div class="cinema-shelf-actions">
            <button type="button" class="cinema-shelf-nav-btn prev" aria-label="Geser ke kiri" data-shelf-target="${trackId}">
              ${ICONS.chevronLeft}
            </button>
            <button type="button" class="cinema-shelf-nav-btn next" aria-label="Geser ke kanan" data-shelf-target="${trackId}">
              ${ICONS.chevronRight}
            </button>
          </div>
        </div>
        <div class="cinema-shelf-track" id="${trackId}">
          ${cardsHtml}
        </div>
      </section>
    `;
  }).join('');

  container.innerHTML = html;

  // Bind shelf navigation buttons
  container.querySelectorAll('.cinema-shelf-nav-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      const targetId = btn.getAttribute('data-shelf-target');
      const track = container.querySelector(`#${targetId}`);
      if (!track) return;
      const isPrev = btn.classList.contains('prev');
      const scrollAmount = track.clientWidth * 0.78;
      track.scrollBy({
        left: isPrev ? -scrollAmount : scrollAmount,
        behavior: 'smooth'
      });
    });
  });

  // Bind standard cards click
  container.querySelectorAll('.movie-card').forEach(card => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('.movie-card-btn-love')) return;
      const slug = card.getAttribute('data-slug');
      const type = card.getAttribute('data-type');
      openDetail(slug, type);
    });
  });

  // Bind episode cards click
  container.querySelectorAll('.cinema-episode-card').forEach(card => {
    card.addEventListener('click', () => {
      const seriesSlug = card.getAttribute('data-series-slug');
      if (seriesSlug) {
        openDetail(seriesSlug, 'series');
      }
    });
  });

  // Bind love button clicks in shelves
  container.querySelectorAll('.movie-card-btn-love').forEach(loveBtn => {
    loveBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const slug = loveBtn.getAttribute('data-slug');
      const id = loveBtn.getAttribute('data-id');
      const raw = _loadedItemsMap.get(slug) || _loadedItemsMap.get(id);
      const card = loveBtn.closest('.movie-card');
      const isSeries = card ? card.getAttribute('data-type') === 'series' : false;

      const itemToSave = raw ? {
        ...raw,
        slug: raw.slug || slug,
        id: raw.id || id || slug,
        contentId: raw.id || id || slug,
        isSeries: raw.contentType === 'tv_series' || isSeries
      } : {
        id: id || slug,
        contentId: id || slug,
        slug: slug,
        title: card ? card.querySelector('.movie-card-title')?.textContent : 'Title',
        poster: card ? card.querySelector('.movie-card-poster')?.src : '',
        isSeries: isSeries
      };

      const willBeLoved = !loveBtn.classList.contains('active');
      if (willBeLoved) {
        addToWatchlist(itemToSave);
      } else {
        removeFromWatchlist(slug || id);
      }

      // Sync heart states across all matching buttons in DOM
      document.querySelectorAll(`.movie-card-btn-love[data-slug="${CSS.escape(slug || '')}"]`).forEach(b => {
        b.classList.toggle('active', willBeLoved);
        b.innerHTML = willBeLoved ? ICONS.heartFilled : ICONS.heartOutline;
        b.title = willBeLoved ? 'Remove from Watchlist' : 'Add to Watchlist';
      });
    });
  });
}

function renderShelfCards(items, shelfId, opts = {}) {
  if (!items || items.length === 0) {
    return `<div class="cinema-shelf-empty">No titles available.</div>`;
  }

  const isRanked = !!opts.ranked;

  items.forEach(item => {
    const slug = String(item.slug || item.id || '');
    if (slug) _loadedItemsMap.set(slug, item);
    if (item.id) _loadedItemsMap.set(String(item.id), item);
  });

  return items.map((item, idx) => {
    const title = String(item.title || item.name || 'Untitled');
    const poster = getPosterUrl(item.posterPath || item.poster);
    const ratingNum = parseFloat(item.voteAverage);
    const rating = Number.isFinite(ratingNum) && ratingNum > 0 ? ratingNum.toFixed(1) : '';
    const isSeries = item.contentType === 'tv_series' || !!item.numberOfSeasons;
    const rawQual = String(item.quality || '').trim().toUpperCase();
    const badgeLabel = isSeries ? (item.numberOfSeasons ? `S${item.numberOfSeasons}` : 'SERIES') : (rawQual || 'HD');
    const year = String(item.releaseDate || item.firstAirDate || '').slice(0, 4);
    const network = isSeries && Array.isArray(item.networks) && item.networks[0] ? String(item.networks[0]) : '';
    const subParts = [year, isSeries ? (network || 'Series') : 'Movie'].filter(Boolean);
    const slug = String(item.slug || item.id || '');
    const isLoved = isInWatchlist(slug, item.id);

    const cardHtml = `
      <div class="movie-card" data-slug="${escapeHtml(slug)}" data-type="${isSeries ? 'series' : 'movie'}">
        <div class="movie-card-poster-wrap">
          <img class="movie-card-poster" src="${escapeHtml(poster)}" alt="${escapeHtml(title)}" loading="lazy" width="200" height="300" onerror="this.src='data:image/svg+xml;utf8,<svg xmlns=\\'http://www.w3.org/2000/svg\\' width=\'200\' height=\'300\'><rect width=\'200\' height=\'300\' fill=\'%2313161d\'/></svg>'">
          ${rating ? `<div class="movie-card-badge-rating">${ICONS.star} ${escapeHtml(rating)}</div>` : ''}
          <div class="movie-card-badge-quality ${isSeries ? 'is-series' : ''}">${escapeHtml(badgeLabel)}</div>
          <button type="button" class="movie-card-btn-love ${isLoved ? 'active' : ''}" data-slug="${escapeHtml(slug)}" data-id="${escapeHtml(item.id || '')}" title="${isLoved ? 'Remove from Watchlist' : 'Add to Watchlist'}" aria-label="${isLoved ? 'Remove from Watchlist' : 'Add to Watchlist'}">
            ${isLoved ? ICONS.heartFilled : ICONS.heartOutline}
          </button>
          <div class="movie-card-overlay-play">
            <div class="movie-card-play-icon">${ICONS.play}</div>
          </div>
        </div>
        <div class="movie-card-info">
          <div class="movie-card-title" title="${escapeHtml(title)}">${escapeHtml(title)}</div>
          <div class="movie-card-sub">${escapeHtml(subParts.join(' • '))}</div>
        </div>
      </div>
    `;

    if (isRanked) {
      return `
        <div class="cinema-ranked-item">
          <span class="cinema-rank-num" aria-hidden="true">${idx + 1}</span>
          ${cardHtml}
        </div>
      `;
    }
    return cardHtml;
  }).join('');
}

function renderEpisodeShelfCards(items) {
  if (!items || items.length === 0) {
    return `<div class="cinema-shelf-empty">No recent episodes available.</div>`;
  }

  return items.map(item => {
    const seriesTitle = String(item.series?.title || 'Series');
    const seriesSlug = String(item.series?.slug || item.slug || item.id || '');
    const epNum = item.episodeNumber || 1;
    const sNum = item.season?.seasonNumber || 1;
    const epName = String(item.name || `Episode ${epNum}`);
    const still = getPosterUrl(item.stillPath || item.series?.posterPath);

    return `
      <div class="cinema-episode-card" data-series-slug="${escapeHtml(seriesSlug)}" data-episode-id="${escapeHtml(item.id || '')}" title="${escapeHtml(seriesTitle)} - S${sNum} E${epNum}">
        <div class="cinema-episode-thumb">
          <img src="${escapeHtml(still)}" alt="${escapeHtml(epName)}" loading="lazy" width="300" height="169" onerror="this.src='data:image/svg+xml;utf8,<svg xmlns=\\'http://www.w3.org/2000/svg\\' width=\'300\' height=\'169\'><rect width=\'300\' height=\'169\' fill=\'%2313161d\'/></svg>'">
          <div class="cinema-episode-badge">S${sNum} • E${epNum}</div>
          <div class="movie-card-overlay-play">
            <div class="movie-card-play-icon">${ICONS.play}</div>
          </div>
        </div>
        <div class="cinema-episode-info">
          <div class="cinema-episode-series" title="${escapeHtml(seriesTitle)}">${escapeHtml(seriesTitle)}</div>
          <div class="cinema-episode-title" title="${escapeHtml(epName)}">${escapeHtml(epName)}</div>
        </div>
      </div>
    `;
  }).join('');
}

// ── Catalog & Search Loaders ───────────────────────────────────────────────
async function loadCurrentCatalog() {
  const modal = _getContainer();
  if (!modal) return;

  const grid = modal.querySelector('#movie-grid');
  const heading = modal.querySelector('#movie-catalog-heading');
  const meta = modal.querySelector('#movie-catalog-meta');
  const pagination = modal.querySelector('#movie-pagination');

  grid.innerHTML = `<div class="movie-loading-center"><div class="movie-spinner"></div><span>Loading ${_currentTab === 'series' ? 'Series' : 'Movies'}...</span></div>`;
  meta.textContent = `Page ${_currentPage}`;
  heading.textContent = _currentTab === 'series' ? 'Popular Series' : 'Popular Movies';

  try {
    const data = await fetchCatalog(_currentTab, _currentPage, _activeGenre);
    const items = data.data || data.results || (Array.isArray(data) ? data : []);
    renderCatalogGrid(items);

    // Update pagination
    const prevBtn = modal.querySelector('#movie-prev-page');
    const nextBtn = modal.querySelector('#movie-next-page');
    const indicator = modal.querySelector('#movie-page-indicator');

    prevBtn.disabled = _currentPage <= 1;
    indicator.textContent = `Page ${_currentPage}`;
    // If fewer than limit returned, disable next
    nextBtn.disabled = items.length < 18;
    pagination.style.display = 'flex';
  } catch (e) {
    grid.innerHTML = `
      <div class="movie-loading-center" style="color:var(--red,#e06c75);">
        <span>Failed to load catalog: ${e.message}</span>
        <button type="button" class="movie-page-btn" id="movie-retry-catalog" style="margin-top:10px;">Retry</button>
      </div>
    `;
    const retryBtn = modal.querySelector('#movie-retry-catalog');
    if (retryBtn) retryBtn.addEventListener('click', loadCurrentCatalog);
  }
}

async function loadSearchResults() {
  const modal = _getContainer();
  if (!modal) return;

  const grid = modal.querySelector('#movie-grid');
  const heading = modal.querySelector('#movie-catalog-heading');
  const meta = modal.querySelector('#movie-catalog-meta');
  const pagination = modal.querySelector('#movie-pagination');

  grid.innerHTML = `<div class="movie-loading-center"><div class="movie-spinner"></div><span>Searching "${_searchQuery}"...</span></div>`;
  heading.textContent = `Search Results: "${_searchQuery}"`;
  meta.textContent = '';
  pagination.style.display = 'none';

  try {
    const data = await searchContent(_searchQuery);
    const items = data.results || data.data || (Array.isArray(data) ? data : []);
    if (items.length === 0) {
      grid.innerHTML = `<div class="movie-loading-center"><span>No titles found for "${_searchQuery}".</span></div>`;
      return;
    }
    renderCatalogGrid(items);
  } catch (e) {
    grid.innerHTML = `<div class="movie-loading-center" style="color:var(--red,#e06c75);"><span>Search failed: ${e.message}</span></div>`;
  }
}

// ── Render Catalog Grid ────────────────────────────────────────────────────
function renderCatalogGrid(items) {
  const modal = _getContainer();
  if (!modal) return;
  const grid = modal.querySelector('#movie-grid');

  if (!items || items.length === 0) {
    grid.innerHTML = `<div class="movie-loading-center"><span>No titles found.</span></div>`;
    return;
  }

  // Register all items in fast lookup map
  items.forEach(item => {
    const slug = String(item.slug || item.id || '');
    if (slug) _loadedItemsMap.set(slug, item);
    if (item.id) _loadedItemsMap.set(String(item.id), item);
  });

  const html = items.map(item => {
    const title = item.title || item.name || 'Untitled';
    const poster = getPosterUrl(item.posterPath || item.poster);
    const rating = item.voteAverage ? (parseFloat(item.voteAverage).toFixed(1)) : (item.rating || 'N/A');
    const quality = item.quality || 'HD';
    const year = (item.releaseDate || item.firstAirDate || '').slice(0, 4);
    const isSeries = item.contentType === 'tv_series' || _currentTab === 'series' || !!item.numberOfSeasons;
    const slug = item.slug || item.id;
    const isLoved = isInWatchlist(slug, item.id);

    return `
      <div class="movie-card" data-slug="${slug}" data-type="${isSeries ? 'series' : 'movie'}">
        <div class="movie-card-poster-wrap">
          <img class="movie-card-poster" src="${poster}" alt="${title}" loading="lazy" onerror="this.src='data:image/svg+xml;utf8,<svg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'200\\' height=\\'300\\'><rect width=\\'200\\' height=\\'300\\' fill=\\'%231e212b\\'/></svg>'">
          ${rating !== 'N/A' ? `<div class="movie-card-badge-rating">${ICONS.star} ${rating}</div>` : ''}
          <div class="movie-card-badge-quality">${isSeries ? 'SERIES' : quality}</div>
          <button type="button" class="movie-card-btn-love ${isLoved ? 'active' : ''}" data-slug="${slug}" data-id="${item.id || ''}" title="${isLoved ? 'Remove from Watchlist' : 'Add to Watchlist'}">
            ${isLoved ? ICONS.heartFilled : ICONS.heartOutline}
          </button>
          <div class="movie-card-overlay-play">
            <div class="movie-card-play-icon">${ICONS.play}</div>
          </div>
        </div>
        <div class="movie-card-info">
          <div class="movie-card-title" title="${title}">${title}</div>
          <div class="movie-card-sub">${year ? `${year} • ` : ''}${isSeries ? 'Series' : 'Movie'}</div>
        </div>
      </div>
    `;
  }).join('');

  grid.innerHTML = html;

  // Bind card clicks
  grid.querySelectorAll('.movie-card').forEach(card => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('.movie-card-btn-love')) return;
      const slug = card.getAttribute('data-slug');
      const type = card.getAttribute('data-type');
      openDetail(slug, type);
    });
  });

  // Bind love button clicks
  grid.querySelectorAll('.movie-card-btn-love').forEach(loveBtn => {
    loveBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const slug = loveBtn.getAttribute('data-slug');
      const id = loveBtn.getAttribute('data-id');
      const raw = _loadedItemsMap.get(slug) || _loadedItemsMap.get(id);
      const card = loveBtn.closest('.movie-card');
      const isSeries = card ? card.getAttribute('data-type') === 'series' : false;

      const itemToSave = raw ? {
        ...raw,
        slug: raw.slug || slug,
        id: raw.id || id || slug,
        contentId: raw.id || id || slug,
        isSeries: raw.contentType === 'tv_series' || isSeries
      } : {
        id: id || slug,
        contentId: id || slug,
        slug: slug,
        title: card ? card.querySelector('.movie-card-title')?.textContent : 'Title',
        poster: card ? card.querySelector('.movie-card-poster')?.src : '',
        isSeries: isSeries
      };

      const nowLoved = toggleWatchlist(itemToSave);
      loveBtn.classList.toggle('active', nowLoved);
      loveBtn.innerHTML = nowLoved ? ICONS.heartFilled : ICONS.heartOutline;
      loveBtn.title = nowLoved ? 'Remove from Watchlist' : 'Add to Watchlist';
    });
  });
}

// ── Render Detail View ─────────────────────────────────────────────────────
async function openDetail(slug, type = 'movie') {
  switchView('detail');
  const modal = _getContainer();
  if (!modal) return;
  const container = modal.querySelector('#movie-detail-content');
  container.innerHTML = `<div class="movie-loading-center"><div class="movie-spinner"></div><span>Loading details...</span></div>`;

  try {
    const isSeries = type === 'series' || type === 'tv_series';
    const data = isSeries ? await fetchSeriesDetail(slug) : await fetchMovieDetail(slug);
    _currentDetail = { ...data, isSeries, slug, type: isSeries ? 'tv_series' : 'movie' };
    const isLoved = isInWatchlist(slug, data.id);

    const title = data.title || data.name || 'Untitled';
    const poster = getPosterUrl(data.posterPath || data.poster);
    const rating = data.voteAverage ? (parseFloat(data.voteAverage).toFixed(1)) : 'N/A';
    const year = (data.releaseDate || data.firstAirDate || '').slice(0, 4);
    const runtime = data.runtime ? `${data.runtime} min` : (data.duration ? `${data.duration} min` : '');
    const genres = (data.genres || []).map(g => `<span class="movie-detail-genre-tag">${g.name || g}</span>`).join('');
    const synopsis = data.overview || data.synopsis || 'No synopsis available for this title.';

    let episodesHtml = '';
    if (isSeries) {
      const seasons = data.seasons || [];
      const initialSeasonObj = seasons.length > 0 ? seasons[0] : (data.defaultSeason || { seasonNumber: 1, name: 'Season 1' });
      const initialSeasonNum = String(initialSeasonObj.seasonNumber || 1);
      const initialSeasonName = initialSeasonObj.name || `Season ${initialSeasonNum}`;

      const seasonTabs = seasons.map((s, idx) => {
        const sNum = String(s.seasonNumber || (idx + 1));
        const sName = s.name || `Season ${sNum}`;
        const isActive = sNum === initialSeasonNum;
        return `
          <button type="button" class="movie-season-tab ${isActive ? 'active' : ''}" data-season="${sNum}" data-name="${sName}">
            ${sName}
          </button>
        `;
      }).join('');

      episodesHtml = `
        <div class="movie-series-section">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;gap:8px;flex-wrap:wrap;">
            <h4 style="margin:0;font-size:14px;font-weight:700;">Episodes</h4>
            <span id="movie-season-active-label" style="font-size:12px;opacity:0.75;font-weight:600;">${initialSeasonName}</span>
          </div>
          ${seasonTabs ? `<div class="movie-season-tabs" id="movie-season-tabs">${seasonTabs}</div>` : ''}
          <div class="movie-episodes-grid" id="movie-episodes-grid">
            <div class="movie-loading-center" style="grid-column: 1 / -1; padding: 24px;">
              <div class="movie-spinner"></div>
              <span style="font-size:12px;margin-top:8px;">Loading episodes...</span>
            </div>
          </div>
        </div>
      `;
    }

    container.innerHTML = `
      <div class="movie-detail-view">
        <div class="movie-detail-hero">
          <img class="movie-detail-poster" src="${poster}" alt="${title}">
          <div class="movie-detail-info">
            <h2 class="movie-detail-title">${title}</h2>
            <div class="movie-detail-meta-row">
              ${rating !== 'N/A' ? `<span class="movie-detail-rating">${ICONS.star} ${rating}</span>` : ''}
              ${year ? `<span class="movie-detail-badge">${year}</span>` : ''}
              ${runtime ? `<span class="movie-detail-badge">${runtime}</span>` : ''}
              <span class="movie-detail-badge">${isSeries ? 'Series' : 'Movie'}</span>
            </div>
            ${genres ? `<div class="movie-detail-genres">${genres}</div>` : ''}
            <p class="movie-detail-synopsis">${synopsis}</p>
            
            <div class="movie-detail-action-bar">
              ${!isSeries ? `
                <button type="button" class="movie-btn-play-large" id="movie-btn-play-now">
                  ${ICONS.play} <span>Play Movie</span>
                </button>
              ` : ''}
              <button type="button" class="movie-btn-download-detail" id="movie-btn-download-now" title="Download Media">
                ${ICONS.download}
                <span>Download</span>
              </button>
              <button type="button" class="movie-btn-watchlist-detail ${isLoved ? 'active' : ''}" id="movie-btn-watchlist-toggle" title="${isLoved ? 'Remove from Watchlist' : 'Add to Watchlist'}">
                ${isLoved ? ICONS.heartFilled : ICONS.heartOutline}
                <span>${isLoved ? 'Saved' : 'Watchlist'}</span>
              </button>
            </div>
          </div>
        </div>

        ${episodesHtml}
      </div>
    `;

    // Wire Movie play button
    const playBtn = container.querySelector('#movie-btn-play-now');
    if (playBtn) {
      playBtn.addEventListener('click', () => {
        startPlayback({
          contentType: 'movie',
          contentId: data.id || slug,
          title: title,
          poster: poster,
          slug: slug,
          tmdbId: data.tmdbId || data.tmdb_id,
          imdbId: data.imdbId || data.imdb_id
        });
      });
    }

    // Wire Movie download button
    const downloadBtn = container.querySelector('#movie-btn-download-now');
    if (downloadBtn) {
      downloadBtn.addEventListener('click', () => {
        openMovieDownloadModal({
          title: title,
          poster: poster,
          tmdbId: data.tmdbId || data.tmdb_id,
          imdbId: data.imdbId || data.imdb_id,
          contentId: data.id || slug,
          contentType: isSeries ? 'tv_series' : 'movie',
          isSeries: isSeries,
          seasons: data.seasons || [],
          defaultSeason: data.defaultSeason,
          year: year
        });
      });
    }

    // Wire Watchlist toggle button
    const watchlistBtn = container.querySelector('#movie-btn-watchlist-toggle');
    if (watchlistBtn) {
      watchlistBtn.addEventListener('click', () => {
        const itemToSave = {
          ..._currentDetail,
          id: data.id || slug,
          contentId: data.id || slug,
          slug: slug,
          title: title,
          poster: poster,
          posterPath: data.posterPath || data.poster || '',
          rating: rating,
          voteAverage: data.voteAverage,
          year: year,
          quality: 'HD',
          contentType: isSeries ? 'tv_series' : 'movie',
          isSeries: isSeries,
          overview: synopsis
        };
        const nowLoved = toggleWatchlist(itemToSave);
        watchlistBtn.classList.toggle('active', nowLoved);
        watchlistBtn.innerHTML = `
          ${nowLoved ? ICONS.heartFilled : ICONS.heartOutline}
          <span>${nowLoved ? 'Saved' : 'Watchlist'}</span>
        `;
        watchlistBtn.title = nowLoved ? 'Remove from Watchlist' : 'Add to Watchlist';
      });
    }

    // Wire Series Season tabs and episodes
    if (isSeries) {
      const episodesGrid = container.querySelector('#movie-episodes-grid');
      const activeLabel = container.querySelector('#movie-season-active-label');
      const seasonTabs = container.querySelectorAll('.movie-season-tab');
      const seasons = data.seasons || [];

      // Local season episodes cache so switching between already visited seasons is instant
      const seasonCache = new Map();
      if (data.defaultSeason && data.defaultSeason.seasonNumber && Array.isArray(data.defaultSeason.episodes)) {
        seasonCache.set(String(data.defaultSeason.seasonNumber), data.defaultSeason.episodes);
      }

      let currentSeasonNum = seasons.length > 0 ? String(seasons[0].seasonNumber || 1) : (data.defaultSeason?.seasonNumber ? String(data.defaultSeason.seasonNumber) : '1');
      let currentSeasonName = seasons.length > 0 ? (seasons[0].name || `Season ${currentSeasonNum}`) : (data.defaultSeason?.name || `Season ${currentSeasonNum}`);

      const renderEpisodeCards = (episodes, sNum, sName) => {
        if (!episodesGrid) return;
        if (activeLabel) {
          activeLabel.textContent = `${sName} • ${episodes.length} Episodes`;
        }

        if (!episodes || episodes.length === 0) {
          episodesGrid.innerHTML = `
            <div style="grid-column: 1 / -1; opacity:0.6; font-size:12px; padding:30px; text-align:center;">
              No episodes available for ${sName}.
            </div>
          `;
          return;
        }

        episodesGrid.innerHTML = episodes.map(ep => {
          const epNum = ep.episodeNumber;
          const epName = ep.name || `Episode ${epNum}`;
          return `
            <div class="movie-episode-card" data-epid="${ep.id}" data-epnum="${epNum}" data-title="${epName}">
              <span class="movie-episode-number">EPISODE ${epNum}</span>
              <span class="movie-episode-title" title="${epName}">${epName}</span>
            </div>
          `;
        }).join('');

        // Wire click on each episode card
        episodesGrid.querySelectorAll('.movie-episode-card').forEach(epCard => {
          epCard.addEventListener('click', () => {
            const epId = epCard.getAttribute('data-epid');
            const epTitle = epCard.getAttribute('data-title');
            const epNum = epCard.getAttribute('data-epnum');
            startPlayback({
              contentType: 'episode',
              contentId: epId,
              title: `${title} - S${sNum}:E${epNum} ${epTitle}`,
              poster: poster,
              slug: slug,
              isSeries: true,
              seriesTitle: title,
              seasonNumber: parseInt(sNum, 10),
              seasonName: sName,
              episodeNumber: parseInt(epNum, 10),
              episodeTitle: epTitle,
              episodesList: episodes,
              allSeasons: seasons,
              tmdbId: data.tmdbId || data.tmdb_id,
              imdbId: data.imdbId || data.imdb_id
            });
          });
        });
      };

      const loadSeason = async (sNum, sName) => {
        currentSeasonNum = sNum;
        currentSeasonName = sName;

        if (activeLabel) {
          activeLabel.textContent = sName;
        }

        // If cached, render immediately without network request
        if (seasonCache.has(sNum)) {
          renderEpisodeCards(seasonCache.get(sNum), sNum, sName);
          return;
        }

        // Show loading spinner in episodes grid
        if (episodesGrid) {
          episodesGrid.innerHTML = `
            <div class="movie-loading-center" style="grid-column: 1 / -1; padding: 30px;">
              <div class="movie-spinner"></div>
              <span style="font-size:12px;margin-top:8px;">Loading ${sName}...</span>
            </div>
          `;
        }

        try {
          const res = await fetchSeasonDetail(slug, sNum);
          const eps = (res && res.season && res.season.episodes) || (res && res.episodes) || [];
          seasonCache.set(sNum, eps);

          // Only render if user is still on this season (avoid async race condition)
          if (currentSeasonNum === sNum) {
            renderEpisodeCards(eps, sNum, sName);
          }
        } catch (err) {
          console.error(`[Cinema] Error loading season ${sNum}:`, err);
          if (currentSeasonNum === sNum && episodesGrid) {
            episodesGrid.innerHTML = `
              <div class="movie-loading-center" style="grid-column: 1 / -1; color:var(--red,#e06c75); padding: 30px;">
                <span>Failed to load ${sName}: ${err.message}</span>
                <button type="button" class="movie-page-btn" id="movie-retry-season" style="margin-top:10px;">
                  Retry
                </button>
              </div>
            `;
            const retryBtn = episodesGrid.querySelector('#movie-retry-season');
            if (retryBtn) {
              retryBtn.addEventListener('click', () => loadSeason(sNum, sName));
            }
          }
        }
      };

      // Wire season tab clicks
      seasonTabs.forEach(tab => {
        tab.addEventListener('click', () => {
          const sNum = tab.getAttribute('data-season');
          const sName = tab.getAttribute('data-name') || tab.textContent.trim();
          if (tab.classList.contains('active')) return;

          seasonTabs.forEach(t => t.classList.remove('active'));
          tab.classList.add('active');
          tab.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });

          loadSeason(sNum, sName);
        });
      });

      // Initial load of the first season
      loadSeason(currentSeasonNum, currentSeasonName);
    }

  } catch (e) {
    container.innerHTML = `<div class="movie-loading-center" style="color:var(--red,#e06c75);"><span>Failed to load details: ${e.message}</span></div>`;
  }
}

// ── Series Episode Navigation Engine ───────────────────────────────────────
function updatePlayerSeriesNav() {
  const modal = _getContainer();
  if (!modal) return;
  const topbarPrev = modal.querySelector('#movie-topbar-prev-ep');
  const topbarNext = modal.querySelector('#movie-topbar-next-ep');

  if (!_currentPlaying || !_currentPlaying.isSeries || _currentPlaying.isAnime) {
    if (!_currentPlaying?.isAnime) {
      if (topbarPrev) topbarPrev.style.display = 'none';
      if (topbarNext) topbarNext.style.display = 'none';
    }
    return;
  }

  if (topbarPrev) topbarPrev.style.display = 'inline-flex';
  if (topbarNext) topbarNext.style.display = 'inline-flex';

  const epList = _currentPlaying.episodesList || [];
  const currentEpId = String(_currentPlaying.contentId || _currentPlaying.id || '');
  const currentEpNum = Number(_currentPlaying.episodeNumber);
  const currentSeasonNum = Number(_currentPlaying.seasonNumber || 1);
  const seasons = _currentPlaying.allSeasons || [];

  let idx = -1;
  if (epList.length > 0) {
    idx = epList.findIndex(e => String(e.id) === currentEpId || Number(e.episodeNumber) === currentEpNum);
  }

  const hasPrevSeason = seasons.some(s => Number(s.seasonNumber) < currentSeasonNum);
  const hasNextSeason = seasons.some(s => Number(s.seasonNumber) > currentSeasonNum);

  const hasPrev = idx > 0 || (idx === 0 && hasPrevSeason) || (idx === -1 && hasPrevSeason);
  const hasNext = (idx >= 0 && idx < epList.length - 1) || hasNextSeason;

  if (topbarPrev) topbarPrev.disabled = !hasPrev;
  if (topbarNext) topbarNext.disabled = !hasNext;
}

async function playNeighborEpisode(direction) {
  if (!_currentPlaying || !_currentPlaying.isSeries) return;
  if (_currentPlaying.isAnime) {
    const cur = Number(_currentPlaying.episodeNumber) || 1;
    const nextEp = direction === 'next' ? cur + 1 : Math.max(1, cur - 1);
    if (window.animeModule && typeof window.animeModule.playAnimeEpisode === 'function' && _currentPlaying.slug) {
      window.animeModule.playAnimeEpisode(_currentPlaying.slug, nextEp);
    }
    return;
  }

  const epList = _currentPlaying.episodesList || [];
  const currentEpId = String(_currentPlaying.contentId || _currentPlaying.id || '');
  const currentEpNum = Number(_currentPlaying.episodeNumber);
  const currentSeasonNum = Number(_currentPlaying.seasonNumber || 1);
  const currentSeasonName = _currentPlaying.seasonName || `Season ${currentSeasonNum}`;
  const seasons = _currentPlaying.allSeasons || [];
  const slug = _currentPlaying.slug;
  const seriesTitle = _currentPlaying.seriesTitle || _currentPlaying.title?.split(' - ')[0] || 'Serial';
  const poster = _currentPlaying.poster || '';

  let idx = -1;
  if (epList.length > 0) {
    idx = epList.findIndex(e => String(e.id) === currentEpId || Number(e.episodeNumber) === currentEpNum);
  }

  if (direction === 'next') {
    // 1. Next episode within current season
    if (idx >= 0 && idx < epList.length - 1) {
      const nextEp = epList[idx + 1];
      startPlayback({
        contentType: 'episode',
        contentId: nextEp.id,
        title: `${seriesTitle} - S${currentSeasonNum}:E${nextEp.episodeNumber} ${nextEp.name || `Episode ${nextEp.episodeNumber}`}`,
        poster: poster,
        slug: slug,
        isSeries: true,
        seriesTitle: seriesTitle,
        seasonNumber: currentSeasonNum,
        seasonName: currentSeasonName,
        episodeNumber: nextEp.episodeNumber,
        episodeTitle: nextEp.name,
        episodesList: epList,
        allSeasons: seasons,
        tmdbId: _currentPlaying?.tmdbId,
        imdbId: _currentPlaying?.imdbId
      });
      return;
    }

    // 2. Next season if available
    const nextSeason = seasons.find(s => Number(s.seasonNumber) > currentSeasonNum);
    if (nextSeason) {
      const nextSeasonNum = Number(nextSeason.seasonNumber);
      const nextSeasonName = nextSeason.name || `Season ${nextSeasonNum}`;
      if (uiModule && uiModule.showToast) {
        uiModule.showToast(`Beralih ke ${nextSeasonName}...`);
      }
      try {
        const res = await fetchSeasonDetail(slug, nextSeasonNum);
        const nextEps = (res && res.season && res.season.episodes) || (res && res.episodes) || [];
        if (nextEps.length > 0) {
          const firstEp = nextEps[0];
          startPlayback({
            contentType: 'episode',
            contentId: firstEp.id,
            title: `${seriesTitle} - S${nextSeasonNum}:E${firstEp.episodeNumber} ${firstEp.name || `Episode ${firstEp.episodeNumber}`}`,
            poster: poster,
            slug: slug,
            isSeries: true,
            seriesTitle: seriesTitle,
            seasonNumber: nextSeasonNum,
            seasonName: nextSeasonName,
            episodeNumber: firstEp.episodeNumber,
            episodeTitle: firstEp.name,
            episodesList: nextEps,
            allSeasons: seasons,
            tmdbId: _currentPlaying?.tmdbId,
            imdbId: _currentPlaying?.imdbId
          });
          return;
        }
      } catch (err) {
        console.error('[Cinema] Gagal memuat season berikutnya:', err);
        if (uiModule && uiModule.showToast) {
          uiModule.showToast('Gagal memuat season berikutnya: ' + err.message);
        }
      }
    } else {
      if (uiModule && uiModule.showToast) {
        uiModule.showToast('Ini adalah episode terakhir.');
      }
    }

  } else if (direction === 'prev') {
    // 1. Prev episode within current season
    if (idx > 0) {
      const prevEp = epList[idx - 1];
      startPlayback({
        contentType: 'episode',
        contentId: prevEp.id,
        title: `${seriesTitle} - S${currentSeasonNum}:E${prevEp.episodeNumber} ${prevEp.name || `Episode ${prevEp.episodeNumber}`}`,
        poster: poster,
        slug: slug,
        isSeries: true,
        seriesTitle: seriesTitle,
        seasonNumber: currentSeasonNum,
        seasonName: currentSeasonName,
        episodeNumber: prevEp.episodeNumber,
        episodeTitle: prevEp.name,
        episodesList: epList,
        allSeasons: seasons,
        tmdbId: _currentPlaying?.tmdbId,
        imdbId: _currentPlaying?.imdbId
      });
      return;
    }

    // 2. Previous season if available
    const prevSeasons = seasons.filter(s => Number(s.seasonNumber) < currentSeasonNum);
    if (prevSeasons.length > 0) {
      const prevSeason = prevSeasons[prevSeasons.length - 1];
      const prevSeasonNum = Number(prevSeason.seasonNumber);
      const prevSeasonName = prevSeason.name || `Season ${prevSeasonNum}`;
      if (uiModule && uiModule.showToast) {
        uiModule.showToast(`Beralih ke ${prevSeasonName}...`);
      }
      try {
        const res = await fetchSeasonDetail(slug, prevSeasonNum);
        const prevEps = (res && res.season && res.season.episodes) || (res && res.episodes) || [];
        if (prevEps.length > 0) {
          const lastEp = prevEps[prevEps.length - 1];
          startPlayback({
            contentType: 'episode',
            contentId: lastEp.id,
            title: `${seriesTitle} - S${prevSeasonNum}:E${lastEp.episodeNumber} ${lastEp.name || `Episode ${lastEp.episodeNumber}`}`,
            poster: poster,
            slug: slug,
            isSeries: true,
            seriesTitle: seriesTitle,
            seasonNumber: prevSeasonNum,
            seasonName: prevSeasonName,
            episodeNumber: lastEp.episodeNumber,
            episodeTitle: lastEp.name,
            episodesList: prevEps,
            allSeasons: seasons,
            tmdbId: _currentPlaying?.tmdbId,
            imdbId: _currentPlaying?.imdbId
          });
          return;
        }
      } catch (err) {
        console.error('[Cinema] Gagal memuat season sebelumnya:', err);
        if (uiModule && uiModule.showToast) {
          uiModule.showToast('Gagal memuat season sebelumnya: ' + err.message);
        }
      }
    } else {
      if (uiModule && uiModule.showToast) {
        uiModule.showToast('Ini adalah episode pertama.');
      }
    }
  }
}

// ── Stream Playback Engine ─────────────────────────────────────────────────
async function startPlayback(meta) {
  if (!meta) return;
  if (meta.isAnime || meta.contentType === 'anime') {
    if (window.animeModule && typeof window.animeModule.playAnimeEpisode === 'function') {
      window.animeModule.playAnimeEpisode(meta.slug, meta.episodeNumber || 1);
      return;
    }
  }
  // Normalize IDs and content types so resume from history always works
  meta.contentId = meta.contentId || meta.id;
  meta.id = meta.contentId;
  meta.contentType = meta.contentType || (meta.isSeries ? 'episode' : 'movie');

  // Copy TMDB/IMDB ids if in _currentDetail
  if (!meta.tmdbId && _currentDetail) {
    meta.tmdbId = _currentDetail.tmdbId || _currentDetail.tmdb_id;
    meta.imdbId = _currentDetail.imdbId || _currentDetail.imdb_id;
  }

  // Parse season and episode numbers from title if missing
  if (meta.isSeries) {
    if (!meta.seasonNumber || !meta.episodeNumber) {
      const match = (meta.title || '').match(/S(\d+):E(\d+)/i);
      if (match) {
        meta.seasonNumber = meta.seasonNumber || parseInt(match[1], 10);
        meta.episodeNumber = meta.episodeNumber || parseInt(match[2], 10);
      }
    }
  }

  _currentPlaying = meta;
  switchView('player');

  const modal = _getContainer();
  if (!modal) return;

  const playerTitle = modal.querySelector('#movie-player-title');
  if (playerTitle) {
    playerTitle.textContent = meta.title || 'Video Stream';
  }

  // Synchronize next/prev episode navigation
  updatePlayerSeriesNav();

  // If resumed from history and series metadata is not in memory, fetch in background
  if (meta.isSeries && meta.slug && (!meta.episodesList || meta.episodesList.length === 0)) {
    (async () => {
      try {
        const sDetail = await fetchSeriesDetail(meta.slug);
        if (sDetail && sDetail.seasons) {
          meta.allSeasons = sDetail.seasons;
        }
        if (sDetail) {
          meta.tmdbId = meta.tmdbId || sDetail.tmdbId || sDetail.tmdb_id;
          meta.imdbId = meta.imdbId || sDetail.imdbId || sDetail.imdb_id;
        }
        const sNum = meta.seasonNumber || 1;
        const seasonData = await fetchSeasonDetail(meta.slug, sNum);
        const eps = (seasonData && seasonData.season && seasonData.season.episodes) || (seasonData && seasonData.episodes) || [];
        if (eps.length > 0) {
          meta.episodesList = eps;
          meta.seasonName = (seasonData && seasonData.season && seasonData.season.name) || `Season ${sNum}`;
          updatePlayerSeriesNav();
        }
      } catch (e) {
        console.warn('[Cinema] Background series nav sync skipped:', e);
      }
    })();
  }

  const overlay = modal.querySelector('#movie-resolve-overlay');
  const timerText = modal.querySelector('#movie-resolve-timer');
  const progressFill = modal.querySelector('#movie-progress-bar-fill');
  const resolveTitle = modal.querySelector('#movie-resolve-title');
  const resolveMsg = modal.querySelector('#movie-resolve-msg');
  const video = modal.querySelector('#movie-player-video');

  // Stop previous stream but preserve current playing metadata
  stopPlayback(false);

  // Show overlay with animated countdown (15s timeout)
  if (overlay) overlay.style.display = 'flex';
  if (resolveTitle) resolveTitle.textContent = 'Menghubungkan ke Stream Server';
  if (resolveMsg) resolveMsg.textContent = 'Memeriksa ketersediaan server streaming...';
  if (timerText) timerText.textContent = '15s';
  if (progressFill) progressFill.style.width = '0%';

  let countdown = 15;
  const startMs = Date.now();
  const totalDuration = 15000;

  clearInterval(_resolveTimer);
  _resolveTimer = setInterval(() => {
    countdown = Math.max(0, countdown - 1);
    if (timerText) timerText.textContent = `${countdown}s`;
    const elapsed = Date.now() - startMs;
    const pct = Math.min(95, (elapsed / totalDuration) * 100);
    if (progressFill) progressFill.style.width = `${pct}%`;
  }, 1000);

  try {
    // Ensure Hls.js library is loaded
    await ensureHlsLoaded();

    // Call backend playback resolver with slug and season/episode for metadata
    const playback = await resolvePlaybackStream(
      meta.contentType,
      meta.contentId,
      meta.title,
      meta.slug,
      meta.seasonNumber || 1,
      meta.episodeNumber || 1,
      meta.tmdbId,
      meta.imdbId
    );

    if (playback.tmdbId) meta.tmdbId = playback.tmdbId;
    if (playback.imdbId) meta.imdbId = playback.imdbId;

    clearInterval(_resolveTimer);

    if (playback.activeSource && playback.activeSource.gateRequired && !playback.activeSource.url) {
      await runIdlixTurnstilePlaybackFlow(playback, playback.activeSource, meta);
      return;
    }

    if (progressFill) progressFill.style.width = '100%';
    if (timerText) timerText.textContent = 'Siap!';
    if (resolveTitle) resolveTitle.textContent = 'Stream Siap Dijalankan!';
    if (resolveMsg) resolveMsg.textContent = playback.streamType === 'embed' ? 'Menyiapkan pemutar multi-stream...' : 'Memulai pemutaran master HLS video...';

    setTimeout(() => {
      if (overlay) overlay.style.display = 'none';
      if (playback.streamType === 'embed') {
        mountEmbedStreamToPlayer(playback, meta);
      } else {
        mountStreamToVideo(video, playback, meta);
      }
    }, 400);

  } catch (err) {
    clearInterval(_resolveTimer);
    console.error('[Cinema] Stream resolution failed:', err);
    if (resolveTitle) resolveTitle.textContent = 'Gagal Memuat Stream';
    if (resolveMsg) resolveMsg.textContent = err.message || 'Koneksi ke provider CDN terputus.';
    if (timerText) timerText.textContent = '❌';
    if (progressFill) progressFill.style.width = '0%';
    if (uiModule && uiModule.showToast) {
      uiModule.showToast('Gagal memutar video: ' + err.message);
    }
  }
}

function _renderServerSelect(serverSelect, playback, meta, onSwitchCallback) {
  if (!serverSelect || !playback.sources || playback.sources.length === 0) {
    if (serverSelect) serverSelect.style.display = 'none';
    return;
  }

  serverSelect.innerHTML = playback.sources.map(s => {
    const isAvail = s.available !== false;
    const isSel = (playback.activeSource && s.id === playback.activeSource.id) || (!playback.activeSource && isAvail);
    const badge = isAvail ? '🟢' : '🔴';
    const reasonLabel = s.statusText || 'Tidak Tersedia';
    const statusTxt = isAvail ? '' : ` (${reasonLabel})`;
    const disAttr = isAvail ? '' : 'disabled';
    const optClass = isAvail ? 'server-opt-online' : 'server-opt-offline';
    const inlineStyle = isAvail
      ? 'color: #3fb950; background: #161b22;'
      : 'color: #f85149; background: #2b1417; cursor: not-allowed;';

    return `<option value="${escapeHtml(s.id)}" title="${escapeHtml(reasonLabel)}" class="${optClass}" style="${inlineStyle}" ${disAttr} ${isSel ? 'selected' : ''}>${badge} ${escapeHtml(s.name)}${escapeHtml(statusTxt)}</option>`;
  }).join('');

  serverSelect.style.display = 'inline-block';

  serverSelect.onchange = (e) => {
    const selectedId = e.target.value;
    const targetSource = playback.sources.find(s => s.id === selectedId);
    if (!targetSource || targetSource.available === false) {
      if (playback.activeSource) {
        serverSelect.value = playback.activeSource.id;
      }
      if (uiModule && uiModule.showToast) {
        uiModule.showToast('Server ini tidak tersedia untuk konten ini.');
      }
      return;
    }

    if (onSwitchCallback) {
      onSwitchCallback(targetSource);
    }
  };
}

function mountEmbedStreamToPlayer(playback, meta) {
  const modal = _getContainer();
  if (!modal) return;

  const wrapper = modal.querySelector('#movie-player-wrapper');
  const video = modal.querySelector('#movie-player-video');
  const iframe = modal.querySelector('#movie-player-iframe');
  const controls = modal.querySelector('#movie-custom-controls');
  const subOverlay = modal.querySelector('#movie-sub-overlay');
  const topbarSubBtn = modal.querySelector('#movie-topbar-sub');
  const topbarFsBtn = modal.querySelector('#movie-player-fullscreen-btn');
  const serverSelect = modal.querySelector('#movie-server-select');

  const activateEmbedState = () => {
    if (video) {
      video.pause();
      video.style.display = 'none';
    }
    if (_hlsInstance) {
      _hlsInstance.destroy();
      _hlsInstance = null;
    }
    if (controls) controls.style.display = 'none';
    if (wrapper) wrapper.classList.add('is-embed-mode');
    if (topbarSubBtn) topbarSubBtn.style.display = 'inline-flex';
    if (topbarFsBtn) topbarFsBtn.style.display = 'inline-flex';
    initEmbedPostMessageListener();
    _embedMode = true;
    _embedHasPostMessage = false;
    _embedManualPaused = false;
    const hasCues = !!(window._currentSubCues && window._currentSubCues.length > 0);
    setEmbedClockState(0, hasCues);
    startEmbedSubtitleLoop();
  };

  activateEmbedState();
  if (subOverlay && (!window._currentSubCues || !window._currentSubCues.length)) {
    subOverlay.style.display = 'none';
  }

  if (typeof window !== 'undefined') {
    window._currentAnimePlaying = null;
  }
  initMovieSubtitleTracks(playback, meta);

  // Show iframe player
  if (iframe) {
    iframe.style.display = 'block';
    const activeUrl = (playback.activeSource && playback.activeSource.url) || (playback.sources && playback.sources[0] && playback.sources[0].url);
    if (activeUrl && iframe.src !== activeUrl) {
      iframe.src = activeUrl;
    }
  }

  // Populate Server Selector dropdown in topbar
  if (serverSelect) {
    _renderServerSelect(serverSelect, playback, meta, (targetSource) => {
      if (targetSource.gateRequired && !targetSource.url) {
        if (iframe) {
          iframe.src = 'about:blank';
          iframe.style.display = 'none';
        }
        runIdlixTurnstilePlaybackFlow(playback, targetSource, meta);
        return;
      }
      if (targetSource.type === 'embed') {
        activateEmbedState();
        if (iframe) {
          iframe.style.display = 'block';
          iframe.src = targetSource.url;
        }
        playback.activeSource = targetSource;
        if (uiModule && uiModule.showToast) {
          uiModule.showToast(`Beralih ke ${targetSource.name}`);
        }
      } else {
        if (iframe) {
          iframe.src = 'about:blank';
          iframe.style.display = 'none';
        }
        const nextHlsUrl = targetSource.url || playback.hlsMasterUrl;
        mountStreamToVideo(video, { ...playback, activeSource: targetSource, hlsMasterUrl: nextHlsUrl, streamType: targetSource.type }, meta);
        if (uiModule && uiModule.showToast) {
          uiModule.showToast(`Beralih ke ${targetSource.name}`);
        }
      }
    });
  }

  // Save to history immediately
  saveWatchHistoryItem({
    id: meta.contentId,
    contentId: meta.contentId,
    title: meta.title,
    poster: meta.poster,
    contentType: meta.contentType,
    slug: meta.slug,
    isSeries: !!meta.isSeries,
    seasonNumber: meta.seasonNumber,
    episodeNumber: meta.episodeNumber,
    tmdbId: meta.tmdbId,
    imdbId: meta.imdbId,
    currentTime: 0,
    duration: playback.durationSec || 0
  });

  if (playback.notice && uiModule && uiModule.showToast) {
    uiModule.showToast(playback.notice);
  }
}

function mountStreamToVideo(video, playback, meta) {
  const modal = _getContainer();
  stopEmbedSubtitleLoop();
  _embedMode = false;
  _embedClockPlaying = false;
  _embedHasPostMessage = false;
  const wrapper = modal ? modal.querySelector('#movie-player-wrapper') : document.getElementById('movie-player-wrapper');
  if (wrapper) wrapper.classList.remove('is-embed-mode');
  const topbarSubBtn = modal ? modal.querySelector('#movie-topbar-sub') : document.getElementById('movie-topbar-sub');
  if (topbarSubBtn) topbarSubBtn.style.display = 'none';
  const topbarFsBtn = modal ? modal.querySelector('#movie-player-fullscreen-btn') : document.getElementById('movie-player-fullscreen-btn');
  if (topbarFsBtn) topbarFsBtn.style.display = 'none';
  syncEmbedClockUI();

  const iframe = modal ? modal.querySelector('#movie-player-iframe') : document.getElementById('movie-player-iframe');
  if (iframe) {
    iframe.src = 'about:blank';
    iframe.style.display = 'none';
  }
  if (video) video.style.display = 'block';
  const controls = modal ? modal.querySelector('#movie-custom-controls') : document.getElementById('movie-custom-controls');
  if (controls) controls.style.display = '';

  const serverSelect = modal ? modal.querySelector('#movie-server-select') : document.getElementById('movie-server-select');
  if (serverSelect) {
    _renderServerSelect(serverSelect, playback, meta, (targetSource) => {
      if (targetSource.gateRequired && !targetSource.url) {
        if (video) video.pause();
        runIdlixTurnstilePlaybackFlow(playback, targetSource, meta);
        return;
      }
      if (targetSource.type === 'embed') {
        mountEmbedStreamToPlayer({ ...playback, activeSource: targetSource }, meta);
      } else {
        const nextHlsUrl = targetSource.url || playback.hlsMasterUrl;
        mountStreamToVideo(video, { ...playback, activeSource: targetSource, hlsMasterUrl: nextHlsUrl, streamType: targetSource.type }, meta);
        if (uiModule && uiModule.showToast) {
          uiModule.showToast(`Beralih ke ${targetSource.name}`);
        }
      }
    });
  }

  if (playback.notice && uiModule && uiModule.showToast) {
    uiModule.showToast(playback.notice);
  }

  const hlsUrl = playback.hlsMasterUrl;
  if (!hlsUrl) {
    alert('URL streaming tidak ditemukan dari provider.');
    return;
  }

  // Clear existing tracks
  while (video.firstChild) {
    video.removeChild(video.firstChild);
  }

  // Initialize Movie Subtitle Engine (Track Selector, Sync, Multi-Provider)
  if (typeof window !== 'undefined') {
    window._currentAnimePlaying = null;
  }
  initMovieSubtitleTracks(playback, meta);

  // Attach Subtitles if available to video DOM (disabled to avoid Win11 CC hijack)
  if (playback.subtitles && Array.isArray(playback.subtitles)) {
    playback.subtitles.forEach((sub, idx) => {
      const trackUrl = sub.url || sub.path;
      if (trackUrl) {
        const track = document.createElement('track');
        track.kind = 'subtitles';
        track.label = sub.label || sub.language || 'Bahasa Indonesia';
        track.srclang = sub.lang || sub.langCode || 'id';
        track.src = trackUrl;
        track.addEventListener('load', () => {
          if (track.track) track.track.mode = 'disabled';
        });
        video.appendChild(track);
      }
    });

    // Force sync subtitle display mode
    setTimeout(() => {
      updateVideoTextTracks();
    }, 400);
  }

  // Check saved progress from history (matching by id or contentId, string-safe)
  const history = getWatchHistory();
  const existing = history.find(h => String(h.id) === String(meta.contentId) || String(h.contentId) === String(meta.contentId));
  const resumeTime = existing && existing.currentTime > 10 ? existing.currentTime : 0;

  const isDirectMp4 = playback.streamType === 'direct' || (hlsUrl && hlsUrl.includes('.mp4'));

  if (isDirectMp4) {
    if (_hlsInstance) {
      _hlsInstance.destroy();
      _hlsInstance = null;
    }
    video.onerror = () => {
      const err = video.error;
      console.warn('[Cinema] Direct stream playback failed:', err);
      const fallbackSource = playback.sources && playback.sources.find(s => s.available !== false && s.id !== (playback.activeSource && playback.activeSource.id) && s.type === 'embed');
      if (fallbackSource) {
        if (uiModule && uiModule.showToast) {
          uiModule.showToast(`Stream native mengalami kendala. Otomatis beralih ke ${fallbackSource.name}...`);
        }
        mountEmbedStreamToPlayer({ ...playback, activeSource: fallbackSource }, meta);
      }
    };
    video.src = hlsUrl;
    video.addEventListener('loadedmetadata', () => {
      if (resumeTime > 10) video.currentTime = resumeTime;
      video.play().catch(e => console.log('[Cinema] Native autoplay blocked, click play to start:', e));
    }, { once: true });
    video.load();
    video.play().catch(e => console.log('[Cinema] Native autoplay blocked, click play to start:', e));
  } else if (window.Hls && window.Hls.isSupported()) {
    const hlsConfig = {
      enableWorker: true,
      lowLatencyMode: false,
      backBufferLength: 90,
      maxBufferLength: 60,
      maxMaxBufferLength: 120
    };
    if (resumeTime > 10) {
      hlsConfig.startPosition = resumeTime;
    }

    _hlsInstance = new window.Hls(hlsConfig);
    _hlsInstance.loadSource(hlsUrl);
    _hlsInstance.attachMedia(video);

    _hlsInstance.on(window.Hls.Events.MANIFEST_PARSED, () => {
      if (resumeTime > 10 && uiModule && uiModule.showToast) {
        uiModule.showToast(`Melanjutkan tayangan dari ${formatTime(resumeTime)}`);
      }
      video.play().catch(e => console.log('[Cinema] Autoplay blocked, click play to start:', e));
    });

    _hlsInstance.on(window.Hls.Events.ERROR, (event, data) => {
      if (data.fatal) {
        switch (data.type) {
          case window.Hls.ErrorTypes.NETWORK_ERROR:
            console.warn('[Cinema] HLS network error, recovering...', data);
            _hlsInstance.startLoad();
            break;
          case window.Hls.ErrorTypes.MEDIA_ERROR:
            console.warn('[Cinema] HLS media error, recovering...', data);
            _hlsInstance.recoverMediaError();
            break;
          default:
            console.error('[Cinema] HLS fatal error, destroying player', data);
            _hlsInstance.destroy();
            break;
        }
      }
    });

  } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
    // Safari / Native HLS
    video.src = hlsUrl;
    video.addEventListener('loadedmetadata', () => {
      if (resumeTime > 0) video.currentTime = resumeTime;
      video.play().catch(e => console.log('[Cinema] Native autoplay blocked:', e));
    });
  } else {
    alert('Browser Anda tidak mendukung pemutaran HLS streaming.');
  }

  // Save to history immediately
  saveWatchHistoryItem({
    id: meta.contentId,
    contentId: meta.contentId,
    title: meta.title,
    poster: meta.poster,
    contentType: meta.contentType,
    slug: meta.slug,
    isSeries: !!meta.isSeries,
    seasonNumber: meta.seasonNumber,
    episodeNumber: meta.episodeNumber,
    tmdbId: meta.tmdbId,
    imdbId: meta.imdbId,
    currentTime: resumeTime,
    duration: playback.durationSec || 0
  });
}

function stopPlayback(clearCurrentPlaying = true) {
  _idlixPlaybackRunId++;
  closeTurnstileModal('cancelled');
  clearInterval(_resolveTimer);
  stopEmbedSubtitleLoop();
  _embedMode = false;
  _embedClockTime = 0;
  _embedClockDuration = 0;
  _embedClockPlaying = false;
  _embedHasPostMessage = false;
  _embedManualPaused = false;
  setMovieSubtitleCues([], 0.0);
  const subText = document.getElementById('movie-sub-text');
  if (subText) subText.innerHTML = '';
  const modal = _getContainer();
  if (modal) {
    const wrapper = modal.querySelector('#movie-player-wrapper');
    if (wrapper) wrapper.classList.remove('is-embed-mode');
    const topbarSubBtn = modal.querySelector('#movie-topbar-sub');
    if (topbarSubBtn) topbarSubBtn.style.display = 'none';
    const topbarFsBtn = modal.querySelector('#movie-player-fullscreen-btn');
    if (topbarFsBtn) topbarFsBtn.style.display = 'none';
    const embedSyncGroup = modal.querySelector('#movie-embed-sub-sync-group');
    if (embedSyncGroup) embedSyncGroup.style.display = 'none';
    const video = modal.querySelector('#movie-player-video');
    if (video) {
      video.pause();
      video.removeAttribute('src');
      video.load();
      video.style.display = '';
    }
    const iframe = modal.querySelector('#movie-player-iframe');
    if (iframe) {
      iframe.src = 'about:blank';
      iframe.style.display = 'none';
    }
    const controls = modal.querySelector('#movie-custom-controls');
    if (controls) controls.style.display = '';
    const serverSelect = modal.querySelector('#movie-server-select');
    if (serverSelect && clearCurrentPlaying) {
      serverSelect.style.display = 'none';
      serverSelect.innerHTML = '';
    }
    const playerView = modal.querySelector('#movie-view-player');
    if (playerView) {
      playerView.classList.remove('mini-player-mode', 'has-custom-pos', 'mini-player-dragging');
      playerView.style.left = '';
      playerView.style.top = '';
      playerView.style.bottom = '';
      playerView.style.right = '';
      if (clearCurrentPlaying) {
        _miniPlayerPos = null;
      }
    }
    const nowPlayingTab = modal.querySelector('#movie-tab-now-playing');
    if (nowPlayingTab && clearCurrentPlaying) {
      nowPlayingTab.style.display = 'none';
      nowPlayingTab.classList.remove('active');
    }
    if (clearCurrentPlaying) {
      modal.classList.remove('cinema-mini-docked');
      if (!_open) {
        modal.classList.add('hidden');
        modal.style.display = 'none';
      }
    }
  }
  if (_hlsInstance) {
    _hlsInstance.destroy();
    _hlsInstance = null;
  }
  if (window._animeHls) {
    try {
      window._animeHls.destroy();
    } catch (e) {}
    window._animeHls = null;
  }
  const skipBtn = document.getElementById('anime-skip-btn');
  if (skipBtn) skipBtn.style.display = 'none';
  if (clearCurrentPlaying) {
    _wasInPlayerViewBeforeLeave = false;
    document.body.classList.remove('cinema-mini-active');
    _currentPlaying = null;
    if (typeof window !== 'undefined') {
      window._currentPlaying = null;
      window._currentAnimePlaying = null;
    }
    _currentMovieSubContext = {
      title: '',
      imdbId: '',
      tmdbId: '',
      season: 0,
      episode: 0,
      contentType: 'movie',
      subtitles: [],
      activeProvider: 'all',
    };
  }
}

// ── Render Watchlist Grid ──────────────────────────────────────────────────
function renderWatchlist(filterQuery = '') {
  const modal = _getContainer();
  if (!modal) return;
  const grid = modal.querySelector('#movie-watchlist-grid');
  const meta = modal.querySelector('#movie-watchlist-meta');
  const titleEl = modal.querySelector('#movie-watchlist-title');
  const clearBtn = modal.querySelector('#movie-clear-watchlist');
  if (!grid) return;

  let items = getWatchlist();
  if (filterQuery) {
    const q = filterQuery.toLowerCase();
    items = items.filter(x => (x.title || x.name || '').toLowerCase().includes(q));
    if (titleEl) titleEl.textContent = `Watchlist: "${filterQuery}"`;
  } else {
    if (titleEl) titleEl.textContent = 'Watchlist Saya';
  }

  if (meta) meta.textContent = `${items.length} Tayangan`;
  if (clearBtn) clearBtn.style.display = items.length > 0 ? 'flex' : 'none';

  if (!items || items.length === 0) {
    grid.innerHTML = `
      <div class="movie-watchlist-empty">
        <div class="movie-watchlist-empty-icon">${ICONS.heartFilled}</div>
        <h4 class="movie-watchlist-empty-title">${filterQuery ? 'Tidak Ada Hasil di Watchlist' : 'Watchlist Anda Masih Kosong'}</h4>
        <p class="movie-watchlist-empty-desc">${filterQuery ? `Tidak ada film atau serial TV yang cocok dengan pencarian "${filterQuery}".` : 'Simpan film dan serial TV favorit Anda dengan menekan ikon love ❤️ untuk ditonton nanti.'}</p>
        ${!filterQuery ? `
          <button type="button" class="movie-page-btn movie-btn-explore-watchlist" id="movie-btn-explore-catalog">
            ${ICONS.film} <span>Jelajahi Katalog Film</span>
          </button>
        ` : ''}
      </div>
    `;
    const exploreBtn = grid.querySelector('#movie-btn-explore-catalog');
    if (exploreBtn) {
      exploreBtn.addEventListener('click', () => switchTab('movies'));
    }
    return;
  }

  // Register all items in fast lookup map
  items.forEach(item => {
    const slug = String(item.slug || item.id || '');
    if (slug) _loadedItemsMap.set(slug, item);
    if (item.id) _loadedItemsMap.set(String(item.id), item);
  });

  const html = items.map(item => {
    const title = item.title || item.name || 'Tanpa Judul';
    const isAnime = !!item.isAnime || item.contentType === 'anime';
    const isSeries = !isAnime && (!!item.isSeries || item.contentType === 'tv_series');
    const typeLabel = isAnime ? 'Anime' : (isSeries ? 'Serial TV' : 'Film');
    const poster = item.poster && (item.poster.startsWith('http') || item.poster.startsWith('data:') || item.poster.startsWith('/'))
      ? item.poster
      : getPosterUrl(item.poster || item.posterPath);
    const rating = item.voteAverage ? (parseFloat(item.voteAverage).toFixed(1)) : (item.rating || 'N/A');
    const quality = item.quality || 'HD';
    const year = item.year || (item.releaseDate || item.firstAirDate || '').slice(0, 4);
    const slug = item.slug || item.id;

    return `
      <div class="movie-card" data-slug="${slug}" data-type="${isAnime ? 'anime' : (isSeries ? 'series' : 'movie')}">
        <div class="movie-card-poster-wrap">
          <img class="movie-card-poster" src="${poster}" alt="${title}" loading="lazy" onerror="this.src='data:image/svg+xml;utf8,<svg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'200\\' height=\\'300\\'><rect width=\\'200\\' height=\\'300\\' fill=\\'%231e212b\\'/></svg>'">
          ${rating !== 'N/A' ? `<div class="movie-card-badge-rating">${ICONS.star} ${rating}</div>` : ''}
          <div class="movie-card-badge-quality">${isAnime ? 'ANIME' : (isSeries ? 'SERIES' : quality)}</div>
          <button type="button" class="movie-card-btn-love active" data-slug="${slug}" data-id="${item.id || ''}" title="Hapus dari Watchlist">
            ${ICONS.heartFilled}
          </button>
          <div class="movie-card-overlay-play">
            <div class="movie-card-play-icon">${ICONS.play}</div>
          </div>
        </div>
        <div class="movie-card-info">
          <div class="movie-card-title" title="${title}">${title}</div>
          <div class="movie-card-sub">${year ? `${year} • ` : ''}${typeLabel}</div>
        </div>
      </div>
    `;
  }).join('');

  grid.innerHTML = html;

  // Bind card clicks
  grid.querySelectorAll('.movie-card').forEach(card => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('.movie-card-btn-love')) return;
      const slug = card.getAttribute('data-slug');
      const type = card.getAttribute('data-type');
      if (type === 'anime') {
        if (window.animeModule && typeof window.animeModule.openDetail === 'function') {
          window.animeModule.openDetail(slug);
        }
      } else {
        openDetail(slug, type);
      }
    });
  });

  // Bind love button clicks (remove from watchlist in this view)
  grid.querySelectorAll('.movie-card-btn-love').forEach(loveBtn => {
    loveBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const slug = loveBtn.getAttribute('data-slug');
      const id = loveBtn.getAttribute('data-id');
      removeFromWatchlist(slug || id);
      renderWatchlist(filterQuery);
    });
  });
}

// ── Render Watch History ───────────────────────────────────────────────────
function renderHistory() {
  const modal = _getContainer();
  if (!modal) return;
  const listContainer = modal.querySelector('#movie-history-list');
  const items = getWatchHistory();

  if (!items || items.length === 0) {
    listContainer.innerHTML = `<div class="movie-loading-center"><span>Belum ada riwayat tontonan.</span></div>`;
    return;
  }

  const html = items.map(item => {
    const progressPct = item.duration > 0 ? Math.min(100, Math.round((item.currentTime / item.duration) * 100)) : 0;
    const timeFormatted = `${formatTime(item.currentTime)} / ${formatTime(item.duration)}`;
    const poster = item.poster && (item.poster.startsWith('http') || item.poster.startsWith('data:') || item.poster.startsWith('/'))
      ? item.poster
      : getPosterUrl(item.poster || item.posterPath);

    return `
      <div class="movie-history-item" data-id="${item.id}">
        <img class="movie-history-poster" src="${poster}" alt="${item.title}" onerror="this.src='data:image/svg+xml;utf8,<svg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'200\\' height=\\'300\\'><rect width=\\'200\\' height=\\'300\\' fill=\\'%231e212b\\'/><text x=\\'50%\\' y=\\'50%\\' fill=\\'%23666\\' font-size=\\'14\\' text-anchor=\\'middle\\'>Poster</text></svg>'">
        <div class="movie-history-info">
          <div class="movie-history-title">${item.title}</div>
          <div class="movie-history-sub">Terakhir ditonton: ${timeFormatted} (${progressPct}%)</div>
          <div class="movie-history-progress-wrap">
            <div class="movie-history-progress-fill" style="width:${progressPct}%"></div>
          </div>
        </div>
        <div class="movie-history-actions">
          <button type="button" class="movie-page-btn movie-btn-resume" data-id="${item.id}" style="display:flex;align-items:center;gap:6px;">
            ${ICONS.play} <span>Lanjutkan</span>
          </button>
          <button type="button" class="movie-modal-btn-icon movie-btn-del-hist" data-id="${item.id}" title="Hapus dari riwayat">
            ${ICONS.trash}
          </button>
        </div>
      </div>
    `;
  }).join('');

  listContainer.innerHTML = html;

  // Wire Resume & Delete buttons + Whole Card Click
  listContainer.querySelectorAll('.movie-btn-resume').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.getAttribute('data-id');
      const item = items.find(x => String(x.id) === String(id) || String(x.contentId) === String(id));
      if (item) {
        if (item.isAnime || item.contentType === 'anime') {
          const epNum = item.episodeNumber || 1;
          if (window.animeModule && typeof window.animeModule.playAnimeEpisode === 'function') {
            window.animeModule.playAnimeEpisode(item.slug, epNum);
          }
        } else {
          startPlayback({
            ...item,
            contentId: item.contentId || item.id,
            contentType: item.contentType || (item.isSeries ? 'episode' : 'movie')
          });
        }
      }
    });
  });

  listContainer.querySelectorAll('.movie-history-item').forEach(itemEl => {
    itemEl.style.cursor = 'pointer';
    itemEl.addEventListener('click', (e) => {
      if (e.target.closest('.movie-btn-del-hist')) return;
      const id = itemEl.getAttribute('data-id');
      const item = items.find(x => String(x.id) === String(id) || String(x.contentId) === String(id));
      if (item) {
        if (item.isAnime || item.contentType === 'anime') {
          const epNum = item.episodeNumber || 1;
          if (window.animeModule && typeof window.animeModule.playAnimeEpisode === 'function') {
            window.animeModule.playAnimeEpisode(item.slug, epNum);
          }
        } else {
          startPlayback({
            ...item,
            contentId: item.contentId || item.id,
            contentType: item.contentType || (item.isSeries ? 'episode' : 'movie')
          });
        }
      }
    });
  });

  listContainer.querySelectorAll('.movie-btn-del-hist').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.getAttribute('data-id');
      removeWatchHistoryItem(id);
    });
  });
}

function formatTime(seconds) {
  if (!seconds || isNaN(seconds)) return '0:00';
  const sec = Math.floor(seconds);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) {
    return `${h}:${m < 10 ? '0' : ''}${m}:${s < 10 ? '0' : ''}${s}`;
  }
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

// ── Panel Lifecycle (Dedicated Window Mode like Home) ─────────────────────
export function openPanel() {
  let container = _ensureContainer();
  _open = true;

  document.body.classList.add('cinema-active');
  document.body.classList.remove('home-active');
  document.body.classList.remove('music-active');
  document.body.classList.remove('gdrive-active');
  document.body.classList.remove('tgdrive-active');
  document.body.classList.remove('getanything-active');
  document.body.classList.remove('extras-active');
  document.body.classList.remove('cinema-mini-active');

  // A failure in another view's closePanel must never block Cinema from rendering.
  ['musicModule', 'extrasModule', 'gdriveModule', 'tgdriveModule', 'getAnythingModule'].forEach(name => {
    const mod = window[name];
    if (mod && typeof mod.closePanel === 'function') {
      try { mod.closePanel(); } catch (err) { console.error(`[Cinema] ${name}.closePanel failed:`, err); }
    }
  });

  if (container) {
    container.classList.remove('cinema-mini-docked');
    container.classList.remove('hidden');
    container.style.display = 'flex';
  }

  const homeContainer = document.getElementById('home-container');
  if (homeContainer) homeContainer.classList.add('hidden');

  const chatContainer = document.getElementById('chat-container');
  if (chatContainer) chatContainer.style.display = 'none';

  // Toggle active highlights
  const homeBtn = document.getElementById('sidebar-home-btn');
  if (homeBtn) homeBtn.classList.remove('active');

  const railHome = document.getElementById('rail-home');
  if (railHome) railHome.classList.remove('active');

  const railMovie = document.getElementById('rail-movie');
  if (railMovie) railMovie.classList.add('active');

  // Deactivate any active chat session in the sidebar
  document.querySelectorAll('.session-item.active').forEach(el => el.classList.remove('active'));

  // Dismiss any open tool modals so Cinema is fully visible and focused
  const openCloseBtns = document.querySelectorAll('.modal-close, #notes-close-btn, .close-btn, .tool-modal-close');
  openCloseBtns.forEach(btn => {
    try { btn.click(); } catch (_) {}
  });

  // Ensure doc panel is closed immediately when in Cinema view
  if (window.documentModule && typeof window.documentModule.closePanel === 'function') {
    try { window.documentModule.closePanel(undefined, true); } catch (_) {}
  }
  document.body.classList.remove('doc-view');
  document.getElementById('doc-editor-pane')?.remove();
  document.getElementById('doc-divider')?.remove();

  const isPlaying = !!(_currentPlaying || (typeof window !== 'undefined' && window._currentAnimePlaying));
  if (isPlaying && _wasInPlayerViewBeforeLeave) {
    _wasInPlayerViewBeforeLeave = false;
    restoreFullPlayer();
    return;
  }

  // Load genres and home shelves on open
  initGenres();
  if (_currentTab === 'home') {
    switchTab('home');
  } else {
    const grid = container ? container.querySelector('#movie-grid') : null;
    if (grid && !grid.children.length) {
      loadCurrentCatalog();
    }
  }
}

export function closePanel(forceStop = false) {
  const isPlayer = (_currentView === 'player');
  _open = false;
  document.body.classList.remove('cinema-active');

  const railMovie = document.getElementById('rail-movie');
  if (railMovie) railMovie.classList.remove('active');

  const container = _getContainer();
  const isPlaying = !!(_currentPlaying || (typeof window !== 'undefined' && window._currentAnimePlaying));

  if (isPlaying && !forceStop) {
    _wasInPlayerViewBeforeLeave = isPlayer;
    minimizePlayer();
    if (container) {
      container.classList.remove('hidden');
      container.classList.add('cinema-mini-docked');
      container.style.display = 'block';
    }
    document.body.classList.add('cinema-mini-active');
    return;
  }

  _wasInPlayerViewBeforeLeave = false;
  document.body.classList.remove('cinema-mini-active');
  if (container) {
    container.classList.remove('cinema-mini-docked');
    container.classList.add('hidden');
    container.style.display = 'none';
  }

  stopPlayback(true);
}

export function isOpen() {
  const container = _getContainer();
  return !!(_open && container && !container.classList.contains('hidden'));
}

export function togglePanel() {
  if (_open) {
    if (_currentView !== 'catalog') {
      switchView('catalog');
    } else if (window.homeModule && window.homeModule.showHome) {
      window.homeModule.showHome();
    } else {
      closePanel();
    }
  } else {
    openPanel();
  }
}

// ── Auto-Bind Sidebar & Rail Triggers ───────────────────────────────────────
// ── Cinema Download Engine & Modal ──────────────────────────────────────────
let _currentDownloadContext = null;
let _downloadPollInterval = null;

function _showToast(msg) {
  if (typeof uiModule !== 'undefined' && uiModule && uiModule.showToast) {
    uiModule.showToast(msg);
  } else if (window.uiModule && window.uiModule.showToast) {
    window.uiModule.showToast(msg);
  } else {
    console.log('[Cinema Toast]', msg);
  }
}

function _ensureDownloadModal() {
  let dModal = document.getElementById('movie-download-modal');
  if (!dModal) {
    dModal = document.createElement('div');
    dModal.id = 'movie-download-modal';
    dModal.className = 'anime-modal-overlay hidden';
    dModal.style.zIndex = '2147483646';
    dModal.innerHTML = `
      <div class="anime-modal-sheet" style="max-width:540px;display:flex;flex-direction:column;">
        <div class="anime-modal-head">
          <h4 class="anime-modal-title" style="display:flex;align-items:center;gap:8px;">
            ${ICONS.download}
            <span id="mdm-header-title">Download Media</span>
          </h4>
          <button type="button" class="anime-modal-close-btn" id="mdm-close-btn" title="Close">✕</button>
        </div>
        <div class="anime-modal-body" style="padding:16px;display:flex;flex-direction:column;gap:14px;">
          <div id="mdm-loading" style="display:flex;flex-direction:column;align-items:center;padding:26px;gap:10px;">
            <div class="movie-spinner"></div>
            <span style="font-size:12px;opacity:0.8;">Mencari sumber video & subtitle...</span>
          </div>
          <div id="mdm-body" style="display:none;flex-direction:column;gap:14px;">
            <div style="display:flex;gap:12px;align-items:flex-start;">
              <img id="mdm-poster" src="" style="width:64px;height:92px;object-fit:cover;border-radius:6px;border:1px solid var(--border);flex-shrink:0;" alt="Poster" />
              <div style="flex:1;min-width:0;">
                <h4 id="mdm-title" style="margin:0 0 4px 0;font-size:14px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;"></h4>
                <div id="mdm-meta" style="font-size:11px;opacity:0.75;margin-bottom:8px;"></div>
                <div id="mdm-series-row" style="display:none;align-items:center;gap:8px;flex-wrap:wrap;">
                  <select class="movie-sub-track-select" id="mdm-season-select" style="max-width:140px;"></select>
                  <select class="movie-sub-track-select" id="mdm-episode-select" style="max-width:140px;"></select>
                </div>
              </div>
            </div>

            <div>
              <div style="font-size:11px;font-weight:600;opacity:0.7;margin-bottom:6px;text-transform:uppercase;letter-spacing:0.5px;">Kualitas Video</div>
              <div id="mdm-qualities" style="display:flex;flex-wrap:wrap;gap:8px;"></div>
            </div>

            <div>
              <div style="font-size:11px;font-weight:600;opacity:0.7;margin-bottom:6px;text-transform:uppercase;letter-spacing:0.5px;">Pilihan Subtitle</div>
              <select class="movie-sub-track-select" id="mdm-subtitles" style="width:100%;">
                <option value="">Tanpa Subtitle</option>
              </select>
            </div>

            <div style="display:flex;gap:10px;margin-top:8px;">
              <button type="button" class="anime-btn-primary" id="mdm-download-server-btn" style="flex:1.2;display:flex;align-items:center;justify-content:center;gap:8px;padding:10px 14px;font-size:13px;font-weight:600;">
                ${ICONS.download}
                <span>Unduh via OWS Server</span>
              </button>
              <button type="button" class="movie-btn-download-detail" id="mdm-download-browser-btn" style="flex:1;display:flex;align-items:center;justify-content:center;gap:6px;padding:10px 12px;font-size:12px;">
                <span>Unduh Browser</span>
              </button>
            </div>
          </div>
          <div id="mdm-error" style="display:none;padding:12px;background:rgba(224,108,117,0.12);border:1px solid #e06c75;border-radius:8px;font-size:12px;color:#e06c75;"></div>
        </div>
      </div>
    `;
    const cinemaContainer = document.getElementById('cinema-container');
    if (cinemaContainer) {
      cinemaContainer.appendChild(dModal);
    } else {
      document.body.appendChild(dModal);
    }
  }
  return dModal;
}

function initMovieDownloadModal(dModal) {
  const modal = dModal || document.getElementById('movie-download-modal');
  if (!modal || modal._boundEvents) return;
  modal._boundEvents = true;

  const closeBtn = modal.querySelector('#mdm-close-btn');
  if (closeBtn) {
    closeBtn.addEventListener('click', () => modal.classList.add('hidden'));
  }

  modal.addEventListener('click', (e) => {
    if (e.target === modal) {
      modal.classList.add('hidden');
    }
  });

  const serverBtn = modal.querySelector('#mdm-download-server-btn');
  if (serverBtn) {
    serverBtn.addEventListener('click', startServerDownload);
  }

  const browserBtn = modal.querySelector('#mdm-download-browser-btn');
  if (browserBtn) {
    browserBtn.addEventListener('click', startBrowserDownload);
  }
}

async function openMovieDownloadModal(meta) {
  const dModal = _ensureDownloadModal();
  if (!dModal) return;

  initMovieDownloadModal(dModal);

  // Mount modal inside fullscreen container if active, else inside cinemaContainer or body
  if (document.fullscreenElement) {
    if (dModal.parentElement !== document.fullscreenElement) {
      document.fullscreenElement.appendChild(dModal);
    }
  } else {
    const cinemaContainer = document.getElementById('cinema-container');
    const targetParent = cinemaContainer || document.body;
    if (dModal.parentElement !== targetParent) {
      targetParent.appendChild(dModal);
    }
  }

  _currentDownloadContext = {
    ...meta,
    selectedQuality: null,
    selectedSubtitle: null,
    resolvedOptions: null
  };

  const headerTitle = dModal.querySelector('#mdm-header-title');
  const posterEl = dModal.querySelector('#mdm-poster');
  const titleEl = dModal.querySelector('#mdm-title');
  const metaEl = dModal.querySelector('#mdm-meta');
  const loadingEl = dModal.querySelector('#mdm-loading');
  const bodyEl = dModal.querySelector('#mdm-body');
  const errorEl = dModal.querySelector('#mdm-error');
  const seriesRow = dModal.querySelector('#mdm-series-row');

  if (headerTitle) headerTitle.textContent = meta.isSeries ? 'Download Episode' : 'Download Movie';
  if (posterEl) posterEl.src = meta.poster || '';
  if (titleEl) titleEl.textContent = meta.title || 'Untitled';
  if (metaEl) {
    metaEl.textContent = `${meta.isSeries ? 'Series' : 'Movie'}${meta.year ? ` • ${meta.year}` : ''}`;
  }

  if (errorEl) {
    errorEl.style.display = 'none';
    errorEl.textContent = '';
  }
  if (loadingEl) loadingEl.style.display = 'flex';
  if (bodyEl) bodyEl.style.display = 'none';

  dModal.classList.remove('hidden');

  // If series, populate season and episode selectors
  if (meta.isSeries && seriesRow) {
    seriesRow.style.display = 'flex';
    populateSeriesSelectors(meta, dModal);
  } else if (seriesRow) {
    seriesRow.style.display = 'none';
  }

  await fetchAndRenderDownloadOptions(meta, dModal);
}

function populateSeriesSelectors(meta, dModal) {
  const modal = dModal || document.getElementById('movie-download-modal');
  if (!modal) return;

  const seasonSel = modal.querySelector('#mdm-season-select');
  const episodeSel = modal.querySelector('#mdm-episode-select');
  if (!seasonSel || !episodeSel) return;

  const seasons = meta.seasons || meta.allSeasons || [];
  let currentSeason = meta.seasonNumber || 1;
  let currentEpisode = meta.episodeNumber || 1;

  if (seasons.length > 0) {
    seasonSel.innerHTML = seasons.map((s, idx) => {
      const sNum = s.seasonNumber || (idx + 1);
      const sName = s.name || `Season ${sNum}`;
      return `<option value="${sNum}" ${sNum === currentSeason ? 'selected' : ''}>${sName}</option>`;
    }).join('');
  } else {
    seasonSel.innerHTML = `<option value="1">Season 1</option>`;
  }

  function updateEpisodes() {
    const sNum = parseInt(seasonSel.value, 10);
    const seasonObj = seasons.find(s => (s.seasonNumber || 1) === sNum);
    const episodes = (seasonObj && seasonObj.episodes) || meta.episodesList || [];
    if (episodes.length > 0) {
      episodeSel.innerHTML = episodes.map(ep => {
        const epNum = ep.episodeNumber;
        const epName = ep.name ? `Ep ${epNum}: ${ep.name}` : `Episode ${epNum}`;
        return `<option value="${epNum}" ${epNum === currentEpisode ? 'selected' : ''}>${epName}</option>`;
      }).join('');
    } else {
      let opts = '';
      for (let i = 1; i <= 24; i++) {
        opts += `<option value="${i}" ${i === currentEpisode ? 'selected' : ''}>Episode ${i}</option>`;
      }
      episodeSel.innerHTML = opts;
    }
  }

  updateEpisodes();

  seasonSel.onchange = () => {
    updateEpisodes();
    _currentDownloadContext.seasonNumber = parseInt(seasonSel.value, 10);
    _currentDownloadContext.episodeNumber = parseInt(episodeSel.value, 10);
    fetchAndRenderDownloadOptions(_currentDownloadContext, modal);
  };

  episodeSel.onchange = () => {
    _currentDownloadContext.episodeNumber = parseInt(episodeSel.value, 10);
    fetchAndRenderDownloadOptions(_currentDownloadContext, modal);
  };
}

async function fetchAndRenderDownloadOptions(meta, dModal) {
  const modal = dModal || document.getElementById('movie-download-modal');
  if (!modal) return;

  const loadingEl = modal.querySelector('#mdm-loading');
  const bodyEl = modal.querySelector('#mdm-body');
  const errorEl = modal.querySelector('#mdm-error');
  const qualitiesEl = modal.querySelector('#mdm-qualities');
  const subtitlesEl = modal.querySelector('#mdm-subtitles');

  if (loadingEl) loadingEl.style.display = 'flex';
  if (bodyEl) bodyEl.style.display = 'none';
  if (errorEl) errorEl.style.display = 'none';

  try {
    const isSeries = !!meta.isSeries;
    const season = meta.seasonNumber || 1;
    const episode = meta.episodeNumber || 1;
    const tmdbId = meta.tmdbId || '';
    const imdbId = meta.imdbId || '';
    const contentId = meta.contentId || '';
    const title = meta.title || '';

    const params = new URLSearchParams({
      content_type: isSeries ? 'tv_series' : 'movie',
      is_series: isSeries ? 'true' : 'false',
      season: String(season),
      episode: String(episode),
      title: title,
      content_id: contentId
    });
    if (tmdbId) params.append('tmdb_id', tmdbId);
    if (imdbId) params.append('imdb_id', imdbId);

    const resp = await fetch(`/api/movie/download/options?${params.toString()}`);
    const data = await resp.json();

    if (!data.success || (!data.qualities || data.qualities.length === 0)) {
      throw new Error(data.error || 'Sumber unduhan tidak ditemukan untuk judul ini.');
    }

    _currentDownloadContext.resolvedOptions = data;

    // Render Qualities chips
    if (qualitiesEl) {
      qualitiesEl.innerHTML = data.qualities.map((q, idx) => {
        const isFirst = idx === 0;
        return `
          <button type="button" class="mdm-quality-chip ${isFirst ? 'active' : ''}" data-idx="${idx}">
            <span class="mdm-chip-badge">${(q.type || 'mp4').toUpperCase()}</span>
            <span class="mdm-chip-label">${q.label}</span>
          </button>
        `;
      }).join('');

      _currentDownloadContext.selectedQuality = data.qualities[0];

      qualitiesEl.querySelectorAll('.mdm-quality-chip').forEach(chip => {
        chip.addEventListener('click', () => {
          qualitiesEl.querySelectorAll('.mdm-quality-chip').forEach(c => c.classList.remove('active'));
          chip.classList.add('active');
          const idx = parseInt(chip.getAttribute('data-idx'), 10);
          _currentDownloadContext.selectedQuality = data.qualities[idx];
        });
      });
    }

    // Render Subtitles dropdown
    if (subtitlesEl) {
      let subOptions = `<option value="">Tanpa Subtitle</option>`;
      (data.subtitles || []).forEach((sub, idx) => {
        const isDefault = sub.is_default;
        subOptions += `<option value="${idx}" ${isDefault ? 'selected' : ''}>${sub.label} (${(sub.type || 'srt').toUpperCase()})</option>`;
      });
      subtitlesEl.innerHTML = subOptions;

      const defaultSubIdx = (data.subtitles || []).findIndex(s => s.is_default);
      if (defaultSubIdx >= 0) {
        _currentDownloadContext.selectedSubtitle = data.subtitles[defaultSubIdx];
      } else {
        _currentDownloadContext.selectedSubtitle = null;
      }

      subtitlesEl.onchange = () => {
        const val = subtitlesEl.value;
        if (val === '') {
          _currentDownloadContext.selectedSubtitle = null;
        } else {
          _currentDownloadContext.selectedSubtitle = data.subtitles[parseInt(val, 10)];
        }
      };
    }

    if (loadingEl) loadingEl.style.display = 'none';
    if (bodyEl) bodyEl.style.display = 'flex';

  } catch (err) {
    if (loadingEl) loadingEl.style.display = 'none';
    if (errorEl) {
      errorEl.style.display = 'block';
      errorEl.textContent = `Gagal memuat opsi unduhan: ${err.message || err}`;
    }
  }
}

async function startServerDownload() {
  const ctx = _currentDownloadContext;
  if (!ctx || !ctx.selectedQuality) {
    _showToast('Pilih kualitas video terlebih dahulu.');
    return;
  }

  const dModal = document.getElementById('movie-download-modal');
  if (dModal) dModal.classList.add('hidden');

  let title = ctx.title;
  if (ctx.isSeries) {
    title = `${ctx.title} S${String(ctx.seasonNumber || 1).padStart(2, '0')}E${String(ctx.episodeNumber || 1).padStart(2, '0')}`;
  }

  _showToast(`Memulai unduhan: ${title} (${ctx.selectedQuality.quality})...`);

  try {
    const payload = {
      title: title,
      url: ctx.selectedQuality.url,
      type: ctx.selectedQuality.type,
      quality: ctx.selectedQuality.quality,
      headers: ctx.selectedQuality.headers || {},
      subtitle_url: ctx.selectedSubtitle ? ctx.selectedSubtitle.url : null,
      subtitle_lang: ctx.selectedSubtitle ? ctx.selectedSubtitle.lang : 'ind'
    };

    const resp = await fetch('/api/movie/download/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await resp.json();

    if (data.success) {
      startDownloadTracker();
    } else {
      _showToast(`Gagal memulai unduhan: ${data.error || 'Terjadi kesalahan'}`);
    }
  } catch (err) {
    _showToast(`Error: ${err.message || err}`);
  }
}

function startBrowserDownload() {
  const ctx = _currentDownloadContext;
  if (!ctx || !ctx.selectedQuality) {
    _showToast('Pilih kualitas video terlebih dahulu.');
    return;
  }

  const dModal = document.getElementById('movie-download-modal');
  if (dModal) dModal.classList.add('hidden');

  let baseTitle = (ctx.title || 'video').replace(/[\\/*?:"<>|]/g, '').trim();
  if (ctx.isSeries) {
    baseTitle = `${baseTitle}_S${String(ctx.seasonNumber || 1).padStart(2, '0')}E${String(ctx.episodeNumber || 1).padStart(2, '0')}`;
  }
  const filename = `${baseTitle}_${ctx.selectedQuality.quality}.mp4`;

  _showToast(`Mengunduh via browser: ${filename}...`);

  const proxyUrl = `/api/movie/download/proxy?url=${encodeURIComponent(ctx.selectedQuality.url)}&filename=${encodeURIComponent(filename)}&referer=${encodeURIComponent(ctx.selectedQuality.headers?.referer || '')}&origin=${encodeURIComponent(ctx.selectedQuality.headers?.origin || '')}`;

  const link = document.createElement('a');
  link.href = proxyUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  if (ctx.selectedSubtitle && ctx.selectedSubtitle.url) {
    setTimeout(() => {
      const subLink = document.createElement('a');
      subLink.href = ctx.selectedSubtitle.url;
      subLink.download = `${baseTitle}.srt`;
      subLink.target = '_blank';
      document.body.appendChild(subLink);
      subLink.click();
      document.body.removeChild(subLink);
    }, 1000);
  }
}

function startDownloadTracker() {
  if (_downloadPollInterval) return;

  _downloadPollInterval = setInterval(async () => {
    try {
      const resp = await fetch('/api/movie/download/tasks');
      const data = await resp.json();
      if (!data.success) return;

      const activeTasks = (data.tasks || []).filter(t => t.status === 'downloading' || t.status === 'queued' || t.status === 'muxing');

      if (activeTasks.length === 0) {
        clearInterval(_downloadPollInterval);
        _downloadPollInterval = null;
        updateDownloadFloatingBadge(null);

        const finishedTask = (data.tasks || []).find(t => t.status === 'finished' && !t._notified);
        if (finishedTask) {
          finishedTask._notified = true;
          _showToast(`Unduhan Selesai: ${finishedTask.title} (Tersimpan di Downloads/Cinema)`);
        }
        return;
      }

      updateDownloadFloatingBadge(activeTasks[0]);
    } catch (e) {
      console.warn('[CinemaDownload] Poll error:', e);
    }
  }, 2000);
}

function updateDownloadFloatingBadge(task) {
  let badge = document.getElementById('movie-download-floating-badge');
  if (!task) {
    if (badge) badge.style.display = 'none';
    return;
  }

  if (!badge) {
    badge = document.createElement('div');
    badge.id = 'movie-download-floating-badge';
    badge.className = 'movie-download-floating-badge';
    document.body.appendChild(badge);
  }

  badge.style.display = 'flex';
  badge.innerHTML = `
    <div class="mdfb-icon">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
    </div>
    <div class="mdfb-info">
      <div class="mdfb-title">${task.title}</div>
      <div class="mdfb-progress-row">
        <span>${task.status === 'muxing' ? 'Muxing Subtitle...' : `${task.progress}% • ${task.speed_str}`}</span>
        <span class="mdfb-eta">${task.eta_str || ''}</span>
      </div>
      <div class="mdfb-bar">
        <div class="mdfb-fill" style="width:${task.progress}%"></div>
      </div>
    </div>
    <button type="button" class="mdfb-btn-folder" title="Buka Folder Downloads">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
    </button>
  `;

  const folderBtn = badge.querySelector('.mdfb-btn-folder');
  if (folderBtn) {
    folderBtn.onclick = () => {
      fetch('/api/movie/download/open-folder', { method: 'POST' });
    };
  }
}

function _bindSidebarTriggers() {
  const section = document.getElementById('movie-section');
  const btn = document.getElementById('tool-movie-btn');
  const railBtn = document.getElementById('rail-movie');

  function _handleClick(e) {
    e.preventDefault();
    e.stopPropagation();
    if (_open) {
      if (_currentView !== 'home' && _currentView !== 'catalog') {
        switchView(_currentTab === 'home' ? 'home' : 'catalog');
      } else if (_currentTab === 'home') {
        loadCinemaHome(true);
      } else {
        loadCurrentCatalog();
      }
    } else {
      openPanel();
    }
  }

  if (btn) btn.addEventListener('click', _handleClick);
  if (section) {
    section.addEventListener('click', (e) => {
      if (e.target.closest('#tool-movie-btn')) return;
      _handleClick(e);
    });
  }

  if (railBtn) railBtn.addEventListener('click', _handleClick);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _bindSidebarTriggers);
  } else {
    _bindSidebarTriggers();
  }
}

const movieModule = {
  openPanel,
  closePanel,
  isOpen,
  togglePanel,
  switchView,
  switchTab,
  minimizePlayer,
  restoreFullPlayer,
  setCurrentPlaying,
  getCurrentPlaying,
  openMovieDownloadModal,
  promptTurnstileVerification,
  runIdlixTurnstilePlaybackFlow,
  startTurnstileSandboxTest
};

if (typeof window !== 'undefined') {
  window.movieModule = movieModule;
  window.openMovie = openPanel;
  window.toggleMovie = togglePanel;
  window.switchView = switchView;
  window.switchTab = switchTab;
  window.minimizePlayer = minimizePlayer;
  window.restoreFullPlayer = restoreFullPlayer;
  window.setCurrentPlaying = setCurrentPlaying;
  window.getCurrentPlaying = getCurrentPlaying;
  window.openMovieDownloadModal = openMovieDownloadModal;
}

export default movieModule;

