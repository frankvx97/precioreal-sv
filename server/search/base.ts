import type { MarketMatch } from '../../shared/types';
import { scoreMatch, searchTerms } from './match';
import type { Candidate, SearchProvider, SearchQuery } from './types';

export const HONEST_UA = 'Mozilla/5.0 (compatible; PrecioRealSV/1.0; personal price tracker)';
export const STORE_TIMEOUT_MS = 12_000;
export const MIN_SCORE = 0.5;
export const MAX_PER_STORE = 5;

/** Tracks the time left for one store so a fallback query can't blow the per-store budget. */
export class Deadline {
  readonly at: number;
  constructor(ms: number) {
    this.at = Date.now() + ms;
  }
  left(): number {
    return Math.max(0, this.at - Date.now());
  }
  /** Timeout to give the next request (at most `cap`). Throws when there's no time left. */
  ms(cap = 9_000): number {
    const l = this.left();
    if (l < 800) throw new Error('Tiempo agotado');
    return Math.min(cap, l);
  }
}

export function sameUrl(a?: string, b?: string): boolean {
  if (!a || !b) return false;
  const k = (u: string) => {
    try {
      const x = new URL(u);
      return (x.hostname.replace(/^www\./, '') + x.pathname.replace(/\/+$/, '')).toLowerCase();
    } catch {
      return u.toLowerCase();
    }
  };
  return k(a) === k(b);
}

/** Score, filter (≥ MIN_SCORE, not the excluded URL), dedupe by URL, sort by score then price, keep MAX_PER_STORE. */
export function rank(
  q: SearchQuery,
  cands: Candidate[],
  store: { id: string; name: string; country: 'SV' | 'US' },
  minScore = MIN_SCORE,
): MarketMatch[] {
  const seen = new Set<string>();
  const out: MarketMatch[] = [];
  for (const c of cands) {
    if (!c.title || !c.url) continue;
    if (sameUrl(c.url, q.excludeUrl)) continue;
    const key = c.url.split('?')[0].toLowerCase();
    if (seen.has(key)) continue;
    // A "match" at under 30% of the tracked price is an accessory / part ("compatible with AF101").
    if (q.price && c.price && c.price < q.price * 0.3) continue;
    const { score, matchedBy } = scoreMatch(q, c.model ? `${c.title} ${c.model}` : c.title, c.sku);
    if (score < minScore) continue;
    seen.add(key);
    out.push({
      store: store.id,
      storeName: store.name,
      country: store.country,
      title: c.title,
      url: c.url,
      price: c.price,
      regularPrice: c.regularPrice ?? null,
      inStock: c.inStock ?? null,
      image: c.image,
      sku: c.sku,
      matchedBy,
      score,
    });
  }
  return sortMatches(out).slice(0, MAX_PER_STORE);
}

export function sortMatches(m: MarketMatch[]): MarketMatch[] {
  return m.sort((a, b) => b.score - a.score || (a.price ?? Infinity) - (b.price ?? Infinity));
}

export interface ProviderDef {
  id: string;
  name: string;
  country: 'SV' | 'US';
  /** Also try the store SKU as a search term (Unicomer stores share SKUs). */
  skuSearch?: boolean;
  /** Custom term list; defaults to searchTerms(q). */
  terms?: (q: SearchQuery) => string[];
  /** Run one search; return raw candidates. May throw. */
  fetch: (term: string, d: Deadline, q: SearchQuery) => Promise<Candidate[]>;
  /** Optional: refine the final matches (e.g. read exact prices). May throw; failures are ignored. */
  enrich?: (m: MarketMatch[], d: Deadline) => Promise<MarketMatch[]>;
  timeoutMs?: number;
}

/** Builds a never-throwing provider that tries each search term until something matches. */
export function defineProvider(def: ProviderDef): SearchProvider {
  return {
    id: def.id,
    name: def.name,
    country: def.country,
    async search(q) {
      const d = new Deadline(def.timeoutMs ?? STORE_TIMEOUT_MS);
      const run = async (): Promise<{ matches: MarketMatch[]; error?: string }> => {
        const terms = def.terms ? def.terms(q) : searchTerms(q, { country: def.country, sku: def.skuSearch });
        if (!terms.length) return { matches: [] }; // nothing specific enough to search for here
        let lastErr: string | undefined;
        const all: Candidate[] = [];
        for (const term of terms) {
          if (d.left() < 1_000) break;
          try {
            const c = await def.fetch(term, d, q);
            all.push(...c);
            const ranked = rank(q, all, def);
            if (ranked.length) {
              let matches = ranked;
              if (def.enrich) matches = await def.enrich(ranked, d).catch(() => ranked);
              return { matches: sortMatches(matches) };
            }
          } catch (e) {
            lastErr = errMsg(e);
          }
        }
        return lastErr && !all.length ? { matches: [], error: lastErr } : { matches: [] };
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<{ matches: MarketMatch[]; error: string }>((resolve) => {
        timer = setTimeout(() => resolve({ matches: [], error: 'La tienda tardó demasiado en responder' }), d.left() + 500);
      });
      try {
        return await Promise.race([run().catch((e) => ({ matches: [], error: errMsg(e) })), timeout]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export function errMsg(e: unknown): string {
  const m = (e as Error)?.message || String(e);
  if ((e as Error)?.name === 'TimeoutError' || /aborted|timeout/i.test(m)) return 'La tienda tardó demasiado en responder';
  return m.slice(0, 200);
}

/** Slug for a URL path from a product title. */
export function slugify(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}
