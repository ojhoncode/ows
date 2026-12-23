// ============================================
// Sidebar Layout — icon rail, hamburger cycling, mobile backdrop & swipe (Disabled/Always Show)
// ============================================

let _syncRailSideFn = null;

/**
 * Get the current syncRailSide function reference.
 * Needed because it gets patched after initial setup.
 */
export function syncRailSide() {
  if (_syncRailSideFn) _syncRailSideFn();
}

/**
 * Initialize sidebar layout: icon rail, hamburger cycling, mobile backdrop, swipe gestures.
 * @param {Object} Storage - Storage module
 * @param {Object} opts
 * @param {Object} opts.documentModule - Document module (for swapSide)
 * @param {Function} opts._closeCompareIfActive
 * @param {Function} opts._deactivateIncognito
 * @param {Object} opts.presetsModule
 * @param {Object} opts.sessionModule
 * @param {Function} opts.el - Element lookup helper
 * @param {*} opts._defaultChat - Default chat config
 * @param {Function} opts._syncResearchIndicator
 */
export function initSidebarLayout(Storage, opts) {
  const {
    documentModule, _closeCompareIfActive, _deactivateIncognito,
    presetsModule, sessionModule, el, _defaultChat, _syncResearchIndicator
  } = opts;

  // ── Icon rail + sidebar toggle ──
  const iconRail = document.getElementById('icon-rail');
  const hamburgerBtn = document.getElementById('hamburger-btn');

  const SIDEBAR_COLLAPSED_KEY = 'odysseus_sidebar_collapsed';

  function isSidebarCollapsed() {
    try {
      return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === 'true';
    } catch (_) {
      return false;
    }
  }

  function setSidebarCollapsed(collapsed) {
    const sidebar = document.getElementById('sidebar');
    const historyCol = document.getElementById('history-column');
    const isCollapsed = Boolean(collapsed);
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, isCollapsed ? 'true' : 'false');
    } catch (_) {}

    document.body.classList.toggle('sidebar-collapsed', isCollapsed);
    if (sidebar) {
      sidebar.classList.toggle('collapsed', isCollapsed);
      sidebar.classList.toggle('hidden', isCollapsed);
      sidebar.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
    }

    // Also close history column if sidebar is collapsed
    if (isCollapsed && historyCol) {
      historyCol.classList.add('hidden');
      const historyBtn = document.getElementById('sidebar-history-btn');
      if (historyBtn) historyBtn.classList.remove('active');
    }

    const collapseBtn = document.getElementById('sidebar-collapse-btn');
    if (collapseBtn) {
      collapseBtn.setAttribute('title', isCollapsed ? 'Tampilkan Sesi (Ctrl+B)' : 'Sembunyikan Sesi (Ctrl+B)');
      collapseBtn.setAttribute('aria-label', isCollapsed ? 'Tampilkan Sidebar Sesi' : 'Sembunyikan Sidebar Sesi');
      collapseBtn.classList.toggle('active', isCollapsed);
    }
    const chatToggleBtn = document.getElementById('chat-sidebar-toggle-btn');
    if (chatToggleBtn) {
      chatToggleBtn.setAttribute('title', isCollapsed ? 'Buka Sidebar (Ctrl+B)' : 'Tutup Sidebar (Ctrl+B)');
      chatToggleBtn.classList.toggle('active', isCollapsed);
    }
    const topbarToggleBtn = document.getElementById('topbar-sidebar-toggle-btn');
    if (topbarToggleBtn) {
      topbarToggleBtn.setAttribute('title', isCollapsed ? 'Buka Sidebar (Ctrl+B)' : 'Tutup Sidebar (Ctrl+B)');
      topbarToggleBtn.classList.toggle('active', isCollapsed);
    }
    const chatTopBar = document.querySelector('.chat-top-bar');
    if (chatTopBar) {
      const barHint = isCollapsed ? 'Double-click to show sessions sidebar' : 'Double-click to hide sessions sidebar';
      chatTopBar.setAttribute('title', barHint);
    }
  }

  function toggleSidebar(forceState) {
    // If in Home or another panel, switch to Chat and show sidebar
    if (document.body.classList.contains('home-active') || document.body.classList.contains('cinema-active') || document.body.classList.contains('gdrive-active') || document.body.classList.contains('tgdrive-active')) {
      const topbarChatBtn = document.getElementById('topbar-chat-btn');
      if (topbarChatBtn) {
        topbarChatBtn.click();
      }
      setSidebarCollapsed(false);
      return;
    }

    const sidebar = document.getElementById('sidebar');
    const isCurrentlyCollapsed = document.body.classList.contains('sidebar-collapsed') ||
      (sidebar && (sidebar.classList.contains('collapsed') || sidebar.classList.contains('hidden')));
    const nextState = typeof forceState === 'boolean' ? forceState : !isCurrentlyCollapsed;
    setSidebarCollapsed(nextState);
  }

  // Expose globally
  window.toggleSidebar = toggleSidebar;
  window.setSidebarCollapsed = setSidebarCollapsed;

  function _syncRailSideCore() {
    const sidebar = document.getElementById('sidebar');
    if (!iconRail) return;
    const isRight = sidebar ? sidebar.classList.contains('right-side') : false;
    iconRail.classList.toggle('right-side', isRight);
    iconRail.style.display = 'none'; // Always hide icon rail

    // Just update body classes for CSS layout adjustments
    document.body.classList.toggle('hamburger-right', isRight);
    document.body.classList.toggle('hamburger-left', !isRight);
    document.body.classList.remove('hamburger-only');

    // Respect user's collapsed preference
    const collapsed = isSidebarCollapsed();
    document.body.classList.toggle('sidebar-collapsed', collapsed);
    if (sidebar) {
      sidebar.classList.toggle('collapsed', collapsed);
      sidebar.classList.toggle('hidden', collapsed);
    }

    const incogBtn = document.getElementById('incognito-btn');
    if (incogBtn) {
      incogBtn.style.right = '';
    }
  }

  // Set initial reference and expose globally
  _syncRailSideFn = _syncRailSideCore;
  window.syncRailSide = syncRailSide;

  // Restore sidebar side preference
  const sidebar = document.getElementById('sidebar');
  if (sidebar) {
    if (Storage.get(Storage.KEYS.SIDEBAR_SIDE) === 'right') {
      sidebar.classList.add('right-side');
    }
  }
  syncRailSide();

  // Restore collapsed state on init
  if (isSidebarCollapsed()) {
    setSidebarCollapsed(true);
  }

  // Global click delegation for all sidebar toggle buttons
  document.addEventListener('click', (e) => {
    const toggleBtn = e.target.closest('#sidebar-collapse-btn, #chat-sidebar-toggle-btn, #topbar-sidebar-toggle-btn, .sidebar-toggle-btn, .sidebar-collapse-btn, .topbar-sidebar-toggle-btn');
    if (toggleBtn) {
      e.preventDefault();
      e.stopPropagation();
      toggleSidebar();
    }
  });

  // In-sidebar toggle button — disabled
  // New chat buttons — same as clicking brand
  const chatNewBtn = document.getElementById('chat-new-btn');
  const sidebarNewChat = document.getElementById('sidebar-new-chat-btn');
  [chatNewBtn, sidebarNewChat].forEach(btn => {
    if (btn) btn.addEventListener('click', () => {
      const brandBtn = document.getElementById('sidebar-brand-btn');
      if (brandBtn) brandBtn.click();
    });
  });

  const sidebarSearch = document.getElementById('sidebar-search-btn');
  if (sidebarSearch) {
    sidebarSearch.addEventListener('click', () => {
      if (window.searchChatModule && window.searchChatModule.openSearch) {
        window.searchChatModule.openSearch();
      } else {
        const railSearch = document.getElementById('rail-search-btn');
        if (railSearch) railSearch.click();
      }
    });
  }

  // Deliberate "open the sidebar" used by any other module
  window._odyOpenSidebar = function(side) {
    if (!sidebar) return;
    if (side === 'left' || side === 'right') {
      const wantRight = side === 'right';
      if (sidebar.classList.contains('right-side') !== wantRight) {
        sidebar.classList.toggle('right-side', wantRight);
        try { Storage.set(Storage.KEYS.SIDEBAR_SIDE, side); } catch (_) {}
        if (documentModule && documentModule.swapSide) { try { documentModule.swapSide(); } catch (_) {} }
      }
    }
    setSidebarCollapsed(false);
    syncRailSide();
  };

  // Auto-collapse sidebar when window gets small or chat area is squeezed — disabled
  function checkSidebarAutoCollapse() {
    // No-op: sidebar is always shown
  }

  window.addEventListener('resize', () => {
    requestAnimationFrame(checkSidebarAutoCollapse);
  });
  // Also re-check when doc panel toggles
  new MutationObserver(() => requestAnimationFrame(checkSidebarAutoCollapse))
    .observe(document.body, { attributes: true, attributeFilter: ['class'] });

  // ── Mobile sidebar backdrop + swipe-to-close — disabled ──
  const mobileBackdrop = document.createElement('div');
  mobileBackdrop.id = 'sidebar-backdrop';
  document.body.appendChild(mobileBackdrop);

  function updateMobileBackdrop() {
    mobileBackdrop.classList.remove('visible');
  }

  window._suppressSidebarClose = false;
  mobileBackdrop.addEventListener('click', (e) => {
    // No-op
  });

  // Patch syncRailSide to also update backdrop
  const _origSyncRailSideCore = _syncRailSideCore;
  _syncRailSideFn = function() { _origSyncRailSideCore(); updateMobileBackdrop(); };
  window.syncRailSide = syncRailSide;
}

// ── Mobile: swipe horizontally on the splash/chat to open the sidebar — disabled ──
function _initChatSwipeToOpenSidebar() {
  // No-op
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', _initChatSwipeToOpenSidebar);
} else {
  _initChatSwipeToOpenSidebar();
}
