import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { magentoGallery, parsePrice, uniqueImages } from '../server/extract';
import { adapterFor, normalizeUrl } from '../server/stores';
import { parsePricesmartProduct, pricesmartSku } from '../server/stores/pricesmart';
import { parseVtexProduct, vtexSlug } from '../server/stores/vtex';

const fx = (f: string) => readFileSync(new URL('./fixtures/' + f, import.meta.url), 'utf8');

describe('parsePrice', () => {
  it.each([
    ['$2,399.00', 2399],
    ['US$ 1.299,99', 1299.99],
    ['2399', 2399],
    ['$12,99', 12.99],
    ['1.299', 1299],
    ['409.003501', 409],
    [429.99, 429.99],
    ['', null],
    ['Agotado', null],
    [0, null],
  ])('%s → %s', (input, out) => expect(parsePrice(input)).toBe(out));
});

describe('store parsers (real fixtures)', () => {
  it('Tropigas: TCL 98" with old price', () => {
    const url = 'https://www.almacenestropigas.com.sv/televisor-tcl-98-qd-miniled-4k-uhd-98c7l-472543000012/p';
    const x = adapterFor(url).parseHtml!(fx('tropigas-1.html'), url);
    expect(x.price).toBe(2419);
    expect(x.regularPrice).toBe(3209);
    expect(x.title).toMatch(/TCL 98/);
    expect(x.inStock).toBe(true);
    expect(x.image).toMatch(/^https:\/\/www\.almacenestropigas\.com\.sv\/media\//);
  });
  it('La Curacao', () => {
    const url = 'https://www.lacuracaonline.com/elsalvador/x/p';
    const x = adapterFor(url).parseHtml!(fx('curacao-1.html'), url);
    expect(x.price).toBeGreaterThan(0);
    expect(x.regularPrice ?? Infinity).toBeGreaterThan(x.price!);
    expect(x.title).toBeTruthy();
  });
  it('Prado: JSON-LD ListPrice vs SalePrice', () => {
    const url = 'https://www.prado.com.sv/pantalla-mini-led-4k-samsung-50-pulgadas-un50m70hapxp-201334';
    const x = adapterFor(url).parseHtml!(fx('prado-1.html'), url);
    expect(x.price).toBe(409);
    expect(x.regularPrice).toBe(949.95);
    expect(x.sku).toBe('201334');
  });
  it('Omnisport: meta price + "Regular" strikethrough', () => {
    const url = 'https://www.omnisport.com/productos/4k-tv-85nu850-85';
    const x = adapterFor(url).parseHtml!(fx('omnisport-1.html'), url);
    expect(x.price).toBe(999);
    expect(x.regularPrice).toBe(1630);
    expect(x.inStock).toBe(true);
  });
  it('Omnisport archived snapshot', () => {
    const url = 'https://www.omnisport.com/productos/refrigeradora-inverter-rt35dg5224s9ap-13';
    const x = adapterFor(url).parseHtml!(fx('omnisport-archive.html'), url);
    expect(x.price).toBe(469);
  });
  it('Office Depot', () => {
    const url = 'https://www.officedepot.com.sv/officedepotSV/en/Archivadores/ARCHIVADOR-OFFICE-DEPOT-T-C/p/1203000020';
    const x = adapterFor(url).parseHtml!(fx('officedepot-1.html'), url);
    expect(x.price).toBe(2.25);
  });
  it('Siman VTEX API', () => {
    const x = parseVtexProduct(JSON.parse(fx('siman-api-1.json'))[0]);
    expect(x.price).toBe(1699);
    expect(x.regularPrice).toBe(2499);
    expect(x.inStock).toBe(true);
  });
  it('Walmart VTEX out of stock', () => {
    const x = parseVtexProduct(JSON.parse(fx('walmart-api-oos.json'))[0]);
    expect(x.price).toBeNull();
    expect(x.inStock).toBe(false);
  });
  it('PriceSmart API (SV club price)', () => {
    const r = JSON.parse(fx('pricesmart-1.json')).data.products.results[0];
    const x = parsePricesmartProduct(r);
    expect(x.price).toBe(429.99);
    expect(x.regularPrice).toBeNull();
    expect(x.sku).toBe('525860');
  });
});

describe('urls', () => {
  it('identifies stores', () => {
    expect(adapterFor('https://sv.siman.com/a/p').info.id).toBe('siman');
    expect(adapterFor('https://www.walmart.com.sv/a/p').info.id).toBe('walmart');
    expect(adapterFor('https://example.com/x').info.id).toBe('generic');
  });
  it('extracts slugs/skus', () => {
    expect(vtexSlug('https://sv.siman.com/tv-led-98-105266645/p')).toBe('tv-led-98-105266645');
    expect(pricesmartSku('https://www.pricesmart.com/es-sv/producto/tcl-50s551g-525860/525860')).toBe('525860');
  });
  it('normalizes shared text', () => {
    expect(normalizeUrl('Mira esta tele https://sv.siman.com/tv/p?utm_source=wa&x=1 !')).toBe('https://sv.siman.com/tv/p?x=1');
    expect(normalizeUrl('www.prado.com.sv/abc')).toBe('https://www.prado.com.sv/abc');
    expect(normalizeUrl('hola')).toBeNull();
  });
});

describe('product photos', () => {
  it('keeps every gallery photo from the VTEX API, main one first', () => {
    const x = parseVtexProduct(JSON.parse(fx('siman-api-1.json'))[0]);
    expect(x.images!.length).toBeGreaterThan(1);
    expect(x.images![0]).toBe(x.image);
  });

  it('reads all PriceSmart localized images', () => {
    const r = JSON.parse(fx('pricesmart-1.json')).data.products.results[0];
    const x = parsePricesmartProduct(r);
    expect(x.images!.length).toBeGreaterThan(1);
    expect(new Set(x.images).size).toBe(x.images!.length);
  });

  it('dedupes photos that differ only by cache-busting query strings', () => {
    expect(uniqueImages(['https://a.com/1.jpg?v=1', 'https://a.com/1.jpg?v=2', undefined, 'data:x', 'https://a.com/2.jpg'])).toEqual([
      'https://a.com/1.jpg?v=1',
      'https://a.com/2.jpg',
    ]);
    expect(uniqueImages([])).toBeUndefined();
  });

  it('parses the Magento gallery init JSON', () => {
    const html = '<script type="text/x-magento-init">{"[data-gallery-role=gallery-placeholder]":{"mage/gallery/gallery":{"data":[{"thumb":"t.jpg","img":"i.jpg","full":"https:\\/\\/s.com\\/media\\/a.jpg"},{"full":"https:\\/\\/s.com\\/media\\/b.jpg"}]}}}</script>';
    expect(magentoGallery(html, 'https://s.com/p')).toEqual(['https://s.com/media/a.jpg', 'https://s.com/media/b.jpg']);
  });

  it('a store page with only one photo still reports it in the list', () => {
    const url = 'https://www.lacuracaonline.com/elsalvador/x.html';
    const x = adapterFor(url).parseHtml!(fx('curacao-1.html'), url);
    expect(x.images).toEqual([x.image]);
  });
});
