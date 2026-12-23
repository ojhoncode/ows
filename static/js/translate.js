// ============================================
// Translate Panel — compact, resizable Solid Glass tool
// Supports Google Translate fast path + LLM fallback/AI mode,
// detected-language badge, transliteration, and standalone usage.
// ============================================

import * as Modals from './modalManager.js';
import { getCurrentSessionId, getSessions } from './sessions.js';
import { makeWindowDraggable } from './windowDrag.js';

if (!document.querySelector('link[href*="/static/css/translate.css"]')) {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '/static/css/translate.css?v=20261201trans2';
  document.head.appendChild(link);
}

export const TRANSLATE_LANGUAGES = [
  { code: 'Auto',       label: 'Deteksi Otomatis' },
  { code: 'Indonesian', label: 'Indonesia' },
  { code: 'English',    label: 'Inggris (English)' },
  { code: 'Arabic',     label: 'Arab (Arabic)' },
  { code: 'Chinese',    label: 'Mandarin (Chinese)' },
  { code: 'Japanese',   label: 'Jepang (Japanese)' },
  { code: 'Korean',     label: 'Korea (Korean)' },
  { code: 'Malay',      label: 'Melayu (Malay)' },
  { code: 'Spanish',    label: 'Spanyol (Spanish)' },
  { code: 'French',     label: 'Prancis (French)' },
  { code: 'German',     label: 'Jerman (German)' },
  { code: 'Dutch',      label: 'Belanda (Dutch)' },
  { code: 'Russian',    label: 'Rusia (Russian)' },
];

const DETECTED_LABELS = {
  id: 'Indonesia',
  en: 'English',
  ar: 'Arab',
  'zh-cn': 'Mandarin',
  'zh-tw': 'Mandarin',
  ja: 'Jepang',
  ko: 'Korea',
  ms: 'Melayu',
  es: 'Spanyol',
  fr: 'Prancis',
  de: 'Jerman',
  nl: 'Belanda',
  ru: 'Rusia',
};

const LANG_PREF_KEY = 'odysseus_translate_langs';

let _open = false;
let _translateInProgress = false;
let _swapRotationDegrees = 0;

function _loadSavedLangs() {
  try {
    const raw = JSON.parse(localStorage.getItem(LANG_PREF_KEY) || '{}');
    return {
      source: raw.source || 'Auto',
      target: raw.target || 'Indonesian',
      engine: raw.engine || 'auto',
    };
  } catch (_) {
    return { source: 'Auto', target: 'Indonesian', engine: 'auto' };
  }
}

function _saveLangs(source, target, engine) {
  try {
    localStorage.setItem(LANG_PREF_KEY, JSON.stringify({ source, target, engine }));
  } catch (_) {}
}

export function formatDetectedLang(code) {
  if (!code) return '';
  const norm = String(code).trim().toLowerCase();
  return DETECTED_LABELS[norm] || norm.toUpperCase();
}

export function _resolveOptionalSessionId() {
  try {
    const sessions = getSessions() || [];
    const cur = getCurrentSessionId();
    if (cur && sessions.some(s => s.id === cur)) return cur;
    if (sessions.length > 0) return sessions[0].id;
  } catch (_) {}
  return '';
}

function _buildModal() {
  const modal = document.createElement('div');
  modal.id = 'translate-modal';
  modal.className = 'modal hidden';

  const saved = _loadSavedLangs();
  const sourceOptions = TRANSLATE_LANGUAGES.map(l =>
    `<option value="${l.code}" ${l.code === saved.source ? 'selected' : ''}>${l.label}</option>`
  ).join('');
  const targetOptions = TRANSLATE_LANGUAGES.filter(l => l.code !== 'Auto').map(l =>
    `<option value="${l.code}" ${l.code === saved.target ? 'selected' : ''}>${l.label}</option>`
  ).join('');

  modal.innerHTML = `
    <div class="modal-content translate-modal-content" role="dialog" aria-label="Translate">
      <div class="modal-header translate-modal-header">
        <h4 class="modal-title" style="display:flex;align-items:center;gap:8px;">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><path d="M5 8l6 6"/><path d="M4 14h7"/><path d="M2 5h10"/><path d="M7 2h1"/><path d="M22 22l-5-10-5 10"/><path d="M14 18h6"/></svg>
          Translate
        </h4>
        <button type="button" class="close-btn" id="close-translate-modal" title="Tutup" aria-label="Tutup"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
      </div>

      <div class="modal-body translate-body">
        <div class="translate-layout">
          <div class="translate-controls-bar">
            <select id="translate-src-lang" class="translate-select" aria-label="Bahasa Asal">${sourceOptions}</select>
            <button id="translate-swap-btn" class="swap-btn" title="Tukar Bahasa" aria-label="Tukar Bahasa" type="button">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="transition: transform 0.35s cubic-bezier(0.34, 1.56, 0.64, 1);"><path d="m17 3 4 4-4 4"/><path d="M3 7h18"/><path d="m7 21-4-4 4-4"/><path d="M21 17H3"/></svg>
            </button>
            <select id="translate-tgt-lang" class="translate-select" aria-label="Bahasa Tujuan">${targetOptions}</select>
            <select id="translate-engine-select" class="translate-select translate-engine-select" aria-label="Mesin Terjemahan" title="Mesin Terjemahan">
              <option value="auto" ${saved.engine === 'auto' ? 'selected' : ''}>Cepat</option>
              <option value="llm" ${saved.engine === 'llm' ? 'selected' : ''}>AI LLM</option>
            </select>
          </div>

          <div class="translate-panes">
            <div class="translate-pane">
              <div class="translate-pane-bar">
                <span class="translate-pane-label">
                  Sumber
                  <span id="translate-detected-pill" class="translate-detected-pill" hidden></span>
                </span>
                <div class="translate-pane-actions">
                  <button id="translate-clear-btn" class="translate-icon-btn" title="Bersihkan teks" aria-label="Bersihkan teks" type="button">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                  </button>
                </div>
              </div>
              <textarea id="translate-src-text" class="translate-textarea" placeholder="Ketik atau tempel teks..."></textarea>
            </div>

            <div class="translate-pane">
              <div class="translate-pane-bar">
                <span class="translate-pane-label">
                  Hasil
                  <span id="translate-engine-pill" class="translate-detected-pill" hidden></span>
                </span>
                <div class="translate-pane-actions">
                  <button id="translate-copy-btn" class="translate-icon-btn" title="Salin terjemahan" aria-label="Salin terjemahan" type="button">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1" ry="1"/></svg>
                  </button>
                </div>
              </div>
              <textarea id="translate-tgt-text" class="translate-textarea" readonly placeholder="Hasil terjemahan muncul di sini..."></textarea>
              <div id="translate-translit" class="translate-translit" hidden></div>
            </div>
          </div>

          <div class="translate-bottom-row">
            <span class="translate-hint">Ctrl+Enter untuk menerjemahkan</span>
            <button id="translate-submit-btn" class="translate-btn" type="button">
              <span class="btn-text">Terjemahkan</span>
              <span class="translate-spinner" style="display:none"></span>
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
      minWidth: 320,
      minHeight: 330,
      enableResize: true,
      resizeStorageKey: 'winsize-translate-modal',
    });
  }

  const srcSelect = modal.querySelector('#translate-src-lang');
  const tgtSelect = modal.querySelector('#translate-tgt-lang');
  const engSelect = modal.querySelector('#translate-engine-select');
  const syncPrefs = () => _saveLangs(srcSelect.value, tgtSelect.value, engSelect.value);
  srcSelect.addEventListener('change', syncPrefs);
  tgtSelect.addEventListener('change', syncPrefs);
  engSelect.addEventListener('change', syncPrefs);

  modal.querySelector('#close-translate-modal').addEventListener('click', closePanel);

  modal.querySelector('#translate-swap-btn').addEventListener('click', () => {
    _swapRotationDegrees += 180;
    modal.querySelector('#translate-swap-btn svg').style.transform = `rotate(${_swapRotationDegrees}deg)`;

    const srcVal = srcSelect.value;
    const tgtVal = tgtSelect.value;
    const srcText = modal.querySelector('#translate-src-text');
    const tgtText = modal.querySelector('#translate-tgt-text');
    const oldSrcVal = srcText.value;
    const oldTgtVal = tgtText.value;

    if (srcVal === 'Auto') {
      srcSelect.value = tgtVal;
      tgtSelect.value = 'Indonesian';
    } else {
      srcSelect.value = tgtVal;
      tgtSelect.value = srcVal;
    }

    srcText.value = oldTgtVal;
    tgtText.value = oldSrcVal;
    modal.querySelector('#translate-detected-pill').hidden = true;
    modal.querySelector('#translate-translit').hidden = true;
    syncPrefs();
  });

  modal.querySelector('#translate-clear-btn').addEventListener('click', () => {
    modal.querySelector('#translate-src-text').value = '';
    modal.querySelector('#translate-tgt-text').value = '';
    modal.querySelector('#translate-detected-pill').hidden = true;
    modal.querySelector('#translate-engine-pill').hidden = true;
    modal.querySelector('#translate-translit').hidden = true;
    modal.querySelector('#translate-src-text').focus();
  });

  modal.querySelector('#translate-copy-btn').addEventListener('click', () => {
    const tgtText = modal.querySelector('#translate-tgt-text').value;
    if (!tgtText) return;
    navigator.clipboard.writeText(tgtText).then(() => {
      if (window.uiModule && window.uiModule.showToast) {
        window.uiModule.showToast('Hasil terjemahan disalin');
      }
    }).catch(() => {});
  });

  modal.querySelector('#translate-src-text').addEventListener('input', (e) => {
    if (!e.target.value.trim()) {
      modal.querySelector('#translate-tgt-text').value = '';
      modal.querySelector('#translate-detected-pill').hidden = true;
      modal.querySelector('#translate-engine-pill').hidden = true;
      modal.querySelector('#translate-translit').hidden = true;
    }
  });

  modal.querySelector('#translate-submit-btn').addEventListener('click', _startTranslation);

  modal.querySelector('#translate-src-text').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      _startTranslation();
    }
  });

  return modal;
}

export async function runTranslateRequest({ text, sourceLang = 'Auto', targetLang = 'Indonesian', engine = 'auto', onDelta, onMeta }) {
  const sessionId = _resolveOptionalSessionId();
  const payload = {
    text,
    source_lang: sourceLang,
    target_lang: targetLang === 'Auto' ? 'Indonesian' : targetLang,
    engine,
  };
  if (sessionId) payload.session_id = sessionId;

  const res = await fetch('/api/translate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`${res.status} ${errText || res.statusText}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let currentEvent = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      if (trimmed.startsWith('event:')) {
        currentEvent = trimmed.slice(6).trim();
        continue;
      }

      if (trimmed.startsWith('data:')) {
        const dataStr = trimmed.slice(5).trim();
        if (dataStr === '[DONE]') break;

        let dataObj = null;
        try {
          dataObj = JSON.parse(dataStr);
        } catch (_) {
          if (currentEvent === 'error') {
            throw new Error(dataStr || 'Error stream terjemahan');
          }
          currentEvent = '';
          continue;
        }

        if (currentEvent === 'error' || dataObj.error || dataObj.text) {
          throw new Error(dataObj.error || dataObj.text || 'Kesalahan saat menerjemahkan');
        }
        if (dataObj.delta && typeof onDelta === 'function') {
          onDelta(dataObj.delta);
        }
        if (typeof onMeta === 'function') {
          onMeta({
            detectedLang: dataObj.detected_lang || '',
            translit: dataObj.translit || '',
            engine: dataObj.engine || '',
          });
        }
        currentEvent = '';
      }
    }
  }
}

async function _startTranslation() {
  if (_translateInProgress) return;

  const modal = document.getElementById('translate-modal');
  if (!modal) return;

  const srcText = modal.querySelector('#translate-src-text').value.trim();
  const tgtTextEl = modal.querySelector('#translate-tgt-text');
  const srcLang = modal.querySelector('#translate-src-lang').value;
  const tgtLang = modal.querySelector('#translate-tgt-lang').value;
  const engine = modal.querySelector('#translate-engine-select')?.value || 'auto';
  const detectedPill = modal.querySelector('#translate-detected-pill');
  const enginePill = modal.querySelector('#translate-engine-pill');
  const translitEl = modal.querySelector('#translate-translit');
  const submitBtn = modal.querySelector('#translate-submit-btn');

  if (!srcText) {
    tgtTextEl.value = 'Silakan masukkan teks yang ingin diterjemahkan.';
    return;
  }

  _translateInProgress = true;
  submitBtn.disabled = true;
  submitBtn.querySelector('.btn-text').style.display = 'none';
  submitBtn.querySelector('.translate-spinner').style.display = 'inline-block';
  tgtTextEl.value = '';
  detectedPill.hidden = true;
  enginePill.hidden = true;
  translitEl.hidden = true;
  translitEl.textContent = '';

  try {
    await runTranslateRequest({
      text: srcText,
      sourceLang: srcLang,
      targetLang: tgtLang,
      engine,
      onDelta: (delta) => {
        tgtTextEl.value += delta;
        tgtTextEl.scrollTop = tgtTextEl.scrollHeight;
      },
      onMeta: ({ detectedLang, translit, engine: usedEngine }) => {
        if (detectedLang && srcLang === 'Auto') {
          detectedPill.textContent = `Deteksi: ${formatDetectedLang(detectedLang)}`;
          detectedPill.hidden = false;
        }
        if (usedEngine) {
          enginePill.textContent = usedEngine === 'llm' ? 'AI LLM' : 'Google';
          enginePill.hidden = false;
        }
        if (translit) {
          translitEl.textContent = translit;
          translitEl.hidden = false;
        }
      },
    });
  } catch (err) {
    console.error('Translation error:', err);
    tgtTextEl.value = `Gagal menerjemahkan:\n${err.message}`;
  } finally {
    _translateInProgress = false;
    submitBtn.disabled = false;
    submitBtn.querySelector('.btn-text').style.display = 'inline';
    submitBtn.querySelector('.translate-spinner').style.display = 'none';
  }
}

export function openPanel(opts = null) {
  let modal = document.getElementById('translate-modal');
  if (!modal) modal = _buildModal();

  if (Modals.isRegistered('translate-modal')) {
    if (Modals.isMinimized('translate-modal')) {
      Modals.restore('translate-modal');
    }
  } else {
    Modals.register('translate-modal', {
      railBtnId: 'rail-translate',
      sidebarBtnId: 'topbar-item-translate',
      closeFn: () => closePanel(),
      restoreFn: () => {},
    });
    Modals.injectMinimizeButton(modal.querySelector('.modal-content'), 'translate-modal');
  }

  modal.classList.remove('hidden');
  _open = true;

  if (opts && typeof opts === 'object') {
    const srcLangEl = modal.querySelector('#translate-src-lang');
    const tgtLangEl = modal.querySelector('#translate-tgt-lang');
    const srcTextEl = modal.querySelector('#translate-src-text');
    const tgtTextEl = modal.querySelector('#translate-tgt-text');
    if (opts.sourceLang && srcLangEl) srcLangEl.value = opts.sourceLang;
    if (opts.targetLang && tgtLangEl) tgtLangEl.value = opts.targetLang;
    if (typeof opts.text === 'string' && srcTextEl) srcTextEl.value = opts.text;
    if (typeof opts.translatedText === 'string' && tgtTextEl) tgtTextEl.value = opts.translatedText;
    if (opts.autoRun && opts.text?.trim()) {
      _startTranslation();
    }
  }

  requestAnimationFrame(() => {
    const inp = modal.querySelector('#translate-src-text');
    if (inp) inp.focus();
  });
}

export function closePanel() {
  const modal = document.getElementById('translate-modal');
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
  if (Modals.isRegistered('translate-modal') && Modals.isMinimized('translate-modal')) {
    Modals.restore('translate-modal');
    _open = true;
    return;
  }
  _open ? closePanel() : openPanel();
}

window.translateModule = {
  openPanel,
  closePanel,
  togglePanel,
  isOpen,
  runTranslateRequest,
  TRANSLATE_LANGUAGES,
  formatDetectedLang,
};
