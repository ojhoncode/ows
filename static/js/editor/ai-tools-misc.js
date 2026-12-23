/**
 * Local Quick-Fix, Presets, Text/Watermark & Antigravity AI Adjust wiring.
 * Replaces legacy diffusion-only Harmonize / AI Upscale / Style Transfer tools.
 */
import { state } from './state.js';

const PRESETS = {
  normal:  { brightness: 1.0,  contrast: 1.0,  saturation: 1.0,  hue: 0 },
  vivid:   { brightness: 1.04, contrast: 1.14, saturation: 1.32, hue: 0 },
  warm:    { brightness: 1.03, contrast: 1.05, saturation: 1.1,  hue: -10 },
  cool:    { brightness: 1.0,  contrast: 1.06, saturation: 0.96, hue: 12 },
  vintage: { brightness: 1.05, contrast: 0.92, saturation: 0.72, hue: -8 },
  matte:   { brightness: 1.07, contrast: 0.88, saturation: 0.86, hue: 0 },
  bw:      { brightness: 1.02, contrast: 1.18, saturation: 0.0,  hue: 0 },
};

function _applyAdjToActiveLayer(adj, { composite, saveState, label }) {
  const layer = state.layers.find((l) => l.id === state.activeLayerId) || state.layers[state.layers.length - 1];
  if (!layer) return false;
  saveState(label || 'Adjust');
  if (!layer.adjustments) layer.adjustments = {};
  layer.adjustments.brightness = adj.brightness ?? 1.0;
  layer.adjustments.contrast = adj.contrast ?? 1.0;
  layer.adjustments.saturation = adj.saturation ?? 1.0;
  layer.adjustments.hue = adj.hue ?? 0;
  layer._adjCache = null;
  composite();
  return true;
}

export function wireAIToolsMisc({
  apiBase, applyImageTool,
  flatten, saveState, fitZoom, composite, createLayer, renderLayerPanel,
  uiModule,
}) {
  // ── Auto Enhance (local PIL) ──
  document.getElementById('ge-auto-enhance-run')?.addEventListener('click', () => {
    applyImageTool('/api/image/auto-enhance', {}, 'Auto Enhanced', document.getElementById('ge-auto-enhance-run'), { busyLabel: 'Memproses…' });
  });

  // ── Denoise (local scipy fallback) ──
  document.getElementById('ge-denoise-run')?.addEventListener('click', () => {
    applyImageTool('/api/image/denoise', { strength: 0.55 }, 'Denoised', document.getElementById('ge-denoise-run'), { busyLabel: 'Menghaluskan…' });
  });

  // ── Portrait Blur Background / Solid Replace (local rembg) ──
  const blurRange = document.getElementById('ge-blurbg-radius');
  const blurLabel = document.getElementById('ge-blurbg-label');
  blurRange?.addEventListener('input', () => {
    if (blurLabel) blurLabel.textContent = `${blurRange.value}px`;
  });
  document.getElementById('ge-blurbg-run')?.addEventListener('click', () => {
    const blur = parseInt(blurRange?.value || '16', 10);
    applyImageTool('/api/image/blur-bg', { blur }, 'Blur BG', document.getElementById('ge-blurbg-run'), { busyLabel: 'Memburamkan…' });
  });
  document.getElementById('ge-replacebg-run')?.addEventListener('click', () => {
    const bg_color = document.getElementById('ge-blurbg-color')?.value || '#1e293b';
    applyImageTool('/api/image/blur-bg', { bg_color }, 'Ganti BG', document.getElementById('ge-replacebg-run'), { busyLabel: 'Mengganti…' });
  });

  // ── Antigravity AI Smart Adjust (non-destructive sliders) ──
  document.getElementById('ge-ai-suggest-run')?.addEventListener('click', async () => {
    const btn = document.getElementById('ge-ai-suggest-run');
    const reasonEl = document.getElementById('ge-ai-suggest-reason');
    if (!btn) return;
    const origHTML = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = 'Menganalisis…';
    if (reasonEl) {
      reasonEl.style.display = 'none';
      reasonEl.textContent = '';
    }
    try {
      const flat = flatten();
      // Downscale preview slightly so `agy` analyzes fast
      const maxDim = 1024;
      let sendCanvas = flat;
      if (Math.max(flat.width, flat.height) > maxDim) {
        const s = maxDim / Math.max(flat.width, flat.height);
        sendCanvas = document.createElement('canvas');
        sendCanvas.width = Math.max(1, Math.round(flat.width * s));
        sendCanvas.height = Math.max(1, Math.round(flat.height * s));
        sendCanvas.getContext('2d').drawImage(flat, 0, 0, sendCanvas.width, sendCanvas.height);
      }
      const imageB64 = sendCanvas.toDataURL('image/png').split(',')[1];
      const res = await fetch(`${apiBase}/api/image/ai-suggest-adjust`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: imageB64 }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.detail || data.error || `HTTP ${res.status}`);
      }
      const adj = data.adjustments || {};
      _applyAdjToActiveLayer(adj, { composite, saveState, label: 'AI Antigravity Adjust' });
      if (adj.sharpen && adj.sharpen >= 15) {
        uiModule?.showToast?.(`Saran AI diterapkan (+sharpen ${adj.sharpen}% tersedia di tool Sharpen).`, 4500);
      } else {
        uiModule?.showToast?.('Saran edit Antigravity diterapkan.', 3500);
      }
      if (reasonEl && data.reason) {
        reasonEl.textContent = data.reason;
        reasonEl.style.display = '';
      }
    } catch (err) {
      uiModule?.showToast?.(`Saran AI gagal: ${err.message}`, 5500);
    } finally {
      btn.disabled = false;
      btn.innerHTML = origHTML;
    }
  });

  // ── Non-destructive Color Presets ──
  document.querySelectorAll('#ge-preset-grid .ge-preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const name = btn.dataset.preset;
      const preset = PRESETS[name];
      if (!preset) return;
      document.querySelectorAll('#ge-preset-grid .ge-preset-btn').forEach((b) => b.classList.toggle('active', b === btn));
      _applyAdjToActiveLayer(preset, { composite, saveState, label: `Preset ${name}` });
    });
  });

  // ── Text / Watermark layer creator ──
  const textSize = document.getElementById('ge-text-size');
  const textSizeLabel = document.getElementById('ge-text-size-label');
  textSize?.addEventListener('input', () => {
    if (textSizeLabel) textSizeLabel.textContent = `${textSize.value}px`;
  });
  document.getElementById('ge-text-add-run')?.addEventListener('click', () => {
    const raw = (document.getElementById('ge-text-input')?.value || '').trim();
    if (!raw) {
      uiModule?.showToast?.('Masukkan teks terlebih dahulu.');
      return;
    }
    const size = Math.max(12, Math.min(280, parseInt(textSize?.value || '48', 10)));
    const color = document.getElementById('ge-text-color')?.value || '#ffffff';
    const bold = !!document.getElementById('ge-text-bold')?.checked;
    const shadow = !!document.getElementById('ge-text-shadow')?.checked;

    saveState('Add text');
    const layer = createLayer(`Text: ${raw.slice(0, 18)}`, state.imgWidth, state.imgHeight);
    const ctx = layer.ctx;
    ctx.save();
    ctx.font = `${bold ? '700' : '500'} ${size}px Inter, system-ui, -apple-system, sans-serif`;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (shadow) {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
      ctx.shadowBlur = Math.max(4, Math.round(size * 0.14));
      ctx.shadowOffsetY = Math.max(2, Math.round(size * 0.05));
    }
    ctx.fillText(raw, state.imgWidth / 2, state.imgHeight / 2);
    ctx.restore();
    state.layers.push(layer);
    state.activeLayerId = layer.id;
    renderLayerPanel();
    composite();
    uiModule?.showToast?.('Layer teks ditambahkan — gunakan Move untuk menggeser.');
  });

  // ── Canvas upscale (bicubic, local) ──
  function canvasUpscale(factor) {
    saveState(`Upscale ${factor}×`);
    const newW = state.imgWidth * factor;
    const newH = state.imgHeight * factor;
    state.layers.forEach((l) => {
      const tmp = document.createElement('canvas');
      tmp.width = newW; tmp.height = newH;
      const tCtx = tmp.getContext('2d');
      tCtx.imageSmoothingEnabled = true;
      tCtx.imageSmoothingQuality = 'high';
      tCtx.drawImage(l.canvas, 0, 0, newW, newH);
      l.canvas.width = newW; l.canvas.height = newH;
      l.ctx.drawImage(tmp, 0, 0);
    });
    if (state.maskCanvas) { state.maskCanvas.width = newW; state.maskCanvas.height = newH; }
    state.imgWidth = newW; state.imgHeight = newH;
    state.mainCanvas.width = newW; state.mainCanvas.height = newH;
    const sizeLabel = document.getElementById('ge-canvas-size');
    if (sizeLabel) sizeLabel.textContent = `${newW}×${newH}`;
    fitZoom();
    composite();
    uiModule?.showToast?.(`Upscaled ${factor}× ke ${newW}×${newH}`);
  }
  document.getElementById('ge-upscale-2x')?.addEventListener('click', () => canvasUpscale(2));
  document.getElementById('ge-upscale-4x')?.addEventListener('click', () => canvasUpscale(4));

  // ── Add empty layer ──
  function addEmptyLayer() {
    saveState('Add layer');
    const layer = createLayer('Layer ' + state.layers.length, state.imgWidth, state.imgHeight);
    state.layers.push(layer);
    state.activeLayerId = layer.id;
    renderLayerPanel();
    composite();
  }
  document.getElementById('ge-add-layer')?.addEventListener('click', addEmptyLayer);

  return { addEmptyLayer };
}
