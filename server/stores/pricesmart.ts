import type { Extracted } from '../extract';
import { parsePrice } from '../extract';
import { fetchText } from '../http';
import { pricesmartSignals } from '../signals';

const SV_CLUBS = ['67', '6701', '6702', '6703', '6704'];

export function pricesmartSku(url: string): string | null {
  const m = new URL(url).pathname.match(/\/producto\/[^/]+\/(\d+)\/?$/) ?? new URL(url).pathname.match(/-(\d{5,})\/?$/);
  return m ? m[1] : null;
}

function attr(raw: any[], name: string): { country: string; club: string; value: any }[] {
  const a = raw.find((x) => x.name === name);
  if (!a) return [];
  const v = typeof a.value === 'string' ? safeJson(a.value) : a.value;
  return Array.isArray(v) ? v : [];
}
function safeJson(s: string) {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}
function svValue(raw: any[], name: string): number | null {
  const vals = attr(raw, name).filter((x) => x.country === 'SV');
  for (const club of SV_CLUBS) {
    const hit = vals.find((x) => String(x.club) === club);
    const n = hit ? parsePrice(hit.value) : null;
    if (n != null) return n;
  }
  return vals.length ? parsePrice(vals[0].value) : null;
}

export function parsePricesmartProduct(r: any): Extracted {
  const cur = r?.masterData?.current ?? {};
  const mv = cur.masterVariant ?? {};
  const raw: any[] = mv.attributesRaw ?? [];
  const price = svValue(raw, 'unit_price');
  const saving = svValue(raw, 'saving_amount');
  const original = svValue(raw, 'original_price_without_saving');
  const channels: any[] = mv.availability?.channels?.results ?? [];
  const sv = channels.filter((c) => /^67/.test(String(c.channel?.key ?? '')));
  const inStock = sv.length ? sv.some((c) => c.availability?.isOnStock && (c.availability?.availableQuantity ?? 1) > 0) : price != null ? null : false;
  const imgs = attr(raw, 'localized_images') as any[];
  const firstImg = imgs?.[0];
  const image = firstImg ? (firstImg['es-SV'] ?? Object.values(firstImg)[0]) : mv.images?.[0]?.url;
  const all = (imgs ?? [])
    .map((i: any) => (typeof i === 'string' ? i : (i?.['es-SV'] ?? Object.values(i ?? {})[0])))
    .concat((mv.images ?? []).map((i: any) => i?.url))
    .filter((u: unknown): u is string => typeof u === 'string');
  return {
    title: cur.name,
    price,
    regularPrice: saving && saving > 0 && original && price && original > price ? original : null,
    inStock,
    image: typeof image === 'string' ? image : undefined,
    images: all.length ? [...new Set(all)].slice(0, 12) : undefined,
    sku: mv.sku,
    currency: 'USD',
    via: 'pricesmart-api',
    signals: pricesmartSignals(raw),
  };
}

export async function scrapePricesmart(url: string): Promise<Extracted | null> {
  const sku = pricesmartSku(url);
  if (!sku) return null;
  const { text } = await fetchText('https://www.pricesmart.com/api/ct/getProduct', {
    method: 'POST',
    body: JSON.stringify([{ skus: [sku] }, { products: 'getProductBySKU' }]),
    headers: { 'content-type': 'application/json', Accept: 'application/json', Origin: 'https://www.pricesmart.com', Referer: url },
    timeoutMs: 15_000,
  });
  const data = JSON.parse(text);
  const r = data?.data?.products?.results?.[0];
  if (!r) return null;
  const x = parsePricesmartProduct(r);
  if (x.price == null) x.inStock = false;
  return x;
}
