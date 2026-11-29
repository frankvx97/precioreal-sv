import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { MarketMatch } from '../shared/types';
import { rank } from '../server/search/base';
import { parseQuery, scoreMatch, searchAll, usSearchLinks, type SearchProvider } from '../server/search';
import { modelSimilarity, quantityConflict, searchTerms, sizeOf } from '../server/search/match';
import { parseBestBuyApi, parseBestBuySearch } from '../server/search/providers/bestbuy';
import { parseOfficeDepotSearch } from '../server/search/providers/officedepot';
import { parseOmnisportSearch } from '../server/search/providers/omnisport';
import { parsePradoAlgolia } from '../server/search/providers/prado';
import { parseBloomreach } from '../server/search/providers/pricesmart';
import { parseLiveSearch, parseLiveSearchConfig } from '../server/search/providers/unicomer';
import { parseVtexSearch } from '../server/search/providers/vtex';
import { parseWalmartUsSearch } from '../server/search/providers/walmartus';

const fx = (f: string) => readFileSync(new URL('./fixtures/' + f, import.meta.url), 'utf8');
const json = (f: string) => JSON.parse(fx(f));

describe('parseQuery', () => {
  it.each([
    ['4K TV MINILED 100U7Q| 100"', '100U7Q', 'hisense'], // Omnisport omits the brand; guessed from the model
    ['Pantalla TCL 98" QD-MiniLED 4K UHD 98C7L', '98C7L', 'tcl'],
    ['Refrigeradora Whirlpool WRJ43BKTWW 14 pies cúbicos Dos puertas', 'WRJ43BKTWW', 'whirlpool'],
    ['Sony 65" BRAVIA 4K HDR10 XBR-65X855G (2026)', 'XBR65X855G', 'sony'],
    ['Pantalla Samsung 98" (248.92 cm) LED Crystal UHD 4K HDR10+ DU9000', 'DU9000', 'samsung'],
    ['Pantalla LED 4K UHD Samsung 50 Pulgadas UN50U8000HPXPA', 'UN50U8000HPXPA', 'samsung'],
    ['TABLET TCL TAB A1 PLUS 12.2\'\' 6GB+128GB AZUL TCL-9445X1-KB', 'TCL9445X1KB', 'tcl'],
    ['Aire acondicionado Mini Split 18,000 BTU INVERTER 220V SEER 23 R32', null, null],
  ])('%s', (title, model, brand) => {
    const q = parseQuery(title);
    expect(q.model).toBe(model);
    expect(q.brand).toBe(brand);
  });

  it('keeps the sku and cleans the name', () => {
    const q = parseQuery('4K TV MINILED 100U7Q| 100&quot;', '4k-tv-miniled-100u7q-100');
    expect(q.name).toBe('4K TV MINILED 100U7Q 100"');
    expect(q.sku).toBe('4k-tv-miniled-100u7q-100');
  });

  it('reads screen sizes', () => {
    expect(sizeOf('4K TV MINILED 100U7Q 100"')).toBe(100);
    expect(sizeOf('TCL 98C7L 98 pulgadas')).toBe(98);
    expect(sizeOf('Hisense - 100" Class U7 MiniLED')).toBe(100);
    expect(sizeOf('TCL 98-Inch X11K Series')).toBe(98);
    expect(sizeOf('Pantalla TCL QD-MiniLED', '98C7L')).toBe(98);
    expect(sizeOf('Refrigeradora 14 pies')).toBeNull();
  });
});

describe('scoreMatch', () => {
  const hisense = parseQuery('4K TV MINILED 100U7Q| 100"');
  const tcl = parseQuery('Pantalla TCL 98" QD-MiniLED 4K UHD 98C7L', '472543000012');

  it('exact model wins regardless of spacing/dashes', () => {
    expect(scoreMatch(tcl, 'Televisor TCL 98 C7L 98C-7L')).toMatchObject({ matchedBy: 'model' });
    expect(scoreMatch(tcl, 'Pantalla TCL 98" QD-MiniLED 4K UHD 98C7L')).toEqual({ score: 1, matchedBy: 'model' });
    expect(scoreMatch(parseQuery('Sony XBR-65X855G'), 'Sony 65" XBR65X855G').score).toBe(1);
  });

  it('allows regional suffixes only within the same size + series', () => {
    expect(modelSimilarity('100U7Q', '100U75QG')).toBe(0.7);
    expect(modelSimilarity('100U7Q', '100U8QG')).toBe(0);
    expect(modelSimilarity('100U7Q', '85U7Q')).toBe(0);
    expect(modelSimilarity('UN50U8000HPXPA', 'UN50U8000FPXPA')).toBe(0.8);
    expect(modelSimilarity('WRJ43BKTWW', 'WRJ43BKTWWA')).toBe(0.9);
    const r = scoreMatch(hisense, 'Hisense 100" Class U7 Series Mini-LED QLED 4K Google TV (100U75QG, 2024 Model)');
    expect(r.matchedBy).toBe('model');
    expect(r.score).toBeGreaterThanOrEqual(0.6);
  });

  it('rejects sibling models and other brands', () => {
    expect(scoreMatch(hisense, 'Pantalla Hisense 100" (254 cm) Mini LED UHD 4K HDR10+ 100U8QG').score).toBeLessThan(0.5);
    expect(scoreMatch(tcl, 'Pantalla Samsung 98" (248.92 cm) LED Crystal UHD 4K DU9000').score).toBeLessThan(0.5);
    expect(scoreMatch(hisense, 'Hisense - 100" Class U6 Pro MiniLED QLED UHD 4K HDR Smart Fire TV').score).toBeLessThan(0.5);
  });

  it('short model codes need the brand in the title', () => {
    const ninja = parseQuery('Freidora de aire Ninja AF101');
    expect(scoreMatch(ninja, 'Genuine Long Item Development AF101 Furnace Ignitor').score).toBe(0);
    expect(scoreMatch(ninja, 'Freidora de aire Ninja 3.8 litros Negro AF101').score).toBe(1);
  });

  it('drops accessories that mention the model', () => {
    const ninja = parseQuery('Freidora de aire Ninja AF101');
    expect(scoreMatch(ninja, '8.2 Inch Air Fryer Replacement Tray Compatible with Ninja Air Fryer 4 QT AF101').score).toBe(0);
    expect(scoreMatch(hisense, 'Soporte de pared para TV Hisense 100U7Q').score).toBe(0);
    // ...but product types that merely look like accessory words are fine
    const fridge = parseQuery('Refrigeradora Whirlpool WRJ43BKTWW');
    expect(scoreMatch(fridge, 'Refrigeradora top mount 368 L (13 PCU) WRJ43BKTWW Whirlpool').score).toBe(1);
  });

  it('matches the same store SKU (Unicomer shares them)', () => {
    expect(scoreMatch(tcl, 'Televisor TCL 98 pulgadas', '472543000012')).toEqual({ score: 0.9, matchedBy: 'sku' });
  });

  it('US naming without model: same brand + size + series → name match, lower score', () => {
    const r = scoreMatch(hisense, 'Hisense - 100" Class U7 MiniLED QLED UHD 4K HDR Glare-Free Smart Google TV with Gemini (2026)');
    expect(r.matchedBy).toBe('name');
    expect(r.score).toBeGreaterThanOrEqual(0.6);
    expect(r.score).toBeLessThan(0.7);
    // Same series word but different size
    expect(scoreMatch(hisense, 'Hisense - 85" Class U7 MiniLED QLED UHD 4K').score).toBeLessThan(0.5);
  });

  it('name-only matching when there is no model code', () => {
    const q = parseQuery('Licuadora Oster 10 velocidades vaso de vidrio');
    expect(scoreMatch(q, 'Licuadora Oster de 10 velocidades con vaso de vidrio').score).toBeGreaterThanOrEqual(0.5);
    expect(scoreMatch(q, 'Licuadora Black+Decker 10 velocidades vaso de vidrio').score).toBe(0);
  });

  it('different capacities are different products', () => {
    expect(quantityConflict('Microondas Oster 0.7 pies', 'Microondas Oster de 0.9 pies cúbicos')).toBe(true);
    expect(quantityConflict('iPhone 15 128GB Negro', 'Apple iPhone 15 256 GB')).toBe(true);
    expect(quantityConflict('Aire 12,000 BTU', 'Aire acondicionado 12000 BTU inverter')).toBe(false);
    const q = parseQuery('Microondas Oster 0.7 pies');
    expect(scoreMatch(q, 'Microondas Oster de 0.9 pies cúbicos y capacidad de 25 L').score).toBeLessThan(0.5);
    expect(scoreMatch(q, 'Microondas Oster análogo de 0.7 pies cúbicos negro').score).toBeGreaterThanOrEqual(0.5);
  });
});

describe('search terms and links', () => {
  it('model first, then brand + size', () => {
    expect(searchTerms(parseQuery('4K TV MINILED 100U7Q| 100"'), { country: 'SV' })).toEqual(['100U7Q', 'Hisense 100']);
    expect(searchTerms(parseQuery('4K TV MINILED 100U7Q| 100"'), { country: 'US' })).toEqual(['Hisense 100U7Q', 'Hisense 100 U7']);
    expect(searchTerms(parseQuery('Pantalla TCL 98C7L', '472543000012'), { country: 'SV', sku: true })).toEqual(['98C7L', '472543000012', 'TCL 98']);
  });

  it('US links use brand + size + series', () => {
    const links = usSearchLinks(parseQuery('4K TV MINILED 100U7Q| 100"'));
    expect(links.map((l) => l.store)).toEqual(['amazon', 'bestbuy', 'walmart-us', 'google']);
    expect(links[0].url).toBe('https://www.amazon.com/s?k=Hisense%20100%20U7');
    expect(usSearchLinks(parseQuery('Refrigeradora Whirlpool WRJ43BKTWW'))[2].url).toBe('https://www.walmart.com/search?q=Whirlpool%20WRJ43BKTWW');
  });
});

describe('store search parsers (real, trimmed responses)', () => {
  it('VTEX intelligent search (Siman)', () => {
    const c = parseVtexSearch(json('search-siman.json'), 'https://sv.siman.com');
    expect(c).toHaveLength(2);
    expect(c[0]).toMatchObject({ title: expect.stringContaining('100Q7QG'), price: 1799, regularPrice: 2499, inStock: true });
    expect(c[0].url).toMatch(/^https:\/\/sv\.siman\.com\/pantalla-hisense-100.*\/p$/);
  });

  it('VTEX intelligent search (Walmart SV, out of stock → price null)', () => {
    const [c] = parseVtexSearch(json('search-walmart-sv.json'), 'https://www.walmart.com.sv');
    expect(c.title).toContain('WRJ43BKTWW');
    expect(c.price).toBeNull();
    expect(c.inStock).toBe(false);
  });

  it('Adobe Live Search (Tropigas / La Curacao)', () => {
    const [c] = parseLiveSearch(json('search-unicomer.json'));
    expect(c).toMatchObject({ price: 2419, regularPrice: 3209, sku: '472543000012', inStock: false });
    expect(c.url).toBe('https://www.almacenestropigas.com.sv/televisor-tcl-98-qd-miniled-4k-uhd-98c7l-472543000012/p');
    const cfg = parseLiveSearchConfig(
      'window.LiveSearchPLP({storeDetails: { environmentId: "b0453fee\\u002D9cca", environmentType: "Production", apiKey: "k1", websiteCode: "at_w", storeCode: "at_s", storeViewCode: "at_sv", config: {} } })',
    );
    expect(cfg).toEqual({ environmentId: 'b0453fee-9cca', apiKey: 'k1', websiteCode: 'at_w', storeCode: 'at_s', storeViewCode: 'at_sv' });
  });

  it('Omnisport result grid', () => {
    const c = parseOmnisportSearch(fx('search-omnisport.html'));
    expect(c).toHaveLength(3);
    const h = c.find((x) => x.title.includes('100U7Q'))!;
    expect(h).toMatchObject({ price: 2499, regularPrice: 3155, inStock: true, sku: '4k-tv-miniled-100u7q-100' });
    expect(h.title).toContain('Hisense');
    expect(h.url).toBe('https://www.omnisport.com/productos/4k-tv-miniled-100u7q-100');
  });

  it('Prado (Algolia)', () => {
    const [c] = parsePradoAlgolia(json('search-prado.json'));
    expect(c).toMatchObject({ price: 529, regularPrice: 756.95, sku: '196436' });
    expect(c.url).toContain('prado.com.sv/refrigeradora-automatica-whirlpool-14cp-wrj43bktww');
  });

  it('Office Depot (OCC)', () => {
    const c = parseOfficeDepotSearch(json('search-officedepot.json'));
    expect(c.length).toBeGreaterThan(0);
    expect(c[0].url).toMatch(/^https:\/\/www\.officedepot\.com\.sv\/officedepotSV\/en\/.+\/p\/\d+$/);
    expect(typeof c[0].price).toBe('number');
    expect(c[0].inStock).toBe(true);
  });

  it('PriceSmart (Bloomreach, cents → USD)', () => {
    const c = parseBloomreach(json('search-pricesmart.json'));
    expect(c.length).toBeGreaterThan(0);
    expect(c[0].url).toMatch(/^https:\/\/www\.pricesmart\.com\/es-sv\/producto\/[a-z0-9-]+\/\d+$/);
    expect(c[0].price! % 1).not.toBe(0); // e.g. 749.99, not 74999
    expect(c[0].price!).toBeLessThan(5000);
  });

  it('Best Buy search page (Apollo SSR data)', () => {
    const c = parseBestBuySearch(fx('search-bestbuy.html'));
    const u7 = c.find((x) => x.sku === '6672763')!;
    expect(u7).toMatchObject({ price: 2499.99, title: expect.stringContaining('Class U7') });
    expect(u7.url).toContain('/sku/6672763');
    expect(c.every((x) => x.price != null)).toBe(true);
  });

  it('Best Buy Products API', () => {
    const [c] = parseBestBuyApi({
      products: [{ sku: 6578532, name: 'Hisense - 100" Class U7 Series', salePrice: 1999.99, regularPrice: 2999.99, url: 'https://api.bestbuy.com/click/-/6578532/pdp', modelNumber: '100U75QG', image: 'x.jpg', onlineAvailability: true }],
    });
    expect(c).toMatchObject({ price: 1999.99, regularPrice: 2999.99, sku: '6578532', model: '100U75QG', inStock: true });
  });

  it('Walmart.com (__NEXT_DATA__): new items only, deduped', () => {
    const c = parseWalmartUsSearch(fx('search-walmart-us.html'));
    expect(c.some((x) => /^Restored/.test(x.title))).toBe(false);
    expect(new Set(c.map((x) => x.url)).size).toBe(c.length);
    expect(c[0]).toMatchObject({ price: 658, inStock: true });
    expect(c[0].url).toBe('https://www.walmart.com/ip/Hisense-85-Class-4K-UHD-LED-LCD-Roku-Smart-TV-HDR-R6-Series-85R6E4/3491792460');
    expect(() => parseWalmartUsSearch('<html><div id="px-captcha"></div></html>')).toThrow(/captcha/);
  });
});

describe('rank + searchAll', () => {
  const store = { id: 'x', name: 'X', country: 'SV' as const };
  it('filters, excludes the tracked URL, drops accessories by price, sorts and caps', () => {
    const q = { ...parseQuery('Refrigeradora Whirlpool WRJ43BKTWW'), excludeUrl: 'https://www.x.com/a/?utm=1', price: 529 };
    const cands = [
      { title: 'Refrigeradora Whirlpool WRJ43BKTWW', url: 'https://x.com/a', price: 500 },
      { title: 'Refrigeradora Whirlpool WRJ43BKTWW gris', url: 'https://x.com/b', price: 549 },
      { title: 'Refrigeradora Whirlpool WRJ43BKTWW', url: 'https://x.com/c', price: 529 },
      { title: 'Refrigeradora Whirlpool WRJ43BKTWW', url: 'https://x.com/c?dup=1', price: 529 },
      { title: 'Filtro Whirlpool WRJ43BKTWW', url: 'https://x.com/d', price: 25 },
      { title: 'Refrigeradora Mabe RMA250', url: 'https://x.com/e', price: 400 },
    ];
    const r = rank(q, cands, store);
    expect(r.map((m) => m.url)).toEqual(['https://x.com/c', 'https://x.com/b']);
  });

  it('runs providers with limited concurrency, reports progress and errors, skips the excluded store', async () => {
    let running = 0;
    let peak = 0;
    const mk = (id: string, country: 'SV' | 'US', result: { matches: MarketMatch[]; error?: string }): SearchProvider => ({
      id,
      name: id.toUpperCase(),
      country,
      async search() {
        running++;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 10));
        running--;
        return result;
      },
    });
    const m = (store: string, score: number, price: number, country: 'SV' | 'US' = 'SV'): MarketMatch => ({
      store, storeName: store, country, title: 't', url: 'u' + store + price, price, matchedBy: 'model', score,
    });
    const providers = [
      mk('a', 'SV', { matches: [m('a', 0.9, 300)] }),
      mk('b', 'SV', { matches: [m('b', 1, 400)] }),
      mk('c', 'SV', { matches: [], error: 'HTTP 403' }),
      mk('d', 'SV', { matches: [m('d', 0.9, 250)] }),
      mk('e', 'SV', { matches: [m('e', 1, 1)] }),
      mk('f', 'US', { matches: [m('f', 0.6, 2000, 'US')] }),
      { id: 'g', name: 'G', country: 'SV', search: () => Promise.reject(new Error('boom')) } as SearchProvider,
    ];
    const progress: number[] = [];
    const r = await searchAll({ ...parseQuery('x'), excludeStore: 'e' }, { providers, onProgress: (d, n) => progress.push(d * 100 + n) });
    expect(peak).toBeLessThanOrEqual(4);
    expect(progress).toEqual([106, 206, 306, 406, 506, 606]);
    expect(r.sv.map((x) => x.store)).toEqual(['b', 'd', 'a']);
    expect(r.us.map((x) => x.store)).toEqual(['f']);
    expect(r.errors).toHaveLength(2);
    expect(r.errors).toEqual(expect.arrayContaining([{ store: 'C', error: 'HTTP 403' }, { store: 'G', error: 'boom' }]));
    const svOnly = await searchAll(parseQuery('x'), { providers, countries: ['SV'] });
    expect(svOnly.us).toEqual([]);
  });
});
