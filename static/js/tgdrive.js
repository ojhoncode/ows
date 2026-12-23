// static/js/tgdrive.js: Telegram Drive & Folder Sync workspace (MTProto)
import uiModule from './ui.js';
import tgchatModule from './tgchat.js';

if (!document.querySelector('link[href^="/static/css/tgdrive.css"]')) {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '/static/css/tgdrive.css';
  document.head.appendChild(link);
}

let _open = false;
let _status = null;
let _hubTab = localStorage.getItem('tg_hub_tab') || 'drive'; // 'drive' | 'chat'
let _chatUnread = 0;
let _folders = [];
let _files = [];
let _activeFolderId = 'me';
let _activeCategory = 'all';
let _activeSection = 'drive'; // 'drive' | 'sync'
let _viewMode = localStorage.getItem('tgdrive_view_mode') || 'grid';
let _searchQuery = '';
let _nextOffsetId = 0;
let _syncMappings = [];
let _transfers = [];
let _qrTimer = null;
let _transferTimer = null;
let _authTab = 'qr'; // 'qr' | 'phone'
let _pendingPhone = '';
let _pendingPhoneHash = '';
let _needs2FA = false;

function _esc(val) {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function _formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let n = Number(bytes);
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n >= 10 || i === 0 ? n.toFixed(0) : n.toFixed(1)} ${units[i]}`;
}

function _formatDate(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  } catch {
    return '';
  }
}

function _toast(msg, type = 'info') {
  if (uiModule && typeof uiModule.showToast === 'function') {
    uiModule.showToast(msg, type);
  }
}

async function _api(path, opts = {}) {
  const res = await fetch(`/api/tgdrive${path}`, {
    credentials: 'same-origin',
    ...opts,
  });
  if (!res.ok) {
    let msg = res.statusText;
    try {
      const errJson = await res.json();
      msg = errJson.detail || errJson.error || msg;
    } catch {
      try { msg = await res.text(); } catch {}
    }
    throw new Error(msg || `HTTP ${res.status}`);
  }
  return res.json();
}

function _stopPollingTimers() {
  if (_qrTimer) {
    clearInterval(_qrTimer);
    _qrTimer = null;
  }
  if (_transferTimer) {
    clearInterval(_transferTimer);
    _transferTimer = null;
  }
  tgchatModule.unmount();
}

function _ensureContainer() {
  let container = document.getElementById('tgdrive-container');
  if (container) return container;

  container = document.createElement('main');
  container.id = 'tgdrive-container';
  container.className = 'tgdrive-container hidden';
  container.setAttribute('aria-label', 'Telegram Drive');
  container.innerHTML = `<div class="tgdrive-body" id="tgdrive-body"></div>`;

  const chatContainer = document.getElementById('chat-container');
  if (chatContainer && chatContainer.parentNode) {
    chatContainer.parentNode.insertBefore(container, chatContainer);
  } else {
    document.body.appendChild(container);
  }
  return container;
}

function _tgPlaneSvg(size = 22) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.5 3.5L2.5 11l6.5 2.4L18 7l-6.8 8.2L17.8 20l3.7-16.5z"/></svg>`;
}

function _categoryIcon(cat) {
  if (cat === 'image') return `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`;
  if (cat === 'video') return `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><polygon points="5 3 19 12 5 21 5 3"/></svg>`;
  if (cat === 'audio') return `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`;
  if (cat === 'pdf' || cat === 'document') return `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`;
  if (cat === 'archive') return `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M21 8v13H3V8"/><path d="M1 3h22v5H1z"/><path d="M10 12h4"/></svg>`;
  return `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><polyline points="13 2 13 9 20 9"/></svg>`;
}

async function _renderRoot() {
  const body = document.getElementById('tgdrive-body');
  if (!body) return;
  _stopPollingTimers();

  body.innerHTML = `<div class="tgdrive-loading"><div class="tgdrive-spinner"></div><span>Connecting to Telegram Drive...</span></div>`;
  try {
    _status = await _api('/status');
  } catch (err) {
    body.innerHTML = `<div class="tgdrive-empty"><p>Failed to load Telegram Drive: ${_esc(err.message)}</p><button class="tgdrive-btn" id="tgdrive-retry-status">Retry</button></div>`;
    body.querySelector('#tgdrive-retry-status')?.addEventListener('click', _renderRoot);
    return;
  }

  if (!_status.telethon_available) {
    body.innerHTML = `<div class="tgdrive-empty"><p>Backend dependency <code>telethon</code> is missing. Install it in the Python environment and restart OWS.</p></div>`;
    return;
  }

  if (!_status.configured) {
    _renderApiConfigForm(body);
    return;
  }

  if (!_status.authorized) {
    _renderLoginScreen(body);
    return;
  }

  await _loadWorkspaceData();
  _renderHub(body);
  tgchatModule.refreshUnreadBadge().then((st) => {
    if (st && typeof st.unread_total === 'number') {
      _chatUnread = st.unread_total;
      _syncHubUnreadPill();
    }
  });
}

function _syncHubUnreadPill() {
  const pill = document.getElementById('tg-hub-chat-unread');
  if (!pill) return;
  if (_chatUnread > 0) {
    pill.textContent = _chatUnread > 99 ? '99+' : String(_chatUnread);
    pill.hidden = false;
  } else {
    pill.textContent = '';
    pill.hidden = true;
  }
}

function _renderHub(body) {
  const user = _status?.user || {};
  const displayName = [user.first_name, user.last_name].filter(Boolean).join(' ') || user.username || 'Telegram User';
  body.innerHTML = `
    <div class="tg-hub-bar">
      <div class="tg-hub-left">
        <span class="tg-hub-title">${_tgPlaneSvg(17)} <span>Telegram</span></span>
        <div class="tg-hub-tabs" role="tablist" aria-label="Mode Telegram">
          <button type="button" class="tg-hub-tab ${_hubTab === 'drive' ? 'active' : ''}" role="tab" aria-selected="${String(_hubTab === 'drive')}" data-hub-tab="drive">Drive</button>
          <button type="button" class="tg-hub-tab ${_hubTab === 'chat' ? 'active' : ''}" role="tab" aria-selected="${String(_hubTab === 'chat')}" data-hub-tab="chat">
            <span>Chat</span>
            <span class="tg-hub-unread" id="tg-hub-chat-unread" ${_chatUnread > 0 ? '' : 'hidden'}>${_chatUnread > 99 ? '99+' : _chatUnread}</span>
          </button>
        </div>
      </div>
      <div class="tg-hub-status">
        <span class="tg-conn-dot" aria-hidden="true"></span>
        <span>${_esc(displayName)}</span>
      </div>
    </div>
    <div id="tg-hub-content" style="display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden;"></div>
  `;

  body.querySelectorAll('[data-hub-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.hubTab || 'drive';
      if (next === _hubTab) return;
      _hubTab = next;
      localStorage.setItem('tg_hub_tab', _hubTab);
      tgchatModule.unmount();
      _renderHub(body);
    });
  });

  const content = body.querySelector('#tg-hub-content');
  if (!content) return;
  if (_hubTab === 'chat') {
    const chatRoot = document.createElement('div');
    chatRoot.className = 'tgchat-root';
    content.appendChild(chatRoot);
    tgchatModule.mount(chatRoot, _status, {
      onUnreadChange: (n) => {
        _chatUnread = n;
        _syncHubUnreadPill();
      },
    });
  } else {
    _renderWorkspace(content);
  }
}

function _renderApiConfigForm(body) {
  body.innerHTML = `
    <div class="tgdrive-auth-wrap">
      <div class="tgdrive-auth-card">
        <div class="tgdrive-auth-head">
          <div class="tgdrive-brand-badge">${_tgPlaneSvg(22)}</div>
          <div>
            <h2 class="tgdrive-auth-title">Telegram Drive Setup</h2>
            <p class="tgdrive-auth-sub">Local-first MTProto drive via Saved Messages &amp; Channels</p>
          </div>
        </div>
        <p class="tgdrive-auth-sub" style="line-height:1.5;">
          Create your own API credentials at <a href="https://my.telegram.org" target="_blank" rel="noopener" style="color:var(--tg-accent);">my.telegram.org</a> (API development tools). Keys are encrypted locally.
        </p>
        <div class="tgdrive-field">
          <label for="tgdrive-api-id">API ID (numeric)</label>
          <input id="tgdrive-api-id" class="tgdrive-input" type="text" placeholder="12345678" value="${_esc(_status?.api_id || '')}" />
        </div>
        <div class="tgdrive-field">
          <label for="tgdrive-api-hash">API Hash</label>
          <input id="tgdrive-api-hash" class="tgdrive-input" type="password" placeholder="a1b2c3d4e5f6..." />
        </div>
        <button class="tgdrive-btn primary" id="tgdrive-save-api-btn">Save Credentials &amp; Continue</button>
      </div>
    </div>
  `;

  body.querySelector('#tgdrive-save-api-btn')?.addEventListener('click', async () => {
    const api_id = body.querySelector('#tgdrive-api-id').value.trim();
    const api_hash = body.querySelector('#tgdrive-api-hash').value.trim();
    if (!api_id || !api_hash) {
      _toast('API ID and API Hash are required.', 'warning');
      return;
    }
    const btn = body.querySelector('#tgdrive-save-api-btn');
    btn.disabled = true;
    try {
      await _api('/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_id, api_hash }),
      });
      _toast('Telegram API credentials saved', 'success');
      _renderRoot();
    } catch (err) {
      _toast(err.message, 'error');
      btn.disabled = false;
    }
  });
}

function _renderLoginScreen(body) {
  body.innerHTML = `
    <div class="tgdrive-auth-wrap">
      <div class="tgdrive-auth-card">
        <div class="tgdrive-auth-head">
          <div class="tgdrive-brand-badge">${_tgPlaneSvg(22)}</div>
          <div>
            <h2 class="tgdrive-auth-title">Sign in to Telegram</h2>
            <p class="tgdrive-auth-sub">Use QR code or phone verification code</p>
          </div>
        </div>

        <div class="tgdrive-tabs">
          <button class="tgdrive-tab-btn ${_authTab === 'qr' ? 'active' : ''}" data-auth-tab="qr">Scan QR Code</button>
          <button class="tgdrive-tab-btn ${_authTab === 'phone' ? 'active' : ''}" data-auth-tab="phone">Phone + OTP</button>
        </div>

        <div id="tgdrive-auth-content"></div>

        <div style="display:flex;justify-content:space-between;align-items:center;border-top:1px solid var(--border);padding-top:12px;">
          <span class="tgdrive-auth-sub">API ID: ${_esc(_status?.api_id || '')}</span>
          <button class="tgdrive-btn sm" id="tgdrive-edit-api-btn">Change API Keys</button>
        </div>
      </div>
    </div>
  `;

  body.querySelectorAll('[data-auth-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      _authTab = btn.dataset.authTab;
      _needs2FA = false;
      _stopPollingTimers();
      _renderLoginScreen(body);
    });
  });

  body.querySelector('#tgdrive-edit-api-btn')?.addEventListener('click', () => {
    _stopPollingTimers();
    _renderApiConfigForm(body);
  });

  const panel = body.querySelector('#tgdrive-auth-content');
  if (_needs2FA) {
    _render2faStep(panel);
  } else if (_authTab === 'qr') {
    _startQrLoginFlow(panel);
  } else {
    _renderPhoneOtpFlow(panel);
  }
}

async function _startQrLoginFlow(panel) {
  panel.innerHTML = `<div class="tgdrive-qr-box"><div class="tgdrive-spinner"></div><span class="tgdrive-auth-sub">Generating Telegram QR login...</span></div>`;
  try {
    const data = await _api('/auth/qr-start', { method: 'POST' });
    if (data.status === 'authorized') {
      _renderRoot();
      return;
    }
    panel.innerHTML = `
      <div class="tgdrive-qr-box">
        ${data.qr_image ? `<img class="tgdrive-qr-img" src="${_esc(data.qr_image)}" alt="Telegram QR Code" />` : `<div id="tgdrive-qr-canvas"></div>`}
        <p class="tgdrive-auth-sub" style="text-align:center;">
          Open Telegram on your phone &rarr; <strong>Settings &rarr; Devices &rarr; Link Desktop Device</strong> and scan.
        </p>
        <button class="tgdrive-btn sm" id="tgdrive-qr-refresh">Refresh QR</button>
      </div>
    `;
    if (!data.qr_image && data.qr_url && window.QRCode) {
      new window.QRCode(panel.querySelector('#tgdrive-qr-canvas'), { text: data.qr_url, width: 180, height: 180 });
    }
    panel.querySelector('#tgdrive-qr-refresh')?.addEventListener('click', () => {
      _stopPollingTimers();
      _startQrLoginFlow(panel);
    });

    _qrTimer = setInterval(async () => {
      if (!_open) {
        _stopPollingTimers();
        return;
      }
      try {
        const res = await _api('/auth/qr-poll');
        if (res.status === 'authorized') {
          _stopPollingTimers();
          _toast('Telegram connected', 'success');
          _renderRoot();
        } else if (res.status === 'password_required') {
          _stopPollingTimers();
          _needs2FA = true;
          _render2faStep(panel);
        } else if (res.status === 'expired') {
          _stopPollingTimers();
          _startQrLoginFlow(panel);
        }
      } catch {}
    }, 1800);
  } catch (err) {
    panel.innerHTML = `<div class="tgdrive-qr-box"><p class="tgdrive-auth-sub">QR error: ${_esc(err.message)}</p><button class="tgdrive-btn sm" id="tgdrive-qr-retry">Retry</button></div>`;
    panel.querySelector('#tgdrive-qr-retry')?.addEventListener('click', () => _startQrLoginFlow(panel));
  }
}

function _renderPhoneOtpFlow(panel) {
  panel.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:12px;">
      <div class="tgdrive-field">
        <label for="tgdrive-phone">Phone Number (with country code)</label>
        <input id="tgdrive-phone" class="tgdrive-input" type="tel" placeholder="+628123456789" value="${_esc(_pendingPhone)}" />
      </div>
      <button class="tgdrive-btn primary" id="tgdrive-send-code-btn">Send Login Code</button>
      ${_pendingPhoneHash ? `
        <div class="tgdrive-field">
          <label for="tgdrive-otp-code">Telegram Verification Code</label>
          <input id="tgdrive-otp-code" class="tgdrive-input" type="text" placeholder="12345" />
        </div>
        <button class="tgdrive-btn primary" id="tgdrive-verify-code-btn">Verify Code</button>
      ` : ''}
    </div>
  `;

  panel.querySelector('#tgdrive-send-code-btn')?.addEventListener('click', async () => {
    const phone = panel.querySelector('#tgdrive-phone').value.trim();
    if (!phone) return _toast('Enter phone number with country code', 'warning');
    try {
      const res = await _api('/auth/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone }),
      });
      _pendingPhone = phone;
      _pendingPhoneHash = res.phone_code_hash || 'sent';
      _toast('Verification code sent to your Telegram app', 'success');
      _renderPhoneOtpFlow(panel);
    } catch (err) {
      _toast(err.message, 'error');
    }
  });

  panel.querySelector('#tgdrive-verify-code-btn')?.addEventListener('click', async () => {
    const code = panel.querySelector('#tgdrive-otp-code').value.trim();
    if (!code) return _toast('Enter verification code', 'warning');
    try {
      const res = await _api('/auth/verify-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: _pendingPhone, code, phone_code_hash: _pendingPhoneHash }),
      });
      if (res.status === 'password_required') {
        _needs2FA = true;
        _render2faStep(panel);
      } else {
        _pendingPhoneHash = '';
        _toast('Telegram signed in', 'success');
        _renderRoot();
      }
    } catch (err) {
      _toast(err.message, 'error');
    }
  });
}

function _render2faStep(panel) {
  panel.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:12px;">
      <p class="tgdrive-auth-sub">Two-Step Verification is enabled on this Telegram account.</p>
      <div class="tgdrive-field">
        <label for="tgdrive-2fa-pass">Cloud Password</label>
        <input id="tgdrive-2fa-pass" class="tgdrive-input" type="password" placeholder="Enter your 2FA password" />
      </div>
      <button class="tgdrive-btn primary" id="tgdrive-verify-2fa-btn">Unlock Account</button>
    </div>
  `;

  panel.querySelector('#tgdrive-verify-2fa-btn')?.addEventListener('click', async () => {
    const password = panel.querySelector('#tgdrive-2fa-pass').value;
    if (!password) return _toast('Password is required', 'warning');
    try {
      await _api('/auth/verify-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      _needs2FA = false;
      _pendingPhoneHash = '';
      _toast('Telegram connected', 'success');
      _renderRoot();
    } catch (err) {
      _toast(err.message, 'error');
    }
  });
}

async function _loadWorkspaceData() {
  const [foldersRes, syncRes, transfersRes] = await Promise.all([
    _api('/folders'),
    _api('/sync/mappings'),
    _api('/transfers'),
  ]);
  _folders = foldersRes.folders || [];
  _syncMappings = syncRes.mappings || [];
  _transfers = transfersRes.transfers || [];

  if (!_folders.some(f => f.id === _activeFolderId)) {
    _activeFolderId = 'me';
  }
  await _loadFolderFiles(true);
}

async function _loadFolderFiles(reset = true) {
  const offset = reset ? 0 : _nextOffsetId;
  const params = new URLSearchParams({
    folder_id: _activeFolderId,
    q: _searchQuery,
    category: _activeCategory,
    offset_id: String(offset),
    limit: '60',
  });
  const data = await _api(`/files?${params.toString()}`);
  _files = reset ? (data.files || []) : [..._files, ...(data.files || [])];
  _nextOffsetId = data.next_offset_id || 0;
}

function _renderWorkspace(body) {
  if (!body) return;
  if (body.id === 'tgdrive-body') {
    const hubContent = body.querySelector('#tg-hub-content');
    if (hubContent && _hubTab === 'drive') {
      body = hubContent;
    } else if (_hubTab === 'drive') {
      _renderHub(body);
      return;
    }
  }
  const user = _status?.user || {};
  const displayName = [user.first_name, user.last_name].filter(Boolean).join(' ') || user.username || 'Telegram User';
  const subText = user.username ? `@${user.username}` : (user.phone ? `+${user.phone}` : 'MTProto Connected');
  const conflictTotal = _syncMappings.reduce((acc, m) => acc + (m.conflicts ? m.conflicts.length : 0), 0);
  const activeFolder = _folders.find(f => f.id === _activeFolderId) || { id: 'me', name: 'Saved Messages' };
  const activeTransfers = _transfers.filter(t => t.status === 'active');

  body.innerHTML = `
    <div class="tgdrive-shell">
      <aside class="tgdrive-rail">
        <div class="tgdrive-account-card">
          <div class="tgdrive-account-meta">
            <span class="tgdrive-account-name">${_esc(displayName)}</span>
            <span class="tgdrive-account-sub">${_esc(subText)}</span>
          </div>
          <button class="tgdrive-btn sm" id="tgdrive-logout-btn" title="Disconnect Telegram">Logout</button>
        </div>

        <div class="tgdrive-rail-section">
          <div class="tgdrive-rail-head">
            <span>Locations</span>
            <button class="tgdrive-btn sm" id="tgdrive-new-folder-btn" title="Create Telegram Channel Folder">+ Folder</button>
          </div>
          ${_folders.map(f => `
            <button class="tgdrive-nav-item ${(_activeSection === 'drive' && _activeFolderId === f.id) ? 'active' : ''}" data-folder-id="${_esc(f.id)}">
              <span class="tgdrive-nav-label">
                ${f.type === 'saved'
                  ? `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>`
                  : `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`}
                <span>${_esc(f.name)}</span>
              </span>
            </button>
          `).join('')}
        </div>

        <div class="tgdrive-rail-section">
          <div class="tgdrive-rail-head"><span>File Types</span></div>
          ${[
            ['all', 'All Files'],
            ['image', 'Images'],
            ['video', 'Videos'],
            ['audio', 'Audio'],
            ['document', 'Documents'],
            ['pdf', 'PDFs'],
            ['archive', 'Archives'],
          ].map(([cat, label]) => `
            <button class="tgdrive-nav-item ${(_activeSection === 'drive' && _activeCategory === cat) ? 'active' : ''}" data-category="${cat}">
              <span class="tgdrive-nav-label"><span>${label}</span></span>
            </button>
          `).join('')}
        </div>

        <div class="tgdrive-rail-section">
          <div class="tgdrive-rail-head"><span>Desktop Sync</span></div>
          <button class="tgdrive-nav-item ${_activeSection === 'sync' ? 'active' : ''}" id="tgdrive-open-sync-btn">
            <span class="tgdrive-nav-label">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
              <span>Folder Sync</span>
            </span>
            <span class="tgdrive-badge ${conflictTotal > 0 ? 'warn' : ''}">${conflictTotal > 0 ? `${conflictTotal} !` : _syncMappings.length}</span>
          </button>
        </div>

        ${activeTransfers.length ? `
          <div class="tgdrive-transfer-box">
            <strong>Uploading (${activeTransfers.length})</strong>
            ${activeTransfers.slice(0, 2).map(t => `
              <div>
                <div style="display:flex;justify-content:space-between;">
                  <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${_esc(t.name)}</span>
                  <span>${t.percent}%</span>
                </div>
                <div class="tgdrive-progress-track"><div class="tgdrive-progress-fill" style="width:${t.percent}%"></div></div>
              </div>
            `).join('')}
          </div>
        ` : ''}
      </aside>

      <section class="tgdrive-main" id="tgdrive-main-area">
        ${_activeSection === 'sync' ? _renderSyncSectionHtml() : _renderDriveSectionHtml(activeFolder)}
      </section>
    </div>
    <input type="file" id="tgdrive-file-input" multiple style="display:none;" />
  `;

  _bindWorkspaceEvents(body);
}

function _renderDriveSectionHtml(activeFolder) {
  return `
    <div class="tgdrive-toolbar">
      <div class="tgdrive-toolbar-left">
        <h3 class="tgdrive-folder-title">${_esc(activeFolder.name)}</h3>
        <span class="tgdrive-badge">${_files.length} items</span>
      </div>
      <div class="tgdrive-toolbar-right">
        <input type="search" id="tgdrive-search" class="tgdrive-search-input" placeholder="Search files..." value="${_esc(_searchQuery)}" />
        <button class="tgdrive-btn sm" id="tgdrive-view-toggle">${_viewMode === 'grid' ? 'List View' : 'Grid View'}</button>
        <button class="tgdrive-btn sm" id="tgdrive-refresh-btn">Refresh</button>
        <button class="tgdrive-btn primary sm" id="tgdrive-upload-btn">Upload (Max 2 GB)</button>
      </div>
    </div>

    <div class="tgdrive-content" id="tgdrive-files-content">
      ${_files.length === 0 ? `
        <div class="tgdrive-empty">
          <p>No matching files in ${_esc(activeFolder.name)}.</p>
          <p style="font-size:12px;">Drag and drop files here or click Upload to store files in Telegram.</p>
        </div>
      ` : (_viewMode === 'grid' ? _renderGridFilesHtml() : _renderListFilesHtml())}

      ${_nextOffsetId ? `
        <div style="display:flex;justify-content:center;padding:8px 0;">
          <button class="tgdrive-btn" id="tgdrive-load-more-btn">Load Older Files</button>
        </div>
      ` : ''}
    </div>
  `;
}

function _renderFileActionsHtml(f) {
  const dlUrl = `/api/tgdrive/download/${encodeURIComponent(f.folder_id)}/${f.id}?download=1`;
  return `
    <a class="tgdrive-btn icon" href="${dlUrl}" title="Download" aria-label="Download ${_esc(f.name)}">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
    </a>
    <button class="tgdrive-btn icon" data-action="move" data-msg-id="${f.id}" title="Copy or Move" aria-label="Move or Copy ${_esc(f.name)}">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/><path d="M12 10v6"/><path d="m15 13-3-3-3 3"/></svg>
    </button>
    <button class="tgdrive-btn icon danger" data-action="delete" data-msg-id="${f.id}" title="Delete" aria-label="Delete ${_esc(f.name)}">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>
    </button>
  `;
}

function _renderGridFilesHtml() {
  return `<div class="tgdrive-grid">
    ${_files.map(f => `
      <div class="tgdrive-card" data-msg-id="${f.id}">
        <div class="tgdrive-card-thumb" data-action="preview" data-msg-id="${f.id}">
          ${f.has_thumb
            ? `<img src="/api/tgdrive/thumb/${encodeURIComponent(f.folder_id)}/${f.id}" alt="${_esc(f.name)}" loading="lazy" />`
            : `<span style="color:var(--muted);">${_categoryIcon(f.category)}</span>`}
          <span class="tgdrive-type-pill">${_esc(f.category)}</span>
        </div>
        <div class="tgdrive-card-body">
          <div class="tgdrive-file-name" data-action="preview" data-msg-id="${f.id}" title="${_esc(f.rel_path)}">${_esc(f.name)}</div>
          <div class="tgdrive-file-meta">
            <span>${_formatBytes(f.size)}</span>
            <span>${_formatDate(f.date)}</span>
          </div>
          <div class="tgdrive-card-actions">
            ${_renderFileActionsHtml(f)}
          </div>
        </div>
      </div>
    `).join('')}
  </div>`;
}

function _renderListFilesHtml() {
  return `<table class="tgdrive-list-table">
    <thead>
      <tr>
        <th>Name</th>
        <th>Type</th>
        <th>Size</th>
        <th>Date</th>
        <th style="text-align:right;">Actions</th>
      </tr>
    </thead>
    <tbody>
      ${_files.map(f => `
        <tr>
          <td><span class="tgdrive-file-name" style="display:inline-block;max-width:340px;" data-action="preview" data-msg-id="${f.id}" title="${_esc(f.rel_path)}">${_esc(f.name)}</span></td>
          <td>${_esc(f.category)}</td>
          <td>${_formatBytes(f.size)}</td>
          <td>${_formatDate(f.date)}</td>
          <td style="text-align:right;white-space:nowrap;">
            <div class="tgdrive-card-actions" style="padding-top:0;">${_renderFileActionsHtml(f)}</div>
          </td>
        </tr>
      `).join('')}
    </tbody>
  </table>`;
}

function _renderSyncSectionHtml() {
  return `
    <div class="tgdrive-toolbar">
      <div class="tgdrive-toolbar-left">
        <h3 class="tgdrive-folder-title">Folder Sync (3-Way Local &harr; Telegram Channel)</h3>
      </div>
      <div class="tgdrive-toolbar-right">
        <button class="tgdrive-btn sm" id="tgdrive-sync-refresh-btn">Refresh</button>
        <button class="tgdrive-btn primary sm" id="tgdrive-add-mapping-btn">+ Map Local Folder</button>
      </div>
    </div>

    <div class="tgdrive-content">
      ${_syncMappings.length === 0 ? `
        <div class="tgdrive-empty">
          <p>No local folders are mapped yet.</p>
          <p style="font-size:12px;">Map a folder on your PC to a Telegram Channel for 3-way synchronization with mass-deletion protection and conflict resolution.</p>
        </div>
      ` : _syncMappings.map(m => {
        const isBackup = (m.sync_mode || 'sync') === 'backup';
        const arrow = isBackup ? '&rarr;' : '&harr;';
        const modeLabel = isBackup ? '1-Way Backup' : '2-Way Sync';
        return `
        <div class="tgdrive-sync-card">
          <div class="tgdrive-sync-header">
            <div>
              <div style="font-weight:600;font-size:14px;">${_esc(m.local_path)} ${arrow} ${_esc(m.channel_title)}</div>
              <div style="font-size:12px;color:var(--muted);margin-top:3px;">
                <strong>${modeLabel}</strong> &bull; ${m.synced_count || 0} ${isBackup ? 'backed up' : 'synced'} files &bull; ${m.skip_unchanged ? 'Incremental scan (5m)' : 'Full scan (30s)'}
                ${m.last_sync ? ` &bull; Last run: ${new Date(m.last_sync * 1000).toLocaleTimeString()}` : ''}
              </div>
              ${m.last_error ? `<div style="font-size:12px;color:#fbbf24;margin-top:4px;">${_esc(m.last_error)}</div>` : ''}
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span class="tgdrive-status-tag ${_esc(m.status || 'idle')}">${_esc(m.status || 'idle')}</span>
              <button class="tgdrive-btn sm primary" data-sync-run="${_esc(m.id)}">Sync Now</button>
              <button class="tgdrive-btn sm" data-sync-toggle="${_esc(m.id)}">${m.enabled ? 'Auto: ON' : 'Auto: OFF'}</button>
              <button class="tgdrive-btn sm danger" data-sync-del="${_esc(m.id)}">Remove</button>
            </div>
          </div>

          ${(m.conflicts && m.conflicts.length > 0) ? `
            <div class="tgdrive-conflict-box">
              <strong style="font-size:12px;color:#fbbf24;">${m.conflicts.length} Conflict(s) Need Explicit Choice</strong>
              ${m.conflicts.map(c => `
                <div class="tgdrive-conflict-row">
                  <div style="font-size:12px;">
                    <strong>${_esc(c.path)}</strong>
                    <div style="color:var(--muted);">
                      Local: ${c.local ? _formatBytes(c.local.size) : 'missing'} | Remote: ${c.remote ? _formatBytes(c.remote.size) : 'missing'} (${_esc(c.reason)})
                    </div>
                  </div>
                  <div style="display:flex;gap:6px;">
                    <button class="tgdrive-btn sm" data-resolve-id="${_esc(m.id)}" data-resolve-path="${_esc(c.path)}" data-resolution="keep_local">Keep Local</button>
                    <button class="tgdrive-btn sm" data-resolve-id="${_esc(m.id)}" data-resolve-path="${_esc(c.path)}" data-resolution="keep_remote">Keep Remote</button>
                    <button class="tgdrive-btn sm" data-resolve-id="${_esc(m.id)}" data-resolve-path="${_esc(c.path)}" data-resolution="keep_both">Keep Both</button>
                  </div>
                </div>
              `).join('')}
            </div>
          ` : ''}

          ${(m.logs && m.logs.length > 0) ? `
            <div class="tgdrive-sync-logs">
              ${m.logs.slice().reverse().map(l => `<div>[${_esc((l.ts || '').slice(11, 19))}] ${_esc(l.message)}</div>`).join('')}
            </div>
          ` : ''}
        </div>
      `; }).join('')}
    </div>
  `;
}

function _bindWorkspaceEvents(body) {
  body.querySelector('#tgdrive-logout-btn')?.addEventListener('click', async () => {
    await _api('/logout', { method: 'POST' });
    _toast('Logged out from Telegram Drive');
    _renderRoot();
  });

  body.querySelectorAll('[data-folder-id]').forEach(btn => {
    btn.addEventListener('click', async () => {
      _activeSection = 'drive';
      _activeFolderId = btn.dataset.folderId;
      await _loadFolderFiles(true);
      _renderWorkspace(body);
    });
  });

  body.querySelectorAll('[data-category]').forEach(btn => {
    btn.addEventListener('click', async () => {
      _activeSection = 'drive';
      _activeCategory = btn.dataset.category;
      await _loadFolderFiles(true);
      _renderWorkspace(body);
    });
  });

  body.querySelector('#tgdrive-open-sync-btn')?.addEventListener('click', async () => {
    _activeSection = 'sync';
    const syncRes = await _api('/sync/mappings');
    _syncMappings = syncRes.mappings || [];
    _renderWorkspace(body);
  });

  body.querySelector('#tgdrive-new-folder-btn')?.addEventListener('click', () => _openCreateFolderModal());

  // Drive actions
  const searchEl = body.querySelector('#tgdrive-search');
  if (searchEl) {
    searchEl.addEventListener('keydown', async (e) => {
      if (e.key === 'Enter') {
        _searchQuery = searchEl.value.trim();
        await _loadFolderFiles(true);
        _renderWorkspace(body);
      }
    });
  }

  body.querySelector('#tgdrive-view-toggle')?.addEventListener('click', () => {
    _viewMode = _viewMode === 'grid' ? 'list' : 'grid';
    localStorage.setItem('tgdrive_view_mode', _viewMode);
    _renderWorkspace(body);
  });

  body.querySelector('#tgdrive-refresh-btn')?.addEventListener('click', async () => {
    await _loadWorkspaceData();
    _renderWorkspace(body);
  });

  body.querySelector('#tgdrive-load-more-btn')?.addEventListener('click', async () => {
    await _loadFolderFiles(false);
    _renderWorkspace(body);
  });

  const fileInput = body.querySelector('#tgdrive-file-input');
  body.querySelector('#tgdrive-upload-btn')?.addEventListener('click', () => fileInput?.click());
  fileInput?.addEventListener('change', async () => {
    if (fileInput.files && fileInput.files.length > 0) {
      await _uploadSelectedFiles(fileInput.files);
      fileInput.value = '';
    }
  });

  const mainArea = body.querySelector('#tgdrive-main-area');
  if (mainArea && _activeSection === 'drive') {
    mainArea.addEventListener('dragover', (e) => {
      e.preventDefault();
      mainArea.classList.add('tgdrive-dropzone-active');
    });
    mainArea.addEventListener('dragleave', () => mainArea.classList.remove('tgdrive-dropzone-active'));
    mainArea.addEventListener('drop', async (e) => {
      e.preventDefault();
      mainArea.classList.remove('tgdrive-dropzone-active');
      if (e.dataTransfer?.files?.length) {
        await _uploadSelectedFiles(e.dataTransfer.files);
      }
    });
  }

  body.querySelectorAll('[data-action="preview"]').forEach(el => {
    el.addEventListener('click', () => {
      const msgId = Number(el.dataset.msgId);
      const file = _files.find(x => x.id === msgId);
      if (file) _openPreviewModal(file);
    });
  });

  body.querySelectorAll('[data-action="delete"]').forEach(el => {
    el.addEventListener('click', async () => {
      const msgId = Number(el.dataset.msgId);
      await _api('/files/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folder_id: _activeFolderId, msg_ids: [msgId] }),
      });
      _toast('File removed from Telegram');
      await _loadFolderFiles(true);
      _renderWorkspace(body);
    });
  });

  body.querySelectorAll('[data-action="move"]').forEach(el => {
    el.addEventListener('click', () => {
      const msgId = Number(el.dataset.msgId);
      const file = _files.find(x => x.id === msgId);
      if (file) _openMoveModal(file);
    });
  });

  // Sync actions
  body.querySelector('#tgdrive-sync-refresh-btn')?.addEventListener('click', async () => {
    const syncRes = await _api('/sync/mappings');
    _syncMappings = syncRes.mappings || [];
    _renderWorkspace(body);
  });

  body.querySelector('#tgdrive-add-mapping-btn')?.addEventListener('click', () => _openAddSyncMappingModal());

  body.querySelectorAll('[data-sync-run]').forEach(btn => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Syncing...';
      try {
        await _api(`/sync/mappings/${encodeURIComponent(btn.dataset.syncRun)}/run`, { method: 'POST' });
        const syncRes = await _api('/sync/mappings');
        _syncMappings = syncRes.mappings || [];
        _renderWorkspace(body);
      } catch (err) {
        _toast(err.message, 'error');
        btn.disabled = false;
        btn.textContent = 'Sync Now';
      }
    });
  });

  body.querySelectorAll('[data-sync-toggle]').forEach(btn => {
    btn.addEventListener('click', async () => {
      await _api(`/sync/mappings/${encodeURIComponent(btn.dataset.syncToggle)}/toggle`, { method: 'POST' });
      const syncRes = await _api('/sync/mappings');
      _syncMappings = syncRes.mappings || [];
      _renderWorkspace(body);
    });
  });

  body.querySelectorAll('[data-sync-del]').forEach(btn => {
    btn.addEventListener('click', async () => {
      await _api(`/sync/mappings/${encodeURIComponent(btn.dataset.syncDel)}`, { method: 'DELETE' });
      const syncRes = await _api('/sync/mappings');
      _syncMappings = syncRes.mappings || [];
      _renderWorkspace(body);
    });
  });

  body.querySelectorAll('[data-resolution]').forEach(btn => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await _api(`/sync/conflicts/${encodeURIComponent(btn.dataset.resolveId)}/resolve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: btn.dataset.resolvePath, resolution: btn.dataset.resolution }),
        });
        const syncRes = await _api('/sync/mappings');
        _syncMappings = syncRes.mappings || [];
        _renderWorkspace(body);
      } catch (err) {
        _toast(err.message, 'error');
        btn.disabled = false;
      }
    });
  });
}

async function _uploadSelectedFiles(fileList) {
  if (!_transferTimer) {
    _transferTimer = setInterval(async () => {
      try {
        const res = await _api('/transfers');
        _transfers = res.transfers || [];
        const hasActive = _transfers.some(t => t.status === 'active');
        if (!hasActive) {
          clearInterval(_transferTimer);
          _transferTimer = null;
        }
      } catch {}
    }, 1000);
  }

  for (const file of fileList) {
    const fd = new FormData();
    fd.append('folder_id', _activeFolderId);
    fd.append('file', file, file.name);
    _toast(`Uploading ${file.name}...`);
    try {
      await _api('/upload', { method: 'POST', body: fd });
      _toast(`Uploaded ${file.name}`, 'success');
    } catch (err) {
      _toast(`Upload failed (${file.name}): ${err.message}`, 'error');
    }
  }
  await _loadFolderFiles(true);
  const body = document.getElementById('tgdrive-body');
  if (body) _renderWorkspace(body);
}

function _openModalShell(title, innerHtml, wide = false) {
  document.getElementById('tgdrive-modal-backdrop')?.remove();
  const backdrop = document.createElement('div');
  backdrop.id = 'tgdrive-modal-backdrop';
  backdrop.className = 'tgdrive-modal-backdrop';
  backdrop.innerHTML = `
    <div class="tgdrive-modal ${wide ? 'wide' : ''}">
      <div class="tgdrive-modal-head">
        <span>${_esc(title)}</span>
        <button class="tgdrive-btn sm" id="tgdrive-modal-close">Close</button>
      </div>
      <div class="tgdrive-modal-body">${innerHtml}</div>
    </div>
  `;
  document.body.appendChild(backdrop);
  backdrop.querySelector('#tgdrive-modal-close')?.addEventListener('click', () => backdrop.remove());
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) backdrop.remove();
  });
  return backdrop;
}

function _openCreateFolderModal() {
  const modal = _openModalShell('New Channel Folder', `
    <div class="tgdrive-field">
      <label for="tgdrive-new-ch-title">Channel Folder Name</label>
      <input id="tgdrive-new-ch-title" class="tgdrive-input" placeholder="e.g. Work Archive" />
    </div>
    <button class="tgdrive-btn primary" id="tgdrive-create-ch-submit">Create Private Channel Folder</button>
  `);
  modal.querySelector('#tgdrive-create-ch-submit')?.addEventListener('click', async () => {
    const title = modal.querySelector('#tgdrive-new-ch-title').value.trim();
    if (!title) return;
    try {
      const res = await _api('/folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title }),
      });
      modal.remove();
      _activeFolderId = res.folder?.id || _activeFolderId;
      await _loadWorkspaceData();
      const body = document.getElementById('tgdrive-body');
      if (body) _renderWorkspace(body);
      _toast(`Created folder "${title}"`, 'success');
    } catch (err) {
      _toast(err.message, 'error');
    }
  });
}

function _openMoveModal(file) {
  const targets = _folders.filter(f => f.id !== _activeFolderId);
  const modal = _openModalShell(`Transfer: ${file.name}`, `
    <div class="tgdrive-field">
      <label for="tgdrive-target-folder">Destination Folder</label>
      <select id="tgdrive-target-folder" class="tgdrive-input">
        ${targets.map(t => `<option value="${_esc(t.id)}">${_esc(t.name)}</option>`).join('')}
      </select>
    </div>
    <div style="display:flex;gap:8px;justify-content:flex-end;">
      <button class="tgdrive-btn" id="tgdrive-copy-btn">Copy</button>
      <button class="tgdrive-btn primary" id="tgdrive-move-btn">Move</button>
    </div>
  `);
  const runTransfer = async (mode) => {
    const target_folder_id = modal.querySelector('#tgdrive-target-folder').value;
    if (!target_folder_id) return;
    await _api('/files/transfer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source_folder_id: _activeFolderId, target_folder_id, msg_ids: [file.id], mode }),
    });
    modal.remove();
    _toast(mode === 'move' ? 'File moved' : 'File copied', 'success');
    await _loadFolderFiles(true);
    const body = document.getElementById('tgdrive-body');
    if (body) _renderWorkspace(body);
  };
  modal.querySelector('#tgdrive-copy-btn')?.addEventListener('click', () => runTransfer('copy'));
  modal.querySelector('#tgdrive-move-btn')?.addEventListener('click', () => runTransfer('move'));
}

function _openPreviewModal(file) {
  const streamUrl = `/api/tgdrive/download/${encodeURIComponent(file.folder_id)}/${file.id}`;
  const isPdf = file.category === 'pdf'
    || (file.name || '').toLowerCase().endsWith('.pdf')
    || (file.mime_type || '').toLowerCase() === 'application/pdf';

  let previewHtml = `<p>Preview unavailable for this type. Download the file to open it locally.</p>`;
  if (file.category === 'image') {
    previewHtml = `<img src="${streamUrl}" alt="${_esc(file.name)}" style="max-width:100%;max-height:70vh;object-fit:contain;margin:0 auto;display:block;border-radius:8px;" />`;
  } else if (file.category === 'video') {
    previewHtml = `<video src="${streamUrl}" controls autoplay style="width:100%;max-height:70vh;border-radius:8px;background:#000;"></video>`;
  } else if (file.category === 'audio') {
    previewHtml = `<audio src="${streamUrl}" controls autoplay style="width:100%;margin:16px 0;"></audio>`;
  } else if (isPdf) {
    previewHtml = `<iframe src="${streamUrl}#view=FitH" title="${_esc(file.name)}" style="width:100%;height:72vh;border:none;border-radius:8px;background:#fff;"></iframe>`;
  }

  _openModalShell(file.name, `
    ${previewHtml}
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;color:var(--muted);">
      <span>${_formatBytes(file.size)} &bull; ${_esc(file.mime_type)}</span>
      <div style="display:flex;align-items:center;gap:6px;">
        ${isPdf ? `<a class="tgdrive-btn sm" href="${streamUrl}" target="_blank" rel="noopener noreferrer">Buka di Tab Baru</a>` : ''}
        <a class="tgdrive-btn primary sm" href="${streamUrl}?download=1">Download Original</a>
      </div>
    </div>
  `, true);
}

async function _openAddSyncMappingModal() {
  const channelOptions = _folders.filter(f => f.type === 'channel');
  if (channelOptions.length === 0) {
    return _toast('Create at least one Telegram Channel folder first for Folder Sync.', 'warning');
  }

  let selectedPath = '';
  const modal = _openModalShell('Map Local Folder to Telegram Channel', `
    <div class="tgdrive-field">
      <label>Local Directory (browse &amp; select)</label>
      <input id="tgdrive-sync-path-input" class="tgdrive-input" placeholder="Select folder below or paste path..." />
      <div class="tgdrive-dir-list" id="tgdrive-dir-list"></div>
    </div>
    <div class="tgdrive-field">
      <label for="tgdrive-sync-channel-select">Target Telegram Channel</label>
      <select id="tgdrive-sync-channel-select" class="tgdrive-input">
        ${channelOptions.map(c => `<option value="${_esc(c.id)}">${_esc(c.name)}</option>`).join('')}
      </select>
    </div>
    <div class="tgdrive-field">
      <label for="tgdrive-sync-mode-select">Mode</label>
      <select id="tgdrive-sync-mode-select" class="tgdrive-input">
        <option value="backup" selected>Auto Backup (1-Way: Local &rarr; Telegram, deleting locally keeps Telegram files)</option>
        <option value="sync">Folder Sync (2-Way: mirror edits and deletions both ways)</option>
      </select>
    </div>
    <label style="display:flex;align-items:center;gap:8px;font-size:12px;">
      <input type="checkbox" id="tgdrive-sync-skip-unchanged" checked />
      Skip unchanged files when scanning (mtime + size, 5m interval)
    </label>
    <label style="display:flex;align-items:center;gap:8px;font-size:12px;">
      <input type="checkbox" id="tgdrive-sync-match-size" />
      Treat same-size files already in both places as synced on first scan
    </label>
    <button class="tgdrive-btn primary" id="tgdrive-save-mapping-btn">Save Mapping &amp; Enable Sync</button>
  `);

  const pathInput = modal.querySelector('#tgdrive-sync-path-input');
  const dirList = modal.querySelector('#tgdrive-dir-list');

  async function loadDirs(targetPath = '') {
    const res = await _api(`/sync/browse?path=${encodeURIComponent(targetPath)}`);
    if (res.current) {
      selectedPath = res.current;
      pathInput.value = res.current;
    }
    dirList.innerHTML = `
      ${res.current ? `<div class="tgdrive-dir-row" data-dir="${_esc(res.parent)}">.. (Parent Directory)</div>` : ''}
      ${(res.dirs || []).map(d => `<div class="tgdrive-dir-row" data-dir="${_esc(d.path)}">&#128193; ${_esc(d.name)}</div>`).join('')}
    `;
    dirList.querySelectorAll('[data-dir]').forEach(row => {
      row.addEventListener('click', () => loadDirs(row.dataset.dir));
    });
  }

  await loadDirs('');

  modal.querySelector('#tgdrive-save-mapping-btn')?.addEventListener('click', async () => {
    const local_path = (pathInput.value || selectedPath).trim();
    const sel = modal.querySelector('#tgdrive-sync-channel-select');
    const channel_id = sel.value;
    const channel_title = sel.options[sel.selectedIndex]?.text || '';
    const sync_mode = modal.querySelector('#tgdrive-sync-mode-select')?.value || 'backup';
    try {
      await _api('/sync/mappings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          local_path,
          channel_id,
          channel_title,
          sync_mode,
          enabled: true,
          skip_unchanged: modal.querySelector('#tgdrive-sync-skip-unchanged').checked,
          match_same_size: modal.querySelector('#tgdrive-sync-match-size').checked,
        }),
      });
      modal.remove();
      const syncRes = await _api('/sync/mappings');
      _syncMappings = syncRes.mappings || [];
      const body = document.getElementById('tgdrive-body');
      if (body) _renderWorkspace(body);
      _toast(sync_mode === 'backup' ? '1-Way Auto Backup mapping added' : 'Folder Sync mapping added', 'success');
    } catch (err) {
      _toast(err.message, 'error');
    }
  });
}

export function openPanel() {
  const container = _ensureContainer();
  _open = true;

  // A failure in another view's closePanel must never block Telegram Drive from rendering.
  ['movieModule', 'musicModule', 'extrasModule', 'gdriveModule', 'getAnythingModule'].forEach(name => {
    const mod = window[name];
    if (mod && typeof mod.closePanel === 'function') {
      try { mod.closePanel(); } catch (err) { console.error(`[TGDrive] ${name}.closePanel failed:`, err); }
    }
  });

  document.body.classList.add('tgdrive-active');
  document.body.classList.remove('home-active', 'cinema-active', 'music-active', 'gdrive-active', 'getanything-active', 'extras-active');

  if (container) {
    container.classList.remove('hidden');
    container.style.display = 'flex';
  }

  const homeContainer = document.getElementById('home-container');
  if (homeContainer) homeContainer.classList.add('hidden');

  const addWrap = document.getElementById('home-add-widget-wrap');
  if (addWrap) {
    addWrap.hidden = true;
    addWrap.classList.remove('open');
  }

  const cinemaContainer = document.getElementById('cinema-container');
  if (cinemaContainer && !cinemaContainer.classList.contains('cinema-mini-docked')) {
    cinemaContainer.classList.add('hidden');
  }

  const chatContainer = document.getElementById('chat-container');
  if (chatContainer) chatContainer.style.display = 'none';

  document.querySelectorAll('.topbar-nav-btn').forEach(btn => btn.classList.remove('active'));
  document.getElementById('topbar-tgdrive-btn')?.classList.add('active');

  document.querySelectorAll('.session-item.active').forEach(el => el.classList.remove('active'));
  document.querySelectorAll('.modal-close, #notes-close-btn, .close-btn, .tool-modal-close').forEach(btn => {
    try { btn.click(); } catch {}
  });

  if (window.documentModule?.closePanel) {
    try { window.documentModule.closePanel(undefined, true); } catch {}
  }
  document.body.classList.remove('doc-view');
  document.getElementById('doc-editor-pane')?.remove();
  document.getElementById('doc-divider')?.remove();

  _renderRoot();
}

export function closePanel() {
  _open = false;
  _stopPollingTimers();
  document.body.classList.remove('tgdrive-active');
  const container = document.getElementById('tgdrive-container');
  if (container) {
    container.classList.add('hidden');
    container.style.display = 'none';
  }
}

export function isOpen() {
  return _open;
}

const tgdriveModule = { openPanel, closePanel, isOpen };
window.tgdriveModule = tgdriveModule;
export default tgdriveModule;
