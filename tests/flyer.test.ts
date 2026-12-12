import { describe, expect, it } from 'vitest';
import { pickBestListing, summarize, withOfferEnds } from '../shared/analysis';
import { parseFlyerText } from '../shared/flyer';
import { contactLabel, isOfferExpired, normalizeContact, parseManualInput } from '../shared/manual';
import type { Listing } from '../shared/types';

const TODAY = new Date('2026-12-12T18:00:00Z');

// What Tesseract (spa + eng, automatic layout) actually read from a seller's promo image: white text on black,
// cents as superscript ("$1,275.°°" came out as "$1,275.%").
const JBL = `TEATRO
N

BAR 1300 MK2

hasta 2460W de potencia

OFERTA $1,275.%

regular $1,399.°

promoción válida del 04 al 24 de diciembre 2026 o
mientras duren existencias

Barra de sonido de 11.1.4 canales
subwoofer inalámbrico de 260 mm (10")
con altavoces inalámbricos extraibles.
sonido envolvente 3D con una altura dinámica e
inmersiva.
auténtico sonido Dolby Atmos? y DTS: X.
MultiBeam 3.0. Pure Voice 2.0
Compatible con HDMI-in y eARC
Conexión por Wifi
conexiones Bluetooth 5.3 Óptica, USB, HDMI ARC
Reproducción inalámbrica de música mediante
bluetooth`;

describe('reading a flyer', () => {
  it('finds the offer, the regular price, the end date and the model', () => {
    const d = parseFlyerText(JBL, TODAY);
    expect(d.price).toBe(1275);
    expect(d.regularPrice).toBe(1399);
    expect(d.validUntil).toBe('2026-12-24');
    expect(d.title).toBe('BAR 1300 MK2');
    expect(d.prices.map((p) => [p.value, p.role])).toEqual([
      [1275, 'offer'],
      [1399, 'regular'],
    ]);
  });

  it('reads superscript cents written as degrees ("$1,399.°")', () => {
    expect(parseFlyerText('OFERTA $1,275.°°\nregular $1,399.°', TODAY)).toMatchObject({ price: 1275, regularPrice: 1399 });
  });

  it('ignores background noise that looks like a price glued to a % sign', () => {
    expect(parseFlyerText('$83335% pan\nregular $1,399.°\nOFERTA $1,275', TODAY)).toMatchObject({ price: 1275, regularPrice: 1399 });
  });

  it('labels each price on a shared line by the word right before it', () => {
    const d = parseFlyerText('Antes $15.50 ahora $12.99', TODAY);
    expect([d.price, d.regularPrice]).toEqual([12.99, 15.5]);
  });

  it('takes the label from the line above and reads an OCR "S" as "$"', () => {
    const d = parseFlyerText('OFERTA\nS1,275.00\nregular S1,399.00\nSamsung A15 128GB', TODAY);
    expect([d.price, d.regularPrice]).toEqual([1275, 1399]);
    expect(d.title).toBe('Samsung A15 128GB');
  });

  it('does not read an "S" inside words or model codes as a price', () => {
    expect(parseFlyerText('Galaxy S24 Ultra\n$899', TODAY).prices.map((p) => p.value)).toEqual([899]);
  });

  it('treats two unlabeled prices as antes / ahora, and one as the price', () => {
    expect(parseFlyerText('$45\n$39.99', TODAY)).toMatchObject({ price: 39.99, regularPrice: 45 });
    expect(parseFlyerText('Audífonos\n$25', TODAY)).toMatchObject({ price: 25, regularPrice: null });
  });

  it('never keeps a "regular" price that is not higher than the offer', () => {
    expect(parseFlyerText('Oferta $50\nRegular $40', TODAY)).toMatchObject({ price: 50, regularPrice: null });
  });

  it('reads thousands with a dot and ignores numbers without a currency sign', () => {
    const d = parseFlyerText('Refri 18 pies 2 puertas\nSolo $ 1.099\n10 años de garantía', TODAY);
    expect(d.price).toBe(1099);
    expect(d.prices).toHaveLength(1);
  });

  it('dates: numeric only on validity lines, and a date long past this year means next year', () => {
    expect(parseFlyerText('Válido hasta 31/12', TODAY).validUntil).toBe('2026-12-31');
    expect(parseFlyerText('Barra 11/1/4 canales', TODAY).validUntil).toBeNull();
    expect(parseFlyerText('promo hasta el 5 de enero', TODAY).validUntil).toBe('2027-01-05');
    expect(parseFlyerText('del 1 al 15 dic. 2026', TODAY).validUntil).toBe('2026-12-15');
  });

  it('suggests contacts: Salvadoran WhatsApp numbers, @instagram and links (not e-mails)', () => {
    const d = parseFlyerText('Pedidos al 7012-3456 o @tienda.sv\nventas@tienda.com\nhttps://facebook.com/tienda', TODAY);
    expect(d.contacts).toEqual(['https://wa.me/50370123456', 'https://facebook.com/tienda', 'https://www.instagram.com/tienda.sv']);
  });

  it('copes with empty text', () => {
    expect(parseFlyerText('', TODAY)).toMatchObject({ price: null, regularPrice: null, title: null, validUntil: null, prices: [] });
  });
});

describe('manual store input', () => {
  it('turns a phone number, @usuario or a bare domain into a link', () => {
    expect(normalizeContact('7012 3456')).toBe('https://wa.me/50370123456');
    expect(normalizeContact('+503 7012-3456')).toBe('https://wa.me/50370123456');
    expect(normalizeContact('@tienda.sv')).toBe('https://www.instagram.com/tienda.sv');
    expect(normalizeContact('facebook.com/marketplace/item/123?mibextid=abc')).toBe('https://facebook.com/marketplace/item/123');
    expect(normalizeContact('')).toBe('');
  });

  it('refuses anything that is not an http(s) link', () => {
    expect(normalizeContact('javascript:alert(1)')).toBeNull();
    expect(normalizeContact('data:text/html,hola')).toBeNull();
    expect(normalizeContact('no es un enlace')).toBeNull();
  });

  it('labels the contact button by site', () => {
    expect(contactLabel('https://wa.me/50370123456')).toBe('WhatsApp');
    expect(contactLabel('https://www.instagram.com/tienda')).toBe('Instagram');
    expect(contactLabel('https://www.facebook.com/marketplace/item/1')).toBe('Marketplace');
    expect(contactLabel('https://tienda.com/x')).toBe('tienda.com');
  });

  it('validates the form', () => {
    expect(parseManualInput({ storeName: ' Por  Todo SV ', link: '7012-3456', price: '1,275', regularPrice: 1399, validUntil: '2026-12-24' })).toEqual({
      storeName: 'Por Todo SV',
      url: 'https://wa.me/50370123456',
      price: 1275,
      regularPrice: 1399,
      validUntil: '2026-12-24',
    });
    expect(parseManualInput({ storeName: 'X', price: 10, regularPrice: 8 })).toMatchObject({ regularPrice: null, url: '' });
    expect(parseManualInput({ storeName: '', price: 10 })).toHaveProperty('error');
    expect(parseManualInput({ storeName: 'X', price: 0 })).toHaveProperty('error');
    expect(parseManualInput({ storeName: 'X', price: 'abc' })).toHaveProperty('error');
    expect(parseManualInput({ storeName: 'X', price: 10, validUntil: '24/12/2026' })).toHaveProperty('error');
    expect(parseManualInput({ storeName: 'X', price: 10, link: 'javascript:alert(1)' })).toHaveProperty('error');
  });
});

describe('an offer that ended', () => {
  const at = '2026-12-05T18:00:00.000Z';
  const base = {
    url: '', title: undefined, currentPrice: 0, regularPrice: null, inStock: true, lastCheckedAt: at, lastSuccessAt: at,
    lastError: null, consecutiveFailures: 0, backfill: { status: 'skipped' as const }, addedAt: at,
  };
  const manual: Listing = { ...base, id: 'm', store: 'manual', storeName: 'Por Todo SV', kind: 'manual', currentPrice: 1275, validUntil: '2026-12-24' };
  const web: Listing = { ...base, id: 'w', store: 'siman', storeName: 'Siman', currentPrice: 1399 };
  const histories = {
    m: [{ t: at, p: 1275, r: 1399, s: true, src: 'manual' as const }],
    w: [{ t: at, p: 1399, s: true, src: 'scrape' as const }],
  };

  it('counts until its last day (El Salvador time) and stops after', () => {
    expect(isOfferExpired(manual, new Date('2026-12-25T05:00:00Z'))).toBe(false); // still the 24th in SV
    expect(isOfferExpired(manual, new Date('2026-12-25T07:00:00Z'))).toBe(true);
    expect(isOfferExpired(web, new Date('2027-06-01'))).toBe(false);
  });

  it('is the best price while valid, and stops counting once it ends', () => {
    expect(pickBestListing([manual, web], new Date('2026-12-20'))?.id).toBe('m');
    expect(pickBestListing([manual, web], new Date('2026-12-26'))?.id).toBe('w');
    expect(summarize([manual], { m: histories.m }, new Date('2026-12-20')).bestPrice).toBe(1275);
    expect(summarize([manual], { m: histories.m }, new Date('2026-12-26')).bestPrice).toBeNull();
  });

  it('stops the chart from carrying the price, without touching the stored history', () => {
    const shown = withOfferEnds([manual], histories, new Date('2026-12-26'));
    expect(shown.m.at(-1)).toMatchObject({ t: '2026-12-25T18:00:00.000Z', p: null });
    expect(histories.m).toHaveLength(1);
    expect(withOfferEnds([manual], histories, new Date('2026-12-20'))).toBe(histories);
  });
});
