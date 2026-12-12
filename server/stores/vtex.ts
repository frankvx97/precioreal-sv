import type { Extracted } from '../extract';
import { parsePrice } from '../extract';
import { fetchJson } from '../http';
import { vtexSignals } from '../signals';

/** Storefront host → VTEX account API host + sales channel. */
export const VTEX_ACCOUNT_HOSTS: Record<string, { origin: string; sc: number }> = {
  'sv.siman.com': { origin: 'https://siman.vtexcommercestable.com.br', sc: 1 },
};

/** VTEX product URLs look like https://host/<linkText>/p */
export function vtexSlug(url: string): string | null {
  const m = new URL(url).pathname.match(/\/([^/]+)\/p\/?$/);
  return m ? decodeURIComponent(m[1]) : null;
}

export function parseVtexProduct(p: any): Extracted {
  let best: { price: number; list: number | null; qty: number; avail: boolean } | null = null;
  let image: string | undefined;
  const images: string[] = [];
  let sku: string | undefined;
  for (const it of p.items ?? []) {
    image ??= it.images?.[0]?.imageUrl;
    if (!images.length) for (const im of it.images ?? []) if (im?.imageUrl) images.push(im.imageUrl);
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
    images: images.length ? images.slice(0, 12) : undefined,
    sku: p.productReference || sku,
    currency: 'USD',
    via: 'vtex-api',
    signals: vtexSignals(p),
  };
}

export async function scrapeVtex(url: string): Promise<Extracted | null> {
  const slug = vtexSlug(url);
  if (!slug) return null;
  const host = new URL(url).hostname;
  const path = `/api/catalog_system/pub/products/search/${encodeURIComponent(slug)}/p`;
  const tries = [`${new URL(url).origin}${path}`];
  // Some storefronts (sv.siman.com) sit behind Incapsula, which blocks server clients; the VTEX account host doesn't.
  const acct = VTEX_ACCOUNT_HOSTS[host];
  if (acct) tries.push(`${acct.origin}${path}?sc=${acct.sc}`);
  let lastErr: unknown = null;
  for (const u of tries) {
    try {
      const data = await fetchJson<any[]>(u, { timeoutMs: 12_000, retries: 0 });
      if (!Array.isArray(data) || !data.length) continue;
      return parseVtexProduct(data[0]);
    } catch (e) {
      lastErr = e;
    }
  }
  if (lastErr) throw lastErr;
  return null;
}
