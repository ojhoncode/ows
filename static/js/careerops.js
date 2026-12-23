// ============================================
// Cari Kerja — Simple Keyword-First Job Finder
// Google Pixel / Material 3 Expressive (max 8 keywords, no CV/Profile setup)
// ============================================

import * as Modals from './modalManager.js';
import { makeWindowDraggable } from './windowDrag.js';

const CSS_HREF = '/static/css/careerops.css?v=20261221pixel1';
const existingCss = document.querySelector('link[href^="/static/css/careerops.css"]');
if (!existingCss) {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = CSS_HREF;
  document.head.appendChild(link);
} else if (!existingCss.href.includes('20261221pixel1')) {
  existingCss.href = CSS_HREF;
}

const MAX_KEYWORDS = 8;

let _open = false;
let _sourceFilter = 'all';
let _sortBy = 'newest'; // 'newest' | 'match'
let _busyLabel = '';
let _lastError = null;
let _lastNotice = null;
let _showPortals = false;
let _state = {
  portals: { searchQuery: '', positiveKeywords: [], negativeKeywords: [], portals: [] },
  jobs: [],
  scanMeta: { sources: [], scannedAt: null },
};

function _esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function _normalizeKeywords(items) {
  const out = [];
  const seen = new Set();
  for (const raw of items || []) {
    const clean = String(raw || '').trim();
    if (!clean) continue;
    const low = clean.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    out.push(clean);
    if (out.length >= MAX_KEYWORDS) break;
  }
  return out;
}

function _formatPostedDate(ms) {
  if (!ms || !Number.isFinite(Number(ms))) return '';
  const diffMin = Math.floor((Date.now() - Number(ms)) / 60000);
  if (diffMin < 60) return `${Math.max(1, diffMin)} mnt lalu`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} jam lalu`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay} hari lalu`;
  return new Date(Number(ms)).toLocaleDateString('id-ID');
}

async function _api(path, opts = {}) {
  const res = await fetch(`/api/career-ops${path}`, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  let data = {};
  try {
    data = await res.json();
  } catch (_) {}
  if (!res.ok) {
    throw new Error(data.detail || data.message || `HTTP ${res.status}`);
  }
  return data;
}

async function _pollJob(jobId, onStep) {
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 750));
    const job = await _api(`/job/${encodeURIComponent(jobId)}`);
    if (job.step && onStep) onStep(job.step);
    if (job.status === 'done') return job.result || {};
    if (job.status === 'error') throw new Error(job.error || 'Proses gagal.');
  }
  throw new Error('Waktu tunggu habis (180s).');
}

function _buildModal() {
  const modal = document.createElement('div');
  modal.id = 'careerops-modal';
  modal.className = 'modal hidden';
  modal.innerHTML = `
    <div class="modal-content careerops-modal-content" role="dialog" aria-label="Cari Kerja">
      <div class="modal-header co-header">
        <div class="co-title">
          <span class="co-title-icon">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2"/><path d="M2 12h20"/></svg>
          </span>
          <span>Cari Kerja</span>
        </div>
        <button type="button" class="close-btn co-close-btn" id="close-careerops-modal" title="Tutup" aria-label="Tutup">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      <div class="co-body" id="co-body"></div>
    </div>
  `;

  document.body.appendChild(modal);

  const content = modal.querySelector('.careerops-modal-content');
  const header = modal.querySelector('.co-header');
  makeWindowDraggable(modal, {
    content,
    header,
    minWidth: 380,
    minHeight: 400,
    enableResize: true,
    resizeStorageKey: 'winsize-careerops-modal',
  });

  modal.querySelector('#close-careerops-modal').addEventListener('click', closePanel);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closePanel();
  });

  return modal;
}

async function _loadInitialData() {
  try {
    const state = await _api('/state');
    _state = {
      portals: state.portals || { searchQuery: '', positiveKeywords: [], negativeKeywords: [], portals: [] },
      jobs: Array.isArray(state.jobs) ? state.jobs : [],
      scanMeta: state.scanMeta || { sources: [], scannedAt: null },
    };
    _state.portals.positiveKeywords = _normalizeKeywords(_state.portals.positiveKeywords || []);
  } catch (err) {
    _lastError = err.message;
  }
  _render();
}

async function _savePortalsState() {
  const payload = {
    searchQuery: (_state.portals.positiveKeywords || [])[0] || '',
    positiveKeywords: _normalizeKeywords(_state.portals.positiveKeywords || []),
    negativeKeywords: _state.portals.negativeKeywords || ['intern', 'magang'],
    limitPerPortal: _state.portals.limitPerPortal || 25,
    portals: _state.portals.portals || [],
  };
  const res = await _api('/portals', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
  _state.portals = res.portals || payload;
  _state.portals.positiveKeywords = _normalizeKeywords(_state.portals.positiveKeywords || []);
}

async function _addKeywordsFromInput(raw) {
  const curr = _normalizeKeywords(_state.portals.positiveKeywords || []);
  const parts = String(raw || '')
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length) return false;

  if (curr.length >= MAX_KEYWORDS) {
    _lastError = `Maksimal ${MAX_KEYWORDS} kata kunci.`;
    _render();
    return false;
  }

  const next = _normalizeKeywords([...curr, ...parts]);
  const dropped = curr.length + parts.filter((p) => !curr.some((c) => c.toLowerCase() === p.toLowerCase())).length > MAX_KEYWORDS;
  _state.portals.positiveKeywords = next;
  _lastError = dropped ? `Sebagian diabaikan — maksimal ${MAX_KEYWORDS} kata kunci.` : null;
  _lastNotice = null;
  _render();
  try {
    await _savePortalsState();
  } catch (err) {
    _lastError = err.message;
    _render();
  }
  return true;
}

async function _runScan(pendingInputVal = '') {
  if (pendingInputVal && pendingInputVal.trim()) {
    await _addKeywordsFromInput(pendingInputVal);
  }
  const kwList = _normalizeKeywords(_state.portals.positiveKeywords || []);
  if (!kwList.length) {
    _lastError = 'Tambahkan minimal 1 kata kunci terlebih dahulu.';
    _render();
    return;
  }

  const enabledPortals = (_state.portals.portals || []).filter((p) => p.enabled !== false);
  if (!enabledPortals.length) {
    _lastError = 'Aktifkan minimal 1 portal sumber lowongan.';
    _showPortals = true;
    _render();
    return;
  }

  _busyLabel = `Mencari di ${enabledPortals.length} portal (${kwList.length} kata kunci)...`;
  _lastError = null;
  _lastNotice = null;
  _render();

  try {
    const start = await _api('/scan', {
      method: 'POST',
      body: JSON.stringify({
        keywords: kwList.join(', '),
        useCvKeywords: false,
      }),
    });
    const res = await _pollJob(start.jobId, (step) => {
      _busyLabel = step;
      const b = document.querySelector('#co-body .co-banner.is-info');
      if (b) b.textContent = step;
    });
    const refreshed = await _api('/state');
    _state.jobs = Array.isArray(refreshed.jobs) ? refreshed.jobs : [];
    _state.scanMeta = refreshed.scanMeta || { sources: [], scannedAt: null };
    _state.portals = refreshed.portals || _state.portals;
    _sourceFilter = 'all';
    _lastNotice = `Ditemukan ${res.total || 0} lowongan.`;
  } catch (err) {
    _lastError = err.message;
  } finally {
    _busyLabel = '';
    _render();
  }
}

function _externalSearchLinks(kwList) {
  const q = kwList[0] || '';
  const enc = encodeURIComponent(q);
  return {
    linkedin: q
      ? `https://www.linkedin.com/jobs/search/?keywords=${enc}&location=Indonesia&f_TPR=r604800`
      : 'https://www.linkedin.com/jobs/search/?location=Indonesia',
    glints: q
      ? `https://glints.com/id/opportunities/jobs/explore?keyword=${enc}&country=ID`
      : 'https://glints.com/id/opportunities/jobs/explore?country=ID',
    lokerid: q
      ? `https://www.loker.id/cari-lowongan-kerja?q=${enc}`
      : 'https://www.loker.id/cari-lowongan-kerja',
  };
}

function _render() {
  const body = document.getElementById('co-body');
  if (!body) return;

  const kwList = _normalizeKeywords(_state.portals.positiveKeywords || []);
  const portals = _state.portals.portals || [];
  const enabledCount = portals.filter((p) => p.enabled !== false).length;
  const jobs = [...(_state.jobs || [])];
  const sources = _state.scanMeta?.sources || [];
  const ext = _externalSearchLinks(kwList);

  const filtered = jobs.filter((j) => {
    if (_sourceFilter === 'all') return true;
    return (j.portalId || j.provider) === _sourceFilter || j.provider === _sourceFilter;
  });

  filtered.sort((a, b) => {
    if (_sortBy === 'match') {
      const ma = a.matchCount || (a.matchedKeywords || []).length;
      const mb = b.matchCount || (b.matchedKeywords || []).length;
      if (mb !== ma) return mb - ma;
    }
    return (b.postedAt || 0) - (a.postedAt || 0);
  });

  const notices = [];
  if (_busyLabel) notices.push(`<div class="co-banner is-info">${_esc(_busyLabel)}</div>`);
  if (_lastError) notices.push(`<div class="co-banner is-error">${_esc(_lastError)}</div>`);
  if (_lastNotice) notices.push(`<div class="co-banner is-ok">${_esc(_lastNotice)}</div>`);

  const kwChipsHtml = kwList.length
    ? kwList
        .map(
          (kw, idx) => `
        <span class="co-kw-chip">
          <span>${_esc(kw)}</span>
          <button type="button" class="co-kw-del" data-kw-del="${idx}" title="Hapus" aria-label="Hapus ${_esc(kw)}">×</button>
        </span>`
        )
        .join('')
    : `<span class="co-kw-empty">Ketik kata kunci (mis. <em>backend</em>, <em>teknisi</em>, <em>marketing</em>)</span>`;

  const portalDrawerHtml = _showPortals
    ? `<div class="co-portals-grid">
        ${portals
          .map(
            (pt) => `
          <label class="co-portal-chip ${pt.enabled !== false ? 'is-on' : ''}">
            <input type="checkbox" data-portal-id="${_esc(pt.id)}" ${pt.enabled !== false ? 'checked' : ''} />
            <span>${_esc(pt.name)}</span>
          </label>`
          )
          .join('')}
      </div>`
    : '';

  const sourceStripHtml = sources.length
    ? `<div class="co-sources-strip">
        <button type="button" class="co-chip ${_sourceFilter === 'all' ? 'active' : ''}" data-src-filter="all">Semua (${jobs.length})</button>
        ${sources
          .map((s) => {
            const sid = s.id || s.provider;
            const note = s.status === 'rate_limited' ? ' · limit' : s.status === 'error' ? ' · blok/err' : '';
            return `<button type="button" class="co-chip ${_sourceFilter === sid ? 'active' : ''} ${s.status !== 'ok' ? 'is-muted' : ''}" data-src-filter="${_esc(sid)}" title="${_esc(s.message || '')}">${_esc(s.name)} (${s.kept}${note})</button>`;
          })
          .join('')}
      </div>`
    : '';

  const listHtml = filtered.length
    ? `<div class="co-job-list">
        ${filtered
          .map((j) => {
            const when = _formatPostedDate(j.postedAt);
            const hits = (j.matchedKeywords || []).slice(0, 3);
            const metaParts = [j.company || '-', j.location, when].filter(Boolean);
            return `
              <article class="co-job-item">
                <div class="co-job-top">
                  <div class="co-job-main">
                    <div class="co-job-title">${_esc(j.title)}</div>
                    <div class="co-job-sub">${_esc(metaParts.join(' · '))}</div>
                  </div>
                  <span class="co-badge is-source">${_esc(j.portalName || j.provider)}</span>
                </div>
                <div class="co-job-footer">
                  <div class="co-job-tags">
                    ${hits.map((h) => `<span class="co-badge is-good">${_esc(h)}</span>`).join('')}
                    ${j.workplaceType ? `<span class="co-badge">${_esc(j.workplaceType)}</span>` : ''}
                    ${j.salary ? `<span class="co-badge is-salary">${_esc(j.salary)}</span>` : ''}
                  </div>
                  <a class="co-open-btn" href="${_esc(j.url)}" target="_blank" rel="noopener noreferrer">Buka ↗</a>
                </div>
              </article>`;
          })
          .join('')}
      </div>`
    : `<div class="co-empty">Belum ada lowongan.${kwList.length ? ' Klik <strong>Cari</strong> untuk memindai portal aktif.' : ' Tambahkan hingga 8 kata kunci lalu klik <strong>Cari</strong>.'}</div>`;

  body.innerHTML = `
    ${notices.join('')}

    <section class="co-card co-search-card">
      <div class="co-search-row">
        <input type="text" id="co-kw-input" class="co-field" placeholder="${kwList.length >= MAX_KEYWORDS ? 'Sudah maksimal 8 kata kunci' : 'Tambah kata kunci (Enter)...'}" ${kwList.length >= MAX_KEYWORDS ? 'disabled' : ''} />
        <span class="co-kw-count ${kwList.length >= MAX_KEYWORDS ? 'is-full' : ''}">${kwList.length}/${MAX_KEYWORDS}</span>
        <button type="button" id="co-kw-add-btn" class="co-tonal-btn" title="Tambah kata kunci" ${kwList.length >= MAX_KEYWORDS ? 'disabled' : ''}>+</button>
        <button type="button" id="co-scan-btn" class="co-primary-btn" ${_busyLabel ? 'disabled' : ''}>Cari</button>
      </div>

      <div class="co-kw-chips">${kwChipsHtml}</div>

      <div class="co-portal-bar">
        <button type="button" class="co-chip ${_showPortals ? 'active' : ''}" id="co-toggle-portals">
          Portal (${enabledCount}) ${_showPortals ? '▴' : '▾'}
        </button>
        <div class="co-ext-links">
          <a class="co-ext-link" href="${_esc(ext.linkedin)}" target="_blank" rel="noopener noreferrer">LinkedIn ↗</a>
          <a class="co-ext-link" href="${_esc(ext.glints)}" target="_blank" rel="noopener noreferrer">Glints ↗</a>
          <a class="co-ext-link" href="${_esc(ext.lokerid)}" target="_blank" rel="noopener noreferrer">Loker.id ↗</a>
        </div>
      </div>
      ${portalDrawerHtml}
    </section>

    <section class="co-results-bar">
      ${sourceStripHtml || '<span class="co-results-label">Hasil Lowongan</span>'}
      <div class="co-results-controls">
        <select id="co-sort-select" class="co-select">
          <option value="newest" ${_sortBy === 'newest' ? 'selected' : ''}>Terbaru</option>
          <option value="match" ${_sortBy === 'match' ? 'selected' : ''}>Paling cocok</option>
        </select>
        ${jobs.length ? `<button type="button" id="co-clear-jobs" class="co-text-btn">Hapus</button>` : ''}
      </div>
    </section>

    ${listHtml}
  `;

  _bindEvents(body);
}

function _bindEvents(body) {
  const kwInput = body.querySelector('#co-kw-input');

  kwInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (kwInput.value.trim()) _addKeywordsFromInput(kwInput.value);
      else _runScan('');
    }
  });

  body.querySelector('#co-kw-add-btn')?.addEventListener('click', () => {
    if (kwInput?.value.trim()) _addKeywordsFromInput(kwInput.value);
  });

  body.querySelector('#co-scan-btn')?.addEventListener('click', () => {
    _runScan(kwInput?.value || '');
  });

  body.querySelectorAll('[data-kw-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.kwDel);
      _state.portals.positiveKeywords = (_state.portals.positiveKeywords || []).filter((_, i) => i !== idx);
      _lastError = null;
      _render();
      try {
        await _savePortalsState();
      } catch (err) {
        _lastError = err.message;
        _render();
      }
    });
  });

  body.querySelector('#co-toggle-portals')?.addEventListener('click', () => {
    _showPortals = !_showPortals;
    _render();
  });

  body.querySelectorAll('[data-portal-id]').forEach((cb) => {
    cb.addEventListener('change', async () => {
      const pid = cb.dataset.portalId;
      _state.portals.portals = (_state.portals.portals || []).map((p) =>
        p.id === pid ? { ...p, enabled: cb.checked } : p
      );
      _render();
      try {
        await _savePortalsState();
      } catch (err) {
        _lastError = err.message;
        _render();
      }
    });
  });

  body.querySelectorAll('[data-src-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      _sourceFilter = btn.dataset.srcFilter;
      _render();
    });
  });

  body.querySelector('#co-sort-select')?.addEventListener('change', (e) => {
    _sortBy = e.target.value;
    _render();
  });

  body.querySelector('#co-clear-jobs')?.addEventListener('click', async () => {
    try {
      await _api('/jobs', { method: 'DELETE' });
      _state.jobs = [];
      _state.scanMeta = { sources: [], scannedAt: null };
      _sourceFilter = 'all';
      _lastNotice = null;
      _render();
    } catch (err) {
      _lastError = err.message;
      _render();
    }
  });
}

export function openPanel() {
  if (_open) return;
  let modal = document.getElementById('careerops-modal');
  if (!modal) modal = _buildModal();

  if (Modals.isRegistered('careerops-modal')) {
    if (Modals.isMinimized('careerops-modal')) {
      Modals.restore('careerops-modal');
      _open = true;
      return;
    }
  } else {
    Modals.register('careerops-modal', {
      sidebarBtnId: 'topbar-item-careerops',
      closeFn: () => closePanel(),
      restoreFn: () => {},
    });
    Modals.injectMinimizeButton(modal.querySelector('.modal-content'), 'careerops-modal');
  }

  modal.classList.remove('hidden');
  _open = true;
  _loadInitialData();
}

export function closePanel() {
  const modal = document.getElementById('careerops-modal');
  if (modal) {
    modal.classList.add('hidden');
    modal.classList.remove('modal-minimized');
  }
  _open = false;
}

export function isOpen() {
  return _open;
}

export function togglePanel() {
  if (Modals.isRegistered('careerops-modal') && Modals.isMinimized('careerops-modal')) {
    Modals.restore('careerops-modal');
    _open = true;
    return;
  }
  _open ? closePanel() : openPanel();
}
