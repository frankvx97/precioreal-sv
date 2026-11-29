// Cross-store search: find the same product in other Salvadoran stores and in US stores.
import type { MarketMatch } from '../../shared/types';
import { sortMatches } from './base';
import { displayBrand, seriesOf, sizeOf } from './match';
import { bestbuy } from './providers/bestbuy';
import { officedepot } from './providers/officedepot';
import { omnisport } from './providers/omnisport';
import { prado } from './providers/prado';
import { pricesmart } from './providers/pricesmart';
import { curacao, tropigas } from './providers/unicomer';
import { siman, walmartSv } from './providers/vtex';
import { walmartUs } from './providers/walmartus';
import type { SearchProvider, SearchQuery } from './types';

export type { Candidate, SearchProvider, SearchQuery } from './types';
export { parseQuery, scoreMatch } from './match';

export const SV_PROVIDERS: SearchProvider[] = [siman, curacao, tropigas, omnisport, prado, walmartSv, pricesmart, officedepot];
export const US_PROVIDERS: SearchProvider[] = [bestbuy, walmartUs];

/** US search links for manual comparison (always available, even when automated US search is blocked). */
export function usSearchLinks(q: SearchQuery): { store: string; name: string; url: string }[] {
  const brand = displayBrand(q.brand);
  const size = sizeOf(q.name, q.model);
  const ser = seriesOf(q.model);
  // The SV model code rarely exists in the US; brand + size + series ("Hisense 100 U7") finds the US sibling.
  const term =
    (brand && size && ser ? `${brand} ${size} ${ser.series}` : null) ??
    ([brand, q.model].filter(Boolean).join(' ') || q.name);
  const e = encodeURIComponent(term);
  return [
    { store: 'amazon', name: 'Amazon', url: `https://www.amazon.com/s?k=${e}` },
    { store: 'bestbuy', name: 'Best Buy', url: `https://www.bestbuy.com/site/searchpage.jsp?st=${e}&intl=nosplash` },
    { store: 'walmart-us', name: 'Walmart.com', url: `https://www.walmart.com/search?q=${e}` },
    { store: 'google', name: 'Google Shopping', url: `https://www.google.com/search?tbm=shop&gl=us&hl=en&q=${e}` },
  ];
}

export interface SearchAllOptions {
  countries?: ('SV' | 'US')[];
  /** Called as each provider finishes (done counts finished providers, including failed ones). */
  onProgress?: (doneCount: number, total: number, providerName: string) => void;
  /** Max providers running at once (default 4). */
  concurrency?: number;
  /** Override the provider list (tests). */
  providers?: SearchProvider[];
}

export async function searchAll(
  q: SearchQuery,
  opts: SearchAllOptions = {},
): Promise<{ sv: MarketMatch[]; us: MarketMatch[]; errors: { store: string; error: string }[] }> {
  const countries = opts.countries ?? ['SV', 'US'];
  const list = (opts.providers ?? [...SV_PROVIDERS, ...US_PROVIDERS]).filter(
    (p) => countries.includes(p.country) && p.id !== q.excludeStore,
  );
  const sv: MarketMatch[] = [];
  const us: MarketMatch[] = [];
  const errors: { store: string; error: string }[] = [];
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < list.length) {
      const p = list[next++];
      let r: { matches: MarketMatch[]; error?: string };
      try {
        r = await p.search(q);
      } catch (e) {
        r = { matches: [], error: (e as Error)?.message || 'Error' };
      }
      (p.country === 'SV' ? sv : us).push(...r.matches);
      if (r.error && !r.matches.length) errors.push({ store: p.name, error: r.error });
      done++;
      try {
        opts.onProgress?.(done, list.length, p.name);
      } catch {}
    }
  };
  const n = Math.max(1, Math.min(opts.concurrency ?? 4, list.length));
  await Promise.all(Array.from({ length: n }, worker));
  return { sv: sortMatches(sv), us: sortMatches(us), errors };
}
