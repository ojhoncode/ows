// @ts-check
/**
 * Loker.id (loker.id) provider — parses public search HTML & Schema.org ItemList JSON-LD.
 */

const SEARCH_URL = 'https://www.loker.id/cari-lowongan-kerja';
const SITE_ORIGIN = 'https://www.loker.id';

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

function locationFromSlug(url) {
  try {
    const clean = new URL(url).pathname.replace(/\.html$/i, '');
    const filePart = clean.split('/').pop() || '';
    const tokens = filePart.split('-').filter(Boolean);
    if (tokens.length >= 2) {
      const last = tokens[tokens.length - 1];
      const prev = tokens[tokens.length - 2];
      const twoWordCities = new Set(['jakarta', 'bandung', 'tangerang', 'bekasi', 'bogor', 'depok', 'surabaya', 'semarang', 'medan', 'makassar', 'yogyakarta', 'solo', 'balikpapan', 'batam', 'palembang', 'malang', 'denpasar']);
      if (twoWordCities.has(prev.toLowerCase())) {
        const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1);
        return `${cap(prev)} ${cap(last)}`;
      }
      return last.charAt(0).toUpperCase() + last.slice(1);
    }
  } catch {
    // ignore
  }
  return 'Indonesia';
}

export default {
  id: 'lokerid',
  name: 'Loker.id',
  async fetch(entry) {
    const keyword = String(entry?.searchKeywords || '').trim();
    const limit = Math.min(Math.max(Number(entry?.pageSize) || 25, 5), 40);
    const url = keyword
      ? `${SEARCH_URL}?q=${encodeURIComponent(keyword)}`
      : SEARCH_URL;

    const res = await fetch(url, {
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        accept: 'text/html,application/xhtml+xml',
        'accept-language': 'id-ID,id;q=0.9,en;q=0.8',
      },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      throw new Error(`lokerid: HTTP ${res.status}`);
    }
    const html = await res.text();

    // Map href -> company name from card markup when available
    const companyByUrl = new Map();
    const cardRe = /<span[^>]*class="[^"]*text-secondary-600[^"]*"[^>]*>([\s\S]*?)<\/span>\s*<a[^>]*href="([^"]+\.html)"/gi;
    let m;
    while ((m = cardRe.exec(html)) !== null) {
      const comp = decodeHtml(m[1]);
      const href = m[2].startsWith('http') ? m[2] : `${SITE_ORIGIN}${m[2]}`;
      if (comp && href) companyByUrl.set(href, comp);
    }

    const jobs = [];
    const seen = new Set();

    // Primary: Schema.org ItemList JSON-LD
    const ldMatch = html.match(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/i);
    if (ldMatch) {
      try {
        const parsed = JSON.parse(ldMatch[1]);
        const items = parsed?.mainEntity?.itemListElement;
        if (Array.isArray(items)) {
          for (const it of items) {
            const title = decodeHtml(it?.name || '');
            const jobUrl = String(it?.url || '').trim();
            if (!title || !jobUrl || seen.has(jobUrl)) continue;
            seen.add(jobUrl);
            jobs.push({
              title,
              company: companyByUrl.get(jobUrl) || 'Loker.id',
              location: locationFromSlug(jobUrl),
              url: jobUrl,
              workplaceType: '',
              salary: '',
              postedAt: undefined,
            });
            if (jobs.length >= limit) break;
          }
        }
      } catch {
        // fall through to HTML fallback
      }
    }

    // Fallback: parse anchor/h3 cards directly
    if (jobs.length === 0) {
      const linkRe = /<a[^>]*href="(\/[^"]+\/[^"]+\/[^"]+\.html)"[^>]*>\s*<h3[^>]*>([\s\S]*?)<\/h3>/gi;
      while ((m = linkRe.exec(html)) !== null) {
        const jobUrl = `${SITE_ORIGIN}${m[1]}`;
        const title = decodeHtml(m[2]);
        if (!title || seen.has(jobUrl)) continue;
        seen.add(jobUrl);
        jobs.push({
          title,
          company: companyByUrl.get(jobUrl) || 'Loker.id',
          location: locationFromSlug(jobUrl),
          url: jobUrl,
          workplaceType: '',
          salary: '',
          postedAt: undefined,
        });
        if (jobs.length >= limit) break;
      }
    }

    return jobs;
  },
};
