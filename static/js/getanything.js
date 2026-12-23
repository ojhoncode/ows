// static/js/getanything.js: getAnything Universal Media Downloader & Inspector for Odysseus
// Inspired by OmniGet, powered by yt-dlp

let _isOpen = false;
let _currentPreview = null;
let _selectedFormat = null;
let _pollTimer = null;
let _detectTimer = null;

export function isOpen() {
  return _isOpen;
}

export function openPanel() {
  _isOpen = true;
  document.body.classList.add('getanything-active');
  document.body.classList.remove('home-active', 'cinema-active', 'music-active', 'gdrive-active', 'tgdrive-active', 'extras-active');

  // Close other full views; a failure in one must never block Anyget from rendering.
  ['movieModule', 'musicModule', 'extrasModule', 'gdriveModule', 'tgdriveModule'].forEach(name => {
    const mod = window[name];
    if (mod && typeof mod.closePanel === 'function') {
      try { mod.closePanel(); } catch (err) { console.error(`[Anyget] ${name}.closePanel failed:`, err); }
    }
  });

  const homeContainer = document.getElementById('home-container');
  if (homeContainer) homeContainer.classList.add('hidden');

  const cinemaContainer = document.getElementById('cinema-container');
  if (cinemaContainer && !cinemaContainer.classList.contains('cinema-mini-docked')) {
    cinemaContainer.classList.add('hidden');
  }

  const gdriveContainer = document.getElementById('gdrive-container');
  if (gdriveContainer) gdriveContainer.classList.add('hidden');

  const chatContainer = document.getElementById('chat-container');
  if (chatContainer) chatContainer.style.display = 'none';

  const container = document.getElementById('getanything-container');
  if (container) {
    container.classList.remove('hidden');
    container.style.display = 'flex';
  }

  // Deactivate any active chat session in the sidebar
  document.querySelectorAll('.session-item.active').forEach(el => el.classList.remove('active'));

  // Dismiss any open tool modals so Anyget is fully visible and focused
  const openCloseBtns = document.querySelectorAll('.modal-close, #notes-close-btn, .close-btn, .tool-modal-close');
  openCloseBtns.forEach(btn => {
    try { btn.click(); } catch (_) {}
  });

  if (window.documentModule && typeof window.documentModule.closePanel === 'function') {
    try { window.documentModule.closePanel(undefined, true); } catch (_) {}
  }
  document.body.classList.remove('doc-view');
  document.getElementById('doc-editor-pane')?.remove();
  document.getElementById('doc-divider')?.remove();

  // Update topbar nav active states
  const navBtns = document.querySelectorAll('.topbar-nav-btn');
  navBtns.forEach(btn => btn.classList.remove('active'));
  const btn = document.getElementById('topbar-getanything-btn');
  if (btn) btn.classList.add('active');

  // Load downloads and engine status
  loadDownloads();
  loadSystemStatus();
}

export function closePanel() {
  _isOpen = false;
  document.body.classList.remove('getanything-active');

  const container = document.getElementById('getanything-container');
  if (container) {
    container.classList.add('hidden');
    container.style.display = 'none';
  }

  const btn = document.getElementById('topbar-getanything-btn');
  if (btn) btn.classList.remove('active');

  stopPolling();
}

export function togglePanel() {
  if (_isOpen) {
    if (window.homeModule && window.homeModule.showHome) {
      window.homeModule.showHome();
    } else {
      closePanel();
    }
  } else {
    openPanel();
  }
}

// ── Polling & Queue Management ─────────────────────────────────────────────
function startPolling() {
  if (_pollTimer) return;
  _pollTimer = setInterval(loadDownloads, 1000);
}

function stopPolling() {
  if (_pollTimer) {
    clearInterval(_pollTimer);
    _pollTimer = null;
  }
}

async function loadDownloads() {
  try {
    const res = await fetch('/api/getanything/downloads');
    const data = await res.json();
    if (!data.success) return;

    renderDownloadsList(data.downloads || []);

    // Check if any download is still active
    const hasActive = (data.downloads || []).some(
      d => d.status === 'downloading' || d.status === 'queued'
    );
    if (hasActive) {
      startPolling();
    } else {
      stopPolling();
    }
  } catch (err) {
    console.warn('[getAnything] Failed to load downloads:', err);
  }
}

function renderDownloadsList(downloads) {
  const listEl = document.getElementById('getanything-downloads-list');
  if (!listEl) return;

  if (!downloads || downloads.length === 0) {
    listEl.innerHTML = `
      <div class="getanything-empty-state">
        No download history yet. Paste a media link above to start downloading.
      </div>
    `;
    return;
  }

  listEl.innerHTML = downloads.map(item => {
    const isDownloading = item.status === 'downloading' || item.status === 'queued';
    const isFinished = item.status === 'finished';
    const isError = item.status === 'error';
    const isCancelled = item.status === 'cancelled';

    let statusBadge = '';
    if (isDownloading) {
      statusBadge = `<span style="color:var(--accent,#e06c75);font-weight:600;">${item.speed_str || 'Downloading...'}</span>`;
    } else if (isFinished) {
      statusBadge = `<span style="color:#10b981;font-weight:600;">Finished</span>`;
    } else if (isCancelled) {
      statusBadge = `<span style="color:#9ca3af;font-weight:600;">Cancelled</span>`;
    } else {
      statusBadge = `<span style="color:#ef4444;font-weight:600;">Failed: ${escapeHtml(item.error || 'Error occurred')}</span>`;
    }

    const thumbHtml = item.thumbnail
      ? `<img class="getanything-item-thumb" src="${escapeHtml(item.thumbnail)}" alt="" />`
      : `<div class="getanything-item-thumb" style="display:flex;align-items:center;justify-content:center;color:#666;">
           <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
         </div>`;

    return `
      <div class="getanything-item-card" data-id="${item.id}">
        ${thumbHtml}
        <div class="getanything-item-info">
          <h4 class="getanything-item-title" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</h4>
          <div class="getanything-progress-bar-bg">
            <div class="getanything-progress-bar-fill" style="width: ${item.percent || 0}%;"></div>
          </div>
          <div class="getanything-item-meta">
            <span>${statusBadge}</span>
            <span>${item.percent ? item.percent + '%' : ''} ${item.eta_str && isDownloading ? '· ETA ' + item.eta_str : ''}</span>
          </div>
        </div>
        <div class="getanything-item-actions">
          ${isFinished && item.filepath ? `
            <a href="/api/getanything/file/${item.id}" class="getanything-btn-secondary" style="padding:4px 8px;" download title="Save file to computer">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
              <span>Save</span>
            </a>
          ` : ''}
          ${isDownloading ? `
            <button type="button" class="getanything-btn-secondary btn-cancel-download" data-id="${item.id}" style="padding:4px 8px;" title="Cancel download">
              <span>Cancel</span>
            </button>
          ` : ''}
          <button type="button" class="getanything-btn-secondary btn-delete-download" data-id="${item.id}" style="padding:4px 8px;" title="Remove from history">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
            <span>Delete</span>
          </button>
        </div>
      </div>
    `;
  }).join('');

  // Attach cancel listeners
  listEl.querySelectorAll('.btn-cancel-download').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.getAttribute('data-id');
      if (id) {
        await fetch('/api/getanything/cancel', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id })
        });
        loadDownloads();
      }
    });
  });

  // Attach delete listeners
  listEl.querySelectorAll('.btn-delete-download').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.getAttribute('data-id');
      if (id) {
        try {
          await fetch('/api/getanything/delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id })
          });
          loadDownloads();
        } catch (err) {
          console.warn('[Anyget] Failed to delete download:', err);
        }
      }
    });
  });
}

// Supported Services Showcase (Optional)
async function loadSupportedServices() {
  const grid = document.getElementById('getanything-platforms-grid');
  if (!grid || grid.children.length > 0) return;

  try {
    const res = await fetch('/api/getanything/supported');
    const data = await res.json();
    if (!data.services) return;

    grid.innerHTML = data.services.map(svc => `
      <div class="getanything-platform-card" data-name="${escapeHtml(svc.name)}">
        <div class="getanything-platform-card-header">
          <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${svc.color};"></span>
          <span>${escapeHtml(svc.name)}</span>
        </div>
        <div class="getanything-platform-card-desc">${escapeHtml(svc.desc)}</div>
      </div>
    `).join('');
  } catch (err) {
    console.warn('[getAnything] Failed to load supported services:', err);
  }
}

// ── Media Inspector & Analysis ─────────────────────────────────────────────
async function analyzeUrl(url) {
  const previewBox = document.getElementById('getanything-preview-card');
  const analyzeBtn = document.getElementById('getanything-analyze-btn');
  const errorBox = document.getElementById('getanything-error-status');

  if (errorBox) {
    errorBox.style.display = 'none';
    errorBox.textContent = '';
  }

  if (analyzeBtn) {
    analyzeBtn.disabled = true;
    analyzeBtn.innerHTML = `<div class="getanything-spinner"></div><span>Analyzing...</span>`;
  }

  try {
    const res = await fetch('/api/getanything/info', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url })
    });
    const result = await res.json();

    if (!result.success || !result.data) {
      throw new Error(result.error || 'Failed to extract media information');
    }

    _currentPreview = result.data;
    renderMediaPreview(result.data, result.platform);
  } catch (err) {
    if (errorBox) {
      errorBox.textContent = err.message || 'Failed to process URL.';
      errorBox.style.display = 'block';
    }
    if (previewBox) previewBox.style.display = 'none';
  } finally {
    if (analyzeBtn) {
      analyzeBtn.disabled = false;
      analyzeBtn.innerHTML = `
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        <span>Analyze</span>
      `;
    }
  }
}

function renderMediaPreview(data, platform) {
  const card = document.getElementById('getanything-preview-card');
  if (!card) return;

  _selectedFormat = (data.formats && data.formats[0]) || { format_id: 'best', ext: 'mp4' };

  const thumbUrl = data.thumbnail || '';
  const durationStr = data.duration_formatted ? `<div class="getanything-duration-badge">${data.duration_formatted}</div>` : '';

  const formatChipsHtml = (data.formats || []).map((f, i) => `
    <button type="button" class="getanything-chip ${i === 0 ? 'active' : ''}" data-index="${i}">
      ${escapeHtml(f.label)}
    </button>
  `).join('');

  card.innerHTML = `
    <div class="getanything-preview-thumb-wrap">
      ${thumbUrl ? `<img class="getanything-preview-thumb" src="${escapeHtml(thumbUrl)}" alt="" />` : ''}
      ${durationStr}
    </div>
    <div class="getanything-preview-details">
      <div>
        <h3 class="getanything-preview-title">${escapeHtml(data.title)}</h3>
        <div class="getanything-preview-meta" style="margin-top:4px;">
          <span>${escapeHtml(data.uploader || platform.name)}</span>
          ${data.view_count ? `<span>· ${Number(data.view_count).toLocaleString()} views</span>` : ''}
          <span class="getanything-platform-tag" style="padding:2px 6px;">${escapeHtml(platform.name)}</span>
        </div>
      </div>

      <div class="getanything-format-selector">
        <span class="getanything-format-label">Format & Quality:</span>
        <div class="getanything-format-chips" id="getanything-format-chips">
          ${formatChipsHtml}
        </div>
      </div>

      <div>
        <button type="button" class="getanything-submit-btn" id="getanything-start-dl-btn" style="width:100%;justify-content:center;padding:10px 16px;">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          <span>Download Now</span>
        </button>
      </div>
    </div>
  `;

  card.style.display = 'flex';

  // Wire format chips
  const chips = card.querySelectorAll('.getanything-chip');
  chips.forEach(chip => {
    chip.addEventListener('click', () => {
      chips.forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      const idx = parseInt(chip.getAttribute('data-index') || '0', 10);
      _selectedFormat = data.formats[idx];
    });
  });

  // Wire download trigger
  const dlBtn = card.querySelector('#getanything-start-dl-btn');
  if (dlBtn) {
    dlBtn.addEventListener('click', async () => {
      dlBtn.disabled = true;
      dlBtn.innerHTML = `<div class="getanything-spinner"></div><span>Starting download...</span>`;

      try {
        const payload = {
          url: data.url,
          format_id: _selectedFormat.format_id,
          ext: _selectedFormat.ext,
          title: data.title,
          thumbnail: data.thumbnail
        };
        const res = await fetch('/api/getanything/download', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const resp = await res.json();
        if (!resp.success) {
          throw new Error(resp.error || 'Failed to start download');
        }

        // Reset Omnibox input
        const input = document.getElementById('getanything-input');
        if (input) input.value = '';
        card.style.display = 'none';

        // Load downloads and start polling
        loadDownloads();
        startPolling();

        if (window.uiModule && window.uiModule.showToast) {
          window.uiModule.showToast('Download started');
        }
      } catch (err) {
        alert(err.message || 'Failed to start download');
      } finally {
        dlBtn.disabled = false;
        dlBtn.innerHTML = `
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          <span>Download Now</span>
        `;
      }
    });
  }
}

// ── DOM Initialization ─────────────────────────────────────────────────────
export function initGetAnything() {
  const container = document.getElementById('getanything-container');
  if (!container) return;

  const input = document.getElementById('getanything-input');
  const analyzeBtn = document.getElementById('getanything-analyze-btn');
  const pasteBtn = document.getElementById('getanything-paste-btn');
  const clearInputBtn = document.getElementById('getanything-clear-input-btn');
  const platformLabel = document.getElementById('getanything-platform-label');
  const clearHistoryBtn = document.getElementById('getanything-clear-history-btn');

  // URL input handler with debounce
  if (input) {
    input.addEventListener('input', () => {
      const val = input.value.trim();
      if (clearInputBtn) {
        clearInputBtn.style.display = val ? 'flex' : 'none';
      }
      clearTimeout(_detectTimer);
      _detectTimer = setTimeout(async () => {
        if (!val) {
          if (platformLabel) platformLabel.textContent = 'Auto-Detect';
          return;
        }
        try {
          const res = await fetch('/api/getanything/detect', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: val })
          });
          const d = await res.json();
          if (d.success && d.platform && platformLabel) {
            platformLabel.textContent = d.platform.name;
          }
        } catch (_) {}
      }, 300);
    });

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const val = input.value.trim();
        if (val) analyzeUrl(val);
      }
    });
  }

  // Paste from clipboard button
  if (pasteBtn && input) {
    pasteBtn.addEventListener('click', async () => {
      try {
        const text = await navigator.clipboard.readText();
        if (text) {
          input.value = text.trim();
          input.dispatchEvent(new Event('input'));
          analyzeUrl(text.trim());
        }
      } catch (e) {
        input.focus();
      }
    });
  }

  // Clear input
  if (clearInputBtn && input) {
    clearInputBtn.addEventListener('click', () => {
      input.value = '';
      clearInputBtn.style.display = 'none';
      if (platformLabel) platformLabel.textContent = 'Auto-Detect';
      const card = document.getElementById('getanything-preview-card');
      if (card) card.style.display = 'none';
    });
  }

  // Analyze button
  if (analyzeBtn && input) {
    analyzeBtn.addEventListener('click', () => {
      const val = input.value.trim();
      if (val) analyzeUrl(val);
    });
  }

  // Clear history button
  if (clearHistoryBtn) {
    clearHistoryBtn.addEventListener('click', async () => {
      if (confirm('Clear finished downloads from history?')) {
        await fetch('/api/getanything/clear-history', { method: 'POST' });
        loadDownloads();
      }
    });
  }

  // Update engine button
  const updateEngineBtn = document.getElementById('anyget-update-engine-btn');
  if (updateEngineBtn) {
    updateEngineBtn.addEventListener('click', () => {
      updateEngine();
    });
  }

  // Install / repair FFmpeg button
  const installFfmpegBtn = document.getElementById('anyget-install-ffmpeg-btn');
  if (installFfmpegBtn) {
    installFfmpegBtn.addEventListener('click', () => {
      installFFmpeg();
    });
  }

  // Initial load of system status
  loadSystemStatus();
}

// ── System Maintenance & 1-Click Update ────────────────────────────────────
async function loadSystemStatus() {
  const versionBadge = document.getElementById('anyget-engine-version-badge');
  const ffmpegBadge = document.getElementById('anyget-ffmpeg-badge');
  const ffmpegBtn = document.getElementById('anyget-install-ffmpeg-btn');

  try {
    const res = await fetch('/api/getanything/system/status');
    const data = await res.json();
    if (!data.success) return;

    if (versionBadge && data.engine) {
      versionBadge.textContent = `v${data.engine.version}`;
      versionBadge.className = 'getanything-badge badge-success';
    }

    if (ffmpegBadge && data.ffmpeg) {
      if (data.ffmpeg.installed) {
        ffmpegBadge.textContent = 'Installed (4K & MP3 Ready)';
        ffmpegBadge.className = 'getanything-badge badge-success';
        if (ffmpegBtn) {
          ffmpegBtn.style.display = 'none';
        }
      } else {
        ffmpegBadge.textContent = 'Not Installed (Standard Mode)';
        ffmpegBadge.className = 'getanything-badge badge-muted';
        if (ffmpegBtn) {
          ffmpegBtn.style.display = 'inline-flex';
        }
      }
    }
  } catch (err) {
    console.warn('[Anyget] Failed to load system status:', err);
  }
}

async function installFFmpeg() {
  const btn = document.getElementById('anyget-install-ffmpeg-btn');
  const msgBox = document.getElementById('anyget-system-status-msg');

  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<div class="getanything-spinner"></div><span>Installing...</span>`;
  }

  if (msgBox) {
    msgBox.style.display = 'block';
    msgBox.style.background = 'color-mix(in srgb, var(--accent, #e06c75) 15%, transparent)';
    msgBox.style.color = 'var(--fg, #e6edf3)';
    msgBox.style.border = '1px solid color-mix(in srgb, var(--accent, #e06c75) 30%, transparent)';
    msgBox.textContent = 'Installing FFmpeg automatically... This may take a few moments.';
  }

  try {
    const res = await fetch('/api/getanything/system/install-ffmpeg', { method: 'POST' });
    const data = await res.json();

    if (data.success) {
      if (msgBox) {
        msgBox.style.background = 'color-mix(in srgb, #10b981 15%, transparent)';
        msgBox.style.color = '#10b981';
        msgBox.style.border = '1px solid color-mix(in srgb, #10b981 30%, transparent)';
        msgBox.textContent = data.message;
      }
      if (window.uiModule && window.uiModule.showToast) {
        window.uiModule.showToast(data.message);
      }
      loadSystemStatus();
    } else {
      throw new Error(data.message || 'Failed to install FFmpeg');
    }
  } catch (err) {
    if (msgBox) {
      msgBox.style.background = 'color-mix(in srgb, #ef4444 15%, transparent)';
      msgBox.style.color = '#ef4444';
      msgBox.style.border = '1px solid color-mix(in srgb, #ef4444 30%, transparent)';
      msgBox.textContent = `Installation failed: ${err.message}`;
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
        <span>Install FFmpeg</span>
      `;
    }
  }
}

async function updateEngine() {
  const btn = document.getElementById('anyget-update-engine-btn');
  const msgBox = document.getElementById('anyget-system-status-msg');

  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<div class="getanything-spinner"></div><span>Updating...</span>`;
  }

  if (msgBox) {
    msgBox.style.display = 'block';
    msgBox.style.background = 'color-mix(in srgb, var(--accent, #e06c75) 15%, transparent)';
    msgBox.style.color = 'var(--fg, #e6edf3)';
    msgBox.style.border = '1px solid color-mix(in srgb, var(--accent, #e06c75) 30%, transparent)';
    msgBox.textContent = 'Updating extractor engine to latest release... Please wait.';
  }

  try {
    const res = await fetch('/api/getanything/system/update-engine', { method: 'POST' });
    const data = await res.json();

    if (data.success) {
      if (msgBox) {
        msgBox.style.background = 'color-mix(in srgb, #10b981 15%, transparent)';
        msgBox.style.color = '#10b981';
        msgBox.style.border = '1px solid color-mix(in srgb, #10b981 30%, transparent)';
        msgBox.textContent = data.message;
      }
      if (window.uiModule && window.uiModule.showToast) {
        window.uiModule.showToast(data.message);
      }
      loadSystemStatus();
    } else {
      throw new Error(data.error || 'Failed to update engine');
    }
  } catch (err) {
    if (msgBox) {
      msgBox.style.background = 'color-mix(in srgb, #ef4444 15%, transparent)';
      msgBox.style.color = '#ef4444';
      msgBox.style.border = '1px solid color-mix(in srgb, #ef4444 30%, transparent)';
      msgBox.textContent = `Update failed: ${err.message}`;
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
        <span>Update Engine</span>
      `;
    }
  }
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Delegated global click listener: guarantees opening Anyget even if topbar re-renders
if (typeof document !== 'undefined') {
  document.addEventListener('click', (e) => {
    const trigger = e.target.closest('#topbar-getanything-btn');
    if (trigger) {
      e.preventDefault();
      e.stopPropagation();
      openPanel();
    }
  });
}

// Auto-register on window
window.getAnythingModule = {
  openPanel,
  closePanel,
  togglePanel,
  isOpen,
  initGetAnything
};

// Initialize after DOM load
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initGetAnything);
} else {
  initGetAnything();
}
