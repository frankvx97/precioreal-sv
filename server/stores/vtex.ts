import type { Extracted } from '../extract';
import { parsePrice } from '../extract';
import { fetchJson } from '../http';

/** VTEX product URLs look like https://host/<linkText>/p */
export function vtexSlug(url: string): string | null {
  const m = new URL(url).pathname.match(/\/([^/]+)\/p\/?$/);
  return m ? decodeURIComponent(m[1]) : null;
}

export function parseVtexProduct(p: any): Extracted {
  let best: { price: number; list: number | null; qty: number; avail: boolean } | null = null;
  let image: string | undefined;
  let sku: string | undefined;
  for (const it of p.items ?? []) {
    image ??= it.images?.[0]?.imageUrl;
    for (const s of it.sellers ?? []) {
      const o = s.commertialOffer ?? {};
      const price = parsePrice(o.Price);
      if (price == null) continue;
      const qty = Number(o.AvailableQuantity ?? 0);
      const avail = o.IsAvailable !== false && qty > 0;
      const list = parsePrice(o.ListPrice);
      const cand = { price, list, qty, avail };
      if (!best || (avail && !best.avail) || (avail === best.avail && price < best.price)) {
        best = cand;
        sku = it.itemId;
      }
    }
  }
  return {
    title: p.productName?.trim(),
    price: best?.price ?? null,
    regularPrice: best?.list && best.list > best.price ? best.list : null,
    inStock: best ? best.avail : false,
    image,
    sku: p.productReference || sku,
    currency: 'USD',
    via: 'vtex-api',
  };
}

export async function scrapeVtex(url: string): Promise<Extracted | null> {
  const slug = vtexSlug(url);
  if (!slug) return null;
  const origin = new URL(url).origin;
  const data = await fetchJson<any[]>(`${origin}/api/catalog_system/pub/products/search/${encodeURIComponent(slug)}/p`, {
    timeoutMs: 12_000,
  });
  if (!Array.isArray(data) || !data.length) return null;
  return parseVtexProduct(data[0]);
}
