import { describe, expect, it } from 'vitest';
import { isKnownPhoto, modelPhotos, storePhotos } from '../shared/photos';
import type { MarketMatch, MarketScan, Product } from '../shared/types';
import { N, autoFit, initials, measure, photoTone } from '../src/look';

const product = {
  image: 'https://a.test/1.jpg',
  listings: [
    { image: 'https://a.test/1.jpg?w=300', images: ['https://a.test/1.jpg', 'https://a.test/2.jpg'] },
    { image: 'https://b.test/x.png' },
  ],
} as unknown as Pick<Product, 'image' | 'listings'>;

const match = (image: string, matchedBy: MarketMatch['matchedBy'], score: number) =>
  ({ store: 's', storeName: 'S', country: 'SV', title: 't', url: 'https://s.test', price: 1, image, matchedBy, score }) as MarketMatch;
const scan = {
  query: { model: 'X1', sku: null, name: 'n', brand: null },
  scannedAt: '',
  sv: [match('https://c.test/model.jpg', 'model', 0.9), match('https://c.test/guess.jpg', 'name', 0.5), match('https://a.test/2.jpg?v=2', 'sku', 1)],
  us: [match('https://d.test/us.jpg', 'name', 0.9)],
  errors: [],
} as MarketScan;

describe('header photo candidates', () => {
  it('lists each store photo once, ignoring query strings', () => {
    expect(storePhotos(product)).toEqual(['https://a.test/1.jpg', 'https://a.test/2.jpg', 'https://b.test/x.png']);
  });
  it('takes other stores’ photos only for confident matches, without repeating own photos', () => {
    expect(modelPhotos(product, scan)).toEqual(['https://c.test/model.jpg', 'https://d.test/us.jpg']);
    expect(modelPhotos(product, null)).toEqual([]);
  });
  it('accepts only known photos', () => {
    expect(isKnownPhoto(product, scan, 'https://c.test/model.jpg')).toBe(true);
    expect(isKnownPhoto(product, scan, 'https://a.test/1.jpg?w=999')).toBe(true);
    expect(isKnownPhoto(product, scan, 'https://c.test/guess.jpg')).toBe(false);
    expect(isKnownPhoto(product, null, 'https://evil.test/a.jpg')).toBe(false);
  });
});

/** N×N RGBA buffer: `bg` everywhere, `fg` inside the centre square of side `inner`. */
function sample(bg: [number, number, number], fg: [number, number, number], inner = 24) {
  const d = new Uint8ClampedArray(N * N * 4);
  const lo = (N - inner) / 2;
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const c = x >= lo && x < lo + inner && y >= lo && y < lo + inner ? fg : bg;
      d.set([...c, 255], (y * N + x) * 4);
    }
  return d;
}

describe('photo look', () => {
  it('spots a packshot on white and shows it whole, with dark buttons', () => {
    const look = measure(sample([255, 255, 255], [20, 20, 30]), 1000, 1000);
    expect(look.solid).toBe(true);
    expect(look.bg).toBe('#ffffff');
    expect(autoFit(look, 0.7)).toBe('contain');
    expect(photoTone(look, 'contain')).toBe('light');
  });
  it('fills the header with a busy photo, unless it is far too wide', () => {
    const d = sample([30, 30, 40], [200, 120, 60], 40);
    for (let x = 0; x < N; x += 2) d.set([220, 200, 30, 255], x * 4); // a busy top row
    const look = measure(d, 1200, 1200);
    expect(look.solid).toBe(false);
    expect(autoFit(look, 0.7)).toBe('cover');
    expect(autoFit({ ...look, w: 1600, h: 900 }, 0.7)).toBe('contain');
    expect(photoTone(look, 'cover')).toBe('dark');
  });
  it('without a sample, fills the header and keeps light buttons', () => {
    expect(autoFit(null, 0.7)).toBe('cover');
    expect(photoTone(null, 'cover')).toBe('dark');
  });
});

describe('avatar initials', () => {
  it('uses the first and last name, or the email', () => {
    expect(initials('Franklin José Pérez')).toBe('FP');
    expect(initials('ana')).toBe('AN');
    expect(initials(null, 'f.v-97@example.com')).toBe('FV');
    expect(initials('  ', '')).toBe('?');
  });
});
