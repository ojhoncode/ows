// static/js/artcoding.js - ArtCoding Studio (Multi-Agent MCP Art + Microstock Preview & CSV)

const API_BASE = '/api/artcoding';

const FALLBACK_CONFIG = {
  presets: [
    { id: 'clean_vector_3mp', name: 'Clean Vector 3 MP (No Raster)', mcp_target: 'vectorcraft', settings: { pure_vector: true, no_raster_embed: true, outline_text: true, flatten_transparency: true, clean_metadata: true, rasterize: false, include_background: true, resolution_preset: '3mp', megapixels: 3, width: 2000, height: 1500, dpi: 300, formats: ['svg', 'eps'] } },
    { id: 'clean_vector_4mp', name: 'Clean Vector 4 MP (No Raster)', mcp_target: 'vectorcraft', settings: { pure_vector: true, no_raster_embed: true, outline_text: true, flatten_transparency: true, clean_metadata: true, rasterize: false, include_background: true, resolution_preset: '4mp', megapixels: 4, width: 2560, height: 1600, dpi: 300, formats: ['svg', 'eps'] } },
    { id: 'icon_svg', name: 'Icon SVG', mcp_target: 'vectorcraft', settings: { pure_vector: true, no_raster_embed: true, outline_text: true, flatten_transparency: true, clean_metadata: true, rasterize: false, include_background: false, resolution_preset: '3mp_sq', megapixels: 3, width: 1732, height: 1732, dpi: 300, formats: ['svg', 'eps'] } },
    { id: 'motion_clean_4k', name: 'Motion Clean 4K', mcp_target: 'effectcraft', settings: { pure_vector: false, no_raster_embed: false, outline_text: true, flatten_transparency: false, clean_metadata: true, rasterize: true, include_background: true, resolution_preset: '4k_uhd', megapixels: 8, width: 3840, height: 2160, dpi: 72, formats: ['mp4'], video: { fps: 30, duration: 10, seamless_loop: false, strip_audio: true } } },
    { id: 'clean_vector_16mp', name: 'Clean Vector 16 MP', mcp_target: 'vectorcraft', settings: { pure_vector: true, no_raster_embed: true, outline_text: true, flatten_transparency: true, clean_metadata: true, rasterize: false, include_background: true, resolution_preset: '16mp', megapixels: 16, width: 4000, height: 4000, dpi: 300, formats: ['svg', 'eps', 'jpg'] } },
    { id: 'seamless_pattern', name: 'Seamless Pattern', mcp_target: 'vectorcraft', settings: { pure_vector: true, no_raster_embed: true, outline_text: true, flatten_transparency: true, clean_metadata: true, rasterize: false, include_background: true, resolution_preset: '16mp', megapixels: 16, width: 4000, height: 4000, dpi: 300, formats: ['svg', 'eps', 'png'] } },
    { id: 'raster_bg_25mp', name: 'Raster Background 25 MP', mcp_target: 'vectorcraft', settings: { pure_vector: false, no_raster_embed: false, outline_text: true, flatten_transparency: true, clean_metadata: true, rasterize: true, include_background: true, resolution_preset: '25mp', megapixels: 24, width: 6000, height: 4000, dpi: 300, formats: ['jpg', 'png'] } },
    { id: 'motion_loop_4k', name: 'Motion Loop 4K', mcp_target: 'effectcraft', settings: { pure_vector: false, no_raster_embed: false, outline_text: true, flatten_transparency: false, clean_metadata: true, rasterize: true, include_background: true, resolution_preset: '4k_uhd', megapixels: 8, width: 3840, height: 2160, dpi: 72, formats: ['mp4'], video: { fps: 30, duration: 10, seamless_loop: true, strip_audio: true } } },
    { id: 'transparent_overlay', name: 'Transparent Overlay', mcp_target: 'auto', settings: { pure_vector: true, no_raster_embed: true, outline_text: true, flatten_transparency: false, clean_metadata: true, rasterize: false, include_background: false, resolution_preset: '16mp', megapixels: 16, width: 4000, height: 4000, dpi: 300, formats: ['svg', 'png'] } },
  ],
  resolution_presets: [
    { id: '3mp', label: '3 MP (2000 x 1500)', megapixels: 3, width: 2000, height: 1500 },
    { id: '3mp_sq', label: '3 MP Square (1732 x 1732)', megapixels: 3, width: 1732, height: 1732 },
    { id: '4mp', label: '4 MP (2560 x 1600)', megapixels: 4, width: 2560, height: 1600 },
    { id: '12mp', label: '12 MP (4000 x 3000)', megapixels: 12, width: 4000, height: 3000 },
    { id: '16mp', label: '16 MP (4000 x 4000)', megapixels: 16, width: 4000, height: 4000 },
    { id: '16mp_wide', label: '16 MP Wide (5333 x 3000)', megapixels: 16, width: 5333, height: 3000 },
    { id: '25mp', label: '25 MP (6000 x 4000)', megapixels: 24, width: 6000, height: 4000 },
    { id: 'fhd', label: 'Full HD Video (1920 x 1080)', megapixels: 2, width: 1920, height: 1080 },
    { id: '4k_uhd', label: '4K UHD Video (3840 x 2160)', megapixels: 8, width: 3840, height: 2160 },
    { id: 'custom', label: 'Custom (W x H)', megapixels: 0, width: 4000, height: 4000 },
  ],
  adobe_categories: [
    { id: 1, name: 'Animals' }, { id: 2, name: 'Buildings and Architecture' }, { id: 3, name: 'Business' },
    { id: 4, name: 'Drinks' }, { id: 5, name: 'The Environment' }, { id: 6, name: 'States of Mind' },
    { id: 7, name: 'Food' }, { id: 8, name: 'Graphic Resources' }, { id: 9, name: 'Hobbies and Leisure' },
    { id: 10, name: 'Industry' }, { id: 11, name: 'Landscapes' }, { id: 12, name: 'Lifestyle' },
    { id: 13, name: 'People' }, { id: 14, name: 'Plants and Flowers' }, { id: 15, name: 'Culture and Religion' },
    { id: 16, name: 'Science' }, { id: 17, name: 'Social Issues' }, { id: 18, name: 'Sports' },
    { id: 19, name: 'Technology' }, { id: 20, name: 'Transport' }, { id: 21, name: 'Travel' },
  ],
  shutterstock_categories: [
    'Abstract', 'Animals/Wildlife', 'Arts', 'Backgrounds/Textures', 'Beauty/Fashion', 'Buildings/Landmarks',
    'Business/Finance', 'Celebrities', 'Education', 'Food and drink', 'Healthcare/Medical', 'Holidays',
    'Industrial', 'Interiors', 'Miscellaneous', 'Nature', 'Objects', 'Parks/Outdoor', 'People',
    'Religion', 'Science', 'Signs/Symbols', 'Sports/Recreation', 'Technology', 'Transportation', 'Vintage',
  ],
  default_settings: {
    pure_vector: true,
    no_raster_embed: true,
    outline_text: true,
    flatten_transparency: true,
    clean_metadata: true,
    microstock_guard: true,
    rasterize: false,
    include_background: true,
    background_color: '#ffffff',
    resolution_preset: '3mp',
    megapixels: 3,
    width: 2000,
    height: 1500,
    dpi: 300,
    color_mode: 'srgb',
    formats: ['svg', 'eps'],
    video: { fps: 30, duration: 10, seamless_loop: true, strip_audio: true },
    csv_platforms: { adobe: true, shutterstock: true, vecteezy: true },
    vecteezy_strip_ext: false,
    ai_generated_disclosure: false,
    save_csv_to_folder: true,
    save_source_project: true,
  },
  agents: [],
  default_agent_id: 'agy',
};

const state = {
  initialized: false,
  config: FALLBACK_CONFIG,
  draftSettings: JSON.parse(JSON.stringify(FALLBACK_CONFIG.default_settings)),
  draftMetadata: {
    title: '',
    description: '',
    keywords: [],
    adobe_category: 8,
    shutterstock_categories: [],
    vecteezy_license: 'pro',
    illustration: true,
    mature_content: false,
    editorial: false,
  },
  selectedAgentId: 'agy',
  projects: [],
  project: null,
  outputDir: '',
  assets: [],
  csvWarnings: [],
  csvReport: null,
  selectedAsset: null,
  assetFilter: 'all',
  stageBg: 'checker',
  stageZoom: 'fit',
  mobileTab: 'chat',
  planMode: false,
  streaming: false,
  abortCtrl: null,
  loadingProjects: false,
  errorText: '',
};

let toastTimer = null;

function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function formatRichText(raw) {
  const text = String(raw ?? '');
  const parts = text.split(/(```[\s\S]*?```)/g);
  return parts.map((part) => {
    if (part.startsWith('```') && part.endsWith('```')) {
      const inner = part.slice(3, -3).replace(/^[a-zA-Z0-9_-]+\n/, '');
      return `<pre><code>${esc(inner)}</code></pre>`;
    }
    return esc(part)
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  }).join('');
}

function showToast(msg, isErr = false) {
  const el = document.getElementById('ac-toast');
  if (!el) return;
  el.textContent = msg;
  el.style.borderColor = isErr ? '#ef4444' : '';
  el.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3600);
}

function getActiveAgent() {
  const agents = state.config?.agents || [];
  return agents.find((a) => a.id === state.selectedAgentId) || agents[0] || null;
}

function getActiveAgentLabel() {
  const ag = getActiveAgent();
  if (!ag) return state.selectedAgentId === 'agy' ? 'Antigravity CLI' : state.selectedAgentId;
  return ag.name || ag.id;
}

function getActiveSettings() {
  return state.project?.settings || state.draftSettings || state.config.default_settings;
}

function getActiveMetadata() {
  return state.project?.metadata || state.draftMetadata || {
    title: '',
    description: '',
    keywords: [],
    adobe_category: 8,
    shutterstock_categories: [],
    vecteezy_license: 'pro',
    illustration: true,
    mature_content: false,
    editorial: false,
  };
}

async function apiJson(url, opts = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const j = await res.json();
      detail = j.detail || j.error || detail;
    } catch (_) {}
    if (res.status === 404 && url.startsWith(API_BASE)) {
      detail = 'Endpoint ArtCoding belum aktif (404). Restart server OWS lokal.';
    }
    throw new Error(detail);
  }
  return res.json();
}

function assetUrl(filename, download = false) {
  if (!state.project) return '';
  const base = `${API_BASE}/projects/${encodeURIComponent(state.project.id)}/assets/${encodeURIComponent(filename)}`;
  const a = state.assets.find((x) => x.name === filename);
  const v = a ? `?v=${encodeURIComponent(a.mtime)}` : '';
  if (download) return `${base}${v ? `${v}&` : '?'}download=1`;
  return `${base}${v}`;
}

function getContainer() {
  return document.getElementById('artcoding-container');
}

function renderShell() {
  const root = getContainer();
  if (!root || root.dataset.acBuilt === '17') return;
  root.dataset.acBuilt = '17';
  root.innerHTML = `
    <div class="ac-toolbar" role="toolbar" aria-label="Kontrol Proyek ArtCoding">
      <div class="ac-toolbar-row">
        <div class="ac-toolbar-group">
          <span class="ac-brand-title">ArtCoding</span>
          <select id="ac-project-select" class="ac-select" aria-label="Pilih proyek ArtCoding"></select>
          <button type="button" id="ac-new-project-btn" class="ac-btn ac-btn-primary">Proyek Baru</button>
          <button type="button" id="ac-delete-project-btn" class="ac-btn ac-btn-danger" title="Hapus proyek aktif beserta folder output di disk" aria-label="Hapus proyek dan folder proyek aktif">Hapus Proyek</button>
          <button type="button" id="ac-agy-status" class="ac-status-chip" title="Klik untuk segarkan daftar agent dan status">
            <span class="ac-dot" aria-hidden="true"></span>
            <span id="ac-agy-status-text">Memuat agent...</span>
          </button>
          <button type="button" id="ac-settings-btn" class="ac-btn">Setting MCP &amp; CSV</button>
          <button type="button" id="ac-open-folder-btn" class="ac-btn">Buka Folder</button>
        </div>
      </div>

      <div class="ac-toolbar-row ac-toolbar-row-sub">
        <div class="ac-toolbar-group">
          <select id="ac-mcp-select" class="ac-select" aria-label="Target MCP desain">
            <option value="auto">MCP: Auto (VC + EC)</option>
            <option value="vectorcraft">MCP: VectorCraft</option>
            <option value="effectcraft">MCP: EffectCraft</option>
          </select>
          <select id="ac-preset-select" class="ac-select" aria-label="Preset microstock"></select>
          <select id="ac-agent-select" class="ac-select" aria-label="Pilih agent AI"></select>
          <select id="ac-model-select" class="ac-select" aria-label="Pilih model"></select>
        </div>
      </div>
    </div>

    <div class="ac-mobile-tabs" role="tablist" aria-label="Navigasi panel ArtCoding">
      <button type="button" class="ac-mobile-tab" data-mtab="assets" role="tab">Aset</button>
      <button type="button" class="ac-mobile-tab active" data-mtab="chat" role="tab">Chat</button>
      <button type="button" class="ac-mobile-tab" data-mtab="preview" role="tab">Preview</button>
    </div>

    <div id="ac-workspace" class="ac-workspace" data-mobile-tab="chat">
      <aside class="ac-panel ac-assets-panel" aria-label="Daftar file hasil desain">
        <div class="ac-panel-head">
          <h2 class="ac-panel-title">Output Aset</h2>
          <button type="button" id="ac-refresh-assets-btn" class="ac-btn ac-btn-sm">Refresh</button>
        </div>
        <div class="ac-filter-row" role="group" aria-label="Filter tipe file">
          <button type="button" class="ac-filter-btn active" data-filter="all">Semua</button>
          <button type="button" class="ac-filter-btn" data-filter="video">Video</button>
          <button type="button" class="ac-filter-btn" data-filter="vector">Vector</button>
          <button type="button" class="ac-filter-btn" data-filter="image">Gambar</button>
          <button type="button" class="ac-filter-btn" data-filter="project">Proyek</button>
        </div>
        <div id="ac-assets-list" class="ac-assets-list"></div>
      </aside>

      <section class="ac-panel ac-chat-panel" aria-label="Chat desain dengan agent">
        <div class="ac-panel-head">
          <h2 class="ac-panel-title" id="ac-chat-heading">Chat MCP</h2>
          <span id="ac-dim-badge" class="ac-status-chip">Vector · 3 MP · 2000x1500</span>
        </div>
        <div id="ac-chat-log" class="ac-chat-log"></div>
        <div class="ac-composer-wrap">
          <div class="ac-composer-box">
            <textarea id="ac-composer-input" class="ac-composer-input" placeholder="Tulis arahan desain untuk VectorCraft atau EffectCraft..." aria-label="Instruksi desain"></textarea>
            <div class="ac-composer-actions">
              <label class="ac-check-label">
                <input type="checkbox" id="ac-plan-toggle">
                <span>Mode Plan</span>
              </label>
              <div class="ac-toolbar-group">
                <button type="button" id="ac-stop-btn" class="ac-btn ac-btn-danger ac-btn-sm" hidden>Stop</button>
                <button type="button" id="ac-send-btn" class="ac-btn ac-btn-primary ac-btn-sm">Kirim</button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section class="ac-panel ac-preview-panel" aria-label="Preview hasil dan inspector microstock">
        <div class="ac-stage-toolbar">
          <button type="button" class="ac-btn ac-btn-sm" data-bg="checker" title="Latar checkerboard">Grid</button>
          <button type="button" class="ac-btn ac-btn-sm" data-bg="dark" title="Latar gelap">Gelap</button>
          <button type="button" class="ac-btn ac-btn-sm" data-bg="light" title="Latar terang">Terang</button>
          <button type="button" class="ac-btn ac-btn-sm" data-zoom="fit">Fit</button>
          <button type="button" id="ac-open-app-btn" class="ac-btn ac-btn-sm" hidden>Buka di App</button>
          <button type="button" id="ac-delete-asset-btn" class="ac-btn ac-btn-danger ac-btn-sm" hidden>Hapus</button>
        </div>
        <div id="ac-stage-viewport" class="ac-stage-viewport bg-checker"></div>

        <div class="ac-inspector">
          <div class="ac-inspector-tabs" role="tablist">
            <button type="button" class="ac-tab-btn active" role="tab" aria-selected="true">Info &amp; Validasi</button>
          </div>
          <div id="ac-inspector-body" class="ac-inspector-body"></div>
        </div>
      </section>
    </div>

    <div id="ac-drawer-backdrop" class="ac-drawer-backdrop" role="dialog" aria-modal="true" aria-labelledby="ac-drawer-title">
      <div class="ac-drawer">
        <div class="ac-drawer-head">
          <h2 id="ac-drawer-title">Setting MCP, Metadata &amp; CSV</h2>
          <button type="button" id="ac-drawer-close" class="ac-btn ac-btn-sm">Tutup</button>
        </div>
        <div id="ac-drawer-body" class="ac-drawer-body"></div>
        <div class="ac-drawer-foot">
          <button type="button" id="ac-drawer-cancel" class="ac-btn">Batal</button>
          <button type="button" id="ac-drawer-save" class="ac-btn ac-btn-primary">Simpan Pengaturan &amp; CSV</button>
        </div>
      </div>
    </div>

    <div id="ac-modal-backdrop" class="ac-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="ac-modal-title">
      <div class="ac-modal">
        <h2 id="ac-modal-title">Buat Proyek ArtCoding</h2>
        <div class="ac-field">
          <label for="ac-new-name">Nama Proyek</label>
          <input id="ac-new-name" class="ac-input" type="text" placeholder="Contoh: Gelombang Abstrak 4K" maxlength="80">
        </div>
        <div class="ac-field">
          <label for="ac-new-preset">Preset Microstock</label>
          <select id="ac-new-preset" class="ac-select" style="max-width:none;"></select>
        </div>
        <div class="ac-field">
          <label for="ac-new-mcp">Target MCP</label>
          <select id="ac-new-mcp" class="ac-select" style="max-width:none;">
            <option value="auto">Auto (VectorCraft + EffectCraft)</option>
            <option value="vectorcraft">VectorCraft</option>
            <option value="effectcraft">EffectCraft</option>
          </select>
        </div>
        <div class="ac-action-row" style="justify-content:flex-end;">
          <button type="button" id="ac-modal-cancel" class="ac-btn">Batal</button>
          <button type="button" id="ac-modal-create" class="ac-btn ac-btn-primary">Buat Proyek</button>
        </div>
      </div>
    </div>

    <div id="ac-toast" class="ac-toast" role="status" aria-live="polite"></div>
  `;

  populateConfigSelectors();
  bindEvents();
}

function bindEvents() {
  document.getElementById('ac-project-select')?.addEventListener('change', (e) => {
    if (e.target.value) loadProject(e.target.value);
  });

  document.getElementById('ac-new-project-btn')?.addEventListener('click', openNewProjectModal);
  document.getElementById('ac-modal-cancel')?.addEventListener('click', closeNewProjectModal);
  document.getElementById('ac-modal-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'ac-modal-backdrop') closeNewProjectModal();
  });
  document.getElementById('ac-modal-create')?.addEventListener('click', handleCreateProject);
  document.getElementById('ac-new-name')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleCreateProject();
    }
  });

  document.getElementById('ac-delete-project-btn')?.addEventListener('click', handleDeleteProject);
  document.getElementById('ac-mcp-select')?.addEventListener('change', async (e) => {
    if (!state.project) {
      showToast('Target MCP disimpan untuk proyek baru.');
      return;
    }
    await patchProject({ mcp_target: e.target.value });
  });
  document.getElementById('ac-preset-select')?.addEventListener('change', async (e) => {
    const p = (state.config?.presets || FALLBACK_CONFIG.presets).find((x) => x.id === e.target.value);
    if (!p) return;
    if (!state.project) {
      const cloned = JSON.parse(JSON.stringify(p.settings || {}));
      state.draftSettings = {
        ...state.draftSettings,
        ...cloned,
        video: cloned.video ? { ...(state.draftSettings.video || {}), ...cloned.video } : state.draftSettings.video,
      };
      syncDimBadge();
      showToast(`Preset default dipilih: ${p.name}`);
      return;
    }
    await patchProject({ preset: p.id, mcp_target: p.mcp_target, settings: p.settings });
    state.draftSettings = JSON.parse(JSON.stringify(state.project.settings || p.settings));
    showToast(`Preset diterapkan: ${p.name}`);
  });
  document.getElementById('ac-agent-select')?.addEventListener('change', async (e) => {
    state.selectedAgentId = e.target.value;
    populateModelSelect();
    updateStatusChip();
    const firstModel = document.getElementById('ac-model-select')?.value || '';
    if (state.project) {
      await patchProject({ agent_id: state.selectedAgentId, model: firstModel });
    }
  });
  document.getElementById('ac-model-select')?.addEventListener('change', async (e) => {
    if (!state.project) return;
    await patchProject({ model: e.target.value });
  });

  document.getElementById('ac-agy-status')?.addEventListener('click', () => {
    initData(true);
  });

  document.getElementById('ac-settings-btn')?.addEventListener('click', openSettingsDrawer);
  document.getElementById('ac-drawer-close')?.addEventListener('click', closeSettingsDrawer);
  document.getElementById('ac-drawer-cancel')?.addEventListener('click', closeSettingsDrawer);
  document.getElementById('ac-drawer-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'ac-drawer-backdrop') closeSettingsDrawer();
  });
  document.getElementById('ac-drawer-save')?.addEventListener('click', handleSaveSettingsDrawer);

  document.getElementById('ac-open-folder-btn')?.addEventListener('click', async () => {
    if (!state.project) {
      showToast('Buat atau pilih proyek dulu untuk membuka folder output.', true);
      return;
    }
    try {
      await apiJson(`${API_BASE}/projects/${encodeURIComponent(state.project.id)}/open-folder`, { method: 'POST' });
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('ac-refresh-assets-btn')?.addEventListener('click', () => {
    if (!state.project) {
      initData(true);
      return;
    }
    refreshAssets();
  });

  document.querySelectorAll('#artcoding-container .ac-filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.assetFilter = btn.dataset.filter || 'all';
      document.querySelectorAll('#artcoding-container .ac-filter-btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderAssets();
    });
  });

  document.querySelectorAll('#artcoding-container .ac-mobile-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mobileTab = btn.dataset.mtab || 'chat';
      const ws = document.getElementById('ac-workspace');
      if (ws) ws.dataset.mobileTab = state.mobileTab;
      document.querySelectorAll('#artcoding-container .ac-mobile-tab').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });

  document.getElementById('ac-plan-toggle')?.addEventListener('change', (e) => {
    state.planMode = Boolean(e.target.checked);
  });

  document.getElementById('ac-composer-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  });

  document.getElementById('ac-send-btn')?.addEventListener('click', handleSendMessage);
  document.getElementById('ac-stop-btn')?.addEventListener('click', () => {
    if (state.abortCtrl) state.abortCtrl.abort();
  });

  document.querySelectorAll('#artcoding-container [data-bg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.stageBg = btn.dataset.bg || 'checker';
      const vp = document.getElementById('ac-stage-viewport');
      if (vp) vp.className = `ac-stage-viewport bg-${state.stageBg}`;
    });
  });

  document.querySelectorAll('#artcoding-container [data-zoom]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.stageZoom = btn.dataset.zoom || 'fit';
      renderPreview();
    });
  });

  document.getElementById('ac-open-app-btn')?.addEventListener('click', handleOpenAssetInApp);
  document.getElementById('ac-delete-asset-btn')?.addEventListener('click', handleDeleteSelectedAsset);

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (document.getElementById('ac-drawer-backdrop')?.classList.contains('open')) {
      closeSettingsDrawer();
    } else if (document.getElementById('ac-modal-backdrop')?.classList.contains('open')) {
      closeNewProjectModal();
    }
  });
}

function updateStatusChip() {
  const chip = document.getElementById('ac-agy-status');
  const txt = document.getElementById('ac-agy-status-text');
  const head = document.getElementById('ac-chat-heading');
  if (!chip || !txt) return;

  if (state.errorText) {
    chip.className = 'ac-status-chip is-warn';
    txt.textContent = 'Gagal memuat (klik ulang)';
    chip.title = state.errorText;
    return;
  }

  const ag = getActiveAgent();
  if (head) {
    head.textContent = ag ? `Chat: ${ag.name}` : 'Chat MCP';
  }
  if (!ag) {
    chip.className = 'ac-status-chip is-warn';
    txt.textContent = 'Belum ada agent';
    chip.title = 'Klik untuk memuat ulang daftar agent';
    return;
  }
  if (ag.available) {
    chip.className = 'ac-status-chip is-ok';
    txt.textContent = ag.kind === 'agy' ? 'agy siap' : 'Agent siap';
    chip.title = `${ag.name} aktif. Klik untuk refresh.`;
  } else {
    chip.className = 'ac-status-chip is-warn';
    txt.textContent = ag.installed ? 'Belum login' : 'Tidak terinstal';
    chip.title = ag.error || '';
  }
}

async function initData(forceRefresh = false) {
  state.loadingProjects = true;
  state.errorText = '';
  const statusTxt = document.getElementById('ac-agy-status-text');
  if (statusTxt) statusTxt.textContent = 'Memuat agent...';
  renderAssets();

  try {
    const qs = forceRefresh ? '?refresh=1' : '';
    const [cfg, listRes] = await Promise.all([
      apiJson(`${API_BASE}/config${qs}`),
      apiJson(`${API_BASE}/projects`),
    ]);
    state.config = { ...FALLBACK_CONFIG, ...cfg };
    state.projects = listRes.projects || [];
    if (!state.project) {
      state.selectedAgentId = state.config.default_agent_id || state.selectedAgentId || 'agy';
      state.draftSettings = JSON.parse(JSON.stringify(state.config.default_settings || FALLBACK_CONFIG.default_settings));
    }
    populateConfigSelectors();
    updateStatusChip();

    renderProjectSelect();
    if (state.projects.length > 0) {
      const targetId = state.project && state.projects.some((p) => p.id === state.project.id)
        ? state.project.id
        : state.projects[0].id;
      await loadProject(targetId);
    } else {
      state.project = null;
      state.assets = [];
      renderAll();
    }
  } catch (err) {
    state.errorText = err.message;
    populateConfigSelectors();
    updateStatusChip();
    renderAll();
  } finally {
    state.loadingProjects = false;
  }
}

function populateConfigSelectors() {
  const presetOpts = (state.config?.presets || [])
    .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
    .join('');
  const presetSel = document.getElementById('ac-preset-select');
  const newPresetSel = document.getElementById('ac-new-preset');
  if (presetSel) presetSel.innerHTML = presetOpts;
  if (newPresetSel) newPresetSel.innerHTML = presetOpts;

  const agentSel = document.getElementById('ac-agent-select');
  if (agentSel) {
    const agents = state.config?.agents || [];
    if (agents.length) {
      agentSel.disabled = false;
      agentSel.innerHTML = agents
        .map((a) => `<option value="${esc(a.id)}" ${a.id === state.selectedAgentId ? 'selected' : ''}>${esc(a.name)}</option>`)
        .join('');
      if (!agents.some((a) => a.id === state.selectedAgentId)) {
        state.selectedAgentId = agents[0].id;
        agentSel.value = state.selectedAgentId;
      }
    } else {
      agentSel.innerHTML = '<option value="agy">Antigravity CLI (default)</option>';
      agentSel.disabled = false;
    }
  }
  populateModelSelect();
}

function populateModelSelect() {
  const modelSel = document.getElementById('ac-model-select');
  if (!modelSel) return;
  const ag = getActiveAgent();
  const models = ag?.models || [];
  if (models.length) {
    modelSel.innerHTML = models
      .map((m) => `<option value="${esc(m.id)}">${esc(m.label || m.id)}</option>`)
      .join('');
    if (state.project?.model && models.some((m) => m.id === state.project.model)) {
      modelSel.value = state.project.model;
    }
  } else {
    modelSel.innerHTML = '<option value="">Model default</option>';
  }
}

function renderProjectSelect() {
  const sel = document.getElementById('ac-project-select');
  if (!sel) return;
  if (!state.projects.length) {
    sel.innerHTML = '<option value="">Belum ada proyek</option>';
    sel.disabled = true;
    return;
  }
  sel.disabled = false;
  sel.innerHTML = state.projects
    .map((p) => `<option value="${esc(p.id)}" ${state.project?.id === p.id ? 'selected' : ''}>${esc(p.name)} (${p.asset_count || 0})</option>`)
    .join('');
}

async function loadProject(projectId) {
  try {
    const res = await apiJson(`${API_BASE}/projects/${encodeURIComponent(projectId)}`);
    state.project = res.project;
    state.outputDir = res.output_dir || '';
    state.assets = res.assets || [];
    state.csvWarnings = res.csv_warnings || [];
    state.csvReport = res.csv_report || null;
    state.draftSettings = JSON.parse(JSON.stringify(res.project.settings || state.config.default_settings));
    state.draftMetadata = JSON.parse(JSON.stringify(res.project.metadata || state.draftMetadata));
    if (state.project.agent_id) {
      state.selectedAgentId = state.project.agent_id;
    }
    state.selectedAsset = state.assets.find((a) => a.previewable)?.name || state.assets[0]?.name || null;
    populateConfigSelectors();
    syncToolbarFromProject();
    updateStatusChip();
    renderAll();
  } catch (err) {
    showToast(`Gagal membuka proyek: ${err.message}`, true);
  }
}

function syncDimBadge() {
  const dimBadge = document.getElementById('ac-dim-badge');
  if (!dimBadge) return;
  const s = getActiveSettings();
  const mode = s.pure_vector ? 'Vector' : (s.rasterize ? 'Raster' : 'Mix');
  dimBadge.textContent = `${mode} · ${s.megapixels || 0} MP · ${s.width}x${s.height}`;
}

function syncToolbarFromProject() {
  if (!state.project) {
    syncDimBadge();
    return;
  }
  const p = state.project;
  const mcpSel = document.getElementById('ac-mcp-select');
  const presetSel = document.getElementById('ac-preset-select');
  const agentSel = document.getElementById('ac-agent-select');
  const modelSel = document.getElementById('ac-model-select');
  const projSel = document.getElementById('ac-project-select');
  if (mcpSel) mcpSel.value = p.mcp_target || 'auto';
  if (presetSel) presetSel.value = p.preset || 'clean_vector_3mp';
  if (agentSel && p.agent_id) agentSel.value = p.agent_id;
  if (modelSel && p.model) modelSel.value = p.model;
  if (projSel) projSel.value = p.id;
  syncDimBadge();
}

async function patchProject(payload) {
  if (!state.project) return;
  try {
    const res = await apiJson(`${API_BASE}/projects/${encodeURIComponent(state.project.id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    state.project = res.project;
    state.assets = res.assets || state.assets;
    state.csvWarnings = res.csv_warnings || [];
    if (res.csv_report) state.csvReport = res.csv_report;
    syncToolbarFromProject();
    renderAssets();
    renderInspector();
  } catch (err) {
    showToast(err.message, true);
  }
}

function openNewProjectModal() {
  populateConfigSelectors();
  const modal = document.getElementById('ac-modal-backdrop');
  if (!modal) return;
  const activePreset = state.project?.preset || document.getElementById('ac-preset-select')?.value || 'clean_vector_3mp';
  const newPresetSel = document.getElementById('ac-new-preset');
  if (newPresetSel && activePreset) newPresetSel.value = activePreset;
  modal.classList.add('open');
  const inp = document.getElementById('ac-new-name');
  if (inp) {
    inp.value = '';
    inp.focus();
  }
}

function closeNewProjectModal() {
  document.getElementById('ac-modal-backdrop')?.classList.remove('open');
}

async function handleCreateProject() {
  const name = document.getElementById('ac-new-name')?.value?.trim() || 'Proyek ArtCoding Baru';
  const preset = document.getElementById('ac-new-preset')?.value || 'clean_vector_3mp';
  const mcpTarget = document.getElementById('ac-new-mcp')?.value || 'auto';
  const agentId = document.getElementById('ac-agent-select')?.value || state.selectedAgentId || 'agy';
  const model = document.getElementById('ac-model-select')?.value || '';
  const presetObj = (state.config?.presets || FALLBACK_CONFIG.presets).find((x) => x.id === preset);
  const basePrefs = {
    microstock_guard: state.draftSettings?.microstock_guard,
    background_color: state.draftSettings?.background_color,
    csv_platforms: state.draftSettings?.csv_platforms,
    vecteezy_strip_ext: state.draftSettings?.vecteezy_strip_ext,
    ai_generated_disclosure: state.draftSettings?.ai_generated_disclosure,
    save_csv_to_folder: state.draftSettings?.save_csv_to_folder,
    save_source_project: state.draftSettings?.save_source_project,
  };
  const projectSettings = JSON.parse(JSON.stringify({
    ...(state.config?.default_settings || FALLBACK_CONFIG.default_settings),
    ...basePrefs,
    ...(presetObj?.settings || {}),
  }));
  try {
    const res = await apiJson(`${API_BASE}/projects`, {
      method: 'POST',
      body: JSON.stringify({
        name,
        preset,
        mcp_target: mcpTarget,
        agent_id: agentId,
        model,
        settings: projectSettings,
        metadata: state.draftMetadata,
      }),
    });
    closeNewProjectModal();
    state.errorText = '';
    const listRes = await apiJson(`${API_BASE}/projects`);
    state.projects = listRes.projects || [];
    state.project = res.project;
    state.draftSettings = JSON.parse(JSON.stringify(res.project.settings || projectSettings));
    state.draftMetadata = JSON.parse(JSON.stringify(res.project.metadata || state.draftMetadata));
    state.csvReport = null;
    state.csvWarnings = [];
    state.outputDir = res.output_dir || '';
    state.assets = [];
    state.selectedAsset = null;
    state.selectedAgentId = res.project.agent_id || agentId;
    renderProjectSelect();
    populateConfigSelectors();
    syncToolbarFromProject();
    updateStatusChip();
    renderAll();
    showToast(`Proyek "${res.project.name}" siap dipakai.`);
  } catch (err) {
    showToast(err.message, true);
  }
}

async function handleDeleteProject() {
  if (!state.project) {
    showToast('Belum ada proyek yang bisa dihapus.', true);
    return;
  }
  const folderHint = state.outputDir ? `\nFolder: ${state.outputDir.replace(/[\\/]output$/, '')}` : '';
  const ok = window.confirm(`Hapus proyek "${state.project.name}" beserta seluruh folder & file di dalamnya?${folderHint}`);
  if (!ok) return;
  try {
    await apiJson(`${API_BASE}/projects/${encodeURIComponent(state.project.id)}`, { method: 'DELETE' });
    const listRes = await apiJson(`${API_BASE}/projects`);
    state.projects = listRes.projects || [];
    state.project = null;
    state.assets = [];
    state.selectedAsset = null;
    renderProjectSelect();
    if (state.projects.length > 0) {
      await loadProject(state.projects[0].id);
    } else {
      renderAll();
    }
    showToast('Proyek dihapus.');
  } catch (err) {
    showToast(err.message, true);
  }
}

async function refreshAssets() {
  if (!state.project) return;
  try {
    const res = await apiJson(`${API_BASE}/projects/${encodeURIComponent(state.project.id)}/assets`);
    state.assets = res.assets || [];
    if (state.selectedAsset && !state.assets.some((a) => a.name === state.selectedAsset)) {
      state.selectedAsset = state.assets[0]?.name || null;
    } else if (!state.selectedAsset && state.assets.length > 0) {
      state.selectedAsset = state.assets.find((a) => a.previewable)?.name || state.assets[0].name;
    }
    renderAssets();
    renderPreview();
    renderInspector();
  } catch (err) {
    showToast(err.message, true);
  }
}

function renderAll() {
  renderProjectSelect();
  renderAssets();
  renderChat();
  renderPreview();
  renderInspector();
  syncDimBadge();
}

function renderAssets() {
  const listEl = document.getElementById('ac-assets-list');
  if (!listEl) return;

  if (state.errorText) {
    listEl.innerHTML = `
      <div class="ac-state-box is-error">
        <span>Gagal memuat: ${esc(state.errorText)}</span>
        <button type="button" id="ac-retry-btn" class="ac-btn ac-btn-sm">Muat Ulang</button>
      </div>
    `;
    document.getElementById('ac-retry-btn')?.addEventListener('click', () => initData(true));
    return;
  }
  if (!state.project) {
    listEl.innerHTML = `<div class="ac-state-box">Belum ada proyek. Klik <strong>Proyek Baru</strong> untuk mulai mendesain.</div>`;
    return;
  }

  const filtered = state.assets.filter((a) => state.assetFilter === 'all' || a.kind === state.assetFilter);
  if (!filtered.length) {
    listEl.innerHTML = `<div class="ac-state-box">Belum ada file ${state.assetFilter === 'all' ? 'output' : esc(state.assetFilter)} di proyek ini. Kirim arahan ke chat untuk menghasilkan aset.</div>`;
    return;
  }

  listEl.innerHTML = filtered.map((a) => {
    const dim = a.width && a.height ? `${a.width}x${a.height}` : formatBytes(a.size);
    const checkHtml = a.checks_ok
      ? '<span class="ac-check-ok">OK</span>'
      : `<span class="ac-check-warn">${a.warnings.length} warn</span>`;
    return `
      <button type="button" class="ac-asset-item ${state.selectedAsset === a.name ? 'active' : ''}" data-asset="${esc(a.name)}">
        <div class="ac-asset-top">
          <span class="ac-asset-name" title="${esc(a.name)}">${esc(a.name)}</span>
          <span class="ac-ext-tag">${esc(a.ext)}</span>
        </div>
        <div class="ac-asset-meta">
          <span>${esc(dim)}</span>
          ${checkHtml}
        </div>
      </button>
    `;
  }).join('');

  listEl.querySelectorAll('.ac-asset-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedAsset = btn.dataset.asset;
      renderAssets();
      renderPreview();
      renderInspector();
    });
  });
}

function renderChat() {
  const log = document.getElementById('ac-chat-log');
  if (!log) return;

  if (state.errorText && !state.project) {
    log.innerHTML = `
      <div class="ac-state-box is-error">
        <p>${esc(state.errorText)}</p>
        <button type="button" id="ac-chat-retry-btn" class="ac-btn ac-btn-primary">Muat Ulang</button>
      </div>
    `;
    document.getElementById('ac-chat-retry-btn')?.addEventListener('click', () => initData(true));
    return;
  }

  if (!state.project) {
    log.innerHTML = `
      <div class="ac-state-box">
        <p>ArtCoding mendukung <strong>Antigravity CLI</strong> dan <strong>endpoint model OWS lain</strong> untuk menjalankan desain VectorCraft dan EffectCraft dengan preview langsung (.mp4, .svg, .png).</p>
        <button type="button" id="ac-empty-create-btn" class="ac-btn ac-btn-primary">Buat Proyek Pertama</button>
      </div>
    `;
    document.getElementById('ac-empty-create-btn')?.addEventListener('click', openNewProjectModal);
    return;
  }

  const msgs = state.project.messages || [];
  if (!msgs.length) {
    log.innerHTML = `
      <div class="ac-state-box">
        <p>Proyek <strong>${esc(state.project.name)}</strong> siap. Pilih agent (${esc(getActiveAgentLabel())}), preset cepat, atau tulis instruksi desain Anda.</p>
      </div>
    `;
    return;
  }

  log.innerHTML = msgs.map((m) => renderMessageHtml(m)).join('');
  bindAssetChips(log);
  log.scrollTop = log.scrollHeight;
}

function renderMessageHtml(m) {
  if (m.role === 'user') {
    return `
      <article class="ac-msg ac-msg-user">
        <div class="ac-msg-body">${formatRichText(m.content || '')}</div>
      </article>
    `;
  }
  const tools = Array.isArray(m.tools) ? m.tools : [];
  const toolsHtml = tools.length
    ? `<div class="ac-tools-list">${tools.map((t) => `
        <details class="ac-tool-pill">
          <summary><span>${esc(t.tool || 'tool')}</span><span>${esc(t.status || '')}</span></summary>
          ${t.command ? `<div class="ac-tool-cmd">${esc(t.command)}</div>` : ''}
        </details>
      `).join('')}</div>`
    : '';
  const assets = Array.isArray(m.assets) ? m.assets : [];
  const chipsHtml = assets.length
    ? `<div class="ac-asset-chips">${assets.map((fn) => `<button type="button" class="ac-asset-chip" data-open-asset="${esc(fn)}">Preview ${esc(fn)}</button>`).join('')}</div>`
    : '';
  const thinkHtml = m.thinking
    ? `<details class="ac-thinking"><summary>Proses berpikir</summary><div>${esc(m.thinking)}</div></details>`
    : '';
  return `
    <article class="ac-msg ac-msg-assistant">
      <div class="ac-msg-role">${esc(m.agent_label || getActiveAgentLabel())}</div>
      ${thinkHtml}
      ${toolsHtml}
      <div class="ac-msg-body">${formatRichText(m.content || '')}</div>
      ${chipsHtml}
    </article>
  `;
}

function bindAssetChips(scope) {
  scope.querySelectorAll('[data-open-asset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedAsset = btn.dataset.openAsset;
      renderAssets();
      renderPreview();
      renderInspector();
      if (window.innerWidth <= 960) {
        const ws = document.getElementById('ac-workspace');
        if (ws) ws.dataset.mobileTab = 'preview';
        document.querySelectorAll('#artcoding-container .ac-mobile-tab').forEach((b) => {
          b.classList.toggle('active', b.dataset.mtab === 'preview');
        });
      }
    });
  });
}

async function handleSendMessage() {
  if (state.streaming) return;
  if (!state.project) {
    openNewProjectModal();
    return;
  }
  const inp = document.getElementById('ac-composer-input');
  const sendBtn = document.getElementById('ac-send-btn');
  const stopBtn = document.getElementById('ac-stop-btn');
  const text = (inp?.value || '').trim();
  if (!text) return;

  const agentId = document.getElementById('ac-agent-select')?.value || state.selectedAgentId || 'agy';
  const model = document.getElementById('ac-model-select')?.value || state.project.model || '';
  const agentLabel = getActiveAgentLabel();

  inp.value = '';
  state.streaming = true;
  state.abortCtrl = new AbortController();
  if (sendBtn) sendBtn.disabled = true;
  if (stopBtn) stopBtn.hidden = false;

  const userMsg = { role: 'user', content: text };
  const assistantMsg = { role: 'assistant', agent_label: agentLabel, content: '', thinking: '', tools: [], assets: [] };
  state.project.messages = state.project.messages || [];
  state.project.messages.push(userMsg);
  renderChat();

  const log = document.getElementById('ac-chat-log');
  const liveEl = document.createElement('article');
  liveEl.className = 'ac-msg ac-msg-assistant';
  liveEl.innerHTML = `<div class="ac-msg-role">${esc(agentLabel)}</div><div class="ac-msg-body">Menjalankan permintaan...</div>`;
  log?.appendChild(liveEl);
  if (log) log.scrollTop = log.scrollHeight;

  const paintLive = () => {
    const toolsHtml = assistantMsg.tools.length
      ? `<div class="ac-tools-list">${assistantMsg.tools.map((t) => `
          <details class="ac-tool-pill">
            <summary><span>${esc(t.tool || 'tool')}</span><span>${esc(t.status || 'running')}</span></summary>
            ${t.command ? `<div class="ac-tool-cmd">${esc(t.command)}</div>` : ''}
          </details>
        `).join('')}</div>`
      : '';
    const chipsHtml = assistantMsg.assets.length
      ? `<div class="ac-asset-chips">${assistantMsg.assets.map((fn) => `<button type="button" class="ac-asset-chip" data-open-asset="${esc(fn)}">Preview ${esc(fn)}</button>`).join('')}</div>`
      : '';
    const thinkHtml = assistantMsg.thinking
      ? `<details class="ac-thinking"><summary>Proses berpikir</summary><div>${esc(assistantMsg.thinking)}</div></details>`
      : '';
    liveEl.innerHTML = `
      <div class="ac-msg-role">${esc(agentLabel)}</div>
      ${thinkHtml}
      ${toolsHtml}
      <div class="ac-msg-body">${formatRichText(assistantMsg.content || (assistantMsg.tools.length ? '' : 'Memproses...'))}</div>
      ${chipsHtml}
    `;
    bindAssetChips(liveEl);
    if (log) log.scrollTop = log.scrollHeight;
  };

  try {
    const res = await fetch(`${API_BASE}/projects/${encodeURIComponent(state.project.id)}/chat`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      signal: state.abortCtrl.signal,
      body: JSON.stringify({
        message: text,
        agent_id: agentId,
        model,
        mcp_target: document.getElementById('ac-mcp-select')?.value || state.project.mcp_target || 'auto',
        plan_mode: state.planMode,
        settings: state.project.settings,
      }),
    });
    if (!res.ok || !res.body) {
      let detail = `HTTP ${res.status}`;
      try {
        const j = await res.json();
        detail = j.detail || j.error || detail;
      } catch (_) {}
      throw new Error(detail);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() || '';
      for (const block of blocks) {
        const lines = block.split('\n');
        let evType = 'message';
        let dataRaw = '';
        for (const line of lines) {
          if (line.startsWith('event:')) evType = line.slice(6).trim();
          else if (line.startsWith('data:')) dataRaw += line.slice(5).trim();
        }
        if (!dataRaw || dataRaw === '[DONE]') continue;
        let payload = null;
        try { payload = JSON.parse(dataRaw); } catch (_) { continue; }
        if (evType === 'error') {
          throw new Error(payload.error || 'Terjadi kesalahan saat streaming agent.');
        }
        if (typeof payload.delta === 'string') {
          if (payload.thinking) assistantMsg.thinking += payload.delta;
          else assistantMsg.content += payload.delta;
        } else if (payload.type === 'tool_start') {
          assistantMsg.tools.push({
            step_id: payload.step_id,
            tool: payload.tool,
            command: payload.command || '',
            status: 'running',
          });
        } else if (payload.type === 'tool_output') {
          const found = [...assistantMsg.tools].reverse().find((t) => payload.step_id && t.step_id === payload.step_id);
          if (found) found.status = payload.summary || 'done';
        } else if (payload.type === 'art_asset' && payload.asset) {
          const idx = state.assets.findIndex((a) => a.name === payload.asset.name);
          if (idx >= 0) state.assets[idx] = payload.asset;
          else state.assets.unshift(payload.asset);
          if (!assistantMsg.assets.includes(payload.asset.name)) {
            assistantMsg.assets.push(payload.asset.name);
          }
          if (payload.asset.previewable) {
            state.selectedAsset = payload.asset.name;
          }
          renderAssets();
          renderPreview();
          renderInspector();
        } else if (payload.type === 'art_csv_report') {
          if (payload.metadata && state.project) {
            state.project.metadata = payload.metadata;
            state.draftMetadata = JSON.parse(JSON.stringify(payload.metadata));
          }
          state.csvReport = payload.csv_report || null;
          state.csvWarnings = payload.csv_warnings || [];
          renderInspector();
          if (document.getElementById('ac-drawer-backdrop')?.classList.contains('open')) {
            renderSettingsDrawerBody(true);
          }
          const writtenCount = Array.isArray(payload.csv_written) ? payload.csv_written.length : 0;
          if (state.csvReport?.passed) {
            showToast(`Metadata AI & CSV diperbarui (${writtenCount} file) dan lolos cek.`);
          } else {
            showToast(`CSV diperbarui (${writtenCount} file), cek catatan di Setting MCP & CSV.`, true);
          }
        } else if (payload.type === 'art_notice' && payload.message) {
          const isWarn = payload.level === 'warn' || payload.level === 'error';
          assistantMsg.content += (assistantMsg.content ? '\n\n' : '') + `[Peringatan] ${payload.message}`;
          showToast(payload.message, isWarn);
        }
        paintLive();
      }
    }
    state.project.messages.push(assistantMsg);
    renderProjectSelect();
  } catch (err) {
    if (err.name === 'AbortError') {
      assistantMsg.content += (assistantMsg.content ? '\n\n' : '') + '[Dihentikan oleh pengguna]';
      state.project.messages.push(assistantMsg);
      paintLive();
    } else {
      showToast(err.message, true);
      assistantMsg.content += (assistantMsg.content ? '\n\n' : '') + `Error: ${err.message}`;
      state.project.messages.push(assistantMsg);
      paintLive();
    }
  } finally {
    state.streaming = false;
    state.abortCtrl = null;
    if (sendBtn) sendBtn.disabled = false;
    if (stopBtn) stopBtn.hidden = true;
    renderChat();
  }
}

function renderPreview() {
  const vp = document.getElementById('ac-stage-viewport');
  const openAppBtn = document.getElementById('ac-open-app-btn');
  const delBtn = document.getElementById('ac-delete-asset-btn');
  if (!vp) return;

  vp.className = `ac-stage-viewport bg-${state.stageBg}`;
  const asset = state.assets.find((a) => a.name === state.selectedAsset) || null;

  if (!asset) {
    if (openAppBtn) openAppBtn.hidden = true;
    if (delBtn) delBtn.hidden = true;
    vp.innerHTML = `<div class="ac-state-box">Preview .mp4, .svg, dan .png akan tampil di sini begitu aset tersedia di folder proyek.</div>`;
    return;
  }

  if (openAppBtn) openAppBtn.hidden = !['vectorcraft', 'vctemplate', 'ecproj', 'ecp', 'ai', 'aep', 'svg', 'eps', 'pdf'].includes(asset.ext);
  if (delBtn) delBtn.hidden = false;

  const src = assetUrl(asset.name);
  const zoomClass = state.stageZoom === '100' ? 'zoom-100' : '';

  if (asset.kind === 'video') {
    vp.innerHTML = `<video id="ac-preview-video" class="ac-media-video ${zoomClass}" src="${esc(src)}" controls loop muted autoplay playsinline></video>`;
  } else if (asset.kind === 'image' || asset.ext === 'svg') {
    vp.innerHTML = `<img class="ac-media-img ${zoomClass}" src="${esc(src)}" alt="Preview ${esc(asset.name)}">`;
  } else {
    vp.innerHTML = `<div class="ac-state-box">File <strong>${esc(asset.name)}</strong> (${esc(formatBytes(asset.size))}) tidak memiliki preview langsung di browser. Klik <strong>Buka di App</strong> atau <strong>Buka Folder</strong> untuk membukanya.</div>`;
  }
}

async function handleOpenAssetInApp() {
  if (!state.project || !state.selectedAsset) return;
  try {
    await apiJson(
      `${API_BASE}/projects/${encodeURIComponent(state.project.id)}/assets/${encodeURIComponent(state.selectedAsset)}/open-app`,
      { method: 'POST' },
    );
    showToast(`Membuka ${state.selectedAsset} di aplikasi default...`);
  } catch (err) {
    showToast(err.message, true);
  }
}

async function handleDeleteSelectedAsset() {
  if (!state.project || !state.selectedAsset) return;
  if (!window.confirm(`Hapus file "${state.selectedAsset}"?`)) return;
  try {
    await apiJson(
      `${API_BASE}/projects/${encodeURIComponent(state.project.id)}/assets/${encodeURIComponent(state.selectedAsset)}`,
      { method: 'DELETE' },
    );
    await refreshAssets();
    showToast('Aset dihapus.');
  } catch (err) {
    showToast(err.message, true);
  }
}

function renderCsvStatusBarHtml() {
  const s = getActiveSettings();
  const cp = s.csv_platforms || {};
  const activePlats = [
    cp.adobe ? 'Adobe' : '',
    cp.shutterstock ? 'Shutterstock' : '',
    cp.vecteezy ? 'Vecteezy' : '',
  ].filter(Boolean);
  const autoCsv = s.save_csv_to_folder !== false && activePlats.length > 0;
  let chipCls = '';
  let chipText = autoCsv ? `CSV aktif (${activePlats.join(', ')})` : 'CSV nonaktif';
  if (state.csvReport && Array.isArray(state.csvReport.checks)) {
    if (state.csvReport.passed) {
      chipCls = 'is-pass';
      chipText = state.csvReport.warning_count
        ? `CSV lolos (${state.csvReport.warning_count} catatan)`
        : 'CSV lolos cek';
    } else {
      chipCls = 'is-fail';
      chipText = `CSV perlu revisi (${state.csvReport.error_count} error)`;
    }
  }
  const srcNote = s.save_source_project !== false ? 'File proyek editable: wajib' : 'File proyek editable: nonaktif';
  return `
    <div class="ac-inspector-csv-bar">
      <div class="ac-inspector-csv-info">
        <span class="ac-csv-chip ${chipCls}">${esc(chipText)}</span>
        <span>${esc(srcNote)}</span>
      </div>
      <button type="button" id="ac-inspector-open-settings" class="ac-btn ac-btn-sm">Buka Setting MCP &amp; CSV</button>
    </div>
  `;
}

function renderInspector() {
  const body = document.getElementById('ac-inspector-body');
  if (!body) return;
  if (!state.project) {
    body.innerHTML = `
      <div class="ac-state-box">Pilih atau buat proyek untuk melihat info teknis dan validasi aset.</div>
      ${renderCsvStatusBarHtml()}
    `;
    document.getElementById('ac-inspector-open-settings')?.addEventListener('click', () => openSettingsDrawer('csv'));
    return;
  }

  const a = state.assets.find((x) => x.name === state.selectedAsset);
  if (!a) {
    body.innerHTML = `
      <div class="ac-state-box">Belum ada aset dipilih untuk diperiksa.</div>
      ${renderCsvStatusBarHtml()}
    `;
    document.getElementById('ac-inspector-open-settings')?.addEventListener('click', () => openSettingsDrawer('csv'));
    return;
  }
  const specs = [
    ['Format', a.ext.toUpperCase()],
    ['Ukuran', formatBytes(a.size)],
    ['Dimensi', a.width && a.height ? `${a.width} x ${a.height}` : '-'],
    ['Megapixel', a.megapixels ? `${a.megapixels} MP` : '-'],
    ['Rasio', a.aspect_ratio || '-'],
  ];
  if (a.kind === 'video') {
    specs.push(['Durasi', a.duration ? `${a.duration}s` : '-']);
    specs.push(['FPS', a.fps ? `${a.fps}` : '-']);
    specs.push(['Audio', a.has_audio === true ? 'Ada' : (a.has_audio === false ? 'Tidak ada' : '-')]);
  }
  if (a.ext === 'svg') {
    specs.push(['Elemen Vector', `${a.svg_path_count || 0}`]);
    specs.push(['Raster Embed', a.svg_has_raster ? 'Ada' : 'Tidak ada']);
    specs.push(['Teks Belum Outline', a.svg_has_text ? 'Ada' : 'Tidak ada']);
  }
  const checksHtml = a.warnings.length
    ? `<ul class="ac-warning-list">${a.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>`
    : `<div class="ac-ok-note">Lolos semua pemeriksaan teknis dasar sesuai setting proyek.</div>`;
  body.innerHTML = `
    <div class="ac-spec-grid">
      ${specs.map(([k, v]) => `<div class="ac-spec-cell"><div class="ac-spec-label">${esc(k)}</div><div class="ac-spec-value">${esc(v)}</div></div>`).join('')}
    </div>
    <div>${checksHtml}</div>
    ${renderCsvStatusBarHtml()}
  `;
  document.getElementById('ac-inspector-open-settings')?.addEventListener('click', () => openSettingsDrawer('csv'));
}

function renderCsvReportHtml(report) {
  if (!report || !Array.isArray(report.checks)) {
    return state.csvWarnings.length
      ? `<ul class="ac-warning-list">${state.csvWarnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>`
      : `<div class="ac-ok-note">Klik <strong>Cek CSV</strong> untuk memeriksa kelayakan metadata.</div>`;
  }
  const passed = Boolean(report.passed);
  const badgeClass = passed ? 'is-pass' : 'is-fail';
  const badgeText = passed
    ? (report.warning_count ? `LOLOS (${report.warning_count} catatan)` : 'LOLOS CEK CSV')
    : `PERLU REVISI (${report.error_count} error)`;

  const rowsHtml = report.checks.map((c) => {
    const tag = c.level === 'error' ? 'ERR' : (c.level === 'warn' ? 'WARN' : 'OK');
    const cls = c.level === 'error' ? 'is-err' : (c.level === 'warn' ? 'is-warn' : 'is-ok');
    return `
      <div class="ac-csv-check-row ${cls}">
        <span class="ac-csv-tag">${tag}</span>
        <div class="ac-csv-check-text">
          <strong>${esc(c.label)}</strong>
          ${c.detail ? `<span>${esc(c.detail)}</span>` : ''}
        </div>
      </div>
    `;
  }).join('');

  const files = Array.isArray(report.csv_files) ? report.csv_files : [];
  const filesHtml = files.length
    ? `<div class="ac-csv-files">${files.map((f) => `
        <div class="ac-csv-file-row ${f.ok ? 'is-ok' : 'is-warn'}">
          <span class="ac-asset-name">${esc(f.file)}</span>
          <span>${f.exists ? `${f.rows} baris` : 'belum ada'}${f.issues?.length ? ` · ${esc(f.issues[0])}` : ' · OK'}</span>
        </div>
      `).join('')}</div>`
    : '';

  return `
    <div class="ac-csv-report ${badgeClass}">
      <div class="ac-csv-report-head">
        <span class="ac-csv-badge ${badgeClass}">${esc(badgeText)}</span>
        <span class="ac-section-hint">${report.distinct_assets ? `${report.distinct_assets} aset · ${report.total_rows} baris` : 'Siap cek sebelum upload'}</span>
      </div>
      <div class="ac-csv-check-list">${rowsHtml}</div>
      ${filesHtml}
    </div>
  `;
}

function collectDrawerSettings() {
  const checkedFmts = Array.from(document.querySelectorAll('#ac-drawer-body .ac-s-fmt:checked')).map((el) => el.value);
  const base = getActiveSettings();
  const width = Number(document.getElementById('ac-s-width')?.value || base.width || 2000);
  const height = Number(document.getElementById('ac-s-height')?.value || base.height || 1500);
  return {
    pure_vector: Boolean(document.getElementById('ac-s-pure-vector')?.checked),
    no_raster_embed: Boolean(document.getElementById('ac-s-no-raster')?.checked),
    outline_text: Boolean(document.getElementById('ac-s-outline')?.checked),
    flatten_transparency: Boolean(document.getElementById('ac-s-flatten')?.checked),
    clean_metadata: Boolean(document.getElementById('ac-s-clean')?.checked),
    microstock_guard: Boolean(document.getElementById('ac-s-guard')?.checked),
    rasterize: Boolean(document.getElementById('ac-s-rasterize')?.checked),
    include_background: Boolean(document.getElementById('ac-s-bg')?.checked),
    background_color: document.getElementById('ac-s-bg-color')?.value || '#ffffff',
    resolution_preset: document.getElementById('ac-s-res-preset')?.value || '3mp',
    width,
    height,
    megapixels: Number(((width * height) / 1_000_000).toFixed(2)),
    dpi: Number(document.getElementById('ac-s-dpi')?.value || 300),
    formats: checkedFmts,
    video: {
      fps: Number(document.getElementById('ac-s-fps')?.value || 30),
      duration: Number(document.getElementById('ac-s-dur')?.value || 10),
      seamless_loop: Boolean(document.getElementById('ac-s-loop')?.checked),
      strip_audio: Boolean(document.getElementById('ac-s-strip-audio')?.checked),
    },
    csv_platforms: {
      adobe: Boolean(document.getElementById('ac-s-csv-adobe')?.checked),
      shutterstock: Boolean(document.getElementById('ac-s-csv-ss')?.checked),
      vecteezy: Boolean(document.getElementById('ac-s-csv-vz')?.checked),
    },
    vecteezy_strip_ext: false,
    ai_generated_disclosure: Boolean(document.getElementById('ac-s-ai-disc')?.checked),
    save_csv_to_folder: Boolean(document.getElementById('ac-s-save-csv')?.checked),
    save_source_project: Boolean(document.getElementById('ac-s-save-src')?.checked),
  };
}

function collectDrawerMetadata() {
  const base = getActiveMetadata();
  return {
    ...base,
    illustration: document.getElementById('ac-meta-illu')
      ? Boolean(document.getElementById('ac-meta-illu').checked)
      : Boolean(base.illustration),
    mature_content: document.getElementById('ac-meta-mature')
      ? Boolean(document.getElementById('ac-meta-mature').checked)
      : Boolean(base.mature_content),
    editorial: document.getElementById('ac-meta-editorial')
      ? Boolean(document.getElementById('ac-meta-editorial').checked)
      : Boolean(base.editorial),
  };
}

async function handleCheckCsv() {
  if (!state.project) {
    showToast('Buat atau pilih proyek dulu sebelum cek CSV.', true);
    return;
  }
  const btn = document.getElementById('ac-meta-check-btn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Mengecek...';
  }
  try {
    const settings = collectDrawerSettings();
    const metadata = collectDrawerMetadata();
    state.draftSettings = settings;
    state.draftMetadata = metadata;
    const res = await apiJson(`${API_BASE}/projects/${encodeURIComponent(state.project.id)}/metadata/check`, {
      method: 'POST',
      body: JSON.stringify({ metadata, settings }),
    });
    state.csvReport = res.csv_report || null;
    state.csvWarnings = res.csv_warnings || [];
    renderSettingsDrawerBody(true);
    renderInspector();
    showToast(res.passed ? 'CSV lolos pengecekan metadata.' : 'Ada masalah metadata yang perlu diperbaiki.', !res.passed);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    const liveBtn = document.getElementById('ac-meta-check-btn');
    if (liveBtn) {
      liveBtn.disabled = false;
      liveBtn.textContent = 'Cek CSV';
    }
  }
}

async function handleSanitizeMetadata() {
  if (!state.project) {
    showToast('Buat atau pilih proyek dulu sebelum membersihkan metadata.', true);
    return;
  }
  const btn = document.getElementById('ac-meta-clean-btn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Membersihkan...';
  }
  try {
    const settings = collectDrawerSettings();
    const metadata = collectDrawerMetadata();
    state.draftSettings = settings;
    const res = await apiJson(`${API_BASE}/projects/${encodeURIComponent(state.project.id)}/metadata/sanitize`, {
      method: 'POST',
      body: JSON.stringify({ metadata, settings }),
    });
    state.project.metadata = res.metadata;
    state.draftMetadata = JSON.parse(JSON.stringify(res.metadata));
    state.project.settings = { ...(state.project.settings || {}), ...settings };
    state.csvReport = res.csv_report || null;
    state.csvWarnings = res.csv_warnings || [];
    if (Array.isArray(res.assets)) state.assets = res.assets;
    renderAssets();
    renderSettingsDrawerBody(true);
    renderInspector();
    showToast('Metadata dibersihkan & CSV diperbarui.');
  } catch (err) {
    showToast(err.message, true);
  } finally {
    const liveBtn = document.getElementById('ac-meta-clean-btn');
    if (liveBtn) {
      liveBtn.disabled = false;
      liveBtn.textContent = 'Auto-Bersihkan';
    }
  }
}

async function handleGenerateMetadata() {
  if (!state.project) {
    showToast('Buat atau pilih proyek dulu sebelum generate metadata.', true);
    return;
  }
  const btn = document.getElementById('ac-meta-gen-btn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Membuat...';
  }
  try {
    state.draftSettings = collectDrawerSettings();
    const res = await apiJson(`${API_BASE}/projects/${encodeURIComponent(state.project.id)}/metadata/generate`, {
      method: 'POST',
      body: JSON.stringify({
        filename: state.selectedAsset || '',
        agent_id: document.getElementById('ac-agent-select')?.value || state.selectedAgentId || 'agy',
        model: document.getElementById('ac-model-select')?.value || state.project.model || '',
      }),
    });
    state.project.metadata = res.metadata;
    state.draftMetadata = JSON.parse(JSON.stringify(res.metadata));
    state.csvWarnings = res.csv_warnings || [];
    state.csvReport = res.csv_report || null;
    if (Array.isArray(res.assets)) state.assets = res.assets;
    renderAssets();
    renderSettingsDrawerBody(true);
    renderInspector();
    showToast('Metadata berhasil diisi dari agent & CSV diperbarui.');
  } catch (err) {
    showToast(err.message, true);
  } finally {
    const liveBtn = document.getElementById('ac-meta-gen-btn');
    if (liveBtn) {
      liveBtn.disabled = false;
      liveBtn.textContent = 'Generate via Agent';
    }
  }
}

async function handleExport(includeAssets) {
  if (!state.project) {
    showToast('Buat atau pilih proyek dulu sebelum export.', true);
    return;
  }
  const bodyPayload = { include_assets: includeAssets };
  if (document.getElementById('ac-meta-illu')) {
    bodyPayload.metadata = collectDrawerMetadata();
    bodyPayload.settings = collectDrawerSettings();
  }
  try {
    const res = await fetch(`${API_BASE}/projects/${encodeURIComponent(state.project.id)}/export`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyPayload),
    });
    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const j = await res.json();
        detail = j.detail || detail;
      } catch (_) {}
      throw new Error(detail);
    }
    const blob = await res.blob();
    const disp = res.headers.get('content-disposition') || '';
    const match = disp.match(/filename="([^"]+)"/);
    const filename = match ? match[1] : (includeAssets ? 'microstock_pack.zip' : 'metadata.csv');
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Berhasil mengunduh ${filename}`);
  } catch (err) {
    showToast(err.message, true);
  }
}

function renderSettingsDrawerBody(preserveDraft = false) {
  const body = document.getElementById('ac-drawer-body');
  if (!body) return;
  const prevScroll = preserveDraft ? body.scrollTop : 0;
  const s = preserveDraft ? (state.draftSettings || getActiveSettings()) : getActiveSettings();
  const m = preserveDraft ? (state.draftMetadata || getActiveMetadata()) : getActiveMetadata();
  const v = s.video || { fps: 30, duration: 10, seamless_loop: true, strip_audio: true };
  const cp = s.csv_platforms || { adobe: true, shutterstock: true, vecteezy: true };
  const fmts = new Set(s.formats || ['svg', 'eps']);
  const resList = state.config?.resolution_presets || FALLBACK_CONFIG.resolution_presets;
  const effWidth = Number(s.width || 2000);
  const effHeight = Number(s.height || 1500);
  const matchedPreset = resList.find((r) => r.id !== 'custom' && Number(r.width) === effWidth && Number(r.height) === effHeight);
  const effResPreset = resList.some((r) => r.id === s.resolution_preset) && (s.resolution_preset === 'custom' || (matchedPreset && matchedPreset.id === s.resolution_preset))
    ? s.resolution_preset
    : (matchedPreset?.id || 'custom');
  const effMp = Number.isFinite(Number(s.megapixels)) && Number(s.megapixels) > 0
    ? Number(s.megapixels)
    : Number(((effWidth * effHeight) / 1_000_000).toFixed(2));
  const resOpts = resList
    .map((r) => `<option value="${esc(r.id)}" ${effResPreset === r.id ? 'selected' : ''}>${esc(r.label)}</option>`)
    .join('');

  const kwText = Array.isArray(m.keywords) ? m.keywords.join(', ') : String(m.keywords || '');
  const kwCount = kwText.split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean).length;
  const hasProject = Boolean(state.project);
  const adobeCatObj = (state.config?.adobe_categories || []).find((c) => Number(c.id) === Number(m.adobe_category));
  const adobeCatLabel = adobeCatObj ? `${adobeCatObj.id} - ${adobeCatObj.name}` : String(m.adobe_category || 8);
  const ssCatLabel = Array.isArray(m.shutterstock_categories) && m.shutterstock_categories.length
    ? m.shutterstock_categories.join(', ')
    : '-';
  const hasGeneratedMeta = Boolean((m.title || '').trim() || kwCount > 0);

  body.innerHTML = `
    <div class="ac-section">
      <h3 class="ac-section-title">Kualitas &amp; Struktur Desain</h3>
      <p class="ac-section-hint">${hasProject ? 'Atur opsi ini sebelum generate. Perubahan disimpan ke proyek aktif.' : 'Belum ada proyek aktif: pengaturan ini menjadi default saat membuat proyek baru.'}</p>
      <div class="ac-check-grid">
        <label class="ac-check-label"><input type="checkbox" id="ac-s-pure-vector" ${s.pure_vector ? 'checked' : ''}> Pure Vector</label>
        <label class="ac-check-label"><input type="checkbox" id="ac-s-no-raster" ${s.no_raster_embed ? 'checked' : ''}> Tanpa Raster Embed</label>
        <label class="ac-check-label"><input type="checkbox" id="ac-s-outline" ${s.outline_text ? 'checked' : ''}> Outline Text ke Path</label>
        <label class="ac-check-label"><input type="checkbox" id="ac-s-flatten" ${s.flatten_transparency ? 'checked' : ''}> Flatten (EPS 10)</label>
        <label class="ac-check-label"><input type="checkbox" id="ac-s-clean" ${s.clean_metadata ? 'checked' : ''}> Clean SVG Metadata</label>
        <label class="ac-check-label"><input type="checkbox" id="ac-s-guard" ${s.microstock_guard ? 'checked' : ''}> Compliance Guard</label>
        <label class="ac-check-label"><input type="checkbox" id="ac-s-rasterize" ${s.rasterize ? 'checked' : ''}> Rasterize Output</label>
        <label class="ac-check-label"><input type="checkbox" id="ac-s-bg" ${s.include_background ? 'checked' : ''}> Sertakan Background</label>
      </div>
      <div class="ac-field" style="max-width:160px;">
        <label for="ac-s-bg-color">Warna Background</label>
        <input type="color" id="ac-s-bg-color" class="ac-input" style="height:32px;padding:2px;" value="${esc(s.background_color || '#ffffff')}">
      </div>
    </div>

    <div class="ac-section">
      <h3 class="ac-section-title">Resolusi &amp; Megapixel (MP)</h3>
      <div class="ac-form-grid">
        <div class="ac-field full">
          <label for="ac-s-res-preset">Preset Resolusi / MP</label>
          <select id="ac-s-res-preset" class="ac-select" style="max-width:none;">${resOpts}</select>
        </div>
        <div class="ac-field">
          <label for="ac-s-width">Lebar (px)</label>
          <input type="number" id="ac-s-width" class="ac-input" min="128" max="12000" value="${effWidth}">
        </div>
        <div class="ac-field">
          <label for="ac-s-height">Tinggi (px)</label>
          <input type="number" id="ac-s-height" class="ac-input" min="128" max="12000" value="${effHeight}">
        </div>
        <div class="ac-field">
          <label for="ac-s-dpi">DPI</label>
          <select id="ac-s-dpi" class="ac-select" style="max-width:none;">
            <option value="300" ${Number(s.dpi) === 300 ? 'selected' : ''}>300 DPI</option>
            <option value="72" ${Number(s.dpi) === 72 ? 'selected' : ''}>72 DPI</option>
          </select>
        </div>
        <div class="ac-field">
          <label>Perkiraan MP</label>
          <div id="ac-s-mp-readout" class="ac-spec-value" style="padding:6px 0;">${effMp} MP</div>
        </div>
      </div>
    </div>

    <div class="ac-section">
      <h3 class="ac-section-title">Format Output</h3>
      <div class="ac-check-grid">
        ${['svg', 'eps', 'pdf', 'png', 'jpg', 'mp4', 'webm', 'mov'].map((f) => `
          <label class="ac-check-label"><input type="checkbox" class="ac-s-fmt" value="${f}" ${fmts.has(f) ? 'checked' : ''}> .${f}</label>
        `).join('')}
      </div>
    </div>

    <div class="ac-section">
      <h3 class="ac-section-title">Video (EffectCraft)</h3>
      <div class="ac-form-grid">
        <div class="ac-field">
          <label for="ac-s-fps">FPS</label>
          <select id="ac-s-fps" class="ac-select" style="max-width:none;">
            <option value="24" ${Number(v.fps) === 24 ? 'selected' : ''}>24 FPS</option>
            <option value="30" ${Number(v.fps) === 30 ? 'selected' : ''}>30 FPS</option>
            <option value="60" ${Number(v.fps) === 60 ? 'selected' : ''}>60 FPS</option>
          </select>
        </div>
        <div class="ac-field">
          <label for="ac-s-dur">Durasi (detik)</label>
          <input type="number" id="ac-s-dur" class="ac-input" min="1" max="120" value="${Number(v.duration || 10)}">
        </div>
      </div>
      <div class="ac-check-grid">
        <label class="ac-check-label"><input type="checkbox" id="ac-s-loop" ${v.seamless_loop ? 'checked' : ''}> Seamless Loop</label>
        <label class="ac-check-label"><input type="checkbox" id="ac-s-strip-audio" ${v.strip_audio ? 'checked' : ''}> Strip Audio</label>
      </div>
    </div>

    <div class="ac-section">
      <h3 class="ac-section-title">File Proyek Editable Software</h3>
      <div class="ac-source-box">
        <label class="ac-check-label">
          <input type="checkbox" id="ac-s-save-src" ${s.save_source_project !== false ? 'checked' : ''}>
          Wajib simpan file proyek software (.vectorcraft / .ecproj)
        </label>
        <p class="ac-section-hint">Saat dicentang, agent wajib menyimpan format editable sesuai software: VectorCraft membuat <strong>.vectorcraft</strong> (<code>save_file</code>) dan EffectCraft membuat <strong>.ecproj</strong> (<code>save_project</code>) di folder output.</p>
      </div>
    </div>

    <div class="ac-section" id="ac-drawer-csv-section" style="border-bottom:none;">
      <h3 class="ac-section-title">Metadata &amp; CSV Microstock</h3>
      <p class="ac-section-hint">Cukup pilih centang di bawah. Judul, deskripsi, keyword, dan kategori akan diisi otomatis oleh AI saat generate selesai atau lewat tombol <strong>Generate via Agent</strong>.</p>
      <div class="ac-check-grid">
        <label class="ac-check-label"><input type="checkbox" id="ac-s-csv-adobe" ${cp.adobe ? 'checked' : ''}> Adobe Stock</label>
        <label class="ac-check-label"><input type="checkbox" id="ac-s-csv-ss" ${cp.shutterstock ? 'checked' : ''}> Shutterstock</label>
        <label class="ac-check-label"><input type="checkbox" id="ac-s-csv-vz" ${cp.vecteezy ? 'checked' : ''}> Vecteezy</label>
      </div>
      <div class="ac-check-grid">
        <label class="ac-check-label"><input type="checkbox" id="ac-meta-illu" ${m.illustration ? 'checked' : ''}> Illustration</label>
        <label class="ac-check-label"><input type="checkbox" id="ac-meta-mature" ${m.mature_content ? 'checked' : ''}> Mature Content</label>
        <label class="ac-check-label"><input type="checkbox" id="ac-meta-editorial" ${m.editorial ? 'checked' : ''}> Editorial</label>
      </div>
      <label class="ac-check-label">
        <input type="checkbox" id="ac-s-save-csv" ${s.save_csv_to_folder !== false ? 'checked' : ''}>
        Otomatis generate metadata AI, tulis &amp; cek kualitas CSV
      </label>
      <label class="ac-check-label">
        <input type="checkbox" id="ac-s-ai-disc" ${s.ai_generated_disclosure ? 'checked' : ''}>
        Tandai disclosure AI-Generated (jika memakai AI generatif)
      </label>

      ${hasGeneratedMeta ? `
        <div class="ac-meta-readonly">
          <div class="ac-meta-readonly-row"><span>Title</span><strong>${esc(m.title || '-')}</strong></div>
          <div class="ac-meta-readonly-row"><span>Description</span><span>${esc(m.description || '-')}</span></div>
          <div class="ac-meta-readonly-row"><span>Keywords (${kwCount})</span><span>${esc(kwText || '-')}</span></div>
          <div class="ac-meta-readonly-row"><span>Kategori</span><span>Adobe ${esc(adobeCatLabel)} · SS: ${esc(ssCatLabel)} · VZ: ${esc(m.vecteezy_license || 'pro')}</span></div>
        </div>
      ` : '<div class="ac-section-hint">Belum ada metadata AI di proyek ini.</div>'}

      ${state.outputDir ? `<div class="ac-section-hint" style="font-family:monospace;word-break:break-all;">Folder: ${esc(state.outputDir)}</div>` : ''}
      ${hasProject ? renderCsvReportHtml(state.csvReport) : '<div class="ac-section-hint">Buat proyek dulu untuk menjalankan Generate via Agent, Cek CSV, atau Auto-Bersihkan.</div>'}

      <div class="ac-action-row">
        <button type="button" id="ac-meta-gen-btn" class="ac-btn" ${hasProject ? '' : 'disabled'}>Generate via Agent</button>
        <button type="button" id="ac-meta-check-btn" class="ac-btn" ${hasProject ? '' : 'disabled'}>Cek CSV</button>
        <button type="button" id="ac-meta-clean-btn" class="ac-btn" ${hasProject ? '' : 'disabled'}>Auto-Bersihkan</button>
      </div>
    </div>
  `;

  const updateMp = () => {
    const w = Number(document.getElementById('ac-s-width')?.value || 0);
    const h = Number(document.getElementById('ac-s-height')?.value || 0);
    const ro = document.getElementById('ac-s-mp-readout');
    if (ro) ro.textContent = `${((w * h) / 1_000_000).toFixed(2)} MP`;
  };
  document.getElementById('ac-s-res-preset')?.addEventListener('change', (e) => {
    const p = (state.config?.resolution_presets || FALLBACK_CONFIG.resolution_presets).find((x) => x.id === e.target.value);
    if (p && p.id !== 'custom') {
      document.getElementById('ac-s-width').value = p.width;
      document.getElementById('ac-s-height').value = p.height;
      updateMp();
    }
  });
  document.getElementById('ac-s-width')?.addEventListener('input', () => {
    document.getElementById('ac-s-res-preset').value = 'custom';
    updateMp();
  });
  document.getElementById('ac-s-height')?.addEventListener('input', () => {
    document.getElementById('ac-s-res-preset').value = 'custom';
    updateMp();
  });
  document.getElementById('ac-meta-gen-btn')?.addEventListener('click', handleGenerateMetadata);
  document.getElementById('ac-meta-check-btn')?.addEventListener('click', handleCheckCsv);
  document.getElementById('ac-meta-clean-btn')?.addEventListener('click', handleSanitizeMetadata);

  if (preserveDraft) body.scrollTop = prevScroll;
}

function openSettingsDrawer(focusSection = '') {
  renderSettingsDrawerBody(false);
  document.getElementById('ac-drawer-backdrop')?.classList.add('open');
  if (focusSection === 'csv') {
    setTimeout(() => {
      document.getElementById('ac-drawer-csv-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 30);
  }
}

function closeSettingsDrawer() {
  document.getElementById('ac-drawer-backdrop')?.classList.remove('open');
}

async function handleSaveSettingsDrawer() {
  const settings = collectDrawerSettings();
  if (!settings.formats.length) {
    showToast('Pilih minimal satu format output.', true);
    return;
  }
  const metadata = collectDrawerMetadata();
  state.draftSettings = settings;
  state.draftMetadata = metadata;
  if (state.project) {
    await patchProject({ settings, metadata });
    const hasCsv = settings.save_csv_to_folder && Object.values(settings.csv_platforms || {}).some(Boolean);
    showToast(hasCsv ? 'Pengaturan, metadata & CSV proyek diperbarui.' : 'Pengaturan proyek disimpan.');
  } else {
    syncDimBadge();
    renderInspector();
    showToast('Pengaturan & metadata default disimpan untuk proyek baru.');
  }
  closeSettingsDrawer();
}

function closeOtherViews() {
  document.body.classList.remove('home-active', 'cinema-active', 'music-active', 'gdrive-active', 'tgdrive-active', 'getanything-active', 'extras-active');
  if (window.movieModule?.closePanel) { try { window.movieModule.closePanel(); } catch (_) {} }
  if (window.musicModule?.closePanel) { try { window.musicModule.closePanel(); } catch (_) {} }
  if (window.gdriveModule?.closePanel) { try { window.gdriveModule.closePanel(); } catch (_) {} }
  if (window.tgdriveModule?.closePanel) { try { window.tgdriveModule.closePanel(); } catch (_) {} }
  if (window.getAnythingModule?.closePanel) { try { window.getAnythingModule.closePanel(); } catch (_) {} }
  if (window.extrasModule?.closePanel) { try { window.extrasModule.closePanel(); } catch (_) {} }
  if (window.documentModule?.closePanel) { try { window.documentModule.closePanel(undefined, true); } catch (_) {} }
  document.body.classList.remove('doc-view');
  document.getElementById('doc-editor-pane')?.remove();
  document.getElementById('doc-divider')?.remove();
  const homeContainer = document.getElementById('home-container');
  if (homeContainer) homeContainer.classList.add('hidden');
  const chatContainer = document.getElementById('chat-container');
  if (chatContainer) chatContainer.style.display = 'none';
  const addWrap = document.getElementById('home-add-widget-wrap');
  if (addWrap) addWrap.hidden = true;
}

export function openPanel() {
  renderShell();
  closeOtherViews();
  document.body.classList.add('artcoding-active');
  const root = getContainer();
  if (root) {
    root.classList.remove('hidden');
    root.style.display = 'flex';
  }
  if (!state.initialized || state.errorText) {
    state.initialized = true;
    initData();
  } else if (state.project) {
    refreshAssets();
  }
}

export function closePanel() {
  document.body.classList.remove('artcoding-active');
  const root = getContainer();
  if (root) {
    root.classList.add('hidden');
    root.style.display = '';
  }
  closeSettingsDrawer();
  closeNewProjectModal();
}

const artcodingModule = { openPanel, closePanel };
window.artcodingModule = artcodingModule;
export default artcodingModule;
