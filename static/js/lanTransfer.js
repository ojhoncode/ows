// static/js/lanTransfer.js — HotDrop (Local Network File Transfer)
// Simplified Google Pixel UI, auto Wi-Fi/LAN IP detection, live connected device status,
// clear clipboard, per-file %/speed progress, and cancelable uploads/downloads.

import * as Modals from './modalManager.js';
import { makeWindowDraggable } from './windowDrag.js';
import { showToast } from './ui.js';

let _open = false;
let _selectedIp = '';
try {
  _selectedIp = localStorage.getItem('odysseus_hotdrop_ip') || '';
} catch (_) {}

let _info = null;
let _sendFiles = [];
let _receivedFiles = [];
let _activeTab = 'send';
let _pollTimer = null;
let _eventsBound = false;
let _lastQrKey = '';

const ICONS = {
  delete: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>`,
  download: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
  file: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><polyline points="13 2 13 9 20 9"/></svg>`,
  image: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`,
  video: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>`,
  audio: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`,
  archive: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/><line x1="10" y1="12" x2="14" y2="12"/></svg>`,
};

function _esc(str) {
  const div = document.createElement('div');
  div.textContent = String(str ?? '');
  return div.innerHTML;
}

function _formatSpeed(bytesPerSec) {
  if (!isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 KB/s';
  if (bytesPerSec >= 1024 * 1024) return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
  if (bytesPerSec >= 1024) return `${(bytesPerSec / 1024).toFixed(0)} KB/s`;
  return `${Math.round(bytesPerSec)} B/s`;
}

function _formatSize(bytes) {
  if (!isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes || 0))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function _createTransferRow(containerId, name, onCancel) {
  const wrap = document.getElementById(containerId);
  if (!wrap) return null;
  const row = document.createElement('div');
  row.className = 'lan-tf-row';
  row.innerHTML = `
    <div class="lan-tf-top">
      <span class="lan-tf-name" title="${_esc(name)}">${_esc(name)}</span>
      <span class="lan-tf-stats">0%</span>
      <button type="button" class="lan-tf-cancel">Batal</button>
    </div>
    <div class="lan-progress-track"><div class="lan-progress-fill"></div></div>
  `;
  const statsEl = row.querySelector('.lan-tf-stats');
  const fillEl = row.querySelector('.lan-progress-fill');
  const cancelBtn = row.querySelector('.lan-tf-cancel');
  cancelBtn.addEventListener('click', () => {
    cancelBtn.disabled = true;
    onCancel?.();
  });
  wrap.appendChild(row);
  return {
    update(pct, speedText) {
      if (pct != null) {
        const clamped = Math.max(0, Math.min(100, Math.round(pct)));
        fillEl.style.width = `${clamped}%`;
        statsEl.textContent = speedText ? `${clamped}% · ${speedText}` : `${clamped}%`;
      } else {
        statsEl.textContent = speedText || '...';
      }
    },
    finish(label, delayMs = 900) {
      statsEl.textContent = label;
      cancelBtn.remove();
      setTimeout(() => row.remove(), delayMs);
    },
  };
}

function getFileIcon(filename) {
  const ext = (String(filename || '').split('.').pop() || '').toLowerCase();
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg'].includes(ext)) return ICONS.image;
  if (['mp4', 'mkv', 'avi', 'mov', 'webm'].includes(ext)) return ICONS.video;
  if (['mp3', 'wav', 'flac', 'aac', 'ogg'].includes(ext)) return ICONS.audio;
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) return ICONS.archive;
  return ICONS.file;
}

function _infoQuery(extra = '') {
  const params = new URLSearchParams({ mode: 'auto' });
  if (_selectedIp) params.set('ip', _selectedIp);
  if (extra) {
    new URLSearchParams(extra).forEach((v, k) => params.set(k, v));
  }
  return params.toString();
}

function _initModalEvents() {
  if (_eventsBound) return;
  const modal = document.getElementById('lan-transfer-modal');
  if (!modal) return;
  _eventsBound = true;

  const content = modal.querySelector('.lan-transfer-modal-content');
  const header = modal.querySelector('#lan-transfer-drag-handle');

  if (content) content.addEventListener('click', (e) => e.stopPropagation());

  if (content && header && typeof makeWindowDraggable === 'function') {
    try {
      makeWindowDraggable(modal, {
        content,
        header,
        minWidth: 360,
        minHeight: 380,
        enableResize: true,
        resizeStorageKey: 'winsize-lan-transfer-modal',
      });
    } catch (e) {
      console.warn('Draggable setup failed:', e);
    }
  }

  modal.querySelector('#lan-transfer-close')?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    closePanel();
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && _open) closePanel();
  });

  const tabSend = modal.querySelector('#lan-tab-send');
  const tabRecv = modal.querySelector('#lan-tab-received');
  const tabClip = modal.querySelector('#lan-tab-clipboard');
  const secSend = modal.querySelector('#lan-send-section');
  const secRecv = modal.querySelector('#lan-recv-section');
  const secClip = modal.querySelector('#lan-clipboard-section');

  function _switchTab(tab) {
    _activeTab = tab;
    if (tabSend) tabSend.classList.toggle('active', tab === 'send');
    if (tabRecv) tabRecv.classList.toggle('active', tab === 'received');
    if (tabClip) tabClip.classList.toggle('active', tab === 'clipboard');

    if (secSend) secSend.style.display = tab === 'send' ? 'flex' : 'none';
    if (secRecv) secRecv.style.display = tab === 'received' ? 'flex' : 'none';
    if (secClip) secClip.style.display = tab === 'clipboard' ? 'flex' : 'none';

    if (tab === 'send') _loadSendFiles();
    else if (tab === 'received') _loadReceivedFiles();
    else if (tab === 'clipboard') _fetchClipboard();
  }

  tabSend?.addEventListener('click', () => _switchTab('send'));
  tabRecv?.addEventListener('click', () => _switchTab('received'));
  tabClip?.addEventListener('click', () => _switchTab('clipboard'));

  // Dropzone
  const dropzone = modal.querySelector('#lan-dropzone');
  const fileInput = modal.querySelector('#lan-file-input');
  if (dropzone && fileInput) {
    dropzone.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
      if (fileInput.files && fileInput.files.length > 0) {
        _uploadFiles(fileInput.files);
        fileInput.value = '';
      }
    });
    ['dragenter', 'dragover'].forEach(ev => {
      dropzone.addEventListener(ev, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.add('dragover');
      });
    });
    ['dragleave', 'drop'].forEach(ev => {
      dropzone.addEventListener(ev, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.remove('dragover');
      });
    });
    dropzone.addEventListener('drop', (e) => {
      const files = e.dataTransfer?.files;
      if (files && files.length > 0) _uploadFiles(files);
    });
  }

  // Download All Received (.zip) with progress & cancel
  modal.querySelector('#lan-download-all-recv-btn')?.addEventListener('click', () => {
    const totalBytes = _receivedFiles.reduce((acc, f) => acc + Number(f.size || 0), 0);
    _downloadWithProgress('/api/lan-transfer/download-all-received', 'HotDrop_Terima.zip', totalBytes);
  });

  // IP selector
  const ipSelect = modal.querySelector('#lan-ip-select');
  ipSelect?.addEventListener('change', () => {
    _selectedIp = ipSelect.value || '';
    try {
      if (_selectedIp) localStorage.setItem('odysseus_hotdrop_ip', _selectedIp);
      else localStorage.removeItem('odysseus_hotdrop_ip');
    } catch (_) {}
    _loadInfo(false);
  });

  // Refresh network IP list
  modal.querySelector('#lan-btn-refresh-net')?.addEventListener('click', () => {
    _loadInfo(true);
    if (showToast) showToast('Jaringan diperbarui');
  });

  // Copy URL
  const copyBtn = modal.querySelector('#lan-btn-copy');
  copyBtn?.addEventListener('click', async () => {
    const urlText = modal.querySelector('#lan-url-text')?.textContent || '';
    if (!urlText || urlText === '-') return;
    try {
      await navigator.clipboard.writeText(urlText);
      copyBtn.textContent = 'Tersalin';
      setTimeout(() => { copyBtn.textContent = 'Salin'; }, 1500);
    } catch (_) {
      if (showToast) showToast('Gagal menyalin URL');
    }
  });

  // Refresh PIN
  modal.querySelector('#lan-btn-refresh-pin')?.addEventListener('click', async () => {
    try {
      const res = await fetch(`/api/lan-transfer/token/refresh?${_infoQuery()}`, { method: 'POST' });
      if (res.ok) {
        const data = await res.json();
        if (_info) {
          _info.token = data.token;
          _info.transfer_url = data.transfer_url;
        }
        _lastQrKey = '';
        _updateInfoUI();
      }
    } catch (err) {
      console.error(err);
    }
  });

  // Hotspot settings
  modal.querySelector('#lan-hotspot-status-chip')?.addEventListener('click', async () => {
    try {
      const res = await fetch('/api/lan-transfer/open-hotspot-settings', { method: 'POST' });
      const data = await res.json();
      if (showToast && data.message) showToast(data.message);
    } catch (err) {
      console.error(err);
    }
  });

  // Firewall button
  modal.querySelector('#lan-firewall-status-chip')?.addEventListener('click', async () => {
    try {
      const res = await fetch('/api/lan-transfer/allow-firewall', { method: 'POST' });
      const data = await res.json();
      if (showToast && data.message) showToast(data.message);
      setTimeout(() => _loadInfo(true), 2500);
    } catch (err) {
      console.error(err);
    }
  });

  // Clipboard actions
  modal.querySelector('#lan-clip-clear-btn')?.addEventListener('click', async () => {
    const ta = modal.querySelector('#lan-clipboard-textarea');
    try {
      const res = await fetch('/api/lan-transfer/clipboard/clear', { method: 'POST' });
      if (res.ok) {
        if (ta) ta.value = '';
        if (showToast) showToast('Clipboard dibersihkan');
      }
    } catch (err) {
      console.error(err);
    }
  });
  modal.querySelector('#lan-clip-refresh-btn')?.addEventListener('click', () => {
    _fetchClipboard();
  });
  modal.querySelector('#lan-clip-copy-btn')?.addEventListener('click', async () => {
    const text = modal.querySelector('#lan-clipboard-textarea')?.value || '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      if (showToast) showToast('Tersalin');
    } catch (_) {
      if (showToast) showToast('Gagal menyalin');
    }
  });
  modal.querySelector('#lan-clip-send-btn')?.addEventListener('click', async () => {
    const text = (modal.querySelector('#lan-clipboard-textarea')?.value || '').trim();
    if (!text) return;
    try {
      const res = await fetch('/api/lan-transfer/clipboard', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, source: 'pc' }),
      });
      if (res.ok && showToast) showToast('Terkirim ke HP');
    } catch (err) {
      console.error(err);
    }
  });

  // Clear buttons
  modal.querySelector('#lan-clear-send-btn')?.addEventListener('click', async () => {
    if (!_sendFiles.length || !confirm('Hapus semua file antrean?')) return;
    try {
      await fetch('/api/lan-transfer/clear-send', { method: 'POST' });
      _loadSendFiles();
    } catch (err) {
      console.error(err);
    }
  });
  modal.querySelector('#lan-clear-recv-btn')?.addEventListener('click', async () => {
    if (!_receivedFiles.length || !confirm('Hapus semua file diterima?')) return;
    try {
      await fetch('/api/lan-transfer/clear-received', { method: 'POST' });
      _loadReceivedFiles();
    } catch (err) {
      console.error(err);
    }
  });
}

async function _loadInfo(forceRefresh = false) {
  try {
    const q = _infoQuery(forceRefresh ? 'refresh=true' : '');
    const res = await fetch(`/api/lan-transfer/info?${q}`);
    if (res.ok) {
      _info = await res.json();
      _updateInfoUI();
    }
  } catch (e) {
    console.error('HotDrop info error:', e);
  }
}

function _renderDevices(devs) {
  const wrap = document.getElementById('lan-devices-list');
  if (!wrap) return;
  if (!Array.isArray(devs) || devs.length === 0) {
    wrap.innerHTML = `
      <div class="lan-device-pill idle">
        <span class="lan-device-dot"></span>
        <span class="lan-device-text">Menunggu perangkat</span>
      </div>
    `;
    return;
  }
  wrap.innerHTML = devs.map(d => `
    <div class="lan-device-pill online">
      <span class="lan-device-dot"></span>
      <span class="lan-device-text" title="${_esc(d.name)}">${_esc(d.name)}</span>
      <span class="lan-device-ip">${_esc(d.ip)}</span>
    </div>
  `).join('');
}

function _updateInfoUI() {
  if (!_info) return;
  const modal = document.getElementById('lan-transfer-modal');
  if (!modal) return;

  _renderDevices(_info.connected_devices || []);

  const ipSelect = modal.querySelector('#lan-ip-select');
  if (ipSelect) {
    const candidates = Array.isArray(_info.ip_candidates) ? _info.ip_candidates : [];
    const curOptions = candidates.map(c => ({ value: c.ip, label: c.label || c.ip }));
    if (_info.pc_hotspot_ip && !curOptions.some(o => o.value === _info.pc_hotspot_ip)) {
      curOptions.push({ value: _info.pc_hotspot_ip, label: `Hotspot PC (${_info.pc_hotspot_ip})` });
    }
    const sig = JSON.stringify(curOptions);
    if (ipSelect.dataset.sig !== sig) {
      ipSelect.dataset.sig = sig;
      ipSelect.innerHTML = curOptions
        .map(o => `<option value="${_esc(o.value)}">${_esc(o.label)}</option>`)
        .join('');
    }
    const desired = _info.active_ip || '';
    if (desired && Array.from(ipSelect.options).some(opt => opt.value === desired)) {
      ipSelect.value = desired;
    }
  }

  const urlEl = modal.querySelector('#lan-url-text');
  if (urlEl) urlEl.textContent = _info.transfer_url || '-';

  const pinEl = modal.querySelector('#lan-pin-text');
  if (pinEl) pinEl.textContent = _info.token || '------------';

  const fwChip = modal.querySelector('#lan-firewall-status-chip');
  const quickActions = modal.querySelector('#lan-quick-actions');
  if (fwChip) fwChip.classList.toggle('hidden', !!_info.firewall_allowed);
  if (quickActions) quickActions.classList.toggle('hidden', !!_info.firewall_allowed);

  const qrImg = modal.querySelector('#lan-qr-img');
  const qrKey = `${_info.active_ip}|${_info.token}`;
  if (qrImg && qrKey !== _lastQrKey) {
    _lastQrKey = qrKey;
    const params = new URLSearchParams({ mode: 'auto', ip: _info.active_ip || '', v: String(Date.now()) });
    qrImg.src = `/api/lan-transfer/qr.svg?${params.toString()}`;
  }
}

async function _fetchClipboard() {
  const modal = document.getElementById('lan-transfer-modal');
  if (!modal) return;
  try {
    const res = await fetch('/api/lan-transfer/clipboard');
    if (res.ok) {
      const data = await res.json();
      const ta = modal.querySelector('#lan-clipboard-textarea');
      if (ta && document.activeElement !== ta) {
        ta.value = data.text || '';
      }
    }
  } catch (err) {
    console.error(err);
  }
}

const LARGE_DOWNLOAD_THRESHOLD = 200 * 1024 * 1024; // 200 MB: stream straight to disk (no JS Blob OOM)

function _uploadSingleFile(file, tokenParam) {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();

    let lastTime = performance.now();
    let lastLoaded = 0;
    let speedText = '';
    const startedAt = lastTime;

    const rowUi = _createTransferRow('lan-upload-progress-list', file.name, () => {
      try { xhr.abort(); } catch (_) {}
    });

    const sep = tokenParam ? '&' : '?';
    xhr.open('POST', `/api/lan-transfer/upload-raw${tokenParam}${sep}filename=${encodeURIComponent(file.name)}`);
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
    xhr.setRequestHeader('X-File-Type', file.type || 'application/octet-stream');
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable || !rowUi) return;
      const now = performance.now();
      const dt = (now - lastTime) / 1000;
      if (dt >= 0.2 || e.loaded === e.total) {
        const totalDt = Math.max(0.05, (now - startedAt) / 1000);
        const inst = dt >= 0.2 ? (e.loaded - lastLoaded) / dt : e.loaded / totalDt;
        speedText = _formatSpeed(inst);
        lastTime = now;
        lastLoaded = e.loaded;
      }
      rowUi.update((e.loaded / e.total) * 100, speedText);
    };
    xhr.onload = () => {
      if (xhr.status === 200) {
        rowUi?.update(100, speedText);
        rowUi?.finish('100% · Selesai', 900);
        resolve('ok');
      } else {
        rowUi?.finish(`Gagal (HTTP ${xhr.status})`, 4000);
        resolve('fail');
      }
    };
    xhr.onerror = () => {
      rowUi?.finish('Gagal (koneksi terputus)', 4000);
      resolve('fail');
    };
    xhr.onabort = () => {
      rowUi?.finish('Dibatalkan', 1200);
      resolve('cancel');
    };
    xhr.send(file);
  });
}

async function _uploadFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const tokenParam = _info && _info.token ? `?token=${encodeURIComponent(_info.token)}` : '';
  let okCount = 0;
  let failCount = 0;
  let cancelCount = 0;

  for (const file of files) {
    const state = await _uploadSingleFile(file, tokenParam);
    if (state === 'ok') {
      okCount++;
      await _loadSendFiles();
    } else if (state === 'cancel') {
      cancelCount++;
    } else {
      failCount++;
    }
  }

  if (showToast) {
    if (failCount > 0 || cancelCount > 0) {
      showToast(`${okCount} selesai${cancelCount ? `, ${cancelCount} batal` : ''}${failCount ? `, ${failCount} gagal` : ''}`);
    } else {
      showToast(`${okCount} file siap diunduh`);
    }
  }
}

function _triggerNativeDownload(url, filename) {
  const a = document.createElement('a');
  a.href = url;
  if (filename) a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function _downloadWithProgress(url, filename, knownSize = 0) {
  if (knownSize > LARGE_DOWNLOAD_THRESHOLD) {
    _triggerNativeDownload(url, filename);
    if (showToast) showToast('File besar: diunduh langsung oleh browser');
    return;
  }

  const controller = new AbortController();
  const rowUi = _createTransferRow('lan-download-progress-list', filename, () => {
    try { controller.abort(); } catch (_) {}
  });

  const startedAt = performance.now();
  let lastTime = startedAt;
  let lastLoaded = 0;
  let loaded = 0;
  let speedText = '';

  try {
    const res = await fetch(url, { signal: controller.signal, credentials: 'same-origin' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const total = Number(res.headers.get('content-length') || 0);
    if (total > LARGE_DOWNLOAD_THRESHOLD) {
      controller.abort();
      rowUi?.finish('Dialihkan ke browser...', 1500);
      _triggerNativeDownload(url, filename);
      return;
    }
    const cd = res.headers.get('content-disposition') || '';
    const matchUtf = cd.match(/filename\*=UTF-8''([^;]+)/i);
    const matchPlain = cd.match(/filename="([^"]+)"/i);
    let finalName = filename;
    if (matchUtf) {
      try { finalName = decodeURIComponent(matchUtf[1]); } catch (_) {}
    } else if (matchPlain) {
      finalName = matchPlain[1];
    }

    if (!res.body || !res.body.getReader) {
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = finalName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      rowUi?.finish('Selesai', 900);
      return;
    }

    const reader = res.body.getReader();
    const chunks = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      const now = performance.now();
      const dt = (now - lastTime) / 1000;
      if (dt >= 0.15) {
        speedText = _formatSpeed((loaded - lastLoaded) / dt);
        lastTime = now;
        lastLoaded = loaded;
        if (total > 0) rowUi?.update((loaded / total) * 100, speedText);
        else rowUi?.update(null, `${_formatSize(loaded)} · ${speedText}`);
      }
    }

    const blob = new Blob(chunks, { type: res.headers.get('content-type') || 'application/octet-stream' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = finalName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);

    const avgSpeed = _formatSpeed(loaded / Math.max(0.05, (performance.now() - startedAt) / 1000));
    rowUi?.update(100, avgSpeed);
    rowUi?.finish('100% · Selesai', 900);
  } catch (err) {
    if (err && err.name === 'AbortError') {
      rowUi?.finish('Dibatalkan', 1100);
    } else {
      console.error('Download error:', err);
      rowUi?.finish('Gagal', 1600);
      if (showToast) showToast('Gagal mengunduh file');
    }
  }
}

async function _loadSendFiles() {
  try {
    const tokenParam = _info && _info.token ? `?token=${encodeURIComponent(_info.token)}` : '';
    const res = await fetch(`/api/lan-transfer/files${tokenParam}`);
    if (res.ok) {
      const data = await res.json();
      _sendFiles = data.files || [];
      _renderSendFiles();
    }
  } catch (e) {
    console.error(e);
  }
}

function _renderSendFiles() {
  const modal = document.getElementById('lan-transfer-modal');
  if (!modal) return;
  const countBadge = modal.querySelector('#lan-send-count');
  const container = modal.querySelector('#lan-send-list');
  if (countBadge) countBadge.textContent = _sendFiles.length;
  if (!container) return;

  if (_sendFiles.length === 0) {
    container.innerHTML = `<div class="lan-empty-state">Belum ada file</div>`;
    return;
  }

  container.innerHTML = _sendFiles.map(f => `
    <div class="lan-file-card">
      <div class="lan-file-icon">${getFileIcon(f.name)}</div>
      <div class="lan-file-info">
        <div class="lan-file-name" title="${_esc(f.name)}">${_esc(f.name)}</div>
        <div class="lan-file-meta">
          <span>${_esc(f.formatted_size)}</span>
          ${f.downloads > 0 ? `<span>· ${f.downloads}x</span>` : ''}
        </div>
      </div>
      <button type="button" class="lan-file-action-btn danger" data-del-send="${_esc(f.id)}" title="Hapus" aria-label="Hapus">${ICONS.delete}</button>
    </div>
  `).join('');

  container.querySelectorAll('[data-del-send]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-del-send');
      try {
        await fetch(`/api/lan-transfer/files/${encodeURIComponent(id)}`, { method: 'DELETE' });
        _loadSendFiles();
      } catch (err) {
        console.error(err);
      }
    });
  });
}

async function _loadReceivedFiles() {
  try {
    const tokenParam = _info && _info.token ? `?token=${encodeURIComponent(_info.token)}` : '';
    const res = await fetch(`/api/lan-transfer/received${tokenParam}`);
    if (res.ok) {
      const data = await res.json();
      _receivedFiles = data.files || [];
      _renderReceivedFiles();
    }
  } catch (e) {
    console.error(e);
  }
}

function _renderReceivedFiles() {
  const modal = document.getElementById('lan-transfer-modal');
  if (!modal) return;
  const countBadge = modal.querySelector('#lan-recv-count');
  const container = modal.querySelector('#lan-recv-list');
  const zipBtn = modal.querySelector('#lan-download-all-recv-btn');
  if (countBadge) countBadge.textContent = _receivedFiles.length;
  if (zipBtn) zipBtn.classList.toggle('hidden', _receivedFiles.length < 2);
  if (!container) return;

  if (_receivedFiles.length === 0) {
    container.innerHTML = `<div class="lan-empty-state">Belum ada file masuk</div>`;
    return;
  }

  container.innerHTML = _receivedFiles.map(f => `
    <div class="lan-file-card">
      <div class="lan-file-icon">${getFileIcon(f.name)}</div>
      <div class="lan-file-info">
        <div class="lan-file-name" title="${_esc(f.name)}">${_esc(f.name)}</div>
        <div class="lan-file-meta"><span>${_esc(f.formatted_size)}</span></div>
      </div>
      <button type="button" class="lan-file-action-btn" data-dl-recv="${_esc(f.id)}" data-dl-name="${_esc(f.name)}" data-dl-size="${Number(f.size || 0)}" title="Unduh" aria-label="Unduh">${ICONS.download}</button>
      <button type="button" class="lan-file-action-btn danger" data-del-recv="${_esc(f.id)}" title="Hapus" aria-label="Hapus">${ICONS.delete}</button>
    </div>
  `).join('');

  container.querySelectorAll('[data-dl-recv]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-dl-recv');
      const name = btn.getAttribute('data-dl-name') || 'file';
      const size = Number(btn.getAttribute('data-dl-size') || 0);
      _downloadWithProgress(`/api/lan-transfer/download-received/${encodeURIComponent(id)}`, name, size);
    });
  });

  container.querySelectorAll('[data-del-recv]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-del-recv');
      try {
        await fetch(`/api/lan-transfer/received/${encodeURIComponent(id)}`, { method: 'DELETE' });
        _loadReceivedFiles();
      } catch (err) {
        console.error(err);
      }
    });
  });
}

export function openPanel() {
  const modal = document.getElementById('lan-transfer-modal');
  if (!modal) return;
  _initModalEvents();
  if (Modals.isRegistered('lan-transfer-modal') && Modals.isMinimized('lan-transfer-modal')) {
    Modals.restore('lan-transfer-modal');
    return;
  }
  const content = modal.querySelector('.lan-transfer-modal-content');
  if (content) {
    Modals.register('lan-transfer-modal', {
      title: 'HotDrop',
      icon: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><polyline points="6 11 12 5 18 11"/><path d="M5 19h14"/></svg>',
      closeFn: () => closePanel(),
      restoreFn: () => { _open = true; },
    });
    Modals.injectMinimizeButton(content, 'lan-transfer-modal');
  }
  modal.classList.remove('hidden', 'modal-minimized');
  _open = true;

  _loadInfo(false);
  _loadSendFiles();
  _loadReceivedFiles();

  if (_pollTimer) clearInterval(_pollTimer);
  _pollTimer = setInterval(() => {
    if (!_open) return;
    _loadInfo(false);
    if (_activeTab === 'send') _loadSendFiles();
    else if (_activeTab === 'received') _loadReceivedFiles();
    else if (_activeTab === 'clipboard') _fetchClipboard();
  }, 3000);
}

export function closePanel() {
  const modal = document.getElementById('lan-transfer-modal');
  if (modal) modal.classList.remove('modal-minimized');
  if (modal) modal.classList.add('hidden');
  _open = false;
  if (_pollTimer) {
    clearInterval(_pollTimer);
    _pollTimer = null;
  }
}

export function togglePanel() {
  const modal = document.getElementById('lan-transfer-modal');
  if (modal && !modal.classList.contains('hidden')) closePanel();
  else openPanel();
}

export function isPanelOpen() {
  return _open;
}

function _bindSidebarTriggers() {
  const section = document.getElementById('lan-transfer-section');
  const btn = document.getElementById('tool-lan-transfer-btn');
  const railBtn = document.getElementById('rail-lan-transfer');

  if (section) {
    section.classList.remove('collapsed');
    const staleChevron = section.querySelector('.section-collapse-btn');
    if (staleChevron) staleChevron.remove();
  }
  btn?.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); togglePanel(); });
  section?.addEventListener('click', (e) => {
    if (e.target.closest('#tool-lan-transfer-btn')) return;
    e.preventDefault();
    e.stopPropagation();
    togglePanel();
  });
  railBtn?.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); togglePanel(); });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', _bindSidebarTriggers);
} else {
  _bindSidebarTriggers();
}

const lanTransferModule = { openPanel, closePanel, togglePanel, isPanelOpen };
if (typeof window !== 'undefined') {
  window.lanTransfer = lanTransferModule;
  window.openLanTransfer = openPanel;
  window.toggleLanTransfer = togglePanel;
}
export default lanTransferModule;
