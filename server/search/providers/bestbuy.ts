// Best Buy (US). With BESTBUY_API_KEY (free at developer.bestbuy.com) we use the official Products API;
// otherwise we read the Apollo SSR data embedded in the search page (works from residential IPs, often blocked
// from cloud IPs — fails soft).
import { parsePrice } from '../../extract';
import { fetchJson, fetchText } from '../../http';
import { displayBrand, seriesOf, sizeOf } from '../match';
import { defineProvider } from '../base';
import type { Candidate, SearchQuery } from '../types';

/** Products embedded in https://www.bestbuy.com/site/searchpage.jsp (ApolloSSRDataTransport pushes). */
export function parseBestBuySearch(html: string): Candidate[] {
  const re = /ApolloSSRDataTransport"\)\]\s*\?\?=\s*\[\]\)\.push\(([\s\S]*?)\)<\/script>/g;
  const roots: any[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    try {
      roots.push(JSON.parse(m[1].replace(/:undefined(?=[,}\]])/g, ':null')));
    } catch {}
  }
  type P = { title?: string; url?: string; price?: number | null; regular?: number | null; image?: string; brand?: string; order: number };
  const bySku = new Map<string, P>();
  let order = 0;
  const visit = (o: any) => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) {
      for (const x of o) visit(x);
      return;
    }
    const sku = typeof o.skuId === 'string' ? o.skuId : null;
    // Only the "new" condition product; open-box entries carry openBoxCondition 0..2.
    if (sku && o.openBoxCondition == null && (o.__typename === 'Product' || o.name || o.price)) {
      const p = bySku.get(sku) ?? { order: order++ };
      if (!p.title && o.name?.short) p.title = o.name.short;
      if (!p.url) p.url = o.url?.skuSpecificUrl ?? o.url?.pdp;
      if (p.price == null && o.price && o.price.openBoxCondition == null && o.price.customerPrice != null) p.price = parsePrice(o.price.customerPrice);
      if (o.price?.regularPrice != null) p.regular = parsePrice(o.price.regularPrice);
      if (!p.image) p.image = o.primaryImage?.piscesHref ?? o.primaryImage?.href;
      if (!p.brand && typeof o.brand === 'string') p.brand = o.brand;
      bySku.set(sku, p);
    }
    for (const v of Object.values(o)) if (v && typeof v === 'object') visit(v);
  };
  visit(roots);
  return [...bySku.entries()]
    .filter(([, p]) => p.title && p.url && p.price != null)
    .sort((a, b) => a[1].order - b[1].order)
    .map(([sku, p]) => ({
      title: p.title!,
      url: p.url!,
      price: p.price ?? null,
      regularPrice: p.regular && p.price && p.regular > p.price ? p.regular : null,
      image: p.image,
      sku,
    }));
}

export function parseBestBuyApi(data: any): Candidate[] {
  return (data?.products ?? [])
    .filter((p: any) => p?.name && p.url)
    .map((p: any) => {
      const price = parsePrice(p.salePrice);
      const reg = parsePrice(p.regularPrice);
      return {
        title: String(p.name),
        url: String(p.url).replace(/\?.*$/, ''),
        price,
        regularPrice: reg && price && reg > price ? reg : null,
        inStock: typeof p.onlineAvailability === 'boolean' ? p.onlineAvailability : null,
        image: p.image ?? undefined,
        sku: String(p.sku),
        model: p.modelNumber ? String(p.modelNumber) : undefined,
      } satisfies Candidate;
    });
}

/** Terms for the Products API: model, model-series wildcard, then keyword search on brand + size + series. */
function apiTerms(q: SearchQuery): string[] {
  const t: string[] = [];
  const ser = seriesOf(q.model);
  if (q.model) t.push(`modelNumber=${q.model}*`);
  if (ser) t.push(`modelNumber=${ser.size}${ser.series}*`);
  const words = [displayBrand(q.brand), sizeOf(q.name, q.model)?.toString(), ser?.series].filter(Boolean) as string[];
  if (words.length >= 2) t.push(words.map((w) => `search=${w}`).join('&'));
  return t;
}

export const bestbuy = defineProvider({
  id: 'bestbuy',
  name: 'Best Buy',
  country: 'US',
  terms: (q) => {
    if (process.env.BESTBUY_API_KEY) return apiTerms(q);
    const ser = seriesOf(q.model);
    const size = sizeOf(q.name, q.model);
    const brand = displayBrand(q.brand);
    const t: string[] = [];
    if (q.model) t.push(brand ? `${brand} ${q.model}` : q.model);
    if (brand && size && ser) t.push(`${brand} ${size} ${ser.series}`);
    else if (brand && size) t.push(`${brand} ${size} inch`);
    return t;
  },
  async fetch(term, d) {
    const key = process.env.BESTBUY_API_KEY;
    if (key) {
      const show = 'sku,name,salePrice,regularPrice,url,modelNumber,image,onlineAvailability,manufacturer';
      const url = `https://api.bestbuy.com/v1/products(${encodeURI(term)})?apiKey=${encodeURIComponent(key)}&format=json&pageSize=10&show=${show}`;
      return parseBestBuyApi(await fetchJson(url, { timeoutMs: d.ms(), retries: 0 }));
    }
    const { text } = await fetchText(`https://www.bestbuy.com/site/searchpage.jsp?st=${encodeURIComponent(term)}&intl=nosplash`, {
      timeoutMs: d.ms(10_000),
      retries: 0,
      headers: { 'Accept-Language': 'en-US,en;q=0.9', Cookie: 'intl_splash=false' },
    });
    if (/Select your Country/i.test(text.slice(0, 3000))) throw new Error('Best Buy mostró la página internacional');
    return parseBestBuySearch(text);
  },
});
