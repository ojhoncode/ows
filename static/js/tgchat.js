// static/js/tgchat.js: Full-width OWSquad Telegram Chat inside the OWS Telegram hub
import uiModule from './ui.js';

if (!document.querySelector('link[href^="/static/css/tgchat.css"]')) {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '/static/css/tgchat.css';
  document.head.appendChild(link);
}

const DEFAULT_OWS_GROUP_REF = 'https://t.me/+v2kw9zZ8eWAxNDNl';
const DEFAULT_OWS_GROUP_TITLE = 'OWSquad';

let _rootEl = null;
let _mounted = false;
let _eventSource = null;
let _status = null;
let _owsGroup = null; // Exact resolved OWSquad dialog object when joined
let _members = [];
let _messages = [];
let _activeChat = null; // Either _owsGroup or a member DM opened from the right drawer
let _isForum = false;
let _topics = [];
let _activeTopicId = null;
let _hasMore = false;
let _nextOffsetId = 0;
let _replyTo = null; // { id, preview, sender_name }
let _membersOpen = false;
let _sending = false;
let _joining = false;
let _loadingGroup = false;
let _loadingMessages = false;
let _groupError = '';
let _messagesError = '';
let _unreadTotal = 0;
let _onUnreadChange = null;
let _bgGroupId = '';
let _pollTimer = null;
let _monitorStarted = false;
let _keyHandler = null;
let _mentionItems = [];
let _mentionIndex = 0;
let _mentionStart = -1;
let _mentionLoading = false;

function _esc(val) {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function _formatMessageHtml(raw) {
  // Escape HTML first so message content is always XSS-safe, then linkify URLs & @mentions.
  const escaped = _esc(raw || '');
  const withLinks = escaped.replace(
    /((?:https?:\/\/|www\.)[^\s<>"']+)/gi,
    (match) => {
      let url = match;
      let trailing = '';
      while (/[.,;:!?)\]]$/.test(url)) {
        trailing = url.slice(-1) + trailing;
        url = url.slice(0, -1);
      }
      if (!url) return match;
      const href = /^https?:\/\//i.test(url) ? url : `https://${url}`;
      if (!/^https?:\/\//i.test(href)) return match;
      return `<a class="tgchat-link" href="${href}" target="_blank" rel="noopener noreferrer">${url}</a>${trailing}`;
    }
  );
  // Highlight @username tokens outside HTML tags.
  return withLinks.replace(/(^|[\s(])(@[A-Za-z][A-Za-z0-9_]{3,31})\b/g, '$1<span class="tgchat-mention">$2</span>');
}

function _initials(name) {
  const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function _formatTime(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function _formatDayLabel(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    const today = new Date();
    const yesterday = new Date();
    yesterday.setDate(today.getDate() - 1);
    if (d.toDateString() === today.toDateString()) return 'Hari ini';
    if (d.toDateString() === yesterday.toDateString()) return 'Kemarin';
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  } catch {
    return '';
  }
}

function _formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let n = Number(bytes);
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n >= 10 || i === 0 ? n.toFixed(0) : n.toFixed(1)} ${units[i]}`;
}

function _toast(msg, type = 'info') {
  if (uiModule && typeof uiModule.showToast === 'function') {
    uiModule.showToast(msg, type);
  }
}

async function _api(path, opts = {}) {
  const res = await fetch(`/api/tgchat${path}`, {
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

export function updateTopbarBadge(count) {
  _unreadTotal = Math.max(0, Number(count) || 0);
  const badge = document.getElementById('topbar-tg-badge');
  const btn = document.getElementById('topbar-tgdrive-btn');
  if (badge) {
    if (_unreadTotal > 0) {
      badge.textContent = '';
      badge.hidden = false;
      badge.setAttribute('aria-label', `${_unreadTotal > 99 ? '99+' : _unreadTotal} pesan Telegram belum dibaca`);
    } else {
      badge.textContent = '';
      badge.hidden = true;
      badge.removeAttribute('aria-label');
    }
  }
  if (btn) {
    btn.title = _unreadTotal > 0
      ? `Telegram (${_unreadTotal > 99 ? '99+' : _unreadTotal} pesan baru)`
      : 'Telegram (Drive & Chat)';
  }
  if (typeof _onUnreadChange === 'function') {
    _onUnreadChange(_unreadTotal);
  }
}

export async function refreshUnreadBadge() {
  try {
    const st = await _api('/status');
    if (st && st.ows_group_id) {
      _bgGroupId = String(st.ows_group_id);
    }
    updateTopbarBadge(st.unread_total || 0);
    if (st && st.authorized) {
      if (!_eventSource) _connectStream();
      _ensureBgPolling();
    }
    return st;
  } catch {
    return null;
  }
}

function _ensureBgPolling() {
  if (_pollTimer) return;
  _pollTimer = setInterval(() => {
    if (document.hidden || _mounted) return;
    refreshUnreadBadge();
  }, 45000);
}

export function startBackgroundMonitor() {
  if (_monitorStarted) return;
  _monitorStarted = true;
  refreshUnreadBadge();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !_mounted && _eventSource) {
      refreshUnreadBadge();
    }
  });
}

function _disconnectStream() {
  if (_eventSource) {
    _eventSource.close();
    _eventSource = null;
  }
}

function _connectStream() {
  if (_eventSource && _eventSource.readyState !== EventSource.CLOSED) {
    return;
  }
  _disconnectStream();
  try {
    _eventSource = new EventSource('/api/tgchat/stream', { withCredentials: true });
    _eventSource.addEventListener('new_message', (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        _handleIncomingMessage(msg);
      } catch {}
    });
  } catch {}
}

function _handleIncomingMessage(msg) {
  if (!msg || !msg.chat_id) return;
  const cid = String(msg.chat_id);
  const activeId = (_mounted && _activeChat) ? String(_activeChat.id) : '';
  const groupId = _owsGroup ? String(_owsGroup.id) : String(_status?.ows_group_id || _bgGroupId || '');
  const inGroup = Boolean(_mounted && _activeChat && _activeChat.is_ows_group && _isForum);

  if (activeId && cid === activeId) {
    if (inGroup && _activeTopicId !== null) {
      const msgTid = msg.topic_id ? Number(msg.topic_id) : 1;
      if (msgTid !== Number(_activeTopicId)) {
        const t = _topics.find(item => Number(item.id) === msgTid);
        if (t && !msg.out) {
          t.unread_count = (t.unread_count || 0) + 1;
          _renderTopicBarOnly();
          updateTopbarBadge(_unreadTotal + 1);
        }
        return;
      }
    }
    if (!_messages.some(m => m.id === msg.id)) {
      _messages.push(msg);
      _renderMessagesOnly(true);
      if (!msg.out) {
        _api('/read', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: cid, max_id: msg.id, topic_id: inGroup ? _activeTopicId : null }),
        }).catch(() => {});
      }
    }
    return;
  }

  if (groupId && cid === groupId && !msg.out) {
    updateTopbarBadge(_unreadTotal + 1);
  }
}

async function _loadTopics(chatId, selectTopicId = null) {
  try {
    const data = await _api(`/topics?chat_id=${encodeURIComponent(String(chatId))}`);
    _isForum = Boolean(data.is_forum);
    _topics = Array.isArray(data.topics) ? data.topics : [];
    if (_isForum && _topics.length > 0) {
      if (selectTopicId && _topics.some(t => Number(t.id) === Number(selectTopicId))) {
        _activeTopicId = Number(selectTopicId);
      } else if (!_activeTopicId || !_topics.some(t => Number(t.id) === Number(_activeTopicId))) {
        const gen = _topics.find(t => t.is_general) || _topics[0];
        _activeTopicId = Number(gen.id);
      }
    } else {
      _activeTopicId = null;
    }
  } catch {
    _isForum = false;
    _topics = [];
    _activeTopicId = null;
  }
}

function _selectTopic(topicId) {
  const tid = Number(topicId);
  if (!tid || tid === Number(_activeTopicId)) return;
  _activeTopicId = tid;
  _replyTo = null;
  _messages = [];
  _hasMore = false;
  _nextOffsetId = 0;
  const t = _topics.find(item => Number(item.id) === tid);
  if (t) t.unread_count = 0;
  _renderTopicBarOnly();
  _renderReplyBanner();
  _updateComposerPlaceholder();
  _loadMessages(true);
}

function _updateComposerPlaceholder() {
  const input = _rootEl?.querySelector('#tgchat-composer-input');
  if (!input) return;
  if (_activeChat && _activeChat.is_ows_group && _isForum && _activeTopicId) {
    const t = _topics.find(item => Number(item.id) === Number(_activeTopicId));
    input.placeholder = t
      ? `Tulis pesan di # ${t.title}... (ketik @ untuk tag)`
      : 'Tulis pesan... (ketik @ untuk tag)';
  } else {
    input.placeholder = 'Tulis pesan... (ketik @ untuk tag anggota)';
  }
}

const TOPIC_COLORS = [
  { hex: '#6fb9f0', val: 0x6FB9F0, label: 'Biru' },
  { hex: '#ffd67e', val: 0xFFD67E, label: 'Kuning' },
  { hex: '#cb86db', val: 0xCB86DB, label: 'Ungu' },
  { hex: '#8eee98', val: 0x8EEE98, label: 'Hijau' },
  { hex: '#ff93b2', val: 0xFF93B2, label: 'Merah Muda' },
  { hex: '#fb6f5f', val: 0xFB6F5F, label: 'Koral' },
];

function _openCreateTopicModal() {
  if (!_owsGroup) return;
  document.getElementById('tgchat-topic-modal')?.remove();
  let selectedColor = TOPIC_COLORS[0].val;

  const backdrop = document.createElement('div');
  backdrop.id = 'tgchat-topic-modal';
  backdrop.className = 'tgdrive-modal-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-labelledby', 'tgchat-topic-modal-title');
  backdrop.innerHTML = `
    <div class="tgdrive-modal" style="max-width:420px;">
      <div class="tgdrive-modal-head">
        <span id="tgchat-topic-modal-title">Buat Topic Baru</span>
        <button type="button" class="tgdrive-btn sm" id="tgchat-topic-modal-close" aria-label="Tutup dialog">Tutup</button>
      </div>
      <form class="tgdrive-modal-body" id="tgchat-create-topic-form">
        <div class="tgdrive-field">
          <label for="tgchat-topic-title-input">Nama Topic</label>
          <input id="tgchat-topic-title-input" type="text" class="tgdrive-input" maxlength="128" placeholder="Misal: Laporan Bug, Request Fitur..." required />
        </div>
        <div class="tgdrive-field">
          <span style="font-size:12px;font-weight:500;color:var(--tgc-muted);">Warna Ikon</span>
          <div class="tgchat-color-row" role="radiogroup" aria-label="Pilih warna ikon topic">
            ${TOPIC_COLORS.map((c, idx) => `
              <button type="button" class="tgchat-color-swatch ${idx === 0 ? 'active' : ''}" data-color-val="${c.val}" style="background:${c.hex};" aria-label="${c.label}" aria-checked="${String(idx === 0)}" role="radio"></button>
            `).join('')}
          </div>
        </div>
        <div id="tgchat-topic-err" class="tgchat-inline-error" hidden></div>
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          <button type="button" class="tgdrive-btn" id="tgchat-topic-cancel-btn">Batal</button>
          <button type="submit" class="tgdrive-btn tgchat-btn-primary" id="tgchat-topic-submit-btn">Buat Topic</button>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(backdrop);

  const close = () => backdrop.remove();
  backdrop.querySelector('#tgchat-topic-modal-close')?.addEventListener('click', close);
  backdrop.querySelector('#tgchat-topic-cancel-btn')?.addEventListener('click', close);
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });

  const titleInput = backdrop.querySelector('#tgchat-topic-title-input');
  const errBox = backdrop.querySelector('#tgchat-topic-err');
  titleInput?.focus();

  backdrop.querySelectorAll('.tgchat-color-swatch').forEach(btn => {
    btn.addEventListener('click', () => {
      selectedColor = Number(btn.dataset.colorVal);
      backdrop.querySelectorAll('.tgchat-color-swatch').forEach(b => {
        const on = b === btn;
        b.classList.toggle('active', on);
        b.setAttribute('aria-checked', String(on));
      });
    });
  });

  backdrop.querySelector('#tgchat-create-topic-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = (titleInput?.value || '').trim();
    if (!title) {
      if (errBox) {
        errBox.textContent = 'Nama topic wajib diisi.';
        errBox.hidden = false;
      }
      return;
    }
    const submitBtn = backdrop.querySelector('#tgchat-topic-submit-btn');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Membuat...';
    }
    try {
      const res = await _api('/topics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: String(_owsGroup.id),
          title,
          icon_color: selectedColor,
        }),
      });
      close();
      const newTid = res.topic?.id || null;
      await _loadTopics(_owsGroup.id, newTid);
      if (_activeChat && _activeChat.is_ows_group) {
        _renderTopicBarOnly();
        _updateComposerPlaceholder();
        await _loadMessages(true);
      }
      _toast(`Topic "${title}" berhasil dibuat.`, 'success');
    } catch (err) {
      if (errBox) {
        errBox.textContent = err.message;
        errBox.hidden = false;
      }
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Buat Topic';
      }
    }
  });
}

function _renderTopicBarOnly() {
  const bar = _rootEl?.querySelector('#tgchat-topic-bar');
  const titleSub = _rootEl?.querySelector('#tgchat-thread-topic-label');
  if (!bar) return;
  const show = Boolean(_activeChat && _activeChat.is_ows_group && _isForum);
  bar.hidden = !show;
  if (!show) {
    bar.innerHTML = '';
    if (titleSub) titleSub.textContent = '';
    return;
  }
  const activeTopic = _topics.find(t => Number(t.id) === Number(_activeTopicId));
  if (titleSub) {
    titleSub.textContent = activeTopic ? `· # ${activeTopic.title}` : '';
  }
  bar.innerHTML = `
    ${_topics.map(t => {
      const active = Number(t.id) === Number(_activeTopicId);
      const unread = !active && t.unread_count > 0 ? `<span class="tgchat-topic-unread">${t.unread_count > 99 ? '99+' : t.unread_count}</span>` : '';
      return `
        <button type="button" class="tgchat-topic-chip ${active ? 'active' : ''}" data-topic-id="${t.id}" aria-pressed="${String(active)}">
          <span class="tgchat-topic-dot" style="background:${_esc(t.icon_color || '#6fb9f0')};" aria-hidden="true"></span>
          <span># ${_esc(t.title)}</span>
          ${t.closed ? '<span style="font-size:11px;opacity:0.75;">(Terkunci)</span>' : ''}
          ${unread}
        </button>
      `;
    }).join('')}
    <button type="button" class="tgchat-topic-add" id="tgchat-add-topic-btn" aria-label="Buat topic baru">+ Topic</button>
  `;
  bar.querySelectorAll('[data-topic-id]').forEach(btn => {
    btn.addEventListener('click', () => _selectTopic(btn.dataset.topicId));
  });
  bar.querySelector('#tgchat-add-topic-btn')?.addEventListener('click', _openCreateTopicModal);
}

async function _loadOwsGroup() {
  _loadingGroup = true;
  _groupError = '';
  _renderMainOnly();
  try {
    const data = await _api('/dialogs?filter=ows&limit=100');
    const list = data.dialogs || [];
    _owsGroup = list.length > 0 ? list[0] : null;
    updateTopbarBadge(data.unread_total || 0);
    if (_status) {
      _status.ows_group = data.ows_group || DEFAULT_OWS_GROUP_REF;
      _status.ows_group_id = data.ows_group_id || (_owsGroup ? _owsGroup.id : '');
      _status.ows_group_title = data.ows_group_title || (_owsGroup ? _owsGroup.title : DEFAULT_OWS_GROUP_TITLE);
    }
    if (_owsGroup && (!_activeChat || _activeChat.is_ows_group)) {
      _activeChat = _owsGroup;
      if (_owsGroup.is_forum !== false) {
        await _loadTopics(_owsGroup.id);
      } else {
        _isForum = false;
        _topics = [];
        _activeTopicId = null;
      }
      _loadingGroup = false;
      _renderMainOnly();
      await _loadMessages(true);
      _api('/read', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: String(_owsGroup.id) }),
      }).catch(() => {});
      updateTopbarBadge(0);
      return;
    }
  } catch (err) {
    _groupError = err.message || 'Gagal memuat grup OWSquad.';
  } finally {
    _loadingGroup = false;
    _renderMainOnly();
  }
}

async function _joinOwsGroupAndEnter() {
  if (_joining) return;
  _joining = true;
  const joinBtn = _rootEl?.querySelector('#tgchat-join-btn');
  if (joinBtn) {
    joinBtn.disabled = true;
    joinBtn.textContent = 'Bergabung...';
  }
  try {
    const res = await _api('/community/join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ group: DEFAULT_OWS_GROUP_REF }),
    });
    if (res.group) {
      _owsGroup = {
        id: res.group.id,
        title: res.group.title || DEFAULT_OWS_GROUP_TITLE,
        username: res.group.username || '',
        type: 'group',
        is_ows_group: true,
      };
      _activeChat = _owsGroup;
      if (_status) {
        _status.ows_group = res.group.ref || DEFAULT_OWS_GROUP_REF;
        _status.ows_group_id = res.group.id;
        _status.ows_group_title = _owsGroup.title;
      }
      await _loadTopics(_owsGroup.id);
    }
    _renderMainOnly();
    await _loadMessages(true);
  } catch (err) {
    _toast(err.message, 'error');
    if (joinBtn) {
      joinBtn.disabled = false;
      joinBtn.textContent = 'Gabung';
    }
  } finally {
    _joining = false;
  }
}

async function _loadMembers() {
  if (!_rootEl) return;
  const listEl = _rootEl.querySelector('#tgchat-members-list');
  if (!listEl) return;
  listEl.innerHTML = `<div class="tgdrive-loading" style="padding:20px 10px;"><div class="tgdrive-spinner"></div><span>Memuat anggota...</span></div>`;
  try {
    const data = await _api('/community/members');
    if (!data.configured) {
      listEl.innerHTML = `<div class="tgdrive-empty" style="padding:20px 10px;font-size:12.5px;">Gabung ke grup ${DEFAULT_OWS_GROUP_TITLE} terlebih dahulu.</div>`;
      return;
    }
    _members = data.members || [];
    if (!_members.length) {
      listEl.innerHTML = `<div class="tgdrive-empty" style="padding:20px 10px;font-size:12.5px;">Belum ada anggota yang ditemukan.</div>`;
      return;
    }
    listEl.innerHTML = _members.map(m => `
      <button type="button" class="tgchat-member-btn" data-member-id="${_esc(m.id)}" data-member-name="${_esc(m.name)}" data-member-username="${_esc(m.username)}">
        <span class="tgchat-avatar" style="width:32px;height:32px;font-size:11px;" aria-hidden="true">${_esc(_initials(m.name))}</span>
        <span style="min-width:0;overflow:hidden;">
          <span style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${_esc(m.name)}${m.is_self ? ' (Anda)' : ''}</span>
          ${m.username ? `<span class="tgchat-member-sub">@${_esc(m.username)}</span>` : ''}
        </span>
      </button>
    `).join('');
    listEl.querySelectorAll('.tgchat-member-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        _selectChat({
          id: btn.dataset.memberId,
          title: btn.dataset.memberName,
          username: btn.dataset.memberUsername || '',
          type: 'dm',
          is_ows_group: false,
        });
        if (window.innerWidth <= 1080) {
          _membersOpen = false;
          _updateMembersDrawer();
        }
      });
    });
  } catch (err) {
    listEl.innerHTML = `<div class="tgchat-inline-error" style="margin:8px;">${_esc(err.message)}</div>`;
  }
}

async function _selectChat(chat) {
  _activeChat = chat;
  _replyTo = null;
  _messages = [];
  _hasMore = false;
  _nextOffsetId = 0;
  _messagesError = '';
  _renderMainOnly();
  await _loadMessages(true);
  _api('/read', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: String(chat.id) }),
  }).catch(() => {});
}

async function _loadMessages(reset = true) {
  if (!_activeChat) return;
  _loadingMessages = true;
  _messagesError = '';
  _renderMessagesOnly(false);
  try {
    const offset = reset ? 0 : _nextOffsetId;
    const params = new URLSearchParams({
      chat_id: String(_activeChat.id),
      limit: '50',
      offset_id: String(offset),
    });
    if (_activeChat.is_ows_group && _isForum && _activeTopicId) {
      params.append('topic_id', String(_activeTopicId));
    }
    const data = await _api(`/messages?${params.toString()}`);
    const fetched = data.messages || [];
    _messages = reset ? fetched : [...fetched, ..._messages];
    _hasMore = Boolean(data.has_more);
    _nextOffsetId = data.next_offset_id || 0;
  } catch (err) {
    _messagesError = err.message || 'Gagal memuat pesan.';
  } finally {
    _loadingMessages = false;
    _renderMessagesOnly(reset);
  }
}

async function _sendTextMessage() {
  if (!_activeChat || _sending) return;
  const input = _rootEl?.querySelector('#tgchat-composer-input');
  const text = (input?.value || '').trim();
  if (!text) return;
  _sending = true;
  const sendBtn = _rootEl?.querySelector('#tgchat-send-btn');
  if (sendBtn) sendBtn.disabled = true;
  try {
    const res = await _api('/messages/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: String(_activeChat.id),
        text,
        reply_to_id: _replyTo ? _replyTo.id : null,
        topic_id: (_activeChat.is_ows_group && _isForum && _activeTopicId) ? Number(_activeTopicId) : null,
      }),
    });
    if (input) {
      input.value = '';
      input.style.height = 'auto';
    }
    _replyTo = null;
    _renderReplyBanner();
    if (res.message && !_messages.some(m => m.id === res.message.id)) {
      _messages.push(res.message);
      _renderMessagesOnly(true);
    }
  } catch (err) {
    _toast(err.message, 'error');
  } finally {
    _sending = false;
    if (sendBtn) sendBtn.disabled = false;
    input?.focus();
  }
}

async function _sendFileAttachment(file) {
  if (!_activeChat || !file || _sending) return;
  _sending = true;
  _toast(`Mengirim ${file.name}...`, 'info');
  try {
    const fd = new FormData();
    fd.append('chat_id', String(_activeChat.id));
    fd.append('file', file);
    const captionInput = _rootEl?.querySelector('#tgchat-composer-input');
    const caption = (captionInput?.value || '').trim();
    if (caption) fd.append('caption', caption);
    if (_replyTo) fd.append('reply_to_id', String(_replyTo.id));
    if (_activeChat.is_ows_group && _isForum && _activeTopicId) {
      fd.append('topic_id', String(_activeTopicId));
    }

    const res = await _api('/messages/send-file', { method: 'POST', body: fd });
    if (captionInput && caption) {
      captionInput.value = '';
      captionInput.style.height = 'auto';
    }
    _replyTo = null;
    _renderReplyBanner();
    if (res.message && !_messages.some(m => m.id === res.message.id)) {
      _messages.push(res.message);
      _renderMessagesOnly(true);
    }
    _toast('Lampiran terkirim.', 'success');
  } catch (err) {
    _toast(err.message, 'error');
  } finally {
    _sending = false;
  }
}

async function _saveMediaToDrive(chatId, msgId, btnEl) {
  const prev = btnEl.textContent;
  btnEl.disabled = true;
  btnEl.textContent = 'Menyimpan...';
  try {
    await _api('/save-to-tgdrive', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: String(chatId), msg_id: Number(msgId), folder_id: 'me' }),
    });
    btnEl.textContent = 'Tersimpan';
    _toast('Lampiran disimpan ke Telegram Drive (Saved Messages).', 'success');
  } catch (err) {
    btnEl.disabled = false;
    btnEl.textContent = prev;
    _toast(err.message, 'error');
  }
}

async function _ensureMembersCached() {
  if (_members.length || _mentionLoading) return _members;
  _mentionLoading = true;
  try {
    const data = await _api('/community/members');
    if (data.configured && Array.isArray(data.members)) {
      _members = data.members;
    }
  } catch {
  } finally {
    _mentionLoading = false;
  }
  return _members;
}

function _hideMentionMenu() {
  const menu = _rootEl?.querySelector('#tgchat-mention-menu');
  if (menu) {
    menu.hidden = true;
    menu.innerHTML = '';
  }
  _mentionItems = [];
  _mentionStart = -1;
  _mentionIndex = 0;
}

function _renderMentionMenu() {
  const menu = _rootEl?.querySelector('#tgchat-mention-menu');
  if (!menu) return;
  if (!_mentionItems.length) {
    menu.hidden = true;
    menu.innerHTML = '';
    return;
  }
  menu.hidden = false;
  menu.innerHTML = _mentionItems.map((m, idx) => {
    const handle = m.username ? `@${m.username}` : 'tanpa username';
    return `
      <button type="button" class="tgchat-mention-item ${idx === _mentionIndex ? 'active' : ''}" data-mention-idx="${idx}" role="option" aria-selected="${String(idx === _mentionIndex)}">
        <span>${_esc(m.name)}</span>
        <span class="tgchat-mention-handle">${_esc(handle)}</span>
      </button>`;
  }).join('');
  menu.querySelectorAll('.tgchat-mention-item').forEach(btn => {
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      _applyMentionSelection(Number(btn.dataset.mentionIdx));
    });
  });
}

function _applyMentionSelection(idx) {
  const member = _mentionItems[idx];
  const composer = _rootEl?.querySelector('#tgchat-composer-input');
  if (!member || !composer || _mentionStart < 0) {
    _hideMentionMenu();
    return;
  }
  const token = member.username ? `@${member.username} ` : `${member.name} `;
  const val = composer.value;
  const caret = composer.selectionStart ?? val.length;
  composer.value = val.slice(0, _mentionStart) + token + val.slice(caret);
  const nextPos = _mentionStart + token.length;
  composer.setSelectionRange(nextPos, nextPos);
  composer.focus();
  composer.style.height = 'auto';
  composer.style.height = `${Math.min(140, composer.scrollHeight)}px`;
  _hideMentionMenu();
}

async function _updateMentionAutocomplete(composer) {
  if (!composer) return;
  const caret = composer.selectionStart ?? composer.value.length;
  const before = composer.value.slice(0, caret);
  const match = before.match(/(?:^|[\s(])@([A-Za-z0-9_]*)$/);
  if (!match) {
    _hideMentionMenu();
    return;
  }
  const query = match[1].toLowerCase();
  _mentionStart = before.length - query.length - 1;
  const list = await _ensureMembersCached();
  _mentionItems = list
    .filter(m => !m.is_self)
    .filter(m => !query || m.name.toLowerCase().includes(query) || (m.username || '').toLowerCase().includes(query))
    .slice(0, 8);
  _mentionIndex = 0;
  _renderMentionMenu();
}

function _renderReplyBanner() {
  const banner = _rootEl?.querySelector('#tgchat-reply-banner');
  if (!banner) return;
  if (!_replyTo) {
    banner.hidden = true;
    banner.innerHTML = '';
    return;
  }
  banner.hidden = false;
  banner.innerHTML = `
    <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
      Membalas <strong>${_esc(_replyTo.sender_name || 'pesan')}</strong>: ${_esc(_replyTo.preview)}
    </span>
    <button type="button" class="tgdrive-btn sm" id="tgchat-cancel-reply" aria-label="Batal balas">Batal</button>
  `;
  banner.querySelector('#tgchat-cancel-reply')?.addEventListener('click', () => {
    _replyTo = null;
    _renderReplyBanner();
  });
}

function _renderMessagesOnly(scrollToBottom = false) {
  const box = _rootEl?.querySelector('#tgchat-messages');
  if (!box) return;

  if (_loadingMessages && !_messages.length) {
    box.innerHTML = `<div class="tgdrive-loading"><div class="tgdrive-spinner"></div><span>Memuat riwayat pesan...</span></div>`;
    return;
  }

  if (_messagesError) {
    box.innerHTML = `
      <div class="tgdrive-empty">
        <div class="tgchat-inline-error">${_esc(_messagesError)}</div>
        <button type="button" class="tgdrive-btn sm" id="tgchat-retry-msgs">Coba Lagi</button>
      </div>`;
    box.querySelector('#tgchat-retry-msgs')?.addEventListener('click', () => _loadMessages(true));
    return;
  }

  if (!_messages.length) {
    box.innerHTML = `<div class="tgdrive-empty"><p style="margin:0;">Belum ada pesan di percakapan ini. Tulis pesan pertama di bawah.</p></div>`;
    return;
  }

  let html = '';
  if (_hasMore) {
    html += `<div style="display:flex;justify-content:center;"><button type="button" class="tgdrive-btn sm" id="tgchat-load-older">Muat pesan sebelumnya</button></div>`;
  }

  let lastDay = '';
  const isGroup = _activeChat && (_activeChat.type === 'group' || _activeChat.type === 'channel');
  for (const m of _messages) {
    const day = _formatDayLabel(m.date);
    if (day && day !== lastDay) {
      html += `<div class="tgchat-date-sep">${_esc(day)}</div>`;
      lastDay = day;
    }
    const dlUrl = `/api/tgchat/media/${encodeURIComponent(m.chat_id)}/${m.id}`;
    const mediaHtml = m.media ? (
      m.media.category === 'image'
        ? `<a href="${dlUrl}?inline=1" target="_blank" rel="noopener noreferrer" aria-label="Buka gambar ${_esc(m.media.name)}">
             <img class="tgchat-media-img" src="${dlUrl}?inline=1" alt="${_esc(m.media.name)}" width="320" height="200" loading="lazy" />
           </a>
           <div class="tgchat-attachment">
             <span class="tgchat-attachment-name">${_esc(m.media.name)}</span>
             <span class="tgchat-attachment-actions">
               <a class="tgdrive-btn sm" href="${dlUrl}?download=1" download="${_esc(m.media.name)}">Unduh</a>
               <button type="button" class="tgdrive-btn sm" data-save-drive="${m.id}">Simpan ke Drive</button>
             </span>
           </div>`
        : `<div class="tgchat-attachment">
             <span class="tgchat-attachment-name">${_esc(m.media.name)}${m.media.size ? ` (${_esc(_formatBytes(m.media.size))})` : ''}</span>
             <span class="tgchat-attachment-actions">
               <a class="tgdrive-btn sm" href="${dlUrl}?download=1" download="${_esc(m.media.name)}">Unduh</a>
               <button type="button" class="tgdrive-btn sm" data-save-drive="${m.id}">Simpan ke Drive</button>
             </span>
           </div>`
    ) : '';

    html += `
      <div class="tgchat-msg ${m.out ? 'out' : 'in'}" data-msg-id="${m.id}">
        <div class="tgchat-bubble">
          ${!m.out && isGroup && m.sender_name ? `<div class="tgchat-sender">${_esc(m.sender_name)}</div>` : ''}
          ${m.reply_to_id ? `<div class="tgchat-reply-ref">${_esc(m.reply_preview || 'Membalas pesan')}</div>` : ''}
          ${mediaHtml}
          ${m.text ? `<div class="tgchat-text">${_formatMessageHtml(m.text)}</div>` : ''}
          <div class="tgchat-msg-foot">
            <button type="button" class="tgchat-msg-action" data-reply-id="${m.id}" aria-label="Balas pesan">Balas</button>
            <span>${_esc(_formatTime(m.date))}${m.edited ? ' · diedit' : ''}</span>
          </div>
        </div>
      </div>
    `;
  }

  box.innerHTML = html;
  box.querySelector('#tgchat-load-older')?.addEventListener('click', () => _loadMessages(false));

  box.querySelectorAll('[data-reply-id]').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = _messages.find(item => String(item.id) === btn.dataset.replyId);
      if (!target) return;
      _replyTo = {
        id: target.id,
        sender_name: target.out ? 'Anda' : (target.sender_name || ''),
        preview: (target.text || target.media?.name || 'Lampiran').slice(0, 80),
      };
      _renderReplyBanner();
      _rootEl?.querySelector('#tgchat-composer-input')?.focus();
    });
  });

  box.querySelectorAll('[data-save-drive]').forEach(btn => {
    btn.addEventListener('click', () => {
      _saveMediaToDrive(_activeChat.id, btn.dataset.saveDrive, btn);
    });
  });

  if (scrollToBottom) {
    box.scrollTop = box.scrollHeight;
  }
}

function _updateMembersDrawer() {
  const drawer = _rootEl?.querySelector('#tgchat-members-drawer');
  const toggleBtn = _rootEl?.querySelector('#tgchat-toggle-members');
  if (drawer) drawer.hidden = !_membersOpen;
  if (toggleBtn) toggleBtn.setAttribute('aria-expanded', String(_membersOpen));
}

function _renderMainOnly() {
  const mainEl = _rootEl?.querySelector('#tgchat-main');
  if (!mainEl) return;

  const displayTitle = _activeChat ? _activeChat.title : (_status?.ows_group_title || DEFAULT_OWS_GROUP_TITLE);
  const isJoined = Boolean(_owsGroup);
  const isViewingDm = Boolean(_activeChat && !_activeChat.is_ows_group);

  mainEl.innerHTML = `
    <div class="tgchat-thread-head">
      <div class="tgchat-thread-identity">
        ${isViewingDm ? `<button type="button" class="tgdrive-btn sm" id="tgchat-back-group-btn" aria-label="Kembali ke ${DEFAULT_OWS_GROUP_TITLE}">Kembali</button>` : ''}
        <span class="tgchat-avatar ${isViewingDm ? '' : 'group'}" aria-hidden="true">${
          isViewingDm
            ? _esc(_initials(displayTitle))
            : `<img class="tgchat-avatar-img" src="/static/icons/icon-192.png" alt="${_esc(displayTitle)}" width="38" height="38" />`
        }</span>
        <h3 class="tgchat-thread-title">${_esc(displayTitle)}</h3>
        <span id="tgchat-thread-topic-label" style="font-size:13px;color:var(--tgc-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;"></span>
        ${!isJoined && !_loadingGroup ? `<button type="button" class="tgdrive-btn sm tgchat-btn-primary" id="tgchat-join-btn">Gabung</button>` : ''}
      </div>
      <div class="tgchat-thread-actions">
        ${isJoined ? `<button type="button" class="tgdrive-btn sm" id="tgchat-refresh-msgs" aria-label="Muat ulang pesan">Muat Ulang</button>` : ''}
        ${isJoined ? `<button type="button" class="tgdrive-btn sm" id="tgchat-toggle-members" aria-expanded="${String(_membersOpen)}" aria-controls="tgchat-members-drawer">Anggota</button>` : ''}
      </div>
    </div>
    <div class="tgchat-topic-bar" id="tgchat-topic-bar" role="toolbar" aria-label="Daftar topic grup" hidden></div>

    ${_loadingGroup && !_activeChat ? `
      <div class="tgdrive-loading"><div class="tgdrive-spinner"></div><span>Membuka grup ${_esc(displayTitle)}...</span></div>
    ` : _groupError && !_activeChat ? `
      <div class="tgdrive-empty">
        <div class="tgchat-inline-error">${_esc(_groupError)}</div>
        <button type="button" class="tgdrive-btn sm" id="tgchat-retry-group">Coba Lagi</button>
      </div>
    ` : !_activeChat ? `
      <div class="tgdrive-empty">
        <p style="margin:0;font-size:13.5px;">Klik <strong>Gabung</strong> di sebelah nama grup untuk masuk ke obrolan ${_esc(displayTitle)}.</p>
      </div>
    ` : `
      <div class="tgchat-messages" id="tgchat-messages" role="log" aria-live="polite" aria-label="Pesan percakapan"></div>

      <div class="tgchat-composer-wrap">
        <div class="tgchat-mention-menu" id="tgchat-mention-menu" role="listbox" aria-label="Tag anggota" hidden></div>
        <div class="tgchat-reply-banner" id="tgchat-reply-banner" hidden></div>
        <div class="tgchat-composer">
          <input type="file" id="tgchat-file-input" style="display:none;" />
          <button type="button" class="tgdrive-btn" id="tgchat-attach-btn" title="Kirim lampiran" aria-label="Kirim lampiran">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>
          </button>
          <label for="tgchat-composer-input" class="sr-only">Tulis pesan</label>
          <textarea id="tgchat-composer-input" class="tgchat-input" rows="1" placeholder="Tulis pesan... (ketik @ untuk tag anggota)"></textarea>
          <button type="button" class="tgdrive-btn tgchat-btn-primary" id="tgchat-send-btn">Kirim</button>
        </div>
      </div>
    `}
  `;

  mainEl.querySelector('#tgchat-join-btn')?.addEventListener('click', _joinOwsGroupAndEnter);
  mainEl.querySelector('#tgchat-retry-group')?.addEventListener('click', _loadOwsGroup);
  mainEl.querySelector('#tgchat-back-group-btn')?.addEventListener('click', () => {
    if (_owsGroup) _selectChat(_owsGroup);
  });
  mainEl.querySelector('#tgchat-refresh-msgs')?.addEventListener('click', async () => {
    if (_activeChat && _activeChat.is_ows_group) {
      await _loadTopics(_activeChat.id, _activeTopicId);
      _renderTopicBarOnly();
    }
    await _loadMessages(true);
  });
  mainEl.querySelector('#tgchat-toggle-members')?.addEventListener('click', () => {
    _membersOpen = !_membersOpen;
    _updateMembersDrawer();
    if (_membersOpen) _loadMembers();
  });

  if (!_activeChat) return;

  const fileInput = mainEl.querySelector('#tgchat-file-input');
  mainEl.querySelector('#tgchat-attach-btn')?.addEventListener('click', () => fileInput?.click());
  fileInput?.addEventListener('change', () => {
    const f = fileInput.files?.[0];
    if (f) _sendFileAttachment(f);
    fileInput.value = '';
  });

  const composer = mainEl.querySelector('#tgchat-composer-input');
  composer?.addEventListener('input', () => {
    composer.style.height = 'auto';
    composer.style.height = `${Math.min(140, composer.scrollHeight)}px`;
    _updateMentionAutocomplete(composer);
  });
  composer?.addEventListener('blur', () => {
    setTimeout(_hideMentionMenu, 120);
  });
  composer?.addEventListener('keydown', (e) => {
    if (_mentionItems.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        _mentionIndex = (_mentionIndex + 1) % _mentionItems.length;
        _renderMentionMenu();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        _mentionIndex = (_mentionIndex - 1 + _mentionItems.length) % _mentionItems.length;
        _renderMentionMenu();
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        _applyMentionSelection(_mentionIndex);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        _hideMentionMenu();
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      _sendTextMessage();
    }
  });
  mainEl.querySelector('#tgchat-send-btn')?.addEventListener('click', () => {
    _hideMentionMenu();
    _sendTextMessage();
  });

  _renderTopicBarOnly();
  _updateComposerPlaceholder();
  _renderReplyBanner();
  _renderMessagesOnly(true);
}

function _renderShell() {
  if (!_rootEl) return;
  _rootEl.innerHTML = `
    <div class="tgchat-shell" id="tgchat-shell">
      <section class="tgchat-main" id="tgchat-main" aria-label="Ruang pesan ${DEFAULT_OWS_GROUP_TITLE}"></section>

      <aside class="tgchat-members-drawer" id="tgchat-members-drawer" aria-label="Anggota grup ${DEFAULT_OWS_GROUP_TITLE}" ${_membersOpen ? '' : 'hidden'}>
        <div class="tgchat-members-head">
          <span>Anggota</span>
          <button type="button" class="tgdrive-btn sm" id="tgchat-close-members" aria-label="Tutup panel anggota">Tutup</button>
        </div>
        <div class="tgchat-members-list" id="tgchat-members-list"></div>
      </aside>
    </div>
  `;

  _rootEl.querySelector('#tgchat-close-members')?.addEventListener('click', () => {
    _membersOpen = false;
    _updateMembersDrawer();
  });

  _renderMainOnly();
  if (_membersOpen) _loadMembers();
}

export async function mount(rootEl, statusFromHub = null, opts = {}) {
  _rootEl = rootEl;
  _mounted = true;
  _status = statusFromHub ? { ...statusFromHub } : null;
  _onUnreadChange = typeof opts.onUnreadChange === 'function' ? opts.onUnreadChange : null;

  if (!_keyHandler) {
    _keyHandler = (e) => {
      if (e.key !== 'Escape') return;
      const topicModal = document.getElementById('tgchat-topic-modal');
      if (topicModal) {
        topicModal.remove();
        return;
      }
      if (_membersOpen && _mounted) {
        _membersOpen = false;
        _updateMembersDrawer();
      }
    };
    document.addEventListener('keydown', _keyHandler);
  }

  _rootEl.innerHTML = `<div class="tgdrive-loading"><div class="tgdrive-spinner"></div><span>Menghubungkan Telegram Chat...</span></div>`;
  try {
    const st = await _api('/status');
    _status = st;
    if (st && st.ows_group_id) _bgGroupId = String(st.ows_group_id);
    updateTopbarBadge(st.unread_total || 0);
  } catch (err) {
    _rootEl.innerHTML = `<div class="tgdrive-empty"><div class="tgchat-inline-error">${_esc(err.message)}</div><button type="button" class="tgdrive-btn sm" id="tgchat-retry-init">Coba Lagi</button></div>`;
    _rootEl.querySelector('#tgchat-retry-init')?.addEventListener('click', () => mount(_rootEl, statusFromHub, opts));
    return;
  }

  _renderShell();
  if (_status?.authorized) {
    _connectStream();
    _ensureBgPolling();
  }
  await _loadOwsGroup();
}

export function unmount() {
  _mounted = false;
  if (_keyHandler) {
    document.removeEventListener('keydown', _keyHandler);
    _keyHandler = null;
  }
  _rootEl = null;
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', startBackgroundMonitor, { once: true });
} else {
  startBackgroundMonitor();
}

const tgchatModule = { mount, unmount, refreshUnreadBadge, updateTopbarBadge, startBackgroundMonitor };
window.tgchatModule = tgchatModule;
export default tgchatModule;
