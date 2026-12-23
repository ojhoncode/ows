// ============================================
// Drawing Board Panel — sidebar app for drawing
// and sketching (touch-optimized).
// ============================================

import * as Modals from './modalManager.js';
import { makeWindowDraggable } from './windowDrag.js';

// Inject CSS
if (!document.querySelector('link[href*="/static/css/draw.css"]')) {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '/static/css/draw.css?v=20261130glass1';
  document.head.appendChild(link);
}

// Logical dimensions
const CSS_W = 600;
const CSS_H = 360;

const API_BASE = window.location.origin;

let _open = false;
let _canvas = null;
let _ctx = null;
let _undoStack = [];
const UNDO_LIMIT = 30;

let _editingDocId = null;
let _editingDocTitle = '';


// Tools & Drawing State
let _mode = 'pen'; // 'pen' | 'eraser' | 'text-s'|'text-m'|'text-l' | 'line-s'|'line-m'|'line-l' | 'circle-s'|'circle-m'|'circle-l' | 'rect-s'|'rect-m'|'rect-l'
let _drawing = false;
let _lastPos = null;
let _shapeSnapshot = null;
let _preEraseColor = '#e06c75'; // default red accent
let _activeTextInput = null;

let _bgMode = 'transparent'; // 'transparent' | 'solid'
let _bgColor = '#ffffff';

const TEXT_SIZES = { 's': 16, 'm': 26, 'l': 40 };
const SHAPE_WIDTHS = { 's': 2, 'm': 5, 'l': 10 };

function _getExportCanvas(format = 'png') {
  if (!_canvas) return null;
  const isJpg = format === 'jpg' || format === 'jpeg';
  const requiresBg = isJpg || _bgMode === 'solid';

  if (!requiresBg) {
    return _canvas;
  }

  const tempCanvas = document.createElement('canvas');
  tempCanvas.width = _canvas.width;
  tempCanvas.height = _canvas.height;
  const tCtx = tempCanvas.getContext('2d');

  const fillCol = _bgMode === 'solid' ? _bgColor : '#ffffff';
  tCtx.fillStyle = fillCol;
  tCtx.fillRect(0, 0, tempCanvas.width, tempCanvas.height);

  tCtx.drawImage(_canvas, 0, 0);
  return tempCanvas;
}

// ---------------------------------------------------------------------------
// Modal Builder
// ---------------------------------------------------------------------------

function _buildModal() {
  const modal = document.createElement('div');
  modal.id = 'draw-modal';
  modal.className = 'modal hidden';

  modal.innerHTML = `
    <div class="modal-content draw-modal-content" role="dialog" aria-label="Drawing Board">
      <div class="modal-header draw-header">
        <div class="draw-header-left">
          <div class="draw-title-icon-badge" aria-hidden="true">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 20h9"/>
              <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>
            </svg>
          </div>
          <h4 class="modal-title">
            <span class="draw-title-text">Drawing Board</span>
          </h4>
        </div>

        <div class="draw-header-actions">
          <div class="draw-action-capsule draw-history-capsule" title="Canvas History">
            <button type="button" class="draw-btn draw-btn-icon" id="draw-undo" title="Urungkan (Undo)">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 14 4 9 9 4"/><path d="M4 9h11a5 5 0 0 1 5 5v0a5 5 0 0 1-5 5H9"/></svg>
            </button>
            <button type="button" class="draw-btn draw-btn-icon" id="draw-clear" title="Bersihkan Canvas">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
            </button>
          </div>

          <div class="draw-header-separator"></div>

          <button type="button" class="draw-btn draw-btn-action draw-btn-save" id="draw-save-doc" title="Simpan ke Dokumen" aria-label="Simpan ke Dokumen">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>
          </button>

          <div class="draw-dropdown-wrap">
            <button type="button" class="draw-btn draw-btn-action draw-btn-export" id="draw-download-menu-btn" title="Ekspor Gambar (PNG / JPG)" aria-label="Ekspor Gambar (PNG / JPG)">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
            </button>
            <div class="draw-dropdown-menu hidden" id="draw-download-menu">
              <button type="button" class="draw-menu-item" id="draw-dl-png">
                <span class="draw-menu-icon-wrap">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
                </span>
                <div class="draw-menu-text-wrap">
                  <span class="draw-menu-item-title">Format PNG</span>
                  <span class="draw-menu-item-sub">Transparan & lossless</span>
                </div>
              </button>
              <button type="button" class="draw-menu-item" id="draw-dl-jpg">
                <span class="draw-menu-icon-wrap">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
                </span>
                <div class="draw-menu-text-wrap">
                  <span class="draw-menu-item-title">Format JPG</span>
                  <span class="draw-menu-item-sub">Cocok untuk foto & sketsa</span>
                </div>
              </button>
            </div>
          </div>
        </div>

        <div class="draw-window-controls">
          <button type="button" class="modal-minimize-btn draw-btn-icon" id="minimize-draw-modal" title="Minimize" aria-label="Minimize">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="6" y1="12" x2="18" y2="12"/></svg>
          </button>
          <button type="button" class="close-btn draw-btn-icon" id="close-draw-modal" title="Tutup" aria-label="Tutup">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
      </div>

      <div class="modal-body draw-body" id="draw-body">
        <div class="draw-canvas-wrap" id="draw-canvas-wrap">
          <canvas class="draw-canvas" id="draw-canvas-el" width="${CSS_W}" height="${CSS_H}"></canvas>

          <!-- Centered Text Watermark Popup Overlay -->
          <div class="draw-wm-popover hidden" id="draw-watermark-menu">
            <div class="draw-wm-header">
              <div class="draw-wm-title">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
                <span>Watermark Transparan</span>
              </div>
              <button type="button" id="draw-wm-close" class="draw-btn draw-btn-icon" title="Tutup">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
              </button>
            </div>
            <div class="draw-wm-field">
              <label class="draw-wm-label" for="draw-wm-text">Teks Watermark</label>
              <textarea id="draw-wm-text" class="draw-wm-input" rows="2" placeholder="Tulis teks watermark...">DOKUMEN PENGADAAN</textarea>
            </div>
            <div class="draw-wm-field">
              <label class="draw-wm-label">Gaya Layout</label>
              <div class="draw-wm-style-group" id="draw-wm-style-group">
                <button type="button" class="draw-wm-style-btn active" data-style="diagonal">Diagonal</button>
                <button type="button" class="draw-wm-style-btn" data-style="tiled">Tiled Grid</button>
                <button type="button" class="draw-wm-style-btn" data-style="center">Center</button>
              </div>
            </div>
            <div class="draw-wm-field">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <label class="draw-wm-label" for="draw-wm-fontsize">Ukuran Font</label>
                <span id="draw-wm-fontsize-val" class="draw-wm-label" style="font-weight:700;">32px</span>
              </div>
              <div class="draw-wm-slider-wrap">
                <input type="range" id="draw-wm-fontsize" class="draw-wm-slider" min="12" max="96" value="32" />
              </div>
            </div>
            <div class="draw-wm-field">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <label class="draw-wm-label" for="draw-wm-opacity">Transparansi</label>
                <span id="draw-wm-opacity-val" class="draw-wm-label" style="font-weight:700;">20%</span>
              </div>
              <div class="draw-wm-slider-wrap">
                <input type="range" id="draw-wm-opacity" class="draw-wm-slider" min="5" max="70" value="20" />
              </div>
            </div>
            <button type="button" id="draw-wm-apply" class="draw-wm-apply-btn">Terapkan Watermark</button>
          </div>
        </div>

        <!-- Floating Tactical Toolbar -->
        <div class="draw-toolbar">
          <!-- Pod 1: Freehand Tools -->
          <div class="draw-toolbar-segment" data-segment="draw">
            <button type="button" class="draw-btn active" id="draw-brush" title="Kuas / Pen">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.06 11.9l8.07-8.06a2.85 2.85 0 1 1 4.03 4.03l-8.06 8.08"/><path d="M7.07 14.94c-1.66 0-3 1.35-3 3.02 0 1.33-2.5 1.52-2 2.02 1.08 1.1 2.49 2.02 4 2.02 2.2 0 4-1.8 4-4.04 0-1.67-1.34-3.02-3-3.02z"/></svg>
            </button>
            <button type="button" class="draw-btn" id="draw-eraser" title="Penghapus">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/></svg>
            </button>
          </div>

          <div class="draw-toolbar-divider"></div>

          <!-- Pod 2: Shapes & Text -->
          <div class="draw-toolbar-segment" data-segment="shapes">
            <div class="draw-btn-wrap">
              <button type="button" class="draw-btn" id="draw-text" title="Teks (klik untuk ubah ukuran)">
                <span class="draw-tool-icon-text">T</span>
                <span class="draw-tool-badge" id="draw-text-badge"></span>
              </button>
            </div>
            <div class="draw-btn-wrap">
              <button type="button" class="draw-btn" id="draw-line" title="Garis lurus (klik untuk ubah ketebalan)">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="20" x2="20" y2="4"/></svg>
                <span class="draw-tool-badge" id="draw-line-badge"></span>
              </button>
            </div>
            <div class="draw-btn-wrap">
              <button type="button" class="draw-btn" id="draw-circle" title="Lingkaran (klik untuk ubah border)">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="9"/></svg>
                <span class="draw-tool-badge" id="draw-circle-badge"></span>
              </button>
            </div>
            <div class="draw-btn-wrap">
              <button type="button" class="draw-btn" id="draw-rect" title="Persegi / Kotak (klik untuk ubah border)">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="3" y="3" width="18" height="18" rx="2"/></svg>
                <span class="draw-tool-badge" id="draw-rect-badge"></span>
              </button>
            </div>
            <div class="draw-btn-wrap">
              <button type="button" class="draw-btn" id="draw-watermark-btn" title="Watermark Transparan">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2"/>
                  <path d="M7 15l10-6"/>
                  <path d="M7 9l4 4"/>
                </svg>
              </button>
            </div>
          </div>

          <div class="draw-toolbar-divider"></div>

          <!-- Pod 3: Color Cluster (Custom Dial + Quick Preset Swatches) -->
          <div class="draw-color-cluster" title="Pilih warna coretan">
            <div class="draw-color-dial-wrap" title="Palet warna kustom">
              <span class="draw-color-dial-disc" id="draw-color-disc" style="background:#e06c75;"></span>
              <input type="color" class="draw-color-input" id="draw-color" title="Custom color picker" value="#e06c75" />
            </div>
            <div class="draw-color-swatches" id="draw-color-swatches">
              <button type="button" class="draw-swatch active" data-color="#e06c75" style="--swatch-c:#e06c75;" title="Crimson"></button>
              <button type="button" class="draw-swatch" data-color="#61afef" style="--swatch-c:#61afef;" title="Sky Blue"></button>
              <button type="button" class="draw-swatch" data-color="#98c379" style="--swatch-c:#98c379;" title="Emerald"></button>
              <button type="button" class="draw-swatch" data-color="#e5c07b" style="--swatch-c:#e5c07b;" title="Amber"></button>
              <button type="button" class="draw-swatch" data-color="#ffffff" style="--swatch-c:#ffffff;" title="White"></button>
              <button type="button" class="draw-swatch" data-color="#1e1e24" style="--swatch-c:#1e1e24;" title="Dark"></button>
            </div>
          </div>

          <div class="draw-toolbar-divider"></div>

          <!-- Pod 4: Brush Size Scrubber -->
          <div class="draw-size-cluster" title="Ketebalan kuas / garis">
            <div class="draw-size-track-wrap">
              <input type="range" class="draw-size-slider" id="draw-size" min="1" max="24" value="3" title="Brush Size" />
            </div>
            <span class="draw-size-preview" id="draw-size-val">3px</span>
          </div>

          <div class="draw-toolbar-divider"></div>

          <!-- Pod 5: Canvas Background Cluster -->
          <div class="draw-bg-cluster" title="Warna latar canvas">
            <span class="draw-bg-label">BG</span>
            <div class="draw-bg-dial-wrap" title="Pilih warna background solid">
              <span class="draw-bg-dial-disc" id="draw-bg-disc" style="background:#ffffff;"></span>
              <input type="color" class="draw-color-input" id="draw-bg-color" title="Pilih Warna Background" value="#ffffff" />
            </div>
            <button type="button" class="draw-btn draw-btn-icon" id="draw-bg-clear" title="Reset ke Background Transparan" style="display:none;">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
        </div>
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
      minWidth: 380,
      minHeight: 360,
      enableResize: true,
      resizeStorageKey: 'winsize-draw-modal',
    });
  }

  modal.querySelector('#close-draw-modal')?.addEventListener('click', closePanel);

  _initDrawing(modal);

  return modal;
}

// ---------------------------------------------------------------------------
// Drawing logic
// ---------------------------------------------------------------------------

function _initDrawing(modal) {
  _canvas = modal.querySelector('#draw-canvas-el');
  _ctx = _canvas.getContext('2d');

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  _canvas.style.width = '100%';
  _canvas.style.height = 'auto';
  _canvas.style.aspectRatio = CSS_W + ' / ' + CSS_H;
  _canvas.width = CSS_W * dpr;
  _canvas.height = CSS_H * dpr;

  _ctx.scale(dpr, dpr);
  _ctx.clearRect(0, 0, CSS_W, CSS_H);
  _ctx.lineCap = 'round';
  _ctx.lineJoin = 'round';

  _undoStack = [];

  const colorInput = modal.querySelector('#draw-color');
  const colorDisc = modal.querySelector('#draw-color-disc');
  const swatches = modal.querySelectorAll('.draw-swatch');

  const _syncColorDisc = (col) => {
    if (colorDisc) colorDisc.style.backgroundColor = col || '#e06c75';
    swatches.forEach(sw => {
      sw.classList.toggle('active', (sw.dataset.color || '').toLowerCase() === (col || '').toLowerCase());
    });
  };

  if (colorInput && window.attachColorPicker) {
    window.attachColorPicker(colorInput);
  }

  colorInput?.addEventListener('input', () => {
    _syncColorDisc(colorInput.value);
    if (_mode === 'eraser') _setMode('pen');
  });
  colorInput?.addEventListener('change', () => {
    _syncColorDisc(colorInput.value);
  });

  swatches.forEach(sw => {
    sw.addEventListener('click', (e) => {
      e.stopPropagation();
      const col = sw.dataset.color;
      if (!col) return;
      if (colorInput) colorInput.value = col;
      _syncColorDisc(col);
      if (_mode === 'eraser') {
        _setMode('pen');
      } else {
        _preEraseColor = col;
      }
    });
  });

  const sizeInput = modal.querySelector('#draw-size');
  const sizeVal = modal.querySelector('#draw-size-val');
  sizeInput?.addEventListener('input', () => {
    if (sizeVal) sizeVal.textContent = sizeInput.value + 'px';
  });

  const bgColorInput = modal.querySelector('#draw-bg-color');
  const bgDisc = modal.querySelector('#draw-bg-disc');
  const bgClearBtn = modal.querySelector('#draw-bg-clear');
  const wrapEl = modal.querySelector('#draw-canvas-wrap');

  const _syncBgDisc = (col) => {
    if (bgDisc) bgDisc.style.backgroundColor = col || '#ffffff';
  };

  if (bgColorInput && window.attachColorPicker) {
    window.attachColorPicker(bgColorInput);
  }

  const _applyBgColor = (col) => {
    _bgMode = 'solid';
    _bgColor = col || '#ffffff';
    if (wrapEl) {
      wrapEl.style.backgroundColor = _bgColor;
      wrapEl.style.backgroundImage = 'none';
    }
    _syncBgDisc(_bgColor);
    if (bgClearBtn) bgClearBtn.style.display = 'inline-flex';
  };

  bgColorInput?.addEventListener('input', () => _applyBgColor(bgColorInput.value));
  bgColorInput?.addEventListener('change', () => _applyBgColor(bgColorInput.value));

  bgClearBtn?.addEventListener('click', () => {
    _bgMode = 'transparent';
    if (wrapEl) {
      wrapEl.style.backgroundColor = 'var(--bg, #ffffff)';
      wrapEl.style.backgroundImage = '';
    }
    _syncBgDisc('transparent');
    if (bgClearBtn) bgClearBtn.style.display = 'none';
  });

  // Wire buttons
  const brushBtn = modal.querySelector('#draw-brush');
  const eraserBtn = modal.querySelector('#draw-eraser');
  const textBtn = modal.querySelector('#draw-text');
  const lineBtn = modal.querySelector('#draw-line');
  const circleBtn = modal.querySelector('#draw-circle');
  const rectBtn = modal.querySelector('#draw-rect');
  const undoBtn = modal.querySelector('#draw-undo');
  const clearBtn = modal.querySelector('#draw-clear');
  const saveDocBtn = modal.querySelector('#draw-save-doc');
  const dlMenuBtn = modal.querySelector('#draw-download-menu-btn');
  const dlMenu = modal.querySelector('#draw-download-menu');
  const dlPngBtn = modal.querySelector('#draw-dl-png');
  const dlJpgBtn = modal.querySelector('#draw-dl-jpg');

  dlMenuBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    dlMenu?.classList.toggle('hidden');
  });

  const _closeDlMenu = () => dlMenu?.classList.add('hidden');

  dlPngBtn?.addEventListener('click', () => {
    _closeDlMenu();
    if (_activeTextInput) _activeTextInput.blur();
    const expCanvas = _getExportCanvas('png');
    if (!expCanvas) return;
    const link = document.createElement('a');
    link.download = 'sketch.png';
    link.href = expCanvas.toDataURL('image/png');
    link.click();
  });

  dlJpgBtn?.addEventListener('click', () => {
    _closeDlMenu();
    if (_activeTextInput) _activeTextInput.blur();
    const expCanvas = _getExportCanvas('jpg');
    if (!expCanvas) return;
    const link = document.createElement('a');
    link.download = 'sketch.jpg';
    link.href = expCanvas.toDataURL('image/jpeg', 0.92);
    link.click();
  });

  window.addEventListener('click', (e) => {
    if (dlMenu && !dlMenu.classList.contains('hidden')) {
      if (!dlMenu.contains(e.target) && !dlMenuBtn.contains(e.target)) {
        _closeDlMenu();
      }
    }
  });

  const _setMode = (nextMode) => {
    const wasEraser = _mode === 'eraser';
    _mode = nextMode;
    const isEraser = nextMode === 'eraser';
    const isPen = nextMode === 'pen';
    const isText = nextMode.startsWith('text-');
    const isLine = nextMode.startsWith('line-');
    const isCircle = nextMode.startsWith('circle-');
    const isRect = nextMode.startsWith('rect-');

    if (isEraser && !wasEraser && colorInput) {
      _preEraseColor = colorInput.value;
      colorInput.value = '#ffffff';
      _syncColorDisc('#ffffff');
    } else if (!isEraser && wasEraser && colorInput) {
      colorInput.value = _preEraseColor;
      _syncColorDisc(_preEraseColor);
    }

    brushBtn?.classList.toggle('active', isPen);
    eraserBtn?.classList.toggle('active', isEraser);
    textBtn?.classList.toggle('active', isText);
    lineBtn?.classList.toggle('active', isLine);
    circleBtn?.classList.toggle('active', isCircle);
    rectBtn?.classList.toggle('active', isRect);

    // Badge sizes
    const tBadge = modal.querySelector('#draw-text-badge');
    if (tBadge) tBadge.textContent = isText ? nextMode.slice(-1).toUpperCase() : '';
    const lBadge = modal.querySelector('#draw-line-badge');
    if (lBadge) lBadge.textContent = isLine ? nextMode.slice(-1).toUpperCase() : '';
    const cBadge = modal.querySelector('#draw-circle-badge');
    if (cBadge) cBadge.textContent = isCircle ? nextMode.slice(-1).toUpperCase() : '';
    const rBadge = modal.querySelector('#draw-rect-badge');
    if (rBadge) rBadge.textContent = isRect ? nextMode.slice(-1).toUpperCase() : '';

    _canvas.style.cursor = isText ? 'text' : 'crosshair';
  };

  const _cycle = (prefix) => {
    const seq = ['s', 'm', 'l'];
    if (!_mode.startsWith(prefix)) return prefix + 's';
    const cur = _mode.slice(-1);
    const next = seq[seq.indexOf(cur) + 1];
    return next ? prefix + next : 'pen';
  };

  brushBtn?.addEventListener('click', () => _setMode('pen'));
  eraserBtn?.addEventListener('click', () => _setMode('eraser'));
  textBtn?.addEventListener('click', () => _setMode(_cycle('text-')));
  lineBtn?.addEventListener('click', () => _setMode(_cycle('line-')));
  circleBtn?.addEventListener('click', () => _setMode(_cycle('circle-')));
  rectBtn?.addEventListener('click', () => _setMode(_cycle('rect-')));

  undoBtn?.addEventListener('click', () => _undo());
  clearBtn?.addEventListener('click', () => {
    if (confirm('Clear the canvas? This cannot be undone.')) {
      _snapshot();
      _ctx.clearRect(0, 0, CSS_W, CSS_H);
    }
  });

  const minBtn = modal.querySelector('#minimize-draw-modal');
  minBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    Modals.minimize('draw-modal');
  });

  // Text Watermark Popover Wiring
  const wmBtn = modal.querySelector('#draw-watermark-btn');
  const wmMenu = modal.querySelector('#draw-watermark-menu');
  const wmTextInput = modal.querySelector('#draw-wm-text');
  const wmFontSizeInput = modal.querySelector('#draw-wm-fontsize');
  const wmFontSizeVal = modal.querySelector('#draw-wm-fontsize-val');
  const wmOpacityInput = modal.querySelector('#draw-wm-opacity');
  const wmOpacityVal = modal.querySelector('#draw-wm-opacity-val');
  const wmStyleBtns = modal.querySelectorAll('.draw-wm-style-btn');
  const wmApplyBtn = modal.querySelector('#draw-wm-apply');
  let _wmStyle = 'diagonal';

  wmBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    wmMenu?.classList.toggle('hidden');
  });

  wmFontSizeInput?.addEventListener('input', () => {
    if (wmFontSizeVal) wmFontSizeVal.textContent = wmFontSizeInput.value + 'px';
  });

  wmOpacityInput?.addEventListener('input', () => {
    if (wmOpacityVal) wmOpacityVal.textContent = wmOpacityInput.value + '%';
  });

  wmStyleBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      wmStyleBtns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      _wmStyle = btn.dataset.style || 'diagonal';
    });
  });

  const wmCloseBtn = modal.querySelector('#draw-wm-close');
  wmCloseBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    _closeWmMenu();
  });

  const _closeWmMenu = () => wmMenu?.classList.add('hidden');

  function _splitWatermarkText(rawText) {
    if (!rawText) return ['DOKUMEN PENGADAAN'];
    const trimmed = rawText.trim();
    if (trimmed.includes('\n')) {
      const lines = trimmed.split('\n').map(s => s.trim()).filter(Boolean);
      return lines.length ? lines : [trimmed];
    }
    const words = trimmed.split(/\s+/);
    if (words.length >= 2 && trimmed.length > 14) {
      let mid = trimmed.length / 2;
      let bestIdx = 1;
      let minDiff = Infinity;
      let currentLen = 0;
      for (let i = 0; i < words.length - 1; i++) {
        currentLen += words[i].length + (i > 0 ? 1 : 0);
        let diff = Math.abs(currentLen - mid);
        if (diff < minDiff) {
          minDiff = diff;
          bestIdx = i + 1;
        }
      }
      const line1 = words.slice(0, bestIdx).join(' ');
      const line2 = words.slice(bestIdx).join(' ');
      return [line1, line2];
    }
    return [trimmed];
  }

  wmApplyBtn?.addEventListener('click', () => {
    const rawText = (wmTextInput?.value || 'DOKUMEN PENGADAAN').trim();
    if (!rawText) return;
    const lines = _splitWatermarkText(rawText);
    const opacityPct = Number(wmOpacityInput?.value || 20);
    const fontSize = Number(wmFontSizeInput?.value || 32);

    _snapshot();
    _ctx.save();
    _ctx.globalCompositeOperation = 'source-over';
    _ctx.globalAlpha = opacityPct / 100;

    const baseColor = colorInput?.value || '#666666';
    _ctx.fillStyle = baseColor;
    _ctx.textAlign = 'center';
    _ctx.textBaseline = 'middle';
    _ctx.font = `bold ${fontSize}px sans-serif`;

    const lh = fontSize * 1.25;
    const totalH = (lines.length - 1) * lh;

    const renderLinesAt = (centerX, centerY) => {
      const startY = centerY - (totalH / 2);
      lines.forEach((lineStr, idx) => {
        _ctx.fillText(lineStr.toUpperCase(), centerX, startY + (idx * lh));
      });
    };

    if (_wmStyle === 'diagonal') {
      _ctx.translate(CSS_W / 2, CSS_H / 2);
      _ctx.rotate(-Math.PI / 6);
      renderLinesAt(0, 0);
    } else if (_wmStyle === 'tiled') {
      _ctx.rotate(-Math.PI / 6);
      const maxLen = Math.max(...lines.map(l => l.length));
      const stepX = Math.max(140, maxLen * fontSize * 0.7);
      const stepY = Math.max(50, fontSize * (lines.length > 1 ? 2.8 : 2.2));
      for (let y = -CSS_H * 2; y < CSS_H * 3; y += stepY) {
        for (let x = -CSS_W * 2; x < CSS_W * 3; x += stepX) {
          const shiftX = Math.floor(y / stepY) % 2 ? (stepX * 0.3) : 0;
          renderLinesAt(x + shiftX, y);
        }
      }
    } else if (_wmStyle === 'center') {
      renderLinesAt(CSS_W / 2, CSS_H / 2);
    }

    _ctx.restore();
    _closeWmMenu();

    if (window.uiModule) {
      window.uiModule.showToast('Text watermark berhasil diterapkan!');
    }
  });

  window.addEventListener('click', (e) => {
    if (wmMenu && !wmMenu.classList.contains('hidden')) {
      if (!wmMenu.contains(e.target) && !wmBtn.contains(e.target)) {
        _closeWmMenu();
      }
    }
  });



  saveDocBtn?.addEventListener('click', async () => {
    if (_activeTextInput) _activeTextInput.blur();
    saveDocBtn.disabled = true;
    saveDocBtn.classList.add('is-saving');

    try {
      const expCanvas = _getExportCanvas('png');
      const imageUrl = await _uploadCanvasAsPng(expCanvas);
      if (!imageUrl) {
        if (window.uiModule) window.uiModule.showError('Failed to upload drawing');
        return;
      }

      if (_editingDocId) {
        // Update existing document
        const res = await fetch(`${API_BASE}/api/document/${_editingDocId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({
            content: imageUrl,
            force_version: true,
            summary: 'Updated sketch'
          })
        });

        if (!res.ok) throw new Error('Save failed');

        if (window.documentModule && window.documentModule.loadDocument) {
          await window.documentModule.loadDocument(_editingDocId);
        }
        if (window.uiModule) window.uiModule.showToast('Drawing updated successfully!');
      } else {
        // Save new document
        const title = window.prompt("Enter drawing name:", "Sketch " + new Date().toLocaleDateString());
        if (!title) return;

        const res = await fetch(`${API_BASE}/api/document`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({
            title: title,
            language: 'drawing',
            content: imageUrl
          })
        });

        if (!res.ok) throw new Error('Create failed');
        const created = await res.json();

        _editingDocId = created.id;
        _editingDocTitle = created.title;

        // Update title in header
        const titleEl = modal.querySelector('.modal-title');
        if (titleEl) {
          titleEl.innerHTML = `
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 20h9"/>
              <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>
            </svg>
            Edit: ${created.title}
          `;
        }

        if (window.documentModule && window.documentModule.loadDocument) {
          await window.documentModule.loadDocument(created.id);
        }
        if (window.uiModule) window.uiModule.showToast('Drawing saved to Documents!');
      }
    } catch (e) {
      console.error('Failed to save drawing:', e);
      if (window.uiModule) window.uiModule.showError('Failed to save drawing');
    } finally {
      saveDocBtn.disabled = false;
      saveDocBtn.classList.remove('is-saving');
    }
  });


  // Pointer Event listeners for touch/stylus/mouse
  const _pos = (e) => {
    const r = _canvas.getBoundingClientRect();
    const sx = CSS_W / r.width;
    const sy = CSS_H / r.height;
    return {
      x: (e.clientX - r.left) * sx,
      y: (e.clientY - r.top) * sy
    };
  };

  const _snapshot = () => {
    try {
      _undoStack.push(_ctx.getImageData(0, 0, _canvas.width, _canvas.height));
      if (_undoStack.length > UNDO_LIMIT) _undoStack.shift();
    } catch {}
  };

  const _undo = () => {
    const prev = _undoStack.pop();
    if (!prev) return;
    _ctx.save();
    _ctx.setTransform(1, 0, 0, 1, 0, 0);
    _ctx.putImageData(prev, 0, 0);
    _ctx.restore();
  };

  const _openTextInput = (e) => {
    if (_activeTextInput) _activeTextInput.blur();
    const r = _canvas.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const logical = _pos(e);

    const sizeKey = _mode.startsWith('text-') ? _mode.slice(-1) : 'm';
    const sizeCss = TEXT_SIZES[sizeKey] || TEXT_SIZES.m;
    const wrap = modal.querySelector('#draw-canvas-wrap');
    if (!wrap) return;

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'draw-textinput';
    input.placeholder = 'type then Enter';
    const color = colorInput?.value || '#222';
    const maxW = Math.max(120, Math.floor(r.width - px - 4));

    input.style.left = px + 'px';
    input.style.top = Math.max(0, py - sizeCss * 0.7) + 'px';
    input.style.font = `${sizeCss}px Arial, sans-serif`;
    input.style.color = color;
    input.style.maxWidth = maxW + 'px';

    wrap.appendChild(input);
    _activeTextInput = input;

    input.focus();
    let committed = false;
    const commit = () => {
      if (committed) return;
      committed = true;
      const text = input.value;
      if (_activeTextInput === input) _activeTextInput = null;
      input.remove();
      if (!text) return;

      _snapshot();
      _ctx.save();
      _ctx.globalCompositeOperation = 'source-over';
      _ctx.fillStyle = color;
      const sx = CSS_W / r.width;
      const logicalSize = sizeCss * sx;
      _ctx.font = `${logicalSize}px sans-serif`;
      _ctx.textBaseline = 'top';
      _ctx.fillText(text, logical.x, logical.y - logicalSize * 0.7);
      _ctx.restore();
    };

    input.addEventListener('blur', commit);
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); input.blur(); }
      else if (ev.key === 'Escape') { input.value = ''; input.blur(); }
    });
  };

  const _begin = (e) => {
    if (_mode.startsWith('text-')) {
      e.preventDefault();
      _openTextInput(e);
      return;
    }
    _snapshot();
    _lastPos = _pos(e);
    _drawing = true;

    if (_mode.startsWith('line-') || _mode.startsWith('circle-') || _mode.startsWith('rect-')) {
      try { _shapeSnapshot = _ctx.getImageData(0, 0, _canvas.width, _canvas.height); } catch {}
      return;
    }

    _ctx.beginPath();
    _ctx.moveTo(_lastPos.x, _lastPos.y);
  };

  const _move = (e) => {
    if (!_drawing) return;
    e.preventDefault();
    const p = _pos(e);

    if (_mode.startsWith('line-') || _mode.startsWith('circle-') || _mode.startsWith('rect-')) {
      if (_shapeSnapshot) {
        _ctx.save();
        _ctx.setTransform(1, 0, 0, 1, 0, 0);
        _ctx.putImageData(_shapeSnapshot, 0, 0);
        _ctx.restore();
      }
      _ctx.globalCompositeOperation = 'source-over';
      _ctx.strokeStyle = colorInput?.value || '#e06c75';
      const sizeKey = _mode.slice(-1);
      _ctx.lineWidth = SHAPE_WIDTHS[sizeKey] || SHAPE_WIDTHS.m;
      _ctx.beginPath();
      
      if (_mode.startsWith('line-')) {
        _ctx.moveTo(_lastPos.x, _lastPos.y);
        _ctx.lineTo(p.x, p.y);
      } else if (_mode.startsWith('circle-')) {
        const dx = p.x - _lastPos.x;
        const dy = p.y - _lastPos.y;
        const radius = Math.hypot(dx, dy);
        _ctx.arc(_lastPos.x, _lastPos.y, radius, 0, Math.PI * 2);
      } else if (_mode.startsWith('rect-')) {
        const w = p.x - _lastPos.x;
        const h = p.y - _lastPos.y;
        _ctx.rect(_lastPos.x, _lastPos.y, w, h);
      }
      _ctx.stroke();
      return;
    }

    const erasing = _mode === 'eraser';
    _ctx.globalCompositeOperation = erasing ? 'destination-out' : 'source-over';
    _ctx.strokeStyle = erasing ? 'rgba(0,0,0,1)' : (colorInput?.value || '#e06c75');
    _ctx.lineWidth = Number(sizeInput?.value || 3) * (erasing ? 2.5 : 1);
    _ctx.lineTo(p.x, p.y);
    _ctx.stroke();
    _lastPos = p;
  };

  const _end = () => {
    _drawing = false;
    _lastPos = null;
    _shapeSnapshot = null;
  };

  // Modern pointer event handling for mouse & stylus & finger Touchscreen
  _canvas.addEventListener('pointerdown', _begin);
  _canvas.addEventListener('pointermove', _move);
  window.addEventListener('pointerup', _end);
  window.addEventListener('pointercancel', _end);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function openPanel() {
  if (_open) return;
  let modal = document.getElementById('draw-modal');
  if (!modal) modal = _buildModal();

  if (Modals.isRegistered('draw-modal')) {
    if (Modals.isMinimized('draw-modal')) {
      Modals.restore('draw-modal');
      _open = true;
      return;
    }
  } else {
    Modals.register('draw-modal', {
      railBtnId: 'rail-draw',
      sidebarBtnId: 'tool-draw-btn',
      closeFn: () => closePanel(),
      restoreFn: () => {},
    });
    Modals.injectMinimizeButton(modal.querySelector('.modal-content'), 'draw-modal');
  }

  modal.classList.remove('hidden');
  _open = true;
}

export function closePanel() {
  const modal = document.getElementById('draw-modal');
  if (modal) {
    modal.classList.add('hidden');
    modal.classList.remove('modal-minimized');

    // Reset editing state
    _editingDocId = null;
    _editingDocTitle = '';
    const titleEl = modal.querySelector('.modal-title');
    if (titleEl) {
      titleEl.innerHTML = `
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 20h9"/>
          <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>
        </svg>
        Drawing Board
      `;
    }
  }
  _open = false;
}


export function isOpen() {
  return _open;
}

export function togglePanel() {
  if (Modals.isRegistered('draw-modal') && Modals.isMinimized('draw-modal')) {
    Modals.restore('draw-modal');
    _open = true;
    return;
  }
  _open ? closePanel() : openPanel();
}

async function _uploadCanvasAsPng(canvas) {
  if (!canvas) return null;
  const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
  if (!blob) return null;
  const fd = new FormData();
  fd.append('files', blob, 'drawing.png');
  try {
    const res = await fetch(`${API_BASE}/api/upload`, { method: 'POST', body: fd, credentials: 'same-origin' });
    if (!res.ok) return null;
    const data = await res.json();
    const id = data.files?.[0]?.id;
    return id ? `${API_BASE}/api/upload/${id}` : null;
  } catch (e) {
    console.error(e);
    return null;
  }
}

export function editDocumentDrawing(docId, imageUrl, docTitle) {
  _editingDocId = docId;
  _editingDocTitle = docTitle;

  openPanel();

  const checkCanvasReady = () => {
    const canvas = document.getElementById('draw-canvas-el');
    if (canvas) {
      const ctx = canvas.getContext('2d');
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        ctx.clearRect(0, 0, CSS_W, CSS_H);
        try {
          ctx.drawImage(img, 0, 0, CSS_W, CSS_H);
          _undoStack = [ctx.getImageData(0, 0, canvas.width, canvas.height)];
        } catch (e) {
          console.error('Failed to draw image:', e);
        }
      };
      img.src = imageUrl;

      // Update modal title to show editing doc
      const modal = document.getElementById('draw-modal');
      const titleEl = modal?.querySelector('.modal-title');
      if (titleEl) {
        titleEl.innerHTML = `
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 20h9"/>
            <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>
          </svg>
          Edit: ${docTitle}
        `;
      }
    } else {
      setTimeout(checkCanvasReady, 50);
    }
  };
  checkCanvasReady();
}

window.drawModule = { openPanel, closePanel, isOpen, togglePanel, editDocumentDrawing };

