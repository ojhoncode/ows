// ============================================
// ContentReward — Whop Content Rewards Finder
// Active campaigns filtered by Min Payout & Rate/1K Views
// ============================================

import * as Modals from './modalManager.js';
import { makeWindowDraggable } from './windowDrag.js';

if (!document.querySelector('link[href^="/static/css/contentrewards.css"]')) {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '/static/css/contentrewards.css?v=1';
  document.head.appendChild(link);
}

const STORAGE_KEY = 'odysseus-contentrewards-filters-v1';
const SAFE_CAMPAIGN_PREFIX = 'https://contentrewards.com/c/campaigns/';
const MODAL_ID = 'contentrewards-modal';
const AWARD_ICON_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="6"/><path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11"/></svg>';

const ALLOWED_PLATFORMS = new Set(['', 'tiktok', 'instagram', 'youtube', 'x', 'facebook']);
const ALLOWED_SORT_BY = new Set(['rate', 'min_payout', 'max_payout', 'remaining_budget', 'budget']);
const ALLOWED_MAX_PAGES = new Set(['1', '2', '3', '5']);

const DEFAULT_FILTERS = Object.freeze({
  minRate: '1.00',
  minPayout: '',
  maxMinPayout: '',
  platform: '',
  sortBy: 'rate',
  maxPages: '3',
  noApplication: false,
  search: '',
});

let _open = false;
let _closing = false;
let _loading = false;
let _initialized = false;
let _filters = _loadSavedFilters();
let _campaigns = [];
let _meta = { totalFetched: 0, totalMatched: 0, cached: false, fetchedAt: null };
let _lastError = null;
let _abortController = null;
let _previousFocus = null;
let _lifecycleListenersBound = false;

function _esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function _loadSavedFilters() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const merged = { ...DEFAULT_FILTERS, ...parsed };
        return {
          minRate: typeof merged.minRate === 'string' ? merged.minRate : DEFAULT_FILTERS.minRate,
          minPayout: typeof merged.minPayout === 'string' ? merged.minPayout : '',
          maxMinPayout: typeof merged.maxMinPayout === 'string' ? merged.maxMinPayout : '',
          platform: ALLOWED_PLATFORMS.has(merged.platform) ? merged.platform : '',
          sortBy: ALLOWED_SORT_BY.has(merged.sortBy) ? merged.sortBy : 'rate',
          maxPages: ALLOWED_MAX_PAGES.has(String(merged.maxPages)) ? String(merged.maxPages) : '3',
          noApplication: Boolean(merged.noApplication),
          search: typeof merged.search === 'string' ? merged.search : '',
        };
      }
    }
  } catch (_) {}
  return { ...DEFAULT_FILTERS };
}

function _saveFilters() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(_filters));
  } catch (_) {}
}

function _fmtUsd(val) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return '-';
  const num = Number(val);
  if (!Number.isFinite(num)) return '-';
  return `$${num.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function _fmtInt(val) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return '-';
  const num = Number(val);
  if (!Number.isFinite(num)) return '-';
  return Math.round(num).toLocaleString('en-US');
}

function _fmtTime(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
}

function _safeCampaignUrl(url) {
  if (typeof url === 'string' && url.startsWith(SAFE_CAMPAIGN_PREFIX) && url.length > SAFE_CAMPAIGN_PREFIX.length) {
    return url;
  }
  return '';
}

function _buildQueryParams({ refresh = false, format = null } = {}) {
  const params = new URLSearchParams();
  if (format) params.set('format', format);
  if (_filters.minRate !== '') params.set('min_rate', String(_filters.minRate).trim());
  if (_filters.minPayout !== '') params.set('min_payout', String(_filters.minPayout).trim());
  if (_filters.maxMinPayout !== '') params.set('max_min_payout', String(_filters.maxMinPayout).trim());
  if (_filters.platform) params.append('platform', _filters.platform);
  if (_filters.noApplication) params.set('no_application', 'true');
  if (_filters.search && _filters.search.trim()) params.set('search', _filters.search.trim());
  params.set('sort_by', _filters.sortBy || 'rate');
  params.set('max_pages', _filters.maxPages || '3');
  params.set('limit', '50');
  if (refresh) params.set('refresh', 'true');
  return params;
}

function _hasActiveFilter() {
  return Boolean(
    _filters.minRate ||
      _filters.minPayout ||
      _filters.maxMinPayout ||
      _filters.platform ||
      _filters.noApplication ||
      (_filters.search && _filters.search.trim())
  );
}

function _visibleCampaigns() {
  const q = (_filters.search || '').trim().toLowerCase();
  if (!q) return _campaigns;
  return _campaigns.filter((c) => {
    const name = String(c.name || '').toLowerCase();
    const brand = String(c.brand || '').toLowerCase();
    const cats = (c.categories || []).join(' ').toLowerCase();
    return name.includes(q) || brand.includes(q) || cats.includes(q);
  });
}

function _syncFormFromState(modal) {
  const setVal = (id, val) => {
    const el = modal.querySelector(`#${id}`);
    if (el) el.value = val ?? '';
  };
  setVal('cr-min-rate', _filters.minRate);
  setVal('cr-min-payout', _filters.minPayout);
  setVal('cr-max-min-payout', _filters.maxMinPayout);
  setVal('cr-platform', _filters.platform);
  setVal('cr-sort-by', _filters.sortBy);
  setVal('cr-max-pages', _filters.maxPages);
  setVal('cr-search', _filters.search);
  const cb = modal.querySelector('#cr-no-app');
  if (cb) cb.checked = Boolean(_filters.noApplication);
}

function _readFormIntoState(modal) {
  const getVal = (id) => {
    const el = modal.querySelector(`#${id}`);
    return el ? el.value.trim() : '';
  };
  _filters = {
    minRate: getVal('cr-min-rate'),
    minPayout: getVal('cr-min-payout'),
    maxMinPayout: getVal('cr-max-min-payout'),
    platform: getVal('cr-platform'),
    sortBy: getVal('cr-sort-by') || 'rate',
    maxPages: getVal('cr-max-pages') || '3',
    noApplication: Boolean(modal.querySelector('#cr-no-app')?.checked),
    search: getVal('cr-search'),
  };
  _saveFilters();
}

function _abortActiveFetch() {
  if (_abortController) {
    _abortController.abort();
    _abortController = null;
  }
  _loading = false;
}

function _bindGlobalLifecycleListeners() {
  if (_lifecycleListenersBound) return;
  _lifecycleListenersBound = true;

  window.addEventListener('modal-dismissed', (e) => {
    if (e.detail?.id === MODAL_ID) {
      _abortActiveFetch();
      _open = false;
    }
  });

  // Sync _open if ui.js backdrop mousedown closes this modal directly
  document.addEventListener('mousedown', (e) => {
    const modal = document.getElementById(MODAL_ID);
    if (modal && e.target === modal && !modal.classList.contains('hidden')) {
      _abortActiveFetch();
      _open = false;
    }
  });
}

function _buildModal() {
  _bindGlobalLifecycleListeners();

  const modal = document.createElement('div');
  modal.id = MODAL_ID;
  modal.className = 'modal hidden';
  modal.innerHTML = `
    <div class="modal-content contentrewards-modal-content" role="dialog" aria-modal="true" aria-label="ContentReward">
      <div class="modal-header cr-header">
        <h4 class="cr-title">
          ${AWARD_ICON_SVG}
          <span>ContentReward</span>
        </h4>
        <div class="cr-header-actions">
          <button type="button" class="cr-ghost-btn" id="cr-refresh-btn" title="Ambil data terbaru dari server">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>
            <span>Muat Ulang</span>
          </button>
          <button type="button" class="cr-ghost-btn" id="cr-export-csv-btn" title="Unduh hasil filter sebagai CSV">CSV</button>
          <button type="button" class="cr-ghost-btn" id="cr-export-json-btn" title="Unduh hasil filter sebagai JSON">JSON</button>
          <button type="button" class="close-btn" id="close-contentrewards-modal" title="Tutup" aria-label="Tutup ContentReward"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
        </div>
      </div>

      <form class="cr-filter-bar" id="cr-filter-form" novalidate>
        <div class="cr-filter-grid">
          <div class="cr-field">
            <label for="cr-min-rate">Min Rate ($/1K)</label>
            <input type="number" id="cr-min-rate" class="cr-input" step="0.1" min="0" placeholder="1.00" inputmode="decimal" />
          </div>
          <div class="cr-field">
            <label for="cr-min-payout">Min Payout ($)</label>
            <input type="number" id="cr-min-payout" class="cr-input" step="0.5" min="0" placeholder="0.00" inputmode="decimal" />
          </div>
          <div class="cr-field">
            <label for="cr-max-min-payout">Maks Min Payout ($)</label>
            <input type="number" id="cr-max-min-payout" class="cr-input" step="0.5" min="0" placeholder="Bebas" inputmode="decimal" />
          </div>
          <div class="cr-field">
            <label for="cr-platform">Platform</label>
            <select id="cr-platform" class="cr-select">
              <option value="">Semua Platform</option>
              <option value="tiktok">TikTok</option>
              <option value="instagram">Instagram</option>
              <option value="youtube">YouTube</option>
              <option value="x">X</option>
              <option value="facebook">Facebook</option>
            </select>
          </div>
          <div class="cr-field">
            <label for="cr-sort-by">Urutkan</label>
            <select id="cr-sort-by" class="cr-select">
              <option value="rate">Rate / 1K Tertinggi</option>
              <option value="min_payout">Min Payout Tertinggi</option>
              <option value="max_payout">Max Payout Tertinggi</option>
              <option value="remaining_budget">Sisa Budget Tertinggi</option>
              <option value="budget">Total Budget Tertinggi</option>
            </select>
          </div>
          <div class="cr-field">
            <label for="cr-max-pages">Halaman Scan</label>
            <select id="cr-max-pages" class="cr-select">
              <option value="1">1 hal (~50)</option>
              <option value="2">2 hal (~100)</option>
              <option value="3">3 hal (~150)</option>
              <option value="5">5 hal (~250)</option>
            </select>
          </div>
        </div>

        <div class="cr-filter-footer">
          <div class="cr-search-wrap">
            <label for="cr-search" class="sr-only">Cari nama kampanye atau brand</label>
            <input type="search" id="cr-search" class="cr-input cr-search-input" placeholder="Cari kampanye atau brand..." autocomplete="off" />
            <label class="cr-checkbox-label" for="cr-no-app">
              <input type="checkbox" id="cr-no-app" />
              <span>Tanpa Apply</span>
            </label>
          </div>
          <div class="cr-filter-actions">
            <button type="button" class="cr-ghost-btn" id="cr-reset-btn">Reset</button>
            <button type="submit" class="cr-primary-btn" id="cr-apply-btn">Terapkan</button>
          </div>
        </div>
      </form>

      <div class="cr-summary-strip" id="cr-summary-strip" aria-live="polite"></div>
      <div class="cr-body" id="cr-body"></div>

      <svg class="cr-resize-grip" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true">
        <line x1="4" y1="11" x2="11" y2="4" />
        <line x1="8" y1="11" x2="11" y2="8" />
      </svg>
    </div>
  `;

  document.body.appendChild(modal);

  const content = modal.querySelector('.contentrewards-modal-content');
  const header = modal.querySelector('.cr-header');

  makeWindowDraggable(modal, {
    content,
    header,
    minWidth: 380,
    minHeight: 400,
    enableResize: true,
    resizeStorageKey: 'winsize-contentrewards-modal',
  });

  _syncFormFromState(modal);

  modal.querySelector('#close-contentrewards-modal').addEventListener('click', closePanel);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closePanel();
  });

  // Escape always closes the modal cleanly even when focus is inside inputs/selects
  modal.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const searchEl = modal.querySelector('#cr-search');
    if (document.activeElement === searchEl && searchEl.value) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    closePanel();
  });

  modal.querySelector('#cr-filter-form').addEventListener('submit', (e) => {
    e.preventDefault();
    _readFormIntoState(modal);
    _fetchCampaigns({ refresh: false });
  });

  modal.querySelector('#cr-search').addEventListener('input', (e) => {
    _filters.search = e.target.value;
    _saveFilters();
    _render();
  });

  modal.querySelector('#cr-reset-btn').addEventListener('click', () => {
    _filters = { ...DEFAULT_FILTERS, minRate: '' };
    _saveFilters();
    _syncFormFromState(modal);
    _fetchCampaigns({ refresh: false });
  });

  modal.querySelector('#cr-refresh-btn').addEventListener('click', () => {
    _readFormIntoState(modal);
    _fetchCampaigns({ refresh: true });
  });

  modal.querySelector('#cr-export-csv-btn').addEventListener('click', () => {
    _readFormIntoState(modal);
    _triggerExport('csv');
  });

  modal.querySelector('#cr-export-json-btn').addEventListener('click', () => {
    _readFormIntoState(modal);
    _triggerExport('json');
  });

  return modal;
}

function _formatHttpError(status, data) {
  const detail = data?.detail || data?.message;
  if (status === 404) {
    return 'Endpoint /api/content-rewards/campaigns belum aktif di server (404). Restart server Odysseus untuk memuat route baru.';
  }
  if (status === 401) {
    return 'Sesi login berakhir atau belum terautentikasi (401). Muat ulang halaman lalu login kembali.';
  }
  if (status === 504) {
    return 'Waktu tunggu server habis (504). Coba turunkan Halaman Scan menjadi 1 atau 2 halaman.';
  }
  return detail || `HTTP ${status}`;
}

async function _triggerExport(format) {
  const params = _buildQueryParams({ format });
  const url = `/api/content-rewards/export?${params.toString()}`;
  try {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) {
      let errData = {};
      try {
        errData = await res.json();
      } catch (_) {}
      throw new Error(_formatHttpError(res.status, errData));
    }
    const blob = await res.blob();
    const disp = res.headers.get('content-disposition') || '';
    const match = disp.match(/filename="([^"]+)"/i);
    const filename = match ? match[1] : `content-rewards.${format}`;

    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(blobUrl);
      a.remove();
    }, 1000);
  } catch (err) {
    _lastError = err?.message || 'Gagal mengekspor data.';
    _render();
  }
}

async function _fetchCampaigns({ refresh = false } = {}) {
  if (_abortController) {
    _abortController.abort();
  }
  const controller = new AbortController();
  _abortController = controller;
  _loading = true;
  _lastError = null;
  _render();

  try {
    const params = _buildQueryParams({ refresh });
    const res = await fetch(`/api/content-rewards/campaigns?${params.toString()}`, {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (_abortController !== controller) return;

    let data = {};
    try {
      data = await res.json();
    } catch (_) {}
    if (_abortController !== controller) return;

    if (!res.ok) {
      throw new Error(_formatHttpError(res.status, data));
    }
    _campaigns = Array.isArray(data.campaigns) ? data.campaigns : [];
    _meta = {
      totalFetched: Number(data.totalFetched) || 0,
      totalMatched: Number(data.totalMatched) || _campaigns.length,
      cached: Boolean(data.cached),
      fetchedAt: data.fetchedAt || null,
    };
    _initialized = true;
  } catch (err) {
    if (_abortController !== controller || (err && err.name === 'AbortError')) {
      return;
    }
    _lastError = err?.message || 'Gagal memuat daftar kampanye.';
  } finally {
    if (_abortController === controller) {
      _abortController = null;
      _loading = false;
      _render();
    }
  }
}

function _renderSummary(visibleCount) {
  const strip = document.getElementById('cr-summary-strip');
  if (!strip) return;

  if (_loading) {
    strip.innerHTML = '<span>Memuat kampanye aktif dari Whop Content Rewards...</span><span></span>';
    return;
  }

  if (_lastError) {
    strip.innerHTML = '<span>Gagal menyinkronkan data kampanye.</span><span></span>';
    return;
  }

  const timeLabel = _fmtTime(_meta.fetchedAt);
  const sourceText = _meta.cached ? 'Cache 60d' : 'Live';
  strip.innerHTML = `
    <span>Menampilkan <span class="cr-summary-count">${_esc(visibleCount)}</span> dari ${_esc(_meta.totalFetched)} kampanye aktif</span>
    <span class="cr-summary-meta">
      ${_meta.fetchedAt ? `<span class="cr-source-tag">${_esc(sourceText)}</span>` : ''}
      ${timeLabel ? `<span>Diperbarui ${_esc(timeLabel)}</span>` : ''}
    </span>
  `;
}

function _render() {
  const modal = document.getElementById(MODAL_ID);
  if (!modal) return;

  const busyBtns = ['#cr-apply-btn', '#cr-refresh-btn', '#cr-export-csv-btn', '#cr-export-json-btn', '#cr-reset-btn'];
  for (const sel of busyBtns) {
    const btn = modal.querySelector(sel);
    if (btn) btn.disabled = _loading;
  }

  const body = modal.querySelector('#cr-body');
  if (!body) return;

  const rows = _visibleCampaigns();
  _renderSummary(rows.length);

  if (_loading) {
    body.innerHTML = `
      <div class="cr-state-box">
        <p class="cr-state-title">Mengambil kampanye aktif</p>
        <p class="cr-state-desc">Menarik data terbaru dari Content Rewards dan menyaring berdasarkan rate serta minimum payout.</p>
      </div>
    `;
    return;
  }

  if (_lastError) {
    body.innerHTML = `
      <div class="cr-state-box cr-state-error">
        <p class="cr-state-title">Gagal memuat data</p>
        <p class="cr-state-desc">${_esc(_lastError)}</p>
        <button type="button" class="cr-primary-btn" id="cr-retry-btn">Coba Lagi</button>
      </div>
    `;
    body.querySelector('#cr-retry-btn')?.addEventListener('click', () => {
      _readFormIntoState(modal);
      _fetchCampaigns({ refresh: true });
    });
    return;
  }

  if (rows.length === 0) {
    const filtered = _hasActiveFilter();
    body.innerHTML = `
      <div class="cr-state-box">
        <p class="cr-state-title">${filtered ? 'Tidak ada kampanye yang cocok' : 'Belum ada kampanye aktif'}</p>
        <p class="cr-state-desc">${
          filtered
            ? 'Turunkan ambang Min Rate atau ubah filter Min Payout dan Platform untuk melihat lebih banyak kampanye.'
            : 'Muat ulang untuk memeriksa kampanye aktif terbaru dari Content Rewards.'
        }</p>
        <button type="button" class="cr-primary-btn" id="cr-empty-action-btn">${filtered ? 'Reset Filter' : 'Muat Ulang'}</button>
      </div>
    `;
    body.querySelector('#cr-empty-action-btn')?.addEventListener('click', () => {
      if (filtered) {
        _filters = { ...DEFAULT_FILTERS, minRate: '' };
        _saveFilters();
        _syncFormFromState(modal);
        _fetchCampaigns({ refresh: false });
      } else {
        _fetchCampaigns({ refresh: true });
      }
    });
    return;
  }

  const tableRowsHtml = rows
    .map((c) => {
      const safeUrl = _safeCampaignUrl(c.url);
      const platforms = (c.platforms || []).join(', ') || '-';
      const appTag = c.requires_application ? '<span class="cr-tag-app">Apply</span>' : '';
      const openBtn = safeUrl
        ? `<a class="cr-open-link" href="${_esc(safeUrl)}" target="_blank" rel="noopener noreferrer" aria-label="Buka ${_esc(c.name)}">Buka</a>`
        : '-';
      return `
        <tr>
          <td class="cr-col-name">
            <div class="cr-camp-name" title="${_esc(c.name)}">${_esc(c.name)}</div>
            <div class="cr-camp-sub">
              <span>${_esc(c.brand || '-')}</span>
              <span class="cr-platform-list">${_esc(platforms)}</span>
              ${appTag}
            </div>
          </td>
          <td class="cr-num cr-col-rate"><span class="cr-rate-val">${_esc(_fmtUsd(c.rate_per_1k_usd))}</span></td>
          <td class="cr-num cr-col-minp">${_esc(_fmtUsd(c.min_payout_usd))}</td>
          <td class="cr-num cr-col-views">${_esc(_fmtInt(c.min_views_for_payout))}</td>
          <td class="cr-num cr-col-maxp">${_esc(_fmtUsd(c.max_payout_usd))}</td>
          <td class="cr-num cr-col-budget">${_esc(_fmtUsd(c.remaining_budget_usd))}</td>
          <td class="cr-col-action">${openBtn}</td>
        </tr>
      `;
    })
    .join('');

  const cardsHtml = rows
    .map((c) => {
      const safeUrl = _safeCampaignUrl(c.url);
      const platforms = (c.platforms || []).join(', ') || '-';
      const appTag = c.requires_application ? '<span class="cr-tag-app">Apply</span>' : '';
      const openBtn = safeUrl
        ? `<a class="cr-open-link" href="${_esc(safeUrl)}" target="_blank" rel="noopener noreferrer" aria-label="Buka ${_esc(c.name)}">Buka</a>`
        : '';
      return `
        <article class="cr-card">
          <div class="cr-card-top">
            <div>
              <div class="cr-card-title">${_esc(c.name)}</div>
              <div class="cr-camp-sub">
                <span>${_esc(c.brand || '-')}</span>
                <span class="cr-platform-list">${_esc(platforms)}</span>
                ${appTag}
              </div>
            </div>
            ${openBtn}
          </div>
          <div class="cr-card-metrics">
            <div class="cr-metric-item"><span class="cr-metric-label">Rate / 1K</span><span class="cr-metric-value">${_esc(_fmtUsd(c.rate_per_1k_usd))}</span></div>
            <div class="cr-metric-item"><span class="cr-metric-label">Min Payout</span><span class="cr-metric-value">${_esc(_fmtUsd(c.min_payout_usd))}</span></div>
            <div class="cr-metric-item"><span class="cr-metric-label">Min Views</span><span class="cr-metric-value">${_esc(_fmtInt(c.min_views_for_payout))}</span></div>
            <div class="cr-metric-item"><span class="cr-metric-label">Max Payout</span><span class="cr-metric-value">${_esc(_fmtUsd(c.max_payout_usd))}</span></div>
            <div class="cr-metric-item"><span class="cr-metric-label">Sisa Budget</span><span class="cr-metric-value">${_esc(_fmtUsd(c.remaining_budget_usd))}</span></div>
          </div>
        </article>
      `;
    })
    .join('');

  body.innerHTML = `
    <div class="cr-table-wrap">
      <table class="cr-table">
        <thead>
          <tr>
            <th class="cr-col-name">Kampanye</th>
            <th class="cr-num cr-col-rate">Rate / 1K</th>
            <th class="cr-num cr-col-minp">Min Pay</th>
            <th class="cr-num cr-col-views">Min Views</th>
            <th class="cr-num cr-col-maxp">Max Pay</th>
            <th class="cr-num cr-col-budget">Sisa Budget</th>
            <th class="cr-col-action">Link</th>
          </tr>
        </thead>
        <tbody>${tableRowsHtml}</tbody>
      </table>
    </div>
    <div class="cr-card-list">${cardsHtml}</div>
  `;
}

export function openPanel() {
  let modal = document.getElementById(MODAL_ID);
  if (!modal) modal = _buildModal();

  if (Modals.isRegistered(MODAL_ID) && Modals.isMinimized(MODAL_ID)) {
    Modals.restore(MODAL_ID);
    _open = true;
    return;
  }

  const actuallyVisible =
    !modal.classList.contains('hidden') && !modal.classList.contains('modal-minimized');
  if (_open && actuallyVisible) return;

  _previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  if (!Modals.isRegistered(MODAL_ID)) {
    Modals.register(MODAL_ID, {
      label: 'ContentReward',
      icon: AWARD_ICON_SVG,
      sidebarBtnId: 'topbar-item-contentrewards',
      closeFn: () => {
        if (!_closing) closePanel();
      },
      restoreFn: () => {
        _open = true;
        if (!_initialized) _fetchCampaigns({ refresh: false });
        else _render();
      },
    });
    Modals.injectMinimizeButton(modal.querySelector('.modal-content'), MODAL_ID);
  }

  modal.classList.remove('hidden', 'modal-minimized');
  _open = true;

  if (!_initialized) {
    _fetchCampaigns({ refresh: false });
  } else {
    _render();
  }

  requestAnimationFrame(() => {
    modal.querySelector('#cr-min-rate')?.focus();
  });
}

export function closePanel() {
  if (_closing) return;
  _closing = true;
  try {
    _abortActiveFetch();
    const modal = document.getElementById(MODAL_ID);
    if (modal) {
      modal.classList.add('hidden');
      modal.classList.remove('modal-minimized');
    }
    _open = false;
    if (Modals.isRegistered(MODAL_ID)) {
      Modals.close(MODAL_ID);
    }
    if (_previousFocus && typeof _previousFocus.focus === 'function' && document.contains(_previousFocus)) {
      _previousFocus.focus();
    }
    _previousFocus = null;
  } finally {
    _closing = false;
  }
}

export function isOpen() {
  const modal = document.getElementById(MODAL_ID);
  if (!modal) return false;
  return _open && !modal.classList.contains('hidden') && !modal.classList.contains('modal-minimized');
}

export function togglePanel() {
  if (Modals.isRegistered(MODAL_ID) && Modals.isMinimized(MODAL_ID)) {
    Modals.restore(MODAL_ID);
    _open = true;
    return;
  }
  isOpen() ? closePanel() : openPanel();
}
