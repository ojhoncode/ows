// Static Google Pixel (Material 3 Expressive) Theme Controller
// Strictly 2 modes: 'dark' and 'light'. All legacy presets, custom color pickers,
// and animated background canvases have been removed for low CPU/GPU usage.

import { makeWindowDraggable } from './windowDrag.js';

const MODE_KEY = 'ows-color-mode';
const LEGACY_KEYS = ['odysseus-theme', 'odysseus-custom-themes'];

export const THEMES = Object.freeze({
  dark: Object.freeze({
    bg: '#111318',
    fg: '#e2e2e9',
    panel: '#1d2024',
    border: '#44474e',
    red: '#a8c7fa',
  }),
  light: Object.freeze({
    bg: '#f9f9ff',
    fg: '#1a1c20',
    panel: '#ededf4',
    border: '#c4c6d0',
    red: '#0b57d0',
  }),
});

const BG_PATTERN_CLASSES = [
  'bg-pattern-dots',
  'bg-pattern-synapse',
  'bg-pattern-rain',
  'bg-pattern-constellations',
  'bg-pattern-perlin-flow',
  'bg-pattern-petals',
  'bg-pattern-sparkles',
  'bg-pattern-embers',
];

function _cleanupLegacyState() {
  try {
    for (const k of LEGACY_KEYS) localStorage.removeItem(k);
  } catch (_) {}
  if (document.body) {
    document.body.classList.remove(...BG_PATTERN_CLASSES);
  }
  document.querySelectorAll('canvas[id^="bg-effect-canvas"], canvas.bg-effect-canvas').forEach(el => el.remove());
}

export function getMode() {
  try {
    const saved = localStorage.getItem(MODE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch (_) {}
  return 'dark';
}

function _updateToggleButton(mode) {
  const btn = document.getElementById('topbar-theme-btn');
  if (!btn) return;
  const isDark = mode === 'dark';
  const nextLabel = isDark ? 'Switch to light mode' : 'Switch to dark mode';
  btn.setAttribute('aria-label', nextLabel);
  btn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
  btn.setAttribute('title', isDark ? 'Light mode' : 'Dark mode');
}

function _updateMetaThemeColor(mode) {
  const mtc = document.querySelector('meta[name="theme-color"]');
  if (mtc) {
    mtc.setAttribute('content', mode === 'light' ? '#ededf4' : '#1d2024');
  }
}

export function applyMode(mode) {
  const next = mode === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  try {
    localStorage.setItem(MODE_KEY, next);
  } catch (_) {}
  _cleanupLegacyState();
  _updateToggleButton(next);
  _updateMetaThemeColor(next);
  try {
    window.dispatchEvent(new CustomEvent('odysseus-theme-change', {
      detail: { name: next, colors: THEMES[next] },
    }));
  } catch (_) {}
  return next;
}

export function toggleMode() {
  return applyMode(getMode() === 'dark' ? 'light' : 'dark');
}

// Keep draggable helper used by compare, research, and sessions modals.
export function makeDraggable(el, handle) {
  if (!el || !handle) return;
  const dockTarget = (el.closest && el.closest('.modal')) || el;
  makeWindowDraggable(dockTarget, {
    content: el,
    header: handle,
    skipSelector: 'button, input, select',
  });
}

// Compatibility stubs so legacy callers (slashCommands, chatStream) never crash
export function initThemeUI() {
  applyMode(getMode());
}
export function openPopup() {
  toggleMode();
}
export function togglePopup() {
  toggleMode();
}
export function closePopup() {}
export function applyColors() {}
export function applyFontDensity() {}
export function applyBgPattern() {
  _cleanupLegacyState();
}
export function applyBgEffectColor() {}
export function applyBgEffectIntensity() {}
export function applyBgEffectSize() {}
export function applyFrostedGlass() {}
export function save(name) {
  if (name === 'light' || name === 'dark') {
    applyMode(name);
  }
}
export function getSaved() {
  const mode = getMode();
  return { name: mode, colors: THEMES[mode] };
}
export function saveCustomTheme() {
  return 'disabled';
}
export function deleteCustomTheme() {}
export function getCustomThemes() {
  return {};
}
export function applyTheme(name) {
  if (name === 'light' || name === 'dark') {
    return applyMode(name);
  }
  return getMode();
}

const themeModule = {
  initThemeUI,
  openPopup,
  togglePopup,
  closePopup,
  makeDraggable,
  THEMES,
  getMode,
  applyMode,
  toggleMode,
  applyTheme,
  applyColors,
  applyFontDensity,
  applyBgPattern,
  applyBgEffectColor,
  applyBgEffectIntensity,
  applyBgEffectSize,
  applyFrostedGlass,
  save,
  getSaved,
  saveCustomTheme,
  deleteCustomTheme,
  getCustomThemes,
};

export default themeModule;

if (typeof window !== 'undefined') {
  window.themeModule = themeModule;
  window.toggleOwsColorMode = toggleMode;
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initThemeUI, { once: true });
} else {
  initThemeUI();
}
