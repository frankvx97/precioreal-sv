// Office Depot SV: SAP Commerce (Hybris) OCC REST API.
import { parsePrice } from '../../extract';
import { fetchJson } from '../../http';
import { defineProvider, HONEST_UA } from '../base';
import type { Candidate } from '../types';

const ORIGIN = 'https://www.officedepot.com.sv';

export function parseOfficeDepotSearch(data: any): Candidate[] {
  const out: Candidate[] = [];
  for (const p of data?.products ?? []) {
    if (!p?.name || !p.url) continue;
    const price = parsePrice(p.price?.value);
    const status = String(p.stock?.stockLevelStatus ?? '');
    const img = p.images?.find((i: any) => i.format === 'product')?.url ?? p.images?.[0]?.url;
    out.push({
      title: String(p.name).replace(/\s+/g, ' ').trim(),
      url: `${ORIGIN}/officedepotSV/en${p.url}`,
      price,
      regularPrice: null,
      inStock: status ? status !== 'outOfStock' : null,
      image: img ? ORIGIN + img : undefined,
      sku: p.code,
    });
  }
  return out;
}

export const officedepot = defineProvider({
  id: 'officedepot',
  name: 'Office Depot',
  country: 'SV',
  async fetch(term, d) {
    const url = `${ORIGIN}/occ/v2/officedepotSV/products/search?query=${encodeURIComponent(term)}&fields=FULL&pageSize=12&curr=USD`;
    const data = await fetchJson(url, { timeoutMs: d.ms(), retries: 0, headers: { 'User-Agent': HONEST_UA } });
    return parseOfficeDepotSearch(data);
  },
});
