// @ts-check
/**
 * Dealls (dealls.com) provider — public, no-auth JSON job search API.
 * Endpoint: https://api.sejutacita.id/v1/explore-job/job
 */

const DEFAULT_API = 'https://api.sejutacita.id/v1/explore-job/job';
const SITE_ORIGIN = 'https://dealls.com';

function toEpochMs(val) {
  if (!val) return undefined;
  const ms = Date.parse(String(val));
  return Number.isNaN(ms) ? undefined : ms;
}

function formatIdrSalary(range) {
  if (!range || typeof range !== 'object') return '';
  const fmt = (n) => {
    const num = Number(n);
    if (!Number.isFinite(num) || num <= 0) return '';
    if (num >= 1_000_000) {
      const jt = num / 1_000_000;
      return `Rp ${Number.isInteger(jt) ? jt : jt.toFixed(1)} jt`;
    }
    return `Rp ${Math.round(num).toLocaleString('id-ID')}`;
  };
  const s = fmt(range.start);
  const e = fmt(range.end);
  if (s && e) return `${s} – ${e}`;
  return s || e || '';
}

function formatWorkplace(wt) {
  const map = {
    remote: 'Remote',
    hybrid: 'Hybrid',
    onSite: 'On-site',
    onsite: 'On-site',
  };
  return map[String(wt || '')] || '';
}

export default {
  id: 'dealls',
  name: 'Dealls',
  async fetch(entry) {
    const keyword = String(entry?.searchKeywords || '').trim();
    const limit = Math.min(Math.max(Number(entry?.pageSize) || 25, 5), 50);
    const params = new URLSearchParams({
      page: '1',
      sortParam: 'mostRelevant',
      sortBy: 'asc',
      published: 'true',
      limit: String(limit),
    });
    if (keyword) params.set('search', keyword);

    const res = await fetch(`${DEFAULT_API}?${params.toString()}`, {
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        accept: 'application/json',
      },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      throw new Error(`dealls: HTTP ${res.status}`);
    }
    const payload = await res.json();
    const docs = payload?.data?.docs;
    if (!Array.isArray(docs)) return [];

    const jobs = [];
    for (const d of docs) {
      if (!d || typeof d !== 'object') continue;
      const title = String(d.role || '').trim();
      const jobSlug = String(d.slug || '').trim();
      const companyName = String(d.company?.name || '').trim();
      const companySlug = String(d.company?.slug || '').trim();
      if (!title || !jobSlug) continue;

      const url = companySlug
        ? `${SITE_ORIGIN}/loker/${encodeURIComponent(jobSlug)}~${encodeURIComponent(companySlug)}`
        : `${SITE_ORIGIN}/loker/${encodeURIComponent(jobSlug)}`;
      const city = String(d.city?.name || '').trim();
      const country = String(d.country?.name || '').trim();
      const location = [city, country].filter(Boolean).join(', ');
      const skills = Array.isArray(d.skills)
        ? d.skills.map((s) => (typeof s === 'string' ? s : s?.name || '')).filter(Boolean).join(', ')
        : '';

      jobs.push({
        title,
        company: companyName || 'Dealls',
        location: location || 'Indonesia',
        url,
        workplaceType: formatWorkplace(d.workplaceType),
        salary: formatIdrSalary(d.salaryRange),
        postedAt: toEpochMs(d.publishedAt || d.updatedAt || d.createdAt),
        description: skills,
      });
    }
    return jobs;
  },
};
