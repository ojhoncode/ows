#!/usr/bin/env node
/**
 * ows-bridge.mjs — Focused multi-keyword job-board scanner bridge for OWS Cari Kerja.
 * Queries each keyword separately (up to 8 keywords) and deduplicates URLs.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { makeHttpCtx } from './providers/_http.mjs';
import { loadProviders, resolveProvider } from './providers/_registry.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROVIDERS_DIR = join(__dirname, 'providers');
const KEYWORD_AWARE_PROVIDERS = new Set(['dealls', 'lokerid', 'kalibrr', 'glints']);

function argVal(args, flag, fallback = null) {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
  const prefix = `${flag}=`;
  const hit = args.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

function outJson(payload, exitCode = 0) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
  process.exitCode = exitCode;
}

function decodeHtml(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function toEpochMs(val) {
  if (val == null || val === '') return null;
  if (typeof val === 'number' && Number.isFinite(val)) {
    return val > 1e12 ? val : val * 1000;
  }
  const parsed = Date.parse(String(val));
  return Number.isNaN(parsed) ? null : parsed;
}

function matchedKeywordsFor(job, positive, fallbackKw = '') {
  const hay = `${job.title || ''} ${job.company || ''} ${job.location || ''} ${job.description || ''}`.toLowerCase();
  const hits = [];
  for (const kw of positive) {
    const clean = String(kw || '').trim();
    if (!clean) continue;
    if (hay.includes(clean.toLowerCase()) && !hits.includes(clean)) {
      hits.push(clean);
    }
  }
  // If a keyword-scoped portal returned the job directly for `fallbackKw`, keep that match label
  if (hits.length === 0 && fallbackKw) {
    hits.push(fallbackKw);
  }
  return hits;
}

function isExcluded(job, negative) {
  const hay = `${job.title || ''} ${job.company || ''}`.toLowerCase();
  return negative.some((neg) => neg && hay.includes(neg.toLowerCase()));
}

async function fetchLinkedInGuest(entry, keyword) {
  const location = String(entry.searchLocation || 'Indonesia').trim();
  const url =
    `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search` +
    `?keywords=${encodeURIComponent(keyword)}&location=${encodeURIComponent(location)}&f_TPR=r604800`;

  const res = await fetch(url, {
    headers: {
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'accept-language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
    },
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 429) {
    const err = new Error('Rate limit (HTTP 429) — buka tautan LinkedIn langsung.');
    err.code = 'rate_limited';
    throw err;
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const html = await res.text();
  const cards = html.split(/<li>\s*<div[^>]*base-card/i).slice(1);
  const jobs = [];
  for (const card of cards) {
    const linkMatch = card.match(/href="(https:\/\/[^"]*linkedin\.com\/jobs\/view\/[^"?#]+)/i);
    const titleMatch = card.match(/class="[^"]*base-search-card__title[^"]*"[^>]*>([\s\S]*?)<\/h3>/i);
    const compMatch = card.match(/class="[^"]*base-search-card__subtitle[^"]*"[^>]*>([\s\S]*?)<\/h4>/i);
    const locMatch = card.match(/class="[^"]*job-search-card__location[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
    const timeMatch = card.match(/<time[^>]*datetime="([^"]+)"/i);
    const title = decodeHtml(titleMatch?.[1] || '');
    const jobUrl = linkMatch?.[1] || '';
    if (!title || !jobUrl) continue;
    jobs.push({
      title,
      url: jobUrl,
      company: decodeHtml(compMatch?.[1] || ''),
      location: decodeHtml(locMatch?.[1] || ''),
      postedAt: toEpochMs(timeMatch?.[1] || null),
    });
  }
  return jobs;
}

function normalizeErrorMessage(providerId, msg) {
  const s = String(msg || '');
  if (providerId === 'glints' && /403|firewall/i.test(s)) {
    return 'Diblokir firewall (HTTP 403) — gunakan tombol Glints ↗.';
  }
  return s.slice(0, 180);
}

async function cmdDoctor() {
  const providers = await loadProviders(PROVIDERS_DIR);
  outJson({
    ok: true,
    nodeVersion: process.version,
    providerCount: providers.size,
    availableSources: [
      'dealls',
      'lokerid',
      'kalibrr',
      'techinasia',
      'linkedin',
      'glints',
      'jobicy',
      'arbeitnow',
      'remoteok',
      'remotive',
      'himalayas',
    ].filter((id) => id === 'linkedin' || providers.has(id)),
  });
}

async function cmdScan(args) {
  const cfgPath = argVal(args, '--config');
  if (!cfgPath || !existsSync(cfgPath)) {
    outJson({ ok: false, error: 'Scan config JSON file not found' }, 1);
    return;
  }
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf-8'));
  const portals = Array.isArray(cfg.portals) ? cfg.portals : [];
  const positive = (Array.isArray(cfg.positiveKeywords) ? cfg.positiveKeywords : [])
    .map((s) => String(s).trim())
    .filter(Boolean)
    .slice(0, 8);
  const negative = (Array.isArray(cfg.negativeKeywords) ? cfg.negativeKeywords : [])
    .map((s) => String(s).trim())
    .filter(Boolean);
  const limitPerPortal = Number(cfg.limitPerPortal || 30);

  const providers = await loadProviders(PROVIDERS_DIR);
  const ctx = makeHttpCtx();
  const jobByUrl = new Map();
  const sourceSummary = [];

  const upsertJob = (normUrl, jobObj, hits) => {
    const existing = jobByUrl.get(normUrl);
    if (existing) {
      const merged = new Set([...(existing.matchedKeywords || []), ...hits]);
      existing.matchedKeywords = [...merged];
      if (!existing.postedAt && jobObj.postedAt) existing.postedAt = jobObj.postedAt;
      if (!existing.salary && jobObj.salary) existing.salary = jobObj.salary;
      return false;
    }
    jobByUrl.set(normUrl, { ...jobObj, matchedKeywords: hits });
    return true;
  };

  for (const entry of portals) {
    if (!entry || entry.enabled === false) continue;
    const providerId = entry.provider || 'unknown';
    const sourceName = entry.name || providerId;
    const entryKw = String(entry.searchKeywords || '').trim();
    const queryList = positive.length > 0 ? positive : (entryKw ? [entryKw] : ['']);

    if (providerId === 'linkedin') {
      let fetched = 0;
      let kept = 0;
      let status = 'ok';
      let message = '';
      // Keep LinkedIn polite: max 2 queries per scan to reduce 429 rate-limits
      const liQueries = queryList.slice(0, 2);
      for (let i = 0; i < liQueries.length; i += 1) {
        const kw = liQueries[i];
        try {
          if (i > 0) await new Promise((r) => setTimeout(r, 900));
          const list = await fetchLinkedInGuest(entry, kw);
          fetched += list.length;
          for (const j of list) {
            if (isExcluded(j, negative)) continue;
            const hits = matchedKeywordsFor(j, positive, kw);
            const norm = ctx.normalizePostingUrl(j.url) || j.url;
            if (upsertJob(norm, {
              title: j.title,
              company: j.company,
              location: j.location,
              url: j.url,
              provider: 'linkedin',
              portalId: entry.id || 'linkedin',
              portalName: sourceName,
              workplaceType: '',
              salary: '',
              postedAt: j.postedAt,
            }, hits)) {
              kept += 1;
              if (kept >= limitPerPortal) break;
            }
          }
        } catch (err) {
          if (kept === 0) {
            status = err?.code === 'rate_limited' ? 'rate_limited' : 'error';
            message = err?.message || String(err);
          }
          if (err?.code === 'rate_limited') break;
        }
      }
      sourceSummary.push({ id: entry.id || 'linkedin', name: sourceName, provider: 'linkedin', fetched, kept, status, message });
      continue;
    }

    const resolved = resolveProvider(entry, providers, { skipIds: ['local-parser'] });
    if (!resolved || resolved.error) {
      sourceSummary.push({ id: entry.id || providerId, name: sourceName, provider: providerId, fetched: 0, kept: 0, status: 'error', message: resolved?.error || 'Provider tidak ditemukan' });
      continue;
    }

    const provider = resolved.provider;
    const isKwAware = KEYWORD_AWARE_PROVIDERS.has(provider.id);
    const perPortalQueries = isKwAware ? queryList : [''];
    let fetched = 0;
    let kept = 0;
    let lastError = null;

    for (const kw of perPortalQueries) {
      if (kept >= limitPerPortal) break;
      const runEntry = isKwAware ? { ...entry, searchKeywords: kw } : entry;
      try {
        const rawJobs = await Promise.race([
          provider.fetch(runEntry, ctx),
          new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout (20s)')), 20000)),
        ]);
        const list = Array.isArray(rawJobs) ? rawJobs : [];
        fetched += list.length;
        for (const j of list) {
          if (!j || !j.url || !j.title) continue;
          if (isExcluded(j, negative)) continue;
          const hits = matchedKeywordsFor(j, positive, isKwAware ? kw : '');
          if (positive.length > 0 && hits.length === 0) continue;
          const norm = ctx.normalizePostingUrl(j.url) || j.url;
          const postedMs = toEpochMs(j.postedAt ?? j.publishedAt ?? j.createdAt);
          if (upsertJob(norm, {
            title: String(j.title).trim(),
            company: String(j.company || sourceName).trim(),
            location: String(j.location || '').trim(),
            url: String(j.url).trim(),
            provider: provider.id,
            portalId: entry.id || provider.id,
            portalName: sourceName,
            workplaceType: j.workplaceType || j.workplace_type || '',
            salary: j.salary || '',
            postedAt: postedMs,
          }, hits)) {
            kept += 1;
            if (kept >= limitPerPortal) break;
          }
        }
      } catch (err) {
        lastError = normalizeErrorMessage(provider.id, err?.message || String(err));
        // Stop immediately on WAF/403 block instead of retrying every keyword
        if (/403|firewall|forbidden/i.test(lastError)) break;
      }
    }

    sourceSummary.push({
      id: entry.id || provider.id,
      name: sourceName,
      provider: provider.id,
      fetched,
      kept,
      status: kept > 0 || !lastError ? 'ok' : 'error',
      message: kept > 0 ? '' : (lastError || ''),
    });
  }

  const jobs = [...jobByUrl.values()];
  jobs.sort((a, b) => {
    const ta = a.postedAt || 0;
    const tb = b.postedAt || 0;
    if (tb !== ta) return tb - ta;
    return (b.matchedKeywords?.length || 0) - (a.matchedKeywords?.length || 0);
  });

  outJson({ ok: true, jobs, sourceSummary });
}

async function main() {
  const [, , cmd, ...rest] = process.argv;
  if (cmd === 'doctor') return cmdDoctor();
  if (cmd === 'scan') return cmdScan(rest);
  outJson({ ok: false, error: `Unknown command: ${cmd || '(none)'}` }, 1);
}

main().catch((err) => {
  outJson({ ok: false, error: err?.message || String(err) }, 1);
});
