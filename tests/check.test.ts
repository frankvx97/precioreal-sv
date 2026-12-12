import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Product, ScrapeResult } from '../shared/types';

// Scraper and notifications are mocked: these tests cover the compare + schedule flow, not the stores.
const prices: Record<string, number | null> = {};
vi.mock('../server/stores', () => ({
  scrapeUrl: async (url: string): Promise<ScrapeResult> =>
    prices[url] === undefined
      ? { ok: false, url, store: 'x', storeName: 'X', error: 'HTTP 503' }
      : { ok: true, url, store: 'x', storeName: 'X', price: prices[url], inStock: prices[url] != null },
  adapterFor: () => ({}),
}));
const sent: { title: string; body: string }[] = [];
vi.mock('../server/notify', () => ({ notify: async (_u: unknown, n: { title: string; body: string }[]) => void sent.push(...n) }));

const { setDB, memoryKV, forUser, saveProduct, getProduct, getChecks, saveSettings, DEFAULT_SETTINGS } = await import('../server/db');
const USER = '0b7c1d2e-1111-4a4a-9b9b-000000000001';
const u = () => forUser(USER);
const { checkProduct, runCron } = await import('../server/tracker');

const listing = (id: string, url: string, price: number, checkedAt: string) => ({
  id, url, store: 'x', storeName: id, currentPrice: price, regularPrice: null, inStock: true,
  lastCheckedAt: checkedAt, lastSuccessAt: checkedAt, lastError: null, consecutiveFailures: 0,
  backfill: { status: 'skipped' as const }, addedAt: checkedAt,
});
const product = (extra: Partial<Product> = {}): Product => ({
  id: 'p1', name: 'TV', alerts: [], createdAt: '2026-01-01T00:00:00Z', updatedAt: '',
  listings: [listing('Siman', 'https://a/1', 500, '2026-12-01T00:00:00Z'), listing('Prado', 'https://b/1', 520, '2026-12-01T00:00:00Z')],
  ...extra,
});

beforeEach(() => {
  setDB({ products: memoryKV(), history: memoryKV(), meta: memoryKV() });
  for (const k of Object.keys(prices)) delete prices[k];
  sent.length = 0;
});

describe('manual refresh', () => {
  it('reports same price vs changed, per store, and logs the check', async () => {
    const p = product();
    await saveProduct(u(), p);
    prices['https://a/1'] = 450;
    prices['https://b/1'] = 520;
    await checkProduct(u(), p, { trigger: 'manual' });
    expect(p.lastCheck?.trigger).toBe('manual');
    expect(p.lastCheck?.results.map((r) => [r.storeName, r.status, r.before, r.after])).toEqual([
      ['Siman', 'down', 500, 450],
      ['Prado', 'same', 520, 520],
    ]);
    expect((await getChecks(u(), 'p1')).length).toBe(1);
  });
  it('keeps the old price and flags the error when the store cannot be read', async () => {
    const p = product();
    prices['https://b/1'] = 520;
    await checkProduct(u(), p, { listingIds: [p.listings[0].id] });
    expect(p.lastCheck?.results).toHaveLength(1);
    expect(p.lastCheck?.results[0]).toMatchObject({ status: 'error', before: 500, after: 500, error: 'HTTP 503' });
  });
  it('"any change" alert notifies', async () => {
    const p = product({ alerts: [{ id: 'a', type: 'price_change', enabled: true, createdAt: '' }] });
    prices['https://a/1'] = 500;
    prices['https://b/1'] = 499;
    await checkProduct(u(), p);
    expect(sent.map((n) => n.body)).toEqual(['Prado: $520 → $499']);
  });
});

describe('cron honours the frequency', () => {
  it('skips products whose schedule is not due, checks the rest', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-05T00:00:00Z')); // 4 days after the last check
    prices['https://a/1'] = 500;
    prices['https://b/1'] = 520;
    await saveProduct(u(), product({ id: 'daily' }));
    await saveProduct(u(), product({ id: 'weekly', schedule: { mode: 'auto', every: 1, unit: 'week' } }));
    await saveProduct(u(), product({ id: 'manual', schedule: { mode: 'manual', every: 1, unit: 'day' } }));
    await saveSettings(u(), { ...DEFAULT_SETTINGS, defaultSchedule: { mode: 'auto', every: 3, unit: 'day' } });
    const r = await runCron(Date.now() + 60_000, { log: () => {} });
    expect(r.checked).toBe(1);
    expect((await getProduct(u(), 'daily'))?.lastCheck?.trigger).toBe('auto');
    expect((await getProduct(u(), 'weekly'))?.lastCheck).toBeUndefined();
    expect((await getProduct(u(), 'manual'))?.lastCheck).toBeUndefined();
    vi.useRealTimers();
  });
});
