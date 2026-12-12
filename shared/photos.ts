import type { MarketScan, Product } from './types';

/** Same photo with different query strings (sizes, cache busters) counts once. */
const photoKey = (u: string) => u.replace(/[?#].*$/, '');

function unique(urls: (string | undefined)[], max = 24): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const u of urls) {
    if (!u || !/^https?:\/\//i.test(u)) continue;
    const k = photoKey(u);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(u);
    if (out.length >= max) break;
  }
  return out;
}

/** Every distinct photo the product's own stores list, the list thumbnail first. */
export const storePhotos = (p: Pick<Product, 'image' | 'listings'>): string[] =>
  unique([p.image, ...p.listings.flatMap((l) => [l.image, ...(l.images ?? [])])]);

/**
 * Photos of the same model from other stores (the "En otras tiendas" search). Only matches by SKU or model
 * number, or very confident name matches: a photo of a different product would be worse than a badly cropped one.
 */
export function modelPhotos(p: Pick<Product, 'image' | 'listings'>, scan: MarketScan | null | undefined): string[] {
  if (!scan) return [];
  const own = new Set(storePhotos(p).map(photoKey));
  const matches = [...scan.sv, ...scan.us]
    .filter((m) => m.image && (m.matchedBy !== 'name' || m.score >= 0.85))
    .sort((a, b) => b.score - a.score);
  return unique(matches.map((m) => m.image)).filter((u) => !own.has(photoKey(u))).slice(0, 12);
}

/** A header photo must come from one of these, so a product page never shows an arbitrary URL. */
export function isKnownPhoto(p: Pick<Product, 'image' | 'listings'>, scan: MarketScan | null | undefined, url: string): boolean {
  const k = photoKey(url);
  return [...storePhotos(p), ...modelPhotos(p, scan)].some((u) => u === url || photoKey(u) === k);
}
