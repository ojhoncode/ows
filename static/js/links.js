// ============================================
// Pinned Links Panel — Google Pixel / Material 3
// Simple manager with a locked "Pinned" container
// synced directly with the Home Pinned Links widget.
// ============================================

import * as Modals from './modalManager.js';
import { makeWindowDraggable } from './windowDrag.js';
import uiModule from './ui.js';

const LINKS_CSS_HREF = '/static/css/links.css?v=20261221pixel1';
if (!document.querySelector('link[href*="/static/css/links.css"]')) {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = LINKS_CSS_HREF;
  document.head.appendChild(link);
} else {
  const existing = document.querySelector('link[href*="/static/css/links.css"]');
  if (existing && !existing.href.includes('20261221pixel1')) {
    existing.href = LINKS_CSS_HREF;
  }
}

let _open = false;
let _data = { folders: [], links: [] };
let _pinOnAdd = true;

// ── Data & Pinned container helpers ───────────────

function _isPinnedFolderName(name) {
  const norm = String(name || '').trim().toLowerCase();
  return norm === 'pinned' || norm.includes('pinned') || norm === 'disematkan';
}

function _getPinnedFolderIds() {
  const ids = new Set();
  for (const f of (_data.folders || [])) {
    if (f && f.id && (f.locked || _isPinnedFolderName(f.name))) {
      ids.add(f.id);
    }
  }
  return ids;
}

function _getPrimaryPinnedFolder() {
  const folders = _data.folders || [];
  let folder = folders.find(f => f && String(f.name || '').trim().toLowerCase() === 'pinned');
  if (!folder) {
    folder = folders.find(f => f && (f.locked || _isPinnedFolderName(f.name)));
  }
  return folder || null;
}

function _ensurePinnedFolder() {
  if (!Array.isArray(_data.folders)) _data.folders = [];
  if (!Array.isArray(_data.links)) _data.links = [];

  let changed = false;
  let primary = _getPrimaryPinnedFolder();
  if (!primary) {
    primary = { id: _genId(), name: 'Pinned', order: -1, locked: true };
    _data.folders.unshift(primary);
    changed = true;
  } else if (!primary.locked || primary.name !== 'Pinned') {
    primary.locked = true;
    changed = true;
  }

  // Merge any duplicate pinned folders into the primary locked container
  const dupIds = new Set(
    _data.folders
      .filter(f => f && f.id !== primary.id && (f.locked || _isPinnedFolderName(f.name)))
      .map(f => f.id)
  );
  if (dupIds.size > 0) {
    _data.links.forEach(l => {
      if (l.folderId && dupIds.has(l.folderId)) {
        l.folderId = primary.id;
        changed = true;
      }
    });
    _data.folders = _data.folders.filter(f => !dupIds.has(f.id));
    changed = true;
  }

  if (changed) _saveData();
  return primary;
}

async function _loadLinks() {
  try {
    const res = await fetch('/api/prefs/odysseus-quick-links', { credentials: 'same-origin' });
    const json = await res.json();
    if (json && json.value) {
      const raw = json.value;
      if (Array.isArray(raw)) {
        _data = {
          folders: [],
          links: raw.map(item => ({
            ...item,
            folderId: item.folderId || null,
          })),
        };
        _saveData();
      } else if (raw && typeof raw === 'object') {
        _data = {
          folders: Array.isArray(raw.folders) ? raw.folders : [],
          links: Array.isArray(raw.links) ? raw.links : [],
        };
      } else {
        _data = { folders: [], links: [] };
      }
    } else {
      _data = {
        folders: [],
        links: [
          { id: '1', title: 'WhatsApp Web', url: 'https://web.whatsapp.com', folderId: null },
          { id: '2', title: 'Google Search', url: 'https://www.google.com', folderId: null },
        ],
      };
      _saveData();
    }
  } catch (e) {
    _data = { folders: [], links: [] };
  }
  _ensurePinnedFolder();
}

function _saveData() {
  try {
    fetch('/api/prefs/odysseus-quick-links', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ value: _data }),
    }).catch(e => console.warn('Links sync failed:', e));
    window.dispatchEvent(new CustomEvent('odysseus:links-updated', { detail: _data }));
  } catch (e) {}
}

function _genId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function _setLinkPinned(linkId, shouldPin) {
  const link = _data.links.find(l => l.id === linkId);
  if (!link) return;
  const pinnedFolder = _ensurePinnedFolder();
  link.folderId = shouldPin ? pinnedFolder.id : null;
  _saveData();
  _renderLinks();
  if (uiModule && uiModule.showToast) {
    uiModule.showToast(shouldPin ? 'Link di-pin ke widget Home' : 'Link dilepas dari widget');
  }
}

function _normalizeUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return 'https://' + trimmed;
}

function _getDomain(url) {
  try {
    const parsed = new URL(_normalizeUrl(url));
    return parsed.hostname.replace(/^www\./, '');
  } catch (_) {
    return '';
  }
}

function _formatUrlDisplay(url) {
  try {
    const parsed = new URL(_normalizeUrl(url));
    const host = parsed.hostname.replace(/^www\./, '');
    const path = parsed.pathname === '/' ? '' : parsed.pathname;
    const combined = host + path;
    return combined.length > 44 ? combined.slice(0, 41) + '...' : combined;
  } catch (_) {
    return String(url || '');
  }
}

function _escHtml(str) {
  const div = document.createElement('div');
  div.textContent = String(str ?? '');
  return div.innerHTML;
}

// ── SVG Icons ──────────────────────────────────────

const ICONS = {
  pin: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>`,
  pinFilled: `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>`,
  pinOff: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="2" y1="2" x2="22" y2="22"/><path d="M12 17v5"/><path d="M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h11"/><path d="M15 9.34V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H7.89"/></svg>`,
  lock: `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`,
  trash: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`,
  plus: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`,
  externalLink: `<svg class="links-external-icon" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`,
  copy: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
  linkIcon: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`,
  close: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
  globe: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>`,
};

// ── Build modal ──────────────────────────────────

function _buildModal() {
  const modal = document.createElement('div');
  modal.id = 'links-modal';
  modal.className = 'modal hidden';

  modal.innerHTML = `
    <div class="modal-content links-modal-content" role="dialog" aria-label="Pinned Links">
      <div class="modal-header links-modal-header">
        <div class="links-header-title-group">
          <span class="links-header-icon">${ICONS.pin}</span>
          <div>
            <h4 class="modal-title links-modal-title">Pinned Links</h4>
            <p class="links-modal-subtitle">Kelola link yang tampil di widget Home</p>
          </div>
        </div>
        <button type="button" class="close-btn links-close-btn" id="close-links-modal" title="Tutup" aria-label="Tutup">${ICONS.close}</button>
      </div>

      <div class="modal-body links-body">
        <form class="links-add-card" id="links-add-form" autocomplete="off">
          <div class="links-add-fields">
            <input type="text" id="links-title-input" placeholder="Judul (mis. WhatsApp Web)" required>
            <input type="text" id="links-url-input" placeholder="URL (mis. web.whatsapp.com)" required>
          </div>
          <div class="links-add-controls">
            <button type="button" class="links-pin-toggle active" id="links-pin-toggle" aria-pressed="true" title="Simpan langsung ke widget Home">
              ${ICONS.pinFilled}
              <span>Pin ke Widget</span>
            </button>
            <button type="submit" class="links-add-submit" title="Tambah Link">
              ${ICONS.plus}
              <span>Tambah</span>
            </button>
          </div>
        </form>

        <div class="links-list" id="links-list-container"></div>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  const content = modal.querySelector('.modal-content');
  const header = modal.querySelector('.modal-header');
  if (content && header) {
    makeWindowDraggable(modal, {
      content,
      header,
      minWidth: 340,
      minHeight: 360,
      enableResize: true,
      resizeStorageKey: 'winsize-links-modal',
    });
  }

  modal.querySelector('#close-links-modal').addEventListener('click', closePanel);

  const pinToggle = modal.querySelector('#links-pin-toggle');
  pinToggle.addEventListener('click', () => {
    _pinOnAdd = !_pinOnAdd;
    pinToggle.classList.toggle('active', _pinOnAdd);
    pinToggle.setAttribute('aria-pressed', String(_pinOnAdd));
    pinToggle.innerHTML = `${_pinOnAdd ? ICONS.pinFilled : ICONS.pin}<span>${_pinOnAdd ? 'Pin ke Widget' : 'Simpan Saja'}</span>`;
  });

  const form = modal.querySelector('#links-add-form');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const titleInput = modal.querySelector('#links-title-input');
    const urlInput = modal.querySelector('#links-url-input');

    const title = titleInput.value.trim();
    const url = _normalizeUrl(urlInput.value);
    if (!title || !url) return;

    const pinnedFolder = _ensurePinnedFolder();
    _data.links.unshift({
      id: _genId(),
      title,
      url,
      folderId: _pinOnAdd ? pinnedFolder.id : null,
    });

    _saveData();
    titleInput.value = '';
    urlInput.value = '';
    _renderLinks();

    if (uiModule && uiModule.showToast) {
      uiModule.showToast(_pinOnAdd ? 'Link ditambahkan ke widget Home' : 'Link disimpan');
    }
  });

  return modal;
}

// ── Render helpers ────────────────────────────────

function _buildLinkRow(item, { isPinned, legacyFolderName = '' }) {
  const row = document.createElement('div');
  row.className = 'links-item-row' + (isPinned ? ' is-pinned' : '');
  row.dataset.linkId = item.id;

  const domain = _getDomain(item.url);
  const faviconUrl = domain
    ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=32`
    : '';
  const displayUrl = _formatUrlDisplay(item.url);
  const safeUrl = _escHtml(_normalizeUrl(item.url));
  const safeTitle = _escHtml(item.title || 'Tanpa Judul');
  const legacyTag = legacyFolderName
    ? `<span class="links-legacy-tag">${_escHtml(legacyFolderName)}</span>`
    : '';

  row.innerHTML = `
    <div class="links-item-avatar">
      ${faviconUrl
        ? `<img src="${faviconUrl}" alt="" loading="lazy" referrerpolicy="no-referrer">`
        : ICONS.globe}
    </div>
    <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" class="links-item-info" title="Buka ${_escHtml(item.url)}">
      <div class="links-item-title-line">
        <span class="links-item-title">${safeTitle}</span>
        ${legacyTag}
        ${ICONS.externalLink}
      </div>
      <div class="links-item-url">${_escHtml(displayUrl)}</div>
    </a>
    <div class="links-item-actions">
      <button type="button" class="links-item-btn links-item-pin-btn${isPinned ? ' active' : ''}" title="${isPinned ? 'Lepas dari widget Home' : 'Pin ke widget Home'}" aria-label="${isPinned ? 'Lepas dari widget Home' : 'Pin ke widget Home'}">
        ${isPinned ? ICONS.pinOff : ICONS.pin}
      </button>
      <button type="button" class="links-item-btn links-item-copy-btn" title="Salin URL" aria-label="Salin URL">
        ${ICONS.copy}
      </button>
      <button type="button" class="links-item-btn links-item-delete-btn" title="Hapus link" aria-label="Hapus link">
        ${ICONS.trash}
      </button>
    </div>
  `;

  const img = row.querySelector('.links-item-avatar img');
  if (img) {
    img.addEventListener('error', () => {
      const avatar = row.querySelector('.links-item-avatar');
      if (avatar) avatar.innerHTML = ICONS.globe;
    });
  }

  row.querySelector('.links-item-pin-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    _setLinkPinned(item.id, !isPinned);
  });

  row.querySelector('.links-item-copy-btn').addEventListener('click', async (e) => {
    e.stopPropagation();
    try {
      const targetUrl = _normalizeUrl(item.url);
      if (uiModule && uiModule.copyToClipboard) {
        await uiModule.copyToClipboard(targetUrl);
      } else {
        await navigator.clipboard.writeText(targetUrl);
        if (uiModule && uiModule.showToast) uiModule.showToast('URL disalin');
      }
    } catch (err) {
      console.error('Copy link failed:', err);
    }
  });

  row.querySelector('.links-item-delete-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    _data.links = _data.links.filter(x => x.id !== item.id);
    _saveData();
    _renderLinks();
    if (uiModule && uiModule.showToast) uiModule.showToast('Link dihapus');
  });

  return row;
}

function _renderLinks() {
  const modal = document.getElementById('links-modal');
  if (!modal) return;
  const container = modal.querySelector('#links-list-container');
  if (!container) return;

  const pinnedIds = _getPinnedFolderIds();
  const folderNameMap = new Map();
  for (const f of (_data.folders || [])) {
    if (f && f.id && !pinnedIds.has(f.id) && f.name) {
      folderNameMap.set(f.id, f.name);
    }
  }

  const pinnedLinks = _data.links.filter(l => l.folderId && pinnedIds.has(l.folderId));
  const otherLinks = _data.links.filter(l => !l.folderId || !pinnedIds.has(l.folderId));

  container.innerHTML = '';

  // 1. Locked Pinned Widget Container (cannot be renamed or deleted)
  const pinnedCard = document.createElement('section');
  pinnedCard.className = 'links-section links-section-pinned';
  pinnedCard.setAttribute('aria-label', 'Pinned di Widget');

  const pinnedHeader = document.createElement('div');
  pinnedHeader.className = 'links-section-header';
  pinnedHeader.innerHTML = `
    <div class="links-section-title-row">
      <span class="links-section-icon is-pinned">${ICONS.pinFilled}</span>
      <span class="links-section-title">Widget Home (Pinned)</span>
      <span class="links-section-count">${pinnedLinks.length}</span>
    </div>
    <span class="links-locked-pill" title="Wadah tetap untuk widget Home — tidak dapat diubah atau dihapus">
      ${ICONS.lock}
      <span>Tetap</span>
    </span>
  `;
  pinnedCard.appendChild(pinnedHeader);

  const pinnedBody = document.createElement('div');
  pinnedBody.className = 'links-section-body';
  if (pinnedLinks.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'links-empty-state';
    empty.innerHTML = `Belum ada link yang di-pin.<br>Tambahkan di atas atau klik ikon pin pada link di bawah.`;
    pinnedBody.appendChild(empty);
  } else {
    pinnedLinks.forEach(link => {
      pinnedBody.appendChild(_buildLinkRow(link, { isPinned: true }));
    });
  }
  pinnedCard.appendChild(pinnedBody);
  container.appendChild(pinnedCard);

  // 2. Other saved links (unpinned) — shown only when present
  if (otherLinks.length > 0) {
    const otherCard = document.createElement('section');
    otherCard.className = 'links-section';
    otherCard.setAttribute('aria-label', 'Link Lainnya');

    const otherHeader = document.createElement('div');
    otherHeader.className = 'links-section-header';
    otherHeader.innerHTML = `
      <div class="links-section-title-row">
        <span class="links-section-icon">${ICONS.linkIcon}</span>
        <span class="links-section-title">Link Lainnya</span>
        <span class="links-section-count">${otherLinks.length}</span>
      </div>
      <span class="links-section-hint">Klik pin untuk tampil di widget</span>
    `;
    otherCard.appendChild(otherHeader);

    const otherBody = document.createElement('div');
    otherBody.className = 'links-section-body';
    otherLinks.forEach(link => {
      const legacyName = (link.folderId && folderNameMap.get(link.folderId)) || '';
      otherBody.appendChild(_buildLinkRow(link, { isPinned: false, legacyFolderName: legacyName }));
    });
    otherCard.appendChild(otherBody);
    container.appendChild(otherCard);
  }
}

// ── Panel lifecycle ──────────────────────────────

export async function openPanel() {
  if (_open) return;
  await _loadLinks();

  let modal = document.getElementById('links-modal');
  if (!modal) modal = _buildModal();

  if (Modals.isRegistered('links-modal')) {
    if (Modals.isMinimized('links-modal')) {
      Modals.restore('links-modal');
      _open = true;
      return;
    }
  } else {
    Modals.register('links-modal', {
      railBtnId: 'rail-links',
      sidebarBtnId: 'tool-links-btn',
      closeFn: () => closePanel(),
      restoreFn: () => {},
    });
    Modals.injectMinimizeButton(modal.querySelector('.modal-content'), 'links-modal');
  }

  modal.classList.remove('hidden');
  _open = true;
  _renderLinks();
}

export function closePanel() {
  const modal = document.getElementById('links-modal');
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
  if (Modals.isRegistered('links-modal') && Modals.isMinimized('links-modal')) {
    Modals.restore('links-modal');
    _open = true;
    return;
  }
  _open ? closePanel() : openPanel();
}
