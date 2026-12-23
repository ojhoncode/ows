// ==========================================================================
// static/js/fullscreen.js — Mandatory Fullscreen Lock & Window Minimize
// Fullscreen is enforced permanently on startup; non-fullscreen toggles
// and exit-fullscreen controls are removed.
// ==========================================================================

import uiModule from './ui.js';

let _isNativeFs = true;

/**
 * Application is always locked in fullscreen mode.
 */
export function isAppFullscreen() {
  return true;
}

function getPywebviewApi() {
  if (typeof window !== 'undefined' && window.pywebview && window.pywebview.api) {
    return window.pywebview.api;
  }
  return null;
}

/**
 * Enforce fullscreen mode (exit-fullscreen is disabled).
 */
export async function toggleAppFullscreen() {
  _isNativeFs = true;
  document.body.classList.add('app-is-fullscreen');
  const api = getPywebviewApi();
  if (api && typeof api.set_fullscreen === 'function') {
    try {
      await api.set_fullscreen(true);
    } catch (_) {}
  }
  updateFullscreenUI(true);
}

/**
 * Minimize application window when running inside native pywebview desktop wrapper.
 */
export async function minimizeAppWindow() {
  const api = getPywebviewApi();
  if (api && typeof api.minimize_window === 'function') {
    try {
      await api.minimize_window();
      return true;
    } catch (apiErr) {
      console.warn('[Window] pywebview API minimize_window error:', apiErr);
    }
  }
  if (uiModule && typeof uiModule.showToast === 'function') {
    uiModule.showToast('Minimize jendela tersedia pada aplikasi desktop OWS.');
  }
  return false;
}

export function updateFullscreenUI() {
  _isNativeFs = true;
  document.body.classList.add('app-is-fullscreen');
}

export function initFullscreen() {
  updateFullscreenUI();

  document.addEventListener('click', (e) => {
    const minTrigger = e.target.closest('#topbar-minimize-btn');
    if (minTrigger) {
      e.preventDefault();
      e.stopPropagation();
      minimizeAppWindow();
    }
  }, true);

  // Block F11 from exiting fullscreen
  window.addEventListener('keydown', (e) => {
    if (e.key === 'F11') {
      e.preventDefault();
      toggleAppFullscreen();
    }
  });

  ['fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange', 'MSFullscreenChange'].forEach(evt => {
    document.addEventListener(evt, () => updateFullscreenUI());
  });

  window.addEventListener('pywebviewready', async () => {
    const api = getPywebviewApi();
    if (api && typeof api.set_fullscreen === 'function') {
      try {
        await api.set_fullscreen(true);
      } catch (_) {}
    }
    updateFullscreenUI();
  });

  window.addEventListener('pywebviewfullscreenchange', () => {
    updateFullscreenUI();
  });
}

if (typeof window !== 'undefined') {
  window.toggleAppFullscreen = toggleAppFullscreen;
  window.minimizeAppWindow = minimizeAppWindow;
  window.isAppFullscreen = isAppFullscreen;
  window.updateFullscreenUI = updateFullscreenUI;
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initFullscreen);
} else {
  initFullscreen();
}
