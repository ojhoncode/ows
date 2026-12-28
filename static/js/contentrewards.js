// ============================================
// Clipper — Multi-Provider Campaign Finder
// Scalable registry-driven UI for Whop (USD), Clippo (IDR), and future scrapers
// ============================================

import * as Modals from './modalManager.js';
import { makeWindowDraggable } from './windowDrag.js';

if (!document.querySelector('link[href^="/static/css/contentrewards.css"]')) {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '/static/css/contentrewards.css?v=2';
  document.head.appendChild(link);
}

const LEGACY_STORAGE_KEY = 'odysseus-contentrewards-filters-v1';
const STORAGE_KEY = 'odysseus-clipper-state-v2';
const MODAL_ID = 'contentrewards-modal';
const AWARD_ICON_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="6"/><path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11"/></svg>';

function _esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function _fmtUsd(val) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return '-';
  const num = Number(val);
  if (!Number.isFinite(num)) return '-';
  return `$${num.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function _fmtIdr(val) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return '-';
  const num = Number(val);
  if (!Number.isFinite(num)) return '-';
  return `Rp ${Math.round(num).toLocaleString('id-ID')}`;
}

function _fmtInt(val) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return '-';
  const num = Number(val);
  if (!Number.isFinite(num)) return '-';
  return Math.round(num).toLocaleString('id-ID');
}

function _fmtPct(val) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return '-';
  const num = Number(val);
  if (!Number.isFinite(num)) return '-';
  return `${Math.round(num)}%`;
}

function _fmtTime(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
}

function _safeUrlFor(providerDef, url) {
  if (typeof url !== 'string' || !url) return '';
  if (providerDef.safeUrlExact && url === providerDef.safeUrlExact) {
    return url;
  }
  const prefix = providerDef.safeUrlPrefix || '';
  if (prefix && url.startsWith(prefix) && url.length > prefix.length) {
    return url;
  }
  return '';
}

function _platformLabel(p) {
  const map = {
    tiktok: 'TikTok',
    instagram: 'Instagram',
    youtube: 'YouTube',
    facebook: 'Facebook',
    threads: 'Threads',
    x: 'X',
  };
  return map[String(p || '').toLowerCase()] || String(p || '');
}

/**
 * Add future website scrapers here (matching services/content_rewards/providers/registry.py).
 * Each entry automatically drives the source switcher tab, filter form, table, cards, and export.
 */
const PROVIDER_DEFS = [
  {
    id: 'whop',
    label: 'Whop',
    currency: 'USD',
    safeUrlPrefix: 'https://contentrewards.com/c/campaigns/',
    loadingDesc: 'Menarik data terbaru dari Whop Content Rewards dan menyaring berdasarkan rate serta minimum payout.',
    emptyDesc: 'Muat ulang untuk memeriksa kampanye aktif terbaru dari Whop Content Rewards.',
    endpoint: '/api/content-rewards/campaigns',
    exportEndpoint: '/api/content-rewards/export',
    defaultFilters: {
      minRate: '1.00',
      minPayout: '',
      maxMinPayout: '',
      platform: '',
      sortBy: 'rate',
      maxPages: '3',
      noApplication: false,
      search: '',
    },
    resetFilters: {
      minRate: '',
      minPayout: '',
      maxMinPayout: '',
      platform: '',
      sortBy: 'rate',
      maxPages: '3',
      noApplication: false,
      search: '',
    },
    filterFields: [
      { key: 'minRate', query: 'min_rate', id: 'cr-min-rate', label: 'Min Rate ($/1K)', type: 'number', step: '0.1', placeholder: '1.00' },
      { key: 'minPayout', query: 'min_payout', id: 'cr-min-payout', label: 'Min Payout ($)', type: 'number', step: '0.5', placeholder: '0.00' },
      { key: 'maxMinPayout', query: 'max_min_payout', id: 'cr-max-min-payout', label: 'Maks Min Payout ($)', type: 'number', step: '0.5', placeholder: 'Bebas' },
      {
        key: 'platform',
        query: 'platform',
        id: 'cr-platform',
        label: 'Platform',
        type: 'select',
        options: [
          ['', 'Semua Platform'],
          ['tiktok', 'TikTok'],
          ['instagram', 'Instagram'],
          ['youtube', 'YouTube'],
          ['x', 'X'],
          ['facebook', 'Facebook'],
        ],
      },
      {
        key: 'sortBy',
        query: 'sort_by',
        id: 'cr-sort-by',
        label: 'Urutkan',
        type: 'select',
        options: [
          ['rate', 'Rate / 1K Tertinggi'],
          ['min_payout', 'Min Payout Tertinggi'],
          ['max_payout', 'Max Payout Tertinggi'],
          ['remaining_budget', 'Sisa Budget Tertinggi'],
          ['budget', 'Total Budget Tertinggi'],
        ],
      },
      {
        key: 'maxPages',
        query: 'max_pages',
        id: 'cr-max-pages',
        label: 'Halaman Scan',
        type: 'select',
        options: [
          ['1', '1 hal (~50)'],
          ['2', '2 hal (~100)'],
          ['3', '3 hal (~150)'],
          ['5', '5 hal (~250)'],
        ],
      },
    ],
    checkboxFilter: { key: 'noApplication', query: 'no_application', id: 'cr-no-app', label: 'Tanpa Apply' },
    columns: [
      { key: 'rate', header: 'Rate / 1K', cls: 'cr-col-rate', render: (c) => `<span class="cr-rate-val">${_esc(_fmtUsd(c.rate_per_1k_usd))}</span>` },
      { key: 'minp', header: 'Min Pay', cls: 'cr-col-minp', render: (c) => _esc(_fmtUsd(c.min_payout_usd)) },
      { key: 'views', header: 'Min Views', cls: 'cr-col-views', render: (c) => _esc(_fmtInt(c.min_views_for_payout)) },
      { key: 'maxp', header: 'Max Pay', cls: 'cr-col-maxp', render: (c) => _esc(_fmtUsd(c.max_payout_usd)) },
      { key: 'budget', header: 'Sisa Budget', cls: 'cr-col-budget', render: (c) => _esc(_fmtUsd(c.remaining_budget_usd)) },
    ],
    tagsFor(c) {
      return c.requires_application ? ['Apply'] : [];
    },
    cardMetrics(c) {
      return [
        ['Rate / 1K', _fmtUsd(c.rate_per_1k_usd)],
        ['Min Payout', _fmtUsd(c.min_payout_usd)],
        ['Min Views', _fmtInt(c.min_views_for_payout)],
        ['Max Payout', _fmtUsd(c.max_payout_usd)],
        ['Sisa Budget', _fmtUsd(c.remaining_budget_usd)],
      ];
    },
    hasActiveFilter(f) {
      return Boolean(f.minRate || f.minPayout || f.maxMinPayout || f.platform || f.noApplication || (f.search && f.search.trim()));
    },
  },
  {
    id: 'clippo',
    label: 'Clippo',
    currency: 'IDR',
    safeUrlPrefix: 'https://app.clippo.id/campaigns/',
    loadingDesc: 'Menarik kampanye aktif terbaru dari Clippo (IDR) dan menyaring berdasarkan rate, reward, serta minimum views.',
    emptyDesc: 'Muat ulang untuk memeriksa kampanye aktif terbaru dari Clippo.',
    endpoint: '/api/content-rewards/providers/clippo/campaigns',
    exportEndpoint: '/api/content-rewards/providers/clippo/export',
    defaultFilters: {
      minRateIdr: '',
      minRewardVideoIdr: '',
      maxMinViews: '',
      paymentType: '',
      platform: '',
      sortBy: 'rate',
      yellowCartOnly: false,
      search: '',
    },
    resetFilters: {
      minRateIdr: '',
      minRewardVideoIdr: '',
      maxMinViews: '',
      paymentType: '',
      platform: '',
      sortBy: 'rate',
      yellowCartOnly: false,
      search: '',
    },
    filterFields: [
      { key: 'minRateIdr', query: 'min_rate_idr', id: 'cr-cl-min-rate', label: 'Min Rate (Rp/1K)', type: 'number', step: '500', placeholder: '0' },
      { key: 'minRewardVideoIdr', query: 'min_reward_per_video_idr', id: 'cr-cl-min-rpv', label: 'Min Reward/Vid (Rp)', type: 'number', step: '1000', placeholder: '0' },
      { key: 'maxMinViews', query: 'max_min_views', id: 'cr-cl-max-views', label: 'Maks Min Views', type: 'number', step: '100', placeholder: 'Bebas' },
      {
        key: 'paymentType',
        query: 'payment_type',
        id: 'cr-cl-pay-type',
        label: 'Tipe Bayar',
        type: 'select',
        options: [
          ['', 'Semua Tipe'],
          ['cpm', 'CPM (per 1K views)'],
          ['per_video', 'Per Video'],
        ],
      },
      {
        key: 'platform',
        query: 'platform',
        id: 'cr-cl-platform',
        label: 'Platform',
        type: 'select',
        options: [
          ['', 'Semua Platform'],
          ['tiktok', 'TikTok'],
          ['instagram', 'Instagram'],
          ['youtube', 'YouTube'],
          ['facebook', 'Facebook'],
          ['threads', 'Threads'],
        ],
      },
      {
        key: 'sortBy',
        query: 'sort_by',
        id: 'cr-cl-sort-by',
        label: 'Urutkan',
        type: 'select',
        options: [
          ['rate', 'Rate / 1K Tertinggi'],
          ['reward_per_video', 'Reward / Video Tertinggi'],
          ['remaining_budget_pct', 'Sisa Budget (%) Tertinggi'],
          ['min_views', 'Min Views Terendah'],
          ['clippers', 'Clipper Terbanyak'],
          ['newest', 'Terbaru'],
        ],
      },
    ],
    checkboxFilter: { key: 'yellowCartOnly', query: 'yellow_cart_only', id: 'cr-cl-yellow', label: 'Keranjang Kuning' },
    columns: [
      {
        key: 'reward',
        header: 'Rate / Reward',
        cls: 'cr-col-clippo-reward',
        render: (c) => {
          if (c.payout_type === 'per_video') {
            return `<span class="cr-rate-val">${_esc(_fmtIdr(c.reward_per_video_idr))}</span><span class="cr-unit">/vid</span>`;
          }
          return `<span class="cr-rate-val">${_esc(_fmtIdr(c.rate_per_1k_idr))}</span><span class="cr-unit">/1K</span>`;
        },
      },
      {
        key: 'max',
        header: 'Maks / Batas',
        cls: 'cr-col-clippo-max',
        render: (c) => {
          if (c.payout_type === 'per_video') {
            return c.max_claim_per_account ? `${_esc(_fmtInt(c.max_claim_per_account))}x` : '-';
          }
          return _esc(_fmtIdr(c.max_reward_per_batch_idr));
        },
      },
      { key: 'views', header: 'Min Views', cls: 'cr-col-views', render: (c) => _esc(_fmtInt(c.min_views_for_payout)) },
      {
        key: 'budget',
        header: 'Sisa Budget',
        cls: 'cr-col-clippo-budget',
        render: (c) => {
          const pct = Math.max(0, Math.min(100, Number(c.remaining_budget_pct || 0)));
          return `<div class="cr-budget-cell"><span>${_esc(_fmtPct(pct))}</span><div class="cr-budget-track"><div class="cr-budget-fill" style="width:${pct}%;"></div></div></div>`;
        },
      },
      { key: 'clippers', header: 'Clippers', cls: 'cr-col-clippers', render: (c) => _esc(_fmtInt(c.clippers_joined)) },
    ],
    tagsFor(c) {
      const tags = [c.payout_type === 'per_video' ? 'Per Video' : 'CPM'];
      if (c.is_yellow_cart) tags.push('Keranjang');
      return tags;
    },
    cardMetrics(c) {
      const mainLabel = c.payout_type === 'per_video' ? 'Reward / Video' : 'Rate / 1K';
      const mainVal = c.payout_type === 'per_video' ? _fmtIdr(c.reward_per_video_idr) : _fmtIdr(c.rate_per_1k_idr);
      const capLabel = c.payout_type === 'per_video' ? 'Maks Klaim' : 'Maks / Batch';
      const capVal = c.payout_type === 'per_video'
        ? (c.max_claim_per_account ? `${_fmtInt(c.max_claim_per_account)}x` : '-')
        : _fmtIdr(c.max_reward_per_batch_idr);
      return [
        [mainLabel, mainVal],
        [capLabel, capVal],
        ['Min Views', _fmtInt(c.min_views_for_payout)],
        ['Sisa Budget', _fmtPct(c.remaining_budget_pct)],
        ['Clippers', _fmtInt(c.clippers_joined)],
      ];
    },
    hasActiveFilter(f) {
      return Boolean(f.minRateIdr || f.minRewardVideoIdr || f.maxMinViews || f.paymentType || f.platform || f.yellowCartOnly || (f.search && f.search.trim()));
    },
  },
  {
    id: 'konten',
    label: 'Konten',
    currency: 'IDR',
    safeUrlPrefix: 'https://konten.com/campaigns/',
    loadingDesc: 'Menarik kampanye aktif terbaru dari Konten.com (IDR).',
    emptyDesc: 'Muat ulang untuk memeriksa kampanye aktif terbaru dari Konten.com.',
    endpoint: '/api/content-rewards/providers/konten/campaigns',
    exportEndpoint: '/api/content-rewards/providers/konten/export',
    defaultFilters: {
      minRateIdr: '',
      maxMinViews: '',
      paymentType: '',
      platform: '',
      sortBy: 'rate',
      earlyEarnOnly: false,
      search: '',
    },
    resetFilters: {
      minRateIdr: '',
      maxMinViews: '',
      paymentType: '',
      platform: '',
      sortBy: 'rate',
      earlyEarnOnly: false,
      search: '',
    },
    filterFields: [
      { key: 'minRateIdr', query: 'min_rate_idr', id: 'cr-kt-min-rate', label: 'Min Rate (Rp/1K)', type: 'number', step: '500', placeholder: '0' },
      { key: 'maxMinViews', query: 'max_min_views', id: 'cr-kt-max-views', label: 'Maks Min Views', type: 'number', step: '1000', placeholder: 'Bebas' },
      {
        key: 'paymentType',
        query: 'payment_type',
        id: 'cr-kt-pay-type',
        label: 'Tipe Bayar',
        type: 'select',
        options: [
          ['', 'Semua Tipe'],
          ['cpm', 'CPM (per 1K views)'],
          ['cpp', 'CPP (per post)'],
        ],
      },
      {
        key: 'platform',
        query: 'platform',
        id: 'cr-kt-platform',
        label: 'Platform',
        type: 'select',
        options: [
          ['', 'Semua Platform'],
          ['tiktok', 'TikTok'],
          ['instagram', 'Instagram'],
          ['youtube', 'YouTube'],
          ['facebook', 'Facebook'],
          ['threads', 'Threads'],
        ],
      },
      {
        key: 'sortBy',
        query: 'sort_by',
        id: 'cr-kt-sort-by',
        label: 'Urutkan',
        type: 'select',
        options: [
          ['rate', 'Rate / 1K Tertinggi'],
          ['remaining_budget_pct', 'Sisa Budget (%) Tertinggi'],
          ['min_views', 'Min Views Terendah'],
          ['clippers', 'Clipper Terbanyak'],
          ['newest', 'Terbaru'],
        ],
      },
    ],
    checkboxFilter: { key: 'earlyEarnOnly', query: 'early_earn_only', id: 'cr-kt-early', label: 'Early Earn' },
    columns: [
      {
        key: 'reward',
        header: 'Rate / CPP',
        cls: 'cr-col-clippo-reward',
        render: (c) => {
          if (c.payout_type === 'cpp') {
            return `<span class="cr-rate-val">${_esc(_fmtIdr(c.price_per_post_idr))}</span><span class="cr-unit">/post</span>`;
          }
          return `<span class="cr-rate-val">${_esc(_fmtIdr(c.rate_per_1k_idr))}</span><span class="cr-unit">/1K</span>`;
        },
      },
      { key: 'views', header: 'Min Views', cls: 'cr-col-views', render: (c) => _esc(_fmtInt(c.min_views_for_payout)) },
      {
        key: 'budget',
        header: 'Sisa Budget',
        cls: 'cr-col-clippo-budget',
        render: (c) => {
          if (c.remaining_budget_pct === null || c.remaining_budget_pct === undefined) return '-';
          const pct = Math.max(0, Math.min(100, Number(c.remaining_budget_pct || 0)));
          return `<div class="cr-budget-cell"><span>${_esc(_fmtPct(pct))}</span><div class="cr-budget-track"><div class="cr-budget-fill" style="width:${pct}%;"></div></div></div>`;
        },
      },
      { key: 'clippers', header: 'Clippers', cls: 'cr-col-clippers', render: (c) => _esc(_fmtInt(c.clippers_joined)) },
    ],
    tagsFor(c) {
      const tags = [c.payout_type === 'cpp' ? 'CPP' : 'CPM'];
      if (c.early_earn_enabled) tags.push('Early Earn');
      return tags;
    },
    cardMetrics(c) {
      const mainLabel = c.payout_type === 'cpp' ? 'Bayaran / Post' : 'Rate / 1K';
      const mainVal = c.payout_type === 'cpp' ? _fmtIdr(c.price_per_post_idr) : _fmtIdr(c.rate_per_1k_idr);
      return [
        [mainLabel, mainVal],
        ['Min Views', _fmtInt(c.min_views_for_payout)],
        ['Sisa Budget', _fmtPct(c.remaining_budget_pct)],
        ['Clippers', _fmtInt(c.clippers_joined)],
      ];
    },
    hasActiveFilter(f) {
      return Boolean(f.minRateIdr || f.maxMinViews || f.paymentType || f.platform || f.earlyEarnOnly || (f.search && f.search.trim()));
    },
  },
  {
    id: 'ternakklip',
    label: 'TernakKlip',
    currency: 'IDR',
    safeUrlExact: 'https://ternakklip.com/id/discover',
    safeUrlPrefix: 'https://ternakklip.com/id/discover/',
    detailEndpoint: '/api/content-rewards/providers/ternakklip/campaigns/',
    loadingDesc: 'Menarik kampanye aktif TernakKlip (semua halaman) beserta rate CPM / per video.',
    emptyDesc: 'Muat ulang untuk memeriksa kampanye aktif terbaru dari TernakKlip.',
    endpoint: '/api/content-rewards/providers/ternakklip/campaigns',
    exportEndpoint: '/api/content-rewards/providers/ternakklip/export',
    defaultFilters: {
      minRateIdr: '',
      minRewardVideoIdr: '',
      maxMinViews: '',
      paymentType: '',
      platform: '',
      sortBy: 'rate',
      showBudgetOnly: false,
      search: '',
    },
    resetFilters: {
      minRateIdr: '',
      minRewardVideoIdr: '',
      maxMinViews: '',
      paymentType: '',
      platform: '',
      sortBy: 'rate',
      showBudgetOnly: false,
      search: '',
    },
    filterFields: [
      { key: 'minRateIdr', query: 'min_rate_idr', id: 'cr-tk-min-rate', label: 'Min Rate (Rp/1K)', type: 'number', step: '500', placeholder: '0' },
      { key: 'minRewardVideoIdr', query: 'min_reward_per_video_idr', id: 'cr-tk-min-rpv', label: 'Min Reward/Vid (Rp)', type: 'number', step: '1000', placeholder: '0' },
      { key: 'maxMinViews', query: 'max_min_views', id: 'cr-tk-max-views', label: 'Maks Min Views', type: 'number', step: '1000', placeholder: 'Bebas' },
      {
        key: 'paymentType',
        query: 'payment_type',
        id: 'cr-tk-pay-type',
        label: 'Model',
        type: 'select',
        options: [
          ['', 'Semua Model'],
          ['cpm', 'CPM (per 1K views)'],
          ['per_video', 'Per Video / Qty'],
        ],
      },
      {
        key: 'platform',
        query: 'platform',
        id: 'cr-tk-platform',
        label: 'Platform',
        type: 'select',
        options: [
          ['', 'Semua Platform'],
          ['tiktok', 'TikTok'],
          ['instagram', 'Instagram'],
          ['facebook', 'Facebook'],
          ['youtube', 'YouTube'],
          ['threads', 'Threads'],
        ],
      },
      {
        key: 'sortBy',
        query: 'sort_by',
        id: 'cr-tk-sort-by',
        label: 'Urutkan',
        type: 'select',
        options: [
          ['rate', 'Rate / 1K Tertinggi'],
          ['reward_per_video', 'Reward / Video Tertinggi'],
          ['budget', 'Budget Terbesar'],
          ['min_views', 'Min Views Terendah'],
          ['participants', 'Peserta Terbanyak'],
          ['newest', 'Terbaru'],
        ],
      },
    ],
    checkboxFilter: { key: 'showBudgetOnly', query: 'show_budget_only', id: 'cr-tk-budget', label: 'Budget Terbuka' },
    columns: [
      {
        key: 'reward',
        header: 'Rate / Reward',
        cls: 'cr-col-clippo-reward',
        render: (c) => {
          if (c.payout_type === 'per_video') {
            return `<span class="cr-rate-val">${_esc(_fmtIdr(c.reward_per_video_idr))}</span><span class="cr-unit">/vid</span>`;
          }
          return `<span class="cr-rate-val">${_esc(_fmtIdr(c.rate_per_1k_idr))}</span><span class="cr-unit">/1K</span>`;
        },
      },
      { key: 'views', header: 'Min Views', cls: 'cr-col-views', render: (c) => _esc(_fmtInt(c.min_views_for_payout)) },
      {
        key: 'budget',
        header: 'Budget',
        cls: 'cr-col-tk-budget',
        render: (c) => (c.is_show_budget && c.budget_idr ? _esc(_fmtIdr(c.budget_idr)) : '<span class="cr-muted-text">Privat</span>'),
      },
      { key: 'participants', header: 'Peserta', cls: 'cr-col-clippers', render: (c) => _esc(_fmtInt(c.participants)) },
    ],
    tagsFor(c) {
      const tags = [c.payout_type === 'per_video' ? 'Per Video' : 'CPM'];
      if (c.is_umkm) tags.push('UMKM');
      if (c.is_special_collab) tags.push('Collab');
      return tags;
    },
    cardMetrics(c) {
      const mainLabel = c.payout_type === 'per_video' ? 'Reward / Video' : 'Rate / 1K';
      const mainVal = c.payout_type === 'per_video' ? _fmtIdr(c.reward_per_video_idr) : _fmtIdr(c.rate_per_1k_idr);
      return [
        [mainLabel, mainVal],
        ['Min Views', _fmtInt(c.min_views_for_payout)],
        ['Budget', c.is_show_budget && c.budget_idr ? _fmtIdr(c.budget_idr) : 'Privat'],
        ['Peserta', _fmtInt(c.participants)],
      ];
    },
    hasActiveFilter(f) {
      return Boolean(f.minRateIdr || f.minRewardVideoIdr || f.maxMinViews || f.paymentType || f.platform || f.showBudgetOnly || (f.search && f.search.trim()));
    },
  },
  {
    id: 'ayoklip',
    label: 'AyoKlip',
    currency: 'IDR',
    safeUrlPrefix: 'https://ayoklip.com/misi/',
    loadingDesc: 'Memuat daftar misi publik terbaru dari AyoKlip (SSR HTML).',
    emptyDesc: 'Muat ulang untuk memeriksa misi terbaru dari AyoKlip.',
    endpoint: '/api/content-rewards/providers/ayoklip/campaigns',
    exportEndpoint: '/api/content-rewards/providers/ayoklip/export',
    defaultFilters: {
      minPayIdr: '',
      missionType: '',
      platform: '',
      sortBy: 'pay',
      onlyOpen: false,
      search: '',
    },
    resetFilters: {
      minPayIdr: '',
      missionType: '',
      platform: '',
      sortBy: 'pay',
      onlyOpen: false,
      search: '',
    },
    filterFields: [
      { key: 'minPayIdr', query: 'min_pay_idr', id: 'cr-ak-min-pay', label: 'Min Bayaran (Rp)', type: 'number', step: '5000', placeholder: '0' },
      {
        key: 'missionType',
        query: 'mission_type',
        id: 'cr-ak-type',
        label: 'Jenis Misi',
        type: 'select',
        options: [
          ['', 'Semua Jenis'],
          ['ugc', 'Pesanan UGC'],
          ['bounty', 'Bounty'],
          ['kontes', 'Kontes'],
        ],
      },
      {
        key: 'platform',
        query: 'platform',
        id: 'cr-ak-platform',
        label: 'Platform',
        type: 'select',
        options: [
          ['', 'Semua Platform'],
          ['tiktok', 'TikTok'],
          ['instagram', 'Instagram'],
          ['youtube', 'YouTube'],
        ],
      },
      {
        key: 'sortBy',
        query: 'sort_by',
        id: 'cr-ak-sort-by',
        label: 'Urutkan',
        type: 'select',
        options: [
          ['pay', 'Bayaran Tertinggi'],
          ['slots', 'Sisa Slot Terbanyak'],
          ['newest', 'Urutan Situs'],
        ],
      },
    ],
    checkboxFilter: { key: 'onlyOpen', query: 'only_open', id: 'cr-ak-open', label: 'Hanya Terbuka' },
    columns: [
      {
        key: 'pay',
        header: 'Bayaran / Hadiah',
        cls: 'cr-col-ak-pay',
        render: (c) => `<span class="cr-rate-val">${_esc(_fmtIdr(c.pay_amount_idr))}</span>${c.mission_type === 'kontes' ? '<span class="cr-unit">J1</span>' : '<span class="cr-unit">/vid</span>'}`,
      },
      {
        key: 'slots',
        header: 'Sisa Slot',
        cls: 'cr-col-views',
        render: (c) => (c.slots_total ? `${_esc(_fmtInt(c.slots_remaining))} / ${_esc(_fmtInt(c.slots_total))}` : '-'),
      },
      {
        key: 'deadline',
        header: 'Tenggat',
        cls: 'cr-col-ak-deadline',
        render: (c) => _esc(c.deadline_text || '-'),
      },
    ],
    tagsFor(c) {
      const typeMap = { ugc: 'UGC', bounty: 'Bounty', kontes: 'Kontes' };
      const statusMap = { open: 'Terbuka', full: 'Penuh', expired: 'Tenggat Lewat' };
      const tags = [typeMap[c.mission_type] || 'Misi'];
      tags.push(statusMap[c.status] || c.status);
      if (c.level) tags.push(`Level ${c.level}`);
      return tags;
    },
    cardMetrics(c) {
      return [
        ['Bayaran', _fmtIdr(c.pay_amount_idr)],
        ['Bonus Views', c.bonus_views_idr ? _fmtIdr(c.bonus_views_idr) : '-'],
        ['Sisa Slot', c.slots_total ? `${_fmtInt(c.slots_remaining)} / ${_fmtInt(c.slots_total)}` : '-'],
        ['Tenggat', c.deadline_text || '-'],
      ];
    },
    hasActiveFilter(f) {
      return Boolean(f.minPayIdr || f.missionType || f.platform || f.onlyOpen || (f.search && f.search.trim()));
    },
  },
];

function _getProviderDef(id) {
  return PROVIDER_DEFS.find((p) => p.id === id) || PROVIDER_DEFS[0];
}

function _loadState() {
  const filtersByProvider = {};
  for (const def of PROVIDER_DEFS) {
    filtersByProvider[def.id] = { ...def.defaultFilters };
  }
  let activeProvider = PROVIDER_DEFS[0].id;
  try {
    const rawV2 = localStorage.getItem(STORAGE_KEY);
    if (rawV2) {
      const parsed = JSON.parse(rawV2);
      if (parsed && typeof parsed === 'object') {
        if (PROVIDER_DEFS.some((p) => p.id === parsed.activeProvider)) {
          activeProvider = parsed.activeProvider;
        }
        if (parsed.filters && typeof parsed.filters === 'object') {
          for (const def of PROVIDER_DEFS) {
            const saved = parsed.filters[def.id];
            if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
              filtersByProvider[def.id] = { ...def.defaultFilters, ...saved };
            }
          }
        }
      }
    } else {
      const legacy = localStorage.getItem(LEGACY_STORAGE_KEY);
      if (legacy) {
        const parsed = JSON.parse(legacy);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          filtersByProvider.whop = { ..._getProviderDef('whop').defaultFilters, ...parsed };
        }
      }
    }
  } catch (_) {}
  return { activeProvider, filtersByProvider };
}

const _saved = _loadState();
let _activeProviderId = _saved.activeProvider;
let _filtersByProvider = _saved.filtersByProvider;
let _cacheByProvider = {};
let _open = false;
let _closing = false;
let _loading = false;
let _lastError = null;
let _abortController = null;
let _previousFocus = null;
let _lifecycleListenersBound = false;

function _activeDef() {
  return _getProviderDef(_activeProviderId);
}

function _activeFilters() {
  const def = _activeDef();
  if (!_filtersByProvider[def.id]) {
    _filtersByProvider[def.id] = { ...def.defaultFilters };
  }
  return _filtersByProvider[def.id];
}

function _activeCache() {
  const def = _activeDef();
  if (!_cacheByProvider[def.id]) {
    _cacheByProvider[def.id] = {
      initialized: false,
      campaigns: [],
      meta: { totalFetched: 0, totalMatched: 0, cached: false, fetchedAt: null },
    };
  }
  return _cacheByProvider[def.id];
}

function _saveState() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        activeProvider: _activeProviderId,
        filters: _filtersByProvider,
      })
    );
  } catch (_) {}
}

function _buildQueryParams(def, filters, { refresh = false, format = null } = {}) {
  const params = new URLSearchParams();
  if (format) params.set('format', format);
  for (const field of def.filterFields) {
    const val = filters[field.key];
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      if (field.query === 'platform') {
        params.append('platform', String(val).trim());
      } else {
        params.set(field.query, String(val).trim());
      }
    }
  }
  if (def.checkboxFilter && filters[def.checkboxFilter.key]) {
    params.set(def.checkboxFilter.query, 'true');
  }
  if (filters.search && filters.search.trim()) {
    params.set('search', filters.search.trim());
  }
  // Default min_views ascending makes more sense when sorting by lowest min_views
  if ((def.id === 'clippo' || def.id === 'konten' || def.id === 'ternakklip') && filters.sortBy === 'min_views') {
    params.set('asc', 'true');
  }
  if (def.id === 'whop') {
    params.set('limit', '50');
  } else if (def.id === 'clippo') {
    params.set('limit', '50');
    params.set('max_pages', '3');
  } else if (def.id === 'ternakklip') {
    params.set('max_pages', '12');
  }
  if (refresh) params.set('refresh', 'true');
  return params;
}

function _visibleCampaigns(campaigns, filters) {
  const q = (filters.search || '').trim().toLowerCase();
  if (!q) return campaigns;
  return campaigns.filter((c) => {
    const name = String(c.name || '').toLowerCase();
    const brand = String(c.brand || '').toLowerCase();
    const cats = (c.categories || []).join(' ').toLowerCase();
    const tags = (c.hashtags || []).join(' ').toLowerCase();
    return name.includes(q) || brand.includes(q) || cats.includes(q) || tags.includes(q);
  });
}

function _renderSourceStrip(modal) {
  const strip = modal.querySelector('#cr-source-strip');
  if (!strip) return;
  strip.innerHTML = PROVIDER_DEFS.map((def) => {
    const active = def.id === _activeProviderId;
    return `
      <button type="button"
              class="cr-source-btn${active ? ' active' : ''}"
              data-provider-id="${_esc(def.id)}"
              aria-pressed="${active ? 'true' : 'false'}">
        <span class="cr-source-dot" aria-hidden="true"></span>
        <span>${_esc(def.label)}</span>
        <span class="cr-source-cur">${_esc(def.currency)}</span>
      </button>
    `;
  }).join('');

  strip.querySelectorAll('[data-provider-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextId = btn.getAttribute('data-provider-id');
      if (!nextId || nextId === _activeProviderId) return;
      _abortActiveFetch();
      _activeProviderId = nextId;
      _lastError = null;
      _saveState();
      _renderSourceStrip(modal);
      _renderFilterBar(modal);
      const cache = _activeCache();
      if (!cache.initialized) {
        _fetchCampaigns({ refresh: false });
      } else {
        _render();
      }
    });
  });
}

function _renderFilterBar(modal) {
  const def = _activeDef();
  const filters = _activeFilters();
  const grid = modal.querySelector('#cr-filter-grid');
  const cbWrap = modal.querySelector('#cr-checkbox-wrap');
  const searchEl = modal.querySelector('#cr-search');

  if (grid) {
    grid.innerHTML = def.filterFields
      .map((f) => {
        if (f.type === 'select') {
          const cur = String(filters[f.key] ?? '');
          const opts = f.options
            .map(([v, label]) => `<option value="${_esc(v)}"${v === cur ? ' selected' : ''}>${_esc(label)}</option>`)
            .join('');
          return `
            <div class="cr-field">
              <label for="${_esc(f.id)}">${_esc(f.label)}</label>
              <select id="${_esc(f.id)}" data-filter-key="${_esc(f.key)}" class="cr-select">${opts}</select>
            </div>
          `;
        }
        return `
          <div class="cr-field">
            <label for="${_esc(f.id)}">${_esc(f.label)}</label>
            <input type="number" id="${_esc(f.id)}" data-filter-key="${_esc(f.key)}" class="cr-input" step="${_esc(f.step || '1')}" min="0" placeholder="${_esc(f.placeholder || '')}" inputmode="decimal" value="${_esc(filters[f.key] ?? '')}" />
          </div>
        `;
      })
      .join('');
  }

  if (cbWrap) {
    if (def.checkboxFilter) {
      const cb = def.checkboxFilter;
      cbWrap.innerHTML = `
        <label class="cr-checkbox-label" for="${_esc(cb.id)}">
          <input type="checkbox" id="${_esc(cb.id)}" data-filter-key="${_esc(cb.key)}" ${filters[cb.key] ? 'checked' : ''} />
          <span>${_esc(cb.label)}</span>
        </label>
      `;
    } else {
      cbWrap.innerHTML = '';
    }
  }

  if (searchEl) {
    searchEl.value = filters.search || '';
  }
}

function _readFormIntoState(modal) {
  const def = _activeDef();
  const next = { ..._activeFilters() };
  modal.querySelectorAll('#cr-filter-grid [data-filter-key]').forEach((el) => {
    const k = el.getAttribute('data-filter-key');
    if (k) next[k] = el.value.trim();
  });
  if (def.checkboxFilter) {
    const cb = modal.querySelector(`#${def.checkboxFilter.id}`);
    next[def.checkboxFilter.key] = Boolean(cb?.checked);
  }
  const searchEl = modal.querySelector('#cr-search');
  if (searchEl) next.search = searchEl.value.trim();
  _filtersByProvider[def.id] = next;
  _saveState();
}

function _abortActiveFetch() {
  if (_abortController) {
    _abortController.abort();
    _abortController = null;
  }
  _loading = false;
}

function _bindGlobalLifecycleListeners() {
  if (_lifecycleListenersBound) return;
  _lifecycleListenersBound = true;

  window.addEventListener('modal-dismissed', (e) => {
    if (e.detail?.id === MODAL_ID) {
      _abortActiveFetch();
      _open = false;
    }
  });

  document.addEventListener('mousedown', (e) => {
    const modal = document.getElementById(MODAL_ID);
    if (modal && e.target === modal && !modal.classList.contains('hidden')) {
      _abortActiveFetch();
      _open = false;
    }
  });
}

function _buildModal() {
  _bindGlobalLifecycleListeners();

  const modal = document.createElement('div');
  modal.id = MODAL_ID;
  modal.className = 'modal hidden';
  modal.innerHTML = `
    <div class="modal-content contentrewards-modal-content" role="dialog" aria-modal="true" aria-label="Clipper">
      <div class="modal-header cr-header">
        <h4 class="cr-title">
          ${AWARD_ICON_SVG}
          <span>Clipper</span>
        </h4>
        <div class="cr-header-actions">
          <button type="button" class="cr-ghost-btn" id="cr-refresh-btn" title="Ambil data terbaru dari server">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>
            <span>Muat Ulang</span>
          </button>
          <button type="button" class="cr-ghost-btn" id="cr-export-csv-btn" title="Unduh hasil filter sebagai CSV">CSV</button>
          <button type="button" class="cr-ghost-btn" id="cr-export-json-btn" title="Unduh hasil filter sebagai JSON">JSON</button>
          <button type="button" class="close-btn" id="close-contentrewards-modal" title="Tutup" aria-label="Tutup Clipper"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
        </div>
      </div>

      <nav class="cr-source-strip" id="cr-source-strip" aria-label="Pilih sumber campaign"></nav>

      <form class="cr-filter-bar" id="cr-filter-form" novalidate>
        <div class="cr-filter-grid" id="cr-filter-grid"></div>
        <div class="cr-filter-footer">
          <div class="cr-search-wrap">
            <label for="cr-search" class="sr-only">Cari nama kampanye atau brand</label>
            <input type="search" id="cr-search" class="cr-input cr-search-input" placeholder="Cari kampanye atau brand..." autocomplete="off" />
            <span id="cr-checkbox-wrap"></span>
          </div>
          <div class="cr-filter-actions">
            <button type="button" class="cr-ghost-btn" id="cr-reset-btn">Reset</button>
            <button type="submit" class="cr-primary-btn" id="cr-apply-btn">Terapkan</button>
          </div>
        </div>
      </form>

      <div class="cr-summary-strip" id="cr-summary-strip" aria-live="polite"></div>
      <div class="cr-body" id="cr-body"></div>
      <div class="cr-detail-overlay hidden" id="cr-detail-overlay" role="dialog" aria-modal="false" aria-label="Preview brief kampanye"></div>

      <svg class="cr-resize-grip" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true">
        <line x1="4" y1="11" x2="11" y2="4" />
        <line x1="8" y1="11" x2="11" y2="8" />
      </svg>
    </div>
  `;

  document.body.appendChild(modal);

  const content = modal.querySelector('.contentrewards-modal-content');
  const header = modal.querySelector('.cr-header');

  makeWindowDraggable(modal, {
    content,
    header,
    minWidth: 380,
    minHeight: 400,
    enableResize: true,
    resizeStorageKey: 'winsize-contentrewards-modal',
  });

  _renderSourceStrip(modal);
  _renderFilterBar(modal);

  modal.querySelector('#close-contentrewards-modal').addEventListener('click', closePanel);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closePanel();
  });

  modal.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const overlay = modal.querySelector('#cr-detail-overlay');
    if (overlay && !overlay.classList.contains('hidden')) {
      e.preventDefault();
      e.stopPropagation();
      _closeDetailOverlay();
      return;
    }
    const searchEl = modal.querySelector('#cr-search');
    if (document.activeElement === searchEl && searchEl.value) return;
    e.preventDefault();
    e.stopPropagation();
    closePanel();
  });

  modal.querySelector('#cr-filter-form').addEventListener('submit', (e) => {
    e.preventDefault();
    _readFormIntoState(modal);
    _fetchCampaigns({ refresh: false });
  });

  modal.querySelector('#cr-search').addEventListener('input', (e) => {
    _activeFilters().search = e.target.value;
    _saveState();
    _render();
  });

  modal.querySelector('#cr-reset-btn').addEventListener('click', () => {
    const def = _activeDef();
    _filtersByProvider[def.id] = { ...def.resetFilters };
    _saveState();
    _renderFilterBar(modal);
    _fetchCampaigns({ refresh: false });
  });

  modal.querySelector('#cr-refresh-btn').addEventListener('click', () => {
    _readFormIntoState(modal);
    _fetchCampaigns({ refresh: true });
  });

  modal.querySelector('#cr-export-csv-btn').addEventListener('click', () => {
    _readFormIntoState(modal);
    _triggerExport('csv');
  });

  modal.querySelector('#cr-export-json-btn').addEventListener('click', () => {
    _readFormIntoState(modal);
    _triggerExport('json');
  });

  return modal;
}

function _formatHttpError(def, status, data) {
  const detail = data?.detail || data?.message;
  if (status === 404) {
    return `Endpoint ${def.endpoint} belum aktif di server (404). Restart server Odysseus untuk memuat route baru.`;
  }
  if (status === 401) {
    return 'Sesi login berakhir atau belum terautentikasi (401). Muat ulang halaman lalu login kembali.';
  }
  if (status === 504) {
    return 'Waktu tunggu server habis (504). Coba kurangi jumlah halaman scan.';
  }
  return detail || `HTTP ${status}`;
}

async function _triggerExport(format) {
  const def = _activeDef();
  const params = _buildQueryParams(def, _activeFilters(), { format });
  const url = `${def.exportEndpoint}?${params.toString()}`;
  try {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) {
      let errData = {};
      try {
        errData = await res.json();
      } catch (_) {}
      throw new Error(_formatHttpError(def, res.status, errData));
    }
    const blob = await res.blob();
    const disp = res.headers.get('content-disposition') || '';
    const match = disp.match(/filename="([^"]+)"/i);
    const filename = match ? match[1] : `clipper-${def.id}.${format}`;

    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(blobUrl);
      a.remove();
    }, 1000);
  } catch (err) {
    _lastError = err?.message || 'Gagal mengekspor data.';
    _render();
  }
}

async function _fetchCampaigns({ refresh = false } = {}) {
  const def = _activeDef();
  const cache = _activeCache();
  if (_abortController) {
    _abortController.abort();
  }
  const controller = new AbortController();
  _abortController = controller;
  _loading = true;
  _lastError = null;
  _render();

  try {
    const params = _buildQueryParams(def, _activeFilters(), { refresh });
    const res = await fetch(`${def.endpoint}?${params.toString()}`, {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (_abortController !== controller) return;

    let data = {};
    try {
      data = await res.json();
    } catch (_) {}
    if (_abortController !== controller) return;

    if (!res.ok) {
      throw new Error(_formatHttpError(def, res.status, data));
    }
    cache.campaigns = Array.isArray(data.campaigns) ? data.campaigns : [];
    cache.meta = {
      totalFetched: Number(data.totalFetched) || 0,
      totalMatched: Number(data.totalMatched) || cache.campaigns.length,
      cached: Boolean(data.cached),
      fetchedAt: data.fetchedAt || null,
    };
    cache.initialized = true;
  } catch (err) {
    if (_abortController !== controller || (err && err.name === 'AbortError')) return;
    _lastError = err?.message || 'Gagal memuat daftar kampanye.';
  } finally {
    if (_abortController === controller) {
      _abortController = null;
      _loading = false;
      _render();
    }
  }
}

function _renderSummary(def, cache, visibleCount) {
  const strip = document.getElementById('cr-summary-strip');
  if (!strip) return;

  if (_loading) {
    strip.innerHTML = `<span>Memuat kampanye aktif dari ${_esc(def.label)} (${_esc(def.currency)})...</span><span></span>`;
    return;
  }
  if (_lastError) {
    strip.innerHTML = `<span>Gagal menyinkronkan data dari ${_esc(def.label)}.</span><span></span>`;
    return;
  }
  const timeLabel = _fmtTime(cache.meta.fetchedAt);
  const sourceText = cache.meta.cached ? 'Cache' : 'Live';
  const noun = def.id === 'ayoklip' ? 'misi' : 'kampanye aktif';
  strip.innerHTML = `
    <span>Menampilkan <span class="cr-summary-count">${_esc(visibleCount)}</span> dari ${_esc(cache.meta.totalFetched)} ${_esc(noun)} (${_esc(def.label)} · ${_esc(def.currency)})</span>
    <span class="cr-summary-meta">
      ${cache.meta.fetchedAt ? `<span class="cr-source-tag">${_esc(sourceText)}</span>` : ''}
      ${timeLabel ? `<span>Diperbarui ${_esc(timeLabel)}</span>` : ''}
    </span>
  `;
}

function _closeDetailOverlay() {
  const overlay = document.getElementById('cr-detail-overlay');
  if (overlay) {
    overlay.classList.add('hidden');
    overlay.innerHTML = '';
  }
}

async function _openDetailPreview(def, itemId, titleHint) {
  const overlay = document.getElementById('cr-detail-overlay');
  if (!overlay || !def.detailEndpoint || !itemId) return;
  overlay.classList.remove('hidden');
  overlay.innerHTML = `
    <div class="cr-detail-card">
      <div class="cr-detail-head">
        <div class="cr-detail-title">${_esc(titleHint || 'Detail Kampanye')}</div>
        <button type="button" class="cr-ghost-btn" id="cr-detail-close-btn">Tutup</button>
      </div>
      <div class="cr-detail-body"><p class="cr-state-desc">Mengambil ringkasan brief...</p></div>
    </div>
  `;
  overlay.querySelector('#cr-detail-close-btn')?.addEventListener('click', _closeDetailOverlay);
  overlay.onclick = (e) => {
    if (e.target === overlay) _closeDetailOverlay();
  };
  overlay.querySelector('#cr-detail-close-btn')?.focus();

  try {
    const res = await fetch(`${def.detailEndpoint}${encodeURIComponent(itemId)}`, {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(_formatHttpError(def, res.status, data));
    const rewardsHtml = Array.isArray(data.platform_rewards) && data.platform_rewards.length
      ? data.platform_rewards
          .map((r) => {
            const val = r.rate_per_1k_idr ? `${_fmtIdr(r.rate_per_1k_idr)} / 1K` : `${_fmtIdr(r.reward_per_video_idr)} / video`;
            return `<span class="cr-tag-app">${_esc(_platformLabel(r.platform))}: ${_esc(val)}</span>`;
          })
          .join(' ')
      : '';
    const budgetText = data.is_show_budget && data.budget_idr ? _fmtIdr(data.budget_idr) : 'Privat';
    const safeUrl = _safeUrlFor(def, data.url);
    const bodyEl = overlay.querySelector('.cr-detail-body');
    if (bodyEl) {
      bodyEl.innerHTML = `
        <div class="cr-detail-meta">
          <span><strong>Brand:</strong> ${_esc(data.brand || '-')}</span>
          <span><strong>Budget:</strong> ${_esc(budgetText)}</span>
          <span><strong>Min Views:</strong> ${_esc(_fmtInt(data.min_views_for_payout))}</span>
          <span><strong>Maks Views:</strong> ${_esc(_fmtInt(data.max_views))}</span>
        </div>
        ${rewardsHtml ? `<div class="cr-detail-rewards">${rewardsHtml}</div>` : ''}
        <pre class="cr-detail-desc">${_esc(data.description || 'Tidak ada deskripsi tambahan.')}</pre>
        ${data.note ? `<p class="cr-detail-note">${_esc(data.note)}</p>` : ''}
        ${safeUrl ? `<div class="cr-detail-actions"><a class="cr-open-link" href="${_esc(safeUrl)}" target="_blank" rel="noopener noreferrer">Buka ${_esc(def.label)}</a></div>` : ''}
      `;
    }
  } catch (err) {
    const bodyEl = overlay.querySelector('.cr-detail-body');
    if (bodyEl) {
      bodyEl.innerHTML = `<p class="cr-state-desc cr-error-text">${_esc(err?.message || 'Gagal memuat detail.')}</p>`;
    }
  }
}

function _renderActionButtons(def, c) {
  const safeUrl = _safeUrlFor(def, c.url);
  const parts = [];
  if (def.detailEndpoint && c.id) {
    parts.push(`<button type="button" class="cr-open-link cr-detail-btn" data-detail-id="${_esc(c.id)}" data-detail-title="${_esc(c.name)}">Brief</button>`);
  }
  if (safeUrl) {
    parts.push(`<a class="cr-open-link" href="${_esc(safeUrl)}" target="_blank" rel="noopener noreferrer" aria-label="Buka ${_esc(c.name)}">Buka</a>`);
  }
  return parts.length ? `<div class="cr-row-actions">${parts.join('')}</div>` : '-';
}

function _render() {
  const modal = document.getElementById(MODAL_ID);
  if (!modal) return;

  const def = _activeDef();
  const filters = _activeFilters();
  const cache = _activeCache();

  const busyBtns = ['#cr-apply-btn', '#cr-refresh-btn', '#cr-export-csv-btn', '#cr-export-json-btn', '#cr-reset-btn'];
  for (const sel of busyBtns) {
    const btn = modal.querySelector(sel);
    if (btn) btn.disabled = _loading;
  }

  const body = modal.querySelector('#cr-body');
  if (!body) return;

  const rows = _visibleCampaigns(cache.campaigns, filters);
  _renderSummary(def, cache, rows.length);

  if (_loading) {
    body.innerHTML = `
      <div class="cr-state-box">
        <p class="cr-state-title">Mengambil kampanye aktif</p>
        <p class="cr-state-desc">${_esc(def.loadingDesc)}</p>
      </div>
    `;
    return;
  }

  if (_lastError) {
    body.innerHTML = `
      <div class="cr-state-box cr-state-error">
        <p class="cr-state-title">Gagal memuat data</p>
        <p class="cr-state-desc">${_esc(_lastError)}</p>
        <button type="button" class="cr-primary-btn" id="cr-retry-btn">Coba Lagi</button>
      </div>
    `;
    body.querySelector('#cr-retry-btn')?.addEventListener('click', () => {
      _readFormIntoState(modal);
      _fetchCampaigns({ refresh: true });
    });
    return;
  }

  if (rows.length === 0) {
    const filtered = def.hasActiveFilter(filters);
    body.innerHTML = `
      <div class="cr-state-box">
        <p class="cr-state-title">${filtered ? 'Tidak ada kampanye yang cocok' : 'Belum ada kampanye aktif'}</p>
        <p class="cr-state-desc">${
          filtered
            ? 'Longgarkan filter rate, reward, platform, atau pencarian untuk melihat lebih banyak kampanye.'
            : _esc(def.emptyDesc)
        }</p>
        <button type="button" class="cr-primary-btn" id="cr-empty-action-btn">${filtered ? 'Reset Filter' : 'Muat Ulang'}</button>
      </div>
    `;
    body.querySelector('#cr-empty-action-btn')?.addEventListener('click', () => {
      if (filtered) {
        _filtersByProvider[def.id] = { ...def.resetFilters };
        _saveState();
        _renderFilterBar(modal);
        _fetchCampaigns({ refresh: false });
      } else {
        _fetchCampaigns({ refresh: true });
      }
    });
    return;
  }

  const headCols = def.columns
    .map((col) => `<th class="cr-num ${_esc(col.cls || '')}">${_esc(col.header)}</th>`)
    .join('');

  const tableRowsHtml = rows
    .map((c) => {
      const safeUrl = _safeUrlFor(def, c.url);
      const platforms = (c.platforms || []).map(_platformLabel).join(', ') || '-';
      const tagsHtml = def
        .tagsFor(c)
        .map((t) => `<span class="cr-tag-app">${_esc(t)}</span>`)
        .join('');
      const openBtn = _renderActionButtons(def, c);
      const cells = def.columns
        .map((col) => `<td class="cr-num ${_esc(col.cls || '')}">${col.render(c)}</td>`)
        .join('');
      return `
        <tr>
          <td class="cr-col-name">
            <div class="cr-camp-name" title="${_esc(c.name)}">${_esc(c.name)}</div>
            <div class="cr-camp-sub">
              <span>${_esc(c.brand || '-')}</span>
              <span class="cr-platform-list">${_esc(platforms)}</span>
              ${tagsHtml}
            </div>
          </td>
          ${cells}
          <td class="cr-col-action">${openBtn}</td>
        </tr>
      `;
    })
    .join('');

  const cardsHtml = rows
    .map((c) => {
      const safeUrl = _safeUrlFor(def, c.url);
      const platforms = (c.platforms || []).map(_platformLabel).join(', ') || '-';
      const tagsHtml = def
        .tagsFor(c)
        .map((t) => `<span class="cr-tag-app">${_esc(t)}</span>`)
        .join('');
      const openBtn = _renderActionButtons(def, c);
      const metricsHtml = def
        .cardMetrics(c)
        .map(([label, val]) => `<div class="cr-metric-item"><span class="cr-metric-label">${_esc(label)}</span><span class="cr-metric-value">${_esc(val)}</span></div>`)
        .join('');
      return `
        <article class="cr-card">
          <div class="cr-card-top">
            <div>
              <div class="cr-card-title">${_esc(c.name)}</div>
              <div class="cr-camp-sub">
                <span>${_esc(c.brand || '-')}</span>
                <span class="cr-platform-list">${_esc(platforms)}</span>
                ${tagsHtml}
              </div>
            </div>
            ${openBtn}
          </div>
          <div class="cr-card-metrics">${metricsHtml}</div>
        </article>
      `;
    })
    .join('');

  body.innerHTML = `
    <div class="cr-table-wrap">
      <table class="cr-table">
        <thead>
          <tr>
            <th class="cr-col-name">Kampanye</th>
            ${headCols}
            <th class="cr-col-action">Link</th>
          </tr>
        </thead>
        <tbody>${tableRowsHtml}</tbody>
      </table>
    </div>
    <div class="cr-card-list">${cardsHtml}</div>
  `;

  body.querySelectorAll('.cr-detail-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-detail-id');
      const title = btn.getAttribute('data-detail-title');
      _openDetailPreview(def, id, title);
    });
  });
}

export function openPanel() {
  let modal = document.getElementById(MODAL_ID);
  if (!modal) modal = _buildModal();

  if (Modals.isRegistered(MODAL_ID) && Modals.isMinimized(MODAL_ID)) {
    Modals.restore(MODAL_ID);
    _open = true;
    return;
  }

  const actuallyVisible =
    !modal.classList.contains('hidden') && !modal.classList.contains('modal-minimized');
  if (_open && actuallyVisible) return;

  _previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  if (!Modals.isRegistered(MODAL_ID)) {
    Modals.register(MODAL_ID, {
      label: 'Clipper',
      icon: AWARD_ICON_SVG,
      sidebarBtnId: 'topbar-item-contentrewards',
      closeFn: () => {
        if (!_closing) closePanel();
      },
      restoreFn: () => {
        _open = true;
        if (!_activeCache().initialized) _fetchCampaigns({ refresh: false });
        else _render();
      },
    });
    Modals.injectMinimizeButton(modal.querySelector('.modal-content'), MODAL_ID);
  }

  modal.classList.remove('hidden', 'modal-minimized');
  _open = true;

  if (!_activeCache().initialized) {
    _fetchCampaigns({ refresh: false });
  } else {
    _render();
  }

  requestAnimationFrame(() => {
    const firstInput = modal.querySelector('#cr-filter-grid input, #cr-filter-grid select');
    firstInput?.focus();
  });
}

export function closePanel() {
  if (_closing) return;
  _closing = true;
  try {
    _abortActiveFetch();
    const modal = document.getElementById(MODAL_ID);
    if (modal) {
      modal.classList.add('hidden');
      modal.classList.remove('modal-minimized');
    }
    _open = false;
    if (Modals.isRegistered(MODAL_ID)) {
      Modals.close(MODAL_ID);
    }
    if (_previousFocus && typeof _previousFocus.focus === 'function' && document.contains(_previousFocus)) {
      _previousFocus.focus();
    }
    _previousFocus = null;
  } finally {
    _closing = false;
  }
}

export function isOpen() {
  const modal = document.getElementById(MODAL_ID);
  if (!modal) return false;
  return _open && !modal.classList.contains('hidden') && !modal.classList.contains('modal-minimized');
}

export function togglePanel() {
  if (Modals.isRegistered(MODAL_ID) && Modals.isMinimized(MODAL_ID)) {
    Modals.restore(MODAL_ID);
    _open = true;
    return;
  }
  isOpen() ? closePanel() : openPanel();
}
