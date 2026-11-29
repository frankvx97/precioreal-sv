// La Curacao + Almacenes Tropigas (Unicomer, Adobe Commerce). The HTML search grid is rendered client-side by
// Adobe Live Search, so we call the same public storefront API the page uses (no WAF in front of it).
import { parsePrice } from '../../extract';
import { fetchText } from '../../http';
import { defineProvider, HONEST_UA } from '../base';
import type { Candidate } from '../types';

const ENDPOINT = 'https://catalog-service.adobe.io/graphql';

export interface LiveSearchConfig {
  environmentId: string;
  apiKey: string;
  websiteCode: string;
  storeCode: string;
  storeViewCode: string;
}

// Values published in each store's search page (window.LiveSearchPLP({ storeDetails: ... })).
const DEFAULTS: Record<'curacao' | 'tropigas', LiveSearchConfig & { home: string }> = {
  curacao: {
    environmentId: 'b0453fee-9cca-41d9-930c-0a94fd84b9bd',
    apiKey: '2999e5a23078490096b15ef87ccc499c',
    websiteCode: 'lco_el_salvador_w',
    storeCode: 'lco_el_salvador_s',
    storeViewCode: 'lco_el_salvador_sv',
    home: 'https://www.lacuracaonline.com/elsalvador/search/tv',
  },
  tropigas: {
    environmentId: 'b0453fee-9cca-41d9-930c-0a94fd84b9bd',
    apiKey: '2999e5a23078490096b15ef87ccc499c',
    websiteCode: 'at_el_salvador_w',
    storeCode: 'at_el_salvador_s',
    storeViewCode: 'at_el_salvador_sv',
    home: 'https://www.almacenestropigas.com.sv/search/tv',
  },
};

const QUERY = `query productSearch($phrase: String!, $page_size: Int) {
  productSearch(phrase: $phrase, page_size: $page_size, current_page: 1, filter: [{ attribute: "visibility", in: ["Search", "Catalog, Search"] }]) {
    total_count
    items { productView { sku name url urlKey inStock images(roles: ["small_image"]) { url }
      ... on SimpleProductView { price { final { amount { value } } regular { amount { value } } } }
      ... on ComplexProductView { priceRange { minimum { final { amount { value } } regular { amount { value } } } } }
    } }
  }
}`;

/** Read the Live Search store config out of a store page (fallback when the hardcoded key stops working). */
export function parseLiveSearchConfig(html: string): LiveSearchConfig | null {
  const s = html.replace(/\\u002D/g, '-');
  const i = s.indexOf('LiveSearchPLP');
  const chunk = i >= 0 ? s.slice(i, i + 2000) : s;
  const get = (k: string) => chunk.match(new RegExp(`${k}\\s*:\\s*"([^"]+)"`))?.[1];
  const c = {
    environmentId: get('environmentId'),
    apiKey: get('apiKey'),
    websiteCode: get('websiteCode'),
    storeCode: get('storeCode'),
    storeViewCode: get('storeViewCode'),
  };
  return Object.values(c).every(Boolean) ? (c as LiveSearchConfig) : null;
}

export function parseLiveSearch(data: any): Candidate[] {
  const items: any[] = data?.data?.productSearch?.items ?? [];
  const out: Candidate[] = [];
  for (const it of items) {
    const p = it?.productView;
    if (!p?.name || !p.url) continue;
    const final = parsePrice(p.price?.final?.amount?.value ?? p.priceRange?.minimum?.final?.amount?.value);
    const regular = parsePrice(p.price?.regular?.amount?.value ?? p.priceRange?.minimum?.regular?.amount?.value);
    out.push({
      title: String(p.name).replace(/\s+/g, ' ').trim(),
      url: String(p.url),
      price: final,
      regularPrice: regular && final && regular > final ? regular : null,
      inStock: typeof p.inStock === 'boolean' ? p.inStock : null,
      image: p.images?.[0]?.url,
      sku: p.sku,
    });
  }
  return out;
}

function unicomerProvider(id: 'curacao' | 'tropigas', name: string) {
  let cfg: LiveSearchConfig = DEFAULTS[id];
  let refreshed = false;
  const call = async (term: string, timeoutMs: number) => {
    const { text } = await fetchText(ENDPOINT, {
      method: 'POST',
      retries: 0,
      timeoutMs,
      body: JSON.stringify({ query: QUERY, variables: { phrase: term, page_size: 12 } }),
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'Magento-Environment-Id': cfg.environmentId,
        'Magento-Website-Code': cfg.websiteCode,
        'Magento-Store-Code': cfg.storeCode,
        'Magento-Store-View-Code': cfg.storeViewCode,
        'X-Api-Key': cfg.apiKey,
      },
    });
    const data = JSON.parse(text);
    if (data?.errors?.length && !data?.data?.productSearch) throw new Error(String(data.errors[0]?.message ?? 'Error de búsqueda'));
    return data;
  };
  return defineProvider({
    id,
    name,
    country: 'SV',
    skuSearch: true,
    async fetch(term, d) {
      try {
        return parseLiveSearch(await call(term, d.ms()));
      } catch (e) {
        if (refreshed) throw e;
        refreshed = true;
        // Key rotated? Re-read it from the store page (Unicomer accepts honest UAs; flaky WAF, so best effort).
        const { text } = await fetchText(DEFAULTS[id].home, { headers: { 'User-Agent': HONEST_UA }, retries: 0, timeoutMs: d.ms(6_000) });
        const fresh = parseLiveSearchConfig(text);
        if (!fresh) throw e;
        cfg = fresh;
        return parseLiveSearch(await call(term, d.ms()));
      }
    },
  });
}

export const curacao = unicomerProvider('curacao', 'La Curacao');
export const tropigas = unicomerProvider('tropigas', 'Almacenes Tropigas');
