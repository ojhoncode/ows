// ==========================================================================
// static/js/anime.js - Odysseus Cinema Anime Module (Tatap Engine Port)
// Native Hls.js playback, AniSkip, multi-criteria cross filter & AniList catalog
// ==========================================================================

import uiModule from './ui.js';

let _initialized = false;
let _subView = 'katalog'; // 'katalog' | 'musim' | 'terbaru' | 'lanjutan' | 'jadwal'
let _page = 1;
let _totalPages = 1;
let _currentSource = localStorage.getItem('odysseus_anime_source') || 'hianime';
let _activeGenre = '';
let _filterParams = {
  sort: 'popularity',
  year: '',
  season: '',
  month: '',
  type: '',
  status: ''
};
let _scheduleDay = 'today';
let _currentAnime = null;
let _episodesCache = [];
let _activeEpRange = 'all';
let _aniSkipWatcher = null;
let _allGenres = [];

const API_BASE = '/api/anime';

// ── API Helpers ───────────────────────────────────────────────────────────
async function apiGetDetailed(endpoint) {
  try {
    const res = await fetch(`${API_BASE}${endpoint}`);
    if (!res.ok) return { ok: false, data: null, error: `HTTP ${res.status}` };
    const json = await res.json();
    if (json && json.success) {
      return { ok: true, data: json.data, error: '' };
    }
    return { ok: false, data: null, error: (json && json.error) || 'Request failed' };
  } catch (err) {
    console.warn(`[anime] API error on ${endpoint}:`, err);
    return { ok: false, data: null, error: err?.message || 'Network error' };
  }
}

async function apiGet(endpoint) {
  const result = await apiGetDetailed(endpoint);
  return result.ok ? result.data : null;
}

async function apiPost(endpoint, body) {
  try {
    const res = await fetch(`${API_BASE}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
    const json = await res.json();
    return json.success ? json.data : null;
  } catch (err) {
    return null;
  }
}

// ── Public Module Interface ───────────────────────────────────────────────
export function init() {
  if (_initialized) return;
  _initialized = true;

  bindSubnavEvents();
  bindActionEvents();
  bindModalEvents();
  bindScheduleEvents();
  loadGenres();
}

export function open() {
  init();
  const sourceLabel = document.getElementById('anime-source-label');
  if (sourceLabel) sourceLabel.textContent = _currentSource === 'otakudesu' ? 'Otakudesu (ID)' : 'HiAnime';
  loadCurrentSubView();
}

export function search(query) {
  if (!query) {
    loadCurrentSubView();
    return;
  }
  const heading = document.getElementById('anime-catalog-heading');
  const meta = document.getElementById('anime-catalog-meta');
  const grid = document.getElementById('anime-grid');
  if (heading) heading.textContent = `Search Results: "${query}"`;
  if (meta) meta.textContent = 'Searching...';
  if (grid) grid.innerHTML = `<div class="movie-loading-center"><div class="movie-spinner"></div><span>Searching anime...</span></div>`;

  apiGet(`/search?q=${encodeURIComponent(query)}&source=${encodeURIComponent(_currentSource)}&page=1`).then(data => {
    const items = data ? (data.items || data.results || []) : [];
    if (items.length === 0) {
      if (grid) grid.innerHTML = `<div class="movie-loading-center"><span>No anime found for "${uiModule.esc(query)}".</span></div>`;
      if (meta) meta.textContent = '0 Titles';
      return;
    }
    _page = 1;
    _totalPages = data.total_pages || 1;
    updatePaginationUI();
    renderCards(items);
    if (meta) meta.textContent = `${items.length} Titles`;
  });
}

// ── Sub-view Switcher & Data Fetching ──────────────────────────────────────
function switchSubView(view) {
  _subView = view;
  _page = 1;

  document.querySelectorAll('.anime-subtab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-subview') === view);
  });

  const schedBar = document.getElementById('anime-schedule-days-bar');
  if (schedBar) schedBar.style.display = view === 'jadwal' ? 'flex' : 'none';

  loadCurrentSubView();
}

async function loadCurrentSubView() {
  const grid = document.getElementById('anime-grid');
  const heading = document.getElementById('anime-catalog-heading');
  const meta = document.getElementById('anime-catalog-meta');
  if (!grid) return;

  grid.innerHTML = `<div class="movie-loading-center"><div class="movie-spinner"></div><span>Loading anime...</span></div>`;

  if (_subView === 'jadwal') {
    if (heading) heading.textContent = 'Weekly Anime Schedule';
    if (meta) meta.textContent = 'Loading schedule...';
    const data = await apiGet(`/schedule?day=${_scheduleDay}`);
    if (data && data.items) {
      renderCards(data.items, true);
      if (meta) meta.textContent = `${data.items.length} Shows (${data.day_name || _scheduleDay})`;
    } else {
      grid.innerHTML = `<div class="movie-loading-center"><span>No schedule available today.</span></div>`;
    }
    return;
  }

  let qs = `&page=${_page}`;
  let titleText = 'Popular Anime';

  if (_subView === 'musim') {
    titleText = 'This Season';
    const data = await apiGet(`/seasonal?which=now${qs}`);
    handleCatalogResponse(data, titleText);
    return;
  }

  if (_subView === 'terbaru') {
    titleText = 'Latest Anime';
    const data = await apiGet(`/browse?sort=latest${qs}`);
    handleCatalogResponse(data, titleText);
    return;
  }

  if (_subView === 'lanjutan') {
    titleText = 'Ongoing Anime';
    const data = await apiGet(`/seasonal?which=airing${qs}`);
    handleCatalogResponse(data, titleText);
    return;
  }

  // Catalog with active filter
  titleText = buildCatalogHeading();
  let filterQs = `&sort=${_filterParams.sort || 'popularity'}`;
  if (_filterParams.year) filterQs += `&year=${encodeURIComponent(_filterParams.year)}`;
  if (_filterParams.season) filterQs += `&season=${encodeURIComponent(_filterParams.season)}`;
  if (_filterParams.month) filterQs += `&month=${encodeURIComponent(_filterParams.month)}`;
  if (_filterParams.type) filterQs += `&type=${encodeURIComponent(_filterParams.type)}`;
  if (_filterParams.status) filterQs += `&status=${encodeURIComponent(_filterParams.status)}`;
  if (_activeGenre) filterQs += `&genre=${encodeURIComponent(_activeGenre)}`;

  const data = await apiGet(`/browse?page=${_page}${filterQs}`);
  handleCatalogResponse(data, titleText);
}

function handleCatalogResponse(data, titleText) {
  const grid = document.getElementById('anime-grid');
  const heading = document.getElementById('anime-catalog-heading');
  const meta = document.getElementById('anime-catalog-meta');

  if (heading) heading.textContent = titleText;

  const rawItems = (data && data.items) || [];
  const validItems = rawItems.filter(item => {
    if (!item) return false;
    if (item.is_header) return false;
    const slug = String(item.id || item.slug || '');
    if (slug.startsWith('header-')) return false;
    const title = String(item.title || item.name || '').toUpperCase();
    if (title.includes('ANIME MUSIMAN') || title.includes('ANIME PANJANG')) return false;
    return true;
  });

  if (validItems.length === 0) {
    if (grid) grid.innerHTML = `<div class="movie-loading-center"><span>No anime found matching criteria.</span></div>`;
    if (meta) meta.textContent = '0 Titles';
    return;
  }

  _totalPages = data.total_pages || 10;
  updatePaginationUI();
  renderCards(validItems);
  if (meta) meta.textContent = `Page ${_page} of ${_totalPages} (${validItems.length} Titles)`;
}

function buildCatalogHeading() {
  const parts = ['Anime Catalog'];
  if (_activeGenre) parts.push(`Genre: ${_activeGenre}`);
  if (_filterParams.season) parts.push(_filterParams.season.toUpperCase());
  if (_filterParams.year) parts.push(_filterParams.year);
  return parts.join(' • ');
}

const ANIME_HEART_FILLED = `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" color="#ff4757"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>`;
const ANIME_HEART_OUTLINE = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>`;

// ── Render Cards ──────────────────────────────────────────────────────────
function renderCards(items, isSchedule = false) {
  const grid = document.getElementById('anime-grid');
  if (!grid) return;

  const validItems = (items || []).filter(item => {
    if (!item) return false;
    if (item.is_header) return false;
    const slug = String(item.id || item.slug || '');
    if (slug.startsWith('header-')) return false;
    const title = String(item.title || item.name || '').toUpperCase();
    if (title.includes('ANIME MUSIMAN') || title.includes('ANIME PANJANG')) return false;
    return true;
  });

  grid.innerHTML = validItems.map(item => {
    const slug = item.id || item.slug || '';
    const title = uiModule.esc(item.title || item.name || 'Anime');
    const poster = item.poster || item.cover || 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300" fill="%23222"><rect width="200" height="300"/></svg>';
    const score = item.score ? Number(item.score).toFixed(1) : (item.rating || null);
    const type = (item.type || item.format || 'TV').toUpperCase();
    const epCount = isSchedule && item.episode ? `Ep ${item.episode}` : (item.episodes ? `${item.episodes} Ep` : (item.total_episodes ? `${item.total_episodes} Ep` : ''));
    const subText = isSchedule && item.time ? `${item.time}` : (item.year ? `${item.year} • ${type}` : type);
    const isLoved = window.movieWatchlist ? window.movieWatchlist.isInWatchlist(slug) : false;

    return `
      <div class="anime-card" data-slug="${uiModule.esc(slug)}" data-title="${title}" role="button" tabindex="0">
        <div class="anime-card-poster-wrap">
          <img class="anime-card-poster" src="${poster}" alt="${title}" loading="lazy" onerror="this.src='data:image/svg+xml;utf8,<svg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'200\\' height=\\'300\\' fill=\\'%23222\\'><rect width=\\'200\\' height=\\'300\\'/></svg>'">
          ${score && score !== '0.0' ? `<div class="anime-card-score">⭐ ${score}</div>` : ''}
          <div class="anime-card-type-badge">${type}</div>
          ${epCount ? `<div class="anime-card-ep-count">${epCount}</div>` : ''}
          <button type="button" class="movie-card-btn-love ${isLoved ? 'active' : ''}" data-slug="${uiModule.esc(slug)}" data-id="${uiModule.esc(slug)}" data-title="${title}" data-poster="${poster}" title="${isLoved ? 'Remove from Watchlist' : 'Add to Watchlist'}">
            ${isLoved ? ANIME_HEART_FILLED : ANIME_HEART_OUTLINE}
          </button>
        </div>
        <div class="anime-card-body">
          <div class="anime-card-title" title="${title}">${title}</div>
          <div class="anime-card-sub">${subText}</div>
        </div>
      </div>
    `;
  }).join('');
}

// ── Anime Detail & Episodes View (Full Page inside Cinema Detail View) ──
export async function openDetail(slug, titleHint = '', posterHint = '') {
  window._currentAnimeDetailSlug = slug;
  if (window.switchView) window.switchView('detail');

  const detailContainer = document.getElementById('movie-detail-content');
  if (!detailContainer) return;

  const backBtn = document.getElementById('movie-detail-back');
  const backLabel = backBtn ? backBtn.querySelector('span') : null;
  if (backLabel) backLabel.textContent = 'Back';

  detailContainer.innerHTML = `
    <div class="movie-loading-center">
      <div class="movie-spinner"></div>
      <span>Loading anime...</span>
    </div>
  `;

  // Fetch Detail, Episodes, and Relations in parallel
  const [detail, epData, relations] = await Promise.all([
    apiGet(`/${encodeURIComponent(slug)}/detail`),
    apiGet(`/${encodeURIComponent(slug)}/episodes`),
    apiGet(`/${encodeURIComponent(slug)}/relations?title=${encodeURIComponent(titleHint)}`)
  ]);

  const metaObj = {
    ...(epData?.detail || {}),
    ...(detail || {})
  };
  if (epData?.synopsis && !metaObj.synopsis) metaObj.synopsis = epData.synopsis;
  if (epData?.poster && !metaObj.poster) metaObj.poster = epData.poster;

  const fullTitle = metaObj.title || metaObj.name || titleHint || 'Anime';
  const posterUrl = metaObj.poster || metaObj.cover || detail?.poster || detail?.cover || posterHint || '';
  _currentAnime = {
    slug,
    title: fullTitle,
    poster: posterUrl,
    episodes: epData?.episodes || [],
    mode: 'sub'
  };

  const score = metaObj.score ? Number(metaObj.score).toFixed(1) : (metaObj.rating || 'N/A');
  const status = metaObj.status || 'RELEASING';
  const format = (metaObj.format || metaObj.type || 'TV').toUpperCase();
  const year = (metaObj.year || metaObj.seasonYear || '').toString();
  const studio = metaObj.studio || '';
  const duration = metaObj.duration || '';
  const synopsis = metaObj.synopsis || metaObj.description || 'Sinopsis belum tersedia untuk anime ini.';

  const isLoved = (window.movieWatchlist && typeof window.movieWatchlist.isInWatchlist === 'function')
    ? window.movieWatchlist.isInWatchlist(slug)
    : false;

  const episodes = (epData && Array.isArray(epData.episodes)) ? epData.episodes : [];
  _episodesCache = episodes;
  _currentAnime.episodes = episodes;
  const hasEpisodes = episodes.length > 0;
  const isMovie = format === 'MOVIE' || !hasEpisodes;

  // Build Relations HTML
  let relationsHtml = '';
  if (relations && Array.isArray(relations) && relations.length > 0) {
    relationsHtml = `
      <div class="anime-detail-relations-bar" style="margin-top:16px;">
        <span style="font-size:11px;font-weight:600;opacity:0.75;text-transform:uppercase;">Relasi / Musim Lain:</span>
        <div class="anime-detail-relations-chips" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;">
          ${relations.map(r => `
            <button type="button" class="anime-relation-chip" data-slug="${uiModule.esc(r.id || r.slug)}" title="${uiModule.esc(r.title)}">
              <b>${uiModule.esc(r.relation_type || 'TERKAIT')}:</b> ${uiModule.esc(r.title)}
            </button>
          `).join('')}
        </div>
      </div>
    `;
  }

  // Build Episodes Section HTML
  let episodesSectionHtml = '';
  if (hasEpisodes) {
    episodesSectionHtml = `
      <div class="movie-series-section" style="margin-top:20px;">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;gap:10px;flex-wrap:wrap;">
          <h4 style="margin:0;font-size:15px;font-weight:700;">Episodes (${episodes.length})</h4>
        </div>

        <div style="display:flex;gap:10px;margin-bottom:12px;align-items:center;flex-wrap:wrap;">
          <input type="text" class="anime-ep-search-input" id="adm-ep-search" placeholder="Search episode..." style="max-width:240px;padding:6px 12px;border-radius:6px;border:1px solid var(--border);background:var(--card);color:var(--fg);" />
          <div class="anime-ep-ranges" id="adm-ep-ranges" style="display:flex;gap:6px;flex-wrap:wrap;flex:1;"></div>
        </div>

        <div class="anime-ep-grid" id="adm-ep-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(64px,1fr));gap:8px;"></div>
      </div>
    `;
  }

  const fallbackPoster = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='200' height='300'><rect width='200' height='300' fill='%231e212b'/><text x='50%' y='50%' fill='%23666' font-size='14' text-anchor='middle'>Poster</text></svg>";

  // Render Full Detail Page
  detailContainer.innerHTML = `
    <div class="movie-detail-view anime-detail-page">
      <div class="movie-detail-hero">
        <img class="movie-detail-poster" src="${posterUrl || fallbackPoster}" alt="${uiModule.esc(fullTitle)}" onerror="this.src='${fallbackPoster}'">
        <div class="movie-detail-info">
          <h2 class="movie-detail-title">${uiModule.esc(fullTitle)}</h2>
          <div class="movie-detail-meta-row">
            ${score !== 'N/A' ? `<span class="movie-detail-rating">★ ${score}</span>` : ''}
            ${year ? `<span class="movie-detail-badge">${year}</span>` : ''}
            <span class="movie-detail-badge">${format}</span>
            <span class="movie-detail-badge">${status}</span>
            ${studio ? `<span class="movie-detail-badge">${uiModule.esc(studio)}</span>` : ''}
            ${duration ? `<span class="movie-detail-badge">${uiModule.esc(duration)}</span>` : ''}
          </div>
          <p class="movie-detail-synopsis">${uiModule.esc(synopsis)}</p>

          <div class="movie-detail-action-bar" style="display:flex;gap:10px;margin-top:14px;flex-wrap:wrap;">
            ${(isMovie || !hasEpisodes) ? `
              <button type="button" class="movie-btn-play-large" id="anime-btn-play-now" style="display:flex;align-items:center;gap:8px;padding:10px 22px;border-radius:8px;font-weight:700;cursor:pointer;background:var(--accent,#e06c75);color:#fff;border:none;">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>
                <span>Watch Now</span>
              </button>
            ` : `
              <button type="button" class="movie-btn-play-large" id="anime-btn-play-ep1" style="display:flex;align-items:center;gap:8px;padding:10px 20px;border-radius:8px;font-weight:700;cursor:pointer;background:var(--accent,#e06c75);color:#fff;border:none;">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>
                <span>Play Ep 1</span>
              </button>
            `}
            <button type="button" class="movie-btn-watchlist-detail ${isLoved ? 'active' : ''}" id="anime-btn-watchlist-toggle" style="display:flex;align-items:center;gap:8px;padding:10px 16px;border-radius:8px;cursor:pointer;border:1px solid var(--border);background:var(--card);color:var(--fg);">
              ${isLoved ? `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" color="#e06c75"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>` : `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>`}
              <span id="anime-watchlist-btn-text">${isLoved ? 'Saved' : 'Watchlist'}</span>
            </button>
          </div>
        </div>
      </div>

      ${relationsHtml}
      ${episodesSectionHtml}
    </div>
  `;

  // Wire Play Buttons
  const playNowBtn = detailContainer.querySelector('#anime-btn-play-now');
  if (playNowBtn) {
    playNowBtn.addEventListener('click', () => {
      playAnimeEpisode(slug, 1);
    });
  }
  const playEp1Btn = detailContainer.querySelector('#anime-btn-play-ep1');
  if (playEp1Btn) {
    playEp1Btn.addEventListener('click', () => {
      const firstEp = (episodes[0] && (episodes[0].number || episodes[0].ep || episodes[0].id)) || 1;
      playAnimeEpisode(slug, firstEp);
    });
  }

  // Wire Watchlist Toggle
  const wlBtn = detailContainer.querySelector('#anime-btn-watchlist-toggle');
  if (wlBtn) {
    wlBtn.addEventListener('click', () => {
      if (window.movieWatchlist && typeof window.movieWatchlist.toggleWatchlist === 'function') {
        const itemToSave = {
          id: `anime:${slug}`,
          contentId: `anime:${slug}`,
          slug: slug,
          title: fullTitle,
          poster: posterUrl,
          score: score,
          rating: score,
          year: year,
          type: 'anime',
          isAnime: true,
          contentType: 'anime',
          overview: synopsis
        };
        const active = window.movieWatchlist.toggleWatchlist(itemToSave);
        wlBtn.classList.toggle('active', active);
        const iconSvg = active
          ? `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" color="#e06c75"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>`
          : `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>`;
        wlBtn.innerHTML = `${iconSvg}<span id="anime-watchlist-btn-text">${active ? 'Saved' : 'Watchlist'}</span>`;
      }
    });
  }

  // Wire Relations Clicks
  detailContainer.querySelectorAll('.anime-relation-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      const rSlug = chip.getAttribute('data-slug');
      if (rSlug) openDetail(rSlug);
    });
  });

  // Wire Episodes Section (Ranges, Search, Grid)
  if (hasEpisodes) {
    const searchInput = detailContainer.querySelector('#adm-ep-search');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        renderEpGrid(episodes, e.target.value.trim());
      });
    }

    renderEpRanges(episodes.length);
    renderEpGrid(episodes);
  }
}

function renderEpRanges(total) {
  const container = document.getElementById('adm-ep-ranges');
  if (!container) return;

  if (total <= 30) {
    container.style.display = 'none';
    return;
  }

  container.style.display = 'flex';
  const chunkSize = 25;
  const count = Math.ceil(total / chunkSize);
  let html = `<button type="button" class="anime-ep-range-chip active" data-range="all">All (${total})</button>`;

  for (let i = 0; i < count; i++) {
    const start = i * chunkSize + 1;
    const end = Math.min((i + 1) * chunkSize, total);
    html += `<button type="button" class="anime-ep-range-chip" data-range="${start}-${end}">Ep ${start}-${end}</button>`;
  }

  container.innerHTML = html;

  container.querySelectorAll('.anime-ep-range-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      container.querySelectorAll('.anime-ep-range-chip').forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      _activeEpRange = chip.getAttribute('data-range') || 'all';
      renderEpGrid(_episodesCache);
    });
  });
}

function renderEpGrid(episodes, filterQuery = '') {
  const grid = document.getElementById('adm-ep-grid');
  if (!grid) return;

  let filtered = episodes;
  if (_activeEpRange !== 'all') {
    const [start, end] = _activeEpRange.split('-').map(Number);
    filtered = filtered.filter(ep => {
      const num = Number(ep.number || ep.ep || ep.id);
      return num >= start && num <= end;
    });
  }

  if (filterQuery) {
    const q = filterQuery.trim().toLowerCase();
    filtered = filtered.filter(ep => String(ep.number || ep.ep || ep.id).includes(q));
  }

  if (filtered.length === 0) {
    grid.innerHTML = `<div class="movie-loading-center"><span>No matching episodes.</span></div>`;
    return;
  }

  grid.innerHTML = filtered.map(ep => {
    const num = ep.number || ep.ep || ep.id;
    const epId = ep.id || num;
    return `
      <button type="button" class="anime-ep-btn" data-epid="${uiModule.esc(String(epId))}" data-epnum="${num}" title="Episode ${num}">
        ${num}
      </button>
    `;
  }).join('');

  grid.querySelectorAll('.anime-ep-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const epNum = btn.getAttribute('data-epnum');
      if (_currentAnime && epNum) {
        playAnimeEpisode(_currentAnime.slug, epNum);
      }
    });
  });
}

// ── Stream Resolution & Player Playback ───────────────────────────────────
export async function playAnimeEpisode(slug, epNumber) {
  window._currentAnimeDetailSlug = slug;

  const epNumInt = parseInt(epNumber, 10) || 1;
  const animeTitle = _currentAnime?.title || 'Anime';
  const animePoster = _currentAnime?.poster || _currentAnime?.image || '';

  const animeMeta = {
    id: `anime:${slug}:${epNumInt}`,
    contentId: `anime:${slug}:${epNumInt}`,
    contentType: 'anime',
    slug: slug,
    title: `${animeTitle} • Ep ${epNumInt}`,
    seriesTitle: animeTitle,
    episodeNumber: epNumInt,
    poster: animePoster,
    isAnime: true,
    isSeries: true
  };

  window._currentAnimePlaying = animeMeta;
  if (typeof window.setCurrentPlaying === 'function') {
    window.setCurrentPlaying(animeMeta);
  }

  // Trigger Cinema Player view
  if (window.switchView) window.switchView('player');

  const playerTitle = document.getElementById('movie-player-title');
  const resolveOverlay = document.getElementById('movie-resolve-overlay');
  const resolveMsg = document.getElementById('movie-resolve-msg');
  const resolveTimer = document.getElementById('movie-resolve-timer');

  if (playerTitle) playerTitle.textContent = `${animeTitle} • Ep ${epNumInt}`;
  if (resolveOverlay) resolveOverlay.style.display = 'flex';
  if (resolveMsg) resolveMsg.textContent = `Connecting to stream (${_currentSource})...`;

  let timerSec = 15;
  const timerInterval = setInterval(() => {
    timerSec--;
    if (resolveTimer) resolveTimer.textContent = `${timerSec}s`;
    if (timerSec <= 0) clearInterval(timerInterval);
  }, 1000);

  try {
    const res = await apiGetDetailed(`/stream/resolve?slug=${encodeURIComponent(slug)}&ep=${epNumber}&mode=${_currentAnime?.mode || 'sub'}&source=${encodeURIComponent(_currentSource)}&title=${encodeURIComponent(animeTitle)}`);
    const stream = res.ok ? res.data : null;
    clearInterval(timerInterval);

    if (!stream || !stream.master) {
      const errDetail = res.error || 'Server stream tidak merespons.';
      if (resolveMsg) resolveMsg.textContent = `Gagal memuat server: ${errDetail}`;
      setTimeout(() => {
        if (resolveOverlay) resolveOverlay.style.display = 'none';
      }, 2200);
      showAnimeToast(`Gagal memuat server: ${errDetail}`, 5000);
      return;
    }

    if (stream.is_failover && stream.failover_from && stream.source) {
      showAnimeToast(`Server ${stream.failover_from} tidak tersedia, dialihkan ke ${stream.source}.`, 3500);
    }

    if (resolveOverlay) resolveOverlay.style.display = 'none';

    // Ensure HLS.js is ready
    if (!window.Hls) {
      await new Promise((res) => {
        const s = document.createElement('script');
        s.src = '/static/js/vendor/hls.min.js';
        s.onload = res;
        s.onerror = () => {
          const s2 = document.createElement('script');
          s2.src = 'https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js';
          s2.onload = res;
          s2.onerror = res;
          document.head.appendChild(s2);
        };
        document.head.appendChild(s);
      });
    }

    // Play video via Cinema's player
    const video = document.getElementById('movie-player-video');
    if (!video) return;

    // Reset previous media
    video.pause();
    video.removeAttribute('src');
    video.controls = false;
    video.removeAttribute('controls');

    // Next / Prev episode buttons in topbar
    const prevBtn = document.getElementById('movie-topbar-prev-ep');
    const nextBtn = document.getElementById('movie-topbar-next-ep');
    if (prevBtn) {
      prevBtn.style.display = epNumInt > 1 ? 'inline-flex' : 'none';
      prevBtn.onclick = () => playAnimeEpisode(slug, epNumInt - 1);
    }
    if (nextBtn) {
      nextBtn.style.display = 'inline-flex';
      nextBtn.onclick = () => playAnimeEpisode(slug, epNumInt + 1);
    }

    const nowPlayingTab = document.getElementById('movie-tab-now-playing');
    if (nowPlayingTab) {
      nowPlayingTab.style.display = 'inline-flex';
      nowPlayingTab.classList.add('active');
    }

    // Use proxied video URL to avoid CORS and hotlinking blocks
    const streamUrl = `/api/anime/player/video?url=${encodeURIComponent(stream.master)}&referer=${encodeURIComponent(stream.referer || '')}`;

    if (window.Hls && window.Hls.isSupported()) {
      if (window._animeHls) {
        try { window._animeHls.destroy(); } catch (e) {}
        window._animeHls = null;
      }
      const hls = new window.Hls({
        enableWorker: true,
        lowLatencyMode: false,
        backBufferLength: 90,
        maxBufferLength: 60,
        maxMaxBufferLength: 120
      });
      hls.loadSource(streamUrl);
      hls.attachMedia(video);
      hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
        video.controls = false;
        video.removeAttribute('controls');
        video.play().catch(() => {});
      });
      hls.on(window.Hls.Events.ERROR, (event, data) => {
        if (data.fatal) {
          switch (data.type) {
            case window.Hls.ErrorTypes.NETWORK_ERROR:
              console.warn('[anime] HLS network error, recovering...', data);
              hls.startLoad();
              break;
            case window.Hls.ErrorTypes.MEDIA_ERROR:
              console.warn('[anime] HLS media error, recovering...', data);
              hls.recoverMediaError();
              break;
            default:
              console.error('[anime] HLS fatal error, destroying player', data);
              hls.destroy();
              break;
          }
        }
      });
      window._animeHls = hls;
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = streamUrl;
      video.addEventListener('loadedmetadata', () => {
        video.controls = false;
        video.removeAttribute('controls');
        video.play().catch(() => {});
      }, { once: true });
    }

    // Subtitle Setup
    setupSubtitles(video, stream.subtitles, stream.sub, stream.referer, {
      slug,
      epNumber,
      title: animeTitle
    });

    // AniSkip Setup (Skip OP/ED)
    setupAniSkip(video, slug, epNumber);

    // Save Progress watcher
    setupProgressSaver(video, slug, epNumber);

  } catch (err) {
    clearInterval(timerInterval);
    if (resolveOverlay) resolveOverlay.style.display = 'none';
    console.error('[anime] stream playback error:', err);
  }
}

// ── Subtitle Engine (Smart Fansub AI, Online Search, File Upload, Delay) ──
let _currentSubContext = {
  slug: '',
  title: '',
  ep: 1,
  referer: '',
  subtracks: [],
  baseSubUrl: '',
  activeTrackValue: '',
  rawVttText: '',
  delay: 0.0,
  blobUrl: null
};

let _subControlsInitialized = false;

function showAnimeToast(msg, duration = 3000) {
  if (window.uiModule && typeof window.uiModule.showToast === 'function') {
    window.uiModule.showToast(msg, duration);
  } else if (typeof window.showToast === 'function') {
    window.showToast(msg, duration);
  } else {
    console.log('[anime-toast]', msg);
  }
}

// Shifter timestamp VTT untuk sinkronisasi waktu (delay)
function shiftVttTime(tStr, offset) {
  const parts = tStr.trim().split(':');
  let h = 0, m = 0, s = 0;
  if (parts.length === 3) {
    h = parseFloat(parts[0]);
    m = parseFloat(parts[1]);
    s = parseFloat(parts[2]);
  } else if (parts.length === 2) {
    h = parseFloat(parts[0]);
    s = parseFloat(parts[1]);
  }
  let totalSec = h * 3600 + m * 60 + s + offset;
  if (totalSec < 0) totalSec = 0;

  const newH = Math.floor(totalSec / 3600);
  const rem = totalSec % 3600;
  const newM = Math.floor(rem / 60);
  const newS = rem % 60;

  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const sFixed = newS.toFixed(3);
  const [sInt, sFrac] = sFixed.split('.');
  return `${pad(newH)}:${pad(newM)}:${pad(sInt)}.${sFrac}`;
}

function applyVttDelay(vttText, offset) {
  if (!vttText) return '';
  if (Math.abs(offset) < 0.001) return vttText;
  return vttText.replace(/(\d{1,2}:\d{2}(?::\d{2})?\.\d{3})\s+-->\s+(\d{1,2}:\d{2}(?::\d{2})?\.\d{3})/g, (match, start, end) => {
    return `${shiftVttTime(start, offset)} --> ${shiftVttTime(end, offset)}`;
  });
}

function applyCurrentSubBlob() {
  const video = document.getElementById('movie-player-video');
  if (!video) return;

  // Nonaktifkan track native agar Windows 11 Accessibility Captions tidak membajak tampilan
  const oldTracks = video.querySelectorAll('track');
  oldTracks.forEach(t => {
    try { if (t.track) t.track.mode = 'disabled'; } catch(e) {}
    t.remove();
  });

  if (!_currentSubContext.rawVttText) {
    if (typeof window.setMovieSubtitleCues === 'function') {
      window.setMovieSubtitleCues([], 0.0);
    }
    return;
  }

  // Parse VTT cues ke custom presentation engine milik app
  const cues = (typeof window.parseVttCues === 'function')
    ? window.parseVttCues(_currentSubContext.rawVttText)
    : [];

  if (typeof window.setMovieSubtitleCues === 'function') {
    window.setMovieSubtitleCues(cues, _currentSubContext.delay);
  }

  // Terapkan styling langsung ke DOM presentation overlay
  if (typeof window.applySubtitleStyles === 'function' && window._subPrefs) {
    window.applySubtitleStyles(window._subPrefs);
  }
}

function updateSubDelayUI() {
  const delayVal = document.getElementById('movie-sub-delay-val');
  if (delayVal) {
    const sign = _currentSubContext.delay > 0 ? '+' : '';
    delayVal.textContent = `${sign}${_currentSubContext.delay.toFixed(2)}s`;
  }
}

function adjustAnimeSubDelay(delta) {
  _currentSubContext.delay = Math.round((_currentSubContext.delay + delta) * 100) / 100;
  window._currentSubDelay = _currentSubContext.delay;
  updateSubDelayUI();
  if (typeof window.paintMovieSubtitles === 'function') {
    window.paintMovieSubtitles();
  }
  showAnimeToast(`Delay Subtitle: ${_currentSubContext.delay > 0 ? '+' : ''}${_currentSubContext.delay.toFixed(2)}s`);
}

function setAnimeSubDelay(val) {
  _currentSubContext.delay = val;
  window._currentSubDelay = val;
  updateSubDelayUI();
  if (typeof window.paintMovieSubtitles === 'function') {
    window.paintMovieSubtitles();
  }
  showAnimeToast('Reset Delay: 0.00s');
}

async function loadAndApplySubtitleTrack(trackVal) {
  _currentSubContext.activeTrackValue = trackVal;

  const trackValLabel = document.getElementById('movie-sub-track-val');

  if (!trackVal || trackVal === 'none') {
    _currentSubContext.rawVttText = '';
    applyCurrentSubBlob();
    if (trackValLabel) trackValLabel.textContent = 'Nonaktif';
    showAnimeToast('Subtitle dinonaktifkan');
    return;
  }

  let mode = '';
  let cleanUrl = trackVal;
  let isSynthetic = false;

  if (trackVal.startsWith('os_merge:')) {
    cleanUrl = trackVal.slice(9);
    mode = 'os_merge';
    isSynthetic = true;
    showAnimeToast('🌟 Menyiapkan Smart Fansub & Merge (OpenSubtitles)...', 3500);
    if (trackValLabel) trackValLabel.textContent = 'Smart Fansub';
  } else if (trackVal.startsWith('ai:')) {
    cleanUrl = trackVal.slice(3);
    mode = 'ai';
    isSynthetic = true;
    showAnimeToast('🤖 Menerjemahkan subtitle AI Fansub...', 3500);
    if (trackValLabel) trackValLabel.textContent = 'AI Fansub';
  } else if (trackVal.startsWith('gtx+:')) {
    cleanUrl = trackVal.slice(5);
    mode = 'gtx+';
    isSynthetic = true;
    showAnimeToast('⚡ Menerjemahkan subtitle GTX+ Translate...', 3500);
    if (trackValLabel) trackValLabel.textContent = 'GTX+ Translate';
  } else {
    showAnimeToast('Memuat subtitle...');
    if (trackValLabel) trackValLabel.textContent = 'Tersambung';
  }

  let fetchUrl = '';
  if (cleanUrl.startsWith('/api/anime/')) {
    fetchUrl = cleanUrl;
  } else {
    const params = new URLSearchParams();
    params.set('url', cleanUrl);
    params.set('referer', _currentSubContext.referer || '');
    if (isSynthetic) {
      params.set('lang', 'id');
      params.set('mode', mode);
      params.set('title', _currentSubContext.title || '');
      params.set('slug', _currentSubContext.slug || '');
      params.set('ep', String(_currentSubContext.ep || 1));
    }
    fetchUrl = `/api/anime/player/sub?${params.toString()}`;
  }

  try {
    const res = await fetch(fetchUrl);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const vttText = await res.text();
    _currentSubContext.rawVttText = vttText;
    applyCurrentSubBlob();

    const tier = res.headers.get('x-sub-tier') || mode;
    if (tier === 'os_merge' || tier === 'cached-os_merge') {
      showAnimeToast('🌟 Smart Fansub & Merge aktif!');
    } else if (tier === 'gtx+' || tier === 'cached-gtx+') {
      showAnimeToast('⚡ GTX+ Translate aktif!');
    } else if (tier === 'ai') {
      showAnimeToast('🤖 AI Fansub aktif!');
    } else {
      showAnimeToast('Subtitle berhasil diterapkan');
    }
  } catch (err) {
    console.error('[anime] load subtitle failed:', err);
    showAnimeToast('Gagal memuat subtitle: ' + err.message);
  }
}

function setupSubtitles(video, subtitles, fallbackSub, referer, context = {}) {
  _currentSubContext.slug = context.slug || '';
  _currentSubContext.title = context.title || '';
  _currentSubContext.ep = context.epNumber || 1;
  _currentSubContext.referer = referer || '';
  _currentSubContext.delay = 0.0;
  updateSubDelayUI();

  const subTracks = Array.isArray(subtitles) && subtitles.length > 0 ? [...subtitles] : (fallbackSub ? [{ url: fallbackSub, lang: 'Indonesian' }] : []);
  _currentSubContext.subtracks = subTracks;

  // Deteksi English track & Indonesian track
  let exactEn = null;
  let anyEn = null;
  let exactId = null;

  for (const s of subTracks) {
    const l = (s.lang || s.label || '').toLowerCase();
    if (!exactEn && (l === 'english' || l === 'eng' || l === 'en')) exactEn = s;
    else if (!anyEn && l.includes('eng')) anyEn = s;
    if (!exactId && (l.includes('indo') || l === 'id')) exactId = s;
  }
  const enTrack = exactEn || anyEn;
  _currentSubContext.baseSubUrl = (exactId && exactId.url) || (enTrack && enTrack.url) || (subTracks[0] && subTracks[0].url) || '';

  const sel = document.getElementById('movie-sub-track-select');
  if (sel) {
    sel.innerHTML = '';

    const offOpt = document.createElement('option');
    offOpt.value = 'none';
    offOpt.textContent = 'Off';
    sel.appendChild(offOpt);

    let defaultVal = 'none';

    if (enTrack && enTrack.url) {
      const osMergeOpt = document.createElement('option');
      osMergeOpt.value = `os_merge:${enTrack.url}`;
      osMergeOpt.textContent = 'Indonesian (Smart Fansub)';
      sel.appendChild(osMergeOpt);

      const aiOpt = document.createElement('option');
      aiOpt.value = `ai:${enTrack.url}`;
      aiOpt.textContent = 'Indonesian (AI Fansub)';
      sel.appendChild(aiOpt);

      const gtxOpt = document.createElement('option');
      gtxOpt.value = `gtx+:${enTrack.url}`;
      gtxOpt.textContent = 'Indonesian (Auto Translate)';
      sel.appendChild(gtxOpt);

      defaultVal = osMergeOpt.value;
    }

    if (exactId && exactId.url) {
      const idOpt = document.createElement('option');
      idOpt.value = exactId.url;
      idOpt.textContent = `${exactId.lang || exactId.label || 'Indonesian'}`;
      sel.appendChild(idOpt);
      defaultVal = idOpt.value;
    }

    // Track lain dari server stream
    subTracks.forEach((s, idx) => {
      if (s === exactId) return;
      const opt = document.createElement('option');
      opt.value = s.url;
      opt.textContent = s.lang || s.label || `Subtitle ${idx + 1}`;
      sel.appendChild(opt);
    });

    // Option aksi
    const searchOpt = document.createElement('option');
    searchOpt.value = '__search_online__';
    searchOpt.textContent = 'Search Subtitles Online...';
    sel.appendChild(searchOpt);

    const uploadOpt = document.createElement('option');
    uploadOpt.value = '__upload_file__';
    uploadOpt.textContent = 'Upload Subtitle File...';
    sel.appendChild(uploadOpt);

    sel.value = defaultVal;
    loadAndApplySubtitleTrack(defaultVal);
  }

  initSubtitleControlsOnce();
}

function initSubtitleControlsOnce() {
  if (_subControlsInitialized) return;
  _subControlsInitialized = true;

  const sel = document.getElementById('movie-sub-track-select');
  if (sel) {
    sel.addEventListener('change', () => {
      if (typeof window.isAnimeActive === 'function' && !window.isAnimeActive()) {
        return; // Aktif di sesi Movie/Film, serahkan ke movie.js
      }
      const val = sel.value;
      if (val === '__search_online__') {
        sel.value = _currentSubContext.activeTrackValue || 'none';
        openAnimeSubSearchModal();
        return;
      }
      if (val === '__upload_file__') {
        sel.value = _currentSubContext.activeTrackValue || 'none';
        const fi = document.getElementById('movie-sub-file-input');
        if (fi) fi.click();
        return;
      }
      loadAndApplySubtitleTrack(val);
    });
  }

  // Tombol aksi subtitle
  const btnSearch = document.getElementById('movie-sub-btn-search');
  if (btnSearch) {
    btnSearch.addEventListener('click', () => {
      if (typeof window.isAnimeActive === 'function' && !window.isAnimeActive()) return;
      openAnimeSubSearchModal();
    });
  }

  const btnUpload = document.getElementById('movie-sub-btn-upload');
  const fileInput = document.getElementById('movie-sub-file-input');
  if (btnUpload && fileInput) {
    btnUpload.addEventListener('click', () => {
      if (typeof window.isAnimeActive === 'function' && !window.isAnimeActive()) return;
      fileInput.click();
    });
    fileInput.addEventListener('change', () => {
      if (typeof window.isAnimeActive === 'function' && !window.isAnimeActive()) return;
      const file = fileInput.files && fileInput.files[0];
      if (file) handleCustomSubFileUpload(file);
      fileInput.value = '';
    });
  }

  // Tombol Sinkronisasi Waktu
  const btnMinus = document.getElementById('movie-sub-delay-minus');
  if (btnMinus) btnMinus.addEventListener('click', () => {
    if (typeof window.isAnimeActive === 'function' && !window.isAnimeActive()) return;
    adjustAnimeSubDelay(-0.25);
  });

  const btnReset = document.getElementById('movie-sub-delay-reset');
  if (btnReset) btnReset.addEventListener('click', () => {
    if (typeof window.isAnimeActive === 'function' && !window.isAnimeActive()) return;
    setAnimeSubDelay(0.0);
  });

  const btnPlus = document.getElementById('movie-sub-delay-plus');
  if (btnPlus) btnPlus.addEventListener('click', () => {
    if (typeof window.isAnimeActive === 'function' && !window.isAnimeActive()) return;
    adjustAnimeSubDelay(+0.25);
  });

  // Keyboard shortcut listener untuk Delay (, dan .)
  window.addEventListener('keydown', (e) => {
    // Abaikan jika fokus di input / textarea
    const tag = document.activeElement ? document.activeElement.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

    if (typeof window.isAnimeActive === 'function' && !window.isAnimeActive()) return;

    const playerModal = document.getElementById('movie-player-modal');
    const isPlayerOpen = playerModal && playerModal.style.display !== 'none' && !playerModal.classList.contains('hidden');
    if (!isPlayerOpen) return;

    if (e.key === ',' || e.key === '<') {
      e.preventDefault();
      adjustAnimeSubDelay(-0.25);
    } else if (e.key === '.' || e.key === '>') {
      e.preventDefault();
      adjustAnimeSubDelay(+0.25);
    }
  });
}

export function openAnimeSubSearchModal(initialQuery = '') {
  const curTitle = _currentSubContext.title || (_currentAnime ? _currentAnime.title : '') || '';
  const curEp = _currentSubContext.ep || 1;
  const defaultQuery = (initialQuery || `${curTitle} ${curEp}`).trim();

  if (typeof window.openMovieSubSearchModalForced === 'function') {
    window.openMovieSubSearchModalForced(defaultQuery);
  } else if (typeof window.openMovieSubSearchModal === 'function') {
    window.openMovieSubSearchModal(defaultQuery);
  }
}
window.openAnimeSubSearchModal = openAnimeSubSearchModal;

export async function executeAnimeSubSearch(query) {
  const statusEl = document.getElementById('assm-status');
  const listEl = document.getElementById('assm-results-list');
  if (!listEl) return;

  listEl.innerHTML = '';
  if (statusEl) {
    statusEl.classList.remove('hidden');
    statusEl.textContent = 'Mencari subtitle di AnimeTosho & OpenSubtitles...';
  }

  try {
    const inputEl = document.getElementById('assm-search-input');
    const rawInput = (query !== undefined && query !== null && String(query).trim() !== '')
      ? String(query).trim()
      : (inputEl ? inputEl.value.trim() : '');
    const defaultQuery = `${_currentSubContext.title || ''} ${String(_currentSubContext.ep || 1)}`.trim();
    const q = rawInput || defaultQuery;
    const isCustom = Boolean(rawInput && rawInput.toLowerCase() !== defaultQuery.toLowerCase());
    const ep = isCustom ? 0 : (_currentSubContext.ep || 1);
    const slug = isCustom ? '' : (_currentSubContext.slug || '');
    const res = await apiGet(`/subtitles/external?title=${encodeURIComponent(q)}&slug=${encodeURIComponent(slug)}&ep=${encodeURIComponent(ep)}&lang=id&q=${encodeURIComponent(q)}`);

    const items = (res && Array.isArray(res.items)) ? res.items : [];
    if (items.length === 0) {
      if (statusEl) {
        statusEl.innerHTML = `Belum ada subtitle Bahasa Indonesia yang cocok di AnimeTosho maupun OpenSubtitles.<br><button type="button" class="movie-page-btn" id="assm-try-movie-sub" style="margin-top:6px;font-size:11px;padding:4px 10px;background:var(--accent,#3b82f6);color:#fff;border-color:transparent;">🔍 Coba cari di SubDL & Subsource</button>`;
        const tryBtn = document.getElementById('assm-try-movie-sub');
        if (tryBtn) {
          tryBtn.addEventListener('click', () => {
            const m = document.getElementById('anime-sub-search-modal');
            if (m) m.classList.add('hidden');
            if (typeof window.openMovieSubSearchModalForced === 'function') {
              window.openMovieSubSearchModalForced(q);
            }
          });
        }
      }
      return;
    }

    if (statusEl) {
      statusEl.textContent = `Ditemukan ${items.length} rilis subtitle. Klik "Gunakan" untuk menggabungkan dengan stream:`;
    }

    items.forEach(it => {
      const provTag = it.source || (it.id && it.id.startsWith('at_') ? 'AnimeTosho' : 'OpenSubtitles');
      const badgeCls = provTag === 'AnimeTosho' ? 'tosho' : 'opensub';
      const filename = it.filename || `Subtitle #${it.file_id || ''}`;
      const ext = filename.split('.').pop().toUpperCase() || 'SRT';
      const dlText = it.downloads ? ` · ${it.downloads}× unduhan` : '';

      const itemDiv = document.createElement('div');
      itemDiv.className = 'assm-item';
      itemDiv.innerHTML = `
        <div class="assm-info">
          <div class="assm-item-title" title="${uiModule.esc(filename)}">${uiModule.esc(filename)}</div>
          <div class="assm-meta-row">
            <span class="assm-badge ${badgeCls}">${uiModule.esc(provTag)}</span>
            <span class="assm-badge ext">${uiModule.esc(ext)}</span>
            <span class="assm-meta-text">${uiModule.esc(dlText)}</span>
          </div>
        </div>
        <button type="button" class="assm-apply-btn">Gunakan</button>
      `;

      const applyBtn = itemDiv.querySelector('.assm-apply-btn');
      applyBtn.addEventListener('click', async () => {
        applyBtn.disabled = true;
        applyBtn.textContent = 'Proses...';
        showAnimeToast('Mengunduh & menggabungkan subtitle fansub...', 4000);

        try {
          const payload = {
            file_id: it.file_id,
            os_url: it.url,
            backup_url: it.backup_url,
            filename: it.filename,
            cand_lang: 'id',
            lang: 'id',
            source: provTag,
            base_sub_url: _currentSubContext.baseSubUrl || '',
            referer: _currentSubContext.referer || '',
            merge_mode: 'hybrid'
          };

          const mergeRes = await fetch(`${API_BASE}/player/sub_external_merge`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          });
          const mergeJson = await mergeRes.json();

          if (mergeJson && mergeJson.success && mergeJson.data) {
            const data = mergeJson.data;
            const newTrackUrl = data.url;
            const label = `🎯 [${provTag}] ${it.filename || data.label || 'Fansub'}`;

            const sel = document.getElementById('movie-sub-track-select');
            if (sel) {
              const opt = document.createElement('option');
              opt.value = newTrackUrl;
              opt.textContent = label;
              sel.insertBefore(opt, sel.firstChild.nextSibling); // setelah Off
              sel.value = newTrackUrl;
            }

            await loadAndApplySubtitleTrack(newTrackUrl);

            const st = data.stats || {};
            showAnimeToast(`Subtitle ${provTag} dimuat (${data.cues_count} cues, offset ${st.offset || 0}s)`);

            const modal = document.getElementById('anime-sub-search-modal');
            if (modal) modal.classList.add('hidden');
          } else {
            throw new Error((mergeJson && mergeJson.error) || 'Gagal merge subtitle');
          }
        } catch (err) {
          console.error('[anime] merge error:', err);
          showAnimeToast('Gagal memproses subtitle: ' + err.message);
          applyBtn.disabled = false;
          applyBtn.textContent = 'Gunakan';
        }
      });

      listEl.appendChild(itemDiv);
    });
  } catch (err) {
    if (statusEl) statusEl.textContent = 'Terjadi kesalahan saat mencari subtitle: ' + err.message;
  }
}

async function handleCustomSubFileUpload(file) {
  showAnimeToast('Membaca file subtitle...');
  const reader = new FileReader();
  reader.onload = async (e) => {
    try {
      const text = e.target.result;
      showAnimeToast('Mengunggah & memproses format subtitle...');

      const res = await fetch(`${API_BASE}/player/sub_custom`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: text,
          filename: file.name,
          lang: 'id'
        })
      });
      const json = await res.json();

      if (json && json.success && json.data) {
        const data = json.data;
        const newTrackUrl = data.url;
        const label = `📁 [Lokal] ${file.name}`;

        const sel = document.getElementById('movie-sub-track-select');
        if (sel) {
          const opt = document.createElement('option');
          opt.value = newTrackUrl;
          opt.textContent = label;
          sel.insertBefore(opt, sel.firstChild.nextSibling);
          sel.value = newTrackUrl;
        }

        await loadAndApplySubtitleTrack(newTrackUrl);
        showAnimeToast(`Subtitle kustom dimuat: ${data.cues_count} cues`);
      } else {
        throw new Error((json && json.error) || 'Format subtitle tidak didukung');
      }
    } catch (err) {
      console.error('[anime] upload sub error:', err);
      showAnimeToast('Gagal memuat file: ' + err.message);
    }
  };
  reader.readAsText(file);
}

function setupAniSkip(video, slug, epNumber) {
  const skipBtn = document.getElementById('anime-skip-btn');
  const skipLabel = document.getElementById('anime-skip-label');
  if (!skipBtn) return;

  skipBtn.style.display = 'none';
  if (_aniSkipWatcher) clearInterval(_aniSkipWatcher);

  // Fetch AniSkip timestamps from backend
  apiGet(`/aniskip?slug=${encodeURIComponent(slug)}&ep=${epNumber}`).then(data => {
    if (!data || (!data.op && !data.ed)) return;

    const opStart = data.op?.start || 0;
    const opEnd = data.op?.end || 0;
    const edStart = data.ed?.start || 0;
    const edEnd = data.ed?.end || 0;

    let targetTime = 0;

    const checkSkip = () => {
      const cur = video.currentTime;
      if (opStart > 0 && cur >= opStart && cur <= opEnd) {
        skipBtn.style.display = 'inline-flex';
        if (skipLabel) skipLabel.textContent = 'Lewati Opening';
        targetTime = opEnd;
      } else if (edStart > 0 && cur >= edStart && cur <= edEnd) {
        skipBtn.style.display = 'inline-flex';
        if (skipLabel) skipLabel.textContent = 'Lewati Ending';
        targetTime = edEnd;
      } else {
        skipBtn.style.display = 'none';
      }
    };

    video.addEventListener('timeupdate', checkSkip);

    skipBtn.onclick = () => {
      if (targetTime > 0) {
        video.currentTime = targetTime;
        skipBtn.style.display = 'none';
      }
    };

    // Keyboard shortcut 'S'
    window.addEventListener('keydown', (e) => {
      if ((e.key === 's' || e.key === 'S') && skipBtn.style.display !== 'none') {
        e.preventDefault();
        skipBtn.click();
      }
    });
  });
}

function setupProgressSaver(video, slug, epNumber) {
  let lastSaved = 0;
  video.addEventListener('timeupdate', () => {
    const cur = Math.floor(video.currentTime);
    if (cur > 10 && cur - lastSaved >= 15) {
      lastSaved = cur;
      apiPost('/progress', {
        slug: slug,
        episode: epNumber,
        progress: cur,
        duration: Math.floor(video.duration || 0)
      });
    }
  });
}

// ── Bind UI Events ────────────────────────────────────────────────────────
function bindSubnavEvents() {
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('.anime-subtab-btn');
    if (!btn) return;
    const subview = btn.getAttribute('data-subview');
    if (subview) switchSubView(subview);
  });

  // Card and love button click delegation
  document.addEventListener('click', (e) => {
    const loveBtn = e.target.closest('.anime-card .movie-card-btn-love');
    if (loveBtn) {
      e.preventDefault();
      e.stopPropagation();
      const slug = loveBtn.getAttribute('data-slug');
      const id = loveBtn.getAttribute('data-id') || slug;
      const card = loveBtn.closest('.anime-card');
      const title = loveBtn.getAttribute('data-title') || card?.getAttribute('data-title') || 'Anime';
      const posterImg = card?.querySelector('.anime-card-poster');
      const poster = loveBtn.getAttribute('data-poster') || (posterImg ? posterImg.getAttribute('src') : '');

      const itemToSave = {
        id,
        slug,
        title,
        poster,
        type: 'anime',
        isAnime: true
      };

      const willBeLoved = window.movieWatchlist ? window.movieWatchlist.toggleWatchlist(itemToSave) : false;
      document.querySelectorAll(`.movie-card-btn-love[data-slug="${slug}"]`).forEach(b => {
        b.classList.toggle('active', willBeLoved);
        b.innerHTML = willBeLoved ? ANIME_HEART_FILLED : ANIME_HEART_OUTLINE;
        b.title = willBeLoved ? 'Hapus dari Watchlist' : 'Simpan ke Watchlist';
      });
      return;
    }

    const card = e.target.closest('.anime-card');
    if (!card) return;
    const slug = card.getAttribute('data-slug');
    const title = card.getAttribute('data-title');
    const posterImg = card.querySelector('.anime-card-poster');
    const poster = posterImg ? posterImg.getAttribute('src') : '';
    if (slug) openDetail(slug, title, poster);
  });
}

function bindActionEvents() {
  // Source toggle
  const srcBtn = document.getElementById('anime-source-btn');
  const srcLabel = document.getElementById('anime-source-label');
  if (srcBtn) {
    srcBtn.onclick = () => {
      _currentSource = _currentSource === 'hianime' ? 'otakudesu' : 'hianime';
      localStorage.setItem('odysseus_anime_source', _currentSource);
      if (srcLabel) srcLabel.textContent = _currentSource === 'otakudesu' ? 'Otakudesu (ID)' : 'HiAnime';
      loadCurrentSubView();
    };
  }

  // Anime Filter Dropdown Trigger
  const filterDropdown = document.getElementById('anime-filter-dropdown');
  const cfBtn = document.getElementById('anime-btn-cross-filter');
  const filterMenu = document.getElementById('anime-filter-menu');

  if (cfBtn && filterDropdown) {
    cfBtn.onclick = (e) => {
      e.stopPropagation();
      const isOpen = filterDropdown.classList.contains('open');
      document.querySelectorAll('.movie-genre-dropdown.open').forEach(dd => {
        if (dd !== filterDropdown) dd.classList.remove('open');
      });
      filterDropdown.classList.toggle('open', !isOpen);
      cfBtn.setAttribute('aria-expanded', (!isOpen).toString());
    };
  }

  // Cross Filter Chips Selection & Actions inside dropdown
  if (filterMenu) {
    filterMenu.addEventListener('click', (e) => {
      const chip = e.target.closest('.anime-cf-chip');
      if (chip) {
        e.stopPropagation();
        const group = chip.closest('.anime-cf-chips');
        if (group) group.querySelectorAll('.anime-cf-chip').forEach(c => c.classList.remove('active'));
        chip.classList.add('active');
      }
    });

    const applyBtn = document.getElementById('anime-cf-apply-btn');
    if (applyBtn) {
      applyBtn.onclick = (e) => {
        e.stopPropagation();
        _filterParams.sort = filterMenu.querySelector('#anime-cf-sort .active')?.getAttribute('data-val') || 'popularity';
        _filterParams.year = filterMenu.querySelector('#anime-cf-year .active')?.getAttribute('data-val') || '';
        _filterParams.season = filterMenu.querySelector('#anime-cf-season .active')?.getAttribute('data-val') || '';
        _filterParams.month = filterMenu.querySelector('#anime-cf-month .active')?.getAttribute('data-val') || '';
        _filterParams.type = filterMenu.querySelector('#anime-cf-type .active')?.getAttribute('data-val') || '';
        _filterParams.status = filterMenu.querySelector('#anime-cf-status .active')?.getAttribute('data-val') || '';

        updateFilterActiveState();

        if (filterDropdown) {
          filterDropdown.classList.remove('open');
          if (cfBtn) cfBtn.setAttribute('aria-expanded', 'false');
        }
        _page = 1;
        switchSubView('katalog');
      };
    }

    const resetBtn = document.getElementById('anime-cf-reset-btn');
    if (resetBtn) {
      resetBtn.onclick = (e) => {
        e.stopPropagation();
        filterMenu.querySelectorAll('.anime-cf-chips').forEach(group => {
          group.querySelectorAll('.anime-cf-chip').forEach((c, idx) => {
            c.classList.toggle('active', idx === 0);
          });
        });
        _filterParams = { sort: 'popularity', year: '', season: '', month: '', type: '', status: '' };

        updateFilterActiveState();

        if (filterDropdown) {
          filterDropdown.classList.remove('open');
          if (cfBtn) cfBtn.setAttribute('aria-expanded', 'false');
        }
        _page = 1;
        switchSubView('katalog');
      };
    }
  }

  // Anime Genre Dropdown Trigger
  const genreDropdown = document.getElementById('anime-genre-dropdown');
  const genreBtn = document.getElementById('anime-btn-genre');
  if (genreBtn && genreDropdown) {
    genreBtn.onclick = (e) => {
      e.stopPropagation();
      const isOpen = genreDropdown.classList.contains('open');
      document.querySelectorAll('.movie-genre-dropdown.open').forEach(dd => {
        if (dd !== genreDropdown) dd.classList.remove('open');
      });
      genreDropdown.classList.toggle('open', !isOpen);
      genreBtn.setAttribute('aria-expanded', (!isOpen).toString());
    };
  }

  // Anime Genre Menu Selection
  const genreMenu = document.getElementById('anime-genre-menu');
  if (genreMenu) {
    genreMenu.addEventListener('click', (e) => {
      const item = e.target.closest('.movie-genre-item');
      if (!item) return;
      const slug = item.getAttribute('data-slug') || '';
      _activeGenre = slug;
      const activeLabel = document.getElementById('anime-active-genre-label');
      if (activeLabel) activeLabel.textContent = slug ? item.textContent.trim() : 'Semua Genre';
      if (genreDropdown) {
        genreDropdown.classList.remove('open');
        if (genreBtn) genreBtn.setAttribute('aria-expanded', 'false');
      }
      _page = 1;
      switchSubView('katalog');
      renderGenreGrid(_allGenres);
    });
  }

  // Close Anime Dropdowns on outside click or Escape
  document.addEventListener('click', (e) => {
    if (genreDropdown && !genreDropdown.contains(e.target)) {
      genreDropdown.classList.remove('open');
      if (genreBtn) genreBtn.setAttribute('aria-expanded', 'false');
    }
    if (filterDropdown && !filterDropdown.contains(e.target)) {
      filterDropdown.classList.remove('open');
      if (cfBtn) cfBtn.setAttribute('aria-expanded', 'false');
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (genreDropdown && genreDropdown.classList.contains('open')) {
        genreDropdown.classList.remove('open');
        if (genreBtn) genreBtn.setAttribute('aria-expanded', 'false');
      }
      if (filterDropdown && filterDropdown.classList.contains('open')) {
        filterDropdown.classList.remove('open');
        if (cfBtn) cfBtn.setAttribute('aria-expanded', 'false');
      }
    }
  });

  // Pagination Next / Prev
  const prevBtn = document.getElementById('anime-prev-page');
  const nextBtn = document.getElementById('anime-next-page');
  if (prevBtn) {
    prevBtn.onclick = () => {
      if (_page > 1) {
        _page--;
        loadCurrentSubView();
      }
    };
  }
  if (nextBtn) {
    nextBtn.onclick = () => {
      if (_page < _totalPages) {
        _page++;
        loadCurrentSubView();
      }
    };
  }
}

function updatePaginationUI() {
  const prevBtn = document.getElementById('anime-prev-page');
  const nextBtn = document.getElementById('anime-next-page');
  const indicator = document.getElementById('anime-page-indicator');
  if (prevBtn) prevBtn.disabled = _page <= 1;
  if (nextBtn) nextBtn.disabled = _page >= _totalPages;
  if (indicator) indicator.textContent = `Page ${_page} of ${_totalPages}`;
}

function bindScheduleEvents() {
  const schedBar = document.getElementById('anime-schedule-days-bar');
  if (!schedBar) return;

  schedBar.addEventListener('click', (e) => {
    const chip = e.target.closest('.anime-day-chip');
    if (!chip) return;
    schedBar.querySelectorAll('.anime-day-chip').forEach(c => c.classList.remove('active'));
    chip.classList.add('active');
    _scheduleDay = chip.getAttribute('data-day') || 'today';
    loadCurrentSubView();
  });
}

function bindModalEvents() {
  // Modal Close buttons
  document.querySelectorAll('.anime-modal-close-btn').forEach(btn => {
    btn.onclick = (e) => {
      const modal = e.target.closest('.anime-modal-overlay');
      if (modal) modal.classList.add('hidden');
    };
  });

  // Modal backdrop click
  document.querySelectorAll('.anime-modal-overlay').forEach(overlay => {
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.classList.add('hidden');
    });
  });

}

function updateFilterActiveState() {
  const cfBtn = document.getElementById('anime-btn-cross-filter');
  const label = document.getElementById('anime-active-filter-label');
  const hasActive = Boolean(
    (_filterParams.sort && _filterParams.sort !== 'popularity') ||
    _filterParams.year ||
    _filterParams.season ||
    _filterParams.month ||
    _filterParams.type ||
    _filterParams.status
  );
  if (cfBtn) cfBtn.classList.toggle('active', hasActive);
  if (label) label.textContent = hasActive ? 'Filter (Active)' : 'Filter';
}

async function loadGenres() {
  const data = await apiGet('/genres');
  if (data && Array.isArray(data.list)) {
    _allGenres = data.list;
    renderGenreGrid(data.list);
  }
}

function renderGenreGrid(list) {
  const container = document.getElementById('anime-genre-menu');
  if (!container) return;
  const items = [
    `<button type="button" class="movie-genre-item ${!_activeGenre ? 'active' : ''}" data-slug="">
      <span>All Genres</span>
    </button>`
  ];
  (list || []).forEach(g => {
    const slug = g.slug || '';
    const title = g.title || g.slug;
    const isActive = _activeGenre === slug;
    items.push(`
      <button type="button" class="movie-genre-item ${isActive ? 'active' : ''}" data-slug="${uiModule.esc(slug)}">
        <span>${uiModule.esc(title)}</span>
      </button>
    `);
  });
  container.innerHTML = items.join('');
}

export function setGenre(slug, label = '') {
  _activeGenre = slug || '';
  const activeLabel = document.getElementById('anime-active-genre-label');
  if (activeLabel) activeLabel.textContent = slug ? (label || slug) : 'All Genres';
  _page = 1;
  switchSubView('katalog');
  renderGenreGrid(_allGenres);
}

const animeModule = {
  init,
  open,
  search,
  openDetail,
  playAnimeEpisode,
  openAnimeSubSearchModal,
  executeAnimeSubSearch,
  handleCustomSubFileUpload,
  adjustAnimeSubDelay,
  setAnimeSubDelay,
  setGenre,
};

export default animeModule;
window.animeModule = animeModule;
window.setAnimeGenre = setGenre;
window.handleCustomSubFileUpload = handleCustomSubFileUpload;
window.handleAnimeCustomSubFileUpload = handleCustomSubFileUpload;
window.adjustAnimeSubDelay = adjustAnimeSubDelay;
window.setAnimeSubDelay = setAnimeSubDelay;
