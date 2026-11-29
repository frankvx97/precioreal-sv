import { describe, expect, it } from 'vitest';
import { assess, dailyBest, summarize } from '../shared/analysis';
import type { Listing, PricePoint } from '../shared/types';

const NOW = new Date('2026-11-19T18:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
/** Build a history from [daysAgo, price] pairs. */
const hist = (pairs: [number, number | null][], r?: number): PricePoint[] => pairs.map(([d, p]) => ({ t: daysAgo(d), p, r, src: 'scrape' as const }));

describe('dailyBest', () => {
  it('carries prices forward and picks the cheapest store', () => {
    const s = dailyBest({ a: hist([[10, 100], [5, 90]]), b: hist([[8, 95]]) }, NOW);
    expect(s.length).toBe(11);
    expect(s[0].price).toBe(100);
    expect(s[2].price).toBe(95); // b starts
    expect(s[s.length - 1].price).toBe(90);
    expect(s[s.length - 1].listingId).toBe('a');
  });
  it('treats null (unavailable) as no price', () => {
    const s = dailyBest({ a: hist([[3, 100], [1, null]]) }, NOW);
    expect(s[s.length - 1].price).toBeNull();
  });
});

describe('assess', () => {
  it('flags inflated-then-discounted prices (Black Friday trick)', () => {
    // ~$2000 for months, raised to $2600 three weeks ago, now "on sale" for $2100.
    const h = hist([[170, 2000], [120, 1990], [60, 2000], [21, 2600], [1, 2100]]);
    const a = assess(dailyBest({ a: h }, NOW), 2600, NOW);
    expect(a.verdict).toBe('inflated');
  });
  it('flags a claimed discount that matches the usual price', () => {
    const h = hist([[100, 1000], [50, 1000], [0, 1000]]);
    const a = assess(dailyBest({ a: h }, NOW), 1400, NOW);
    expect(a.verdict).toBe('fake_sale');
    expect(a.claimedDiscountPct).toBeCloseTo(0.2857, 3);
  });
  it('recognises a real all-time low', () => {
    const h = hist([[200, 1000], [100, 950], [40, 980], [0, 800]]);
    const a = assess(dailyBest({ a: h }, NOW), 1000, NOW);
    expect(a.verdict).toBe('all_time_low');
  });
  it('says good when below 90-day median but not a record', () => {
    const h = hist([[200, 700], [150, 1000], [0, 900]]);
    const a = assess(dailyBest({ a: h }, NOW), null, NOW);
    expect(a.verdict).toBe('good');
  });
  it('says high when above usual', () => {
    const h = hist([[100, 1000], [0, 1100]]);
    expect(assess(dailyBest({ a: h }, NOW), null, NOW).verdict).toBe('high');
  });
  it('needs some history before judging', () => {
    const h = hist([[2, 1000], [0, 900]]);
    expect(assess(dailyBest({ a: h }, NOW), 1200, NOW).verdict).toBe('insufficient');
  });
});

describe('summarize', () => {
  it('reports previous price and best store', () => {
    const l = (id: string, price: number, storeName: string): Listing => ({
      id, url: '', store: id, storeName, currentPrice: price, regularPrice: null, inStock: true, lastCheckedAt: null, lastSuccessAt: null,
      lastError: null, consecutiveFailures: 0, backfill: { status: 'done' }, addedAt: '',
    });
    const s = summarize([l('a', 2300, 'Siman'), l('b', 2419, 'Tropigas')], { a: hist([[30, 2400], [2, 2300]]), b: hist([[30, 2419]]) }, NOW);
    expect(s.bestPrice).toBe(2300);
    expect(s.bestStoreName).toBe('Siman');
    expect(s.previousPrice).toBe(2400);
    expect(s.minPrice).toBe(2300);
  });
});

describe('exaggerated claims', () => {
  it('flags "-28%" when the real discount is ~2% (Omnisport fridge case)', () => {
    const h = hist([[540, 479], [480, 529], [473, 499], [400, 519], [350, 459], [278, 499], [192, 449], [163, 529], [104, 469], [0, 459]]);
    const a = assess(dailyBest({ a: h }, NOW), 640, NOW);
    expect(a.verdict).toBe('fake_sale');
    expect(a.text).toMatch(/Nunca hemos visto/);
  });
  it('keeps all-time-low verdict but mentions the exaggeration', () => {
    const h = hist([[200, 1000], [100, 1000], [0, 950]]);
    const a = assess(dailyBest({ a: h }, NOW), 1600, NOW);
    expect(a.verdict).toBe('all_time_low');
    expect(a.text).toMatch(/anuncia -41%/);
  });
});
