import { modelCodes } from '../shared/model';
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
 * Tokens that identify the product inside the store's URLs even if the slug changed: the store's numeric id and
 * model codes. Only tokens that appear in the current URL are kept, so we know the store puts them in its URLs.
 */
export function archiveTokens(url: string, title?: string | null, sku?: string | null): string[] {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return [];
  }
  const hay = (u.pathname + u.search).toLowerCase();
  const cands = new Set<string>();
  const id = u.pathname.match(/(\d{6,})(?:\/p)?\/?$/)?.[1] ?? u.pathname.match(/\/p\/(\d{5,})/)?.[1] ?? u.searchParams.get('productId');
  if (id) cands.add(id.toLowerCase());
  if (sku && /^[a-z0-9-]{6,}$/i.test(sku)) cands.add(sku.toLowerCase());
  for (const m of modelCodes(title)) cands.add(m);
  return [...cands].filter((t) => hay.includes(t)).slice(0, 4);
}

/** Where a store keeps its product pages, for prefix queries. */
export function archivePrefix(url: string): string {
  const u = new URL(url);
  const host = u.hostname.toLowerCase();
  if (host.endsWith('omnisport.com')) return `${host}/productos/`;
  if (host.endsWith('lacuracaonline.com')) return `${host}/${u.pathname.split('/')[1] || 'elsalvador'}/`;
  return `${host}/`;
}

type Row = { ts: string; original: string };

async function cdx(params: [string, string][], timeoutMs: number, retries: number): Promise<string[][]> {
  const q = new URLSearchParams(params);
  const { text } = await fetchText(`${CDX}?${q}`, { timeoutMs, retries, headers: { Accept: 'application/json' } });
  if (!text.trim()) return [];
  // When overloaded the archive answers 200 with an HTML "Temporarily Offline" page.
  if (!/^\s*\[/.test(text)) throw new Error('respuesta inválida del índice');
  const json = JSON.parse(text) as string[][];
  return Array.isArray(json) ? json.slice(1) : [];
}

const toRows = (rs: string[][]): Row[] => rs.filter((r) => !r[2] || r[2].includes('html')).map((r) => ({ ts: r[0], original: r[1] }));

/** Exact-URL lookup (a few spelling variants). Throws if the index never answered. */
async function exactSnapshots(url: string, fromStr: string): Promise<Row[]> {
  const target = canonicalForArchive(url);
  const noQuery = target.split('?')[0];
  const variants = new Set([target, noQuery, noQuery.endsWith('/') ? noQuery.slice(0, -1) : noQuery + '/']);
  let anyOk = false;
  let lastErr: Error | null = null;
  for (const v of variants) {
    try {
      // The CDX server is often slow or answers 502/503/504; retry a few times before giving up.
      const rows = toRows(
        await cdx(
          [
            ['url', v.replace(/^https?:\/\//, '')],
            ['output', 'json'],
            ['from', fromStr],
            ['filter', 'statuscode:200'],
            ['fl', 'timestamp,original,mimetype'],
            ['collapse', 'timestamp:8'],
            ['limit', '2000'],
          ],
          25_000,
          2,
        ),
      );
      anyOk = true;
      if (rows.length) return rows;
    } catch (e) {
      lastErr = e as Error;
      console.warn('CDX failed for', v, lastErr.message);
    }
  }
  if (!anyOk && lastErr) throw new Error(`Internet Archive no respondió: ${lastErr.message}`);
  return [];
}

/**
 * Captures of any URL under the store's product prefix whose key contains one of `tokens` (SKU / model code).
 * Finds the product when its slug changed or it was archived under another URL. Uses the paged index when the
 * one-shot query times out (big stores like Siman).
 */
export async function tokenSnapshots(url: string, tokens: string[], fromStr: string, onStatus?: (msg: string) => void): Promise<Row[]> {
  if (!tokens.length) return [];
  const base: [string, string][] = [
    ['url', archivePrefix(url)],
    ['matchType', 'prefix'],
    ['from', fromStr],
    ['filter', 'statuscode:200'],
    ['filter', `urlkey:.*(${tokens.join('|')}).*`],
    // Search / listing pages also contain the code but show other products' prices.
    ['filter', '!urlkey:.*(search|busqueda|buscar|categor|[?&](q|query|ft|site_search_keyword)=).*'],
  ];
  const fields: [string, string][] = [
    ['output', 'json'],
    ['fl', 'timestamp,original,mimetype'],
  ];
  // Small prefixes answer a one-shot query; big ones (Siman: 14 index pages) time out, so go page by page.
  let pages = 0;
  try {
    const { text } = await fetchText(`${CDX}?${new URLSearchParams([...base, ['showNumPages', 'true']])}`, { timeoutMs: 30_000, retries: 2 });
    pages = Math.min(Number(text.trim()) || 0, 40);
  } catch (e) {
    console.warn('CDX showNumPages failed', (e as Error).message);
  }
  if (pages <= 2) {
    try {
      return toRows(await cdx([...base, ...fields, ['limit', '1000']], 45_000, 1));
    } catch (e) {
      if (!pages) throw e;
      console.warn('CDX token query failed, trying pages', (e as Error).message);
    }
  }
  const rows: Row[] = [];
  let next = 0;
  let done = 0;
  let failed = 0;
  const worker = async () => {
    while (next < pages) {
      const page = next++;
      try {
        rows.push(...toRows(await cdx([...base, ...fields, ['page', String(page)]], 60_000, 2)));
      } catch {
        failed++;
      }
      onStatus?.(`Revisando índice del archivo (${++done}/${pages})`);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  if (failed === pages) throw new Error('Internet Archive no respondió');
  return rows;
}

/**
 * Returns Wayback timestamps (YYYYMMDDhhmmss) to sample, newest first: at most one per ~week over the
 * last `months` months, capped at `max`. Combines the exact URL with captures found by SKU / model code.
 */
export async function listSnapshots(
  url: string,
  opts: { months?: number; max?: number; tokens?: string[]; onStatus?: (msg: string) => void } = {},
): Promise<Row[]> {
  const { months = 24, max = 40, tokens = [], onStatus } = opts;
  const from = new Date();
  from.setMonth(from.getMonth() - months);
  const fromStr = from.toISOString().slice(0, 10).replace(/-/g, '');

  onStatus?.('Buscando la página en Internet Archive');
  let exactErr: Error | null = null;
  let rows: Row[] = [];
  try {
    rows = await exactSnapshots(url, fromStr);
  } catch (e) {
    exactErr = e as Error;
  }
  if (tokens.length) {
    onStatus?.(`Buscando capturas por código (${tokens.join(', ')})`);
    try {
      rows.push(...(await tokenSnapshots(url, tokens, fromStr, onStatus)));
    } catch (e) {
      console.warn('token lookup failed', (e as Error).message);
      // Nothing found and part of the lookup failed: we can't claim there are no captures.
      if (exactErr || !rows.length) throw exactErr ?? new Error(`Internet Archive no respondió: ${(e as Error).message}`);
    }
  } else if (exactErr) throw exactErr;

  rows.sort((a, b) => b.ts.localeCompare(a.ts));
  // Keep at most one snapshot per 7 days.
  const picked: Row[] = [];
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
