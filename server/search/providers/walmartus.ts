// Walmart.com (US): search results are in the page's __NEXT_DATA__. Bot-protected (PerimeterX); works from
// residential IPs most of the time, likely blocked from cloud IPs — fails soft.
import { parsePrice } from '../../extract';
import { fetchText } from '../../http';
import { defineProvider } from '../base';
import type { Candidate } from '../types';

export function parseWalmartUsSearch(html: string): Candidate[] {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) {
    if (/px-captcha|Robot or human/i.test(html)) throw new Error('Walmart.com pidió captcha');
    return [];
  }
  const data = JSON.parse(m[1]);
  const stacks: any[] = data?.props?.pageProps?.initialData?.searchResult?.itemStacks ?? [];
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (const s of stacks) {
    for (const it of s?.items ?? []) {
      if (it?.__typename !== 'Product' || !it.name || !it.canonicalUrl) continue;
      // New items only: skip restored / open-box / pre-owned offers.
      if (it.isPreowned || (it.conditionV2?.groupCode != null && it.conditionV2.groupCode !== 1) || /^\s*(restored|\(open box\)|refurbished)/i.test(it.name)) continue;
      const id = String(it.usItemId ?? it.canonicalUrl);
      if (seen.has(id)) continue;
      seen.add(id);
      const price = parsePrice(it.price) ?? parsePrice(it.priceInfo?.linePrice);
      const was = parsePrice(it.priceInfo?.wasPrice);
      const path = String(it.canonicalUrl).replace(/\?.*$/, '');
      out.push({
        title: String(it.name),
        url: new URL(path, 'https://www.walmart.com').toString(),
        price,
        regularPrice: was && price && was > price ? was : null,
        inStock: it.availabilityStatusV2?.value ? it.availabilityStatusV2.value === 'IN_STOCK' : null,
        image: it.image ?? it.imageInfo?.thumbnailUrl,
        sku: it.usItemId ? String(it.usItemId) : undefined,
      });
    }
  }
  return out;
}

export const walmartUs = defineProvider({
  id: 'walmart-us',
  name: 'Walmart.com',
  country: 'US',
  async fetch(term, d) {
    const { text } = await fetchText(`https://www.walmart.com/search?q=${encodeURIComponent(term)}`, {
      timeoutMs: d.ms(10_000),
      retries: 0,
      headers: { 'Accept-Language': 'en-US,en;q=0.9' },
    });
    return parseWalmartUsSearch(text);
  },
});
