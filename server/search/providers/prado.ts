// Almacenes Prado (Magento 2 + Algolia). The search page is rendered client-side from Algolia, so query the
// public search-only key published in window.algoliaConfig.
import { parsePrice } from '../../extract';
import { fetchText } from '../../http';
import { defineProvider } from '../base';
import type { Candidate } from '../types';

const APP = 'TOEUWH7LQC';
const KEY = 'Yzk3NmFjZmJmNTAxYWE1ODgzYzI1ZTMxOTM0N2NlMzViZTY3MDU3Y2Q4MTRhYjQyMmNjZWU5Y2Y3ZGJmYjVlNnRhZ0ZpbHRlcnM9';
const INDEX = 'monge_upgrade_prod_prado_sv_products';

export function parsePradoAlgolia(data: any): Candidate[] {
  const out: Candidate[] = [];
  for (const h of data?.hits ?? []) {
    if (!h?.name || !h.url) continue;
    const usd = h.price?.USD ?? {};
    const price = parsePrice(usd.default);
    const original = parsePrice(usd.default_original_formated);
    out.push({
      title: String(h.name).trim(),
      url: String(h.url),
      price,
      regularPrice: original && price && original > price ? original : null,
      inStock: h.in_stock == null ? null : !!h.in_stock,
      image: h.image_url ?? h.thumbnail_url,
      sku: h.sku != null ? String(h.sku) : undefined,
    });
  }
  return out;
}

export const prado = defineProvider({
  id: 'prado',
  name: 'Almacenes Prado',
  country: 'SV',
  async fetch(term, d) {
    const params = new URLSearchParams({ query: term, hitsPerPage: '12', attributesToHighlight: '[]', attributesToSnippet: '[]' });
    const { text } = await fetchText(`https://${APP}-dsn.algolia.net/1/indexes/${INDEX}/query`, {
      method: 'POST',
      retries: 0,
      timeoutMs: d.ms(),
      body: JSON.stringify({ params: params.toString() }),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Algolia-Application-Id': APP, 'X-Algolia-API-Key': KEY },
    });
    return parsePradoAlgolia(JSON.parse(text));
  },
});
