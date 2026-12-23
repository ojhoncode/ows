// static/js/home.js
// Home Dashboard (Beranda) Controller - overview of recent emails, pinned notes, and today's events.

import { initClockWidget, startClockWidget, stopClockWidget } from './homeClock.js';

const API_BASE = window.location.origin;

let _isHomeView = false;
let _emailUnreadOnly = false;
let _cachedDocs = [];
let _docFilterQuery = '';

function _escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function _formatDate(dateStr) {
  if (!dateStr) return '';
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    const now = new Date();
    const isToday = d.toDateString() === now.toDateString();
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    const isYesterday = d.toDateString() === yesterday.toDateString();

    const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
    if (isToday) return `Hari ini, ${timeStr}`;
    if (isYesterday) return `Kemarin, ${timeStr}`;
    return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${timeStr}`;
  } catch (_) {
    return dateStr;
  }
}

function _getGreeting() {
  return 'OWS';
}

function _getFullDateString() {
  const options = { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' };
  try {
    return new Date().toLocaleDateString('id-ID', options);
  } catch (_) {
    return new Date().toLocaleDateString('en-US', options);
  }
}

/**
 * Switch into Home Dashboard view
 */
export function showHome() {
  _isHomeView = true;
  document.body.classList.add('home-active');
  document.body.classList.remove('cinema-active');
  document.body.classList.remove('music-active');
  document.body.classList.remove('gdrive-active');
  document.body.classList.remove('tgdrive-active');
  document.body.classList.remove('getanything-active');
  document.body.classList.remove('extras-active');

  // A failure in one view's closePanel must never block Home from rendering.
  ['movieModule', 'musicModule', 'extrasModule', 'gdriveModule', 'tgdriveModule', 'getAnythingModule'].forEach(name => {
    const mod = window[name];
    if (mod && typeof mod.closePanel === 'function') {
      try { mod.closePanel(); } catch (err) { console.error(`[Home] ${name}.closePanel failed:`, err); }
    }
  });

  const homeContainer = document.getElementById('home-container');
  const musicContainer = document.getElementById('music-container');
  const extrasContainer = document.getElementById('extras-container');
  const chatContainer = document.getElementById('chat-container');
  const addWrap = document.getElementById('home-add-widget-wrap');
  if (musicContainer) {
    musicContainer.classList.add('hidden');
    musicContainer.style.display = '';
  }
  if (extrasContainer) {
    extrasContainer.classList.add('hidden');
    extrasContainer.style.display = '';
  }
  if (homeContainer) {
    homeContainer.classList.remove('hidden');
    homeContainer.style.display = '';
  }
  if (chatContainer) chatContainer.style.display = 'none';
  if (addWrap) addWrap.hidden = false;

  // Toggle active highlights
  const homeBtn = document.getElementById('sidebar-home-btn');
  if (homeBtn) homeBtn.classList.add('active');

  const railHome = document.getElementById('rail-home');
  if (railHome) railHome.classList.add('active');

  // Deactivate any active chat session in the sidebar
  document.querySelectorAll('.session-item.active').forEach(el => el.classList.remove('active'));

  // Dismiss any open tool modals so Home dashboard is fully visible
  const openCloseBtns = document.querySelectorAll('.modal-close, #notes-close-btn, .close-btn, .tool-modal-close');
  openCloseBtns.forEach(btn => {
    try { btn.click(); } catch (_) {}
  });

  // Ensure doc panel is closed immediately when entering Home view
  if (window.documentModule && typeof window.documentModule.closePanel === 'function') {
    try { window.documentModule.closePanel(undefined, true); } catch (_) {}
  }
  document.body.classList.remove('doc-view');
  document.getElementById('doc-editor-pane')?.remove();
  document.getElementById('doc-divider')?.remove();

  refreshDashboard();
}

/**
 * Switch out of Home Dashboard view into Chat view
 */
export function hideHome() {
  _isHomeView = false;
  document.body.classList.remove('home-active');
  document.body.classList.remove('gdrive-active');
  document.body.classList.remove('tgdrive-active');

  if (window.movieModule && window.movieModule.closePanel) {
    window.movieModule.closePanel();
  }
  if (window.gdriveModule && window.gdriveModule.closePanel) {
    window.gdriveModule.closePanel();
  }
  if (window.tgdriveModule && window.tgdriveModule.closePanel) {
    window.tgdriveModule.closePanel();
  }

  const homeContainer = document.getElementById('home-container');
  const chatContainer = document.getElementById('chat-container');
  const addWrap = document.getElementById('home-add-widget-wrap');
  const addBtn = document.getElementById('home-add-widget-btn');
  if (homeContainer) homeContainer.classList.add('hidden');
  if (chatContainer) chatContainer.style.display = '';
  if (addWrap) {
    addWrap.hidden = true;
    addWrap.classList.remove('open');
  }
  if (addBtn) addBtn.setAttribute('aria-expanded', 'false');

  const homeBtn = document.getElementById('sidebar-home-btn');
  if (homeBtn) homeBtn.classList.remove('active');

  stopClockWidget();

  const railHome = document.getElementById('rail-home');
  if (railHome) railHome.classList.remove('active');
}

export function isHomeActive() {
  return _isHomeView;
}

/**
 * Load a single Home widget's live data when opened or refreshed.
 */
async function _loadWidgetData(id) {
  switch (id) {
    case 'events':
      return _loadTodayEvents();
    case 'emails':
      return _loadRecentEmails();
    case 'notes':
      return _loadPinnedNotes();
    case 'docs':
      return _loadRecentDocuments();
    case 'stocks':
      return _loadStocks();
    case 'music':
      _syncMusicPlayer();
      return;
    case 'links':
      return _loadPinnedLinks();
    case 'translate':
      _syncHomeTranslatePrefs();
      return;
    case 'clock':
      startClockWidget();
      return;
    case 'notepad':
      _syncHomeNotepad();
      return;
    case 'berita':
      return _loadBeritaIndonesia();
    case 'countdown':
      return _loadHomeCountdown();
    case 'habits':
      return _loadHomeHabits();
    case 'football':
      return _loadHomeFootball();
    default:
      return;
  }
}

/**
 * Refresh all currently open widgets on the Home canvas.
 */
export async function refreshDashboard() {
  _renderGreeting();
  const openIds = Object.keys(HOME_WIDGET_DEFS).filter(id => _widgetState[id]?.open);
  if (openIds.includes('music')) _syncMusicPlayer();
  await Promise.allSettled(openIds.map(id => _loadWidgetData(id)));
  if (openIds.includes('music')) _syncMusicPlayer();
}

// ---------------------------------------------------------------------------
// 0b2. Dokumen Terbaru (Recent Documents) Widget
// ---------------------------------------------------------------------------
function _openDocumentLibrary() {
  if (window.documentModule && typeof window.documentModule.openSidebarDocumentsModal === 'function') {
    window.documentModule.openSidebarDocumentsModal();
    return;
  }
  const titleBtn = document.getElementById('library-documents-title');
  if (titleBtn) {
    titleBtn.click();
    return;
  }
  import('/static/js/document.js').then(mod => {
    if (mod && mod.openSidebarDocumentsModal) {
      mod.openSidebarDocumentsModal();
    } else if (mod && mod.openLibrary) {
      mod.openLibrary({ tab: 'documents' });
    }
  }).catch(() => {
    const opener = document.getElementById('tool-library-btn') || document.getElementById('rail-archive');
    if (opener) opener.click();
  });
}

function _renderDocumentsList(rawDocs) {
  const container = document.getElementById('home-docs-list');
  if (!container) return;

  const q = _docFilterQuery.trim().toLowerCase();
  const docs = q
    ? rawDocs.filter(d =>
        String(d.title || '').toLowerCase().includes(q) ||
        String(d.language || '').toLowerCase().includes(q) ||
        String(d.preview || '').toLowerCase().includes(q)
      )
    : rawDocs;

  if (docs.length === 0) {
    container.innerHTML = `
      <div class="home-empty-state" style="padding:16px 12px;">
        <div class="home-empty-icon">&#128196;</div>
        <div class="home-empty-title">${q ? 'Tidak ada dokumen cocok' : 'Belum ada dokumen'}</div>
        <div class="home-empty-desc">${q ? 'Coba kata kunci lain untuk menyaring dokumen.' : 'Dokumen yang Anda buat atau impor di Library akan muncul di sini.'}</div>
        <button type="button" class="home-widget-btn-link" id="home-open-docs-empty-btn" style="margin-top:8px;">Buka Document Library</button>
      </div>
    `;
    container.querySelector('#home-open-docs-empty-btn')?.addEventListener('click', (e) => {
      e.preventDefault();
      _openDocumentLibrary();
    });
    return;
  }

  container.innerHTML = docs.map(doc => {
    const title = _escapeHtml(doc.title || 'Untitled Document');
    const lang = (doc.language || 'text').toLowerCase();
    const createdStr = _formatDate(doc.created_at || doc.updated_at);

    let preview = (doc.preview || '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/#+\s+/g, '')
      .replace(/[*_`~[\]]/g, '')
      .trim();
    if (!preview) preview = 'Tidak ada cuplikan teks...';
    const cleanSnippet = _escapeHtml(preview.slice(0, 140));

    let langBadge = 'DOC';
    let langClass = 'lang-text';
    if (lang === 'pdf') {
      langBadge = 'PDF';
      langClass = 'lang-pdf';
    } else if (lang === 'markdown' || lang === 'md') {
      langBadge = 'MD';
      langClass = 'lang-md';
    } else if (['python', 'py'].includes(lang)) {
      langBadge = 'PY';
      langClass = 'lang-code';
    } else if (['javascript', 'js', 'typescript', 'ts'].includes(lang)) {
      langBadge = 'JS';
      langClass = 'lang-code';
    } else if (['html', 'css', 'json'].includes(lang)) {
      langBadge = lang.toUpperCase();
      langClass = 'lang-code';
    } else if (lang === 'email') {
      langBadge = 'MAIL';
      langClass = 'lang-mail';
    }

    const sessionTag = doc.session_name
      ? `<div class="home-doc-meta"><span class="home-doc-session-tag" title="Sesi: ${_escapeHtml(doc.session_name)}">💬 ${_escapeHtml(doc.session_name)}</span></div>`
      : '';

    return `
      <div class="home-doc-item" data-id="${_escapeHtml(doc.id)}" title="${title}">
        <div class="home-doc-item-icon ${langClass}">
          <span>${langBadge}</span>
        </div>
        <div class="home-doc-item-main">
          <div class="home-doc-item-top">
            <span class="home-doc-title">${title}</span>
            <span class="home-doc-time" title="Dibuat: ${_escapeHtml(createdStr)}">${createdStr}</span>
          </div>
          <div class="home-doc-snippet">${cleanSnippet}</div>
          ${sessionTag}
        </div>
      </div>
    `;
  }).join('');

  container.querySelectorAll('.home-doc-item').forEach(item => {
    item.addEventListener('click', async () => {
      const docId = item.getAttribute('data-id');
      if (!docId) return;
      hideHome();
      if (window.documentModule && typeof window.documentModule.loadDocument === 'function') {
        await window.documentModule.loadDocument(docId);
      } else {
        const docMod = await import('/static/js/document.js').catch(() => null);
        if (docMod && docMod.loadDocument) {
          await docMod.loadDocument(docId);
        }
      }
    });
  });
}

async function _loadRecentDocuments() {
  const container = document.getElementById('home-docs-list');
  if (!container) return;

  try {
    const res = await fetch(`${API_BASE}/api/documents/library?limit=50&sort=created`, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const rawDocs = Array.isArray(data.documents) ? data.documents : [];

    rawDocs.sort((a, b) => {
      const timeA = new Date(a.created_at || a.updated_at || 0).getTime();
      const timeB = new Date(b.created_at || b.updated_at || 0).getTime();
      return timeB - timeA;
    });

    _cachedDocs = rawDocs;
    _renderDocumentsList(_cachedDocs);
  } catch (err) {
    container.innerHTML = `
      <div class="home-empty-state" style="padding:16px 12px;">
        <div class="home-empty-icon">&#128196;</div>
        <div class="home-empty-title">Gagal memuat dokumen</div>
        <div class="home-empty-desc">${_escapeHtml(err.message)}</div>
      </div>
    `;
  }
}

// ---------------------------------------------------------------------------
// 0bb. Monitoring IHSG & Saham Widget
// ---------------------------------------------------------------------------
const DEFAULT_MONITORED_STOCKS = ['BBCA', 'BBRI', 'TLKM', 'BMRI', 'ASII'];
const STORAGE_KEY_MONITORED_STOCKS = 'odysseus_monitored_stocks';
let _monitoredStocksCache = null;
let _watchlistSynced = false;

function _getMonitoredStocks() {
  if (Array.isArray(_monitoredStocksCache) && _monitoredStocksCache.length > 0) {
    return [..._monitoredStocksCache];
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY_MONITORED_STOCKS);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        _monitoredStocksCache = parsed.map(s => String(s).trim().toUpperCase()).filter(Boolean);
        return [..._monitoredStocksCache];
      }
    }
  } catch (_) {}
  return [...DEFAULT_MONITORED_STOCKS];
}

async function _syncWatchlistFromServer() {
  try {
    const localStocks = _getMonitoredStocks();
    const hasCustomLocal = JSON.stringify(localStocks) !== JSON.stringify(DEFAULT_MONITORED_STOCKS);

    const res = await fetch(`${API_BASE}/api/stocks/watchlist`, { credentials: 'same-origin' });
    if (res.ok) {
      const data = await res.json();
      const serverStocks = Array.isArray(data.stocks) ? data.stocks : [];
      const hasCustomServer = JSON.stringify(serverStocks) !== JSON.stringify(DEFAULT_MONITORED_STOCKS);

      // If user has custom stocks in local storage but server only has defaults, migrate local to server
      if (hasCustomLocal && !hasCustomServer && localStocks.length > 0) {
        await _saveMonitoredStocks(localStocks);
        return localStocks;
      }

      if (serverStocks.length > 0) {
        _monitoredStocksCache = serverStocks;
        try {
          localStorage.setItem(STORAGE_KEY_MONITORED_STOCKS, JSON.stringify(serverStocks));
        } catch (_) {}
        return serverStocks;
      }
    }
  } catch (_) {}
  return _getMonitoredStocks();
}

async function _saveMonitoredStocks(list) {
  try {
    const cleanList = Array.from(new Set(list.map(s => String(s).trim().toUpperCase()).filter(Boolean)));
    _monitoredStocksCache = cleanList;
    try {
      localStorage.setItem(STORAGE_KEY_MONITORED_STOCKS, JSON.stringify(cleanList));
    } catch (_) {}

    await fetch(`${API_BASE}/api/stocks/watchlist`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ stocks: cleanList }),
    });
  } catch (err) {
    console.warn('Gagal menyimpan watchlist saham ke server:', err);
  }
}

function _renderSparklineSvg(points, isUp) {
  if (!points || points.length < 2) return '';
  const min = Math.min(...points);
  const max = Math.max(...points);
  const range = max - min || 1;
  const w = 54;
  const h = 18;
  const coords = points.map((p, i) => {
    const x = Math.round((i / (points.length - 1)) * (w - 4)) + 2;
    const y = Math.round(h - 2 - ((p - min) / range) * (h - 4));
    return `${x},${y}`;
  }).join(' ');

  const strokeColor = isUp ? '#10b981' : '#ef4444';
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" fill="none" style="overflow:visible;">
    <polyline points="${coords}" fill="none" stroke="${strokeColor}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
  </svg>`;
}

async function _loadStocks(forceRefresh = false) {
  const listContainer = document.getElementById('home-stock-list');
  const usdValueEl = document.getElementById('home-usdidr-value');
  const usdBadgeEl = document.getElementById('home-usdidr-badge');
  const usdSparklineEl = document.getElementById('home-usdidr-sparkline');

  const ihsgValueEl = document.getElementById('home-ihsg-value');
  const ihsgBadgeEl = document.getElementById('home-ihsg-badge');
  const ihsgSparklineEl = document.getElementById('home-ihsg-sparkline');

  if (!_watchlistSynced) {
    await _syncWatchlistFromServer();
    _watchlistSynced = true;
  }

  const stocks = _getMonitoredStocks();

  try {
    const refreshQuery = forceRefresh ? '&refresh=1' : '';
    const res = await fetch(`${API_BASE}/api/stocks/overview?symbols=${encodeURIComponent(stocks.join(','))}${refreshQuery}`, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    // 1. Render Current USD/IDR (Kurs Dolar) Banner
    if (data.usd_idr) {
      const usd = data.usd_idr;
      const isUp = usd.change >= 0;
      const changeSign = isUp ? '+' : '';
      if (usdValueEl) {
        usdValueEl.textContent = `Rp ${Number(usd.price).toLocaleString('id-ID', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
      }
      if (usdBadgeEl) {
        usdBadgeEl.className = `home-ihsg-badge ${isUp ? 'stock-up' : 'stock-down'}`;
        usdBadgeEl.innerHTML = `${isUp ? '▲' : '▼'} ${changeSign}${usd.change.toFixed(2)} (${changeSign}${usd.change_percent.toFixed(2)}%)`;
      }
      if (usdSparklineEl) {
        usdSparklineEl.innerHTML = _renderSparklineSvg(usd.sparkline, isUp);
      }
    }

    // 2. Render IHSG Banner
    if (data.ihsg) {
      const ihsg = data.ihsg;
      const isUp = ihsg.change >= 0;
      const changeSign = isUp ? '+' : '';
      if (ihsgValueEl) {
        ihsgValueEl.textContent = Number(ihsg.price).toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      }
      if (ihsgBadgeEl) {
        ihsgBadgeEl.className = `home-ihsg-badge ${isUp ? 'stock-up' : 'stock-down'}`;
        ihsgBadgeEl.innerHTML = `${isUp ? '▲' : '▼'} ${changeSign}${ihsg.change.toFixed(2)} (${changeSign}${ihsg.change_percent.toFixed(2)}%)`;
      }
      if (ihsgSparklineEl) {
        ihsgSparklineEl.innerHTML = _renderSparklineSvg(ihsg.sparkline, isUp);
      }
    }

    // 2. Render Stocks Watchlist
    if (!listContainer) return;
    const items = data.stocks || [];

    if (items.length === 0) {
      listContainer.innerHTML = `
        <div class="home-empty-state" style="padding:16px 12px;">
          <div class="home-empty-icon">&#128200;</div>
          <div class="home-empty-title">Belum ada saham dipantau</div>
          <div class="home-empty-desc">Masukkan kode saham di atas untuk mulai memantau pergerakan harga.</div>
        </div>
      `;
      return;
    }

    listContainer.innerHTML = items.map(s => {
      const isUp = s.change > 0;
      const isDown = s.change < 0;
      const badgeClass = isUp ? 'stock-up' : isDown ? 'stock-down' : 'stock-flat';
      const changeSign = isUp ? '+' : '';
      const formattedPrice = s.price > 0 ? `Rp ${Math.round(s.price).toLocaleString('id-ID')}` : '--';
      const formattedChange = (isUp || isDown) ? `${changeSign}${s.change_percent.toFixed(2)}%` : '0.00%';
      const companyName = s.name && s.name !== s.code ? _escapeHtml(s.name) : '';
      const sparkSvg = _renderSparklineSvg(s.sparkline, !isDown);

      return `
        <div class="home-stock-item" data-code="${_escapeHtml(s.code)}" title="${_escapeHtml(s.name || s.code)}">
          <div class="home-stock-item-top">
            <div class="home-stock-item-head">
              <span class="home-stock-code-badge">${_escapeHtml(s.code)}</span>
              ${companyName ? `<span class="home-stock-name">${companyName}</span>` : ''}
            </div>
            <button type="button" class="home-stock-remove-btn" data-code="${_escapeHtml(s.code)}" title="Hapus ${s.code} dari pemantauan" aria-label="Hapus ${s.code} dari pemantauan">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
          ${sparkSvg ? `<div class="home-stock-item-mid"><div class="home-stock-sparkline">${sparkSvg}</div></div>` : ''}
          <div class="home-stock-item-bottom">
            <span class="home-stock-price">${formattedPrice}</span>
            <span class="home-stock-change-badge ${badgeClass}">${formattedChange}</span>
          </div>
        </div>
      `;
    }).join('');
  } catch (err) {
    if (listContainer) {
      listContainer.innerHTML = `
        <div class="home-empty-state" style="padding:16px 12px;">
          <div class="home-empty-icon">&#128200;</div>
          <div class="home-empty-title">Gagal memuat data saham</div>
          <div class="home-empty-desc">${_escapeHtml(err.message)}</div>
        </div>
      `;
    }
  }
}

async function _handleAddStock(code) {
  const cleanCode = (code || '').trim().toUpperCase();
  const statusEl = document.getElementById('home-stock-status');
  const inputEl = document.getElementById('home-stock-code-input');
  const btnEl = document.getElementById('home-stock-add-btn');

  const showStatus = (msg, isError = false) => {
    if (!statusEl) return;
    statusEl.textContent = msg;
    statusEl.className = `home-stock-status ${isError ? 'error' : 'success'}`;
    statusEl.style.display = 'block';
    setTimeout(() => {
      statusEl.style.display = 'none';
    }, 3500);
  };

  if (!cleanCode) {
    showStatus('Masukkan kode saham terlebih dahulu', true);
    return;
  }

  const currentList = _getMonitoredStocks();
  if (currentList.includes(cleanCode)) {
    showStatus(`Kode saham ${cleanCode} sudah ada di daftar pantau`, true);
    return;
  }

  if (btnEl) btnEl.disabled = true;
  if (statusEl) {
    statusEl.textContent = `Memeriksa kode ${cleanCode}...`;
    statusEl.className = 'home-stock-status';
    statusEl.style.display = 'block';
  }

  try {
    const res = await fetch(`${API_BASE}/api/stocks/quote/${encodeURIComponent(cleanCode)}`, { credentials: 'same-origin' });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || `Kode ${cleanCode} tidak ditemukan`);
    }
    const quote = await res.json();
    currentList.push(quote.code || cleanCode);
    await _saveMonitoredStocks(currentList);
    if (inputEl) inputEl.value = '';
    showStatus(`Berhasil menambahkan ${quote.code || cleanCode} (${quote.name})`, false);
    await _loadStocks();
  } catch (err) {
    showStatus(err.message || `Gagal menambahkan kode ${cleanCode}`, true);
  } finally {
    if (btnEl) btnEl.disabled = false;
  }
}

async function _handleRemoveStock(code) {
  const cleanCode = (code || '').trim().toUpperCase();
  if (!cleanCode) return;
  const currentList = _getMonitoredStocks();
  const nextList = currentList.filter(s => s !== cleanCode);
  await _saveMonitoredStocks(nextList);
  await _loadStocks();
}

// ---------------------------------------------------------------------------
// 0c. Pemutar Musik Widget (with animated rotating vinyl disk & lyrics)
// ---------------------------------------------------------------------------
let _currentLyricsVideoId = null;

function _renderHomeLyrics(lyricsData = null) {
  const container = document.getElementById('home-music-lyrics');
  if (!container) return;

  let synced = [];
  let raw = null;
  let activeIdx = -1;

  if (lyricsData) {
    synced = lyricsData.syncedLyrics || [];
    raw = lyricsData.rawLyrics || null;
    activeIdx = lyricsData.activeIndex ?? -1;
  } else if (window.musicModule && typeof window.musicModule.getLyrics === 'function') {
    const lState = window.musicModule.getLyrics();
    synced = lState.syncedLyrics || [];
    raw = lState.rawLyrics || null;
    activeIdx = lState.activeIndex ?? -1;
  }

  if (synced && synced.length > 0) {
    container.innerHTML = synced.map((item, idx) => {
      const text = (item.text || '').trim();
      return `<div class="home-lyric-line ${idx === activeIdx ? 'active' : ''}" data-idx="${idx}" data-time="${item.timeSec}">${_escapeHtml(text)}</div>`;
    }).join('');

    container.querySelectorAll('.home-lyric-line').forEach(el => {
      el.addEventListener('click', () => {
        const t = parseFloat(el.getAttribute('data-time'));
        if (!isNaN(t) && window.musicModule && typeof window.musicModule.seekTo === 'function') {
          window.musicModule.seekTo(t);
        }
      });
    });

    if (activeIdx >= 0) {
      const activeEl = container.querySelector(`.home-lyric-line[data-idx="${activeIdx}"]`);
      if (activeEl) {
        const cRect = container.getBoundingClientRect();
        const eRect = activeEl.getBoundingClientRect();
        const relTop = eRect.top - cRect.top + container.scrollTop;
        const targetTop = relTop - (container.clientHeight / 2) + (activeEl.clientHeight / 2);
        container.scrollTo({
          top: Math.max(0, targetTop),
          behavior: 'smooth'
        });
      }
    }
  } else if (raw) {
    const lines = raw.split('\n').map(l => l.trim()).filter(l => l.length > 0);
    container.innerHTML = lines.map(line => `<div class="home-lyric-line static">${_escapeHtml(line)}</div>`).join('');
  } else {
    container.innerHTML = `<div class="home-lyric-empty">No lyrics available</div>`;
  }
}

async function _fetchLyricsForHome(track) {
  if (!track || !track.videoId) {
    _renderHomeLyrics(null);
    return;
  }

  if (_currentLyricsVideoId === track.videoId) {
    return;
  }
  _currentLyricsVideoId = track.videoId;

  if (window.musicModule && typeof window.musicModule.getLyrics === 'function') {
    const lState = window.musicModule.getLyrics();
    if (lState.syncedLyrics?.length > 0 || lState.rawLyrics) {
      _renderHomeLyrics(lState);
      return;
    }
  }

  const container = document.getElementById('home-music-lyrics');
  if (container) {
    container.innerHTML = `<div class="home-lyric-empty"><div class="home-loading-spinner" style="width:14px;height:14px;margin:0 6px 0 0;display:inline-block;vertical-align:middle;"></div> Memuat lirik...</div>`;
  }

  try {
    let url = `${API_BASE}/api/music/lyrics/${track.videoId}`;
    if (track.title) {
      url += `?title=${encodeURIComponent(track.title)}&artist=${encodeURIComponent(track.artist || '')}`;
    }
    const res = await fetch(url, { credentials: 'same-origin' });
    const data = await res.json();
    if (data && data.success && data.lyrics) {
      const lines = data.lyrics.split('\n');
      const timeRegex = /\[(\d{2}):(\d{2})\.(\d{2,3})\]/;
      const parsed = [];
      lines.forEach(line => {
        const match = line.match(timeRegex);
        if (match) {
          const min = parseInt(match[1], 10);
          const sec = parseInt(match[2], 10);
          const ms = parseInt(match[3], 10);
          const timeSec = min * 60 + sec + ms / (match[3].length === 3 ? 1000 : 100);
          const text = line.replace(timeRegex, '').trim();
          if (text) parsed.push({ timeSec, text });
        }
      });
      _renderHomeLyrics({
        syncedLyrics: parsed,
        rawLyrics: data.lyrics,
        activeIndex: -1
      });
    } else {
      _renderHomeLyrics(null);
    }
  } catch (_) {
    _renderHomeLyrics(null);
  }
}

function _syncMusicPlayer(detail = null) {
  let isPlaying = false;
  let track = null;

  if (detail) {
    isPlaying = !!detail.isPlaying;
    track = detail.track;
  } else if (window.musicModule && typeof window.musicModule.getMusicState === 'function') {
    const st = window.musicModule.getMusicState();
    isPlaying = !!st.isPlaying;
    track = st.track;
  }

  // Fallback to last played track (restored without auto-playing)
  if (!track) {
    try {
      const lastRaw = localStorage.getItem('odysseus_music_last_track');
      if (lastRaw) {
        const parsed = JSON.parse(lastRaw);
        if (parsed && parsed.videoId) track = parsed;
      }
      if (!track) {
        const raw = localStorage.getItem('odysseus_music_recent_tracks');
        if (raw) {
          const recent = JSON.parse(raw);
          if (Array.isArray(recent) && recent.length > 0) {
            track = recent[0];
          }
        }
      }
    } catch (_) {}
  }

  const musicWidget = document.getElementById('home-widget-music');
  const titleEl = document.getElementById('home-music-title');
  const artistEl = document.getElementById('home-music-artist');
  const discEl = document.getElementById('home-vinyl-disc');
  const wrapperEl = discEl?.closest('.home-vinyl-wrapper');
  const centerEl = document.getElementById('home-vinyl-center');
  const coverArtEl = document.getElementById('home-music-cover-art');
  const playIcon = document.getElementById('home-music-play-icon');
  const pauseIcon = document.getElementById('home-music-pause-icon');

  const fallbackNoteSvg = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>';

  if (track) {
    if (titleEl) titleEl.textContent = track.title || 'Unknown Title';
    if (artistEl) artistEl.textContent = track.artist || 'Unknown Artist';
    const thumb = track.thumbnail || (track.videoId ? `https://img.youtube.com/vi/${track.videoId}/mqdefault.jpg` : '');
    if (coverArtEl) {
      if (thumb) {
        const img = document.createElement('img');
        img.src = thumb;
        img.alt = track.title ? `Album art ${track.title}` : 'Album art';
        img.className = 'home-music-cover-img';
        img.addEventListener('error', () => {
          coverArtEl.innerHTML = fallbackNoteSvg;
        });
        coverArtEl.innerHTML = '';
        coverArtEl.appendChild(img);
      } else {
        coverArtEl.innerHTML = fallbackNoteSvg;
      }
    }
    if (centerEl) {
      if (thumb) {
        centerEl.innerHTML = `<img src="${_escapeHtml(thumb)}" alt="" onerror="this.remove()">`;
      } else {
        centerEl.innerHTML = '';
      }
    }
    _fetchLyricsForHome(track);
  } else {
    if (coverArtEl) coverArtEl.innerHTML = fallbackNoteSvg;
    if (centerEl) centerEl.innerHTML = '';
    _currentLyricsVideoId = null;
    _renderHomeLyrics(null);
  }

  if (musicWidget) musicWidget.classList.toggle('is-playing', isPlaying);
  if (isPlaying) {
    discEl?.classList.add('spinning');
    wrapperEl?.classList.add('is-playing');
    if (playIcon) playIcon.style.display = 'none';
    if (pauseIcon) pauseIcon.style.display = 'block';
  } else {
    discEl?.classList.remove('spinning');
    wrapperEl?.classList.remove('is-playing');
    if (playIcon) playIcon.style.display = 'block';
    if (pauseIcon) pauseIcon.style.display = 'none';
  }
}

// ---------------------------------------------------------------------------
// Jam & Tanggal Dashboard (hh:mm & dd/mm/yyyy)
// ---------------------------------------------------------------------------
let _clockInterval = null;

function _formatDateDDMMYYYY(d = new Date()) {
  const DAYS = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  const dayName = DAYS[d.getDay()];
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dayName}, ${dd}/${mm}/${yyyy}`;
}

function _tickClockAndPrayer() {
  const now = new Date();

  // 1. Jam Besar dengan Detik (hh:mm:ss)
  const clockEl = document.getElementById('home-clock-full');
  if (clockEl) {
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const ss = String(now.getSeconds()).padStart(2, '0');
    clockEl.innerHTML = `<span class="home-clock-main">${hh}:${mm}</span><span class="home-clock-sec">:${ss}</span>`;
  }

  // 2. Tanggal Kesamping (dd/mm/yyyy)
  const dateEl = document.getElementById('home-date-text');
  if (dateEl) {
    dateEl.textContent = _formatDateDDMMYYYY(now);
  }
}

function _setupClockAndPrayerWidget() {
  if (!_clockInterval) {
    _clockInterval = setInterval(_tickClockAndPrayer, 1000);
  }
  _tickClockAndPrayer();
}

function _renderGreeting() {
  _tickClockAndPrayer();
}

// ---------------------------------------------------------------------------
// 1. Recent Emails Widget
// ---------------------------------------------------------------------------
async function _loadRecentEmails() {
  const container = document.getElementById('home-emails-list');
  if (!container) return;

  try {
    const filter = _emailUnreadOnly ? 'unread' : 'all';
    const res = await fetch(`${API_BASE}/api/email/list?limit=12&filter=${filter}`, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const allEmails = data.emails || [];
    const emails = allEmails.slice(0, 10);

    if (emails.length === 0) {
      container.innerHTML = `
        <div class="home-empty-state">
          <div class="home-empty-icon">&#9993;</div>
          <div class="home-empty-title">${_emailUnreadOnly ? 'Tidak ada email belum dibaca' : 'Tidak ada email'}</div>
          <div class="home-empty-desc">${_emailUnreadOnly ? 'Semua pesan sudah dibaca.' : 'Kotak masuk Anda kosong atau email belum terhubung.'}</div>
          <button type="button" class="home-action-btn" id="home-open-email-tool" style="margin-top:6px;">Buka Email</button>
        </div>
      `;
      document.getElementById('home-open-email-tool')?.addEventListener('click', () => {
        document.getElementById('rail-email')?.click();
      });
      return;
    }

    container.innerHTML = emails.map(m => {
      const isUnread = !(m.flags || []).includes('\\Seen');
      // Perbaiki Unknown Sender: API routes/email_routes.py mengembalikan from_name dan from_address
      let rawSender = (m.from_name || m.from_address || m.from || '').trim();
      if (!rawSender) {
        rawSender = 'Pengirim';
      }
      let displayName = rawSender;
      const angleMatch = rawSender.match(/^([^<]+)<[^>]+>$/);
      if (angleMatch && angleMatch[1].trim()) {
        displayName = angleMatch[1].trim().replace(/^["']|["']$/g, '');
      }
      const sender = _escapeHtml(displayName);
      const senderInitial = (displayName.replace(/["']/g, '').trim().charAt(0) || '✉').toUpperCase();
      const subject = _escapeHtml(m.subject || '(Tanpa Subjek)');
      const timeStr = _formatDate(m.date || m.date_iso);
      const snippet = _escapeHtml(m.snippet || m.body_preview || '');

      return `
        <div class="home-email-item ${isUnread ? 'unread' : ''}" data-uid="${_escapeHtml(m.uid)}" title="${sender} - ${subject}">
          <div class="home-email-avatar">${senderInitial}</div>
          <div class="home-email-content">
            <div class="home-email-header">
              <span class="home-email-sender">${sender}</span>
              <span class="home-email-time">${timeStr}</span>
            </div>
            <div class="home-email-subject">${subject}</div>
            ${snippet ? `<div class="home-email-snippet">${snippet}</div>` : ''}
          </div>
        </div>
      `;
    }).join('');

    // Attach click listeners to open email tool
    container.querySelectorAll('.home-email-item').forEach(item => {
      item.addEventListener('click', () => {
        const railEmail = document.getElementById('rail-email');
        if (railEmail) railEmail.click();
      });
    });
  } catch (err) {
    container.innerHTML = `
      <div class="home-empty-state">
        <div class="home-empty-icon">&#9993;</div>
        <div class="home-empty-title">Email Belum Terhubung</div>
        <div class="home-empty-desc">Hubungkan akun IMAP/SMTP untuk membaca pesan terbaru.</div>
        <button type="button" class="home-action-btn" id="home-setup-email-btn" style="margin-top:6px;">Pengaturan Email</button>
      </div>
    `;
    document.getElementById('home-setup-email-btn')?.addEventListener('click', () => {
      document.getElementById('rail-email')?.click();
    });
  }
}

// ---------------------------------------------------------------------------
// 2. Pinned Notes Widget: Tampilkan apa saja yang di-pin beserta kontennya
// ---------------------------------------------------------------------------
async function _loadPinnedNotes() {
  const container = document.getElementById('home-notes-list');
  if (!container) return;

  try {
    const res = await fetch(`${API_BASE}/api/notes`, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const allNotes = data.notes || [];

    // Tampilkan catatan pinned dulu, lalu catatan aktif terbaru bila belum ada yang di-pin
    const activeNotes = allNotes.filter(n => !n.archived);
    const pinnedNotes = activeNotes.filter(n => n.pinned);
    const displayNotes = (pinnedNotes.length > 0 ? pinnedNotes : activeNotes).slice(0, 12);

    if (displayNotes.length === 0) {
      container.innerHTML = `
        <div class="home-empty-state">
          <div class="home-empty-icon">&#128204;</div>
          <div class="home-empty-title">Belum Ada Catatan</div>
          <div class="home-empty-desc">Klik + Catatan di atas untuk mencatat cepat di sini.</div>
          <button type="button" class="home-action-btn" id="home-create-note-btn" style="margin-top:6px;">Buka Catatan</button>
        </div>
      `;
      document.getElementById('home-create-note-btn')?.addEventListener('click', () => {
        document.getElementById('rail-notes')?.click();
      });
      return;
    }

    container.innerHTML = displayNotes.map(n => {
      const title = _escapeHtml(n.title || 'Catatan Tanpa Judul');
      const label = n.label ? _escapeHtml(n.label) : '';
      const updatedStr = _formatDate(n.updated_at || n.created_at);

      let contentHtml = '';
      if (n.content && n.content.trim()) {
        contentHtml = `<div class="home-note-body-text">${_escapeHtml(n.content)}</div>`;
      }

      let itemsHtml = '';
      if (n.items && Array.isArray(n.items) && n.items.length > 0) {
        itemsHtml = `
          <div class="home-note-checklist">
            ${n.items.map((it, idx) => {
              const isDone = Boolean(it.done || it.checked);
              return `
                <div class="home-checklist-row ${isDone ? 'checked' : ''}" data-note-id="${_escapeHtml(n.id)}" data-item-index="${idx}" role="button" tabindex="0">
                  <span class="home-checklist-box">${isDone ? '☑' : '☐'}</span>
                  <span class="home-checklist-text">${_escapeHtml(it.text || '')}</span>
                </div>
              `;
            }).join('')}
          </div>
        `;
      }

      if (!contentHtml && !itemsHtml) {
        contentHtml = `<div class="home-note-body-text empty">(Catatan kosong)</div>`;
      }

      return `
        <div class="home-note-item" data-id="${_escapeHtml(n.id)}" title="${title}">
          <div class="home-note-head">
            <span class="home-note-title">${title}</span>
            <div class="home-note-actions-inline">
              <button type="button" class="home-note-pin-btn" data-pin-note="${_escapeHtml(n.id)}" title="${n.pinned ? 'Lepas pin' : 'Sematkan catatan'}" aria-label="${n.pinned ? 'Lepas pin' : 'Sematkan catatan'}">${n.pinned ? '📌' : '📍'}</button>
            </div>
          </div>
          ${contentHtml}
          ${itemsHtml}
          <div class="home-note-footer">
            ${label ? `<span class="home-note-label">${label}</span>` : '<span></span>'}
            <span>${updatedStr}</span>
          </div>
        </div>
      `;
    }).join('');

    container.querySelectorAll('.home-note-pin-btn').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const noteId = btn.getAttribute('data-pin-note');
        if (!noteId) return;
        await fetch(`${API_BASE}/api/notes/${encodeURIComponent(noteId)}/pin`, {
          method: 'POST',
          credentials: 'same-origin',
        }).catch(() => {});
        _loadPinnedNotes();
      });
    });

    container.querySelectorAll('.home-checklist-row').forEach(row => {
      const toggleItem = async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const noteId = row.getAttribute('data-note-id');
        const idx = row.getAttribute('data-item-index');
        if (!noteId || idx === null) return;
        await fetch(`${API_BASE}/api/notes/${encodeURIComponent(noteId)}/items/${idx}/toggle`, {
          method: 'POST',
          credentials: 'same-origin',
        }).catch(() => {});
        _loadPinnedNotes();
      };
      row.addEventListener('click', toggleItem);
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') toggleItem(e);
      });
    });

    container.querySelectorAll('.home-note-item').forEach(item => {
      item.addEventListener('click', (e) => {
        if (e.target.closest('.home-note-pin-btn, .home-checklist-row')) return;
        const railNotes = document.getElementById('rail-notes');
        if (railNotes) railNotes.click();
      });
    });
  } catch (err) {
    container.innerHTML = `
      <div class="home-empty-state">
        <div class="home-empty-icon">&#128204;</div>
        <div class="home-empty-title">Tidak dapat memuat catatan</div>
        <div class="home-empty-desc">${_escapeHtml(err.message)}</div>
      </div>
    `;
  }
}

// ---------------------------------------------------------------------------
// 3. Jadwal Hari Ini Widget: kalau ada tampilkan eventnya, kalau tidak ada "tidak ada event"
// ---------------------------------------------------------------------------
async function _loadTodayEvents() {
  const container = document.getElementById('home-calendar-list');
  if (!container) return;

  try {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    const todayStr = `${y}-${m}-${d}`;

    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const ty = tomorrow.getFullYear();
    const tm = String(tomorrow.getMonth() + 1).padStart(2, '0');
    const td = String(tomorrow.getDate()).padStart(2, '0');
    const tomorrowStr = `${ty}-${tm}-${td}`;

    const res = await fetch(`${API_BASE}/api/calendar/events?start=${todayStr}&end=${tomorrowStr}`, {
      credentials: 'same-origin',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    // Filter strictly to events overlapping today's local day window and sort chronologically
    const todayEvents = (data.events || [])
      .filter(ev => {
        const dtStart = new Date(ev.dtstart);
        if (isNaN(dtStart.getTime())) return String(ev.dtstart || '').startsWith(todayStr);
        const dtEnd = ev.dtend ? new Date(ev.dtend) : dtStart;
        const effectiveEnd = isNaN(dtEnd.getTime()) ? dtStart : dtEnd;
        return dtStart < tomorrow && (effectiveEnd > todayStart || dtStart >= todayStart);
      })
      .sort((a, b) => new Date(a.dtstart) - new Date(b.dtstart));

    if (todayEvents.length === 0) {
      container.innerHTML = `
        <div class="home-empty-state home-events-empty">
          <div class="home-empty-title">Tidak ada event hari ini</div>
          <div class="home-empty-desc">Agenda hari ini kosong. Klik + untuk menambah.</div>
        </div>
      `;
      return;
    }

    container.innerHTML = todayEvents.map(ev => {
      const title = _escapeHtml(ev.summary || ev.title || 'Agenda Hari Ini');
      const dtStart = new Date(ev.dtstart);
      const startTime = isNaN(dtStart.getTime()) ? '--:--' : dtStart.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

      let timeDisplay = startTime;
      if (ev.all_day) {
        timeDisplay = 'Seharian';
      } else if (ev.dtend) {
        const dtEnd = new Date(ev.dtend);
        const endTime = isNaN(dtEnd.getTime()) ? '' : dtEnd.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
        if (endTime && endTime !== startTime) timeDisplay = `${startTime} - ${endTime}`;
      }

      const loc = ev.location ? _escapeHtml(ev.location) : '';
      const desc = ev.description ? _escapeHtml(ev.description) : '';
      const eventId = ev.id || ev.uid || '';

      return `
        <div class="home-event-item" data-id="${_escapeHtml(eventId)}" title="${title}">
          <div class="home-event-time-pill${ev.all_day ? ' is-all-day' : ''}">${_escapeHtml(timeDisplay)}</div>
          <div class="home-event-info">
            <div class="home-event-title">${title}</div>
            ${(loc || desc) ? `<div class="home-event-sub">${loc ? `<span class="home-event-loc">${loc}</span>` : ''}${desc ? `<span class="home-event-desc">${desc}</span>` : ''}</div>` : ''}
          </div>
        </div>
      `;
    }).join('');

    // Attach click listeners to open Calendar modal
    container.querySelectorAll('.home-event-item').forEach(item => {
      item.addEventListener('click', () => {
        const railCal = document.getElementById('rail-calendar');
        if (railCal) railCal.click();
      });
    });
  } catch (err) {
    container.innerHTML = `
      <div class="home-empty-state">
        <div class="home-empty-icon">&#128197;</div>
        <div class="home-empty-title">Tidak ada event</div>
        <div class="home-empty-desc">${_escapeHtml(err.message)}</div>
      </div>
    `;
  }
}

// ---------------------------------------------------------------------------
// 4. Pinned Links Widget: Tampilkan link dari folder "Pinned" di fitur Links
// ---------------------------------------------------------------------------
function _getDomain(url) {
  try {
    const parsed = new URL(url.startsWith('http') ? url : `https://${url}`);
    return parsed.hostname;
  } catch (_) {
    return '';
  }
}

function _formatUrlDisplay(url) {
  try {
    const parsed = new URL(url.startsWith('http') ? url : `https://${url}`);
    const host = parsed.hostname.replace(/^www\./, '');
    const path = parsed.pathname === '/' ? '' : parsed.pathname;
    const combined = host + path;
    return combined.length > 42 ? combined.slice(0, 39) + '...' : combined;
  } catch (_) {
    return url;
  }
}

async function _loadPinnedLinks() {
  const container = document.getElementById('home-pinned-links-list');
  if (!container) return;

  try {
    const res = await fetch(`${API_BASE}/api/prefs/odysseus-quick-links`, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const data = json?.value;

    let folders = [];
    let links = [];

    if (data && typeof data === 'object') {
      folders = Array.isArray(data.folders) ? data.folders : [];
      links = Array.isArray(data.links) ? data.links : [];
    }

    // Cari folder "pinned" (case-insensitive: "pinned", "Pinned", dll.)
    let pinnedFolders = folders.filter(f => f.name && f.name.trim().toLowerCase() === 'pinned');
    if (pinnedFolders.length === 0) {
      // Fallback toleransi jika nama folder mengandung kata "pinned" atau "disematkan"
      pinnedFolders = folders.filter(f => {
        const name = (f.name || '').trim().toLowerCase();
        return name.includes('pinned') || name === 'disematkan';
      });
    }

    const pinnedFolderIds = new Set(pinnedFolders.map(f => f.id));

    // Filter link yang berada di dalam folder pinned
    const pinnedLinks = links.filter(l => l.folderId && pinnedFolderIds.has(l.folderId));

    const arrowsEl = document.getElementById('home-links-arrows');
    if (pinnedLinks.length === 0) {
      if (arrowsEl) arrowsEl.style.display = 'none';
      container.classList.add('is-empty');
      container.innerHTML = `
        <div class="home-pinned-links-empty-compact">
          <span>Belum ada link di folder Pinned.</span>
          <button type="button" class="home-widget-btn-link" id="home-open-links-empty-btn">+ Quick Links</button>
        </div>
      `;
      document.getElementById('home-open-links-empty-btn')?.addEventListener('click', () => {
        const opener = document.getElementById('rail-links') || document.getElementById('tool-links-btn');
        if (opener) opener.click();
      });
      return;
    }

    container.classList.remove('is-empty');
    container.innerHTML = pinnedLinks.map(l => {
      const title = _escapeHtml(l.title || 'Tanpa Judul');
      const rawUrl = (l.url || '#').trim();
      const safeUrl = _escapeHtml(rawUrl);
      const domain = _getDomain(rawUrl);
      const faviconUrl = domain ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=32` : '';

      return `
        <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" class="home-pinned-link-chip" title="${title} (${safeUrl})">
          <span class="home-pinned-chip-icon">
            ${faviconUrl ? `<img src="${faviconUrl}" alt="" class="home-pinned-chip-favicon" loading="lazy" onerror="this.style.display='none'; const fb = this.nextElementSibling; if (fb) fb.style.display='inline-flex';">` : ''}
            <svg class="home-pinned-chip-fallback" ${faviconUrl ? 'style="display:none;"' : ''} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>
              <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>
            </svg>
          </span>
          <span class="home-pinned-chip-title">${title}</span>
          <svg class="home-pinned-chip-arrow" width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>
            <polyline points="15 3 21 3 21 9"/>
            <line x1="10" y1="14" x2="21" y2="3"/>
          </svg>
        </a>
      `;
    }).join('');

    _initPinnedLinksScroll(container);
  } catch (err) {
    const arrowsEl = document.getElementById('home-links-arrows');
    if (arrowsEl) arrowsEl.style.display = 'none';
    container.classList.add('is-empty');
    container.innerHTML = `
      <div class="home-pinned-links-empty-compact">
        <span>Gagal memuat link</span>
      </div>
    `;
  }
}

function _initPinnedLinksScroll(container) {
  if (!container) return;
  const arrowsEl = document.getElementById('home-links-arrows');
  const prevBtn = document.getElementById('home-links-prev');
  const nextBtn = document.getElementById('home-links-next');

  const updateArrows = () => {
    if (!container) return;
    const hasOverflow = container.scrollHeight > (container.clientHeight + 4);
    if (arrowsEl) arrowsEl.style.display = hasOverflow ? 'inline-flex' : 'none';
    if (prevBtn) prevBtn.disabled = container.scrollTop <= 4;
    if (nextBtn) nextBtn.disabled = (container.scrollTop + container.clientHeight) >= (container.scrollHeight - 4);
  };

  requestAnimationFrame(() => updateArrows());

  if (!container._scrollWired) {
    container._scrollWired = true;

    container.addEventListener('scroll', updateArrows, { passive: true });
    window.addEventListener('resize', updateArrows, { passive: true });
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => updateArrows());
      ro.observe(container);
    }

    if (prevBtn) {
      prevBtn.addEventListener('click', (e) => {
        e.preventDefault();
        container.scrollBy({ top: -120, behavior: 'smooth' });
      });
    }
    if (nextBtn) {
      nextBtn.addEventListener('click', (e) => {
        e.preventDefault();
        container.scrollBy({ top: 120, behavior: 'smooth' });
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Free-Canvas Movable & Resizable Home Widget Manager
// ---------------------------------------------------------------------------
const HOME_WIDGET_PREF_KEY = 'odysseus-home-widgets';
const HOME_WIDGET_STORAGE_KEY = 'odysseus_home_widgets_v2';

const HOME_WIDGET_DEFS = {
  events:    { id: 'events',    elementId: 'home-widget-events',    defaultW: 340, defaultH: 300, minW: 180, minH: 180 },
  emails:    { id: 'emails',    elementId: 'home-widget-emails',    defaultW: 380, defaultH: 320, minW: 200, minH: 200 },
  notes:     { id: 'notes',     elementId: 'home-widget-notes',     defaultW: 340, defaultH: 300, minW: 180, minH: 180 },
  docs:      { id: 'docs',      elementId: 'home-widget-docs',      defaultW: 340, defaultH: 300, minW: 180, minH: 180 },
  stocks:    { id: 'stocks',    elementId: 'home-widget-stocks',    defaultW: 440, defaultH: 340, minW: 200, minH: 200 },
  music:     { id: 'music',     elementId: 'home-widget-music',     defaultW: 420, defaultH: 250, minW: 180, minH: 180 },
  links:     { id: 'links',     elementId: 'home-widget-links',     defaultW: 400, defaultH: 190, minW: 180, minH: 180 },
  translate: { id: 'translate', elementId: 'home-widget-translate', defaultW: 360, defaultH: 290, minW: 200, minH: 200 },
  clock:     { id: 'clock',     elementId: 'home-widget-clock',     defaultW: 280, defaultH: 210, minW: 180, minH: 180 },
  notepad:   { id: 'notepad',   elementId: 'home-widget-notepad',   defaultW: 340, defaultH: 280, minW: 180, minH: 180 },
  berita:    { id: 'berita',    elementId: 'home-widget-berita',    defaultW: 390, defaultH: 350, minW: 200, minH: 200 },
  countdown: { id: 'countdown', elementId: 'home-widget-countdown', defaultW: 280, defaultH: 260, minW: 180, minH: 180 },
  habits:    { id: 'habits',    elementId: 'home-widget-habits',    defaultW: 320, defaultH: 260, minW: 180, minH: 180 },
  football:  { id: 'football',  elementId: 'home-widget-football',  defaultW: 360, defaultH: 340, minW: 200, minH: 200 },
};

let _topWidgetZ = 20;
let _widgetSaveTimer = null;

function _buildInitialWidgetState() {
  const state = {};
  Object.values(HOME_WIDGET_DEFS).forEach((def, idx) => {
    state[def.id] = {
      open: false,
      x: 16 + (idx % 3) * 32,
      y: 16 + (idx % 3) * 28,
      width: def.defaultW,
      height: def.defaultH,
      zIndex: 10 + idx,
    };
  });
  return state;
}

let _widgetState = _buildInitialWidgetState();

function _sanitizeWidgetLayout(raw) {
  const base = _buildInitialWidgetState();
  if (!raw || typeof raw !== 'object') return base;
  Object.keys(HOME_WIDGET_DEFS).forEach(id => {
    const def = HOME_WIDGET_DEFS[id];
    const item = raw[id];
    if (!item || typeof item !== 'object') return;
    const z = Number(item.zIndex);
    base[id] = {
      open: Boolean(item.open),
      x: Math.max(0, Number.isFinite(Number(item.x)) ? Number(item.x) : base[id].x),
      y: Math.max(0, Number.isFinite(Number(item.y)) ? Number(item.y) : base[id].y),
      width: Math.max(def.minW, Number.isFinite(Number(item.width)) ? Number(item.width) : def.defaultW),
      height: Math.max(def.minH, Number.isFinite(Number(item.height)) ? Number(item.height) : def.defaultH),
      zIndex: Number.isFinite(z) && z > 0 ? z : base[id].zIndex,
    };
    if (base[id].zIndex > _topWidgetZ) _topWidgetZ = base[id].zIndex;
  });
  return base;
}

function _loadLocalWidgetLayout() {
  try {
    const raw = localStorage.getItem(HOME_WIDGET_STORAGE_KEY);
    if (raw) {
      _widgetState = _sanitizeWidgetLayout(JSON.parse(raw));
    }
  } catch (_) {}
}

async function _syncWidgetLayoutFromServer() {
  try {
    const res = await fetch(`${API_BASE}/api/prefs/${HOME_WIDGET_PREF_KEY}`, { credentials: 'same-origin' });
    if (!res.ok) return;
    const json = await res.json();
    if (json && json.value && typeof json.value === 'object') {
      _widgetState = _sanitizeWidgetLayout(json.value);
      try {
        localStorage.setItem(HOME_WIDGET_STORAGE_KEY, JSON.stringify(_widgetState));
      } catch (_) {}
      _renderWidgetLayout();
      if (_isHomeView) {
        const openIds = Object.keys(HOME_WIDGET_DEFS).filter(id => _widgetState[id]?.open);
        await Promise.allSettled(openIds.map(id => _loadWidgetData(id)));
      }
      if (!_isHomeView || !_widgetState.clock?.open) {
        stopClockWidget();
    _stopFootballPoll();
      }
    }
  } catch (_) {}
}

function _saveWidgetLayout(immediate = false) {
  try {
    localStorage.setItem(HOME_WIDGET_STORAGE_KEY, JSON.stringify(_widgetState));
  } catch (_) {}
  const persist = () => {
    fetch(`${API_BASE}/api/prefs/${HOME_WIDGET_PREF_KEY}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ value: _widgetState }),
    }).catch(() => {});
  };
  if (_widgetSaveTimer) clearTimeout(_widgetSaveTimer);
  if (immediate) {
    persist();
  } else {
    _widgetSaveTimer = setTimeout(persist, 260);
  }
}

function _getCanvasBounds() {
  const canvas = document.getElementById('home-canvas');
  const w = canvas ? Math.max(320, canvas.clientWidth) : Math.max(320, window.innerWidth - 60);
  return { width: w };
}

function _findNextSlot(id) {
  const def = HOME_WIDGET_DEFS[id];
  const { width: canvasW } = _getCanvasBounds();
  const gap = 14;
  const openRects = Object.keys(HOME_WIDGET_DEFS)
    .filter(k => k !== id && _widgetState[k]?.open)
    .map(k => _widgetState[k]);

  if (openRects.length === 0) {
    return { x: 16, y: 16 };
  }

  for (let y = 16; y < 2200; y += 36) {
    for (let x = 16; x <= Math.max(16, canvasW - def.defaultW - 12); x += 40) {
      const collides = openRects.some(r =>
        x < (r.x + r.width + gap) &&
        (x + def.defaultW + gap) > r.x &&
        y < (r.y + r.height + gap) &&
        (y + def.defaultH + gap) > r.y
      );
      if (!collides) return { x, y };
    }
  }
  return { x: 24 + (openRects.length % 4) * 24, y: 24 + openRects.length * 28 };
}

function _renderWidgetLayout() {
  const canvas = document.getElementById('home-canvas');
  const emptyEl = document.getElementById('home-canvas-empty');
  const isMobile = window.innerWidth <= 768;
  const { width: canvasW } = _getCanvasBounds();

  let openCount = 0;
  let maxBottom = 500;

  Object.keys(HOME_WIDGET_DEFS).forEach(id => {
    const def = HOME_WIDGET_DEFS[id];
    const st = _widgetState[id];
    const el = document.getElementById(def.elementId);
    const menuItem = document.querySelector(`.home-add-menu-item[data-widget-toggle="${id}"]`);
    if (menuItem) menuItem.setAttribute('aria-pressed', st.open ? 'true' : 'false');
    if (!el) return;

    if (st.open) {
      openCount++;
      el.hidden = false;
      el.classList.remove('is-closed');
      if (!isMobile) {
        const clampedW = Math.min(st.width, Math.max(def.minW, canvasW - 24));
        const maxX = Math.max(0, canvasW - clampedW - 8);
        const clampedX = Math.max(0, Math.min(st.x, maxX));
        const clampedY = Math.max(0, st.y);
        el.style.left = `${clampedX}px`;
        el.style.top = `${clampedY}px`;
        el.style.width = `${clampedW}px`;
        el.style.height = `${st.height}px`;
        el.style.zIndex = String(st.zIndex);
        maxBottom = Math.max(maxBottom, clampedY + st.height + 24);
      } else {
        el.style.left = '';
        el.style.top = '';
        el.style.width = '';
        el.style.height = '';
        el.style.zIndex = '';
      }
    } else {
      el.hidden = true;
      el.classList.add('is-closed');
    }
  });

  if (canvas) {
    canvas.classList.toggle('has-widgets', openCount > 0);
    if (!isMobile && openCount > 0) {
      canvas.style.minHeight = `${Math.max(520, maxBottom)}px`;
    } else {
      canvas.style.minHeight = '';
    }
  }
  if (emptyEl) {
    emptyEl.style.display = openCount === 0 ? 'flex' : 'none';
  }
  const activeCountEl = document.getElementById('home-wm-active-count');
  if (activeCountEl) {
    activeCountEl.textContent = `${openCount} aktif`;
  }
}

function focusHomeWidget(id) {
  if (!_widgetState[id]) return;
  _topWidgetZ += 1;
  _widgetState[id].zIndex = _topWidgetZ;
  const el = document.getElementById(HOME_WIDGET_DEFS[id].elementId);
  if (el && window.innerWidth > 768) {
    el.style.zIndex = String(_topWidgetZ);
  }
}

export function openHomeWidget(id) {
  const def = HOME_WIDGET_DEFS[id];
  if (!def) return;
  const st = _widgetState[id];
  const wasClosed = !st.open;
  if (wasClosed) {
    const pos = _findNextSlot(id);
    st.x = pos.x;
    st.y = pos.y;
    st.open = true;
  }
  _topWidgetZ += 1;
  st.zIndex = _topWidgetZ;
  _renderWidgetLayout();
  _saveWidgetLayout(true);
  if (wasClosed) {
    _loadWidgetData(id);
    if (id === 'football') _startFootballPoll();
  }
}

export function closeHomeWidget(id) {
  if (!_widgetState[id]) return;
  _widgetState[id].open = false;
  if (id === 'clock') stopClockWidget();
  if (id === 'football') _stopFootballPoll();
  _renderWidgetLayout();
  _saveWidgetLayout(true);
}

export function toggleHomeWidget(id) {
  if (!_widgetState[id]) return;
  if (_widgetState[id].open) {
    closeHomeWidget(id);
  } else {
    openHomeWidget(id);
  }
}

function _initWidgetInteractions() {
  const canvas = document.getElementById('home-canvas');
  if (!canvas || canvas._widgetsWired) return;
  canvas._widgetsWired = true;

  // Bring clicked widget to front
  canvas.addEventListener('pointerdown', (e) => {
    const widget = e.target.closest('.home-floating-widget');
    if (!widget) return;
    const id = widget.getAttribute('data-widget-id');
    if (id) focusHomeWidget(id);
  });

  // Drag handle (pointer)
  canvas.addEventListener('pointerdown', (e) => {
    if (window.innerWidth <= 768) return;
    if (e.button !== 0) return;
    if (e.target.closest('button, input, textarea, select, a')) return;
    const header = e.target.closest('.home-widget-header[data-widget-drag]');
    if (!header) return;

    const id = header.getAttribute('data-widget-drag');
    const st = _widgetState[id];
    const widget = document.getElementById(HOME_WIDGET_DEFS[id]?.elementId || '');
    if (!st || !widget) return;

    e.preventDefault();
    focusHomeWidget(id);
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = st.x;
    const origY = st.y;
    widget.classList.add('is-dragging');
    header.setPointerCapture?.(e.pointerId);

    const onMove = (mv) => {
      const { width: canvasW } = _getCanvasBounds();
      const maxX = Math.max(0, canvasW - st.width - 8);
      st.x = Math.max(0, Math.min(origX + (mv.clientX - startX), maxX));
      st.y = Math.max(0, origY + (mv.clientY - startY));
      widget.style.left = `${st.x}px`;
      widget.style.top = `${st.y}px`;
    };

    const onUp = () => {
      widget.classList.remove('is-dragging');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      _renderWidgetLayout();
      _saveWidgetLayout();
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });

  // Corner resize (pointer)
  canvas.addEventListener('pointerdown', (e) => {
    if (window.innerWidth <= 768) return;
    if (e.button !== 0) return;
    const handle = e.target.closest('.home-widget-resize[data-widget-resize]');
    if (!handle) return;

    const id = handle.getAttribute('data-widget-resize');
    const def = HOME_WIDGET_DEFS[id];
    const st = _widgetState[id];
    const widget = document.getElementById(def?.elementId || '');
    if (!def || !st || !widget) return;

    e.preventDefault();
    e.stopPropagation();
    focusHomeWidget(id);
    const startX = e.clientX;
    const startY = e.clientY;
    const origW = st.width;
    const origH = st.height;
    widget.classList.add('is-resizing');
    handle.setPointerCapture?.(e.pointerId);

    const onMove = (mv) => {
      const { width: canvasW } = _getCanvasBounds();
      const maxW = Math.max(def.minW, canvasW - st.x - 8);
      st.width = Math.max(def.minW, Math.min(origW + (mv.clientX - startX), maxW));
      st.height = Math.max(def.minH, origH + (mv.clientY - startY));
      widget.style.width = `${st.width}px`;
      widget.style.height = `${st.height}px`;
    };

    const onUp = () => {
      widget.classList.remove('is-resizing');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      _renderWidgetLayout();
      _saveWidgetLayout();
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });

  // Keyboard nudge on focused header handle (accessibility)
  canvas.addEventListener('keydown', (e) => {
    if (window.innerWidth <= 768) return;
    if (e.target.closest('button, input, textarea, select, a')) return;
    const header = e.target.closest('.home-widget-header[data-widget-drag]');
    if (!header) return;
    const id = header.getAttribute('data-widget-drag');
    const st = _widgetState[id];
    if (!st) return;

    const step = e.shiftKey ? 32 : 12;
    let moved = true;
    if (e.key === 'ArrowLeft') st.x = Math.max(0, st.x - step);
    else if (e.key === 'ArrowRight') st.x += step;
    else if (e.key === 'ArrowUp') st.y = Math.max(0, st.y - step);
    else if (e.key === 'ArrowDown') st.y += step;
    else moved = false;

    if (moved) {
      e.preventDefault();
      _renderWidgetLayout();
      _saveWidgetLayout();
    }
  });

  window.addEventListener('resize', () => {
    if (_isHomeView) _renderWidgetLayout();
  });
}

/**
 * Initialize Home Module listeners
 */
export function initHome() {
  _loadLocalWidgetLayout();
  _initWidgetInteractions();
  _renderWidgetLayout();
  _syncWidgetLayoutFromServer();

  const homeBtn = document.getElementById('sidebar-home-btn');
  if (homeBtn) {
    homeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      showHome();
    });
  }

  const railHome = document.getElementById('rail-home');
  if (railHome) {
    railHome.addEventListener('click', (e) => {
      e.preventDefault();
      showHome();
    });
  }

  // Dropdown + Add di kanan atas & tombol tutup per widget
  const addWrap = document.getElementById('home-add-widget-wrap');
  const addBtn = document.getElementById('home-add-widget-btn');
  const closeAddMenu = () => {
    addWrap?.classList.remove('open');
    addBtn?.setAttribute('aria-expanded', 'false');
  };

  if (addBtn && addWrap) {
    addBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const willOpen = !addWrap.classList.contains('open');
      addWrap.classList.toggle('open', willOpen);
      addBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    });

    document.addEventListener('click', (e) => {
      if (addWrap.classList.contains('open') && !addWrap.contains(e.target)) {
        closeAddMenu();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && addWrap.classList.contains('open')) {
        closeAddMenu();
        addBtn.focus();
      }
    });
  }

  document.querySelectorAll('.home-add-menu-item[data-widget-toggle]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-widget-toggle');
      if (id) toggleHomeWidget(id);
    });
  });

  document.getElementById('home-wm-close-all')?.addEventListener('click', () => {
    Object.keys(HOME_WIDGET_DEFS).forEach(id => {
      if (_widgetState[id]) _widgetState[id].open = false;
    });
    stopClockWidget();
    _stopFootballPoll();
    _renderWidgetLayout();
    _saveWidgetLayout(true);
  });

  let _lastRandomSig = '';
  let _randomClickCount = 0;

  function _applyRandomGridLayout() {
    const openIds = Object.keys(HOME_WIDGET_DEFS).filter(id => _widgetState[id]?.open);
    if (!openIds.length) return;

    const { width: canvasW } = _getCanvasBounds();
    const pad = 16;
    const gap = 12;
    const usableW = Math.max(320, canvasW - pad * 2);

    // Build valid column counts where every single cell meets widget minW (>= 200px)
    const maxFitCols = Math.max(2, Math.min(5, Math.floor((usableW + gap) / (204 + gap))));
    const minFitCols = Math.max(2, Math.min(maxFitCols, maxFitCols >= 4 ? 3 : 2));
    const colChoices = [];
    for (let c = minFitCols; c <= maxFitCols; c++) colChoices.push(c);

    // Span pool varies grid proportions sharply on every click
    const buildLayout = (attempt) => {
      const cols = colChoices[(_randomClickCount + attempt) % colChoices.length];
      const unitW = (usableW - gap * (cols - 1)) / cols;
      const rowUnitPool = [196, 212, 224];
      const unitH = rowUnitPool[(_randomClickCount + attempt) % rowUnitPool.length];

      // Fisher-Yates shuffle
      const ids = [...openIds];
      for (let i = ids.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [ids[i], ids[j]] = [ids[j], ids[i]];
      }

      const occ = [];
      const ensureRow = (r) => {
        while (occ.length <= r) occ.push(new Array(cols).fill(false));
      };
      const canFit = (r, c, cw, rh) => {
        if (c + cw > cols) return false;
        for (let rr = r; rr < r + rh; rr++) {
          ensureRow(rr);
          for (let cc = c; cc < c + cw; cc++) {
            if (occ[rr][cc]) return false;
          }
        }
        return true;
      };
      const mark = (r, c, cw, rh, val) => {
        for (let rr = r; rr < r + rh; rr++) {
          ensureRow(rr);
          for (let cc = c; cc < c + cw; cc++) occ[rr][cc] = val;
        }
      };

      const styleMode = (_randomClickCount + attempt) % 3;
      const placed = [];

      ids.forEach((id, idx) => {
        // Choose varied candidate spans [colSpan, rowSpan]
        let candidates;
        if (styleMode === 0) {
          // Balanced bento: mix of hero 2x2, wide 2x1, tall 1x2, square 1x1
          candidates = idx === 0 && ids.length >= 3 && cols >= 3
            ? [[2, 2], [2, 1], [1, 2], [1, 1]]
            : Math.random() < 0.34 ? [[2, 1], [1, 1]]
            : Math.random() < 0.56 ? [[1, 2], [1, 1]]
            : [[1, 1]];
        } else if (styleMode === 1) {
          // Wide-strip magazine grid
          candidates = Math.random() < 0.45 && cols >= 3
            ? [[Math.min(3, cols - 1), 1], [2, 1], [1, 1]]
            : Math.random() < 0.35
            ? [[2, 1], [1, 1]]
            : [[1, 1]];
        } else {
          // Compact mosaic with random tall/large accents
          candidates = idx < 2 && Math.random() < 0.65
            ? [[1, 2], [2, 2], [2, 1], [1, 1]]
            : Math.random() < 0.28
            ? [[2, 1], [1, 1]]
            : [[1, 1]];
        }

        // Clamp candidates to column count
        candidates = candidates.map(([cw, rh]) => [Math.min(cw, cols), rh]);

        let found = null;
        for (const [cw, rh] of candidates) {
          for (let r = 0; r < 60 && !found; r++) {
            for (let c = 0; c <= cols - cw; c++) {
              if (canFit(r, c, cw, rh)) {
                found = { id, r, c, cw, rh };
                break;
              }
            }
          }
          if (found) break;
        }
        if (!found) {
          found = { id, r: occ.length, c: 0, cw: 1, rh: 1 };
        }
        mark(found.r, found.c, found.cw, found.rh, true);
        placed.push(found);
      });

      // Precision right-edge fill pass: expand trailing widgets horizontally into empty cells
      let expanded = true;
      while (expanded) {
        expanded = false;
        for (const p of placed) {
          if (p.c + p.cw < cols && canFit(p.r, p.c + p.cw, 1, p.rh)) {
            mark(p.r, p.c + p.cw, 1, p.rh, true);
            p.cw += 1;
            expanded = true;
          }
        }
      }

      const sig = `${cols}:${unitH}:` + placed
        .map(p => `${p.id}@${p.c},${p.r}:${p.cw}x${p.rh}`)
        .sort()
        .join('|');
      return { placed, unitW, unitH, sig };
    };

    let best = buildLayout(0);
    for (let a = 1; a <= 4 && openIds.length >= 2; a++) {
      if (best.sig !== _lastRandomSig) break;
      best = buildLayout(a);
    }

    _lastRandomSig = best.sig;
    _randomClickCount += 1;

    best.placed.forEach((p, idx) => {
      const def = HOME_WIDGET_DEFS[p.id];
      const st = _widgetState[p.id];
      if (!def || !st) return;
      st.x = Math.round(pad + p.c * (best.unitW + gap));
      st.y = Math.round(pad + p.r * (best.unitH + gap));
      st.width = Math.max(def.minW, Math.round(p.cw * best.unitW + (p.cw - 1) * gap));
      st.height = Math.max(def.minH, Math.round(p.rh * best.unitH + (p.rh - 1) * gap));
      st.zIndex = 20 + idx;
    });

    _renderWidgetLayout();
    _saveWidgetLayout(true);
  }

  document.getElementById('home-wm-apply-layout')?.addEventListener('click', () => {
    _applyRandomGridLayout();
  });

  document.getElementById('home-wm-reset-pos')?.addEventListener('click', () => {
    const openIds = Object.keys(HOME_WIDGET_DEFS).filter(id => _widgetState[id]?.open);
    openIds.forEach(id => {
      const def = HOME_WIDGET_DEFS[id];
      _widgetState[id].x = 0;
      _widgetState[id].y = 0;
      _widgetState[id].width = def.defaultW;
      _widgetState[id].height = def.defaultH;
      _widgetState[id].open = false;
    });
    openIds.forEach(id => {
      const pos = _findNextSlot(id);
      _widgetState[id].x = pos.x;
      _widgetState[id].y = pos.y;
      _widgetState[id].open = true;
    });
    _renderWidgetLayout();
    _saveWidgetLayout(true);
  });

  document.querySelectorAll('[data-widget-close]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const id = btn.getAttribute('data-widget-close');
      if (id) closeHomeWidget(id);
    });
  });

  // OWS text berfungsi sebagai tombol ke Home & refresh dashboard
  const greetingBtn = document.getElementById('home-greeting-btn') || document.getElementById('home-greeting-text');
  if (greetingBtn) {
    const triggerRefresh = async () => {
      greetingBtn.classList.add('refreshing');
      try {
        await refreshDashboard();
      } finally {
        setTimeout(() => greetingBtn.classList.remove('refreshing'), 600);
      }
    };
    greetingBtn.addEventListener('click', (e) => {
      e?.preventDefault?.();
      showHome();
      triggerRefresh();
    });
    greetingBtn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        showHome();
        triggerRefresh();
      }
    });
  }

  // Widget header action links
  document.getElementById('home-view-all-docs')?.addEventListener('click', (e) => {
    e?.preventDefault?.();
    e?.stopPropagation?.();
    _openDocumentLibrary();
  });
  document.getElementById('home-view-all-emails')?.addEventListener('click', () => {
    document.getElementById('rail-email')?.click();
  });
  document.getElementById('home-view-all-notes')?.addEventListener('click', () => {
    document.getElementById('rail-notes')?.click();
  });
  document.getElementById('home-view-all-events')?.addEventListener('click', () => {
    document.getElementById('rail-calendar')?.click();
  });
  document.getElementById('home-view-all-links')?.addEventListener('click', () => {
    const opener = document.getElementById('rail-links') || document.getElementById('tool-links-btn');
    if (opener) opener.click();
  });

  // Per-widget Refresh & interactive controls
  const homeDocsAddBtn = document.getElementById('home-docs-add');
  homeDocsAddBtn?.addEventListener('click', async () => {
    if (homeDocsAddBtn.disabled) return;
    homeDocsAddBtn.disabled = true;
    try {
      hideHome();
      if (window.documentModule && typeof window.documentModule.newDocument === 'function') {
        await window.documentModule.newDocument();
      } else {
        const docMod = await import('/static/js/document.js').catch(() => null);
        if (docMod && typeof docMod.newDocument === 'function') {
          await docMod.newDocument();
        }
      }
    } catch (err) {
      console.error('[Home] Failed to create new document:', err);
    } finally {
      homeDocsAddBtn.disabled = false;
    }
  });
  document.getElementById('home-docs-refresh')?.addEventListener('click', () => _loadRecentDocuments());
  document.getElementById('home-notes-refresh')?.addEventListener('click', () => _loadPinnedNotes());
  document.getElementById('home-events-refresh')?.addEventListener('click', () => _loadTodayEvents());
  document.getElementById('home-emails-refresh')?.addEventListener('click', () => _loadRecentEmails());

  document.getElementById('home-doc-filter')?.addEventListener('input', (e) => {
    _docFilterQuery = e.target.value || '';
    _renderDocumentsList(_cachedDocs);
  });

  const unreadToggleBtn = document.getElementById('home-email-unread-toggle');
  if (unreadToggleBtn) {
    unreadToggleBtn.addEventListener('click', () => {
      _emailUnreadOnly = !_emailUnreadOnly;
      unreadToggleBtn.setAttribute('aria-pressed', _emailUnreadOnly ? 'true' : 'false');
      _loadRecentEmails();
    });
  }

  // Inline Quick Add: Catatan
  const noteQuickToggle = document.getElementById('home-note-quick-toggle');
  const noteQuickForm = document.getElementById('home-note-quick-form');
  if (noteQuickToggle && noteQuickForm) {
    noteQuickToggle.addEventListener('click', () => {
      const show = noteQuickForm.style.display === 'none';
      noteQuickForm.style.display = show ? 'flex' : 'none';
      if (show) document.getElementById('home-note-quick-title')?.focus();
    });
    noteQuickForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const titleEl = document.getElementById('home-note-quick-title');
      const contentEl = document.getElementById('home-note-quick-content');
      const title = (titleEl?.value || '').trim();
      const content = (contentEl?.value || '').trim();
      if (!title && !content) return;
      const res = await fetch(`${API_BASE}/api/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ title: title || 'Catatan Cepat', content, pinned: true }),
      }).catch(() => null);
      if (res && res.ok) {
        if (titleEl) titleEl.value = '';
        if (contentEl) contentEl.value = '';
        noteQuickForm.style.display = 'none';
        await _loadPinnedNotes();
      }
    });
  }

  // Inline Quick Add: Event
  const eventQuickToggle = document.getElementById('home-event-quick-toggle');
  const eventQuickForm = document.getElementById('home-event-quick-form');
  if (eventQuickToggle && eventQuickForm) {
    eventQuickToggle.addEventListener('click', () => {
      const show = eventQuickForm.style.display === 'none';
      eventQuickForm.style.display = show ? 'flex' : 'none';
      if (show) {
        const startInput = document.getElementById('home-event-quick-start');
        if (startInput && !startInput.value) {
          const now = new Date();
          now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
          startInput.value = now.toISOString().slice(0, 16);
        }
        document.getElementById('home-event-quick-summary')?.focus();
      }
    });
    eventQuickForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const sumEl = document.getElementById('home-event-quick-summary');
      const startEl = document.getElementById('home-event-quick-start');
      const summary = (sumEl?.value || '').trim();
      const dtstart = (startEl?.value || '').trim();
      if (!summary || !dtstart) return;
      const res = await fetch(`${API_BASE}/api/calendar/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ summary, dtstart, all_day: false }),
      }).catch(() => null);
      if (res && res.ok) {
        if (sumEl) sumEl.value = '';
        eventQuickForm.style.display = 'none';
        await _loadTodayEvents();
      }
    });
  }

  // Listener ketika link di Quick Links manager diubah/disimpan
  window.addEventListener('odysseus:links-updated', () => {
    if (_isHomeView && _widgetState.links?.open) {
      _loadPinnedLinks();
    }
  });

  // Translate, Scratchpad Note & Indonesian News widget listeners
  _initHomeTranslateWidget();
  _initHomeNotepadWidget();
  _initHomeBeritaWidget();
  _initHomeCountdownWidget();
  _initHomeHabitsWidget();
  _initHomeFootballWidget();

  // Music Player widget listeners
  const _openMusicTool = () => document.getElementById('rail-music')?.click();
  document.getElementById('home-open-music-tool')?.addEventListener('click', _openMusicTool);
  document.getElementById('home-vinyl-disc')?.addEventListener('click', _openMusicTool);
  document.getElementById('home-music-cover')?.addEventListener('click', _openMusicTool);
  document.getElementById('home-music-title')?.addEventListener('click', _openMusicTool);
  document.getElementById('home-music-play')?.addEventListener('click', () => {
    if (window.musicModule && typeof window.musicModule.togglePlayPause === 'function') {
      window.musicModule.togglePlayPause();
    } else {
      document.getElementById('rail-music')?.click();
    }
  });
  document.getElementById('home-music-prev')?.addEventListener('click', () => {
    if (window.musicModule && typeof window.musicModule.playPrevious === 'function') {
      window.musicModule.playPrevious();
    }
  });
  document.getElementById('home-music-next')?.addEventListener('click', () => {
    if (window.musicModule && typeof window.musicModule.playNext === 'function') {
      window.musicModule.playNext();
    }
  });

  window.addEventListener('odysseus:music-state', (e) => {
    _syncMusicPlayer(e.detail);
  });

  window.addEventListener('odysseus:music-lyrics', (e) => {
    _renderHomeLyrics(e.detail);
  });

  // Stock monitoring listeners
  const stockForm = document.getElementById('home-stock-form');
  if (stockForm) {
    stockForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const inputEl = document.getElementById('home-stock-code-input');
      if (inputEl) _handleAddStock(inputEl.value);
    });
  }

  const stockRefreshBtn = document.getElementById('home-stock-refresh');
  if (stockRefreshBtn) {
    stockRefreshBtn.addEventListener('click', async () => {
      stockRefreshBtn.classList.add('refreshing');
      const listContainer = document.getElementById('home-stock-list');
      if (listContainer) listContainer.innerHTML = '<div class="home-loading-spinner"></div>';
      try {
        await _loadStocks(true);
      } finally {
        stockRefreshBtn.classList.remove('refreshing');
      }
    });
  }

  const stockList = document.getElementById('home-stock-list');
  if (stockList) {
    stockList.addEventListener('click', (e) => {
      const removeBtn = e.target.closest('.home-stock-remove-btn');
      if (removeBtn) {
        e.preventDefault();
        e.stopPropagation();
        const code = removeBtn.getAttribute('data-code');
        if (code) _handleRemoveStock(code);
      }
    });
  }

  // Setup clock & date widget
  _setupClockAndPrayerWidget();
  initClockWidget();
  if (_widgetState.clock?.open) startClockWidget();

  // Default to Home dashboard if no session hash in URL
  if (!window.location.hash || window.location.hash === '#' || window.location.hash === '#home') {
    showHome();
  }
}

// ---------------------------------------------------------------------------
// Home Translate Widget
// ---------------------------------------------------------------------------
const HOME_TRANSLATE_LANG_KEY = 'odysseus_translate_langs';
let _homeTranslateBusy = false;

function _syncHomeTranslatePrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(HOME_TRANSLATE_LANG_KEY) || '{}');
    const srcEl = document.getElementById('home-translate-src-lang');
    const tgtEl = document.getElementById('home-translate-tgt-lang');
    if (srcEl && raw.source) srcEl.value = raw.source;
    if (tgtEl && raw.target) tgtEl.value = raw.target;
  } catch (_) {}
}

function _saveHomeTranslatePrefs() {
  try {
    const prev = JSON.parse(localStorage.getItem(HOME_TRANSLATE_LANG_KEY) || '{}');
    const srcEl = document.getElementById('home-translate-src-lang');
    const tgtEl = document.getElementById('home-translate-tgt-lang');
    localStorage.setItem(HOME_TRANSLATE_LANG_KEY, JSON.stringify({
      ...prev,
      source: srcEl?.value || 'Auto',
      target: tgtEl?.value || 'Indonesian',
    }));
  } catch (_) {}
}

async function _getTranslateMod() {
  if (window.translateModule && typeof window.translateModule.runTranslateRequest === 'function') {
    return window.translateModule;
  }
  return import('./translate.js');
}

function _initHomeTranslateWidget() {
  const widget = document.getElementById('home-widget-translate');
  if (!widget || widget._wired) return;
  widget._wired = true;

  _syncHomeTranslatePrefs();

  const srcLang = document.getElementById('home-translate-src-lang');
  const tgtLang = document.getElementById('home-translate-tgt-lang');
  const srcText = document.getElementById('home-translate-src');
  const tgtText = document.getElementById('home-translate-tgt');
  const submitBtn = document.getElementById('home-translate-submit');
  const swapBtn = document.getElementById('home-translate-swap');
  const clearBtn = document.getElementById('home-translate-clear');
  const copyBtn = document.getElementById('home-translate-copy');
  const openBtn = document.getElementById('home-open-translate-tool');
  const detectedEl = document.getElementById('home-translate-detected');
  const translitEl = document.getElementById('home-translate-translit');

  srcLang?.addEventListener('change', _saveHomeTranslatePrefs);
  tgtLang?.addEventListener('change', _saveHomeTranslatePrefs);

  const runTranslate = async () => {
    if (_homeTranslateBusy) return;
    const text = (srcText?.value || '').trim();
    if (!text) {
      if (tgtText) tgtText.value = 'Ketik teks terlebih dahulu.';
      return;
    }
    _homeTranslateBusy = true;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.classList.add('is-busy');
    }
    if (tgtText) tgtText.value = '';
    if (detectedEl) detectedEl.hidden = true;
    if (translitEl) {
      translitEl.hidden = true;
      translitEl.textContent = '';
    }
    try {
      const mod = await _getTranslateMod();
      await mod.runTranslateRequest({
        text,
        sourceLang: srcLang?.value || 'Auto',
        targetLang: tgtLang?.value || 'Indonesian',
        onDelta: (delta) => {
          if (tgtText) {
            tgtText.value += delta;
            tgtText.scrollTop = tgtText.scrollHeight;
          }
        },
        onMeta: ({ detectedLang, translit }) => {
          if (detectedEl && detectedLang && (srcLang?.value === 'Auto')) {
            detectedEl.textContent = mod.formatDetectedLang ? mod.formatDetectedLang(detectedLang) : detectedLang.toUpperCase();
            detectedEl.hidden = false;
          }
          if (translitEl && translit) {
            translitEl.textContent = translit;
            translitEl.hidden = false;
          }
        },
      });
    } catch (err) {
      if (tgtText) tgtText.value = `Gagal: ${err?.message || 'Error'}`;
    } finally {
      _homeTranslateBusy = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.classList.remove('is-busy');
      }
    }
  };

  submitBtn?.addEventListener('click', runTranslate);
  srcText?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      runTranslate();
    }
  });
  srcText?.addEventListener('input', (e) => {
    if (!e.target.value.trim()) {
      if (tgtText) tgtText.value = '';
      if (detectedEl) detectedEl.hidden = true;
      if (translitEl) translitEl.hidden = true;
    }
  });

  swapBtn?.addEventListener('click', () => {
    if (!srcLang || !tgtLang) return;
    const prevSrc = srcLang.value;
    const prevTgt = tgtLang.value;
    srcLang.value = prevTgt;
    tgtLang.value = prevSrc === 'Auto' ? 'Indonesian' : prevSrc;
    const oldSrcVal = srcText?.value || '';
    const oldTgtVal = tgtText?.value || '';
    if (srcText) srcText.value = oldTgtVal;
    if (tgtText) tgtText.value = oldSrcVal;
    if (detectedEl) detectedEl.hidden = true;
    if (translitEl) translitEl.hidden = true;
    _saveHomeTranslatePrefs();
  });

  clearBtn?.addEventListener('click', () => {
    if (srcText) srcText.value = '';
    if (tgtText) tgtText.value = '';
    if (detectedEl) detectedEl.hidden = true;
    if (translitEl) translitEl.hidden = true;
    srcText?.focus();
  });

  copyBtn?.addEventListener('click', () => {
    const val = tgtText?.value || '';
    if (!val) return;
    navigator.clipboard.writeText(val).then(() => {
      window.uiModule?.showToast?.('Hasil terjemahan disalin');
    }).catch(() => {});
  });

  openBtn?.addEventListener('click', async () => {
    const mod = await _getTranslateMod();
    mod?.openPanel?.({
      sourceLang: srcLang?.value || 'Auto',
      targetLang: tgtLang?.value || 'Indonesian',
      text: srcText?.value || '',
      translatedText: tgtText?.value || '',
    });
  });
}

// ---------------------------------------------------------------------------
// Home Scratchpad Note Widget (ketik / paste cepat & auto-save)
// ---------------------------------------------------------------------------
const HOME_NOTEPAD_STORAGE_KEY = 'odysseus_home_notepad_v1';
const HOME_NOTEPAD_PREF_KEY = 'odysseus-home-notepad';
let _notepadSaveTimer = null;
let _notepadDirty = false;

function _updateNotepadStats(val, statusText = null) {
  const statsEl = document.getElementById('home-notepad-stats');
  const statusEl = document.getElementById('home-notepad-status');
  const text = String(val || '');
  const trimmed = text.trim();
  const words = trimmed ? trimmed.split(/\s+/).length : 0;
  if (statsEl) statsEl.textContent = `${words} kata · ${text.length} kar`;
  if (statusEl && statusText !== null) statusEl.textContent = statusText;
}

function _saveHomeNotepad(val) {
  _notepadDirty = true;
  const text = String(val || '');
  try {
    localStorage.setItem(HOME_NOTEPAD_STORAGE_KEY, text);
  } catch (_) {}
  _updateNotepadStats(text, 'Menyimpan...');
  if (_notepadSaveTimer) clearTimeout(_notepadSaveTimer);
  _notepadSaveTimer = setTimeout(() => {
    fetch(`${API_BASE}/api/prefs/${HOME_NOTEPAD_PREF_KEY}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ value: text }),
    })
      .then((res) => {
        _notepadDirty = false;
        _updateNotepadStats(text, res.ok ? 'Tersimpan' : '');
      })
      .catch(() => {
        _updateNotepadStats(text, 'Lokal');
      });
  }, 450);
}

async function _syncHomeNotepad() {
  const ta = document.getElementById('home-notepad-textarea');
  if (!ta) return;
  try {
    const localVal = localStorage.getItem(HOME_NOTEPAD_STORAGE_KEY);
    if (localVal !== null && !_notepadDirty && !ta.value) {
      ta.value = localVal;
      _updateNotepadStats(localVal, '');
    }
  } catch (_) {}
  try {
    const res = await fetch(`${API_BASE}/api/prefs/${HOME_NOTEPAD_PREF_KEY}`, { credentials: 'same-origin' });
    if (!res.ok) return;
    const json = await res.json();
    if (!_notepadDirty && typeof json?.value === 'string') {
      ta.value = json.value;
      try { localStorage.setItem(HOME_NOTEPAD_STORAGE_KEY, json.value); } catch (_) {}
      _updateNotepadStats(json.value, '');
    }
  } catch (_) {}
}

function _initHomeNotepadWidget() {
  const widget = document.getElementById('home-widget-notepad');
  const ta = document.getElementById('home-notepad-textarea');
  if (!widget || !ta || widget._wired) return;
  widget._wired = true;

  try {
    const cached = localStorage.getItem(HOME_NOTEPAD_STORAGE_KEY);
    if (cached !== null) {
      ta.value = cached;
      _updateNotepadStats(cached, '');
    }
  } catch (_) {}

  ta.addEventListener('input', () => _saveHomeNotepad(ta.value));

  document.getElementById('home-notepad-copy')?.addEventListener('click', () => {
    if (!ta.value) return;
    navigator.clipboard.writeText(ta.value).then(() => {
      window.uiModule?.showToast?.('Catatan disalin');
    }).catch(() => {});
  });

  document.getElementById('home-notepad-clear')?.addEventListener('click', () => {
    ta.value = '';
    _saveHomeNotepad('');
    ta.focus();
  });

  _syncHomeNotepad();
}

// ---------------------------------------------------------------------------
// Home Indonesian Latest News Widget (#home-widget-berita)
// ---------------------------------------------------------------------------
let _beritaCategory = 'indonesia';

function _formatRelativeNewsTime(pubDateStr) {
  if (!pubDateStr) return '';
  try {
    const dt = new Date(pubDateStr);
    if (isNaN(dt.getTime())) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - dt.getTime()) / 1000));
    if (diffSec < 60) return 'Baru saja';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m`;
    const diffHour = Math.floor(diffMin / 60);
    if (diffHour < 24) return `${diffHour}j`;
    const diffDay = Math.floor(diffHour / 24);
    return `${diffDay}h`;
  } catch (_) {
    return '';
  }
}

async function _loadBeritaIndonesia(forceRefresh = false) {
  const listEl = document.getElementById('home-berita-list');
  if (!listEl) return;

  listEl.innerHTML = '<div class="home-loading-spinner"></div>';
  try {
    const url = `${API_BASE}/api/news?category=${encodeURIComponent(_beritaCategory)}&limit=18&refresh=${forceRefresh ? 'true' : 'false'}`;
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const items = Array.isArray(data?.items) ? data.items : (Array.isArray(data?.news) ? data.news : []);

    if (items.length === 0) {
      listEl.innerHTML = `
        <div class="home-empty-state" style="padding:18px 12px;">
          <div class="home-empty-title">Belum ada berita</div>
          <div class="home-empty-desc">Coba tekan refresh untuk memuat berita Indonesia terbaru.</div>
        </div>
      `;
      return;
    }

    listEl.innerHTML = items.map(it => {
      const title = _escapeHtml(it.title || '');
      const link = _escapeHtml(it.link || '#');
      const source = _escapeHtml(it.source || 'Berita ID');
      const relTime = _escapeHtml(_formatRelativeNewsTime(it.pubDate));
      const snippet = _escapeHtml(it.snippet || '');
      const thumb = it.thumbnail ? _escapeHtml(it.thumbnail) : '';

      return `
        <a href="${link}" target="_blank" rel="noopener noreferrer" class="home-berita-item">
          <div class="home-berita-item-main">
            <div class="home-berita-item-meta">
              <span class="home-berita-source">${source}</span>
              ${relTime ? `<span>·</span><span class="home-berita-time">${relTime}</span>` : ''}
            </div>
            <div class="home-berita-title">${title}</div>
            ${snippet ? `<div class="home-berita-snippet">${snippet}</div>` : ''}
          </div>
          ${thumb ? `<img src="${thumb}" alt="" class="home-berita-thumb" loading="lazy" onerror="this.style.display='none'">` : ''}
        </a>
      `;
    }).join('');
  } catch (err) {
    listEl.innerHTML = `
      <div class="home-empty-state" style="padding:18px 12px;">
        <div class="home-empty-title">Gagal memuat berita</div>
        <div class="home-empty-desc">${_escapeHtml(err?.message || 'Koneksi gagal')}</div>
      </div>
    `;
  }
}

function _initHomeBeritaWidget() {
  const widget = document.getElementById('home-widget-berita');
  if (!widget || widget._wired) return;
  widget._wired = true;

  widget.querySelectorAll('.home-berita-cat-btn[data-berita-cat]').forEach(btn => {
    btn.addEventListener('click', () => {
      const cat = btn.getAttribute('data-berita-cat');
      if (!cat || cat === _beritaCategory) return;
      _beritaCategory = cat;
      widget.querySelectorAll('.home-berita-cat-btn').forEach(b => {
        const active = b.getAttribute('data-berita-cat') === cat;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      _loadBeritaIndonesia(false);
    });
  });

  document.getElementById('home-berita-refresh')?.addEventListener('click', () => {
    _loadBeritaIndonesia(true);
  });
}

// ---------------------------------------------------------------------------
// 12. Home Countdown Widget (#home-widget-countdown)
// ---------------------------------------------------------------------------
const HOME_COUNTDOWN_KEY = 'odysseus-home-countdown';
let _countdownItems = [];

function _loadLocalCountdown() {
  try {
    const raw = localStorage.getItem(HOME_COUNTDOWN_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function _saveCountdown() {
  try { localStorage.setItem(HOME_COUNTDOWN_KEY, JSON.stringify(_countdownItems)); } catch (_) {}
  fetch(`${API_BASE}/api/prefs/${HOME_COUNTDOWN_KEY}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ value: _countdownItems }),
  }).catch(() => {});
}

function _daysDiffFromToday(dateStr) {
  if (!dateStr) return 0;
  const [y, m, d] = String(dateStr).split('-').map(Number);
  if (!y || !m || !d) return 0;
  const target = new Date(y, m - 1, d);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target - today) / 86400000);
}

function _formatCountdownBadge(diff) {
  if (diff === 0) return { label: 'Hari ini', cls: 'is-today' };
  if (diff > 0) return { label: `H-${diff}`, cls: '' };
  return { label: `+${Math.abs(diff)} hr`, cls: 'is-past' };
}

function _formatShortDateId(dateStr) {
  const [y, m, d] = String(dateStr || '').split('-').map(Number);
  if (!y || !m || !d) return dateStr || '';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  return `${d} ${months[m - 1]} ${y}`;
}

function _renderCountdown() {
  const heroEl = document.getElementById('home-cd-hero');
  const listEl = document.getElementById('home-cd-list');
  if (!listEl || !heroEl) return;

  const sorted = [..._countdownItems].map(item => ({
    ...item,
    diff: _daysDiffFromToday(item.date),
  })).sort((a, b) => {
    const aPast = a.diff < 0 ? 1 : 0;
    const bPast = b.diff < 0 ? 1 : 0;
    if (aPast !== bPast) return aPast - bPast;
    return Math.abs(a.diff) - Math.abs(b.diff);
  });

  if (sorted.length === 0) {
    heroEl.classList.add('hidden');
    heroEl.innerHTML = '';
    listEl.innerHTML = `
      <div class="home-empty-state" style="padding:16px 10px;">
        <div class="home-empty-title">Belum ada target</div>
        <div class="home-empty-desc">Tekan + untuk menambah deadline atau hari penting.</div>
      </div>
    `;
    return;
  }

  const top = sorted[0];
  const topBadge = _formatCountdownBadge(top.diff);
  heroEl.classList.remove('hidden');
  heroEl.innerHTML = `
    <div class="home-cd-hero-num ${topBadge.cls}">${_escapeHtml(topBadge.label)}</div>
    <div class="home-cd-hero-meta">
      <div class="home-cd-hero-title">${_escapeHtml(top.title)}</div>
      <div class="home-cd-hero-date">${_escapeHtml(_formatShortDateId(top.date))}</div>
    </div>
  `;

  listEl.innerHTML = sorted.map(it => {
    const badge = _formatCountdownBadge(it.diff);
    return `
      <div class="home-cd-item" data-cd-id="${_escapeHtml(it.id)}">
        <div class="home-cd-item-main">
          <div class="home-cd-item-title">${_escapeHtml(it.title)}</div>
          <div class="home-cd-item-date">${_escapeHtml(_formatShortDateId(it.date))}</div>
        </div>
        <span class="home-cd-pill ${badge.cls}">${_escapeHtml(badge.label)}</span>
        <button type="button" class="home-mini-del" data-cd-del="${_escapeHtml(it.id)}" title="Hapus" aria-label="Hapus ${_escapeHtml(it.title)}">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
    `;
  }).join('');
}

async function _loadHomeCountdown() {
  _countdownItems = _loadLocalCountdown();
  _renderCountdown();
  try {
    const res = await fetch(`${API_BASE}/api/prefs/${HOME_COUNTDOWN_KEY}`, { credentials: 'same-origin' });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data?.value)) {
        _countdownItems = data.value;
        try { localStorage.setItem(HOME_COUNTDOWN_KEY, JSON.stringify(_countdownItems)); } catch (_) {}
        _renderCountdown();
      }
    }
  } catch (_) {}
}

function _initHomeCountdownWidget() {
  const widget = document.getElementById('home-widget-countdown');
  if (!widget || widget._wired) return;
  widget._wired = true;

  const form = document.getElementById('home-cd-form');
  const titleEl = document.getElementById('home-cd-title');
  const dateEl = document.getElementById('home-cd-date');
  document.getElementById('home-countdown-add-toggle')?.addEventListener('click', () => {
    if (!form) return;
    const isHidden = form.classList.toggle('hidden');
    if (!isHidden) {
      if (dateEl && !dateEl.value) {
        const d = new Date();
        d.setDate(d.getDate() + 7);
        dateEl.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      }
      titleEl?.focus();
    }
  });

  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    const title = (titleEl?.value || '').trim();
    const date = (dateEl?.value || '').trim();
    if (!title || !date) return;
    _countdownItems.push({
      id: `cd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      title,
      date,
    });
    if (titleEl) titleEl.value = '';
    form.classList.add('hidden');
    _saveCountdown();
    _renderCountdown();
  });

  document.getElementById('home-cd-list')?.addEventListener('click', (e) => {
    const delBtn = e.target.closest('[data-cd-del]');
    if (!delBtn) return;
    const id = delBtn.getAttribute('data-cd-del');
    _countdownItems = _countdownItems.filter(it => it.id !== id);
    _saveCountdown();
    _renderCountdown();
  });
}

// ---------------------------------------------------------------------------
// 13. Home Habit Tracker Mini Widget (#home-widget-habits)
// ---------------------------------------------------------------------------
const HOME_HABITS_KEY = 'odysseus-home-habits';
let _habitItems = [];

function _isoDay(offset = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function _loadLocalHabits() {
  try {
    const raw = localStorage.getItem(HOME_HABITS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function _saveHabits() {
  try { localStorage.setItem(HOME_HABITS_KEY, JSON.stringify(_habitItems)); } catch (_) {}
  fetch(`${API_BASE}/api/prefs/${HOME_HABITS_KEY}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ value: _habitItems }),
  }).catch(() => {});
}

function _calcStreak(daysMap) {
  if (!daysMap || typeof daysMap !== 'object') return 0;
  let streak = 0;
  let offset = daysMap[_isoDay(0)] ? 0 : -1;
  while (offset > -365 && daysMap[_isoDay(offset)]) {
    streak++;
    offset--;
  }
  return streak;
}

function _renderHabits() {
  const listEl = document.getElementById('home-habit-list');
  if (!listEl) return;

  if (_habitItems.length === 0) {
    listEl.innerHTML = `
      <div class="home-empty-state" style="padding:16px 10px;">
        <div class="home-empty-title">Belum ada kebiasaan</div>
        <div class="home-empty-desc">Tekan + untuk menambah habit harian.</div>
      </div>
    `;
    return;
  }

  const today = _isoDay(0);
  const last7 = [-6, -5, -4, -3, -2, -1, 0].map(off => _isoDay(off));
  listEl.innerHTML = _habitItems.map(it => {
    const doneToday = Boolean(it.days?.[today]);
    const streak = _calcStreak(it.days);
    const dots = last7.map((day, idx) => {
      const done = Boolean(it.days?.[day]);
      const isToday = idx === 6;
      return `<span class="home-habit-dot${done ? ' is-done' : ''}${isToday ? ' is-today' : ''}" title="${day}"></span>`;
    }).join('');
    return `
      <div class="home-habit-row" data-habit-id="${_escapeHtml(it.id)}">
        <button type="button" class="home-habit-check${doneToday ? ' is-done' : ''}" data-habit-toggle="${_escapeHtml(it.id)}" aria-pressed="${doneToday ? 'true' : 'false'}" aria-label="Tandai ${_escapeHtml(it.name)} hari ini">
          ${doneToday ? '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>' : ''}
        </button>
        <div class="home-habit-main">
          <div class="home-habit-name${doneToday ? ' is-done' : ''}">${_escapeHtml(it.name)}</div>
          <div class="home-habit-dots" aria-label="7 hari terakhir">${dots}</div>
        </div>
        <span class="home-habit-streak" title="Streak beruntun">${streak} hr</span>
        <button type="button" class="home-mini-del" data-habit-del="${_escapeHtml(it.id)}" title="Hapus" aria-label="Hapus ${_escapeHtml(it.name)}">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
    `;
  }).join('');
}

async function _loadHomeHabits() {
  _habitItems = _loadLocalHabits();
  _renderHabits();
  try {
    const res = await fetch(`${API_BASE}/api/prefs/${HOME_HABITS_KEY}`, { credentials: 'same-origin' });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data?.value)) {
        _habitItems = data.value;
        try { localStorage.setItem(HOME_HABITS_KEY, JSON.stringify(_habitItems)); } catch (_) {}
        _renderHabits();
      }
    }
  } catch (_) {}
}

function _initHomeHabitsWidget() {
  const widget = document.getElementById('home-widget-habits');
  if (!widget || widget._wired) return;
  widget._wired = true;

  const form = document.getElementById('home-habit-form');
  const nameEl = document.getElementById('home-habit-name');
  document.getElementById('home-habit-add-toggle')?.addEventListener('click', () => {
    if (!form) return;
    const isHidden = form.classList.toggle('hidden');
    if (!isHidden) nameEl?.focus();
  });

  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = (nameEl?.value || '').trim();
    if (!name) return;
    if (_habitItems.length >= 12) return;
    _habitItems.push({
      id: `hb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name,
      days: {},
    });
    if (nameEl) nameEl.value = '';
    form.classList.add('hidden');
    _saveHabits();
    _renderHabits();
  });

  document.getElementById('home-habit-list')?.addEventListener('click', (e) => {
    const toggleBtn = e.target.closest('[data-habit-toggle]');
    if (toggleBtn) {
      const id = toggleBtn.getAttribute('data-habit-toggle');
      const item = _habitItems.find(it => it.id === id);
      if (item) {
        const today = _isoDay(0);
        if (!item.days || typeof item.days !== 'object') item.days = {};
        if (item.days[today]) delete item.days[today];
        else item.days[today] = 1;
        _saveHabits();
        _renderHabits();
      }
      return;
    }
    const delBtn = e.target.closest('[data-habit-del]');
    if (delBtn) {
      const id = delBtn.getAttribute('data-habit-del');
      _habitItems = _habitItems.filter(it => it.id !== id);
      _saveHabits();
      _renderHabits();
    }
  });
}

// ---------------------------------------------------------------------------
// 14. Home Football Schedule & Scores Widget (#home-widget-football)
// ---------------------------------------------------------------------------
let _fbLiveOnly = false;
let _fbPollTimer = null;

function _stopFootballPoll() {
  if (_fbPollTimer) {
    clearInterval(_fbPollTimer);
    _fbPollTimer = null;
  }
}

function _startFootballPoll() {
  _stopFootballPoll();
  _fbPollTimer = setInterval(() => {
    if (!_isHomeView || !_widgetState.football?.open || document.hidden) return;
    _loadHomeFootball(false, true);
  }, 30000);
}

function _clubInitials(team) {
  const short = String(team?.short || team?.name || 'FC').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return short.slice(0, 2) || 'FC';
}

function _renderClubBadge(team) {
  const initials = _escapeHtml(_clubInitials(team));
  const logo = String(team?.logo || '').trim();
  if (logo) {
    return `<span class="home-fb-badge"><img class="home-fb-logo" src="${_escapeHtml(logo)}" alt="" width="20" height="20" loading="lazy" onerror="this.style.display='none';if(this.nextElementSibling)this.nextElementSibling.style.display='inline-flex';"><span class="home-fb-logo-fallback" style="display:none" aria-hidden="true">${initials}</span></span>`;
  }
  return `<span class="home-fb-badge"><span class="home-fb-logo-fallback" aria-hidden="true">${initials}</span></span>`;
}

async function _loadHomeFootball(forceRefresh = false, silent = false) {
  const listEl = document.getElementById('home-fb-list');
  if (!listEl) return;
  if (!silent) {
    listEl.innerHTML = '<div class="home-loading-spinner"></div>';
  }

  try {
    const mode = _fbLiveOnly ? 'live' : 'all';
    const url = `${API_BASE}/api/football?scope=all&mode=${mode}&refresh=${forceRefresh ? 'true' : 'false'}`;
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const matches = Array.isArray(data?.matches) ? data.matches : [];
    const liveCount = Number(data?.liveCount) || 0;

    const controlsEl = document.getElementById('home-fb-controls');
    const livePill = document.getElementById('home-fb-live-pill');
    const liveCountEl = document.getElementById('home-fb-live-count');
    if (livePill && liveCountEl) {
      const showLive = liveCount > 0 || _fbLiveOnly;
      if (controlsEl) controlsEl.classList.toggle('hidden', !showLive);
      if (showLive) {
        livePill.classList.remove('hidden');
        liveCountEl.textContent = liveCount > 0 ? `LIVE · ${liveCount}` : 'LIVE · 0';
        livePill.setAttribute('aria-pressed', _fbLiveOnly ? 'true' : 'false');
        livePill.classList.toggle('active', _fbLiveOnly);
      } else {
        livePill.classList.add('hidden');
        livePill.setAttribute('aria-pressed', 'false');
        livePill.classList.remove('active');
      }
    }

    if (matches.length === 0) {
      const year = data?.year || new Date().getFullYear();
      listEl.innerHTML = `
        <div class="home-empty-state" style="padding:18px 10px;">
          <div class="home-empty-title">${_fbLiveOnly ? 'Belum ada laga live' : `Belum ada pertandingan ${year}`}</div>
          <div class="home-empty-desc">${_fbLiveOnly ? 'Klik LIVE lagi untuk melihat semua jadwal & skor.' : 'Tekan refresh untuk memuat ulang jadwal.'}</div>
        </div>
      `;
      return;
    }

    let lastGroup = '';
    listEl.innerHTML = matches.map(m => {
      const groupKey = m.dateKey || m.dayLabel || 'lain';
      let groupHdr = '';
      if (groupKey !== lastGroup) {
        lastGroup = groupKey;
        const label = m.dateHeading || m.dayLabel || 'Jadwal';
        groupHdr = `<div class="home-fb-date-hdr">${_escapeHtml(label)}</div>`;
      }
      const statusCls = m.status === 'live' ? 'is-live' : (m.status === 'finished' ? 'is-ft' : 'is-pre');
      const hasScore = m.home?.score !== null && m.home?.score !== undefined && m.away?.score !== null && m.away?.score !== undefined;
      const scoreText = hasScore ? `${m.home.score} - ${m.away.score}` : '';
      const metaRight = m.statusLabel || (m.status === 'scheduled' ? m.kickoffWib : 'FT');
      const homeBadge = _renderClubBadge(m.home);
      const awayBadge = _renderClubBadge(m.away);

      return `${groupHdr}
        <div class="home-fb-card ${statusCls}">
          <div class="home-fb-meta">
            <span class="home-fb-league">${_escapeHtml(m.leagueName || m.league)}</span>
            <span class="home-fb-status ${statusCls}">${m.status === 'live' ? '<span class="home-fb-live-dot" aria-hidden="true"></span>' : ''}${_escapeHtml(metaRight)}</span>
          </div>
          <div class="home-fb-match">
            <div class="home-fb-team is-home">
              <span class="home-fb-team-full">${_escapeHtml(m.home?.name || 'TBA')}</span>
              <span class="home-fb-team-short">${_escapeHtml(m.home?.short || 'TBA')}</span>
              ${homeBadge}
            </div>
            <div class="home-fb-score ${statusCls}${hasScore ? '' : ' is-empty'}">${_escapeHtml(scoreText)}</div>
            <div class="home-fb-team is-away">
              ${awayBadge}
              <span class="home-fb-team-full">${_escapeHtml(m.away?.name || 'TBA')}</span>
              <span class="home-fb-team-short">${_escapeHtml(m.away?.short || 'TBA')}</span>
            </div>
          </div>
        </div>
      `;
    }).join('');
  } catch (err) {
    listEl.innerHTML = `
      <div class="home-empty-state" style="padding:18px 10px;">
        <div class="home-empty-title">Gagal memuat jadwal bola</div>
        <div class="home-empty-desc">${_escapeHtml(err?.message || 'Koneksi gagal')}</div>
      </div>
    `;
  }
}

function _initHomeFootballWidget() {
  const widget = document.getElementById('home-widget-football');
  if (!widget || widget._wired) return;
  widget._wired = true;

  document.getElementById('home-fb-live-pill')?.addEventListener('click', () => {
    _fbLiveOnly = !_fbLiveOnly;
    _loadHomeFootball(false);
  });

  document.getElementById('home-fb-refresh')?.addEventListener('click', () => {
    _loadHomeFootball(true);
  });
  _startFootballPoll();
}

export default {
  initHome,
  showHome,
  hideHome,
  isHomeActive,
  refreshDashboard,
  openHomeWidget,
  closeHomeWidget,
  toggleHomeWidget,
};
