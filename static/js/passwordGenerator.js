// ============================================
// Password Generator — Tool Module
// ============================================

import * as Modals from './modalManager.js';
import { makeWindowDraggable } from './windowDrag.js';

let _open = false;
let _mode = 'password'; // 'password' | 'passphrase' | 'bulk'
let _history = {
  password: [],
  passphrase: [],
  bulk: [],
};
const _lastResults = {
  password: null,
  passphrase: null,
  bulk: null,
};
const MAX_HISTORY = 50;
const STORAGE_KEY = 'odysseus-pw-history-v2';

// ── EFF Diceware Short Wordlist (200 common words for passphrase generation) ──
const WORDLIST = [
  'acid','acme','aged','also','arch','area','army','atom','aunt','axis',
  'baby','back','bail','bake','ball','band','bank','barn','base','bash',
  'bath','bead','beam','bean','bear','beat','beef','been','beer','bell',
  'belt','bend','best','bike','bind','bird','bite','blow','blue','blur',
  'boat','body','bold','bolt','bomb','bond','bone','book','bore','born',
  'boss','both','bowl','bulk','bump','burn','bush','busy','cafe','cage',
  'cake','call','calm','came','camp','cape','card','care','cart','case',
  'cash','cast','cave','chef','chip','chop','cite','city','clad','claim',
  'clan','clap','claw','clay','clip','clock','clone','club','clue','coal',
  'coat','code','coil','coin','cold','colt','comb','come','cone','cook',
  'cool','cope','copy','cord','core','cork','corn','cost','cozy','crab',
  'crew','crop','crow','cube','cult','cups','curb','cure','curl','cute',
  'dare','dark','dart','dash','data','dawn','days','dead','deal','dear',
  'debt','deck','deed','deep','deer','demo','dent','deny','desk','dial',
  'dice','diet','dime','dine','dirt','disc','dish','dock','does','dome',
  'done','doom','door','dose','dove','down','drag','draw','drip','drop',
  'drum','dual','duck','duel','duke','dull','dune','dusk','dust','duty',
  'each','earl','earn','ease','east','easy','edge','edit','epic','euro',
  'even','ever','evil','exam','exec','exit','expo','face','fact','fade',
  'fail','fair','fake','fall','fame','fang','fare','farm','fast','fate',
];

// ── Crypto-secure random generation ──
function secureRandom(max) {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return arr[0] % max;
}

function generatePassword(opts = {}) {
  const {
    length = 16,
    uppercase = true,
    lowercase = true,
    numbers = true,
    symbols = true,
    excludeAmbiguous = false,
  } = opts;

  let chars = '';
  let required = [];

  const upperChars = excludeAmbiguous ? 'ABCDEFGHJKMNPQRSTUVWXYZ' : 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const lowerChars = excludeAmbiguous ? 'abcdefghjkmnpqrstuvwxyz' : 'abcdefghijklmnopqrstuvwxyz';
  const numberChars = excludeAmbiguous ? '23456789' : '0123456789';
  const symbolChars = '!@#$%^&*()_+-=[]{}|;:,.<>?';

  if (uppercase) { chars += upperChars; required.push(upperChars); }
  if (lowercase) { chars += lowerChars; required.push(lowerChars); }
  if (numbers) { chars += numberChars; required.push(numberChars); }
  if (symbols) { chars += symbolChars; required.push(symbolChars); }

  if (!chars) {
    chars = lowerChars;
    required.push(lowerChars);
  }

  let result = '';

  // Ensure at least one character from each selected category
  for (const req of required) {
    result += req[secureRandom(req.length)];
  }

  // Fill the rest
  for (let i = result.length; i < length; i++) {
    result += chars[secureRandom(chars.length)];
  }

  // Shuffle the result (Fisher-Yates)
  const arr = result.split('');
  for (let i = arr.length - 1; i > 0; i--) {
    const j = secureRandom(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }

  return arr.join('');
}

function generatePassphrase(opts = {}) {
  const {
    wordCount = 4,
    separator = '-',
    capitalize = true,
  } = opts;

  const words = [];
  for (let i = 0; i < wordCount; i++) {
    let word = WORDLIST[secureRandom(WORDLIST.length)];
    if (capitalize) {
      word = word.charAt(0).toUpperCase() + word.slice(1);
    }
    words.push(word);
  }
  return words.join(separator);
}

// ── Strength Calculation ──
function calculateStrength(password) {
  if (!password) return { score: 0, label: 'None', color: '#555', percent: 0, entropy: 0, crackTime: '' };

  let poolSize = 0;
  if (/[a-z]/.test(password)) poolSize += 26;
  if (/[A-Z]/.test(password)) poolSize += 26;
  if (/[0-9]/.test(password)) poolSize += 10;
  if (/[^a-zA-Z0-9]/.test(password)) poolSize += 32;

  const entropy = Math.floor(password.length * Math.log2(poolSize || 1));

  let score, label, color;
  if (entropy < 28) {
    score = 1; label = 'Very Weak'; color = '#ff4757';
  } else if (entropy < 36) {
    score = 2; label = 'Weak'; color = '#ff6348';
  } else if (entropy < 50) {
    score = 3; label = 'Fair'; color = '#ffa502';
  } else if (entropy < 70) {
    score = 4; label = 'Strong'; color = '#7bed9f';
  } else {
    score = 5; label = 'Excellent'; color = '#2ed573';
  }

  const percent = Math.min(100, (entropy / 90) * 100);

  // Estimate crack time
  const guessesPerSecond = 1e10; // 10 billion guesses/sec (modern GPU)
  const totalGuesses = Math.pow(poolSize || 1, password.length);
  const seconds = totalGuesses / guessesPerSecond / 2; // average case

  let crackTime;
  if (seconds < 1) crackTime = 'Instantly';
  else if (seconds < 60) crackTime = `~${Math.ceil(seconds)} seconds`;
  else if (seconds < 3600) crackTime = `~${Math.ceil(seconds / 60)} minutes`;
  else if (seconds < 86400) crackTime = `~${Math.ceil(seconds / 3600)} hours`;
  else if (seconds < 31536000) crackTime = `~${Math.ceil(seconds / 86400)} days`;
  else if (seconds < 31536000 * 100) crackTime = `~${Math.ceil(seconds / 31536000)} years`;
  else if (seconds < 31536000 * 1e6) crackTime = `~${Math.ceil(seconds / (31536000 * 100))} centuries`;
  else crackTime = '∞ (heat death of universe)';

  return { score, label, color, percent, entropy, crackTime };
}

// ── History Management ──
function loadHistory() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      _history = {
        password: Array.isArray(parsed.password) ? parsed.password : [],
        passphrase: Array.isArray(parsed.passphrase) ? parsed.passphrase : [],
        bulk: Array.isArray(parsed.bulk) ? parsed.bulk : [],
      };
    } else {
      _history = { password: [], passphrase: [], bulk: [] };
    }
  } catch (_) {
    _history = { password: [], passphrase: [], bulk: [] };
  }
}

function saveHistory() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(_history));
  } catch (_) {}
}

function addToHistory(item, mode = _mode) {
  if (!_history[mode]) _history[mode] = [];
  _history[mode].unshift({
    pw: item,
    ts: Date.now(),
  });
  if (_history[mode].length > MAX_HISTORY) _history[mode].pop();
  saveHistory();
}

function clearHistory() {
  if (_history[_mode]) {
    _history[_mode] = [];
    saveHistory();
  }
}

function _esc(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ── Render password with colored characters ──
function renderPasswordDisplay(password, displayEl) {
  if (!displayEl) return;
  displayEl.innerHTML = '';
  displayEl.classList.add('shuffling');

  for (let i = 0; i < password.length; i++) {
    const span = document.createElement('span');
    span.classList.add('pw-char');
    span.textContent = password[i];
    span.style.animationDelay = `${i * 12}ms`;

    if (/[A-Z]/.test(password[i])) span.classList.add('pw-char-upper');
    else if (/[a-z]/.test(password[i])) span.classList.add('pw-char-lower');
    else if (/[0-9]/.test(password[i])) span.classList.add('pw-char-digit');
    else span.classList.add('pw-char-symbol');

    displayEl.appendChild(span);
  }

  setTimeout(() => displayEl.classList.remove('shuffling'), password.length * 12 + 100);
}

function renderEmptyDisplay(displayEl) {
  if (!displayEl) return;
  const placeholders = {
    password: 'Klik Generate Password untuk membuat password',
    passphrase: 'Klik Generate Passphrase untuk membuat passphrase'
  };
  displayEl.innerHTML = `<span style="opacity:0.35;font-size:11.5px;font-style:italic;">${placeholders[_mode] || 'Klik Generate'}</span>`;
  delete displayEl.dataset.currentPw;
}

function resetStrengthMeter() {
  const fillEl = document.getElementById('pw-strength-fill');
  const labelEl = document.getElementById('pw-strength-label');
  const infoEl = document.getElementById('pw-strength-info');
  const container = document.getElementById('pw-display-container');

  if (fillEl) fillEl.style.width = '0%';
  if (labelEl) {
    labelEl.textContent = '—';
    labelEl.style.color = 'var(--fg)';
  }
  if (infoEl) infoEl.textContent = '0 bits';
  if (container) container.classList.remove('pw-glow-excellent');
}

// ── UI Update Functions ──
function updateStrengthMeter(password) {
  const strength = calculateStrength(password);
  const fillEl = document.getElementById('pw-strength-fill');
  const labelEl = document.getElementById('pw-strength-label');
  const infoEl = document.getElementById('pw-strength-info');
  const container = document.getElementById('pw-display-container');

  if (fillEl) {
    fillEl.style.width = strength.percent + '%';
    fillEl.style.background = strength.color;
  }
  if (labelEl) {
    labelEl.textContent = strength.label;
    labelEl.style.color = strength.color;
  }
  if (infoEl) {
    infoEl.textContent = `${strength.entropy} bits · ${strength.crackTime}`;
  }

  if (container) {
    container.classList.toggle('pw-glow-excellent', strength.score >= 5);
  }
}

function renderHistory() {
  const listEl = document.getElementById('pw-history-list');
  const countEl = document.getElementById('pw-history-count');
  if (!listEl) return;

  const modeHist = _history[_mode] || [];
  listEl.innerHTML = '';
  if (countEl) countEl.textContent = `(${modeHist.length})`;

  if (modeHist.length === 0) {
    const labels = { password: 'Key', passphrase: 'Word', bulk: 'Bulk' };
    listEl.innerHTML = `<div class="pw-history-empty">Belum ada riwayat ${labels[_mode] || ''}</div>`;
    return;
  }

  modeHist.forEach((item, idx) => {
    const div = document.createElement('div');
    div.className = 'pw-history-item';

    const ts = new Date(item.ts);
    const timeStr = ts.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    div.innerHTML = `
      <span class="pw-history-pw" title="${_esc(item.pw)}">${_esc(item.pw)}</span>
      <span class="pw-history-time">${timeStr}</span>
      <button type="button" class="pw-history-copy" title="Copy" data-idx="${idx}">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
          <rect x="9" y="9" width="13" height="13" rx="2"/>
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
        </svg>
      </button>
    `;

    const copyBtn = div.querySelector('.pw-history-copy');
    copyBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      copyToClipboard(item.pw, copyBtn);
    });

    listEl.appendChild(div);
  });
}

async function copyToClipboard(text, btnEl) {
  try {
    await navigator.clipboard.writeText(text);
    if (btnEl) {
      btnEl.classList.add('copied');
      const originalHTML = btnEl.innerHTML;
      btnEl.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#50dc64" stroke-width="2.5" stroke-linecap="round"><polyline points="20 6 9 17 4 12"/></svg>`;
      setTimeout(() => {
        btnEl.classList.remove('copied');
        btnEl.innerHTML = originalHTML;
      }, 1200);
    }
  } catch (_) {}
}

// ── Generate & Display ──
function doGenerate() {
  const displayEl = document.getElementById('pw-display-text');
  if (!displayEl) return;

  let password;

  if (_mode === 'password') {
    const length = parseInt(document.getElementById('pw-length-slider')?.value || '16');
    const uppercase = document.getElementById('pw-opt-upper')?.checked ?? true;
    const lowercase = document.getElementById('pw-opt-lower')?.checked ?? true;
    const numbers = document.getElementById('pw-opt-numbers')?.checked ?? true;
    const symbols = document.getElementById('pw-opt-symbols')?.checked ?? false;
    const excludeAmbiguous = document.getElementById('pw-opt-ambiguous')?.checked ?? false;

    password = generatePassword({ length, uppercase, lowercase, numbers, symbols, excludeAmbiguous });
    _lastResults.password = password;
  } else if (_mode === 'passphrase') {
    const wordCount = parseInt(document.getElementById('pw-phrase-count')?.value || '4');
    const separator = document.getElementById('pw-phrase-separator')?.value || '-';
    const capitalize = document.getElementById('pw-phrase-capitalize')?.checked ?? true;

    password = generatePassphrase({ wordCount, separator, capitalize });
    _lastResults.passphrase = password;
  }

  if (password) {
    renderPasswordDisplay(password, displayEl);
    updateStrengthMeter(password);
    addToHistory(password, _mode);
    renderHistory();

    // Store current password for copy
    displayEl.dataset.currentPw = password;
  }
}

function doBulkGenerate() {
  const countInput = document.getElementById('pw-bulk-count');
  const resultsEl = document.getElementById('pw-bulk-results');
  if (!countInput || !resultsEl) return;

  const count = Math.min(50, Math.max(1, parseInt(countInput.value) || 10));
  const length = parseInt(document.getElementById('pw-length-slider')?.value || '16');
  const uppercase = document.getElementById('pw-opt-upper')?.checked ?? true;
  const lowercase = document.getElementById('pw-opt-lower')?.checked ?? true;
  const numbers = document.getElementById('pw-opt-numbers')?.checked ?? true;
  const symbols = document.getElementById('pw-opt-symbols')?.checked ?? false;
  const excludeAmbiguous = document.getElementById('pw-opt-ambiguous')?.checked ?? false;

  resultsEl.innerHTML = '';
  const passwords = [];

  for (let i = 0; i < count; i++) {
    const pw = generatePassword({ length, uppercase, lowercase, numbers, symbols, excludeAmbiguous });
    passwords.push(pw);
    addToHistory(pw, 'bulk');
  }

  const allText = passwords.join('\n');
  resultsEl.dataset.allPasswords = allText;

  resultsEl.innerHTML = passwords.map((pw, i) => `
    <div class="pw-bulk-item" style="animation-delay: ${i * 20}ms;">
      <span class="pw-bulk-item-num">${i + 1}.</span>
      <span class="pw-bulk-item-pw">${_esc(pw)}</span>
      <button type="button" class="pw-bulk-item-copy" title="Copy" data-pw="${_esc(pw)}">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
          <rect x="9" y="9" width="13" height="13" rx="2"/>
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
        </svg>
      </button>
    </div>
  `).join('');

  _lastResults.bulk = {
    html: resultsEl.innerHTML,
    allText: allText
  };

  _wireBulkCopyButtons(resultsEl);
  renderHistory();
}

function _wireBulkCopyButtons(resultsEl) {
  resultsEl.querySelectorAll('.pw-bulk-item-copy').forEach(copyBtn => {
    copyBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const pw = copyBtn.dataset.pw || copyBtn.parentElement.querySelector('.pw-bulk-item-pw')?.textContent;
      if (pw) copyToClipboard(pw, copyBtn);
    });
  });
}

// ── Mode Switching ──
function switchMode(newMode) {
  _mode = newMode;

  // Update tabs
  document.querySelectorAll('.pw-mode-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.mode === newMode);
  });

  // Toggle panels
  const passwordPanel = document.getElementById('pw-password-panel');
  const passphrasePanel = document.getElementById('pw-passphrase-panel');
  const bulkPanel = document.getElementById('pw-bulk-panel');
  const genBtn = document.getElementById('pw-generate-btn');
  const displayContainer = document.getElementById('pw-display-container');
  const strengthMeter = document.querySelector('.pw-strength');
  const displayEl = document.getElementById('pw-display-text');

  if (passwordPanel) passwordPanel.classList.toggle('active', newMode === 'password');
  if (passphrasePanel) passphrasePanel.classList.toggle('active', newMode === 'passphrase');
  if (bulkPanel) bulkPanel.classList.toggle('active', newMode === 'bulk');

  const isBulk = (newMode === 'bulk');
  if (displayContainer) {
    displayContainer.style.display = isBulk ? 'none' : 'flex';
  }
  if (strengthMeter) {
    strengthMeter.style.display = isBulk ? 'none' : 'flex';
  }

  // Update generate button text
  if (genBtn) {
    const labels = { password: 'Generate Password', passphrase: 'Generate Passphrase', bulk: 'Generate Bulk' };
    genBtn.querySelector('.pw-gen-label').textContent = labels[newMode] || 'Generate';
  }

  if (newMode === 'password' || newMode === 'passphrase') {
    const saved = _lastResults[newMode];
    if (saved) {
      renderPasswordDisplay(saved, displayEl);
      updateStrengthMeter(saved);
      if (displayEl) displayEl.dataset.currentPw = saved;
    } else {
      renderEmptyDisplay(displayEl);
      resetStrengthMeter();
    }
  } else if (newMode === 'bulk') {
    const resultsEl = document.getElementById('pw-bulk-results');
    if (resultsEl) {
      if (_lastResults.bulk) {
        resultsEl.innerHTML = _lastResults.bulk.html;
        resultsEl.dataset.allPasswords = _lastResults.bulk.allText;
        _wireBulkCopyButtons(resultsEl);
      } else {
        resultsEl.innerHTML = '<div class="pw-bulk-empty" style="font-size:11px;opacity:0.4;text-align:center;padding:16px 0;font-style:italic;">Tekan Generate Bulk untuk membuat daftar password</div>';
        resultsEl.dataset.allPasswords = '';
      }
    }
  }

  renderHistory();
}

// ── Init UI Bindings ──
function initBindings() {
  // Mode toggles
  document.querySelectorAll('.pw-mode-btn').forEach(btn => {
    btn.addEventListener('click', () => switchMode(btn.dataset.mode));
  });

  // Length slider
  const slider = document.getElementById('pw-length-slider');
  const lengthVal = document.getElementById('pw-length-value');
  if (slider && lengthVal) {
    slider.addEventListener('input', () => {
      lengthVal.textContent = slider.value;
      updateSliderFill(slider);
    });
  }

  // Option toggles
  document.querySelectorAll('.pw-option').forEach(opt => {
    const input = opt.querySelector('input[type="checkbox"]');
    if (!input) return;
    opt.addEventListener('click', (e) => {
      if (e.target === input) return; // let native checkbox handle
      input.checked = !input.checked;
      input.dispatchEvent(new Event('change'));
    });
    input.addEventListener('change', () => {
      opt.classList.toggle('active', input.checked);
    });
  });

  // Generate button
  const genBtn = document.getElementById('pw-generate-btn');
  if (genBtn) {
    genBtn.addEventListener('click', () => {
      if (_mode === 'bulk') {
        doBulkGenerate();
      } else {
        doGenerate();
      }
    });
  }

  // Copy main password
  const copyBtn = document.getElementById('pw-copy-main');
  if (copyBtn) {
    copyBtn.addEventListener('click', () => {
      const displayEl = document.getElementById('pw-display-text');
      if (displayEl?.dataset.currentPw) {
        copyToClipboard(displayEl.dataset.currentPw, copyBtn);
      }
    });
  }

  // History toggle
  const historyToggle = document.getElementById('pw-history-toggle');
  const historyList = document.getElementById('pw-history-list');
  if (historyToggle && historyList) {
    historyToggle.addEventListener('click', () => {
      historyToggle.classList.toggle('expanded');
      historyList.classList.toggle('expanded');
    });
  }

  // History clear
  const historyClear = document.getElementById('pw-history-clear');
  if (historyClear) {
    historyClear.addEventListener('click', () => {
      clearHistory();
      renderHistory();
    });
  }

  // Bulk copy all
  const bulkCopyAll = document.getElementById('pw-bulk-copy-all');
  if (bulkCopyAll) {
    bulkCopyAll.addEventListener('click', () => {
      const resultsEl = document.getElementById('pw-bulk-results');
      if (resultsEl?.dataset.allPasswords) {
        copyToClipboard(resultsEl.dataset.allPasswords, bulkCopyAll);
      }
    });
  }

  // Bulk export
  const bulkExport = document.getElementById('pw-bulk-export');
  if (bulkExport) {
    bulkExport.addEventListener('click', () => {
      const resultsEl = document.getElementById('pw-bulk-results');
      if (!resultsEl?.dataset.allPasswords) return;
      const blob = new Blob([resultsEl.dataset.allPasswords], { type: 'text/plain' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `passwords-${Date.now()}.txt`;
      a.click();
      URL.revokeObjectURL(url);
    });
  }

  // Close button
  const closeBtn = document.getElementById('close-password-modal');
  if (closeBtn) {
    closeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closePasswordGenerator();
    });
  }
}

function updateSliderFill(slider) {
  if (!slider) return;
  const min = parseFloat(slider.min) || 4;
  const max = parseFloat(slider.max) || 128;
  const val = parseFloat(slider.value);
  const percent = ((val - min) / (max - min)) * 100;
  slider.style.background = `linear-gradient(90deg, var(--md-sys-color-primary, #a8c7fa) ${percent}%, var(--md-sys-color-surface-container-highest, rgba(255,255,255,0.12)) ${percent}%)`;
}

// ── Lifecycle ──
let _bindingsInitialized = false;

export function openPasswordGenerator() {
  if (Modals.isRegistered('password-modal') && Modals.isMinimized('password-modal')) {
    Modals.restore('password-modal');
    _open = true;
    return;
  }

  const modalEl = document.getElementById('password-modal');
  if (!modalEl) return;

  _open = true;
  modalEl.classList.remove('hidden');

  loadHistory();

  if (!_bindingsInitialized) {
    initBindings();
    _bindingsInitialized = true;
  }

  // Init slider fill
  const slider = document.getElementById('pw-length-slider');
  if (slider) updateSliderFill(slider);

  // Set initial option active states
  document.querySelectorAll('.pw-option').forEach(opt => {
    const input = opt.querySelector('input[type="checkbox"]');
    if (input) opt.classList.toggle('active', input.checked);
  });

  switchMode(_mode);

  if (!Modals.isRegistered('password-modal')) {
    Modals.register('password-modal', {
      buttonIds: ['tool-password-btn'],
      closeFn: () => closePasswordGenerator(),
      restoreFn: () => {
        _open = true;
        modalEl.classList.remove('hidden');
      },
    });
    Modals.injectMinimizeButton(modalEl, 'password-modal');
  }

}

export function closePasswordGenerator() {
  _open = false;
  const modalEl = document.getElementById('password-modal');
  if (modalEl) {
    modalEl.classList.add('hidden');
    modalEl.classList.remove('modal-minimized');
  }
}

export function togglePasswordGenerator() {
  if (_open) {
    closePasswordGenerator();
  } else {
    openPasswordGenerator();
  }
}

// ── Drag, Resize & Sidebar binding (runs once at script load) ──
const _pwModal = document.getElementById('password-modal');
if (_pwModal) {
  const _pwHeader = _pwModal.querySelector('.pw-header');
  if (_pwHeader) {
    // Restore saved position
    try {
      const savedPos = localStorage.getItem('password-pos');
      if (savedPos) {
        const pos = JSON.parse(savedPos);
        _pwModal.style.position = 'absolute';
        _pwModal.style.left = pos.left;
        _pwModal.style.top = pos.top;
        _pwModal.style.margin = '0';
        _pwModal.style.transform = 'none';
      }
    } catch (_) {}

    // Wire up drag + auto-resize (makeWindowDraggable auto-wires makeWindowResizable)
    makeWindowDraggable(_pwModal, {
      content: _pwModal,
      header: _pwHeader,
      skipSelector: 'button, input, select, label',
      minWidth: 300,
      minHeight: 320,
      enableResize: true,
      resizeStorageKey: 'winsize-password-modal',
      onDragEnd: () => {
        try {
          localStorage.setItem('password-pos', JSON.stringify({
            left: _pwModal.style.left,
            top: _pwModal.style.top
          }));
        } catch (_) {}
      }
    });
  }
}

const btn = document.getElementById('tool-password-btn');
if (btn) {
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePasswordGenerator();
  });
}
