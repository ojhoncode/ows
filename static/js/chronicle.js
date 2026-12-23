/**
 * Chronicle Module — Personal journal / memoir stories with embedded music & photo gallery.
 *
 * Fully draggable and resizable window integrated with Odysseus modal system.
 *
 * Layout per-entry (read mode):
 *   [1] Header: Cover image + title + mood + date + location + tags
 *   [2] Music Player: Embedded audio soundtrack at top (plays while reading)
 *   [3] Story Text: Narrative content (rich text / markdown)
 *   [4] Photo Gallery: Memory photos grid at bottom
 */

import * as Modals from './modalManager.js';
import { makeWindowDraggable } from './windowDrag.js';

const API = window.location.origin;
let _open = false;
let _entries = [];
let _activeId = null;
let _editMode = false;
let _audioEl = null;       // Active <audio> element
let _searchQuery = '';
let _filterTag = null;
let _filterMood = null;

// ── Build Modal ────────────────────────────────────────────────────────

function _buildModal() {
  let modal = document.getElementById('chronicle-modal');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'chronicle-modal';
  modal.className = 'modal hidden';

  modal.innerHTML = `
    <div class="modal-content chronicle-modal-content" role="dialog" aria-label="Chronicle" style="width:min(1180px, 92vw); height:min(840px, 86vh); max-height:90vh; padding:0; display:flex; flex-direction:column; overflow:hidden; background:var(--panel);">
      <div class="modal-header chronicle-modal-header" id="chronicle-drag-handle" style="padding:10px 16px; margin-bottom:0; border-bottom:1px solid var(--border); background:inherit; display:flex; align-items:center; justify-content:space-between; flex-shrink:0;">
        <h4 class="modal-title" style="display:flex; align-items:center; gap:8px; font-size:14px; font-weight:600; margin:0; color:var(--fg);">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="color:var(--accent, var(--red));">
            <path d="M12 20h9"/>
            <path d="M16.376 3.622a1 1 0 0 1 3.002 3.002L7.368 18.635a2 2 0 0 1-.855.506l-2.872.838.838-2.872a2 2 0 0 1 .506-.855z"/>
            <path d="m15 5 3 3"/>
          </svg>
          Chronicle
          <span style="font-size:10px; font-weight:400; opacity:0.6; color:var(--color-muted, #888);">Stories & Memories</span>
        </h4>
        <div style="display:flex; align-items:center; gap:6px;">
          <button type="button" class="section-header-btn" id="chronicle-new-btn" title="Tulis Cerita Baru" style="display:inline-flex; align-items:center; justify-content:center; width:26px; height:26px; padding:0; border-radius:5px; background:color-mix(in srgb, var(--accent, var(--red)) 15%, transparent); border:1px solid color-mix(in srgb, var(--accent, var(--red)) 30%, transparent); color:var(--accent, var(--red)); cursor:pointer;">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          </button>
          <button type="button" class="close-btn" id="chronicle-close-btn" title="Close" style="background:transparent; border:none; color:var(--fg); cursor:pointer; font-size:14px; opacity:0.75; padding:4px;">✖</button>
        </div>
      </div>

      <div class="modal-body chronicle-body" style="flex:1; display:flex; overflow:hidden; padding:0; background:var(--bg);">
        <div class="chronicle-sidebar-list" id="chronicle-list-pane">
          <div class="chronicle-search-bar">
            <input type="text" id="chronicle-search" placeholder="Cari cerita atau memori..." autocomplete="off" />
          </div>
          <div class="chronicle-entries-list" id="chronicle-entries-list"></div>
        </div>
        <div class="chronicle-content" id="chronicle-content-pane">
          <div class="chronicle-empty-state" id="chronicle-empty-state">
            <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" opacity="0.35"><path d="M12 20h9"/><path d="M16.376 3.622a1 1 0 0 1 3.002 3.002L7.368 18.635a2 2 0 0 1-.855.506l-2.872.838.838-2.872a2 2 0 0 1 .506-.855z"/><path d="m15 5 3 3"/></svg>
            <p>Ruang memori dan kisah Anda.</p>
            <button class="chronicle-btn-primary" id="chronicle-empty-new">Tulis Cerita Pertama</button>
          </div>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  // Wire up window dragging & auto-resizing
  try {
    const content = modal.querySelector('.modal-content');
    const header = modal.querySelector('.modal-header');
    makeWindowDraggable(modal, { content, header });
  } catch (err) {
    console.error('Chronicle: makeWindowDraggable failed', err);
  }

  // Events
  modal.querySelector('#chronicle-close-btn').addEventListener('click', closePanel);
  modal.querySelector('#chronicle-new-btn').addEventListener('click', () => _createNewEntry());
  modal.querySelector('#chronicle-empty-new')?.addEventListener('click', () => _createNewEntry());
  
  const searchInput = modal.querySelector('#chronicle-search');
  searchInput.addEventListener('input', (e) => {
    _searchQuery = e.target.value;
    _renderEntryList();
  });

  // ModalManager registration
  Modals.register('chronicle-modal', {
    railBtnId: 'sidebar-chronicle-btn',
    restoreFn: () => {
      openPanel();
    },
    closeFn: () => {
      closePanel();
    },
  });

  return modal;
}

// ── Open / Close ───────────────────────────────────────────────────────

async function openPanel() {
  if (_open) return;
  _open = true;
  const modal = _buildModal();
  modal.classList.remove('hidden', 'modal-minimized');
  document.body.classList.add('chronicle-view');
  document.getElementById('sidebar-chronicle-btn')?.classList.add('active');
  await _fetchEntries();
  _renderEntryList();
}

function closePanel() {
  _open = false;
  _stopAudio();
  _activeId = null;
  _editMode = false;
  const modal = document.getElementById('chronicle-modal');
  if (modal) {
    modal.classList.add('hidden');
    modal.remove();
  }
  document.body.classList.remove('chronicle-view');
  document.getElementById('sidebar-chronicle-btn')?.classList.remove('active');
  try { Modals.unregister('chronicle-modal'); } catch (_) {}
}

function togglePanel() {
  _open ? closePanel() : openPanel();
}

function isPanelOpen() { return _open; }


// ── Data fetching ──────────────────────────────────────────────────────

async function _fetchEntries() {
  try {
    const params = new URLSearchParams();
    if (_searchQuery) params.set('search', _searchQuery);
    if (_filterTag) params.set('tag', _filterTag);
    if (_filterMood) params.set('mood', _filterMood);
    const res = await fetch(`${API}/api/chronicles?${params}`);
    if (!res.ok) throw new Error(res.statusText);
    const data = await res.json();
    _entries = data.entries || [];
  } catch (err) {
    console.error('Chronicle: fetch failed', err);
    _entries = [];
  }
}

async function _fetchEntry(id) {
  try {
    const res = await fetch(`${API}/api/chronicles/${id}`);
    if (!res.ok) throw new Error(res.statusText);
    return await res.json();
  } catch (err) {
    console.error('Chronicle: fetch entry failed', err);
    return null;
  }
}


// ── Entry List (Left Pane) ─────────────────────────────────────────────

function _renderEntryList() {
  const container = document.getElementById('chronicle-entries-list');
  if (!container) return;

  let filtered = _entries;
  if (_searchQuery) {
    const q = _searchQuery.toLowerCase();
    filtered = filtered.filter(e =>
      (e.title || '').toLowerCase().includes(q) ||
      (e.tags || '').toLowerCase().includes(q) ||
      (e.location || '').toLowerCase().includes(q)
    );
  }

  if (!filtered.length) {
    container.innerHTML = `<div class="chronicle-no-entries">Belum ada cerita</div>`;
    return;
  }

  container.innerHTML = filtered.map(e => {
    const date = e.entry_date ? new Date(e.entry_date).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
    const hasAudio = e.audio_tracks && e.audio_tracks.length > 0;
    const hasPhotos = e.gallery && e.gallery.length > 0;
    const active = e.id === _activeId ? 'active' : '';
    const pinned = e.is_pinned ? '<span class="chronicle-pin-badge">📌</span>' : '';
    const draft = e.is_draft ? '<span class="chronicle-draft-badge">Draft</span>' : '';
    const mood = e.mood ? `<span class="chronicle-mood-badge">${e.mood}</span>` : '';

    return `
      <div class="chronicle-entry-item ${active}" data-id="${e.id}">
        <div class="chronicle-entry-item-header">
          <span class="chronicle-entry-title">${_escHtml(e.title || 'Tanpa Judul')}</span>
          ${pinned}
        </div>
        <div class="chronicle-entry-meta">
          <span class="chronicle-entry-date">${date}</span>
          ${mood}
          ${draft}
          ${hasAudio ? '<span class="chronicle-media-icon" title="Ada musik">♫</span>' : ''}
          ${hasPhotos ? '<span class="chronicle-media-icon" title="Ada foto">📷</span>' : ''}
        </div>
        ${e.excerpt ? `<div class="chronicle-entry-excerpt">${_escHtml(e.excerpt.slice(0, 80))}</div>` : ''}
      </div>
    `;
  }).join('');

  container.querySelectorAll('.chronicle-entry-item').forEach(el => {
    el.addEventListener('click', () => {
      const id = el.dataset.id;
      _openEntry(id);
    });
  });
}


// ── Entry View (Right Pane — Immersive Reading) ────────────────────────

async function _openEntry(id) {
  _activeId = id;
  _editMode = false;
  _renderEntryList(); // highlight active

  const entry = await _fetchEntry(id);
  if (!entry) return;

  const pane = document.getElementById('chronicle-content-pane');
  if (!pane) return;

  const emptyState = document.getElementById('chronicle-empty-state');
  if (emptyState) emptyState.style.display = 'none';

  const date = entry.entry_date ? new Date(entry.entry_date).toLocaleDateString('id-ID', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
  }) : '';
  const tags = (entry.tags || '').split(',').map(t => t.trim()).filter(Boolean);
  const audioTracks = entry.audio_tracks || [];
  const gallery = entry.gallery || [];

  pane.innerHTML = `
    <div class="chronicle-view-scroll">
      <!-- [1] HEADER & COVER -->
      <div class="chronicle-view-header ${entry.cover_image ? 'has-cover' : ''}">
        ${entry.cover_image ? `<img class="chronicle-cover-img" src="${API}/api/chronicles/media/images/${entry.cover_image}" alt="Cover" />` : ''}
        <div class="chronicle-view-header-overlay">
          <h1 class="chronicle-view-title">${_escHtml(entry.title || 'Tanpa Judul')}</h1>
          <div class="chronicle-view-meta">
            ${entry.mood ? `<span class="chronicle-view-mood">${entry.mood}</span>` : ''}
            ${date ? `<span class="chronicle-view-date">${date}</span>` : ''}
            ${entry.location ? `<span class="chronicle-view-location">📍 ${_escHtml(entry.location)}</span>` : ''}
          </div>
          ${tags.length ? `<div class="chronicle-view-tags">${tags.map(t => `<span class="chronicle-tag">#${_escHtml(t)}</span>`).join('')}</div>` : ''}
        </div>
      </div>

      <!-- [2] MUSIC PLAYER (TOP) -->
      ${audioTracks.length ? `
      <div class="chronicle-music-section">
        <div class="chronicle-music-label">♫ Soundtrack / Musik Pengiring</div>
        <div class="chronicle-music-list" id="chronicle-audio-list">
          ${audioTracks.map((t, i) => `
            <div class="chronicle-audio-track" data-idx="${i}" data-url="${API}/api/chronicles/media/audio/${t.filename}">
              <button class="chronicle-play-btn" data-idx="${i}" title="Putar">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>
              </button>
              <span class="chronicle-track-title">${_escHtml(t.title || t.filename)}</span>
              <span class="chronicle-track-duration">${t.duration || ''}</span>
            </div>
          `).join('')}
        </div>
        <div class="chronicle-player-bar" id="chronicle-player-bar" style="display:none;">
          <div class="chronicle-player-info">
            <span class="chronicle-player-now" id="chronicle-player-now">—</span>
          </div>
          <div class="chronicle-player-controls">
            <button class="chronicle-player-play-pause" id="chronicle-player-playpause" title="Play/Pause">
              <svg id="chronicle-icon-play" width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>
              <svg id="chronicle-icon-pause" width="15" height="15" viewBox="0 0 24 24" fill="currentColor" style="display:none"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>
            </button>
            <span class="chronicle-player-time" id="chronicle-player-time">0:00 / 0:00</span>
            <input type="range" class="chronicle-player-seek" id="chronicle-player-seek" min="0" max="100" value="0" />
            <input type="range" class="chronicle-player-volume" id="chronicle-player-volume" min="0" max="100" value="80" title="Volume" />
          </div>
        </div>
      </div>
      ` : ''}

      <!-- [3] STORY TEXT (MIDDLE) -->
      <div class="chronicle-story-text" id="chronicle-story-text">
        ${entry.content ? _renderMarkdown(entry.content) : '<p class="chronicle-no-content">Belum ada cerita tertulis. Klik Edit untuk mulai menulis.</p>'}
      </div>

      <!-- [4] PHOTO GALLERY (BOTTOM) -->
      ${gallery.length ? `
      <div class="chronicle-gallery-section">
        <div class="chronicle-gallery-label">📷 Foto Kenangan (${gallery.length})</div>
        <div class="chronicle-gallery-grid" id="chronicle-gallery-grid">
          ${gallery.map((p, i) => `
            <div class="chronicle-gallery-item" data-idx="${i}">
              <img src="${API}/api/chronicles/media/images/${p.filename}" alt="${_escHtml(p.caption || '')}" loading="lazy" />
              ${p.caption ? `<span class="chronicle-gallery-caption">${_escHtml(p.caption)}</span>` : ''}
            </div>
          `).join('')}
        </div>
      </div>
      ` : ''}

      <!-- Actions -->
      <div class="chronicle-view-actions">
        <button class="chronicle-btn-secondary" id="chronicle-edit-btn">✏️ Edit Cerita</button>
        <button class="chronicle-btn-danger" id="chronicle-delete-btn">🗑 Hapus</button>
      </div>
    </div>
  `;

  // Audio player events
  _bindAudioPlayer(pane, audioTracks);
  // Gallery lightbox
  _bindGalleryLightbox(pane, gallery);
  // Edit button
  pane.querySelector('#chronicle-edit-btn')?.addEventListener('click', () => _openEditor(entry));
  // Delete
  pane.querySelector('#chronicle-delete-btn')?.addEventListener('click', () => _deleteEntry(entry.id));
}


// ── Audio Player ───────────────────────────────────────────────────────

function _bindAudioPlayer(pane, tracks) {
  if (!tracks.length) return;

  const playBtns = pane.querySelectorAll('.chronicle-play-btn');
  const playerBar = pane.querySelector('#chronicle-player-bar');
  const playPause = pane.querySelector('#chronicle-player-playpause');
  const seekBar = pane.querySelector('#chronicle-player-seek');
  const volBar = pane.querySelector('#chronicle-player-volume');
  const timeDisplay = pane.querySelector('#chronicle-player-time');
  const nowDisplay = pane.querySelector('#chronicle-player-now');
  const iconPlay = pane.querySelector('#chronicle-icon-play');
  const iconPause = pane.querySelector('#chronicle-icon-pause');

  function playTrack(idx) {
    const trackEl = pane.querySelector(`.chronicle-audio-track[data-idx="${idx}"]`);
    if (!trackEl) return;
    const url = trackEl.dataset.url;
    const title = tracks[idx]?.title || tracks[idx]?.filename || 'Track';

    _stopAudio();
    _audioEl = new Audio(url);
    _audioEl.volume = (volBar?.value || 80) / 100;
    _audioEl.play().catch(() => {});

    if (playerBar) playerBar.style.display = 'flex';
    if (nowDisplay) nowDisplay.textContent = title;
    if (iconPlay) iconPlay.style.display = 'none';
    if (iconPause) iconPause.style.display = '';

    // Highlight active
    pane.querySelectorAll('.chronicle-audio-track').forEach(el => el.classList.remove('playing'));
    trackEl.classList.add('playing');

    _audioEl.addEventListener('timeupdate', () => {
      if (!_audioEl) return;
      const cur = _audioEl.currentTime;
      const dur = _audioEl.duration || 0;
      if (timeDisplay) timeDisplay.textContent = `${_fmtTime(cur)} / ${_fmtTime(dur)}`;
      if (seekBar && dur) seekBar.value = (cur / dur) * 100;
    });
    _audioEl.addEventListener('ended', () => {
      if (iconPlay) iconPlay.style.display = '';
      if (iconPause) iconPause.style.display = 'none';
    });
  }

  playBtns.forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      playTrack(parseInt(btn.dataset.idx));
    });
  });

  playPause?.addEventListener('click', () => {
    if (!_audioEl) return;
    if (_audioEl.paused) {
      _audioEl.play();
      if (iconPlay) iconPlay.style.display = 'none';
      if (iconPause) iconPause.style.display = '';
    } else {
      _audioEl.pause();
      if (iconPlay) iconPlay.style.display = '';
      if (iconPause) iconPause.style.display = 'none';
    }
  });

  seekBar?.addEventListener('input', () => {
    if (!_audioEl || !_audioEl.duration) return;
    _audioEl.currentTime = (_audioEl.duration * seekBar.value) / 100;
  });

  volBar?.addEventListener('input', () => {
    if (_audioEl) _audioEl.volume = volBar.value / 100;
  });
}

function _stopAudio() {
  if (_audioEl) {
    _audioEl.pause();
    _audioEl.src = '';
    _audioEl = null;
  }
}

function _fmtTime(sec) {
  if (!sec || isNaN(sec)) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}


// ── Gallery Lightbox ───────────────────────────────────────────────────

function _bindGalleryLightbox(pane, gallery) {
  pane.querySelectorAll('.chronicle-gallery-item img').forEach((img, i) => {
    img.addEventListener('click', () => _showLightbox(gallery, i));
  });
}

function _showLightbox(gallery, idx) {
  const overlay = document.createElement('div');
  overlay.className = 'chronicle-lightbox';
  let current = idx;

  function render() {
    const p = gallery[current];
    overlay.innerHTML = `
      <div class="chronicle-lightbox-backdrop"></div>
      <div class="chronicle-lightbox-content">
        <img src="${API}/api/chronicles/media/images/${p.filename}" alt="${_escHtml(p.caption || '')}" />
        ${p.caption ? `<div class="chronicle-lightbox-caption">${_escHtml(p.caption)}</div>` : ''}
        <div class="chronicle-lightbox-nav">
          ${current > 0 ? '<button class="chronicle-lb-prev">‹</button>' : ''}
          <span class="chronicle-lb-count">${current + 1} / ${gallery.length}</span>
          ${current < gallery.length - 1 ? '<button class="chronicle-lb-next">›</button>' : ''}
        </div>
        <button class="chronicle-lb-close">✕</button>
      </div>
    `;
    overlay.querySelector('.chronicle-lightbox-backdrop')?.addEventListener('click', () => overlay.remove());
    overlay.querySelector('.chronicle-lb-close')?.addEventListener('click', () => overlay.remove());
    overlay.querySelector('.chronicle-lb-prev')?.addEventListener('click', () => { current--; render(); });
    overlay.querySelector('.chronicle-lb-next')?.addEventListener('click', () => { current++; render(); });
  }

  render();
  document.body.appendChild(overlay);
  const escHandler = (e) => { if (e.key === 'Escape') { overlay.remove(); document.removeEventListener('keydown', escHandler); } };
  document.addEventListener('keydown', escHandler);
}


// ── Editor Mode ────────────────────────────────────────────────────────

function _openEditor(entry) {
  _editMode = true;
  const pane = document.getElementById('chronicle-content-pane');
  if (!pane) return;

  const tags = (entry.tags || '').split(',').map(t => t.trim()).filter(Boolean).join(', ');
  const audioTracks = entry.audio_tracks || [];
  const gallery = entry.gallery || [];

  pane.innerHTML = `
    <div class="chronicle-editor-scroll">
      <div class="chronicle-editor-section">
        <label>Judul Cerita</label>
        <input type="text" class="chronicle-input" id="ce-title" value="${_escAttr(entry.title || '')}" placeholder="Masukkan judul kisah..." />
      </div>

      <div class="chronicle-editor-row">
        <div class="chronicle-editor-section" style="flex:1">
          <label>Tanggal Kejadian</label>
          <input type="date" class="chronicle-input" id="ce-date" value="${entry.entry_date ? entry.entry_date.split('T')[0] : ''}" />
        </div>
        <div class="chronicle-editor-section" style="flex:1">
          <label>Mood / Suasana</label>
          <select class="chronicle-input" id="ce-mood">
            <option value="">— Pilih Mood —</option>
            ${['🌅 Peaceful','⚡ Inspired','☕ Cozy','💭 Nostalgic','🎸 Energetic','🌧️ Melancholic','🎉 Joyful','🌿 Calm','❤️ Romantic','🔥 Passionate'].map(m =>
              `<option value="${m}" ${entry.mood === m ? 'selected' : ''}>${m}</option>`
            ).join('')}
          </select>
        </div>
      </div>

      <div class="chronicle-editor-row">
        <div class="chronicle-editor-section" style="flex:1">
          <label>Lokasi (Opsional)</label>
          <input type="text" class="chronicle-input" id="ce-location" value="${_escAttr(entry.location || '')}" placeholder="Di mana memori terjadi?" />
        </div>
        <div class="chronicle-editor-section" style="flex:1">
          <label>Tag (pisahkan dengan koma)</label>
          <input type="text" class="chronicle-input" id="ce-tags" value="${_escAttr(tags)}" placeholder="liburan, pantai, musik, reuni" />
        </div>
      </div>

      <!-- Cover Image -->
      <div class="chronicle-editor-section">
        <label>Foto Cover</label>
        <div class="chronicle-cover-upload" id="ce-cover-area">
          ${entry.cover_image ? `<img class="chronicle-cover-preview" src="${API}/api/chronicles/media/images/${entry.cover_image}" />` : ''}
          <button type="button" class="chronicle-btn-secondary chronicle-upload-btn" id="ce-cover-btn">📷 ${entry.cover_image ? 'Ganti Cover' : 'Pilih Foto Cover'}</button>
          <input type="file" id="ce-cover-input" accept="image/*" style="display:none" />
        </div>
      </div>

      <!-- Audio Tracks -->
      <div class="chronicle-editor-section">
        <label>♫ Soundtrack / Lagu Pengiring</label>
        <div class="chronicle-audio-editor" id="ce-audio-list">
          ${audioTracks.map((t, i) => `
            <div class="chronicle-audio-edit-item" data-idx="${i}">
              <span>♫ ${_escHtml(t.title || t.filename)}</span>
              <button type="button" class="chronicle-btn-tiny chronicle-remove-audio" data-idx="${i}" title="Hapus">✕</button>
            </div>
          `).join('')}
        </div>
        <button type="button" class="chronicle-btn-secondary chronicle-upload-btn" id="ce-audio-btn">🎵 Tambah Musik / Audio</button>
        <input type="file" id="ce-audio-input" accept="audio/*" style="display:none" />
      </div>

      <!-- Story Content -->
      <div class="chronicle-editor-section">
        <label>Teks Cerita</label>
        <div class="chronicle-editor-toolbar">
          <button type="button" class="chronicle-tb-btn" data-cmd="bold" title="Bold"><b>B</b></button>
          <button type="button" class="chronicle-tb-btn" data-cmd="italic" title="Italic"><i>I</i></button>
          <button type="button" class="chronicle-tb-btn" data-cmd="insertUnorderedList" title="List">☰</button>
          <button type="button" class="chronicle-tb-btn" data-cmd="formatBlock" data-val="h2" title="Heading">H</button>
          <button type="button" class="chronicle-tb-btn" data-cmd="formatBlock" data-val="blockquote" title="Quote">❝</button>
        </div>
        <div class="chronicle-editor-content" id="ce-content" contenteditable="true" placeholder="Tuliskan kisah dan pengalaman Anda di sini...">${entry.content || ''}</div>
      </div>

      <!-- Gallery Photos -->
      <div class="chronicle-editor-section">
        <label>📷 Foto-foto Kenangan</label>
        <div class="chronicle-gallery-editor" id="ce-gallery-list">
          ${gallery.map((p, i) => `
            <div class="chronicle-gallery-edit-item" data-idx="${i}">
              <img src="${API}/api/chronicles/media/images/${p.filename}" />
              <input type="text" class="chronicle-gallery-caption-input" data-idx="${i}" value="${_escAttr(p.caption || '')}" placeholder="Keterangan foto..." />
              <button type="button" class="chronicle-btn-tiny chronicle-remove-photo" data-idx="${i}" title="Hapus">✕</button>
            </div>
          `).join('')}
        </div>
        <button type="button" class="chronicle-btn-secondary chronicle-upload-btn" id="ce-photo-btn">📷 Unggah Foto Kenangan</button>
        <input type="file" id="ce-photo-input" accept="image/*" multiple style="display:none" />
      </div>

      <div class="chronicle-editor-actions">
        <button type="button" class="chronicle-btn-secondary" id="ce-cancel-btn">Batal</button>
        <button type="button" class="chronicle-btn-primary" id="ce-save-btn">💾 Simpan Cerita</button>
      </div>
    </div>
  `;

  let currentAudio = [...audioTracks];
  let currentGallery = [...gallery];
  let currentCover = entry.cover_image || null;

  // Toolbar
  pane.querySelectorAll('.chronicle-tb-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      const cmd = btn.dataset.cmd;
      const val = btn.dataset.val || null;
      document.execCommand(cmd, false, val);
    });
  });

  // Cover upload
  const coverBtn = pane.querySelector('#ce-cover-btn');
  const coverInput = pane.querySelector('#ce-cover-input');
  coverBtn?.addEventListener('click', () => coverInput?.click());
  coverInput?.addEventListener('change', async () => {
    const file = coverInput.files[0];
    if (!file) return;
    const fd = new FormData();
    fd.append('file', file);
    fd.append('entry_id', entry.id);
    try {
      const res = await fetch(`${API}/api/chronicles/upload/cover`, { method: 'POST', body: fd });
      const data = await res.json();
      if (data.ok) {
        currentCover = data.filename;
        const area = pane.querySelector('#ce-cover-area');
        const existing = area.querySelector('.chronicle-cover-preview');
        if (existing) existing.src = `${API}/api/chronicles/media/images/${data.filename}`;
        else {
          const img = document.createElement('img');
          img.className = 'chronicle-cover-preview';
          img.src = `${API}/api/chronicles/media/images/${data.filename}`;
          area.prepend(img);
        }
        coverBtn.textContent = '📷 Ganti Cover';
      }
    } catch (err) { console.error('Cover upload failed', err); }
  });

  // Audio upload
  const audioBtn = pane.querySelector('#ce-audio-btn');
  const audioInput = pane.querySelector('#ce-audio-input');
  audioBtn?.addEventListener('click', () => audioInput?.click());
  audioInput?.addEventListener('change', async () => {
    const file = audioInput.files[0];
    if (!file) return;
    const fd = new FormData();
    fd.append('file', file);
    try {
      const res = await fetch(`${API}/api/chronicles/upload/audio`, { method: 'POST', body: fd });
      const data = await res.json();
      if (data.ok) {
        currentAudio.push({ title: data.title, filename: data.filename });
        _rerenderAudioList(pane, currentAudio);
      }
    } catch (err) { console.error('Audio upload failed', err); }
  });

  // Remove audio handler (delegated)
  pane.querySelector('#ce-audio-list')?.addEventListener('click', (e) => {
    const rmBtn = e.target.closest('.chronicle-remove-audio');
    if (rmBtn) {
      const idx = parseInt(rmBtn.dataset.idx);
      currentAudio.splice(idx, 1);
      _rerenderAudioList(pane, currentAudio);
    }
  });

  // Photo upload
  const photoBtn = pane.querySelector('#ce-photo-btn');
  const photoInput = pane.querySelector('#ce-photo-input');
  photoBtn?.addEventListener('click', () => photoInput?.click());
  photoInput?.addEventListener('change', async () => {
    const files = Array.from(photoInput.files || []);
    for (const file of files) {
      const fd = new FormData();
      fd.append('file', file);
      try {
        const res = await fetch(`${API}/api/chronicles/upload/image`, { method: 'POST', body: fd });
        const data = await res.json();
        if (data.ok) {
          currentGallery.push({ filename: data.filename, caption: '' });
        }
      } catch (err) { console.error('Photo upload failed', err); }
    }
    _rerenderGalleryList(pane, currentGallery);
  });

  // Remove photo handler (delegated)
  pane.querySelector('#ce-gallery-list')?.addEventListener('click', (e) => {
    const rmBtn = e.target.closest('.chronicle-remove-photo');
    if (rmBtn) {
      const idx = parseInt(rmBtn.dataset.idx);
      currentGallery.splice(idx, 1);
      _rerenderGalleryList(pane, currentGallery);
    }
  });

  // Cancel
  pane.querySelector('#ce-cancel-btn')?.addEventListener('click', () => _openEntry(entry.id));

  // Save
  pane.querySelector('#ce-save-btn')?.addEventListener('click', async () => {
    pane.querySelectorAll('.chronicle-gallery-caption-input').forEach(inp => {
      const idx = parseInt(inp.dataset.idx);
      if (currentGallery[idx]) currentGallery[idx].caption = inp.value;
    });

    const body = {
      title: pane.querySelector('#ce-title')?.value || 'Tanpa Judul',
      content: pane.querySelector('#ce-content')?.innerHTML || '',
      mood: pane.querySelector('#ce-mood')?.value || null,
      location: pane.querySelector('#ce-location')?.value || null,
      tags: pane.querySelector('#ce-tags')?.value || null,
      entry_date: pane.querySelector('#ce-date')?.value || null,
      audio_tracks: JSON.stringify(currentAudio),
      gallery: JSON.stringify(currentGallery),
      is_draft: false,
    };

    try {
      const res = await fetch(`${API}/api/chronicles/${entry.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (data.ok) {
        await _fetchEntries();
        _renderEntryList();
        _openEntry(entry.id);
      }
    } catch (err) { console.error('Save failed', err); }
  });
}

function _rerenderAudioList(pane, tracks) {
  const list = pane.querySelector('#ce-audio-list');
  if (!list) return;
  list.innerHTML = tracks.map((t, i) => `
    <div class="chronicle-audio-edit-item" data-idx="${i}">
      <span>♫ ${_escHtml(t.title || t.filename)}</span>
      <button type="button" class="chronicle-btn-tiny chronicle-remove-audio" data-idx="${i}" title="Hapus">✕</button>
    </div>
  `).join('');
}

function _rerenderGalleryList(pane, gallery) {
  const list = pane.querySelector('#ce-gallery-list');
  if (!list) return;
  list.innerHTML = gallery.map((p, i) => `
    <div class="chronicle-gallery-edit-item" data-idx="${i}">
      <img src="${API}/api/chronicles/media/images/${p.filename}" />
      <input type="text" class="chronicle-gallery-caption-input" data-idx="${i}" value="${_escAttr(p.caption || '')}" placeholder="Keterangan..." />
      <button type="button" class="chronicle-btn-tiny chronicle-remove-photo" data-idx="${i}" title="Hapus">✕</button>
    </div>
  `).join('');
}


// ── Create New Entry ───────────────────────────────────────────────────

async function _createNewEntry() {
  try {
    const res = await fetch(`${API}/api/chronicles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Kisah Baru',
        is_draft: true,
        entry_date: new Date().toISOString(),
      }),
    });
    const data = await res.json();
    if (data.ok && data.entry) {
      await _fetchEntries();
      _renderEntryList();
      _openEditor(data.entry);
    }
  } catch (err) { console.error('Create entry failed', err); }
}


// ── Delete Entry ───────────────────────────────────────────────────────

async function _deleteEntry(id) {
  if (!confirm('Hapus cerita ini secara permanen?')) return;
  try {
    await fetch(`${API}/api/chronicles/${id}`, { method: 'DELETE' });
    _activeId = null;
    await _fetchEntries();
    _renderEntryList();
    const pane = document.getElementById('chronicle-content-pane');
    if (pane) {
      pane.innerHTML = `<div class="chronicle-empty-state" id="chronicle-empty-state">
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" opacity="0.35"><path d="M12 20h9"/><path d="M16.376 3.622a1 1 0 0 1 3.002 3.002L7.368 18.635a2 2 0 0 1-.855.506l-2.872.838.838-2.872a2 2 0 0 1 .506-.855z"/><path d="m15 5 3 3"/></svg>
        <p>Cerita berhasil dihapus.</p>
      </div>`;
    }
  } catch (err) { console.error('Delete failed', err); }
}


// ── Helpers ─────────────────────────────────────────────────────────────

function _escHtml(str) {
  const d = document.createElement('div');
  d.textContent = str || '';
  return d.innerHTML;
}

function _escAttr(str) {
  return (str || '').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function _renderMarkdown(html) {
  return html;
}


// ── Init (sidebar click) ──────────────────────────────────────────────

function _initSidebar() {
  const btn = document.getElementById('sidebar-chronicle-btn');
  if (btn) {
    btn.addEventListener('click', () => togglePanel());
  }

  const newBtn = document.getElementById('sidebar-new-chronicle-btn');
  if (newBtn) {
    newBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!_open) await openPanel();
      _createNewEntry();
    });
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', _initSidebar);
} else {
  _initSidebar();
}


// ── Module export ──────────────────────────────────────────────────────

const chronicleModule = { openPanel, closePanel, togglePanel, isPanelOpen };
export default chronicleModule;
window.chronicleModule = chronicleModule;
