import * as Modals from './modalManager.js';
import { makeWindowDraggable } from './windowDrag.js';

let _open = false;
let _calcKeydownHandler = null;

let currentVal = '0';
let prevVal = null;
let operator = null;
let resetOnNextInput = false;

const display = document.getElementById('calc-display');
const history = document.getElementById('calc-history');

function roundResult(val) {
  if (isNaN(val)) return 'Error';
  // Round to avoid precision issues (up to 10 decimal places)
  return Math.round(val * 10000000000) / 10000000000;
}

function updateDisplay() {
  if (!display || !history) return;
  display.textContent = currentVal;
  if (prevVal !== null && operator) {
    history.textContent = `${prevVal} ${operator}`;
  } else {
    history.textContent = '';
  }
}

function handleNum(num) {
  if (resetOnNextInput) {
    currentVal = num;
    resetOnNextInput = false;
  } else {
    if (currentVal === '0') {
      currentVal = num;
    } else {
      currentVal += num;
    }
  }
  updateDisplay();
}

function handleDot() {
  if (resetOnNextInput) {
    currentVal = '0.';
    resetOnNextInput = false;
  } else if (!currentVal.includes('.')) {
    currentVal += '.';
  }
  updateDisplay();
}

function calculate() {
  if (prevVal === null || operator === null) return;
  const a = parseFloat(prevVal);
  const b = parseFloat(currentVal);
  let res = 0;
  switch(operator) {
    case '+': res = a + b; break;
    case '-': res = a - b; break;
    case '*': res = a * b; break;
    case '/': 
      if (b === 0) {
        currentVal = 'Error';
        prevVal = null;
        operator = null;
        resetOnNextInput = true;
        updateDisplay();
        return;
      }
      res = a / b; 
      break;
  }
  
  res = roundResult(res);
  const resultStr = res.toString();
  
  // Save calculation to history log
  addToHistory(`${prevVal} ${operator} ${currentVal}`, resultStr);

  currentVal = resultStr;
  prevVal = null;
  operator = null;
  resetOnNextInput = true;
  updateDisplay();
}

function handleOp(op) {
  if (operator !== null && !resetOnNextInput) {
    calculate();
  }
  prevVal = currentVal;
  operator = op;
  resetOnNextInput = true;
  updateDisplay();
}

function handleAction(action) {
  switch(action) {
    case 'clear':
      currentVal = '0';
      prevVal = null;
      operator = null;
      break;
    case 'backspace':
      if (resetOnNextInput) break;
      currentVal = currentVal.slice(0, -1);
      if (currentVal === '' || currentVal === '-') currentVal = '0';
      break;
    case 'percent':
      currentVal = (parseFloat(currentVal) / 100).toString();
      resetOnNextInput = true;
      break;
    case 'calculate':
      calculate();
      break;
  }
  updateDisplay();
}

/* History Log Utilities */
function renderHistory() {
  const listContainer = document.getElementById('calc-history-list');
  if (!listContainer) return;
  
  let historyList = [];
  try {
    const stored = localStorage.getItem('calculator-history');
    if (stored) {
      historyList = JSON.parse(stored);
    }
  } catch (_) {}
  
  if (historyList.length === 0) {
    listContainer.innerHTML = '<div class="calc-history-empty">No history yet</div>';
    return;
  }
  
  listContainer.innerHTML = '';
  historyList.forEach((item) => {
    const div = document.createElement('div');
    div.className = 'calc-history-item';
    div.innerHTML = `
      <span class="calc-history-item-expr">${item.expr} =</span>
      <span class="calc-history-item-val">${item.val}</span>
    `;
    div.addEventListener('click', () => {
      currentVal = item.val;
      prevVal = null;
      operator = null;
      resetOnNextInput = true;
      updateDisplay();
    });
    listContainer.appendChild(div);
  });
}

function addToHistory(expr, val) {
  let historyList = [];
  try {
    const stored = localStorage.getItem('calculator-history');
    if (stored) {
      historyList = JSON.parse(stored);
    }
  } catch (_) {}
  
  historyList.unshift({ expr, val });
  if (historyList.length > 50) {
    historyList = historyList.slice(0, 50);
  }
  
  try {
    localStorage.setItem('calculator-history', JSON.stringify(historyList));
  } catch (_) {}
  
  renderHistory();
}

function clearHistory() {
  try {
    localStorage.removeItem('calculator-history');
  } catch (_) {}
  renderHistory();
}

function initLayoutStates(modalEl) {
  const historyPanel = document.getElementById('calc-history-panel');
  historyPanel?.classList.remove('hidden');
  renderHistory();
}

function flashButton(selector) {
  const modalEl = document.getElementById('calculator-modal');
  if (!modalEl) return;
  const btnEl = modalEl.querySelector(selector);
  if (btnEl) {
    btnEl.classList.add('active-flash');
    setTimeout(() => {
      btnEl.classList.remove('active-flash');
    }, 100);
  }
}

// --- Event Listeners and Draggable Initialization (Runs once at script load) ---
const modal = document.getElementById('calculator-modal');
if (modal) {
  // Draggable header setup
  const header = modal.querySelector('.calc-header');
  if (header) {
    try {
      const savedPos = localStorage.getItem('calculator-pos');
      if (savedPos) {
        const pos = JSON.parse(savedPos);
        modal.style.position = 'absolute';
        modal.style.left = pos.left;
        modal.style.top = pos.top;
        modal.style.margin = '0';
        modal.style.transform = 'none';
      }
    } catch (_) {}

    makeWindowDraggable(modal, {
      content: modal,
      header: header,
      skipSelector: 'button',
      onDragEnd: () => {
        try {
          localStorage.setItem('calculator-pos', JSON.stringify({
            left: modal.style.left,
            top: modal.style.top
          }));
        } catch (_) {}
      }
    });
  }

  // Attach normal button listeners
  modal.querySelectorAll('.calc-grid .calc-btn').forEach(btnEl => {
    btnEl.addEventListener('click', () => {
      const val = btnEl.getAttribute('data-val');
      const action = btnEl.getAttribute('data-action');
      if (val !== null) {
        if (action === 'operator') {
          handleOp(val);
        } else if (val === '.') {
          handleDot();
        } else {
          handleNum(val);
        }
      } else if (action) {
        handleAction(action);
      }
    });
  });

  // Clipboard Copy Action
  const copyBtn = document.getElementById('calc-copy-btn');
  if (copyBtn) {
    copyBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      try {
        await navigator.clipboard.writeText(currentVal);
        const copyIcon = copyBtn.querySelector('.copy-icon');
        const checkIcon = copyBtn.querySelector('.check-icon');
        if (copyIcon && checkIcon) {
          copyIcon.classList.add('hidden');
          checkIcon.classList.remove('hidden');
          setTimeout(() => {
            copyIcon.classList.remove('hidden');
            checkIcon.classList.add('hidden');
          }, 2000);
        }
      } catch (err) {
        console.error('Failed to copy text: ', err);
      }
    });
  }

  // Clear History Button ("Hapus")
  const historyClear = document.getElementById('calc-history-clear');
  if (historyClear) {
    historyClear.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      clearHistory();
    });
  }

  // Mode Switching: Calculator vs Forex Converter
  const calcModeBtn = document.getElementById('calc-mode-calc-btn');
  const forexModeBtn = document.getElementById('calc-mode-forex-btn');
  const displayContainer = modal.querySelector('.calc-display-container');
  const calcGrid = modal.querySelector('.calc-grid');
  const forexPanel = document.getElementById('calc-forex-panel');
  const historyPanelEl = document.getElementById('calc-history-panel');

  const calcTitleText = document.getElementById('calc-title-text');
  const calcTitleIcon = document.getElementById('calc-title-icon');

  function setCalcMode(mode) {
    if (mode === 'forex') {
      modal.classList.add('is-forex-mode');
      modal.classList.remove('is-calc-mode');
      forexModeBtn?.classList.add('active');
      calcModeBtn?.classList.remove('active');
      displayContainer?.classList.add('hidden');
      calcGrid?.classList.add('hidden');
      historyPanelEl?.classList.add('hidden');
      forexPanel?.classList.remove('hidden');
      if (calcTitleText) calcTitleText.textContent = 'Konversi Kurs';
      if (calcTitleIcon) {
        calcTitleIcon.innerHTML = `<path d="M12 2a10 10 0 1010 10A10.011 10.011 0 0012 2zm1 14.93V18h-2v-1.07A4.002 4.002 0 018 13h2a2 2 0 004 0 2 2 0 00-2-2H11a4 4 0 010-8V2h2v1.07A4.002 4.002 0 0116 7h-2a2 2 0 00-4 0 2 2 0 002 2h1a4 4 0 014 4 4.002 4.002 0 01-4 3.93z"/>`;
      }
      loadForexRates();
    } else {
      modal.classList.add('is-calc-mode');
      modal.classList.remove('is-forex-mode');
      calcModeBtn?.classList.add('active');
      forexModeBtn?.classList.remove('active');
      displayContainer?.classList.remove('hidden');
      calcGrid?.classList.remove('hidden');
      historyPanelEl?.classList.remove('hidden');
      forexPanel?.classList.add('hidden');
      if (calcTitleText) calcTitleText.textContent = 'Kalkulator';
      if (calcTitleIcon) {
        calcTitleIcon.innerHTML = `<path d="M19 2H5a3 3 0 00-3 3v14a3 3 0 003 3h14a3 3 0 003-3V5a3 3 0 00-3-3zM7 6h10v2H7V6zm0 5h2v2H7v-2zm4 0h2v2h-2v-2zm4 0h2v2h-2v-2zm-8 4h2v2H7v-2zm4 0h2v2h-2v-2zm4 0h2v2h-2v-2z"/>`;
      }
      initLayoutStates(modal);
    }
  }

  calcModeBtn?.addEventListener('click', () => setCalcMode('calc'));
  forexModeBtn?.addEventListener('click', () => setCalcMode('forex'));

  // Currency Converter Logic
  let forexRatesMap = {};

  async function loadForexRates(force = false) {
    const resultValueEl = document.getElementById('calc-forex-result-value');
    const updateTimeEl = document.getElementById('calc-forex-update-time');
    
    if (!force && Object.keys(forexRatesMap).length > 0) {
      calculateForex();
      return;
    }

    if (resultValueEl) resultValueEl.textContent = 'Memuat kurs...';
    try {
      const res = await fetch('/api/currencies');
      const data = await res.json();
      if (data && data.success && data.currencies) {
        buildForexMap(data.currencies);
        populateCurrencySelects();
        calculateForex();
        if (updateTimeEl) {
          const now = new Date();
          updateTimeEl.textContent = `Update: ${now.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}`;
        }
      } else {
        if (resultValueEl) resultValueEl.textContent = 'Gagal memuat kurs';
      }
    } catch (err) {
      console.error('Forex fetch error:', err);
      if (resultValueEl) resultValueEl.textContent = 'Gagal koneksi server';
    }
  }

  function buildForexMap(currencies) {
    // USD is base (1.0)
    forexRatesMap = {
      'USD': { name: 'Dolar AS', flag: '🇺🇸', usdRate: 1.0, code: 'USD' }
    };

    currencies.forEach(c => {
      if (c.pair === 'DXY') return; // Skip dollar index
      
      let code = '';
      let usdRate = 1.0;

      if (c.pair.startsWith('USD/')) {
        code = c.pair.split('/')[1];
        // 1 USD = rate XXX  =>  1 XXX = 1/rate USD
        usdRate = 1 / c.rate;
      } else if (c.pair.endsWith('/USD')) {
        code = c.pair.split('/')[0];
        // 1 XXX = rate USD
        usdRate = c.rate;
      }

      if (code) {
        forexRatesMap[code] = {
          name: c.name,
          flag: c.flag,
          usdRate: usdRate,
          code: code
        };
      }
    });
  }

  function populateCurrencySelects() {
    const fromSelect = document.getElementById('calc-forex-from');
    const toSelect = document.getElementById('calc-forex-to');
    if (!fromSelect || !toSelect) return;

    const currentFrom = fromSelect.value || 'USD';
    const currentTo = toSelect.value || 'IDR';

    // Order currencies nicely: USD, IDR, then others
    const priority = ['USD', 'IDR', 'EUR', 'GBP', 'JPY', 'SGD', 'CNY', 'AUD', 'MYR', 'THB', 'KRW'];
    const sortedCodes = Object.keys(forexRatesMap).sort((a, b) => {
      let idxA = priority.indexOf(a);
      let idxB = priority.indexOf(b);
      if (idxA === -1) idxA = 99;
      if (idxB === -1) idxB = 99;
      return idxA - idxB;
    });

    const optionsHtml = sortedCodes.map(code => {
      const item = forexRatesMap[code];
      return `<option value="${code}">${item.flag} ${code}</option>`;
    }).join('');

    fromSelect.innerHTML = optionsHtml;
    toSelect.innerHTML = optionsHtml;

    fromSelect.value = forexRatesMap[currentFrom] ? currentFrom : 'USD';
    toSelect.value = forexRatesMap[currentTo] ? currentTo : 'IDR';
  }

  function calculateForex() {
    const amountInput = document.getElementById('calc-forex-amount');
    const fromSelect = document.getElementById('calc-forex-from');
    const toSelect = document.getElementById('calc-forex-to');
    const resultValueEl = document.getElementById('calc-forex-result-value');
    const resultInfoEl = document.getElementById('calc-forex-result-info');

    if (!amountInput || !fromSelect || !toSelect || !resultValueEl) return;

    const amount = parseFloat(amountInput.value);
    if (isNaN(amount) || amount <= 0) {
      resultValueEl.textContent = '0';
      if (resultInfoEl) resultInfoEl.textContent = '';
      return;
    }

    const fromCode = fromSelect.value;
    const toCode = toSelect.value;

    const fromMeta = forexRatesMap[fromCode];
    const toMeta = forexRatesMap[toCode];

    if (!fromMeta || !toMeta) return;

    const valInUsd = amount * fromMeta.usdRate;
    const converted = valInUsd / toMeta.usdRate;
    const unitRate = fromMeta.usdRate / toMeta.usdRate;

    let formattedResult = '';
    if (toCode === 'IDR' || converted > 1000) {
      formattedResult = converted.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    } else if (converted < 0.01) {
      formattedResult = converted.toFixed(6);
    } else {
      formattedResult = converted.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
    }

    resultValueEl.textContent = `${toMeta.flag} ${formattedResult} ${toCode}`;

    let formattedUnitRate = '';
    if (unitRate > 100) {
      formattedUnitRate = unitRate.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    } else if (unitRate < 0.01) {
      formattedUnitRate = unitRate.toFixed(6);
    } else {
      formattedUnitRate = unitRate.toFixed(4);
    }

    if (resultInfoEl) {
      resultInfoEl.textContent = `1 ${fromCode} = ${formattedUnitRate} ${toCode}`;
    }
  }

  // Attach currency converter event listeners
  const amountInputEl = document.getElementById('calc-forex-amount');
  const fromSelectEl = document.getElementById('calc-forex-from');
  const toSelectEl = document.getElementById('calc-forex-to');
  const swapBtnEl = document.getElementById('calc-forex-swap');
  const refreshBtnEl = document.getElementById('calc-forex-refresh');

  amountInputEl?.addEventListener('input', calculateForex);
  fromSelectEl?.addEventListener('change', calculateForex);
  toSelectEl?.addEventListener('change', calculateForex);

  swapBtnEl?.addEventListener('click', () => {
    if (!fromSelectEl || !toSelectEl) return;
    const temp = fromSelectEl.value;
    fromSelectEl.value = toSelectEl.value;
    toSelectEl.value = temp;
    calculateForex();
  });

  refreshBtnEl?.addEventListener('click', () => {
    loadForexRates(true);
  });

  // Close Button
  const closeBtn = document.getElementById('close-calculator-modal');
  if (closeBtn) {
    closeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeCalculator();
    });
  }
}

// --- Lifecycle Functions ---
export function openCalculator() {
  if (Modals.isRegistered('calculator-modal') && Modals.isMinimized('calculator-modal')) {
    Modals.restore('calculator-modal');
    _open = true;
    return;
  }

  const modalEl = document.getElementById('calculator-modal');
  if (!modalEl) return;

  _open = true;
  modalEl.classList.remove('hidden');
  
  // Set initial layouts from storage (History mode)
  initLayoutStates(modalEl);

  if (!Modals.isRegistered('calculator-modal')) {
    Modals.register('calculator-modal', {
      buttonIds: ['tool-calculator-btn'],
      closeFn: () => closeCalculator(),
      restoreFn: () => {
        _open = true;
        modalEl.classList.remove('hidden');
        initLayoutStates(modalEl);
      },
    });
    Modals.injectMinimizeButton(modalEl, 'calculator-modal');
  }

  // Keyboard support when active
  if (!_calcKeydownHandler) {
    _calcKeydownHandler = (e) => {
      // Don't intercept if user is typing in an input field elsewhere
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

      const key = e.key;
      if (/[0-9]/.test(key)) {
        flashButton(`.calc-btn[data-val="${key}"]`);
        handleNum(key);
      } else if (key === '.') {
        flashButton('.calc-btn[data-val="."]');
        handleDot();
      } else if (key === '+' || key === '-' || key === '*' || key === '/') {
        flashButton(`.calc-btn[data-action="operator"][data-val="${key}"]`);
        handleOp(key);
      } else if (key === 'Enter' || key === '=') {
        flashButton('.calc-btn.equals');
        handleAction('calculate');
      } else if (key === 'Escape') {
        flashButton('#close-calculator-modal');
        closeCalculator();
      } else if (key === 'Backspace') {
        flashButton('.calc-btn[data-action="backspace"]');
        handleAction('backspace');
      } else if (key === '%') {
        flashButton('.calc-btn[data-action="percent"]');
        handleAction('percent');
      } else if (key.toLowerCase() === 'c') {
        flashButton('.calc-btn[data-action="clear"]');
        handleAction('clear');
      }
    };
    document.addEventListener('keydown', _calcKeydownHandler);
  }
}

export function closeCalculator() {
  _open = false;
  const modalEl = document.getElementById('calculator-modal');
  if (modalEl) {
    modalEl.classList.add('hidden');
    modalEl.classList.remove('modal-minimized');
  }

  if (_calcKeydownHandler) {
    document.removeEventListener('keydown', _calcKeydownHandler);
    _calcKeydownHandler = null;
  }
}

export function toggleCalculator() {
  if (_open) {
    closeCalculator();
  } else {
    openCalculator();
  }
}

const btn = document.getElementById('tool-calculator-btn');
if (btn) {
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleCalculator();
  });
}
