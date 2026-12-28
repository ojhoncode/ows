// static/js/gdrive.js
/**
 * Google Drive Personal Cloud Hub
 * Redesigned Multi-Account Personal Cloud Experience
 */

import uiModule from './ui.js';

// Auto-inject CSS stylesheet if not present
if (!document.querySelector('link[href^="/static/css/gdrive.css"]')) {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '/static/css/gdrive.css';
  document.head.appendChild(link);
}

// Global module state
let _gdriveState = {
  configured: false,
  authorized: false,
  active_account: null,
  accounts: [],
  client_id: '',
  storage: null,
  unified_storage: null,
};

let _activeAccount = localStorage.getItem('gdrive_active_account') || 'all';
let _folderStack = [{ id: 'root', name: 'My Drive', account_email: null }];
let _open = false;
let _searchMode = false;
let _activeNav = 'mydrive'; // mydrive, shared, recent, photos, trash, sync
let _syncMappings = [];
let _syncConflictCount = 0;
let _activeFilter = 'all'; // all, image, document, pdf, archive
let _viewMode = localStorage.getItem('gdrive-view-mode') || 'grid'; // grid, list
let _rawFilesCache = [];

// Google Foto state
let _photosAccount = 'all'; // 'all' or specific email
let _photosMediaType = 'all'; // 'all', 'image', 'video'
let _photosPageToken = null;
let _photosFiles = [];
let _photosHasMore = false;
let _photosLoading = false;
let _photosGridSize = localStorage.getItem('gdrive_photos_grid_size') || 'md'; // sm, md, lg

// Lightbox state
let _currentLightboxIndex = 0;
let _lightboxZoom = 1;
let _lightboxKeyHandler = null;

function _esc(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function _getAccountColor(email) {
  if (!email || email === 'all') {
    return { bg: 'linear-gradient(135deg, #4285f4, #34a853)', dot: '#4285f4', border: 'rgba(66,133,244,0.4)' };
  }
  const palette = [
    { bg: '#4285f4', dot: '#4285f4', border: 'rgba(66,133,244,0.35)' }, // Blue
    { bg: '#34a853', dot: '#34a853', border: 'rgba(52,168,83,0.35)' }, // Green
    { bg: '#fbbc05', dot: '#fbbc05', border: 'rgba(251,188,5,0.35)' }, // Amber
    { bg: '#ea4335', dot: '#ea4335', border: 'rgba(234,67,53,0.35)' }, // Red
    { bg: '#ab47bc', dot: '#ab47bc', border: 'rgba(171,71,188,0.35)' }, // Purple
    { bg: '#00acc1', dot: '#00acc1', border: 'rgba(0,172,193,0.35)' }, // Cyan
    { bg: '#ff7043', dot: '#ff7043', border: 'rgba(255,112,67,0.35)' }, // Coral
    { bg: '#26a69a', dot: '#26a69a', border: 'rgba(38,166,154,0.35)' }, // Teal
  ];
  let hash = 0;
  for (let i = 0; i < email.length; i++) {
    hash = (hash << 5) - hash + email.charCodeAt(i);
    hash |= 0;
  }
  return palette[Math.abs(hash) % palette.length];
}

function _showToast(msg, isError = false) {
  if (uiModule && uiModule.showToast) {
    uiModule.showToast(msg);
    return;
  }
  let toast = document.getElementById('gdrive-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'gdrive-toast';
    toast.className = 'gdrive-toast';
    document.body.appendChild(toast);
  }
  toast.innerHTML = isError
    ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg> ${_esc(msg)}`
    : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg> ${_esc(msg)}`;

  toast.classList.add('visible');
  setTimeout(() => toast.classList.remove('visible'), 3200);
}

async function _apiGet(path) {
  const resp = await fetch(`/api/gdrive${path}`, { credentials: 'same-origin' });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(text || resp.statusText);
  }
  return resp.json();
}

async function _apiPost(path, body = {}) {
  const resp = await fetch(`/api/gdrive${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(text || resp.statusText);
  }
  return resp.json();
}

function _getContainer() {
  return document.getElementById('gdrive-container');
}

function _ensureContainer() {
  let container = _getContainer();
  if (container) return container;

  container = document.createElement('main');
  container.id = 'gdrive-container';
  container.className = 'gdrive-container hidden';
  container.setAttribute('aria-label', 'Google Drive Cloud Hub');
  container.innerHTML = `
    <div class="gdrive-body" id="gdrive-body">
      <div class="gdrive-loading"><div class="gdrive-spinner"></div> Loading Cloud Hub…</div>
    </div>
  `;
  const chatContainer = document.getElementById('chat-container');
  if (chatContainer && chatContainer.parentNode) {
    chatContainer.parentNode.insertBefore(container, chatContainer);
  } else {
    document.body.appendChild(container);
  }
  return container;
}

async function _renderBody() {
  const body = document.getElementById('gdrive-body');
  if (!body) return;

  body.innerHTML = `<div class="gdrive-loading"><div class="gdrive-spinner"></div> Connecting to Personal Cloud…</div>`;

  try {
    const status = await _apiGet('/status');
    _gdriveState = status; // Cache state globally

    if (!_gdriveState.configured) {
      _renderSetup(body, '');
    } else if (!_gdriveState.authorized || !_gdriveState.accounts || _gdriveState.accounts.length === 0) {
      _renderSetup(body, _gdriveState.client_id);
    } else {
      // Validate active account exists or fallback to 'all'
      if (_activeAccount !== 'all' && !_gdriveState.accounts.some(a => a.email === _activeAccount)) {
        _activeAccount = 'all';
        localStorage.setItem('gdrive_active_account', 'all');
      }
      await _renderPersonalCloud(body);
    }
  } catch (e) {
    console.error(e);
    body.innerHTML = `<div class="gdrive-empty"><p>Failed to load cloud status: ${_esc(e.message)}</p></div>`;
  }
}

function _renderSetup(body, existingClientId = '', allowBack = false) {
  const hasAccounts = Boolean(allowBack || (_gdriveState.accounts && _gdriveState.accounts.length > 0));
  const redirectHint = _gdriveState.redirect_uri || `${window.location.origin}/api/gdrive/callback`;
  const altRedirectHint = redirectHint.includes('127.0.0.1')
    ? redirectHint.replace('127.0.0.1', 'localhost')
    : (redirectHint.includes('localhost') ? redirectHint.replace('localhost', '127.0.0.1') : '');
  body.innerHTML = `
    <div class="gdrive-setup">
      <p class="gdrive-setup-info">
        Connect Google Drive credentials to enable Personal Cloud storage and multi-account switching.
        See the <a href="https://console.cloud.google.com/" target="_blank" rel="noopener">Google Cloud Console</a> to create OAuth 2.0 Client Credentials.
        <br>Redirect URI: <code id="gdrive-redirect-uri-code">${_esc(redirectHint)}</code>
        <button type="button" class="gdrive-btn outline" id="gdrive-copy-redirect-btn" style="padding:2px 8px;font-size:11px;margin-left:6px;">Copy</button>
        ${altRedirectHint ? `<br><span style="opacity:.75;font-size:11.5px;">Tip: tambahkan juga <code>${_esc(altRedirectHint)}</code> jika membuka OWS lewat host tersebut. Jika status OAuth app masih <b>Testing</b>, masukkan email Gmail Anda di daftar <b>Test users</b>.</span>` : ''}
      </p>
      <div class="gdrive-field">
        <label for="gdrive-client-id">Client ID</label>
        <input type="text" id="gdrive-client-id" placeholder="xxxx.apps.googleusercontent.com" value="${_esc(existingClientId)}" />
      </div>
      <div class="gdrive-field">
        <label for="gdrive-client-secret">Client Secret</label>
        <input type="password" id="gdrive-client-secret" placeholder="GOCSPX-..." />
      </div>
      <div class="gdrive-setup-actions">
        <button class="gdrive-btn" id="gdrive-save-config-btn">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>
          Save & Connect Account
        </button>
        ${hasAccounts ? `
          <button type="button" class="gdrive-btn outline" id="gdrive-setup-back-btn">Back to Drive</button>
        ` : ''}
      </div>
      ${_gdriveState.configured && !hasAccounts ? `
        <div class="gdrive-setup-actions" style="margin-top: 12px; border-top: 1px solid var(--border); padding-top: 12px;">
          <button class="gdrive-btn" id="gdrive-authorize-btn">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M15 3h6v6"/><path d="M10 14L21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>
            Authorize Google Account
          </button>
          <button class="gdrive-btn outline" id="gdrive-reconfig-btn">Change Credentials</button>
        </div>
      ` : ''}
    </div>
  `;

  let escHandler = null;
  const closeSetupToDrive = () => {
    if (escHandler) {
      document.removeEventListener('keydown', escHandler);
      escHandler = null;
    }
    _renderBody();
  };
  if (hasAccounts) {
    escHandler = (e) => {
      if (e.key === 'Escape' && _open && body.querySelector('.gdrive-setup')) {
        closeSetupToDrive();
      }
    };
    document.addEventListener('keydown', escHandler);
    body.querySelector('#gdrive-setup-back-btn')?.addEventListener('click', closeSetupToDrive);
  }

  body.querySelector('#gdrive-copy-redirect-btn')?.addEventListener('click', () => {
    navigator.clipboard?.writeText(redirectHint)
      .then(() => _showToast('Redirect URI copied'))
      .catch(() => _showToast('Select and copy the Redirect URI manually', true));
  });

  body.querySelector('#gdrive-save-config-btn')?.addEventListener('click', async () => {
    const clientId = body.querySelector('#gdrive-client-id').value.trim();
    const clientSecret = body.querySelector('#gdrive-client-secret').value.trim();
    if (!clientId || !clientSecret) {
      _showToast('Both Client ID and Client Secret are required', true);
      return;
    }
    const btn = body.querySelector('#gdrive-save-config-btn');
    btn.disabled = true;
    try {
      await _apiPost('/config', { client_id: clientId, client_secret: clientSecret });
      _gdriveState.configured = true;
      _gdriveState.client_id = clientId;
      if (escHandler) {
        document.removeEventListener('keydown', escHandler);
        escHandler = null;
      }
      _showToast('Credentials saved successfully');
      _startOAuth();
    } catch (e) {
      _showToast(`Failed to save config: ${e.message}`, true);
      btn.disabled = false;
    }
  });

  body.querySelector('#gdrive-authorize-btn')?.addEventListener('click', _startOAuth);
  body.querySelector('#gdrive-reconfig-btn')?.addEventListener('click', () => {
    _gdriveState.configured = false;
    _renderSetup(body, _gdriveState.client_id, hasAccounts);
  });
}

let _oauthCleanup = null;

async function _startOAuth() {
  if (_oauthCleanup) {
    _oauthCleanup();
    _oauthCleanup = null;
  }
  const body = document.getElementById('gdrive-body');
  try {
    const prevAuthAt = Number(_gdriveState.last_auth_at || 0);
    const prevEmails = new Set((_gdriveState.accounts || []).map(a => a.email));
    const data = await _apiGet('/auth-url');
    if (!data.url) throw new Error('No authorization URL returned');
    const authUrl = data.url;
    const usedRedirect = data.redirect_uri || _gdriveState.redirect_uri || `${window.location.origin}/api/gdrive/callback`;

    // Render waiting screen immediately so desktop WebView2 (where window.open
    // hands off to an external browser and returns null) and popup-blocked
    // browsers never silently abort the flow.
    if (body) {
      body.innerHTML = `
        <div class="gdrive-setup" style="text-align:center;">
          <div class="gdrive-spinner" style="margin:0 auto 12px;"></div>
          <p class="gdrive-setup-info" style="text-align:center;">
            Menunggu otorisasi Google di browser...<br>
            <span style="opacity:.75;font-size:12px;">Redirect URI aktif: <code>${_esc(usedRedirect)}</code></span>
          </p>
          <div class="gdrive-setup-actions" style="justify-content:center;flex-wrap:wrap;gap:8px;">
            <a class="gdrive-btn" href="${_esc(authUrl)}" target="_blank" rel="noopener" id="gdrive-open-auth-link">Buka Login Google</a>
            <button type="button" class="gdrive-btn outline" id="gdrive-copy-auth-link">Salin Link</button>
            <button type="button" class="gdrive-btn outline" id="gdrive-check-auth-btn">Cek Status</button>
            <button type="button" class="gdrive-btn outline" id="gdrive-cancel-auth-btn">Batal</button>
          </div>
          <p id="gdrive-oauth-status-note" style="opacity:.7;font-size:11.5px;margin-top:12px;">
            Jika halaman login Google tidak terbuka otomatis, klik <b>Buka Login Google</b> di atas.
          </p>
        </div>
      `;
    }

    let popup = null;
    try {
      const w = 600, h = 650;
      const left = (window.screen.width / 2) - (w / 2);
      const top = (window.screen.height / 2) - (h / 2);
      popup = window.open(authUrl, 'gdrive-auth', `width=${w},height=${h},left=${left},top=${top}`);
    } catch (_) {
      popup = null;
    }

    let stopped = false;
    let pollTimer = null;
    let maxTimer = null;

    const cleanup = () => {
      stopped = true;
      if (pollTimer) clearInterval(pollTimer);
      if (maxTimer) clearTimeout(maxTimer);
      window.removeEventListener('message', listener);
      if (_oauthCleanup === cleanup) _oauthCleanup = null;
    };
    _oauthCleanup = cleanup;

    const finishSuccess = () => {
      if (stopped) return;
      cleanup();
      try { if (popup && !popup.closed) popup.close(); } catch (_) {}
      _showToast('Google Drive account connected successfully');
      _renderBody();
    };

    const finishError = (msg) => {
      if (stopped) return;
      cleanup();
      _showToast(`Authorization failed: ${msg}`, true);
      if (body) {
        const note = body.querySelector('#gdrive-oauth-status-note');
        if (note) {
          note.innerHTML = `<span style="color:var(--red,#e06c75);">${_esc(msg)}</span>`;
        }
        const cancelBtn = body.querySelector('#gdrive-cancel-auth-btn');
        if (cancelBtn) cancelBtn.textContent = 'Kembali';
        const spinner = body.querySelector('.gdrive-spinner');
        if (spinner) spinner.style.display = 'none';
      }
    };

    const checkStatus = async () => {
      if (stopped || !_open) return;
      try {
        const status = await _apiGet('/status');
        const nextEmails = (status.accounts || []).map(a => a.email);
        const hasNewAccount = nextEmails.some(em => !prevEmails.has(em));
        const authAt = Number(status.last_auth_at || 0);
        if (authAt > prevAuthAt) {
          if (status.last_auth_ok) {
            _gdriveState = status;
            finishSuccess();
            return;
          }
          if (status.last_auth_error) {
            finishError(status.last_auth_error);
            return;
          }
        }
        if (hasNewAccount) {
          _gdriveState = status;
          finishSuccess();
        }
      } catch (_) {}
    };

    const listener = (event) => {
      if (event.data && event.data.type === 'gdrive-auth-success') {
        finishSuccess();
      }
    };
    window.addEventListener('message', listener);

    body?.querySelector('#gdrive-copy-auth-link')?.addEventListener('click', () => {
      navigator.clipboard?.writeText(authUrl)
        .then(() => _showToast('Authorization link copied'))
        .catch(() => _showToast('Failed to copy link', true));
    });
    body?.querySelector('#gdrive-check-auth-btn')?.addEventListener('click', checkStatus);
    body?.querySelector('#gdrive-cancel-auth-btn')?.addEventListener('click', () => {
      cleanup();
      _renderBody();
    });

    pollTimer = setInterval(checkStatus, 2500);
    maxTimer = setTimeout(() => {
      if (!stopped) {
        cleanup();
        _showToast('Authorization timed out. Please try again.', true);
        _renderBody();
      }
    }, 300000);
  } catch (e) {
    _showToast(`Authorization failed: ${e.message}`, true);
  }
}

function _isUnionMode() {
  return _activeAccount === 'all';
}

async function _renderPersonalCloud(body) {
  _searchMode = false;
  const isUnion = _isUnionMode();
  const activeAccObj = _gdriveState.accounts.find(a => a.email === _activeAccount);
  const activeAccQuota = _gdriveState.unified_storage?.accounts?.find(a => a.email === _activeAccount);
  const activeColor = _getAccountColor(_activeAccount);
  const activeInitials = (activeAccObj?.display_name || _activeAccount || 'G').charAt(0).toUpperCase();

  body.innerHTML = `
    <!-- Dropdown Account Selector Bar -->
    <div class="gdrive-account-bar">
      <div class="gdrive-account-dropdown-wrapper">
        <button class="gdrive-account-dropdown-btn" id="gdrive-account-dropdown-trigger" title="Select Account / Storage Pool">
          <div class="gdrive-dropdown-btn-left">
            ${isUnion ? `
              <div class="gdrive-avatar-circle gdrive-union-avatar">🌐</div>
              <div class="gdrive-dropdown-btn-info">
                <span class="gdrive-dropdown-btn-title">All Accounts</span>
                <span class="gdrive-dropdown-btn-sub">${_gdriveState.accounts.length} Accounts • ${_formatSize(_gdriveState.unified_storage?.total_limit || 0)} Total</span>
              </div>
            ` : `
              <div class="gdrive-avatar-circle" style="background:${activeColor.bg};">${activeInitials}</div>
              <div class="gdrive-dropdown-btn-info">
                <span class="gdrive-dropdown-btn-title">${_esc(activeAccObj?.display_name || _activeAccount)}</span>
                <span class="gdrive-dropdown-btn-sub">${_esc(_activeAccount)}${activeAccQuota ? ' • ' + _formatSize(activeAccQuota.usage) + ' / ' + _formatSize(activeAccQuota.limit) : ''}</span>
              </div>
            `}
          </div>
          <svg class="gdrive-dropdown-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M6 9l6 6 6-6"/></svg>
        </button>

        <div class="gdrive-account-dropdown-menu" id="gdrive-account-dropdown-menu">
          <div class="gdrive-dropdown-header">GOOGLE DRIVE ACCOUNTS</div>
          
          <!-- Storage Pool Option -->
          <div class="gdrive-dropdown-item gdrive-union-dropdown-item ${isUnion ? 'active' : ''}" data-email="all">
            <div class="gdrive-avatar-circle gdrive-union-avatar">🌐</div>
            <div class="gdrive-dropdown-item-info">
              <div class="gdrive-dropdown-item-title">
                <span>All Accounts</span>
                <span class="gdrive-union-count-badge">${_gdriveState.accounts.length} Accounts</span>
              </div>
              <div class="gdrive-dropdown-item-sub">Unified Storage (${_formatSize(_gdriveState.unified_storage?.total_limit || 0)})</div>
            </div>
            ${isUnion ? '<span class="gdrive-dropdown-check">✓</span>' : ''}
          </div>

          <div class="gdrive-dropdown-divider"></div>

          <!-- Account List -->
          ${_gdriveState.accounts.map(acc => {
            const isActive = !isUnion && acc.email === _activeAccount;
            const initials = (acc.display_name || acc.email || 'G').charAt(0).toUpperCase();
            const col = _getAccountColor(acc.email);
            const accQuota = _gdriveState.unified_storage?.accounts?.find(a => a.email === acc.email);
            const needsAuth = acc.needs_auth || accQuota?.status === 'needs_auth';
            const qStr = (accQuota && !needsAuth) ? `${_formatSize(accQuota.usage)} / ${_formatSize(accQuota.limit)}` : '';
            return `
              <div class="gdrive-dropdown-item ${isActive ? 'active' : ''} ${needsAuth ? 'needs-auth' : ''}" data-email="${_esc(acc.email)}">
                <div class="gdrive-avatar-circle" style="background:${needsAuth ? '#f39c12' : col.bg};">${initials}</div>
                <div class="gdrive-dropdown-item-info">
                  <div class="gdrive-dropdown-item-title">${_esc(acc.display_name || acc.email)}</div>
                  <div class="gdrive-dropdown-item-sub">
                    ${needsAuth ? '<span style="color:#f39c12;font-weight:600;">⚠️ Session Expired • Re-Auth Required</span>' : _esc(acc.email) + (qStr ? ' • ' + qStr : '')}
                  </div>
                </div>
                <div class="gdrive-dropdown-item-actions">
                  ${needsAuth ? `
                    <button type="button" class="gdrive-account-reauth-btn warning" data-email="${_esc(acc.email)}" title="Session expired, click to re-authenticate">
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/></svg>
                      <span>Auth</span>
                    </button>
                  ` : ''}
                  ${isActive ? '<span class="gdrive-dropdown-check">✓</span>' : ''}
                  <button type="button" class="gdrive-account-disconnect-btn" data-email="${_esc(acc.email)}" title="Disconnect ${_esc(acc.email)}" aria-label="Disconnect ${_esc(acc.email)}">
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/></svg>
                    <span>Disconnect</span>
                  </button>
                </div>
              </div>
            `;
          }).join('')}

          <div class="gdrive-dropdown-divider"></div>

          <!-- Add Account Item inside Dropdown -->
          <div class="gdrive-dropdown-item gdrive-dropdown-add-item" id="gdrive-dropdown-add-account">
            <div class="gdrive-avatar-circle gdrive-add-avatar">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M12 5v14M5 12h14"/></svg>
            </div>
            <div class="gdrive-dropdown-item-info">
              <div class="gdrive-dropdown-item-title" style="color:var(--brand-color,#4285f4);">Connect New Account</div>
              <div class="gdrive-dropdown-item-sub">Add Google Drive account to Storage Pool</div>
            </div>
          </div>

          <!-- OAuth Credentials Item inside Dropdown -->
          <button type="button" class="gdrive-dropdown-item gdrive-dropdown-config-item" id="gdrive-dropdown-oauth-config">
            <div class="gdrive-avatar-circle gdrive-config-avatar">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="8" cy="15" r="4"/><path d="M10.85 12.15L19 4"/><path d="M18 5l2 2"/><path d="M15 8l2 2"/></svg>
            </div>
            <div class="gdrive-dropdown-item-info">
              <div class="gdrive-dropdown-item-title">Configure OAuth Credentials</div>
              <div class="gdrive-dropdown-item-sub">Update Client ID &amp; Client Secret</div>
            </div>
          </button>
        </div>
      </div>

      <!-- Indexing File Count Stat Badge -->
      <div class="gdrive-index-badge" id="gdrive-index-badge" title="Indexed files in current view">
        <span class="gdrive-index-dot"></span>
        <span class="gdrive-index-text">⚡ <strong>0</strong> Indexed Files</span>
      </div>
    </div>

    <!-- Personal Cloud Container Layout -->
    <div class="gdrive-cloud-layout">
      <!-- Main Cloud File Browser Area -->
      <div class="gdrive-cloud-main ${_activeNav === 'photos' ? 'photos-mode' : ''}" id="gdrive-cloud-main">
        <!-- Toolbar & Stats Bar -->
        <div class="gdrive-toolbar">
          <!-- Nav Tabs (My Drive / Shared with me / Recent / Google Foto / Trash) -->
          <div class="gdrive-nav-tabs">
            <button class="gdrive-nav-tab ${_activeNav === 'mydrive' ? 'active' : ''}" id="gdrive-nav-mydrive" title="My Drive">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
              <span>My Drive</span>
            </button>
            <button class="gdrive-nav-tab ${_activeNav === 'shared' ? 'active' : ''}" id="gdrive-nav-shared" title="Shared with me">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
              <span>Shared with me</span>
            </button>
            <button class="gdrive-nav-tab ${_activeNav === 'recent' ? 'active' : ''}" id="gdrive-nav-recent" title="Recent">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
              <span>Recent</span>
            </button>
            <button class="gdrive-nav-tab ${_activeNav === 'photos' ? 'active' : ''}" id="gdrive-nav-photos" title="Google Foto">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
              <span>Google Foto</span>
            </button>
            <button class="gdrive-nav-tab ${_activeNav === 'trash' ? 'active' : ''}" id="gdrive-nav-trash" title="Trash">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>
              <span>Trash</span>
            </button>
            <button class="gdrive-nav-tab ${_activeNav === 'sync' ? 'active' : ''}" id="gdrive-nav-sync" title="Folder Sync (3-Way Local ↔ Google Drive)">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
              <span>Folder Sync</span>
              <span class="gdrive-sync-tab-badge" id="gdrive-sync-tab-badge" ${_syncConflictCount > 0 ? '' : 'hidden'}>${_syncConflictCount}</span>
            </button>
          </div>

          <div class="gdrive-search-box" style="${(_activeNav === 'photos' || _activeNav === 'sync') ? 'display:none;' : ''}">
            <svg class="gdrive-search-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="10" cy="10" r="7"/><path d="M21 21l-4.35-4.35"/></svg>
            <input type="text" class="gdrive-search" id="gdrive-search" placeholder="Search files..." />
          </div>

          <!-- View Mode Toggle -->
          <div class="gdrive-view-toggle" style="${(_activeNav === 'photos' || _activeNav === 'sync') ? 'display:none;' : ''}">
            <button class="gdrive-view-btn ${_viewMode === 'grid' ? 'active' : ''}" id="gdrive-view-grid-btn" title="Grid View">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>
            </button>
            <button class="gdrive-view-btn ${_viewMode === 'list' ? 'active' : ''}" id="gdrive-view-list-btn" title="List View">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
            </button>
          </div>

          <button class="gdrive-btn sm outline" id="gdrive-refresh-btn" title="Refresh">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M3 21v-5h5"/></svg>
          </button>
          <button class="gdrive-btn sm" id="gdrive-upload-btn" title="Upload file" style="${_activeNav !== 'mydrive' ? 'display:none;' : ''}">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
            Upload
          </button>
          <button class="gdrive-btn sm outline" id="gdrive-new-folder-btn" title="Create folder" style="${_activeNav !== 'mydrive' ? 'display:none;' : ''}">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><line x1="12" y1="11" x2="12" y2="17"/><line x1="9" y1="14" x2="15" y2="14"/></svg>
            + Folder
          </button>
          <button class="gdrive-btn sm danger" id="gdrive-empty-trash-btn" title="Empty Trash" style="${_activeNav === 'trash' ? '' : 'display:none;'}">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>
            Empty Trash
          </button>
          <input type="file" id="gdrive-file-input" style="display: none;" multiple />
        </div>

        <!-- Subbar: Photo Toolbar (when photos) OR Category Chips (when files) -->
        ${_activeNav === 'photos' ? `
          <div class="gdrive-photos-toolbar">
            <div class="gdrive-photos-toolbar-left">
              <div class="gdrive-photos-account-filter">
                <label for="gdrive-photos-acc-select">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
                  <span>Akun:</span>
                </label>
                <select id="gdrive-photos-acc-select" class="gdrive-photos-select">
                  <option value="all" ${_photosAccount === 'all' ? 'selected' : ''}>Semua Akun (All Accounts)</option>
                  ${_gdriveState.accounts.map(acc => `<option value="${_esc(acc.email)}" ${_photosAccount === acc.email ? 'selected' : ''}>${_esc(acc.display_name || acc.email)}</option>`).join('')}
                </select>
              </div>
              <div class="gdrive-photos-type-chips">
                <button class="gdrive-filter-chip gdrive-photos-type-chip ${_photosMediaType === 'all' ? 'active' : ''}" data-type="all">Semua</button>
                <button class="gdrive-filter-chip gdrive-photos-type-chip ${_photosMediaType === 'image' ? 'active' : ''}" data-type="image">Foto</button>
                <button class="gdrive-filter-chip gdrive-photos-type-chip ${_photosMediaType === 'video' ? 'active' : ''}" data-type="video">Video</button>
              </div>
            </div>

            <div class="gdrive-photos-toolbar-right">
              <div class="gdrive-photos-size-toggle" title="Ukuran Tile Foto">
                <button class="gdrive-photos-size-btn ${_photosGridSize === 'sm' ? 'active' : ''}" data-size="sm" title="Ukuran Kecil">S</button>
                <button class="gdrive-photos-size-btn ${_photosGridSize === 'md' ? 'active' : ''}" data-size="md" title="Ukuran Sedang">M</button>
                <button class="gdrive-photos-size-btn ${_photosGridSize === 'lg' ? 'active' : ''}" data-size="lg" title="Ukuran Besar">L</button>
              </div>
              <div class="gdrive-photos-count" id="gdrive-photos-count">${_photosFiles.length} media</div>
            </div>
          </div>
        ` : _activeNav === 'sync' ? `
          <div class="gdrive-subbar gdrive-sync-subbar">
            <div class="gdrive-sync-subbar-info">
              <strong>Folder Sync</strong>
              <span>3-way sync between local folders and Google Drive (with conflict &amp; mass-deletion guard)</span>
            </div>
            <div class="gdrive-sync-subbar-actions">
              <button type="button" class="gdrive-btn outline sm" id="gdrive-sync-refresh-btn">Refresh</button>
              <button type="button" class="gdrive-btn sm" id="gdrive-sync-add-btn">+ Map Local Folder</button>
            </div>
          </div>
        ` : `
          <div class="gdrive-subbar">
            <div class="gdrive-filter-chips">
              <button class="gdrive-filter-chip ${_activeFilter === 'all' ? 'active' : ''}" data-filter="all">All</button>
              <button class="gdrive-filter-chip ${_activeFilter === 'image' ? 'active' : ''}" data-filter="image">Images</button>
              <button class="gdrive-filter-chip ${_activeFilter === 'document' ? 'active' : ''}" data-filter="document">Documents</button>
              <button class="gdrive-filter-chip ${_activeFilter === 'pdf' ? 'active' : ''}" data-filter="pdf">PDF</button>
              <button class="gdrive-filter-chip ${_activeFilter === 'archive' ? 'active' : ''}" data-filter="archive">Archives</button>
            </div>
          </div>
        `}

        <!-- Breadcrumbs -->
        <div class="gdrive-breadcrumbs" id="gdrive-breadcrumbs" style="${(_activeNav === 'photos' || _activeNav === 'sync') ? 'display:none;' : ''}"></div>

        <!-- File List / Grid Container -->
        <div class="gdrive-file-container ${_activeNav === 'photos' ? 'view-photos' : (_activeNav === 'sync' ? 'view-sync' : 'view-' + _viewMode)}" id="gdrive-file-container">
          <div class="gdrive-loading"><div class="gdrive-spinner"></div> ${_activeNav === 'sync' ? 'Loading Folder Sync...' : 'Loading files…'}</div>
        </div>

        <!-- Drag & Drop Zone Overlay -->
        <div class="gdrive-drop-zone" id="gdrive-drop-zone">
          <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
          <span>Drop files here to upload to current directory</span>
        </div>
      </div>
    </div>

    <!-- Full-Width Horizontal Bottom Storage HUD Bar -->
    <div class="gdrive-bottom-storage-bar" id="gdrive-storage-card">
      <div class="gdrive-bottom-storage-info">
        <span class="gdrive-bottom-storage-title" id="gdrive-storage-title">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
          ${isUnion ? '🌐 Storage Pool' : 'Cloud Storage'}
        </span>
        <span id="gdrive-storage-text" class="gdrive-bottom-storage-text">Loading...</span>
      </div>
      <div class="gdrive-bottom-storage-progress-bg">
        <div class="gdrive-storage-progress-bar" id="gdrive-storage-progress" style="width: 0%"></div>
      </div>
      <div class="gdrive-storage-breakdown" id="gdrive-storage-breakdown"></div>
    </div>
  `;

  _wireAccountSwitcher(body);
  _wireCloudToolbar(body);
  if (_activeNav !== 'sync') {
    _wireDragAndDropUpload(body);
  }

  _renderStorage();
  if (_activeNav === 'sync') {
    _loadAndRenderSync(body);
  } else {
    _renderBreadcrumbs();
    _loadFolder();
    _refreshSyncBadgeOnly();
  }
}

function _wireAccountSwitcher(body) {
  const triggerBtn = body.querySelector('#gdrive-account-dropdown-trigger');
  const menu = body.querySelector('#gdrive-account-dropdown-menu');
  const wrapper = body.querySelector('.gdrive-account-dropdown-wrapper');

  if (triggerBtn && menu) {
    triggerBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const isOpen = menu.classList.toggle('open');
      triggerBtn.classList.toggle('active', isOpen);
    });

    const closeOnClickOutside = (e) => {
      if (wrapper && !wrapper.contains(e.target)) {
        menu.classList.remove('open');
        triggerBtn.classList.remove('active');
      }
    };
    document.removeEventListener('click', closeOnClickOutside);
    document.addEventListener('click', closeOnClickOutside);
  }

  // Account item selection
  const dropdownItems = body.querySelectorAll('.gdrive-dropdown-item[data-email]');
  dropdownItems.forEach(item => {
    item.addEventListener('click', (e) => {
      if (e.target.closest('.gdrive-account-disconnect-btn') || e.target.closest('.gdrive-account-reauth-btn')) return;
      const email = item.dataset.email;

      menu?.classList.remove('open');
      triggerBtn?.classList.remove('active');

      if (email === _activeAccount) return;

      _activeAccount = email;
      localStorage.setItem('gdrive_active_account', _activeAccount);

      // Reset navigation stack to root
      _folderStack = [{ id: 'root', name: 'My Drive', account_email: null }];
      _searchMode = false;
      const searchInput = body.querySelector('#gdrive-search');
      if (searchInput) searchInput.value = '';

      _renderBody();

      // Silent sync with backend
      _apiPost('/select-account', { email }).catch(() => {});
    });
  });

  // Disconnect buttons
  const disconnectBtns = body.querySelectorAll('.gdrive-account-disconnect-btn');
  disconnectBtns.forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const email = btn.dataset.email;
      if (!confirm(`Disconnect Google Drive account "${email}"?`)) return;

      try {
        await _apiPost('/disconnect', { email });
        _showToast(`Account "${email}" disconnected`);
        if (_activeAccount === email) {
          _activeAccount = 'all';
          localStorage.setItem('gdrive_active_account', 'all');
        }
        _renderBody();
      } catch (err) {
        _showToast(`Failed to disconnect account: ${err.message}`, true);
      }
    });
  });

  // Re-Auth buttons
  const reauthBtns = body.querySelectorAll('.gdrive-account-reauth-btn');
  reauthBtns.forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      menu?.classList.remove('open');
      triggerBtn?.classList.remove('active');
      _startOAuth();
    });
  });

  // Add Account button inside dropdown
  body.querySelector('#gdrive-dropdown-add-account')?.addEventListener('click', () => {
    menu?.classList.remove('open');
    triggerBtn?.classList.remove('active');
    _startOAuth();
  });

  // Configure OAuth Credentials button inside dropdown
  body.querySelector('#gdrive-dropdown-oauth-config')?.addEventListener('click', () => {
    menu?.classList.remove('open');
    triggerBtn?.classList.remove('active');
    _renderSetup(body, _gdriveState.client_id || '', true);
  });
}

function _updateSyncTabBadge() {
  _syncConflictCount = _syncMappings.reduce((sum, m) => sum + ((m.conflicts && m.conflicts.length) || 0), 0);
  const badge = document.getElementById('gdrive-sync-tab-badge');
  if (!badge) return;
  if (_syncConflictCount > 0) {
    badge.textContent = String(_syncConflictCount);
    badge.hidden = false;
  } else {
    badge.textContent = '';
    badge.hidden = true;
  }
}

async function _refreshSyncBadgeOnly() {
  try {
    const res = await _apiGet('/sync/mappings');
    _syncMappings = Array.isArray(res.mappings) ? res.mappings : [];
    _updateSyncTabBadge();
  } catch {}
}

async function _loadAndRenderSync(body) {
  const container = body.querySelector('#gdrive-file-container');
  if (!container) return;
  container.innerHTML = `<div class="gdrive-loading"><div class="gdrive-spinner"></div> Loading Folder Sync mappings...</div>`;
  try {
    const res = await _apiGet('/sync/mappings');
    _syncMappings = Array.isArray(res.mappings) ? res.mappings : [];
    _updateSyncTabBadge();
    _renderSyncCards(body, container);
  } catch (e) {
    container.innerHTML = `<div class="gdrive-empty"><p>Failed to load Folder Sync: ${_esc(e.message)}</p></div>`;
  }
}

function _renderSyncCards(body, container) {
  const indexBadge = body.querySelector('#gdrive-index-badge .gdrive-index-text');
  if (indexBadge) {
    indexBadge.innerHTML = `<strong>${_syncMappings.length}</strong> Sync Folder(s)`;
  }

  if (_syncMappings.length === 0) {
    container.innerHTML = `
      <div class="gdrive-empty gdrive-sync-empty">
        <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" opacity="0.65"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
        <p style="font-weight:600;margin-top:8px;">No synced folders yet</p>
        <p style="font-size:12px;opacity:0.75;max-width:420px;margin:4px auto 12px;">
          Map a local folder on this computer to a Google Drive folder for automatic 3-way synchronization with conflict handling and mass-deletion protection.
        </p>
        <button type="button" class="gdrive-btn sm" id="gdrive-sync-empty-add-btn">+ Map Local Folder</button>
      </div>
    `;
    container.querySelector('#gdrive-sync-empty-add-btn')?.addEventListener('click', () => _openSyncMappingModal(body));
    return;
  }

  container.innerHTML = `
    <div class="gdrive-sync-list">
      ${_syncMappings.map(m => {
        const status = m.status || 'idle';
        const lastSyncText = m.last_sync ? new Date(m.last_sync * 1000).toLocaleString() : 'Never';
        const intervalText = m.skip_unchanged ? 'Incremental (5m)' : 'Full scan (30s)';
        const isPool = m.account_email === 'auto';
        const isBackup = (m.sync_mode || 'sync') === 'backup';
        const arrow = isBackup ? '&rarr;' : '&harr;';
        const modeLabel = isBackup ? '1-Way Backup' : '2-Way Sync';
        const breakdownEntries = Object.entries(m.account_breakdown || {});
        const breakdownHtml = (isPool && breakdownEntries.length > 0)
          ? `<div class="gdrive-sync-pool-breakdown">${breakdownEntries.map(([em, cnt]) => `<span class="gdrive-sync-pool-chip">${_esc(em)}: <strong>${cnt}</strong></span>`).join('')}</div>`
          : '';
        return `
          <div class="gdrive-sync-card">
            <div class="gdrive-sync-card-head">
              <div class="gdrive-sync-card-meta">
                <div class="gdrive-sync-card-title">${_esc(m.local_path)} ${arrow} ${_esc(m.folder_name || 'My Drive')}</div>
                <div class="gdrive-sync-card-sub">
                  <strong>${modeLabel}</strong> &bull; Account: <strong>${isPool ? 'Auto (Storage Pool)' : _esc(m.account_email)}</strong> &bull; ${m.synced_count || 0} ${isBackup ? 'backed up' : 'synced'} files &bull; ${intervalText} &bull; Last run: ${_esc(lastSyncText)}
                </div>
                ${breakdownHtml}
                ${m.last_error ? `<div class="gdrive-sync-card-error">${_esc(m.last_error)}</div>` : ''}
              </div>
              <div class="gdrive-sync-card-actions">
                <span class="gdrive-sync-status status-${_esc(status)}">${_esc(status)}</span>
                <button type="button" class="gdrive-btn sm" data-gd-sync-run="${_esc(m.id)}">Sync Now</button>
                <button type="button" class="gdrive-btn outline sm" data-gd-sync-toggle="${_esc(m.id)}">${m.enabled ? 'Auto: ON' : 'Auto: OFF'}</button>
                <button type="button" class="gdrive-btn danger sm" data-gd-sync-del="${_esc(m.id)}">Remove</button>
              </div>
            </div>
            ${(m.conflicts && m.conflicts.length > 0) ? `
              <div class="gdrive-sync-conflicts">
                <div class="gdrive-sync-conflicts-title">${m.conflicts.length} Conflict(s) require your choice</div>
                ${m.conflicts.map(c => `
                  <div class="gdrive-sync-conflict-row">
                    <div class="gdrive-sync-conflict-info">
                      <strong>${_esc(c.path)}</strong>
                      <span>Local: ${c.local ? _formatSize(c.local.size) : 'missing'} | Drive: ${c.remote ? _formatSize(c.remote.size) : 'missing'} (${_esc(c.reason)})</span>
                    </div>
                    <div class="gdrive-sync-conflict-actions">
                      <button type="button" class="gdrive-btn outline sm" data-gd-resolve-id="${_esc(m.id)}" data-gd-resolve-path="${_esc(c.path)}" data-gd-resolution="keep_local">Keep Local</button>
                      <button type="button" class="gdrive-btn outline sm" data-gd-resolve-id="${_esc(m.id)}" data-gd-resolve-path="${_esc(c.path)}" data-gd-resolution="keep_remote">Keep Drive</button>
                      <button type="button" class="gdrive-btn outline sm" data-gd-resolve-id="${_esc(m.id)}" data-gd-resolve-path="${_esc(c.path)}" data-gd-resolution="keep_both">Keep Both</button>
                    </div>
                  </div>
                `).join('')}
              </div>
            ` : ''}
            ${(m.logs && m.logs.length > 0) ? `
              <div class="gdrive-sync-logs">
                ${m.logs.slice().reverse().map(l => `<div>[${_esc((l.ts || '').slice(11, 19))}] ${_esc(l.message)}</div>`).join('')}
              </div>
            ` : ''}
          </div>
        `;
      }).join('')}
    </div>
  `;

  container.querySelectorAll('[data-gd-sync-run]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const mid = btn.dataset.gdSyncRun;
      btn.disabled = true;
      btn.textContent = 'Syncing...';
      try {
        const res = await _apiPost(`/sync/mappings/${encodeURIComponent(mid)}/run`, {});
        if (res.ok) {
          _showToast(`Sync complete: ${res.uploaded || 0} up, ${res.downloaded || 0} down, ${res.deleted || 0} del`);
        } else {
          _showToast(res.error || res.message || `Sync status: ${res.status}`, true);
        }
      } catch (e) {
        _showToast(`Sync failed: ${e.message}`, true);
      }
      _loadAndRenderSync(body);
    });
  });

  container.querySelectorAll('[data-gd-sync-toggle]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const mid = btn.dataset.gdSyncToggle;
      try {
        const res = await _apiPost(`/sync/mappings/${encodeURIComponent(mid)}/toggle`, {});
        _showToast(`Auto sync ${res.enabled ? 'enabled' : 'paused'}`);
      } catch (e) {
        _showToast(`Failed to toggle sync: ${e.message}`, true);
      }
      _loadAndRenderSync(body);
    });
  });

  container.querySelectorAll('[data-gd-sync-del]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const mid = btn.dataset.gdSyncDel;
      if (!confirm('Remove this Folder Sync mapping? Files on disk and Google Drive will not be deleted.')) return;
      try {
        const resp = await fetch(`/api/gdrive/sync/mappings/${encodeURIComponent(mid)}`, {
          method: 'DELETE',
          credentials: 'same-origin',
        });
        if (!resp.ok) throw new Error(await resp.text());
        _showToast('Sync mapping removed');
      } catch (e) {
        _showToast(`Failed to remove mapping: ${e.message}`, true);
      }
      _loadAndRenderSync(body);
    });
  });

  container.querySelectorAll('[data-gd-resolve-id]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const mid = btn.dataset.gdResolveId;
      const path = btn.dataset.gdResolvePath;
      const resolution = btn.dataset.gdResolution;
      btn.disabled = true;
      try {
        await _apiPost(`/sync/conflicts/${encodeURIComponent(mid)}/resolve`, { path, resolution });
        _showToast(`Conflict resolved (${resolution})`);
      } catch (e) {
        _showToast(`Failed to resolve conflict: ${e.message}`, true);
      }
      _loadAndRenderSync(body);
    });
  });
}

async function _openSyncMappingModal(body) {
  document.getElementById('gdrive-sync-modal')?.remove();
  const accounts = _gdriveState.accounts || [];
  if (accounts.length === 0) {
    _showToast('Connect at least one Google Drive account first.', true);
    return;
  }

  let selectedAccount = (_activeAccount === 'all' || accounts.length > 1)
    ? 'auto'
    : accounts[0].email;
  let remoteStack = [{ id: 'root', name: 'My Drive' }];
  let selectedLocalPath = '';

  const overlay = document.createElement('div');
  overlay.id = 'gdrive-sync-modal';
  overlay.className = 'gdrive-sync-modal-overlay';
  overlay.innerHTML = `
    <div class="gdrive-sync-modal" role="dialog" aria-modal="true" aria-labelledby="gdrive-sync-modal-title">
      <div class="gdrive-sync-modal-head">
        <h3 id="gdrive-sync-modal-title">Map Local Folder to Google Drive</h3>
        <button type="button" class="gdrive-btn outline sm" id="gdrive-sync-modal-close" aria-label="Close">Close</button>
      </div>

      <div class="gdrive-field">
        <label for="gd-sync-local-input">Local Folder</label>
        <input type="text" id="gd-sync-local-input" placeholder="Select folder below or paste full path..." />
        <div class="gdrive-sync-dir-list" id="gd-sync-local-list"></div>
      </div>

      <div class="gdrive-field">
        <label for="gd-sync-account-select">Google Drive Account</label>
        <select id="gd-sync-account-select">
          <option value="auto" ${selectedAccount === 'auto' ? 'selected' : ''}>Auto (Storage Pool: ${accounts.length} accounts)</option>
          ${accounts.map(a => `<option value="${_esc(a.email)}" ${a.email === selectedAccount ? 'selected' : ''}>${_esc(a.display_name || a.email)} (${_esc(a.email)})</option>`).join('')}
        </select>
      </div>

      <div class="gdrive-field" id="gd-sync-pool-field" style="${selectedAccount === 'auto' ? '' : 'display:none;'}">
        <label for="gd-sync-pool-folder-input">Storage Pool Folder Name</label>
        <input type="text" id="gd-sync-pool-folder-input" placeholder="e.g. OWS Backup" />
        <div class="gdrive-sync-dir-empty" style="padding:4px 0 0;">New files automatically go to the account with the most free space under this folder name.</div>
      </div>

      <div class="gdrive-field" id="gd-sync-single-remote-field" style="${selectedAccount === 'auto' ? 'display:none;' : ''}">
        <div class="gdrive-sync-remote-head">
          <label>Remote Google Drive Folder: <code id="gd-sync-remote-crumb">My Drive</code></label>
          <button type="button" class="gdrive-btn outline sm" id="gd-sync-new-remote-folder">+ New Folder</button>
        </div>
        <div class="gdrive-sync-dir-list" id="gd-sync-remote-list"></div>
      </div>

      <div class="gdrive-field">
        <label for="gd-sync-mode-select">Mode</label>
        <select id="gd-sync-mode-select">
          <option value="backup" selected>Auto Backup (1-Way: Local &rarr; Drive, deleting locally keeps Drive files)</option>
          <option value="sync">Folder Sync (2-Way: mirror edits and deletions both ways)</option>
        </select>
      </div>

      <label class="gdrive-sync-check">
        <input type="checkbox" id="gd-sync-skip-unchanged" checked />
        Skip unchanged files when scanning (size + mtime, 5m interval)
      </label>
      <label class="gdrive-sync-check">
        <input type="checkbox" id="gd-sync-match-size" />
        Treat same-size files already in both places as synced on first scan
      </label>

      <div class="gdrive-sync-modal-actions">
        <button type="button" class="gdrive-btn outline" id="gd-sync-cancel-btn">Cancel</button>
        <button type="button" class="gdrive-btn" id="gd-sync-save-btn">Save Mapping &amp; Enable Sync</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  const onEsc = (e) => {
    if (e.key === 'Escape') closeModal();
  };
  const closeModal = () => {
    document.removeEventListener('keydown', onEsc);
    overlay.remove();
  };
  document.addEventListener('keydown', onEsc);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeModal();
  });
  overlay.querySelector('#gdrive-sync-modal-close')?.addEventListener('click', closeModal);
  overlay.querySelector('#gd-sync-cancel-btn')?.addEventListener('click', closeModal);

  const localInput = overlay.querySelector('#gd-sync-local-input');
  const localList = overlay.querySelector('#gd-sync-local-list');
  const remoteList = overlay.querySelector('#gd-sync-remote-list');
  const remoteCrumb = overlay.querySelector('#gd-sync-remote-crumb');
  const accountSel = overlay.querySelector('#gd-sync-account-select');
  const poolField = overlay.querySelector('#gd-sync-pool-field');
  const poolFolderInput = overlay.querySelector('#gd-sync-pool-folder-input');
  const singleRemoteField = overlay.querySelector('#gd-sync-single-remote-field');

  function syncPoolFieldVisibility() {
    const isPool = selectedAccount === 'auto';
    if (poolField) poolField.style.display = isPool ? '' : 'none';
    if (singleRemoteField) singleRemoteField.style.display = isPool ? 'none' : '';
  }

  function suggestPoolFolderName(pathStr) {
    if (!poolFolderInput || poolFolderInput.dataset.touched === '1') return;
    const parts = String(pathStr || '').replace(/[\\/]+$/, '').split(/[\\/]/);
    const base = parts[parts.length - 1] || '';
    if (base && !/^[A-Za-z]:$/.test(base)) {
      poolFolderInput.value = base;
    }
  }
  poolFolderInput?.addEventListener('input', () => { poolFolderInput.dataset.touched = '1'; });
  localInput?.addEventListener('input', () => suggestPoolFolderName(localInput.value));

  async function loadLocalDirs(targetPath = '') {
    localList.innerHTML = `<div class="gdrive-sync-dir-empty">Loading...</div>`;
    try {
      const res = await _apiGet(`/sync/browse?path=${encodeURIComponent(targetPath)}`);
      if (res.current) {
        selectedLocalPath = res.current;
        localInput.value = res.current;
        suggestPoolFolderName(res.current);
      }
      const rows = [];
      if (res.current) {
        rows.push(`<button type="button" class="gdrive-sync-dir-row" data-local-dir="${_esc(res.parent || '')}">.. (Parent Directory)</button>`);
      }
      (res.dirs || []).forEach(d => {
        rows.push(`<button type="button" class="gdrive-sync-dir-row" data-local-dir="${_esc(d.path)}">${_esc(d.name)}</button>`);
      });
      localList.innerHTML = rows.length ? rows.join('') : `<div class="gdrive-sync-dir-empty">No subfolders</div>`;
      localList.querySelectorAll('[data-local-dir]').forEach(row => {
        row.addEventListener('click', () => loadLocalDirs(row.dataset.localDir));
      });
    } catch (e) {
      localList.innerHTML = `<div class="gdrive-sync-dir-empty">${_esc(e.message)}</div>`;
    }
  }

  async function loadRemoteDirs() {
    const current = remoteStack[remoteStack.length - 1];
    remoteCrumb.textContent = remoteStack.map(s => s.name).join(' / ');
    remoteList.innerHTML = `<div class="gdrive-sync-dir-empty">Loading Drive folders...</div>`;
    try {
      const res = await _apiGet(`/sync/remote-folders?account_email=${encodeURIComponent(selectedAccount)}&parent_id=${encodeURIComponent(current.id)}`);
      const rows = [];
      if (remoteStack.length > 1) {
        rows.push(`<button type="button" class="gdrive-sync-dir-row" data-remote-up="1">.. (Parent Folder)</button>`);
      }
      (res.folders || []).forEach(f => {
        rows.push(`<button type="button" class="gdrive-sync-dir-row" data-remote-id="${_esc(f.id)}" data-remote-name="${_esc(f.name)}">${_esc(f.name)}</button>`);
      });
      remoteList.innerHTML = rows.length ? rows.join('') : `<div class="gdrive-sync-dir-empty">No subfolders here (files will sync directly into "${_esc(current.name)}")</div>`;
      remoteList.querySelector('[data-remote-up]')?.addEventListener('click', () => {
        remoteStack.pop();
        loadRemoteDirs();
      });
      remoteList.querySelectorAll('[data-remote-id]').forEach(row => {
        row.addEventListener('click', () => {
          remoteStack.push({ id: row.dataset.remoteId, name: row.dataset.remoteName });
          loadRemoteDirs();
        });
      });
    } catch (e) {
      remoteList.innerHTML = `<div class="gdrive-sync-dir-empty">${_esc(e.message)}</div>`;
    }
  }

  accountSel?.addEventListener('change', () => {
    selectedAccount = accountSel.value;
    syncPoolFieldVisibility();
    if (selectedAccount !== 'auto') {
      remoteStack = [{ id: 'root', name: 'My Drive' }];
      loadRemoteDirs();
    }
  });

  overlay.querySelector('#gd-sync-new-remote-folder')?.addEventListener('click', async () => {
    const name = prompt('New Google Drive folder name:');
    if (!name || !name.trim()) return;
    const current = remoteStack[remoteStack.length - 1];
    try {
      const res = await _apiPost('/create-folder', {
        name: name.trim(),
        parent_id: current.id,
        account_email: selectedAccount,
      });
      if (res && res.folder && res.folder.id) {
        remoteStack.push({ id: res.folder.id, name: res.folder.name || name.trim() });
      }
      await loadRemoteDirs();
      _showToast(`Created Drive folder "${name.trim()}"`);
    } catch (e) {
      _showToast(`Failed to create folder: ${e.message}`, true);
    }
  });

  overlay.querySelector('#gd-sync-save-btn')?.addEventListener('click', async () => {
    const local_path = (localInput.value || selectedLocalPath).trim();
    if (!local_path) {
      _showToast('Select or enter a local folder path.', true);
      return;
    }
    const current = remoteStack[remoteStack.length - 1];
    const isPool = selectedAccount === 'auto';
    const poolName = (poolFolderInput?.value || '').trim();
    const sync_mode = overlay.querySelector('#gd-sync-mode-select')?.value || 'backup';
    const saveBtn = overlay.querySelector('#gd-sync-save-btn');
    saveBtn.disabled = true;
    try {
      await _apiPost('/sync/mappings', {
        local_path,
        account_email: selectedAccount,
        folder_id: isPool ? 'pool' : current.id,
        folder_name: isPool ? (poolName || local_path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || 'OWS Sync') : remoteStack.map(s => s.name).join(' / '),
        sync_mode,
        enabled: true,
        skip_unchanged: Boolean(overlay.querySelector('#gd-sync-skip-unchanged')?.checked),
        match_same_size: Boolean(overlay.querySelector('#gd-sync-match-size')?.checked),
      });
      closeModal();
      _showToast(sync_mode === 'backup' ? '1-Way Auto Backup added' : (isPool ? 'Auto Storage Pool sync added' : 'Folder Sync mapping added'));
      _loadAndRenderSync(body);
    } catch (e) {
      _showToast(`Failed to save mapping: ${e.message}`, true);
      saveBtn.disabled = false;
    }
  });

  syncPoolFieldVisibility();
  loadLocalDirs('');
  if (selectedAccount !== 'auto') {
    loadRemoteDirs();
  }
}

function _wireCloudToolbar(body) {
  // Nav tabs (My Drive / Shared with me / Recent / Google Foto / Trash / Folder Sync)
  const myDriveTab = body.querySelector('#gdrive-nav-mydrive');
  const sharedTab = body.querySelector('#gdrive-nav-shared');
  const recentTab = body.querySelector('#gdrive-nav-recent');
  const photosTab = body.querySelector('#gdrive-nav-photos');
  const trashTab = body.querySelector('#gdrive-nav-trash');
  const syncTab = body.querySelector('#gdrive-nav-sync');

  myDriveTab?.addEventListener('click', () => {
    if (_activeNav === 'mydrive') return;
    _activeNav = 'mydrive';
    _folderStack = [{ id: 'root', name: 'My Drive', account_email: null }];
    _searchMode = false;
    _renderBody();
  });

  sharedTab?.addEventListener('click', () => {
    if (_activeNav === 'shared') return;
    _activeNav = 'shared';
    _searchMode = false;
    _renderBody();
  });

  recentTab?.addEventListener('click', () => {
    if (_activeNav === 'recent') return;
    _activeNav = 'recent';
    _searchMode = false;
    _renderBody();
  });

  photosTab?.addEventListener('click', () => {
    if (_activeNav === 'photos') return;
    _activeNav = 'photos';
    _searchMode = false;
    _renderBody();
  });

  trashTab?.addEventListener('click', () => {
    if (_activeNav === 'trash') return;
    _activeNav = 'trash';
    _searchMode = false;
    _renderBody();
  });

  syncTab?.addEventListener('click', () => {
    if (_activeNav === 'sync') return;
    _activeNav = 'sync';
    _searchMode = false;
    _renderBody();
  });

  body.querySelector('#gdrive-sync-refresh-btn')?.addEventListener('click', () => _loadAndRenderSync(body));
  body.querySelector('#gdrive-sync-add-btn')?.addEventListener('click', () => _openSyncMappingModal(body));

  // Google Foto Subbar controls
  const photosAccSelect = body.querySelector('#gdrive-photos-acc-select');
  photosAccSelect?.addEventListener('change', () => {
    _photosAccount = photosAccSelect.value;
    _loadPhotos(true);
  });

  const photosTypeChips = body.querySelectorAll('.gdrive-photos-type-chip');
  photosTypeChips.forEach(chip => {
    chip.addEventListener('click', () => {
      _photosMediaType = chip.dataset.type;
      photosTypeChips.forEach(c => c.classList.toggle('active', c === chip));
      _loadPhotos(true);
    });
  });

  const photosSizeBtns = body.querySelectorAll('.gdrive-photos-size-btn');
  photosSizeBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      _photosGridSize = btn.dataset.size;
      localStorage.setItem('gdrive_photos_grid_size', _photosGridSize);
      photosSizeBtns.forEach(b => b.classList.toggle('active', b === btn));
      const grids = body.querySelectorAll('.gdrive-photos-grid');
      grids.forEach(g => {
        g.className = `gdrive-photos-grid size-${_photosGridSize}`;
      });
    });
  });

  // Empty trash button
  const emptyTrashBtn = body.querySelector('#gdrive-empty-trash-btn');
  emptyTrashBtn?.addEventListener('click', async () => {
    const isUnion = _isUnionMode();
    const promptMsg = isUnion
      ? 'Are you sure you want to empty the trash across ALL connected Google Drive accounts? ALL files in trash will be permanently deleted.'
      : 'Are you sure you want to empty the trash? ALL files in trash will be permanently deleted and cannot be recovered.';
    if (!confirm(promptMsg)) return;

    emptyTrashBtn.disabled = true;
    try {
      await _apiPost('/empty-trash', { account_email: isUnion ? 'all' : _activeAccount });
      _showToast('Trash emptied successfully');
      _loadFolder();
    } catch (e) {
      _showToast(`Failed to empty trash: ${e.message}`, true);
    } finally {
      emptyTrashBtn.disabled = false;
    }
  });

  // View mode switcher
  const gridBtn = body.querySelector('#gdrive-view-grid-btn');
  const listBtn = body.querySelector('#gdrive-view-list-btn');
  const container = body.querySelector('#gdrive-file-container');

  gridBtn?.addEventListener('click', () => {
    _viewMode = 'grid';
    localStorage.setItem('gdrive-view-mode', 'grid');
    gridBtn.classList.add('active');
    listBtn.classList.remove('active');
    if (container) {
      container.className = 'gdrive-file-container view-grid';
      _renderFilteredFiles();
    }
  });

  listBtn?.addEventListener('click', () => {
    _viewMode = 'list';
    localStorage.setItem('gdrive-view-mode', 'list');
    listBtn.classList.add('active');
    gridBtn.classList.remove('active');
    if (container) {
      container.className = 'gdrive-file-container view-list';
      _renderFilteredFiles();
    }
  });

  // Refresh
  body.querySelector('#gdrive-refresh-btn')?.addEventListener('click', () => {
    if (_activeNav === 'photos') {
      _loadPhotos(true);
    } else {
      _searchMode ? _doSearch() : _loadFolder();
    }
  });

  // Upload & Folder Creation
  const fileInput = body.querySelector('#gdrive-file-input');
  const uploadBtn = body.querySelector('#gdrive-upload-btn');
  const newFolderBtn = body.querySelector('#gdrive-new-folder-btn');

  uploadBtn?.addEventListener('click', () => fileInput?.click());

  newFolderBtn?.addEventListener('click', async () => {
    const folderName = prompt('Enter new folder name:');
    if (!folderName || !folderName.trim()) return;

    const currentFolder = _folderStack[_folderStack.length - 1];
    const isUnion = _isUnionMode();
    const targetAccount = currentFolder.account_email || (isUnion ? 'auto' : _activeAccount);

    newFolderBtn.disabled = true;
    try {
      const res = await _apiPost('/create-folder', {
        name: folderName.trim(),
        parent_id: currentFolder.id,
        account_email: targetAccount,
      });
      const accInfo = res.folder?.account_name ? ` in ${res.folder.account_name}` : '';
      _showToast(`Folder "${folderName}" created${accInfo}`);
      _loadFolder();
    } catch (e) {
      _showToast(`Failed to create folder: ${e.message}`, true);
    } finally {
      newFolderBtn.disabled = false;
    }
  });

  fileInput?.addEventListener('change', async () => {
    const files = Array.from(fileInput.files || []);
    if (!files.length) return;
    await _uploadFiles(files);
    fileInput.value = '';
  });

  // Filter category chips
  const filterChips = body.querySelectorAll('.gdrive-filter-chip');
  filterChips.forEach(chip => {
    chip.addEventListener('click', () => {
      _activeFilter = chip.dataset.filter;
      filterChips.forEach(c => c.classList.toggle('active', c === chip));
      _renderFilteredFiles();
    });
  });

  // Search input
  const searchInput = body.querySelector('#gdrive-search');
  let searchTimer;
  searchInput?.addEventListener('input', () => {
    clearTimeout(searchTimer);
    const q = searchInput.value.trim();
    searchTimer = setTimeout(() => {
      if (q.length >= 2) {
        _searchMode = true;
        _doSearch(q);
      } else if (q.length === 0 && _searchMode) {
        _searchMode = false;
        _loadFolder();
      }
    }, 400);
  });
}

function _wireDragAndDropUpload(body) {
  const main = body.querySelector('#gdrive-cloud-main');
  const dropZone = body.querySelector('#gdrive-drop-zone');
  if (!main || !dropZone) return;

  let dragCounter = 0;

  main.addEventListener('dragover', (e) => {
    if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  });

  main.addEventListener('dragenter', (e) => {
    if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
      e.preventDefault();
      dragCounter++;
      dropZone.classList.add('active');
    }
  });

  main.addEventListener('dragleave', () => {
    dragCounter = Math.max(0, dragCounter - 1);
    if (dragCounter === 0) {
      dropZone.classList.remove('active');
    }
  });

  main.addEventListener('drop', async (e) => {
    dragCounter = 0;
    dropZone.classList.remove('active');
    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      await _uploadFiles(files);
    }
  });
}

async function _uploadFiles(files) {
  const currentFolder = _folderStack[_folderStack.length - 1];
  const parentId = currentFolder.id;
  const isUnion = _isUnionMode();
  const targetAccount = currentFolder.account_email || (isUnion ? 'auto' : _activeAccount);

  const uploadBtn = document.getElementById('gdrive-upload-btn');

  if (uploadBtn) {
    uploadBtn.disabled = true;
    uploadBtn.innerHTML = `<div class="gdrive-spinner" style="width: 10px; height: 10px; border-width: 1.5px; margin-right: 4px;"></div> Uploading...`;
  }

  try {
    for (const file of files) {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('parent_id', parentId);
      if (targetAccount) {
        formData.append('account_email', targetAccount);
      }

      const resp = await fetch('/api/gdrive/upload', {
        method: 'POST',
        body: formData,
      });

      if (!resp.ok) {
        const txt = await resp.text();
        throw new Error(txt || resp.statusText);
      }

      const resData = await resp.json();
      const targetLabel = resData.target_account_name || resData.target_account;
      if (targetLabel && isUnion) {
        _showToast(`Uploaded "${file.name}" → [${targetLabel}] (Auto-Balanced)`);
      } else {
        _showToast(`Uploaded "${file.name}"`);
      }
    }

    _loadFolder();
    // Refresh status in background to update quota
    _apiGet('/status').then(status => {
      _gdriveState = status;
      _renderStorage();
    }).catch(() => {});
  } catch (e) {
    console.error(e);
    _showToast(`Upload failed: ${e.message}`, true);
  } finally {
    if (uploadBtn) {
      uploadBtn.disabled = false;
      uploadBtn.innerHTML = `
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
        Upload
      `;
    }
  }
}

function _renderStorage() {
  const storageTitle = document.getElementById('gdrive-storage-title');
  const storageText = document.getElementById('gdrive-storage-text');
  const progressBg = document.querySelector('.gdrive-bottom-storage-progress-bg');
  const breakdownContainer = document.getElementById('gdrive-storage-breakdown');
  if (!storageText || !progressBg) return;

  const isUnion = _isUnionMode();

  if (isUnion && _gdriveState.unified_storage) {
    const uni = _gdriveState.unified_storage;
    if (!uni.total_limit) {
      storageText.textContent = '';
      return;
    }

    const usedStr = _formatSize(uni.total_usage);
    const totalStr = _formatSize(uni.total_limit);
    const freeStr = _formatSize(uni.total_free);
    const rawPct = uni.total_limit > 0 ? (uni.total_usage / uni.total_limit * 100) : 0;
    const percentStr = rawPct > 0 && rawPct < 0.01 ? rawPct.toFixed(3) : (rawPct > 0 && rawPct < 0.1 ? rawPct.toFixed(2) : (rawPct > 0 ? rawPct.toFixed(1) : '0'));

    if (storageTitle) {
      storageTitle.innerHTML = `
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
        🌐 Storage Pool
      `;
    }

    storageText.innerHTML = `<strong>${usedStr}</strong> / ${totalStr} (${percentStr}%) • <span style="opacity:0.8;color:var(--brand-color,#4285f4);">${freeStr} Free</span>`;

    // Render multi-segmented progress bar
    if (Array.isArray(uni.accounts) && uni.total_limit > 0) {
      progressBg.innerHTML = uni.accounts.map(acc => {
        let segPct = Math.max(0, (acc.usage / uni.total_limit) * 100);
        if (acc.usage > 0 && segPct < 0.5) segPct = 0.5; // Ensure subtle visual segment if files exist
        const col = _getAccountColor(acc.email);
        return `<div class="gdrive-storage-segment" style="width:${segPct}%;background:${col.bg};" title="${_esc(acc.display_name)}: ${_formatSize(acc.usage)} / ${_formatSize(acc.limit)}"></div>`;
      }).join('');
    }

    if (breakdownContainer && Array.isArray(uni.accounts)) {
      breakdownContainer.innerHTML = uni.accounts.map(acc => {
        const u = _formatSize(acc.usage);
        const l = _formatSize(acc.limit);
        const f = _formatSize(acc.free);
        const rawP = acc.limit > 0 ? ((acc.usage / acc.limit) * 100) : 0;
        const pStr = rawP > 0 && rawP < 0.01 ? rawP.toFixed(3) : (rawP > 0 && rawP < 0.1 ? rawP.toFixed(2) : (rawP > 0 ? rawP.toFixed(1) : '0'));
        const col = _getAccountColor(acc.email);
        return `
          <div class="gdrive-storage-chip" title="${_esc(acc.email)}: ${u} dari ${l} (${f} free)">
            <span class="gdrive-badge-dot" style="background:${col.dot}"></span>
            <span class="gdrive-storage-chip-name">${_esc(acc.display_name || acc.email)}:</span>
            <strong>${u}/${l} (${pStr}%)</strong>
          </div>
        `;
      }).join('');
    }
  } else {
    // Single active account
    const accounts = _gdriveState.unified_storage?.accounts || [];
    const currentAcc = accounts.find(a => a.email === _activeAccount) || _gdriveState.accounts.find(a => a.email === _activeAccount);
    const quota = currentAcc || _gdriveState.storage;
    if (!quota || !quota.limit) {
      storageText.textContent = '';
      return;
    }

    const used = quota.usage;
    const total = quota.limit;
    const free = Math.max(0, total - used);
    const rawP = total > 0 ? (used / total * 100) : 0;
    const percentStr = rawP > 0 && rawP < 0.01 ? rawP.toFixed(3) : (rawP > 0 && rawP < 0.1 ? rawP.toFixed(2) : (rawP > 0 ? rawP.toFixed(1) : '0'));

    const usedStr = _formatSize(used);
    const totalStr = _formatSize(total);
    const freeStr = _formatSize(free);
    const col = _getAccountColor(_activeAccount);

    if (storageTitle) {
      const displayName = currentAcc?.display_name || _activeAccount;
      storageTitle.innerHTML = `
        <span class="gdrive-badge-dot" style="background:${col.dot}"></span>
        Cloud Storage (${_esc(displayName)})
      `;
    }

    storageText.innerHTML = `<strong>${usedStr}</strong> / ${totalStr} (${percentStr}%) • <span style="opacity:0.8">${freeStr} Free</span>`;
    progressBg.innerHTML = `<div class="gdrive-storage-segment" style="width:${Math.max(0.5, rawP)}%;background:${col.bg};"></div>`;

    if (breakdownContainer) {
      breakdownContainer.innerHTML = '';
    }
  }
}

function _renderBreadcrumbs() {
  const container = document.getElementById('gdrive-breadcrumbs');
  if (!container) return;

  if (_activeNav === 'trash') {
    container.innerHTML = `<span class="gdrive-breadcrumb active">Trash</span>`;
    return;
  }
  if (_activeNav === 'shared') {
    container.innerHTML = `<span class="gdrive-breadcrumb active">Shared with me</span>`;
    return;
  }
  if (_activeNav === 'recent') {
    container.innerHTML = `<span class="gdrive-breadcrumb active">Recent</span>`;
    return;
  }
  if (_activeNav === 'photos') {
    container.innerHTML = `<span class="gdrive-breadcrumb active">Google Foto</span>`;
    return;
  }

  if (_searchMode) {
    container.innerHTML = `<span class="gdrive-breadcrumb active">Search Results</span>`;
    return;
  }

  container.innerHTML = _folderStack.map((f, i) => {
    const isLast = i === _folderStack.length - 1;
    const sep = i > 0 ? `<span class="gdrive-breadcrumb-sep">›</span>` : '';
    const accTag = f.account_email ? ` <span class="gdrive-breadcrumb-acc">[${_esc(f.account_email)}]</span>` : '';
    return `${sep}<button class="gdrive-breadcrumb${isLast ? ' active' : ''}" data-idx="${i}">${_esc(f.name)}${accTag}</button>`;
  }).join('');

  container.querySelectorAll('.gdrive-breadcrumb:not(.active)').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.dataset.idx, 10);
      _folderStack = _folderStack.slice(0, idx + 1);
      _renderBreadcrumbs();
      _loadFolder();
    });
  });
}

async function _loadFolder() {
  const container = document.getElementById('gdrive-file-container');
  if (!container) return;

  if (_activeNav === 'photos') {
    _loadPhotos(true);
    return;
  }

  container.innerHTML = `<div class="gdrive-loading"><div class="gdrive-spinner"></div> Loading files...</div>`;

  try {
    let data;
    const isUnion = _isUnionMode();
    if (_activeNav === 'trash') {
      const qAcc = isUnion ? 'all' : _activeAccount;
      data = await _apiGet(`/trash?account_email=${encodeURIComponent(qAcc)}`);
    } else if (_activeNav === 'shared') {
      const qAcc = isUnion ? 'all' : _activeAccount;
      data = await _apiGet(`/shared?account_email=${encodeURIComponent(qAcc)}`);
    } else if (_activeNav === 'recent') {
      const qAcc = isUnion ? 'all' : _activeAccount;
      data = await _apiGet(`/recent?account_email=${encodeURIComponent(qAcc)}`);
    } else {
      const current = _folderStack[_folderStack.length - 1];
      let qAcc;
      if (current.account_email) {
        qAcc = current.account_email;
      } else if (isUnion) {
        qAcc = 'all';
      } else {
        qAcc = _activeAccount;
      }
      data = await _apiGet(`/list?folder_id=${encodeURIComponent(current.id)}&account_email=${encodeURIComponent(qAcc)}`);
    }
    _rawFilesCache = data.files || [];
    _renderFilteredFiles();
  } catch (e) {
    console.error('GDrive loadFolder error:', e);
    const msg = e.message.toLowerCase();
    if ((msg.includes('401') || msg.includes('unauthorized') || msg.includes('not connected')) && (!_gdriveState.accounts || _gdriveState.accounts.length === 0)) {
      container.innerHTML = `
        <div class="gdrive-empty">
          <p>Google Drive account is not connected or session expired.</p>
          <button class="gdrive-btn" id="gdrive-reauth-btn" style="margin-top: 8px;">
            Authorize / Connect Account
          </button>
        </div>
      `;
      document.getElementById('gdrive-reauth-btn')?.addEventListener('click', _startOAuth);
    } else {
      container.innerHTML = `
        <div class="gdrive-empty">
          <p style="color:var(--red,#e06c75);">Failed to load files: ${_esc(e.message)}</p>
          <button class="gdrive-btn sm outline" id="gdrive-retry-load-btn" style="margin-top: 8px;">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M3 21v-5h5"/></svg>
            Retry
          </button>
        </div>
      `;
      document.getElementById('gdrive-retry-load-btn')?.addEventListener('click', _loadFolder);
    }
  }
}

async function _doSearch(q) {
  const container = document.getElementById('gdrive-file-container');
  if (!container) return;

  if (!q) {
    const searchInput = document.getElementById('gdrive-search');
    q = searchInput?.value.trim();
  }
  if (!q) return;

  _renderBreadcrumbs();
  container.innerHTML = `<div class="gdrive-loading"><div class="gdrive-spinner"></div> Searching files…</div>`;

  try {
    const isUnion = _isUnionMode();
    const qAcc = isUnion ? 'all' : _activeAccount;
    const data = await _apiGet(`/search?q=${encodeURIComponent(q)}&account_email=${encodeURIComponent(qAcc)}`);
    _rawFilesCache = data.files || [];
    _renderFilteredFiles();
  } catch (e) {
    container.innerHTML = `<div class="gdrive-empty"><p>Search error: ${_esc(e.message)}</p></div>`;
  }
}

function _renderFilteredFiles() {
  const container = document.getElementById('gdrive-file-container');
  if (!container) return;

  container.className = `gdrive-file-container view-${_viewMode}`;

  let filtered = _rawFilesCache.slice();

  // Apply Filter Category Chips
  if (_activeFilter === 'image') {
    filtered = filtered.filter(f => (f.mimeType || '').startsWith('image/'));
  } else if (_activeFilter === 'document') {
    filtered = filtered.filter(f => (f.mimeType || '').includes('document') || (f.mimeType || '').includes('text') || (f.name || '').match(/\.(doc|docx|txt|rtf|md)$/i));
  } else if (_activeFilter === 'pdf') {
    filtered = filtered.filter(f => (f.mimeType || '').includes('pdf') || (f.name || '').toLowerCase().endsWith('.pdf'));
  } else if (_activeFilter === 'archive') {
    filtered = filtered.filter(f => (f.mimeType || '').includes('zip') || (f.mimeType || '').includes('compressed') || (f.name || '').match(/\.(zip|tar|gz|7z|rar)$/i));
  }

  // Update file indexing count badge
  const indexBadgeText = document.querySelector('#gdrive-index-badge .gdrive-index-text');
  if (indexBadgeText) {
    const totalCount = _rawFilesCache.length;
    const filterText = _activeFilter !== 'all' ? ` (${filtered.length} filtered)` : '';
    indexBadgeText.innerHTML = `⚡ <strong>${totalCount}</strong> Indexed Files${filterText}`;
  }

  if (!filtered.length) {
    container.innerHTML = `
      <div class="gdrive-empty">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
        </svg>
        <span>No files found in this view</span>
      </div>
    `;
    return;
  }

  // Sort: folders first, then files
  const sorted = [...filtered].sort((a, b) => {
    const af = _isFolder(a.mimeType) ? 0 : 1;
    const bf = _isFolder(b.mimeType) ? 0 : 1;
    if (af !== bf) return af - bf;
    return (a.name || '').localeCompare(b.name || '');
  });

  if (_viewMode === 'grid') {
    _renderGridView(container, sorted);
  } else {
    _renderListView(container, sorted);
  }
}

function _renderGridView(container, files) {
  const isUnion = _isUnionMode();

  container.innerHTML = files.map(f => {
    const folder = _isFolder(f.mimeType);
    const size = folder ? '' : _formatSize(f.size);
    const date = _activeNav === 'shared' && f.sharedWithMeTime ? 'Shared ' + _formatDate(f.sharedWithMeTime) : (_activeNav === 'recent' && f.viewedByMeTime ? 'Viewed ' + _formatDate(f.viewedByMeTime) : _formatDate(f.modifiedTime));
    const iconHtml = _fileTypeIcon(f.mimeType);
    const isImage = (f.mimeType || '').startsWith('image/') && f.thumbnailLink;
    const accEmail = f.account_email || '';
    const accName = f.account_name || accEmail;
    const col = _getAccountColor(accEmail);
    const ownerName = (f.owners && f.owners[0]) ? (f.owners[0].displayName || f.owners[0].emailAddress) : '';

    const ownerBadgeHtml = (_activeNav === 'shared' && ownerName) ? `
      <div class="gdrive-file-owner-badge" title="Owner: ${_esc(ownerName)}">
        👤 ${_esc(ownerName)}
      </div>
    ` : '';

    const accBadgeHtml = (isUnion && accEmail) ? `
      <div class="gdrive-file-account-badge" title="Stored in: ${_esc(accName)} (${_esc(accEmail)})" style="border-color:${col.border};">
        <span class="gdrive-badge-dot" style="background:${col.dot};"></span>
        <span class="gdrive-badge-text">${_esc(accName)}</span>
      </div>
    ` : '';

    return `
      <div class="gdrive-grid-card" data-id="${_esc(f.id)}" data-name="${_esc(f.name)}" data-mime="${_esc(f.mimeType)}" data-folder="${folder ? '1' : '0'}" data-account="${_esc(accEmail)}">
        <div class="gdrive-grid-card-icon">
          ${isImage ? `<img class="thumb" src="${_esc(f.thumbnailLink)}" alt="${_esc(f.name)}" />` : iconHtml}
        </div>
        <div class="gdrive-grid-card-name" title="${_esc(f.name)}">${_esc(f.name)}</div>
        <div class="gdrive-grid-card-meta">
          <span>${folder ? 'Folder' : (size || 'File')}</span>
          <span>${date}</span>
        </div>
        ${ownerBadgeHtml}
        ${accBadgeHtml}
        <div class="gdrive-file-actions gdrive-grid-actions">
          ${_activeNav === 'trash' ? `
            <button class="gdrive-btn sm outline" data-action="restore" title="Restore file from Trash">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>
              Restore
            </button>
            <button class="gdrive-btn sm danger" data-action="delete-permanently" title="Delete permanently">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          ` : `
            ${!folder ? `
              <button class="gdrive-btn sm" data-action="download" title="Download to Downloads folder">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
              </button>
            ` : ''}
            <button class="gdrive-btn sm outline" data-action="rename" title="Rename">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 1 1 3 3L12 15l-4 1 1-4z"/></svg>
            </button>
            <button class="gdrive-btn sm danger" data-action="delete" title="Move to Trash">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>
            </button>
            ${f.webViewLink ? `<button class="gdrive-btn sm outline" data-action="open-drive" data-link="${_esc(f.webViewLink)}" title="Open in Google Drive">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
            </button>` : ''}
          `}
        </div>
      </div>
    `;
  }).join('');

  _wireFileCardEvents(container);
}

function _renderListView(container, files) {
  const isUnion = _isUnionMode();

  container.innerHTML = files.map(f => {
    const folder = _isFolder(f.mimeType);
    const size = folder ? '' : _formatSize(f.size);
    const date = _activeNav === 'shared' && f.sharedWithMeTime ? 'Shared ' + _formatDate(f.sharedWithMeTime) : (_activeNav === 'recent' && f.viewedByMeTime ? 'Viewed ' + _formatDate(f.viewedByMeTime) : _formatDate(f.modifiedTime));
    const ownerName = (f.owners && f.owners[0]) ? (f.owners[0].displayName || f.owners[0].emailAddress) : '';
    const metaParts = [size, date];
    if (_activeNav === 'shared' && ownerName) metaParts.push('Owner: ' + ownerName);
    const meta = metaParts.filter(Boolean).join(' · ');
    const iconHtml = _fileTypeIcon(f.mimeType);
    const accEmail = f.account_email || '';
    const accName = f.account_name || accEmail;
    const col = _getAccountColor(accEmail);

    const accBadgeHtml = (isUnion && accEmail) ? `
      <span class="gdrive-file-account-badge list-badge" title="Stored in: ${_esc(accName)} (${_esc(accEmail)})" style="border-color:${col.border};">
        <span class="gdrive-badge-dot" style="background:${col.dot};"></span>
        <span class="gdrive-badge-text">${_esc(accName)}</span>
      </span>
    ` : '';

    return `
      <div class="gdrive-file-item" data-id="${_esc(f.id)}" data-name="${_esc(f.name)}" data-mime="${_esc(f.mimeType)}" data-folder="${folder ? '1' : '0'}" data-account="${_esc(accEmail)}">
        <div class="gdrive-file-icon">${iconHtml}</div>
        <div class="gdrive-file-info">
          <div style="display:flex;align-items:center;gap:6px;">
            <span class="gdrive-file-name">${_esc(f.name)}</span>
            ${accBadgeHtml}
          </div>
          ${meta ? `<span class="gdrive-file-meta">${meta}</span>` : ''}
        </div>
        <div class="gdrive-file-actions">
          ${_activeNav === 'trash' ? `
            <button class="gdrive-btn sm outline" data-action="restore" title="Restore file from Trash">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>
              Restore
            </button>
            <button class="gdrive-btn sm danger" data-action="delete-permanently" title="Delete permanently">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          ` : `
            ${!folder ? `
              <button class="gdrive-btn sm" data-action="download" title="Download to Downloads folder">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
              </button>
            ` : ''}
            <button class="gdrive-btn sm outline" data-action="rename" title="Rename">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 1 1 3 3L12 15l-4 1 1-4z"/></svg>
            </button>
            <button class="gdrive-btn sm danger" data-action="delete" title="Move to Trash">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>
            </button>
            ${f.webViewLink ? `<button class="gdrive-btn sm outline" data-action="open-drive" data-link="${_esc(f.webViewLink)}" title="Open in Google Drive">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
            </button>` : ''}
          `}
        </div>
      </div>
    `;
  }).join('');

  _wireFileCardEvents(container);
}

function _wireFileCardEvents(container) {
  container.querySelectorAll('.gdrive-grid-card, .gdrive-file-item').forEach(item => {
    const isFolder = item.dataset.folder === '1';
    const accountEmail = item.dataset.account || undefined;

    item.addEventListener('click', (e) => {
      if (e.target.closest('.gdrive-file-actions')) return;

      if (isFolder) {
        _folderStack.push({
          id: item.dataset.id,
          name: item.dataset.name,
          account_email: accountEmail,
        });
        _searchMode = false;
        const searchInput = document.getElementById('gdrive-search');
        if (searchInput) searchInput.value = '';
        _renderBreadcrumbs();
        _loadFolder();
      } else {
        const file = _rawFilesCache.find(f => f.id === item.dataset.id);
        if (file && file.webViewLink) {
          window.open(file.webViewLink, '_blank', 'noopener');
        }
      }
    });

    // Download button
    const downloadBtn = item.querySelector('[data-action="download"]');
    downloadBtn?.addEventListener('click', async (e) => {
      e.stopPropagation();
      downloadBtn.disabled = true;
      try {
        const resp = await _apiPost('/download', {
          file_id: item.dataset.id,
          file_name: item.dataset.name,
          mime_type: item.dataset.mime,
          account_email: accountEmail,
        });
        _showToast(`Downloaded "${resp.filename}" to Downloads folder`);
      } catch (err) {
        _showToast(`Download failed: ${err.message}`, true);
      } finally {
        downloadBtn.disabled = false;
      }
    });

    // Rename button
    const renameBtn = item.querySelector('[data-action="rename"]');
    renameBtn?.addEventListener('click', async (e) => {
      e.stopPropagation();
      const currentName = item.dataset.name;
      const newName = prompt('Rename file/folder to:', currentName);
      if (!newName || !newName.trim() || newName.trim() === currentName) return;

      renameBtn.disabled = true;
      try {
        await _apiPost('/rename', {
          file_id: item.dataset.id,
          new_name: newName.trim(),
          account_email: accountEmail,
        });
        _showToast(`Renamed to "${newName.trim()}"`);
        _searchMode ? _doSearch() : _loadFolder();
      } catch (err) {
        _showToast(`Rename failed: ${err.message}`, true);
      } finally {
        renameBtn.disabled = false;
      }
    });

    // Delete button
    const deleteBtn = item.querySelector('[data-action="delete"]');
    deleteBtn?.addEventListener('click', async (e) => {
      e.stopPropagation();
      const currentName = item.dataset.name;
      const isFolder = item.dataset.folder === '1';
      const typeStr = isFolder ? 'folder' : 'file';
      if (!confirm(`Move ${typeStr} "${currentName}" to Trash?`)) return;

      deleteBtn.disabled = true;
      try {
        await _apiPost('/delete', {
          file_id: item.dataset.id,
          account_email: accountEmail,
        });
        _showToast(`"${currentName}" moved to Trash`);
        _searchMode ? _doSearch() : _loadFolder();
      } catch (err) {
        _showToast(`Delete failed: ${err.message}`, true);
      } finally {
        deleteBtn.disabled = false;
      }
    });

    // Restore button
    const restoreBtn = item.querySelector('[data-action="restore"]');
    restoreBtn?.addEventListener('click', async (e) => {
      e.stopPropagation();
      const currentName = item.dataset.name;
      restoreBtn.disabled = true;
      try {
        await _apiPost('/restore', {
          file_id: item.dataset.id,
          account_email: accountEmail,
        });
        _showToast(`"${currentName}" restored to Google Drive`);
        _loadFolder();
      } catch (err) {
        _showToast(`Restore failed: ${err.message}`, true);
      } finally {
        restoreBtn.disabled = false;
      }
    });

    // Delete Permanently button
    const deletePermBtn = item.querySelector('[data-action="delete-permanently"]');
    deletePermBtn?.addEventListener('click', async (e) => {
      e.stopPropagation();
      const currentName = item.dataset.name;
      if (!confirm(`Permanently delete "${currentName}"? This action cannot be undone.`)) return;

      deletePermBtn.disabled = true;
      try {
        await _apiPost('/delete-permanently', {
          file_id: item.dataset.id,
          account_email: accountEmail,
        });
        _showToast(`"${currentName}" permanently deleted`);
        _loadFolder();
      } catch (err) {
        _showToast(`Delete permanently failed: ${err.message}`, true);
      } finally {
        deletePermBtn.disabled = false;
      }
    });

    // Open in Google Drive button
    const openDriveBtn = item.querySelector('[data-action="open-drive"]');
    openDriveBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      const link = openDriveBtn.dataset.link;
      if (link) window.open(link, '_blank', 'noopener');
    });
  });
}

// Helpers
function _isFolder(mimeType) {
  return mimeType === 'application/vnd.google-apps.folder';
}

function _fileTypeIcon(mimeType) {
  const mime = (mimeType || '').toLowerCase();
  if (_isFolder(mime)) {
    return `<svg class="icon-folder" viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2z"/></svg>`;
  }
  if (mime.startsWith('image/')) {
    return `<svg class="icon-image" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>`;
  }
  if (mime.includes('pdf')) {
    return `<svg class="icon-pdf" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`;
  }
  if (mime.includes('spreadsheet') || mime.includes('csv') || mime.includes('excel')) {
    return `<svg class="icon-sheet" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="16" y2="17"/><line x1="10" y1="9" x2="10" y2="21"/></svg>`;
  }
  if (mime.includes('presentation') || mime.includes('powerpoint')) {
    return `<svg class="icon-slide" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`;
  }
  if (mime.includes('document') || mime.includes('word') || mime.includes('text')) {
    return `<svg class="icon-doc" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>`;
  }
  return `<svg class="icon-file" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><polyline points="13 2 13 9 20 9"/></svg>`;
}

function _formatSize(bytes) {
  if (!bytes || isNaN(bytes)) return '';
  const b = parseInt(bytes, 10);
  if (b < 1024) return b + ' B';
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
  if (b < 1024 * 1024 * 1024) return (b / (1024 * 1024)).toFixed(1) + ' MB';
  return (b / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
}

function _formatDate(isoStr) {
  if (!isoStr) return '';
  try {
    const d = new Date(isoStr);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------------------
// Google Foto Gallery & Lightbox
// ---------------------------------------------------------------------------

async function _loadPhotos(reset = false) {
  const container = document.getElementById('gdrive-file-container');
  if (!container) return;

  if (reset) {
    _photosPageToken = null;
    _photosFiles = [];
    _photosHasMore = false;
    container.innerHTML = `<div class="gdrive-loading"><div class="gdrive-spinner"></div> Loading Google Foto gallery...</div>`;
  }

  _photosLoading = true;
  const loadMoreBtn = document.getElementById('gdrive-photos-loadmore-btn');
  if (loadMoreBtn) {
    loadMoreBtn.disabled = true;
    loadMoreBtn.innerHTML = `<div class="gdrive-spinner" style="width:12px;height:12px;border-width:1.5px;margin-right:6px;"></div> Memuat...`;
  }

  try {
    let url = `/photos?media_type=${encodeURIComponent(_photosMediaType)}&account_email=${encodeURIComponent(_photosAccount)}`;
    if (!reset && _photosPageToken) {
      url += `&page_token=${encodeURIComponent(_photosPageToken)}`;
    }
    const data = await _apiGet(url);
    const newFiles = data.files || [];
    if (reset) {
      _photosFiles = newFiles;
    } else {
      _photosFiles = _photosFiles.concat(newFiles);
    }
    _photosPageToken = data.nextPageToken || null;
    _photosHasMore = !!_photosPageToken;

    _renderPhotosGallery();
  } catch (e) {
    console.error('GDrive photos load error:', e);
    if (reset) {
      container.innerHTML = `<div class="gdrive-empty"><p style="color:var(--red,#e06c75);">Gagal memuat Google Foto: ${_esc(e.message)}</p></div>`;
    } else {
      _showToast(`Gagal memuat lebih banyak foto: ${e.message}`, true);
      if (loadMoreBtn) {
        loadMoreBtn.disabled = false;
        loadMoreBtn.textContent = 'Muat Lebih Banyak (Load More)';
      }
    }
  } finally {
    _photosLoading = false;
  }
}

function _formatPhotoGroupDate(isoStr) {
  if (!isoStr) return 'Lainnya';
  try {
    const d = new Date(isoStr);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return 'Hari Ini';
    const yesterday = new Date();
    yesterday.setDate(now.getDate() - 1);
    if (d.toDateString() === yesterday.toDateString()) return 'Kemarin';

    return d.toLocaleDateString(undefined, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  } catch {
    return 'Lainnya';
  }
}

function _renderPhotosGallery() {
  const container = document.getElementById('gdrive-file-container');
  if (!container) return;

  container.className = 'gdrive-file-container view-photos';

  const countEl = document.getElementById('gdrive-photos-count');
  if (countEl) {
    countEl.textContent = `${_photosFiles.length} media`;
  }

  const indexBadgeText = document.querySelector('#gdrive-index-badge .gdrive-index-text');
  if (indexBadgeText) {
    indexBadgeText.innerHTML = `⚡ <strong>${_photosFiles.length}</strong> Foto & Video`;
  }

  if (!_photosFiles.length) {
    container.innerHTML = `
      <div class="gdrive-empty">
        <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
        <p>Tidak ada foto atau video ditemukan.</p>
      </div>
    `;
    return;
  }

  const groups = {};
  _photosFiles.forEach((f, idx) => {
    const rawDate = f.createdTime || f.modifiedTime;
    const dateKey = _formatPhotoGroupDate(rawDate);
    if (!groups[dateKey]) groups[dateKey] = [];
    groups[dateKey].push({ file: f, index: idx });
  });

  const isUnion = _photosAccount === 'all';

  let html = `<div class="gdrive-photos-timeline">`;

  for (const [dateLabel, items] of Object.entries(groups)) {
    html += `
      <div class="gdrive-photos-group">
        <div class="gdrive-photos-group-header">
          <span class="gdrive-photos-group-title">${_esc(dateLabel)}</span>
          <span class="gdrive-photos-group-count">${items.length} item</span>
        </div>
        <div class="gdrive-photos-grid size-${_photosGridSize}">
          ${items.map(({ file: f, index: idx }) => {
            const isVideo = (f.mimeType || '').startsWith('video/');
            const thumb = f.thumbnailLinkLarge || f.thumbnailLink || '';
            const accEmail = f.account_email || '';
            const accName = f.account_name || accEmail;
            const col = _getAccountColor(accEmail);
            const initials = (accName || 'G').charAt(0).toUpperCase();

            let durationHtml = '';
            if (isVideo && f.videoMediaMetadata?.durationMillis) {
              const durSec = Math.floor(parseInt(f.videoMediaMetadata.durationMillis, 10) / 1000);
              const m = Math.floor(durSec / 60);
              const s = durSec % 60;
              durationHtml = `<div class="gdrive-photo-duration">${m}:${s < 10 ? '0' : ''}${s}</div>`;
            }

            return `
              <div class="gdrive-photo-card ${isVideo ? 'is-video' : ''}" data-index="${idx}" data-id="${_esc(f.id)}">
                <div class="gdrive-photo-thumb-wrapper">
                  ${thumb ? `
                    <img class="gdrive-photo-thumb" src="${_esc(thumb)}" alt="${_esc(f.name)}" loading="lazy" />
                  ` : `
                    <div class="gdrive-photo-thumb-placeholder">
                      ${isVideo ? `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"/></svg>` : `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`}
                    </div>
                  `}
                  ${isVideo ? `<div class="gdrive-photo-video-icon"><svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg></div>` : ''}
                  ${durationHtml}
                  ${(isUnion && accEmail) ? `
                    <div class="gdrive-photo-account-tag" style="background:${col.bg};" title="${_esc(accName)} (${_esc(accEmail)})">
                      ${initials}
                    </div>
                  ` : ''}
                </div>
                <div class="gdrive-photo-card-info">
                  <span class="gdrive-photo-card-name" title="${_esc(f.name)}">${_esc(f.name)}</span>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }

  if (_photosHasMore) {
    html += `
      <div class="gdrive-photos-loadmore-wrap">
        <button class="gdrive-btn outline gdrive-photos-loadmore-btn" id="gdrive-photos-loadmore-btn">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="6 9 12 15 18 9"/></svg>
          Muat Lebih Banyak (Load More)
        </button>
      </div>
    `;
  } else {
    html += `
      <div class="gdrive-photos-end-wrap">
        <span>Semua media telah dimuat (${_photosFiles.length} item)</span>
      </div>
    `;
  }

  html += `</div>`;
  container.innerHTML = html;

  container.querySelectorAll('.gdrive-photo-card').forEach(card => {
    card.addEventListener('click', () => {
      const idx = parseInt(card.dataset.index, 10);
      _openLightbox(idx);
    });
  });

  const loadMoreBtn = container.querySelector('#gdrive-photos-loadmore-btn');
  if (loadMoreBtn) {
    loadMoreBtn.addEventListener('click', () => {
      _loadPhotos(false);
    });
  }
}

function _openLightbox(index) {
  if (index < 0 || index >= _photosFiles.length) return;
  _currentLightboxIndex = index;
  _lightboxZoom = 1;

  let modal = document.getElementById('gdrive-lightbox-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'gdrive-lightbox-modal';
    modal.className = 'gdrive-lightbox-modal';
    document.body.appendChild(modal);
  }

  _updateLightboxContent(modal);

  if (_lightboxKeyHandler) {
    document.removeEventListener('keydown', _lightboxKeyHandler);
  }
  _lightboxKeyHandler = (e) => {
    if (e.key === 'Escape') {
      _closeLightbox();
    } else if (e.key === 'ArrowLeft') {
      if (_currentLightboxIndex > 0) {
        _currentLightboxIndex--;
        _lightboxZoom = 1;
        _updateLightboxContent(modal);
      }
    } else if (e.key === 'ArrowRight') {
      if (_currentLightboxIndex < _photosFiles.length - 1) {
        _currentLightboxIndex++;
        _lightboxZoom = 1;
        _updateLightboxContent(modal);
      }
    } else if (e.key === '+' || e.key === '=') {
      _lightboxZoom = Math.min(4, _lightboxZoom + 0.25);
      const img = modal.querySelector('#gdrive-lb-img');
      if (img) img.style.transform = `scale(${_lightboxZoom})`;
    } else if (e.key === '-') {
      _lightboxZoom = Math.max(0.5, _lightboxZoom - 0.25);
      const img = modal.querySelector('#gdrive-lb-img');
      if (img) img.style.transform = `scale(${_lightboxZoom})`;
    } else if (e.key === '0') {
      _lightboxZoom = 1;
      const img = modal.querySelector('#gdrive-lb-img');
      if (img) img.style.transform = 'scale(1)';
    }
  };
  document.addEventListener('keydown', _lightboxKeyHandler);
}

function _closeLightbox() {
  const modal = document.getElementById('gdrive-lightbox-modal');
  if (modal) {
    modal.remove();
  }
  if (_lightboxKeyHandler) {
    document.removeEventListener('keydown', _lightboxKeyHandler);
    _lightboxKeyHandler = null;
  }
}

function _updateLightboxContent(modal) {
  const f = _photosFiles[_currentLightboxIndex];
  if (!f) return;

  const isVideo = (f.mimeType || '').startsWith('video/');
  const hasPrev = _currentLightboxIndex > 0;
  const hasNext = _currentLightboxIndex < _photosFiles.length - 1;

  let dimStr = '-';
  if (f.imageMediaMetadata?.width && f.imageMediaMetadata?.height) {
    dimStr = `${f.imageMediaMetadata.width} × ${f.imageMediaMetadata.height}`;
  } else if (f.videoMediaMetadata?.width && f.videoMediaMetadata?.height) {
    dimStr = `${f.videoMediaMetadata.width} × ${f.videoMediaMetadata.height}`;
  }

  let durationStr = '-';
  if (isVideo && f.videoMediaMetadata?.durationMillis) {
    const durSec = Math.floor(parseInt(f.videoMediaMetadata.durationMillis, 10) / 1000);
    const m = Math.floor(durSec / 60);
    const s = durSec % 60;
    durationStr = `${m}:${s < 10 ? '0' : ''}${s}`;
  }

  modal.innerHTML = `
    <div class="gdrive-lightbox-backdrop" id="gdrive-lb-backdrop"></div>
    <div class="gdrive-lightbox-container">
      <div class="gdrive-lightbox-topbar">
        <div class="gdrive-lightbox-counter">${_currentLightboxIndex + 1} / ${_photosFiles.length}</div>
        <div class="gdrive-lightbox-filename" title="${_esc(f.name)}">${_esc(f.name)}</div>
        <div class="gdrive-lightbox-actions">
          ${!isVideo ? `
            <button class="gdrive-lightbox-btn" id="gdrive-lb-zoom-out" title="Perkecil (-)">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="8" y1="11" x2="14" y2="11"/></svg>
            </button>
            <button class="gdrive-lightbox-btn" id="gdrive-lb-zoom-reset" title="Reset (0)">
              <span style="font-size:11px;font-weight:600;">100%</span>
            </button>
            <button class="gdrive-lightbox-btn" id="gdrive-lb-zoom-in" title="Perbesar (+)">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/></svg>
            </button>
          ` : ''}
          <button class="gdrive-lightbox-btn" id="gdrive-lb-download" title="Unduh File">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          </button>
          ${f.webViewLink ? `
            <button class="gdrive-lightbox-btn" id="gdrive-lb-opendrive" title="Buka di Google Drive">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
            </button>
          ` : ''}
          <button class="gdrive-lightbox-btn" id="gdrive-lb-info" title="Info Detail">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>
          </button>
          <button class="gdrive-lightbox-btn danger" id="gdrive-lb-close" title="Tutup (Esc)">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
      </div>

      <div class="gdrive-lightbox-body">
        ${hasPrev ? `
          <button class="gdrive-lightbox-nav-btn prev" id="gdrive-lb-prev" title="Sebelumnya (Panah Kiri)">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
        ` : ''}

        <div class="gdrive-lightbox-stage" id="gdrive-lb-stage">
          ${isVideo ? `
            <iframe class="gdrive-lightbox-video-frame" src="https://drive.google.com/file/d/${_esc(f.id)}/preview" allow="autoplay; fullscreen" allowfullscreen></iframe>
          ` : `
            <img class="gdrive-lightbox-image" id="gdrive-lb-img" style="transform:scale(${_lightboxZoom});" src="${_esc(f.thumbnailLinkLarge || f.thumbnailLink || '')}" alt="${_esc(f.name)}" />
          `}
        </div>

        ${hasNext ? `
          <button class="gdrive-lightbox-nav-btn next" id="gdrive-lb-next" title="Berikutnya (Panah Kanan)">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 18 15 12 9 6"/></svg>
          </button>
        ` : ''}

        <div class="gdrive-lightbox-sidebar hidden" id="gdrive-lb-sidebar">
          <div class="gdrive-lightbox-sidebar-title">Detail Media</div>
          <div class="gdrive-lightbox-meta-row">
            <span class="lbl">Nama:</span>
            <span class="val">${_esc(f.name)}</span>
          </div>
          <div class="gdrive-lightbox-meta-row">
            <span class="lbl">Tipe:</span>
            <span class="val">${_esc(f.mimeType)}</span>
          </div>
          <div class="gdrive-lightbox-meta-row">
            <span class="lbl">Ukuran:</span>
            <span class="val">${_formatSize(f.size) || '-'}</span>
          </div>
          <div class="gdrive-lightbox-meta-row">
            <span class="lbl">Dimensi:</span>
            <span class="val">${dimStr}</span>
          </div>
          ${isVideo ? `
            <div class="gdrive-lightbox-meta-row">
              <span class="lbl">Durasi:</span>
              <span class="val">${durationStr}</span>
            </div>
          ` : ''}
          <div class="gdrive-lightbox-meta-row">
            <span class="lbl">Waktu:</span>
            <span class="val">${_formatDate(f.createdTime || f.modifiedTime)}</span>
          </div>
          <div class="gdrive-lightbox-meta-row">
            <span class="lbl">Akun:</span>
            <span class="val">${_esc(f.account_name || f.account_email || '-')}</span>
          </div>
        </div>
      </div>
    </div>
  `;

  modal.querySelector('#gdrive-lb-close')?.addEventListener('click', _closeLightbox);
  modal.querySelector('#gdrive-lb-backdrop')?.addEventListener('click', _closeLightbox);

  modal.querySelector('#gdrive-lb-prev')?.addEventListener('click', () => {
    if (_currentLightboxIndex > 0) {
      _currentLightboxIndex--;
      _lightboxZoom = 1;
      _updateLightboxContent(modal);
    }
  });

  modal.querySelector('#gdrive-lb-next')?.addEventListener('click', () => {
    if (_currentLightboxIndex < _photosFiles.length - 1) {
      _currentLightboxIndex++;
      _lightboxZoom = 1;
      _updateLightboxContent(modal);
    }
  });

  const sidebar = modal.querySelector('#gdrive-lb-sidebar');
  modal.querySelector('#gdrive-lb-info')?.addEventListener('click', () => {
    sidebar?.classList.toggle('hidden');
  });

  modal.querySelector('#gdrive-lb-download')?.addEventListener('click', async () => {
    const btn = modal.querySelector('#gdrive-lb-download');
    if (btn) btn.disabled = true;
    try {
      const resp = await _apiPost('/download', {
        file_id: f.id,
        file_name: f.name,
        mime_type: f.mimeType,
        account_email: f.account_email,
      });
      _showToast(`Downloaded "${resp.filename}" to Downloads folder`);
    } catch (err) {
      _showToast(`Download failed: ${err.message}`, true);
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  modal.querySelector('#gdrive-lb-opendrive')?.addEventListener('click', () => {
    if (f.webViewLink) window.open(f.webViewLink, '_blank', 'noopener');
  });

  modal.querySelector('#gdrive-lb-zoom-in')?.addEventListener('click', () => {
    _lightboxZoom = Math.min(4, _lightboxZoom + 0.25);
    const img = modal.querySelector('#gdrive-lb-img');
    if (img) img.style.transform = `scale(${_lightboxZoom})`;
  });

  modal.querySelector('#gdrive-lb-zoom-out')?.addEventListener('click', () => {
    _lightboxZoom = Math.max(0.5, _lightboxZoom - 0.25);
    const img = modal.querySelector('#gdrive-lb-img');
    if (img) img.style.transform = `scale(${_lightboxZoom})`;
  });

  modal.querySelector('#gdrive-lb-zoom-reset')?.addEventListener('click', () => {
    _lightboxZoom = 1;
    const img = modal.querySelector('#gdrive-lb-img');
    if (img) img.style.transform = 'scale(1)';
  });
}

// ---------------------------------------------------------------------------
// Public API (Dedicated Window View like Home & Cinema)
// ---------------------------------------------------------------------------

export function openPanel() {
  const container = _ensureContainer();
  _open = true;

  document.body.classList.add('gdrive-active');
  document.body.classList.remove('home-active');
  document.body.classList.remove('cinema-active');
  document.body.classList.remove('music-active');
  document.body.classList.remove('tgdrive-active');
  document.body.classList.remove('getanything-active');
  document.body.classList.remove('extras-active');

  // A failure in another view's closePanel must never block GDrive from rendering.
  ['musicModule', 'extrasModule', 'tgdriveModule', 'getAnythingModule'].forEach(name => {
    const mod = window[name];
    if (mod && typeof mod.closePanel === 'function') {
      try { mod.closePanel(); } catch (err) { console.error(`[GDrive] ${name}.closePanel failed:`, err); }
    }
  });

  if (container) {
    container.classList.remove('hidden');
    container.style.display = 'flex';
  }

  const homeContainer = document.getElementById('home-container');
  if (homeContainer) homeContainer.classList.add('hidden');

  const cinemaContainer = document.getElementById('cinema-container');
  if (cinemaContainer && !cinemaContainer.classList.contains('cinema-mini-docked')) {
    cinemaContainer.classList.add('hidden');
  }

  const chatContainer = document.getElementById('chat-container');
  if (chatContainer) chatContainer.style.display = 'none';

  // Toggle active highlights
  const homeBtn = document.getElementById('sidebar-home-btn');
  if (homeBtn) homeBtn.classList.remove('active');

  const railHome = document.getElementById('rail-home');
  if (railHome) railHome.classList.remove('active');

  const railMovie = document.getElementById('rail-movie');
  if (railMovie) railMovie.classList.remove('active');

  const railGdrive = document.getElementById('rail-gdrive');
  if (railGdrive) railGdrive.classList.add('active');

  const sidebarGdrive = document.getElementById('tool-gdrive-btn');
  if (sidebarGdrive) sidebarGdrive.classList.add('active');

  const sectionGdrive = document.getElementById('gdrive-section');
  if (sectionGdrive) sectionGdrive.classList.add('active');

  // Deactivate any active chat session in the sidebar
  document.querySelectorAll('.session-item.active').forEach(el => el.classList.remove('active'));

  // Close cinema if open
  if (window.movieModule && window.movieModule.closePanel) {
    try { window.movieModule.closePanel(); } catch (err) { console.error('[GDrive] movieModule.closePanel failed:', err); }
  }

  // Dismiss any open tool modals so GDrive is fully visible and focused
  const openCloseBtns = document.querySelectorAll('.modal-close, #notes-close-btn, .close-btn, .tool-modal-close');
  openCloseBtns.forEach(btn => {
    try { btn.click(); } catch (_) {}
  });

  // Ensure doc panel is closed immediately when in GDrive view
  if (window.documentModule && typeof window.documentModule.closePanel === 'function') {
    try { window.documentModule.closePanel(undefined, true); } catch (_) {}
  }
  document.body.classList.remove('doc-view');
  document.getElementById('doc-editor-pane')?.remove();
  document.getElementById('doc-divider')?.remove();

  _renderBody();
}

export function closePanel() {
  _open = false;
  if (_oauthCleanup) {
    _oauthCleanup();
    _oauthCleanup = null;
  }
  document.body.classList.remove('gdrive-active');

  const container = _getContainer();
  if (container) {
    container.classList.add('hidden');
    container.style.display = 'none';
  }

  const railGdrive = document.getElementById('rail-gdrive');
  if (railGdrive) railGdrive.classList.remove('active');

  const sidebarGdrive = document.getElementById('tool-gdrive-btn');
  if (sidebarGdrive) sidebarGdrive.classList.remove('active');

  const sectionGdrive = document.getElementById('gdrive-section');
  if (sectionGdrive) sectionGdrive.classList.remove('active');
}

export function isOpen() {
  const container = _getContainer();
  return !!(_open && container && !container.classList.contains('hidden'));
}

export function togglePanel() {
  if (_open) {
    if (window.homeModule && window.homeModule.showHome) {
      window.homeModule.showHome();
    } else {
      closePanel();
    }
  } else {
    openPanel();
  }
}

// ── Auto-Bind Sidebar & Rail Triggers ───────────────────────────────────────
let _triggersBound = false;
function _bindSidebarTriggers() {
  if (_triggersBound) return;
  _triggersBound = true;

  const section = document.getElementById('gdrive-section');
  const btn = document.getElementById('tool-gdrive-btn');
  const railBtn = document.getElementById('rail-gdrive');

  function _handleClick(e) {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    openPanel();
  }

  if (section) section.addEventListener('click', _handleClick);
  if (btn && btn !== section) btn.addEventListener('click', _handleClick);
  if (railBtn) railBtn.addEventListener('click', _handleClick);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _bindSidebarTriggers);
  } else {
    _bindSidebarTriggers();
  }

  // Delegated global click listener: guarantees opening Google Drive even if elements re-render
  document.addEventListener('click', (e) => {
    const trigger = e.target.closest('#tool-gdrive-btn, #gdrive-section, #rail-gdrive');
    if (trigger) {
      e.preventDefault();
      e.stopPropagation();
      openPanel();
    }
  });
}

const gdriveModule = {
  openPanel,
  closePanel,
  togglePanel,
  isOpen,
};

if (typeof window !== 'undefined') {
  window.gdriveModule = gdriveModule;
  window.openGDrive = openPanel;
  window.closeGDrive = closePanel;
}

export default gdriveModule;
