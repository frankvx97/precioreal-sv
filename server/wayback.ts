import { fetchText } from './http';

const CDX = 'https://web.archive.org/cdx/search/cdx';

/** Strip tracking params; Wayback stores pages under their canonical-ish URL. */
export function canonicalForArchive(url: string): string {
  const u = new URL(url);
  for (const k of [...u.searchParams.keys()]) {
    if (/^(utm_|gclid|fbclid|srsltid|_gl|gad_|mc_)/i.test(k)) u.searchParams.delete(k);
  }
  u.hash = '';
  return u.toString();
}

/**
 * Returns Wayback timestamps (YYYYMMDDhhmmss) to sample, newest first: at most one per ~week over the
 * last `months` months, capped at `max`.
 */
export async function listSnapshots(url: string, months = 24, max = 40): Promise<{ ts: string; original: string }[]> {
  const from = new Date();
  from.setMonth(from.getMonth() - months);
  const fromStr = from.toISOString().slice(0, 10).replace(/-/g, '');
  const target = canonicalForArchive(url);
  const variants = new Set([target]);
  const noQuery = target.split('?')[0];
  variants.add(noQuery);
  variants.add(noQuery.endsWith('/') ? noQuery.slice(0, -1) : noQuery + '/');

  const rows: { ts: string; original: string }[] = [];
  for (const v of variants) {
    const q = new URLSearchParams({
      url: v.replace(/^https?:\/\//, ''),
      output: 'json',
      from: fromStr,
      filter: 'statuscode:200',
      fl: 'timestamp,original,mimetype',
      collapse: 'timestamp:8',
      limit: '2000',
    });
    try {
      const { text } = await fetchText(`${CDX}?${q}`, { timeoutMs: 20_000, retries: 1, headers: { Accept: 'application/json' } });
      if (!text.trim()) continue;
      const json = JSON.parse(text) as string[][];
      for (const r of json.slice(1)) if (!r[2] || r[2].includes('html')) rows.push({ ts: r[0], original: r[1] });
    } catch (e) {
      console.warn('CDX failed for', v, (e as Error).message);
    }
    if (rows.length) break;
  }
  rows.sort((a, b) => b.ts.localeCompare(a.ts));
  // Keep at most one snapshot per 7 days.
  const picked: typeof rows = [];
  let lastDay = Infinity;
  for (const r of rows) {
    const day = Date.parse(`${r.ts.slice(0, 4)}-${r.ts.slice(4, 6)}-${r.ts.slice(6, 8)}`) / 86_400_000;
    if (lastDay - day >= 7) {
      picked.push(r);
      lastDay = day;
    }
    if (picked.length >= max) break;
  }
  return picked;
}

export function snapshotUrl(ts: string, original: string): string {
  // id_ returns the original bytes without the Wayback toolbar / URL rewriting.
  return `https://web.archive.org/web/${ts}id_/${original}`;
}

export function tsToIso(ts: string): string {
  return `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}T${ts.slice(8, 10) || '12'}:${ts.slice(10, 12) || '00'}:00.000Z`;
}

export async function fetchSnapshot(ts: string, original: string): Promise<string> {
  const { text } = await fetchText(snapshotUrl(ts, original), { timeoutMs: 20_000, retries: 1 });
  return text;
}
