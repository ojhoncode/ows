// static/js/topbar.js: Modern Top Navigation Bar Controller for Odysseus
import settingsModule from './settings.js';
import themeModule from './theme.js';

function initTopbar() {
  const topbar = document.getElementById('app-topbar');
  if (!topbar || topbar.dataset.topbarInitialized === '1') return;
  topbar.dataset.topbarInitialized = '1';

  const sidebar = document.getElementById('sidebar');

  const _closeDocPanel = () => {
    if (window.documentModule && typeof window.documentModule.closePanel === 'function') {
      try { window.documentModule.closePanel(undefined, true); } catch (_) {}
    }
    document.body.classList.remove('doc-view');
    document.getElementById('doc-editor-pane')?.remove();
    document.getElementById('doc-divider')?.remove();
  };

  // 1. Delegated click triggers for View navigation
  const homeBtn = document.getElementById('topbar-home-btn');
  const chatBtn = document.getElementById('topbar-chat-btn');
  const cinemaBtn = document.getElementById('topbar-cinema-btn');
  const musicBtn = document.getElementById('topbar-music-btn');
  const gdriveBtn = document.getElementById('topbar-gdrive-btn');
  const tgdriveBtn = document.getElementById('topbar-tgdrive-btn');
  const artcodingBtn = document.getElementById('topbar-artcoding-btn');
  const extrasBtn = document.getElementById('topbar-extras-btn');
  const extrasContainer = document.getElementById('extras-container');

  function closeExtrasView() {
    document.body.classList.remove('extras-active');
    if (extrasContainer) {
      extrasContainer.classList.add('hidden');
      extrasContainer.style.display = '';
    }
  }

  function openExtrasView() {
    _closeDocPanel();
    closeAllDropdowns();
    document.body.classList.add('extras-active');
    document.body.classList.remove('home-active', 'cinema-active', 'music-active', 'gdrive-active', 'tgdrive-active', 'getanything-active', 'artcoding-active');
    if (window.artcodingModule && window.artcodingModule.closePanel) {
      try { window.artcodingModule.closePanel(); } catch (_) {}
    }

    if (window.movieModule && window.movieModule.closePanel) {
      try { window.movieModule.closePanel(); } catch (_) {}
    }
    if (window.musicModule && window.musicModule.closePanel) {
      try { window.musicModule.closePanel(); } catch (_) {}
    }
    if (window.gdriveModule && window.gdriveModule.closePanel) {
      try { window.gdriveModule.closePanel(); } catch (_) {}
    }
    if (window.tgdriveModule && window.tgdriveModule.closePanel) {
      try { window.tgdriveModule.closePanel(); } catch (_) {}
    }
    if (window.getAnythingModule && window.getAnythingModule.closePanel) {
      try { window.getAnythingModule.closePanel(); } catch (_) {}
    }

    const homeContainer = document.getElementById('home-container');
    if (homeContainer) homeContainer.classList.add('hidden');
    const chatContainer = document.getElementById('chat-container');
    if (chatContainer) chatContainer.style.display = 'none';
    const addWrap = document.getElementById('home-add-widget-wrap');
    if (addWrap) addWrap.hidden = true;

    if (extrasContainer) {
      extrasContainer.classList.remove('hidden');
      extrasContainer.style.display = 'flex';
    }
    syncActiveTab();
  }

  window.extrasModule = { openPanel: openExtrasView, closePanel: closeExtrasView };

  if (homeBtn) {
    homeBtn.addEventListener('click', () => {
      _closeDocPanel();
      if (window.musicModule && window.musicModule.closePanel) {
        try { window.musicModule.closePanel(); } catch (_) {}
      }
      if (window.artcodingModule && window.artcodingModule.closePanel) {
        try { window.artcodingModule.closePanel(); } catch (_) {}
      }
      closeExtrasView();
      document.body.classList.remove('music-active', 'extras-active');
      if (window.homeModule && window.homeModule.showHome) {
        window.homeModule.showHome();
      } else {
        const orig = document.getElementById('sidebar-home-btn') || document.getElementById('rail-home');
        if (orig) orig.click();
      }
    });
  }

  if (chatBtn) {
    chatBtn.addEventListener('click', () => {
      if (window.homeModule && window.homeModule.hideHome) {
        window.homeModule.hideHome();
      }
      if (window.movieModule && window.movieModule.closePanel) {
        window.movieModule.closePanel();
      }
      if (window.musicModule && window.musicModule.closePanel) {
        window.musicModule.closePanel();
      }
      closeExtrasView();
      if (window.gdriveModule && window.gdriveModule.closePanel) {
        window.gdriveModule.closePanel();
      }
      if (window.tgdriveModule && window.tgdriveModule.closePanel) {
        window.tgdriveModule.closePanel();
      }
      if (window.getAnythingModule && window.getAnythingModule.closePanel) {
        window.getAnythingModule.closePanel();
      }
      if (window.artcodingModule && window.artcodingModule.closePanel) {
        window.artcodingModule.closePanel();
      }
      const chatContainer = document.getElementById('chat-container');
      if (chatContainer) chatContainer.style.display = '';

      let isSavedCollapsed = false;
      try {
        isSavedCollapsed = localStorage.getItem('odysseus_sidebar_collapsed') === 'true';
      } catch (_) {}

      if (!isSavedCollapsed && sidebar) {
        sidebar.classList.remove('hidden');
        sidebar.classList.remove('collapsed');
        document.body.classList.remove('sidebar-collapsed');
        updateSidebarToggleUI(false);
      }
    });
  }

  if (cinemaBtn) {
    cinemaBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      _closeDocPanel();
      if (window.artcodingModule && window.artcodingModule.closePanel) {
        try { window.artcodingModule.closePanel(); } catch (_) {}
      }
      closeExtrasView();
      if (window.movieModule && typeof window.movieModule.openPanel === 'function') {
        window.movieModule.openPanel();
      } else {
        const orig = document.getElementById('tool-movie-btn') || document.getElementById('rail-movie');
        if (orig) orig.click();
      }
    });
  }

  if (musicBtn) {
    musicBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      _closeDocPanel();
      if (window.artcodingModule && window.artcodingModule.closePanel) {
        try { window.artcodingModule.closePanel(); } catch (_) {}
      }
      closeExtrasView();
      if (window.musicModule && typeof window.musicModule.openPanel === 'function') {
        window.musicModule.openPanel();
      } else {
        import('./music.js').then(m => (m.default?.openPanel || m.openPanel)?.());
      }
    });
  }

  if (extrasBtn) {
    extrasBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openExtrasView();
    });
  }

  // Live search filter inside Extras launcher (flat alphabetical square grid)
  const extrasSearchInput = document.getElementById('extras-search-input');
  const extrasEmpty = document.getElementById('extras-empty');
  if (extrasSearchInput) {
    extrasSearchInput.addEventListener('input', () => {
      const q = extrasSearchInput.value.trim().toLowerCase();
      const tiles = document.querySelectorAll('#extras-grid .extras-tile');
      let shown = 0;
      tiles.forEach(tile => {
        if (tile.dataset.visHidden === '1') {
          tile.hidden = true;
          return;
        }
        const hay = ((tile.dataset.search || '') + ' ' + (tile.textContent || '')).toLowerCase();
        const match = !q || hay.includes(q);
        tile.hidden = !match;
        if (match) shown++;
      });
      if (extrasEmpty) extrasEmpty.classList.toggle('visible', shown === 0);
    });
  }

  if (gdriveBtn) {
    gdriveBtn.addEventListener('click', () => {
      _closeDocPanel();
      if (window.artcodingModule && window.artcodingModule.closePanel) {
        try { window.artcodingModule.closePanel(); } catch (_) {}
      }
      const orig = document.getElementById('tool-gdrive-btn') || document.getElementById('rail-gdrive');
      if (orig) orig.click();
    });
  }

  if (tgdriveBtn) {
    tgdriveBtn.addEventListener('click', () => {
      _closeDocPanel();
      if (window.artcodingModule && window.artcodingModule.closePanel) {
        try { window.artcodingModule.closePanel(); } catch (_) {}
      }
      if (window.tgdriveModule && typeof window.tgdriveModule.openPanel === 'function') {
        window.tgdriveModule.openPanel();
      } else {
        import('./tgdrive.js').then(m => (m.default?.openPanel || m.openPanel)?.());
      }
    });
  }

  if (artcodingBtn) {
    artcodingBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      _closeDocPanel();
      closeExtrasView();
      if (window.artcodingModule && typeof window.artcodingModule.openPanel === 'function') {
        window.artcodingModule.openPanel();
      } else {
        import('./artcoding.js?v=17')
          .then(m => (m.openPanel || m.default?.openPanel)?.())
          .catch(err => console.error('Failed to load ArtCoding:', err));
      }
    });
  }

  const getanythingBtn = document.getElementById('topbar-getanything-btn');
  if (getanythingBtn) {
    getanythingBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      _closeDocPanel();
      if (window.artcodingModule && window.artcodingModule.closePanel) {
        try { window.artcodingModule.closePanel(); } catch (_) {}
      }
      closeExtrasView();
      if (window.getAnythingModule && window.getAnythingModule.openPanel) {
        window.getAnythingModule.openPanel();
      }
    });
  }

  // 2. Direct Module Dispatchers for Dropdown Submenus & Rail Icons
  const moduleActions = {
    // Productivity
    docs: () => {
      if (window.documentModule && typeof window.documentModule.openSidebarDocumentsModal === 'function') {
        window.documentModule.openSidebarDocumentsModal();
      } else {
        document.getElementById('library-documents-title')?.click();
      }
    },
    notes: () => {
      if (window.notesModule && typeof window.notesModule.openPanel === 'function') {
        window.notesModule.openPanel();
      } else {
        import('./notes.js').then(m => (m.openNotes || m.openPanel || m.default?.openPanel)?.());
      }
    },
    tasks: () => {
      if (window.tasksModule && typeof window.tasksModule.openTasks === 'function') {
        window.tasksModule.openTasks();
      } else {
        import('./tasks.js').then(m => (m.openTasks || m.default?.openTasks)?.());
      }
    },
    calendar: () => {
      if (window.calendarModule && typeof window.calendarModule.openCalendar === 'function') {
        window.calendarModule.openCalendar();
      } else if (typeof window.openCalendar === 'function') {
        window.openCalendar();
      } else {
        import('./calendar.js').then(m => (m.openCalendar || m.default?.openCalendar)?.());
      }
    },
    email: () => {
      if (typeof window.openEmailLibrary === 'function') {
        window.openEmailLibrary();
      } else {
        import('./emailLibrary.js').then(m => (m.openEmailLibrary || m.default?.openEmailLibrary)?.());
      }
    },

    // AI Lab
    brain: () => {
      const memModal = document.getElementById('memory-modal');
      if (memModal) {
        memModal.classList.remove('hidden');
        if (window.memoryModule && typeof window.memoryModule.loadMemories === 'function') {
          window.memoryModule.loadMemories();
        }
      } else {
        import('./memory.js').then(m => m.default?.loadMemories?.());
      }
    },
    research: () => {
      import('./research/panel.js').then(m => (m.openPanel || m.default?.openPanel)?.()).catch(e => console.error(e));
    },
    compare: () => {
      if (window.compareModule && typeof window.compareModule.toggleMode === 'function') {
        window.compareModule.toggleMode();
      } else {
        import('./compare/index.js').then(m => (m.default?.toggleMode || m.toggleMode)?.());
      }
    },
    cookbook: () => {
      import('./cookbook.js').then(m => (m.default?.open || m.open)?.()).catch(e => console.error(e));
    },

    // Utilities & Media (Tools)
    gallery: () => {
      if (window.galleryModule && typeof window.galleryModule.openGallery === 'function') {
        window.galleryModule.openGallery();
      } else {
        import('./gallery.js').then(m => (m.default?.openGallery || m.openGallery)?.());
      }
    },
    music: () => {
      closeExtrasView();
      if (window.musicModule && typeof window.musicModule.openPanel === 'function') {
        window.musicModule.openPanel();
      } else {
        import('./music.js').then(m => (m.default?.openPanel || m.openPanel)?.());
      }
    },
    draw: () => {
      if (window.drawModule && typeof window.drawModule.openPanel === 'function') {
        window.drawModule.openPanel();
      } else {
        import('./draw.js').then(m => (m.default?.openPanel || m.openPanel)?.());
      }
    },
    hotdrop: () => {
      if (typeof window.openLanTransfer === 'function') {
        window.openLanTransfer();
      } else if (window.lanTransfer && typeof window.lanTransfer.openPanel === 'function') {
        window.lanTransfer.openPanel();
      } else {
        import('./lanTransfer.js').then(m => (m.openPanel || m.default?.openPanel)?.());
      }
    },
    links: () => {
      import('./links.js').then(m => (m.openPanel || m.default?.openPanel)?.());
    },
    timestamp: () => {
      if (typeof window.openTimestamp === 'function') {
        window.openTimestamp();
      } else if (window.timestampModule && typeof window.timestampModule.openPanel === 'function') {
        window.timestampModule.openPanel();
      } else {
        import('./timestamp.js').then(m => (m.openPanel || m.default?.openPanel)?.());
      }
    },
    password: () => {
      import('./passwordGenerator.js').then(m => (m.openPasswordGenerator || m.default?.openPasswordGenerator || m.togglePasswordGenerator)?.());
    },
    translate: () => {
      import('./translate.js').then(m => (m.openPanel || m.default?.openPanel)?.());
    },
    getcontact: () => {
      import('./getcontact.js').then(m => (m.openPanel || m.default?.openPanel)?.());
    },
    careerops: () => {
      import('./careerops.js').then(m => (m.openPanel || m.default?.openPanel)?.());
    },
    contentrewards: () => {
      import('./contentrewards.js')
        .then(m => (m.openPanel || m.default?.openPanel)?.())
        .catch(err => console.error('Failed to load ContentReward:', err));
    }
  };

  const topbarItemMap = {
    'topbar-item-docs': 'docs',
    'topbar-docs-btn': 'docs',
    'topbar-item-notes': 'notes',
    'topbar-item-tasks': 'tasks',
    'topbar-item-calendar': 'calendar',
    'topbar-item-email': 'email',
    'topbar-email-btn': 'email',
    'topbar-item-brain': 'brain',
    'topbar-item-research': 'research',
    'topbar-item-compare': 'compare',
    'topbar-item-cookbook': 'cookbook',
    'topbar-item-gallery': 'gallery',
    'topbar-music-btn': 'music',
    'topbar-item-draw': 'draw',
    'topbar-item-hotdrop': 'hotdrop',
    'topbar-item-links': 'links',
    'topbar-item-timestamp': 'timestamp',
    'topbar-item-password': 'password',
    'topbar-item-translate': 'translate',
    'topbar-item-getcontact': 'getcontact',
    'topbar-item-careerops': 'careerops',
    'topbar-item-contentrewards': 'contentrewards',
  };

  const railItemMap = {
    'rail-notes': 'notes',
    'rail-tasks': 'tasks',
    'rail-calendar': 'calendar',
    'rail-email': 'email',
    'rail-memory': 'brain',
    'rail-research': 'research',
    'rail-compare': 'compare',
    'rail-cookbook': 'cookbook',
    'rail-gallery': 'gallery',
    'rail-music': 'music',
    'rail-draw': 'draw',
    'rail-lan-transfer': 'hotdrop',
    'rail-links': 'links',
    'rail-timestamp': 'timestamp',
    'rail-translate': 'translate',
  };

  Object.entries(topbarItemMap).forEach(([id, actionKey]) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeAllDropdowns();
      const fn = moduleActions[actionKey];
      if (typeof fn === 'function') fn();
    });
  });

  const topbarDocsAddBtn = document.getElementById('topbar-item-docs-add');
  if (topbarDocsAddBtn) {
    topbarDocsAddBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeAllDropdowns();
      try {
        if (window.documentModule && typeof window.documentModule.newDocument === 'function') {
          await window.documentModule.newDocument();
        } else {
          const docMod = await import('./document.js');
          if (docMod && typeof docMod.newDocument === 'function') {
            await docMod.newDocument();
          }
        }
      } catch (err) {
        console.error('Failed to create new document from topbar:', err);
      }
    });
  }

  Object.entries(railItemMap).forEach(([id, actionKey]) => {
    const el = document.getElementById(id);
    if (!el || el._topbarActionBound) return;
    el._topbarActionBound = true;
    el.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeAllDropdowns();
      const fn = moduleActions[actionKey];
      if (typeof fn === 'function') fn();
    });
  });

  // 3. Sidebar Toggle Controls (Double-Click Chat Header & Ctrl+B)
  const chatTopBar = document.querySelector('.chat-top-bar');

  function updateSidebarToggleUI(isCollapsed) {
    if (chatTopBar) {
      const barHint = isCollapsed ? 'Double-click to show sessions sidebar' : 'Double-click to hide sessions sidebar';
      chatTopBar.setAttribute('title', barHint);
    }
  }

  function setSidebarCollapsed(collapse) {
    if (typeof window.setSidebarCollapsed === 'function') {
      window.setSidebarCollapsed(collapse);
      return;
    }
    if (!sidebar) return;
    const isCollapsed = Boolean(collapse);
    sidebar.classList.toggle('hidden', isCollapsed);
    sidebar.classList.toggle('collapsed', isCollapsed);
    document.body.classList.toggle('sidebar-collapsed', isCollapsed);
    try { localStorage.setItem('odysseus_sidebar_collapsed', isCollapsed ? 'true' : 'false'); } catch (_) {}
    updateSidebarToggleUI(isCollapsed);
  }

  function toggleSidebar(forceState) {
    if (typeof window.toggleSidebar === 'function') {
      window.toggleSidebar(forceState);
      return;
    }
    if (!sidebar) return;
    const isCurrentlyHidden = sidebar.classList.contains('hidden') || sidebar.classList.contains('collapsed');
    setSidebarCollapsed(!isCurrentlyHidden);
  }

  // Restore saved collapse state
  try {
    const isSavedCollapsed = localStorage.getItem('odysseus_sidebar_collapsed') === 'true';
    if (isSavedCollapsed) {
      setSidebarCollapsed(true);
    } else {
      updateSidebarToggleUI(false);
    }
  } catch (_) {
    updateSidebarToggleUI(false);
  }

  // Double-click on chat top bar to toggle sessions sidebar
  if (chatTopBar) {
    chatTopBar.addEventListener('dblclick', (e) => {
      // Don't trigger if user double-clicked on an interactive child
      if (e.target.closest('button, input, select, textarea, a, .export-dropdown-wrap')) {
        return;
      }
      toggleSidebar();
    });
  }

  // Ctrl+B shortcut support
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b' && !e.shiftKey && !e.altKey) {
      const active = document.activeElement;
      if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) {
        return;
      }
      e.preventDefault();
      toggleSidebar();
    }
  });

  // 4. Right Zone Action Buttons (Dark/Light Mode, Minimize, Settings)
  const themeBtn = document.getElementById('topbar-theme-btn');
  if (themeBtn) {
    themeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeAllDropdowns();
      if (themeModule && typeof themeModule.toggleMode === 'function') {
        themeModule.toggleMode();
      } else if (window.toggleOwsColorMode) {
        window.toggleOwsColorMode();
      }
    });
  }

  const minimizeBtn = document.getElementById('topbar-minimize-btn');
  if (minimizeBtn) {
    minimizeBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (typeof window.minimizeAppWindow === 'function') {
        await window.minimizeAppWindow();
      } else if (window.pywebview && window.pywebview.api && typeof window.pywebview.api.minimize_window === 'function') {
        await window.pywebview.api.minimize_window();
      }
    });
  }

  const settingsBtn = document.getElementById('topbar-settings-btn');
  if (settingsBtn) {
    settingsBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (settingsModule && typeof settingsModule.open === 'function') {
        settingsModule.open();
      } else if (window.settingsModule && typeof window.settingsModule.open === 'function') {
        window.settingsModule.open();
      } else {
        const modal = document.getElementById('settings-modal');
        if (modal) modal.classList.remove('hidden');
      }
    });
  }

  // 5. Dropdown Menu Logic (Toggles, Escape, Click Outside)
  const dropdownWraps = document.querySelectorAll('.topbar-dropdown-wrap');
  dropdownWraps.forEach(wrap => {
    const btn = wrap.querySelector('.topbar-group-btn');
    if (!btn) return;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const isOpen = wrap.classList.contains('open');
      closeAllDropdowns();
      if (!isOpen) {
        wrap.classList.add('open');
        btn.setAttribute('aria-expanded', 'true');
      }
    });
  });

  function closeAllDropdowns() {
    dropdownWraps.forEach(wrap => {
      wrap.classList.remove('open');
      const btn = wrap.querySelector('.topbar-group-btn');
      if (btn) btn.setAttribute('aria-expanded', 'false');
    });
  }

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.topbar-dropdown-wrap')) {
      closeAllDropdowns();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeAllDropdowns();
      return;
    }
    const openWrap = document.querySelector('.topbar-dropdown-wrap.open');
    if (!openWrap) return;
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = Array.from(openWrap.querySelectorAll('.topbar-menu-item[role="menuitem"]'))
      .filter(el => el.offsetParent !== null);
    if (!items.length) return;
    e.preventDefault();
    const idx = items.indexOf(document.activeElement);
    const nextIdx = e.key === 'ArrowDown'
      ? (idx + 1) % items.length
      : (idx - 1 + items.length) % items.length;
    items[nextIdx].focus();
  });

  window.addEventListener('odysseus:modal-opened', closeAllDropdowns);

  // 6. Active Tab Synchronization with body classes
  function syncActiveTab() {
    const isHome = document.body.classList.contains('home-active');
    const isCinema = document.body.classList.contains('cinema-active');
    const isMusic = document.body.classList.contains('music-active');
    const isGdrive = document.body.classList.contains('gdrive-active');
    const isTgdrive = document.body.classList.contains('tgdrive-active');
    const isGetanything = document.body.classList.contains('getanything-active');
    const isArtcoding = document.body.classList.contains('artcoding-active');
    const isExtras = document.body.classList.contains('extras-active');

    const isCinemaMini = document.body.classList.contains('cinema-mini-active');

    if (homeBtn) homeBtn.classList.toggle('active', isHome);
    if (cinemaBtn) {
      cinemaBtn.classList.toggle('active', isCinema);
      cinemaBtn.classList.toggle('mini-playing', isCinemaMini);
    }
    if (musicBtn) musicBtn.classList.toggle('active', isMusic);
    if (gdriveBtn) gdriveBtn.classList.toggle('active', isGdrive);
    if (tgdriveBtn) tgdriveBtn.classList.toggle('active', isTgdrive);
    if (getanythingBtn) getanythingBtn.classList.toggle('active', isGetanything);
    if (artcodingBtn) artcodingBtn.classList.toggle('active', isArtcoding);
    if (extrasBtn) extrasBtn.classList.toggle('active', isExtras);
    if (chatBtn) chatBtn.classList.toggle('active', !isHome && !isCinema && !isMusic && !isGdrive && !isTgdrive && !isGetanything && !isArtcoding && !isExtras);

    // If leaving chat into any other view, ensure doc panel is closed immediately
    const isNonChat = isHome || isCinema || isMusic || isGdrive || isTgdrive || isGetanything || isArtcoding || isExtras;
    if (isNonChat && (document.body.classList.contains('doc-view') || document.getElementById('doc-editor-pane'))) {
      _closeDocPanel();
    }
  }

  // Observe class mutations on document.body
  const observer = new MutationObserver(syncActiveTab);
  observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });

  syncActiveTab();

  // 7. Dynamic Feature Visibility Sync (Appearance Settings -> Topbar & Submenus)
  function syncTopbarVis(state) {
    if (!state) {
      try {
        state = JSON.parse(localStorage.getItem('odysseus-ui-visibility') || '{}');
      } catch (_) {
        state = {};
      }
    }

    const topbarMap = {
      'tab-home': '#topbar-home-btn',
      'tab-chat': '#topbar-chat-btn',
      'tab-cinema': '#topbar-cinema-btn',
      'tool-music': '#topbar-music-btn',
      'tab-gdrive': '#topbar-gdrive-btn',
      'tab-tgdrive': '#topbar-tgdrive-btn',
      'tab-getanything': '#topbar-getanything-btn',
      'tab-artcoding': '#topbar-artcoding-btn',
      'tab-extras': '#topbar-extras-btn',
      'email-section': '#topbar-item-email',
      'tool-docs': '#topbar-item-docs',
      'tool-library': '#topbar-item-docs',
      'tool-notes': '#topbar-item-notes',
      'tool-tasks': '#topbar-item-tasks',
      'tool-calendar': '#topbar-item-calendar',
      'tool-hotdrop': '#topbar-item-hotdrop',
      'tool-memory': '#topbar-item-brain',
      'tool-research': '#topbar-item-research',
      'tool-compare': '#topbar-item-compare',
      'tool-cookbook': '#topbar-item-cookbook',
      'tool-gallery': '#topbar-item-gallery',
      'tool-draw': '#topbar-item-draw',
      'tool-links': '#topbar-item-links',
      'tool-timestamp': '#topbar-item-timestamp',
      'tool-password': '#topbar-item-password',
      'tool-translate': '#topbar-item-translate',
      'tool-getcontact': '#topbar-item-getcontact',
      'tool-careerops': '#topbar-item-careerops',
      'tool-contentrewards': '#topbar-item-contentrewards',
      'tool-theme': '#topbar-theme-btn',
      'sidebar-settings-btn': '#topbar-settings-btn'
    };

    Object.entries(topbarMap).forEach(([key, selector]) => {
      const isVisible = key in state ? state[key] !== false : true;
      const el = document.querySelector(selector);
      if (el) {
        el.style.display = isVisible ? '' : 'none';
        if (el.classList && el.classList.contains('extras-tile')) {
          el.dataset.visHidden = isVisible ? '0' : '1';
          el.hidden = !isVisible;
        }
      }
    });

    // Automatically hide dropdown group button if ALL its submenu items are hidden
    const groups = [
      {
        wrap: document.getElementById('group-productivity'),
        items: ['#topbar-item-docs', '#topbar-item-notes', '#topbar-item-tasks', '#topbar-item-calendar', '#topbar-item-email']
      },
      {
        wrap: document.getElementById('group-ai'),
        items: ['#topbar-item-brain', '#topbar-item-research', '#topbar-item-compare', '#topbar-item-cookbook']
      }
    ];

    groups.forEach(g => {
      if (!g.wrap) return;
      const hasVisibleItem = g.items.some(sel => {
        const it = document.querySelector(sel);
        return it && it.style.display !== 'none';
      });
      g.wrap.style.display = hasVisibleItem ? '' : 'none';
    });

    // Update Extras empty state if all tiles are hidden by Appearance settings
    const extrasEmptyEl = document.getElementById('extras-empty');
    if (extrasEmptyEl) {
      const allTiles = Array.from(document.querySelectorAll('#extras-grid .extras-tile'));
      const anyShown = allTiles.some(t => !t.hidden);
      extrasEmptyEl.classList.toggle('visible', allTiles.length > 0 && !anyShown);
    }
  }

  window.syncTopbarVis = syncTopbarVis;

  // Intercept window.applyUIVis if defined to automatically sync
  const existingApplyUIVis = window.applyUIVis;
  window.applyUIVis = function(s) {
    if (typeof existingApplyUIVis === 'function') {
      existingApplyUIVis(s);
    }
    syncTopbarVis(s);
  };

  // Listen for storage events (e.g. cross-tab or settings updates)
  window.addEventListener('storage', (e) => {
    if (e.key === 'odysseus-ui-visibility') {
      syncTopbarVis();
    }
  });

  // Initial visibility sync
  syncTopbarVis();

  // 8. History Column Controls
  const historyCol = document.getElementById('history-column');
  const historyBtn = document.getElementById('sidebar-history-btn');
  const historyCloseBtn = document.getElementById('history-close-btn');

  function openHistoryColumn() {
    if (!historyCol) return;
    historyCol.classList.remove('hidden');
    if (historyBtn) historyBtn.classList.add('active');
    // Ensure sessions-section is expanded
    const sessSection = document.getElementById('sessions-section');
    if (sessSection) sessSection.classList.remove('collapsed');
    try { localStorage.setItem('odysseus_history_open', 'true'); } catch (_) {}
  }

  function closeHistoryColumn() {
    if (!historyCol) return;
    historyCol.classList.add('hidden');
    if (historyBtn) historyBtn.classList.remove('active');
    try { localStorage.setItem('odysseus_history_open', 'false'); } catch (_) {}
  }

  function toggleHistoryColumn() {
    if (!historyCol) return;
    if (historyCol.classList.contains('hidden')) {
      openHistoryColumn();
    } else {
      closeHistoryColumn();
    }
  }

  window.toggleHistoryColumn = toggleHistoryColumn;

  // Global click delegation for history button
  document.addEventListener('click', (e) => {
    const histBtn = e.target.closest('#sidebar-history-btn');
    if (histBtn) {
      e.preventDefault();
      e.stopPropagation();
      toggleHistoryColumn();
    }
  });

  if (historyCloseBtn) {
    historyCloseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeHistoryColumn();
    });
  }

  // Restore saved history column open state
  try {
    const isHistorySavedOpen = localStorage.getItem('odysseus_history_open') === 'true';
    if (isHistorySavedOpen && historyCol) {
      openHistoryColumn();
    }
  } catch (_) {}

  // Close on Escape key
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && historyCol && !historyCol.classList.contains('hidden')) {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) {
        return;
      }
      closeHistoryColumn();
    }
  });

  // Small screens auto-close when a session item is clicked
  if (historyCol) {
    historyCol.addEventListener('click', (e) => {
      if (window.innerWidth <= 768 && e.target.closest('.session-item')) {
        closeHistoryColumn();
      }
    });
  }

  // Connect notification dot
  const origDot = document.getElementById('chats-notif-dot');
  const railDot = document.getElementById('history-sidebar-notif-dot');
  if (origDot && railDot) {
    new MutationObserver(() => {
      railDot.style.display = origDot.style.display;
    }).observe(origDot, { attributes: true, attributeFilter: ['style'] });
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initTopbar);
} else {
  initTopbar();
}

export default initTopbar;
