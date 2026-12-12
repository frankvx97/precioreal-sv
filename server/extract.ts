import * as cheerio from 'cheerio';

export type CheerioRoot = ReturnType<typeof cheerio.load>;

export interface Extracted {
  title?: string;
  price?: number | null;
  regularPrice?: number | null;
  inStock?: boolean | null;
  image?: string;
  /** All product photos found, best first */
  images?: string[];
  sku?: string;
  currency?: string;
  via?: string;
  /** Store-side clues (release date, campaigns…) when the source exposes them */
  signals?: import('./signals').RawSignals;
}

/** Parses "$2,399.00", "US$ 1.299,99", "2399", 2399 → number. */
export function parsePrice(v: unknown): number | null {
  if (v == null) return null;
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? round2(v) : null;
  let s = String(v).trim();
  if (!s) return null;
  s = s.replace(/[^\d.,-]/g, '');
  if (!/\d/.test(s)) return null;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    if (lastComma > lastDot) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(/,/g, '');
  } else if (lastComma >= 0) {
    // "1,299" thousands vs "12,99" decimal
    s = /,\d{1,2}$/.test(s) && (s.match(/,/g) || []).length === 1 ? s.replace(',', '.') : s.replace(/,/g, '');
  } else if (lastDot >= 0) {
    if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  }
  const n = parseFloat(s);
  return Number.isFinite(n) && n > 0 ? round2(n) : null;
}

export const round2 = (n: number) => Math.round(n * 100) / 100;

export function absUrl(u: string | undefined | null, base: string): string | undefined {
  if (!u) return undefined;
  try {
    return new URL(u.trim(), base).toString();
  } catch {
    return undefined;
  }
}

export function cleanText(s: string | undefined | null): string | undefined {
  if (!s) return undefined;
  const t = cheerio.load(`<x>${s}</x>`)('x').text().replace(/\s+/g, ' ').trim();
  return t || undefined;
}

function availabilityToStock(a: unknown): boolean | null {
  if (a == null) return null;
  const s = String(a).toLowerCase().replace(/[\s_-]+/g, '');
  if (/outofstock|soldout|discontinued|preorder_unavailable|agotado|nodisponible/.test(s)) return false;
  if (/instock|limitedavailability|onlineonly|instoreonly|preorder|backorder|disponible/.test(s)) return true;
  return null;
}

/** Iterates every JSON-LD object (flattening arrays and @graph). */
export function jsonLdNodes($: CheerioRoot): any[] {
  const out: any[] = [];
  const visit = (n: any) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(visit);
    out.push(n);
    if (n['@graph']) visit(n['@graph']);
  };
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).contents().text().trim();
    if (!raw) return;
    try {
      visit(JSON.parse(raw));
    } catch {
      // Some sites emit invalid JSON (trailing commas, raw newlines). Try a lenient cleanup.
      try {
        visit(JSON.parse(raw.replace(/[\u0000-\u001f]+/g, ' ').replace(/,\s*([}\]])/g, '$1')));
      } catch {
        /* ignore */
      }
    }
  });
  return out;
}

const isType = (n: any, t: string) => {
  const ty = n?.['@type'];
  return Array.isArray(ty) ? ty.includes(t) : ty === t;
};

export function fromJsonLd($: CheerioRoot, baseUrl: string): Extracted | null {
  const nodes = jsonLdNodes($);
  let product = nodes.find((n) => isType(n, 'Product') && n.offers);
  if (!product) {
    const group = nodes.find((n) => isType(n, 'ProductGroup'));
    const variant = Array.isArray(group?.hasVariant) ? group.hasVariant.find((v: any) => v.offers) : null;
    if (variant) product = { ...variant, name: variant.name ?? group.name, image: variant.image ?? group.image };
  }
  if (!product) product = nodes.find((n) => isType(n, 'Product'));
  if (!product) return null;

  let offers: any[] = [];
  const o = product.offers;
  if (Array.isArray(o)) offers = o;
  else if (o && isType(o, 'AggregateOffer')) offers = Array.isArray(o.offers) && o.offers.length ? o.offers : [o];
  else if (o) offers = [o];

  let price: number | null = null;
  let regular: number | null = null;
  let stock: boolean | null = null;
  let currency: string | undefined;
  for (const off of offers) {
    const p = parsePrice(off.price ?? off.lowPrice ?? off.priceSpecification?.price);
    const st = availabilityToStock(off.availability);
    // Prefer an in-stock offer; otherwise the cheapest.
    if (p != null && (price == null || (st !== false && (stock === false || p < price)))) {
      price = p;
      stock = st;
      currency = off.priceCurrency ?? currency;
    }
    const specs = Array.isArray(off.priceSpecification) ? off.priceSpecification : off.priceSpecification ? [off.priceSpecification] : [];
    for (const sp of specs) {
      if (/strikethrough|listprice|regular/i.test(String(sp.priceType ?? ''))) regular = parsePrice(sp.price) ?? regular;
    }
    if (off.highPrice && !regular) {
      /* AggregateOffer highPrice is a variant range, not a regular price – ignore */
    }
  }
  if (stock == null && offers.length) stock = availabilityToStock(offers[0]?.availability);

  const imgs = (Array.isArray(product.image) ? product.image : [product.image])
    .map((i: any) => absUrl(typeof i === 'object' ? i?.url ?? i?.contentUrl : i, baseUrl))
    .filter(Boolean) as string[];
  return {
    title: cleanText(product.name),
    price,
    regularPrice: regular != null && price != null && regular > price ? regular : null,
    inStock: stock,
    image: imgs[0],
    images: imgs.length ? imgs : undefined,
    sku: product.sku ? String(product.sku) : product.mpn ? String(product.mpn) : undefined,
    currency,
    via: 'jsonld',
  };
}

export function fromMeta($: CheerioRoot, baseUrl: string): Extracted {
  const meta = (sel: string) => $(`meta[property="${sel}"], meta[name="${sel}"], meta[itemprop="${sel}"]`).first().attr('content');
  const price =
    parsePrice(meta('product:price:amount')) ??
    parsePrice(meta('og:price:amount')) ??
    parsePrice(meta('twitter:data1')?.match(/[\d.,]+/)?.[0]) ??
    parsePrice($('[itemprop="price"]').first().attr('content') ?? $('[itemprop="price"]').first().text());
  const sale = parsePrice(meta('product:sale_price:amount'));
  const original = parsePrice(meta('product:original_price:amount'));
  const avail = meta('product:availability') ?? meta('og:availability') ?? $('[itemprop="availability"]').first().attr('href') ?? $('[itemprop="availability"]').first().attr('content');
  const finalPrice = sale ?? price;
  return {
    title: cleanText(meta('og:title') ?? $('h1').first().text() ?? $('title').text()),
    price: finalPrice,
    regularPrice: original && finalPrice && original > finalPrice ? original : null,
    inStock: availabilityToStock(avail),
    image: absUrl(meta('og:image') ?? meta('og:image:secure_url') ?? meta('twitter:image'), baseUrl),
    images: uniqueImages(
      $('meta[property="og:image"], meta[property="og:image:secure_url"], meta[name="og:image"]')
        .map((_, el) => absUrl($(el).attr('content'), baseUrl))
        .get(),
    ),
    sku: $('[itemprop="sku"]').first().attr('content') ?? ($('[itemprop="sku"]').first().text().trim() || undefined),
    currency: meta('product:price:currency') ?? meta('og:price:currency'),
    via: 'meta',
  };
}

/** Magento 2: price boxes carry data-price-amount; old price lives in .old-price. */
export function fromMagento($: CheerioRoot): Extracted | null {
  const box = $('.product-info-main .price-box, .product-info-price .price-box').first();
  if (!box.length) return null;
  const final =
    parsePrice(box.find('[data-price-type="finalPrice"]').first().attr('data-price-amount')) ??
    parsePrice(box.find('.special-price .price, .price-final_price .price').first().text());
  const old =
    parsePrice(box.find('[data-price-type="oldPrice"]').first().attr('data-price-amount')) ??
    parsePrice(box.find('.old-price .price').first().text());
  if (final == null) return null;
  const stockTxt = $('.product-info-stock-sku .stock, .stock.available, .stock.unavailable').first().text().toLowerCase();
  return {
    price: final,
    regularPrice: old && old > final ? old : null,
    inStock: stockTxt ? !/agotado|out of stock|no disponible/.test(stockTxt) : null,
    title: cleanText($('h1.page-title, .page-title span').first().text()),
    sku: $('.product.attribute.sku .value').first().text().trim() || undefined,
    via: 'magento',
  };
}

/** Drops empty and repeated URLs (ignoring query strings that only bust caches), keeps order. */
export function uniqueImages(list: (string | undefined | null)[]): string[] | undefined {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const u of list) {
    if (!u || !/^https?:\/\//i.test(u)) continue;
    const key = u.replace(/[?#].*$/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(u);
  }
  return out.length ? out.slice(0, 12) : undefined;
}

/** Magento 2 product gallery (`mage/gallery/gallery` init JSON): full-size photos. */
export function magentoGallery(html: string, baseUrl: string): string[] | undefined {
  const urls = [...html.matchAll(/"full"\s*:\s*"([^"]+)"/g)].map((m) => absUrl(m[1].replace(/\\\//g, '/'), baseUrl));
  return uniqueImages(urls);
}

/** Merge partial extractions, earlier sources win for each field. */
export function merge(...parts: (Extracted | null | undefined)[]): Extracted {
  const out: Extracted = {};
  const vias: string[] = [];
  for (const p of parts) {
    if (!p) continue;
    let used = false;
    for (const k of ['title', 'price', 'regularPrice', 'inStock', 'image', 'sku', 'currency'] as const) {
      if ((out[k] == null || out[k] === '') && p[k] != null && p[k] !== '') {
        (out as any)[k] = p[k];
        if (k === 'price') used = true;
      }
    }
    if (used && p.via) vias.push(p.via);
  }
  out.images = uniqueImages([out.image, ...parts.flatMap((p) => p?.images ?? [])]);
  if (out.regularPrice != null && out.price != null && out.regularPrice <= out.price) out.regularPrice = null;
  out.via = vias.join('+') || undefined;
  return out;
}

/** Find a JSON object assigned in an inline script, e.g. `window.__STATE__ = {...}`. */
export function scriptJson($: CheerioRoot, marker: RegExp): any | null {
  let found: any = null;
  $('script').each((_, el) => {
    if (found) return;
    const txt = $(el).contents().text();
    const m = marker.exec(txt);
    if (!m) return;
    const start = txt.indexOf('{', m.index + m[0].length - 1);
    if (start < 0) return;
    const json = sliceBalanced(txt, start);
    if (!json) return;
    try {
      found = JSON.parse(json);
    } catch {
      /* ignore */
    }
  });
  return found;
}

export function sliceBalanced(s: string, start: number): string | null {
  let depth = 0;
  let inStr: string | null = null;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (c === '\\') i++;
      else if (c === inStr) inStr = null;
      continue;
    }
    if (c === '"' || c === "'") inStr = c;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      depth--;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  return null;
}

export function genericExtract(html: string, url: string): Extracted {
  const $ = cheerio.load(html);
  return merge(fromJsonLd($, url), fromMagento($), fromMeta($, url), { images: magentoGallery(html, url) });
}
