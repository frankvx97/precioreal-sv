import type { MarketScan, Product } from '../shared/types';
import { parseQuery, searchAll } from './search';
import { normalizeUrl } from './stores';

/** Searches other SV stores and US stores for the same product (by model code / SKU / name). */
export async function runMarketScan(
  p: Product,
  onProgress?: (done: number, total: number, storeName: string) => void | Promise<void>,
): Promise<MarketScan> {
  const main = p.listings[0];
  const title = [main?.title, p.name].filter(Boolean).sort((a, b) => b!.length - a!.length)[0] ?? p.name;
  const q = parseQuery(title!, main?.sku ?? null);
  const tracked = new Set(p.listings.map((l) => normalizeUrl(l.url)));
  const trackedStores = new Set(p.listings.map((l) => l.store));
  const res = await searchAll(
    { ...q, excludeUrl: main?.url, excludeStore: main?.store, price: p.summary?.bestPrice ?? main?.currentPrice ?? null },
    { onProgress: (d, t, n) => void onProgress?.(d, t, n) },
  );
  const keep = (m: { url: string; store: string; country: string }) =>
    !tracked.has(normalizeUrl(m.url)) && !(m.country === 'SV' && trackedStores.has(m.store));
  return {
    query: { model: q.model, sku: q.sku, name: q.name, brand: q.brand },
    scannedAt: new Date().toISOString(),
    sv: res.sv.filter(keep),
    us: res.us.filter(keep),
    errors: res.errors,
  };
}
