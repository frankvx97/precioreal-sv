import * as cheerio from 'cheerio';
import type { ScrapeResult, StoreInfo } from '../../shared/types';
import { absUrl, type Extracted, fromJsonLd, fromMagento, fromMeta, magentoGallery, merge, parsePrice, uniqueImages } from '../extract';
import { fetchText, HttpError } from '../http';
import { scrapePricesmart } from './pricesmart';
import { scrapeVtex } from './vtex';

const HONEST_UA = 'Mozilla/5.0 (compatible; PrecioRealSV/1.0; personal price tracker)';

export interface StoreAdapter {
  info: StoreInfo;
  /** Live scrape (may use JSON APIs). Defaults to fetching HTML + parseHtml. */
  scrape?: (url: string) => Promise<Extracted | null>;
  /** Parse a product HTML page (also used for Internet Archive snapshots). */
  parseHtml?: (html: string, url: string) => Extracted;
  /** Some sites (Unicomer/Fastly) reject spoofed browser UAs but accept honest bots. */
  honestUA?: boolean;
  /** Extra product photos when the page itself only exposes one (galleries loaded by JavaScript). Best effort. */
  gallery?: (url: string, x: Extracted) => Promise<string[] | undefined>;
}

/**
 * Magento 2 loads the product gallery with JavaScript, so the HTML only has the main photo. Its public GraphQL
 * endpoint lists the whole gallery by SKU. Tries the store-view prefix (/elsalvador/) first. Never throws.
 */
async function magentoGraphqlGallery(url: string, x: Extracted): Promise<string[] | undefined> {
  if (!x.sku) return undefined;
  const u = new URL(url);
  const prefix = u.pathname.match(/^\/([a-z_]+)\//)?.[1];
  const query = `{products(filter:{sku:{eq:${JSON.stringify(x.sku)}}}){items{media_gallery{url disabled}}}}`;
  for (const base of [prefix ? `${u.origin}/${prefix}/graphql` : null, `${u.origin}/graphql`]) {
    if (!base) continue;
    try {
      const { text } = await fetchText(`${base}?query=${encodeURIComponent(query)}`, { timeoutMs: 5000, retries: 0, headers: { Accept: 'application/json' } });
      const items = JSON.parse(text)?.data?.products?.items ?? [];
      const urls = (items[0]?.media_gallery ?? []).filter((m: any) => m?.url && !m.disabled).map((m: any) => String(m.url));
      if (urls.length) return uniqueImages(urls);
    } catch {
      /* next */
    }
  }
  return undefined;
}

/**
 * Fetch HTML, retrying with other user-agent styles when the site rejects us. Unicomer's CDN flips between
 * rejecting honest bots (406) and spoofed browsers (403); a bare runtime UA ("node") usually gets through.
 */
export async function fetchPage(url: string, honestFirst = false): Promise<string> {
  const honest = { 'User-Agent': HONEST_UA };
  const browser = {};
  const bare = { 'User-Agent': 'node' };
  const attempts = honestFirst ? [honest, browser, bare] : [browser, honest, bare];
  let lastErr: unknown;
  for (const headers of attempts) {
    try {
      const { text } = await fetchText(url, { headers, retries: 0, timeoutMs: 15_000 });
      if (text.length < 500) throw new HttpError('Respuesta vacía de la tienda', 406);
      return text;
    } catch (e) {
      lastErr = e;
      if (e instanceof HttpError && e.status === 404) throw e;
    }
  }
  throw lastErr;
}

function standard(html: string, url: string): Extracted {
  const $ = cheerio.load(html);
  return merge(fromJsonLd($, url), fromMagento($), fromMeta($, url), { images: magentoGallery(html, url) });
}

/** Unicomer (La Curacao, Tropigas) Magento sites: JSON-LD images are broken, prefer og:image. */
function unicomer(html: string, url: string): Extracted {
  const $ = cheerio.load(html);
  const meta = fromMeta($, url);
  const ld = fromJsonLd($, url);
  const mag = fromMagento($);
  const old = parsePrice($('[data-price-type="oldPrice"]').first().attr('data-price-amount'));
  const stockTxt = $('.stock.available, .stock.unavailable').first().text().toLowerCase();
  const out = merge(
    { image: meta.image, title: ld?.title },
    mag,
    { price: meta.price, via: 'meta' },
    ld ? { ...ld, image: undefined, images: undefined } : null,
    meta,
    { images: magentoGallery(html, url) },
  );
  if (old && out.price && old > out.price) out.regularPrice = old;
  if (stockTxt) out.inStock = !/agotado|no disponible|out of stock/.test(stockTxt);
  if (!out.sku) out.sku = html.match(/"sku"\s*:\s*"([^"]+)"/)?.[1];
  return out;
}

function omnisport(html: string, url: string): Extracted {
  const $ = cheerio.load(html);
  const base = standard(html, url);
  const regularTxt = $('p:contains("Regular") .line-through').first().text() || html.match(/Regular\s*<span class="line-through">([^<]+)</)?.[1];
  const regular = parsePrice(regularTxt);
  if (regular && base.price && regular > base.price) base.regularPrice = regular;
  base.sku ??= $('meta[property="product:retailer_item_id"]').attr('content');
  return base;
}

function officeDepot(html: string, url: string): Extracted {
  const $ = cheerio.load(html);
  const price = parsePrice($('#priceData').attr('data-value'));
  return merge(
    { price, sku: $('#productCodeODCA').text().trim() || undefined, via: 'officedepot' },
    { ...fromMeta($, url), currency: 'USD' },
    fromJsonLd($, url),
  );
}

export const ADAPTERS: StoreAdapter[] = [
  {
    info: { id: 'siman', name: 'Siman', hosts: ['siman.com'], homepage: 'https://sv.siman.com', supported: 'full' },
    scrape: scrapeVtex,
    parseHtml: standard,
  },
  {
    info: { id: 'curacao', name: 'La Curacao', hosts: ['lacuracaonline.com'], homepage: 'https://www.lacuracaonline.com/elsalvador/', supported: 'full' },
    parseHtml: unicomer,
    honestUA: true,
    gallery: magentoGraphqlGallery,
  },
  {
    info: {
      id: 'tropigas',
      name: 'Almacenes Tropigas',
      hosts: ['almacenestropigas.com.sv', 'almacenestropigas.com'],
      homepage: 'https://www.almacenestropigas.com.sv/',
      supported: 'full',
    },
    parseHtml: unicomer,
    gallery: magentoGraphqlGallery,
    honestUA: true,
  },
  {
    info: { id: 'omnisport', name: 'Omnisport', hosts: ['omnisport.com'], homepage: 'https://www.omnisport.com/', supported: 'full' },
    parseHtml: omnisport,
  },
  {
    info: {
      id: 'pricesmart',
      name: 'PriceSmart',
      hosts: ['pricesmart.com'],
      homepage: 'https://www.pricesmart.com/es-sv',
      supported: 'full',
      note: 'Precio de membresía en clubes de El Salvador. Sin historial en Internet Archive.',
    },
    scrape: scrapePricesmart,
  },
  {
    info: { id: 'prado', name: 'Almacenes Prado', hosts: ['prado.com.sv'], homepage: 'https://www.prado.com.sv/', supported: 'full' },
    parseHtml: standard,
    gallery: magentoGraphqlGallery,
    honestUA: true,
  },
  {
    info: { id: 'walmart', name: 'Walmart', hosts: ['walmart.com.sv'], homepage: 'https://www.walmart.com.sv/', supported: 'full' },
    scrape: scrapeVtex,
    parseHtml: standard,
  },
  {
    info: { id: 'officedepot', name: 'Office Depot', hosts: ['officedepot.com.sv'], homepage: 'https://www.officedepot.com.sv/', supported: 'partial' },
    parseHtml: officeDepot,
    honestUA: true,
  },
  {
    info: {
      id: 'maxidespensa',
      name: 'La Despensa de Don Juan / Maxi Despensa',
      hosts: ['ladespensadedonjuan.com.sv', 'maxidespensa.com.sv'],
      homepage: 'https://www.ladespensadedonjuan.com.sv/',
      supported: 'generic',
    },
    scrape: scrapeVtex,
    parseHtml: standard,
  },
  {
    info: { id: 'superselectos', name: 'Super Selectos', hosts: ['superselectos.com'], homepage: 'https://www.superselectos.com/', supported: 'generic' },
    parseHtml: standard,
  },
];

const GENERIC: StoreAdapter = {
  info: { id: 'generic', name: 'Otra tienda', hosts: [], homepage: '', supported: 'generic' },
  parseHtml: standard,
};

export const STORES: StoreInfo[] = ADAPTERS.map((a) => a.info);

export function adapterFor(url: string): StoreAdapter {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return GENERIC;
  }
  const a = ADAPTERS.find((ad) => ad.info.hosts.some((h) => host === h || host.endsWith('.' + h)));
  if (a) return a;
  const name = host.replace(/^www\./, '');
  return { ...GENERIC, info: { ...GENERIC.info, name, id: 'generic' } };
}

/** Accepts messy input (shared text, missing scheme) and returns a clean product URL. */
export function normalizeUrl(input: string): string | null {
  const m = input.match(/https?:\/\/[^\s"'<>]+/i);
  let s = m ? m[0] : input.trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  try {
    const u = new URL(s.replace(/[),.;]+$/, ''));
    if (!u.hostname.includes('.')) return null;
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) {
      if (/^(utm_|gclid|fbclid|srsltid|_gl|gad_|mc_|ref$|sc_)/i.test(k)) u.searchParams.delete(k);
    }
    return u.toString();
  } catch {
    return null;
  }
}

export async function scrapeUrl(url: string): Promise<ScrapeResult> {
  const adapter = adapterFor(url);
  const base = { url, store: adapter.info.id, storeName: adapter.info.name };
  try {
    let x: Extracted | null = null;
    let apiError: unknown = null;
    if (adapter.scrape) {
      try {
        x = await adapter.scrape(url);
      } catch (e) {
        apiError = e;
      }
    }
    if ((!x || x.price == null) && adapter.parseHtml) {
      try {
        const html = await fetchPage(url, adapter.honestUA);
        const fromHtml = adapter.parseHtml(html, url);
        x = x ? { ...merge(x, fromHtml), signals: x.signals ?? fromHtml.signals } : fromHtml;
        if (x.image) x.image = absUrl(x.image, url);
        x.images = uniqueImages([x.image, ...(x.images ?? []).map((i) => absUrl(i, url))]);
      } catch (e) {
        // The API already answered (e.g. Siman out of stock, page behind Incapsula): keep what it gave us.
        if (!x) throw e;
      }
    }
    if (!x && apiError) throw apiError;
    if (x && adapter.gallery && (x.images?.length ?? 0) <= 1) {
      const more = await adapter.gallery(url, x).catch(() => undefined);
      if (more?.length) x.images = uniqueImages([x.image, ...more]);
    }
    if (!x || (x.price == null && x.inStock !== false)) {
      return { ...base, ok: false, title: x?.title, image: x?.image, error: 'No encontré el precio en la página' };
    }
    if (x.currency && !/USD|US\$|\$/i.test(x.currency)) {
      // Some sites mislabel currency (Office Depot says MXN). Only reject obvious non-USD values.
      if (/CRC|GTQ|HNL|NIO|DOP|PAB/i.test(x.currency)) return { ...base, ok: false, title: x.title, error: `Moneda inesperada (${x.currency})` };
    }
    return {
      ...base,
      ok: true,
      title: x.title,
      price: x.price ?? null,
      regularPrice: x.regularPrice ?? null,
      inStock: x.inStock ?? (x.price != null ? true : null),
      image: x.image,
      images: x.images,
      sku: x.sku,
      currency: 'USD',
      via: x.via,
      signals: x.signals,
    };
  } catch (e) {
    return { ...base, ok: false, error: (e as Error).message || 'Error al leer la página' };
  }
}
