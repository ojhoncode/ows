// ============================================
// GetContact Tool — Number & Tags Lookup
// Ported from xdreizein666/getcontact-cli
// ============================================

import * as Modals from './modalManager.js';
import { makeWindowDraggable } from './windowDrag.js';

if (!document.querySelector('link[href^="/static/css/getcontact.css"]')) {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '/static/css/getcontact.css?v=7';
  document.head.appendChild(link);
}

let _open = false;
let _initializing = false;
let _initialized = false;
let _loading = false;
let _showSettings = false;
let _quotaLoading = false;
let _status = { active: null, accounts: [], hasCliStore: false };
let _quota = null;
let _lastResult = null;
let _lastError = null;
let _showTags = false;
let _tagsLoading = false;
let _tagsFetchedPhone = null;
let _captcha = null; // { image, message, lastQuery }
let _vfkSession = null; // { sessionKey, phone, deeplink, verificationCode }
let _waStarting = false;
let _waStepText = '';
let _history = [];

function _esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function _api(path, opts = {}) {
  const res = await fetch(`/api/getcontact${path}`, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  let data = {};
  try {
    data = await res.json();
  } catch (_) {}
  if (!res.ok) {
    const err = new Error(data.detail || data.message || `HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function _buildModal() {
  const modal = document.createElement('div');
  modal.id = 'getcontact-modal';
  modal.className = 'modal hidden';
  modal.innerHTML = `
    <div class="modal-content getcontact-modal-content" role="dialog" aria-label="GetContact Lookup">
      <div class="modal-header gtc-header">
        <div class="gtc-title-group">
          <h4 class="gtc-title">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/><circle cx="17" cy="6" r="3"/></svg>
            GetContact
          </h4>
        </div>
        <div class="gtc-header-actions">
          <button type="button" class="gtc-icon-btn gtc-header-btn" id="gtc-settings-btn" title="Kelola Akun">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
          </button>
          <button type="button" class="close-btn" id="close-getcontact-modal" title="Tutup" aria-label="Tutup"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
        </div>
      </div>

      <form class="gtc-search-bar" id="gtc-search-form">
        <input type="text" id="gtc-phone-input" class="gtc-phone-input" placeholder="0812... atau +62812..." autocomplete="off" />
        <select id="gtc-mode-select" class="gtc-mode-select" aria-label="Mode pencarian">
          <option value="profile">Profil</option>
          <option value="tags">Tags</option>
          <option value="both">Semua</option>
        </select>
        <button type="submit" id="gtc-lookup-btn" class="gtc-primary-btn">Cek</button>
      </form>

      <div class="gtc-body" id="gtc-body"></div>

      <svg class="gtc-resize-grip" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3">
        <line x1="4" y1="11" x2="11" y2="4" />
        <line x1="8" y1="11" x2="11" y2="8" />
      </svg>
    </div>
  `;

  document.body.appendChild(modal);

  const content = modal.querySelector('.getcontact-modal-content');
  const header = modal.querySelector('.gtc-header');

  makeWindowDraggable(modal, {
    content,
    header,
    minWidth: 340,
    minHeight: 360,
    enableResize: true,
    resizeStorageKey: 'winsize-getcontact-modal',
  });

  modal.querySelector('#close-getcontact-modal').addEventListener('click', closePanel);
  modal.querySelector('#gtc-settings-btn').addEventListener('click', () => {
    _showSettings = !_showSettings;
    _render();
    if (_showSettings && _status.active && (!_quota || _quota.account !== _status.active)) {
      _refreshQuota();
    }
  });

  modal.querySelector('#gtc-search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const phone = modal.querySelector('#gtc-phone-input').value.trim();
    const mode = modal.querySelector('#gtc-mode-select').value;
    _runLookup(phone, mode);
  });

  modal.addEventListener('click', (e) => {
    if (e.target === modal) closePanel();
  });

  return modal;
}

async function _loadInitialState() {
  if (!_initialized) {
    _initializing = true;
    _render();
  }
  try {
    const [status, hist] = await Promise.all([_api('/status'), _api('/history')]);
    _status = status;
    _history = hist.items || [];
    _initialized = true;
    if (!_status.active && (!_status.accounts || _status.accounts.length === 0)) {
      _showSettings = true;
    }
  } catch (err) {
    _lastError = err.message;
  } finally {
    _initializing = false;
  }
  _render();
}

async function _refreshQuota() {
  if (!_status.active) {
    _showSettings = true;
    _render();
    return;
  }
  _quotaLoading = true;
  _render();
  try {
    _quota = await _api('/quota');
    _lastError = null;
  } catch (err) {
    if (err.status === 403) {
      _quotaLoading = false;
      await _openCaptchaChallenge(null, err.message);
      return;
    }
    _lastError = err.message;
  } finally {
    _quotaLoading = false;
  }
  _render();
}

async function _openCaptchaChallenge(lastQuery, message) {
  try {
    const res = await _api('/captcha/refresh', {
      method: 'POST',
      body: JSON.stringify({ account: _status.active }),
    });
    if (res.image) {
      _captcha = { image: res.image, message: message || 'Verifikasi captcha diperlukan.', lastQuery };
    } else {
      _captcha = null;
      _lastError = message || 'Akses ditolak oleh GetContact (HTTP 403), tidak ada captcha yang tersedia.';
    }
  } catch (err) {
    _captcha = null;
    _lastError = message ? `${message} (${err.message})` : err.message;
  }
  _render();
}

async function _runLookup(phone, mode) {
  if (!phone) return;
  if (!_status.active) {
    _showSettings = true;
    _lastError = 'Tambahkan atau aktifkan akun GetContact terlebih dahulu.';
    _render();
    return;
  }

  _loading = true;
  _lastError = null;
  _captcha = null;
  _render();

  try {
    const res = await _api('/lookup', {
      method: 'POST',
      body: JSON.stringify({ phone, mode }),
    });
    if (res.captchaRequired && res.captchaImage) {
      _captcha = {
        image: res.captchaImage,
        message: res.message || 'Akun terblokir sementara (403). Masukkan kode captcha.',
        lastQuery: { phone, mode },
      };
    } else if (res.captchaRequired) {
      _lastError = res.message || 'Akses ditolak oleh GetContact (HTTP 403), tidak ada gambar captcha yang tersedia.';
    } else {
      _lastResult = res;
      const fetchedTags = Array.isArray(res.tags) ? res.tags : [];
      _tagsFetchedPhone = (mode === 'tags' || mode === 'both') ? res.phone : null;
      _showTags = mode === 'tags' || mode === 'both' || fetchedTags.length > 0;
      _showSettings = false;
      const hist = await _api('/history');
      _history = hist.items || [];
    }
  } catch (err) {
    _lastError = err.message;
  } finally {
    _loading = false;
    _render();
  }
}

function _syncHeaderState() {
  const settingsBtn = document.getElementById('gtc-settings-btn');
  if (settingsBtn) settingsBtn.classList.toggle('active', _showSettings);
}

function _renderQuotaSummary() {
  if (!_status.active) return '';
  const hasQuota = _quota && _quota.account === _status.active;
  const searchVal = hasQuota
    ? `${_quota.search?.remaining ?? '?'} / ${_quota.search?.limit ?? '?'}`
    : _quotaLoading
      ? '...'
      : '—';
  const tagsVal = hasQuota
    ? `${_quota.numberDetail?.remaining ?? '?'} / ${_quota.numberDetail?.limit ?? '?'}`
    : _quotaLoading
      ? '...'
      : '—';
  return `
    <div class="gtc-quota-box">
      <div class="gtc-quota-head">
        <span>Kuota Akun: <strong>${_esc(_status.active)}</strong></span>
        <button type="button" class="gtc-ghost-btn" id="gtc-refresh-quota-btn" ${_quotaLoading ? 'disabled' : ''}>${_quotaLoading ? 'Memuat...' : 'Cek Kuota'}</button>
      </div>
      <div class="gtc-quota-grid">
        <div class="gtc-quota-stat">
          <div class="gtc-quota-label">Profil (Search)</div>
          <div class="gtc-quota-val">${_esc(searchVal)}</div>
        </div>
        <div class="gtc-quota-stat">
          <div class="gtc-quota-label">Tags (Detail)</div>
          <div class="gtc-quota-val">${_esc(tagsVal)}</div>
        </div>
      </div>
      ${hasQuota && _quota.renewDate ? `<div class="gtc-quota-renew">Reset kuota: ${_esc(_quota.renewDate)}</div>` : ''}
    </div>`;
}

function _renderSettingsCard() {
  const accounts = _status.accounts || [];
  const accountItemsHtml = accounts.length
    ? `<div class="gtc-accounts-list">
        ${accounts
          .map(
            (a) => `
          <div class="gtc-account-item ${a.active ? 'is-active' : ''}">
            <div class="gtc-account-meta">
              <div class="gtc-account-name">${_esc(a.name)} ${a.active ? '(Aktif)' : ''}</div>
              <div class="gtc-account-sub">${_esc(a.phoneNumber || '-')}</div>
            </div>
            ${
              a.active
                ? ''
                : `<button type="button" class="gtc-ghost-btn" data-use-acct="${_esc(a.name)}">Pakai</button>`
            }
            <button type="button" class="gtc-icon-btn" title="Hapus akun" data-del-acct="${_esc(a.name)}">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/></svg>
            </button>
          </div>`
          )
          .join('')}
      </div>`
    : '';

  const cliImportBtn = _status.hasCliStore
    ? `<button type="button" class="gtc-ghost-btn" id="gtc-import-cli-btn">Import CLI</button>`
    : '';

  const waHtml = `
    <div class="gtc-form-grid">
      <div class="gtc-form-row">
        <input type="text" id="gtc-wa-phone" class="gtc-field" placeholder="Nomor WA (0812...)" value="${_esc(_vfkSession?.phone || '')}" />
        <input type="text" id="gtc-wa-name" class="gtc-field" placeholder="Label akun (opsional)" />
      </div>
      <button type="button" class="gtc-primary-btn" id="gtc-wa-start-btn" style="width:100%" ${_waStarting ? 'disabled' : ''}>${_waStarting ? _esc(_waStepText || 'Menghubungkan...') : 'Mulai Verifikasi WhatsApp'}</button>
      ${
        _vfkSession
          ? `<div class="gtc-vfk-box">
              <div><strong>Bukan pesan WA masuk:</strong> kirim pesan verifikasi berikut <strong>dari nomor WA Anda</strong> ke bot VerifyKit, tunggu centang dua (✓✓), lalu klik konfirmasi.</div>
              <div class="gtc-vfk-row">
                ${_vfkSession.qrDataUri ? `<img src="${_vfkSession.qrDataUri}" alt="QR WhatsApp VerifyKit" class="gtc-vfk-qr" title="Scan dengan kamera HP untuk langsung membuka chat WA" />` : ''}
                <div class="gtc-vfk-meta">
                  ${_vfkSession.targetPhone ? `<div class="gtc-vfk-line">Tujuan WA: <code>${_esc(_vfkSession.targetPhone)}</code></div>` : ''}
                  ${_vfkSession.verificationCode ? `<div class="gtc-vfk-code">${_esc(_vfkSession.verificationCode)}</div>` : ''}
                  ${_vfkSession.messageText ? `<div class="gtc-vfk-msg">${_esc(_vfkSession.messageText)}</div>` : ''}
                </div>
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <a class="gtc-ghost-btn" href="${_esc(_vfkSession.webLink || _vfkSession.deeplink)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none">Buka WhatsApp</a>
                <button type="button" class="gtc-ghost-btn" id="gtc-wa-copy-msg">Salin Pesan</button>
                <button type="button" class="gtc-primary-btn" id="gtc-wa-verify-btn">Saya Sudah Kirim WA</button>
              </div>
            </div>`
          : ''
      }
    </div>`;

  return `
    <div class="gtc-card">
      <div class="gtc-section-head">
        <span class="gtc-section-title">Kelola Akun</span>
        <div style="display:flex;gap:6px;align-items:center;">
          ${cliImportBtn}
        </div>
      </div>
      ${_renderQuotaSummary()}
      ${waHtml}
      ${accountItemsHtml}
    </div>`;
}

function _renderCaptchaCard() {
  if (!_captcha || !_captcha.image) return '';
  const imgSrc = `data:image/jpeg;base64,${_captcha.image}`;
  return `
    <div class="gtc-card">
      <div class="gtc-section-head">
        <span class="gtc-section-title">Verifikasi Captcha (403)</span>
        <button type="button" class="gtc-ghost-btn" id="gtc-cap-refresh">Muat Ulang</button>
      </div>
      <div class="gtc-banner is-warn" style="margin-bottom:8px;">${_esc(_captcha.message)}</div>
      <form class="gtc-captcha-row" id="gtc-cap-form">
        <img src="${imgSrc}" alt="Captcha" class="gtc-captcha-img" />
        <input type="text" id="gtc-cap-input" class="gtc-field" style="flex:1;min-width:110px;" placeholder="Masukkan kode..." autocomplete="off" required />
        <button type="submit" class="gtc-primary-btn">Verifikasi</button>
      </form>
    </div>`;
}

function _mergeTagsResult(prev, next) {
  const prevProf = prev?.profile || {};
  const nextProf = next?.profile || {};
  const tags = Array.isArray(next?.tags) ? next.tags : [];
  const mergedTagCount = Math.max(
    Number(prevProf.tagCount || 0),
    Number(nextProf.tagCount || 0),
    tags.length
  );
  return {
    ...prev,
    phone: next?.phone || prev?.phone,
    mode: prev?.mode === 'profile' ? 'both' : (next?.mode || prev?.mode),
    profile: {
      ...nextProf,
      ...prevProf,
      displayName: prevProf.displayName || nextProf.displayName || '',
      name: prevProf.name || nextProf.name || '',
      surname: prevProf.surname || nextProf.surname || '',
      displayNumber: prevProf.displayNumber || nextProf.displayNumber || prev?.phone || '',
      profileImage: prevProf.profileImage || nextProf.profileImage || '',
      email: prevProf.email || nextProf.email || '',
      country: prevProf.country || nextProf.country || '',
      tagCount: mergedTagCount,
    },
    tags,
    spamInfo: (next?.spamInfo && Object.keys(next.spamInfo).length) ? next.spamInfo : (prev?.spamInfo || {}),
    warning: next?.warning || '',
    checkedAt: next?.checkedAt || prev?.checkedAt,
  };
}

function _scrollTagsPanelIntoView() {
  requestAnimationFrame(() => {
    const panel = document.getElementById('gtc-tags-panel');
    if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
}

async function _toggleOrFetchTags() {
  if (!_lastResult || _tagsLoading) return;
  const currentTags = Array.isArray(_lastResult.tags) ? _lastResult.tags : [];
  const alreadyFetched = _tagsFetchedPhone === _lastResult.phone;

  if (currentTags.length > 0 || alreadyFetched) {
    _showTags = !_showTags;
    _render();
    if (_showTags) _scrollTagsPanelIntoView();
    return;
  }

  if (!_status.active) {
    _showSettings = true;
    _lastError = 'Tambahkan atau aktifkan akun GetContact terlebih dahulu.';
    _render();
    return;
  }

  const targetPhone = _lastResult.phone;
  _tagsLoading = true;
  _lastError = null;
  _captcha = null;
  _render();

  try {
    const res = await _api('/lookup', {
      method: 'POST',
      body: JSON.stringify({ phone: targetPhone, mode: 'tags' }),
    });
    if (res.captchaRequired && res.captchaImage) {
      _captcha = {
        image: res.captchaImage,
        message: res.message || 'Akun terblokir sementara (403). Masukkan kode captcha.',
        lastQuery: { phone: targetPhone, mode: 'tags', mergeIntoCurrent: true },
      };
    } else if (res.captchaRequired) {
      _lastError = res.message || 'Akses daftar Tags ditolak oleh GetContact (HTTP 403), tidak ada gambar captcha yang tersedia.';
    } else {
      _lastResult = _mergeTagsResult(_lastResult, res);
      _tagsFetchedPhone = _lastResult.phone;
      _showTags = true;
      const hist = await _api('/history');
      _history = hist.items || [];
      _scrollTagsPanelIntoView();
    }
  } catch (err) {
    _lastError = err.message;
  } finally {
    _tagsLoading = false;
    _render();
  }
}

function _renderResultCard() {
  if (!_lastResult) return '';
  const prof = _lastResult.profile || {};
  const tags = _lastResult.tags || [];
  const spam = _lastResult.spamInfo || {};
  const isSpam = Boolean(spam.degree && spam.degree !== 'none') || Boolean(spam.reportCount > 0);
  const title = prof.displayName || [prof.name, prof.surname].filter(Boolean).join(' ') || prof.displayNumber || _lastResult.phone;
  const initial = (title || '?').replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase() || '?';
  const tagTotal = Math.max(Number(prof.tagCount ?? 0), tags.length);
  const tagsBtnLabel = _tagsLoading
    ? 'Memuat...'
    : _showTags
      ? 'Tutup Tag'
      : tagTotal > 0
        ? `Tag (${tagTotal})`
        : 'Tag';

  const avatarInner = prof.profileImage
    ? `<img src="${_esc(prof.profileImage)}" alt="" />`
    : _esc(initial);

  const profileCard = `
    <div class="gtc-card">
      <div class="gtc-section-head">
        <span class="gtc-section-title">Profil Nomor</span>
        <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;justify-content:flex-end;">
          ${isSpam ? `<span class="gtc-spam-badge">Spam${spam.reportCount ? ` (${spam.reportCount})` : ''}</span>` : ''}
          <button
            type="button"
            class="gtc-tags-btn ${_showTags ? 'active' : ''}"
            id="gtc-toggle-tags-btn"
            aria-expanded="${_showTags ? 'true' : 'false'}"
            aria-controls="gtc-tags-panel"
            ${_tagsLoading ? 'disabled' : ''}
            title="${_showTags ? 'Sembunyikan daftar tag' : 'Tampilkan semua tag'}"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82Z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>
            ${_esc(tagsBtnLabel)}
          </button>
          <button type="button" class="gtc-ghost-btn" id="gtc-copy-result">Salin</button>
        </div>
      </div>
      <div class="gtc-profile-top">
        <div class="gtc-avatar">${avatarInner}</div>
        <div style="min-width:0;flex:1;">
          <div class="gtc-profile-name">${_esc(title || '-')}</div>
          <div class="gtc-profile-sub">${_esc(prof.displayNumber || _lastResult.phone)}</div>
        </div>
      </div>
      <div class="gtc-meta-list">
        <span>Tags: <strong>${_esc(prof.tagCount ?? tags.length)}</strong></span>
        ${prof.country ? `<span>Negara: <strong>${_esc(prof.country)}</strong></span>` : ''}
        ${prof.email ? `<span>Email: <strong>${_esc(prof.email)}</strong></span>` : ''}
      </div>
      ${_lastResult.warning ? `<div class="gtc-banner is-warn" style="margin-top:8px;">${_esc(_lastResult.warning)}</div>` : ''}
    </div>`;

  const partialNote =
    tags.length > 0 && Number(prof.tagCount || 0) > tags.length
      ? `<div class="gtc-tags-note">Menampilkan ${_esc(tags.length)} dari ${_esc(prof.tagCount)} tag (batas respons GetContact).</div>`
      : '';

  const tagsCard = _showTags
    ? `<div class="gtc-card" id="gtc-tags-panel">
        <div class="gtc-section-head">
          <span class="gtc-section-title">Daftar Tags (${tags.length})</span>
          ${tags.length > 0 ? `<button type="button" class="gtc-ghost-btn" id="gtc-copy-tags-btn">Salin Tags</button>` : ''}
        </div>
        ${
          tags.length > 0
            ? `<div class="gtc-tags-wrap">
                ${tags
                  .map(
                    (t) =>
                      `<span class="gtc-tag-chip">${_esc(t.tag)}${
                        t.count && t.count > 1 ? `<span class="gtc-tag-count">×${_esc(t.count)}</span>` : ''
                      }</span>`
                  )
                  .join('')}
              </div>${partialNote}`
            : `<div class="gtc-tags-note">Tidak ada tag publik yang dikembalikan untuk nomor ini.</div>`
        }
      </div>`
    : '';

  return `<div class="gtc-result-grid ${_showTags ? 'has-tags' : ''}">${profileCard}${tagsCard}</div>`;
}

function _renderHistoryCard() {
  if (!_history.length) {
    if (!_lastResult && !_showSettings) {
      return `<div class="gtc-empty-hint">Masukkan nomor telepon (contoh <code>0812...</code> atau <code>+62...</code>) untuk mencari profil pemilik dan tags tersimpan.</div>`;
    }
    return '';
  }
  return `
    <div class="gtc-card">
      <div class="gtc-section-head">
        <span class="gtc-section-title">Riwayat Terakhir</span>
        <button type="button" class="gtc-ghost-btn" id="gtc-clear-history">Bersihkan</button>
      </div>
      <div class="gtc-history-list">
        ${_history
          .slice(0, 8)
          .map((item, idx) => {
            const label = item.profile?.displayName || item.phone;
            const tagN = (item.tags || []).length || item.profile?.tagCount || 0;
            return `
              <button type="button" class="gtc-history-row" data-hist-idx="${idx}">
                <div class="gtc-history-left">
                  <div class="gtc-history-name">${_esc(label)}</div>
                  <div class="gtc-history-phone">${_esc(item.phone)} · ${_esc(item.mode)}</div>
                </div>
                <span class="gtc-tag-count">${tagN} tags</span>
              </button>`;
          })
          .join('')}
      </div>
    </div>`;
}

function _render() {
  _syncHeaderState();
  const body = document.getElementById('gtc-body');
  const lookupBtn = document.getElementById('gtc-lookup-btn');
  if (lookupBtn) {
    lookupBtn.disabled = _loading;
    lookupBtn.textContent = _loading ? '...' : 'Cek';
  }
  if (!body) return;

  const parts = [];
  if (_initializing && !_initialized) {
    parts.push(`<div class="gtc-empty-hint">Memuat akun &amp; riwayat...</div>`);
    body.innerHTML = parts.join('');
    return;
  }
  if (_lastError) parts.push(`<div class="gtc-banner is-error">${_esc(_lastError)}</div>`);
  if (_captcha) parts.push(_renderCaptchaCard());
  if (_showSettings) parts.push(_renderSettingsCard());
  if (_lastResult) parts.push(_renderResultCard());
  parts.push(_renderHistoryCard());

  body.innerHTML = parts.join('');
  _bindDynamicEvents(body);
}

function _bindDynamicEvents(body) {
  body.querySelector('#gtc-refresh-quota-btn')?.addEventListener('click', _refreshQuota);

  body.querySelector('#gtc-import-cli-btn')?.addEventListener('click', async () => {
    try {
      const res = await _api('/credentials/import-cli', { method: 'POST', body: '{}' });
      _lastError = null;
      _status = await _api('/status');
      if (res.imported === 0) _lastError = 'Tidak ada kredensial valid di CLI store.';
      _render();
    } catch (err) {
      _lastError = err.message;
      _render();
    }
  });

  body.querySelectorAll('[data-use-acct]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await _api('/credentials/use', {
          method: 'POST',
          body: JSON.stringify({ name: btn.dataset.useAcct }),
        });
        _quota = null;
        _status = await _api('/status');
        _render();
      } catch (err) {
        _lastError = err.message;
        _render();
      }
    });
  });

  body.querySelectorAll('[data-del-acct]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const name = btn.dataset.delAcct;
      try {
        await _api(`/credentials/${encodeURIComponent(name)}`, { method: 'DELETE' });
        _quota = null;
        _status = await _api('/status');
        _render();
      } catch (err) {
        _lastError = err.message;
        _render();
      }
    });
  });

  body.querySelector('#gtc-wa-start-btn')?.addEventListener('click', async () => {
    const phone = body.querySelector('#gtc-wa-phone').value.trim();
    const name = body.querySelector('#gtc-wa-name').value.trim();
    if (!phone) {
      _lastError = 'Masukkan nomor WhatsApp terlebih dahulu.';
      _render();
      return;
    }
    _waStarting = true;
    _waStepText = 'Memulai pendaftaran...';
    _lastError = null;
    _render();
    try {
      const startRes = await _api('/auth/start', {
        method: 'POST',
        body: JSON.stringify({ phone, name: name || null }),
      });
      if (startRes.pending && startRes.jobId) {
        const deadline = Date.now() + 120000;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 750));
          const job = await _api(`/auth/job/${encodeURIComponent(startRes.jobId)}`);
          if (job.step && job.step !== _waStepText) {
            _waStepText = job.step;
            const liveBtn = document.getElementById('gtc-wa-start-btn');
            if (liveBtn) liveBtn.textContent = _waStepText;
          }
          if (job.status === 'done') {
            _vfkSession = job.result;
            break;
          }
          if (job.status === 'error') {
            throw new Error(job.error || 'Gagal memulai verifikasi WhatsApp.');
          }
        }
        if (!_vfkSession && !_lastError) {
          throw new Error('Waktu tunggu pendaftaran GetContact habis.');
        }
      } else {
        _vfkSession = startRes;
      }
    } catch (err) {
      _lastError = err.message;
    } finally {
      _waStarting = false;
      _waStepText = '';
    }
    _render();
  });

  body.querySelector('#gtc-wa-copy-msg')?.addEventListener('click', async () => {
    if (!_vfkSession) return;
    const textToCopy = _vfkSession.messageText || _vfkSession.verificationCode || _vfkSession.webLink || _vfkSession.deeplink;
    try {
      await navigator.clipboard.writeText(textToCopy);
      const btn = body.querySelector('#gtc-wa-copy-msg');
      if (btn) btn.textContent = 'Pesan Tersalin';
    } catch (_) {}
  });

  body.querySelector('#gtc-wa-verify-btn')?.addEventListener('click', async () => {
    if (!_vfkSession) return;
    const btn = body.querySelector('#gtc-wa-verify-btn');
    btn.disabled = true;
    btn.textContent = 'Memeriksa...';
    _lastError = null;
    try {
      await _api('/auth/verify', {
        method: 'POST',
        body: JSON.stringify({ sessionKey: _vfkSession.sessionKey }),
      });
      _vfkSession = null;
      _status = await _api('/status');
      _showSettings = false;
    } catch (err) {
      _lastError = err.message;
    }
    _render();
  });

  body.querySelector('#gtc-cap-refresh')?.addEventListener('click', () => {
    _openCaptchaChallenge(_captcha?.lastQuery, _captcha?.message);
  });

  body.querySelector('#gtc-cap-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = body.querySelector('#gtc-cap-input').value.trim();
    if (!code) return;
    try {
      const res = await _api('/captcha/verify', {
        method: 'POST',
        body: JSON.stringify({ code, account: _status.active }),
      });
      if (!res.ok) {
        _captcha = {
          image: res.image || _captcha.image,
          message: res.message || 'Kode captcha salah.',
          lastQuery: _captcha?.lastQuery,
        };
        _render();
        return;
      }
      const pending = _captcha?.lastQuery;
      _captcha = null;
      _lastError = null;
      if (pending?.mergeIntoCurrent) {
        await _toggleOrFetchTags();
      } else if (pending) {
        await _runLookup(pending.phone, pending.mode);
      } else {
        _render();
      }
    } catch (err) {
      _lastError = err.message;
      _render();
    }
  });

  body.querySelector('#gtc-toggle-tags-btn')?.addEventListener('click', _toggleOrFetchTags);

  body.querySelector('#gtc-copy-tags-btn')?.addEventListener('click', async () => {
    if (!_lastResult) return;
    const tags = (_lastResult.tags || [])
      .map((t) => (t.count && t.count > 1 ? `- ${t.tag} (x${t.count})` : `- ${t.tag}`))
      .join('\n');
    try {
      await navigator.clipboard.writeText(tags);
      const btn = body.querySelector('#gtc-copy-tags-btn');
      if (btn) btn.textContent = 'Tersalin';
    } catch (_) {}
  });

  body.querySelector('#gtc-copy-result')?.addEventListener('click', async () => {
    if (!_lastResult) return;
    const prof = _lastResult.profile || {};
    const tags = (_lastResult.tags || []).map((t) => `- ${t.tag} (x${t.count || 1})`).join('\n');
    const summary = `${_lastResult.phone}\nNama: ${prof.displayName || '-'}\nTags (${( _lastResult.tags || []).length}):\n${tags}`;
    try {
      await navigator.clipboard.writeText(summary.trim());
      const btn = body.querySelector('#gtc-copy-result');
      if (btn) btn.textContent = 'Tersalin';
    } catch (_) {}
  });

  body.querySelector('#gtc-clear-history')?.addEventListener('click', async () => {
    try {
      await _api('/history', { method: 'DELETE' });
      _history = [];
      _render();
    } catch (_) {}
  });

  body.querySelectorAll('[data-hist-idx]').forEach((row) => {
    row.addEventListener('click', () => {
      const item = _history[Number(row.dataset.histIdx)];
      if (!item) return;
      const inp = document.getElementById('gtc-phone-input');
      if (inp) inp.value = item.phone;
      _lastResult = item;
      const itemTags = Array.isArray(item.tags) ? item.tags : [];
      _tagsFetchedPhone = (item.mode === 'tags' || item.mode === 'both' || itemTags.length > 0) ? item.phone : null;
      _showTags = itemTags.length > 0;
      _lastError = null;
      _render();
    });
  });
}

export function openPanel() {
  if (_open) return;
  let modal = document.getElementById('getcontact-modal');
  if (!modal) modal = _buildModal();

  if (Modals.isRegistered('getcontact-modal')) {
    if (Modals.isMinimized('getcontact-modal')) {
      Modals.restore('getcontact-modal');
      _open = true;
      return;
    }
  } else {
    Modals.register('getcontact-modal', {
      sidebarBtnId: 'topbar-item-getcontact',
      closeFn: () => closePanel(),
      restoreFn: () => {},
    });
    Modals.injectMinimizeButton(modal.querySelector('.modal-content'), 'getcontact-modal');
  }

  modal.classList.remove('hidden');
  _open = true;
  _loadInitialState();

  requestAnimationFrame(() => {
    const inp = modal.querySelector('#gtc-phone-input');
    if (inp) inp.focus();
  });
}

export function closePanel() {
  const modal = document.getElementById('getcontact-modal');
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
  if (Modals.isRegistered('getcontact-modal') && Modals.isMinimized('getcontact-modal')) {
    Modals.restore('getcontact-modal');
    _open = true;
    return;
  }
  _open ? closePanel() : openPanel();
}
