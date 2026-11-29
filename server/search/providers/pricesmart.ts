// PriceSmart SV: the site searches with Bloomreach Discovery (public account/domain key, view "SV" = El Salvador
// clubs). Prices there are in cents; matched products are re-read through the commercetools API for exact
// club price, savings and stock (same parser as the tracker).
import type { MarketMatch } from '../../../shared/types';
import { fetchJson, fetchText } from '../../http';
import { parsePricesmartProduct } from '../../stores/pricesmart';
import { defineProvider, slugify } from '../base';
import type { Candidate } from '../types';

const BR = 'https://core.dxpapi.com/api/v1/core/';

export function pricesmartUrl(title: string, pid: string): string {
  return `https://www.pricesmart.com/es-sv/producto/${slugify(title) || 'producto'}-${pid}/${pid}`;
}

export function parseBloomreach(data: any): Candidate[] {
  const out: Candidate[] = [];
  for (const doc of data?.response?.docs ?? []) {
    const pid = doc?.pid != null ? String(doc.pid) : '';
    if (!pid || !doc.title) continue;
    const cents = Number(doc.price_SV ?? doc.variants?.[0]?.price_SV_6701?.[0]);
    out.push({
      title: String(doc.title).trim(),
      url: pricesmartUrl(doc.title, pid),
      price: Number.isFinite(cents) && cents > 0 ? Math.round(cents) / 100 : null,
      image: doc.thumb_image,
      sku: pid,
    });
  }
  return out;
}

async function exact(m: MarketMatch, timeoutMs: number): Promise<MarketMatch> {
  const { text } = await fetchText('https://www.pricesmart.com/api/ct/getProduct', {
    method: 'POST',
    retries: 0,
    timeoutMs,
    body: JSON.stringify([{ skus: [m.sku] }, { products: 'getProductBySKU' }]),
    headers: { 'content-type': 'application/json', Accept: 'application/json', Origin: 'https://www.pricesmart.com', Referer: m.url },
  });
  const r = JSON.parse(text)?.data?.products?.results?.[0];
  if (!r) return m;
  const x = parsePricesmartProduct(r);
  return {
    ...m,
    price: x.price ?? m.price,
    regularPrice: x.regularPrice ?? null,
    inStock: x.price == null ? false : (x.inStock ?? m.inStock ?? null),
    image: m.image ?? x.image,
  };
}

export const pricesmart = defineProvider({
  id: 'pricesmart',
  name: 'PriceSmart',
  country: 'SV',
  async fetch(term, d) {
    const p = new URLSearchParams({
      account_id: '7024',
      domain_key: 'pricesmart_bloomreach_io_es',
      view_id: 'SV',
      request_type: 'search',
      search_type: 'keyword',
      q: term,
      rows: '12',
      start: '0',
      fl: 'pid,title,brand,thumb_image,price_SV',
      url: 'https://www.pricesmart.com/es-sv/busqueda',
      _br_uid_2: 'uid=precioreal',
    });
    return parseBloomreach(await fetchJson(`${BR}?${p}`, { timeoutMs: d.ms(), retries: 0 }));
  },
  async enrich(matches, d) {
    const t = d.left() - 300;
    if (t < 1_500) return matches;
    return Promise.all(matches.map((m) => exact(m, Math.min(6_000, t)).catch(() => m)));
  },
});
