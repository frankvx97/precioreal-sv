// Siman + Walmart SV: VTEX Intelligent Search (same product shape as the catalog API).
import { fetchJson } from '../../http';
import { parseVtexProduct } from '../../stores/vtex';
import { defineProvider } from '../base';
import type { Candidate } from '../types';

/** Parse a VTEX intelligent-search (or catalog search array) response. Unavailable products (price 0) are kept with price null. */
export function parseVtexSearch(data: any, storeOrigin: string): Candidate[] {
  const products: any[] = Array.isArray(data) ? data : (data?.products ?? []);
  const out: Candidate[] = [];
  for (const p of products) {
    const x = parseVtexProduct(p);
    const link: string | undefined = p.link ?? (p.linkText ? `/${p.linkText}/p` : undefined);
    if (!x.title || !link) continue;
    let path = link;
    try {
      path = new URL(link, storeOrigin).pathname;
    } catch {}
    out.push({
      title: x.title,
      url: storeOrigin + path,
      price: x.price ?? null,
      regularPrice: x.regularPrice ?? null,
      inStock: x.price == null ? false : x.inStock,
      image: x.image,
      sku: p.productReference || x.sku,
    });
  }
  return out;
}

function vtexProvider(id: string, name: string, apiOrigin: string, storeOrigin: string) {
  return defineProvider({
    id,
    name,
    country: 'SV',
    async fetch(term, d) {
      const url = `${apiOrigin}/api/io/_v/api/intelligent-search/product_search/?query=${encodeURIComponent(term)}&locale=es-SV&count=24&page=1`;
      const data = await fetchJson(url, { timeoutMs: d.ms(), retries: 0 });
      return parseVtexSearch(data, storeOrigin);
    },
  });
}

// sv.siman.com is behind Incapsula; the VTEX account host answers the same API (default binding = El Salvador).
export const siman = vtexProvider('siman', 'Siman', 'https://siman.vtexcommercestable.com.br', 'https://sv.siman.com');
export const walmartSv = vtexProvider('walmart', 'Walmart', 'https://www.walmart.com.sv', 'https://www.walmart.com.sv');
