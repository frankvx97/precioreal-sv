import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Product, ScrapeResult } from '../shared/types';

// ---- mocks: Identity (who is calling), stores (no network; count every page opened), notifications ----
let caller: { id: string; email: string } | null = null;
vi.mock('@netlify/identity', () => ({ getUser: async () => caller }));

const prices: Record<string, number> = {};
const scraped: string[] = [];
vi.mock('../server/stores', async (orig) => ({
  ...(await orig<typeof import('../server/stores')>()),
  scrapeUrl: async (url: string): Promise<ScrapeResult> => {
    scraped.push(url);
    return prices[url] === undefined
      ? { ok: false, url, store: 'x', storeName: 'X', error: 'HTTP 503' }
      : { ok: true, url, store: 'x', storeName: 'X', title: 'Producto', price: prices[url], inStock: true };
  },
}));
vi.mock('../server/notify', async (orig) => ({
  ...(await orig<typeof import('../server/notify')>()),
  notify: async () => {},
}));

// The API starts the background worker with fetch: record what it asked for.
const worker: { task: string; steps?: string[] }[] = [];
vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
  if (init?.body) worker.push(JSON.parse(String(init.body)));
  return new Response(null, { status: 202 });
});

const db = await import('../server/db');
const { runCron } = await import('../server/tracker');
const apiPath = '../netlify/functions/api.mts';
const { default: api } = (await import(apiPath)) as { default: (req: Request, ctx: unknown) => Promise<Response> };

const ANA = { id: 'aaaaaaaa-0000-4000-8000-000000000001', email: 'ana@example.com' };
const ctx = { waitUntil: () => {} } as any;
const u = () => db.forUser(ANA.id);

async function call(method: string, path: string, body?: unknown) {
  caller = ANA;
  const res = await api(
    new Request('https://precioreal.test/api' + path, {
      method,
      headers: { 'content-type': 'application/json', origin: 'https://precioreal.test' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    ctx,
  );
  return { status: res.status, data: await res.json() };
}

/** El Salvador's calendar day, `offset` days from today. */
const svDay = (offset = 0) => new Date(Date.now() - 6 * 3_600_000 + offset * 86400_000).toISOString().slice(0, 10);

const webProduct = (): Product => {
  const at = new Date(Date.now() - 3 * 86400_000).toISOString();
  return {
    id: 'p1', name: 'JBL Bar 1300 MK2', alerts: [], createdAt: at, updatedAt: at,
    listings: [{
      id: 'w1', url: 'https://sv.siman.com/jbl', store: 'siman', storeName: 'Siman', currentPrice: 1399, regularPrice: null,
      inStock: true, lastCheckedAt: at, lastSuccessAt: at, lastError: null, consecutiveFailures: 0,
      backfill: { status: 'skipped' }, addedAt: at,
    }],
  };
};

const FLYER = { storeName: 'Por Todo SV', link: '7012-3456', price: 1275, regularPrice: 1399, validUntil: svDay(10), title: 'BAR 1300 MK2' };

beforeEach(() => {
  db.setDB({ products: db.memoryKV(), history: db.memoryKV(), meta: db.memoryKV() });
  for (const k of Object.keys(prices)) delete prices[k];
  scraped.length = 0;
  worker.length = 0;
  caller = null;
});

describe('adding a store without a website', () => {
  it('adds it to an existing product with the flyer price, without opening any page', async () => {
    await db.saveProduct(u(), webProduct());
    const r = await call('POST', '/products', { productId: 'p1', manual: FLYER });
    expect(r.status).toBe(201);
    const l = (r.data as Product).listings[1];
    expect(l).toMatchObject({
      kind: 'manual', store: 'manual', storeName: 'Por Todo SV', url: 'https://wa.me/50370123456',
      currentPrice: 1275, regularPrice: 1399, validUntil: FLYER.validUntil, backfill: { status: 'skipped' },
    });
    expect((r.data as Product).summary).toMatchObject({ bestPrice: 1275, bestStoreName: 'Por Todo SV' });
    expect(await db.getHistory(u(), l.id)).toMatchObject([{ p: 1275, r: 1399, src: 'manual' }]);
    expect(scraped).toEqual([]);
    expect(worker).toEqual([]); // nothing to search: the product already exists
  });

  it('creates a new product from the flyer and looks for the same model in other stores', async () => {
    const r = await call('POST', '/products', { manual: FLYER });
    expect(r.status).toBe(201);
    expect((r.data as Product).name).toBe('BAR 1300 MK2');
    expect(worker).toMatchObject([{ task: 'discover', steps: ['market'] }]);
    const named = await call('POST', '/products', { name: 'JBL Bar 1300', manual: FLYER });
    expect((named.data as Product).name).toBe('JBL Bar 1300');
  });

  it('rejects bad input', async () => {
    expect((await call('POST', '/products', { manual: { ...FLYER, storeName: ' ' } })).status).toBe(400);
    expect((await call('POST', '/products', { manual: { ...FLYER, price: 0 } })).status).toBe(400);
    expect((await call('POST', '/products', { manual: { ...FLYER, link: 'javascript:alert(1)' } })).data.error).toMatch(/enlace/);
    expect((await call('POST', '/products', { url: 'https://sv.siman.com/x', manual: FLYER })).status).toBe(400);
    expect(await db.listProducts(u())).toEqual([]);
  });

  it('respects the stores-per-product limit', async () => {
    await db.saveProduct(u(), webProduct());
    for (let i = 0; i < 5; i++) expect((await call('POST', '/products', { productId: 'p1', manual: FLYER })).status).toBe(201);
    expect((await call('POST', '/products', { productId: 'p1', manual: FLYER })).status).toBe(409);
  });
});

describe('keeping a manual store up to date', () => {
  async function withManual() {
    await db.saveProduct(u(), webProduct());
    const p = (await call('POST', '/products', { productId: 'p1', manual: FLYER })).data as Product;
    return p.listings[1].id;
  }

  it('"Refrescar" only opens the stores that have a page', async () => {
    const lid = await withManual();
    prices['https://sv.siman.com/jbl'] = 1350;
    const r = await call('POST', '/products/p1/refresh', {});
    expect(r.status).toBe(200);
    expect(scraped).toEqual(['https://sv.siman.com/jbl']);
    expect(r.data.product.lastCheck.results.map((x: { storeName: string }) => x.storeName)).toEqual(['Siman']);
    const only = await call('POST', '/products/p1/refresh', { listingIds: [lid] });
    expect(only.status).toBe(400);
    expect(only.data.error).toMatch(/sin sitio web/);
  });

  it('the automatic check never opens a manual store, even when forced', async () => {
    await withManual();
    prices['https://sv.siman.com/jbl'] = 1399;
    await runCron(Date.now() + 60_000, { force: true, userIds: [ANA.id], log: () => {} });
    expect(scraped).toEqual(['https://sv.siman.com/jbl']);
  });

  it('a new price replaces the flyer price, its regular price and end date', async () => {
    const lid = await withManual();
    const r = await call('POST', `/products/p1/listings/${lid}/points`, { price: 1199, regular: 1299, validUntil: svDay(5) });
    expect(r.status).toBe(200);
    const l = r.data.product.listings.find((x: { id: string }) => x.id === lid);
    expect(l).toMatchObject({ currentPrice: 1199, regularPrice: 1299, validUntil: svDay(5) });
    const plain = await call('POST', `/products/p1/listings/${lid}/points`, { price: 1250 });
    expect(plain.data.product.listings.find((x: { id: string }) => x.id === lid)).toMatchObject({ currentPrice: 1250, regularPrice: null });
    expect(plain.data.product.listings.find((x: { id: string }) => x.id === lid).validUntil).toBeUndefined();
    expect((await call('POST', `/products/p1/listings/${lid}/points`, { price: 1, validUntil: 'mañana' })).status).toBe(400);
  });

  it('can rename it and change its contact, but not edit a web store', async () => {
    const lid = await withManual();
    const r = await call('PATCH', `/products/p1/listings/${lid}`, { storeName: 'PorTodo', link: '@portodo.sv' });
    expect(r.data.product.listings.find((x: { id: string }) => x.id === lid)).toMatchObject({
      storeName: 'PorTodo', url: 'https://www.instagram.com/portodo.sv',
    });
    expect((await call('PATCH', `/products/p1/listings/${lid}`, { link: 'ftp://x.com' })).status).toBe(400);
    expect((await call('PATCH', '/products/p1/listings/w1', { storeName: 'Otro' })).status).toBe(400);
  });

  it('once the offer ends, its price stops being the best price', async () => {
    await db.saveProduct(u(), webProduct());
    await call('POST', '/products', { productId: 'p1', manual: { ...FLYER, validUntil: svDay(-1) } });
    const d = await call('GET', '/products/p1');
    expect(d.data.product.summary).toMatchObject({ bestPrice: 1399, bestStoreName: 'Siman' });
  });

  it('the cron settles a best price that came from an offer that has since ended', async () => {
    const lid = await withManual();
    const p = (await db.getProduct(u(), 'p1'))!;
    p.listings.find((l) => l.id === lid)!.validUntil = svDay(-1); // as if the days went by
    await db.saveProduct(u(), p);
    expect(p.summary?.bestStoreName).toBe('Por Todo SV');
    await runCron(Date.now() + 60_000, { userIds: [ANA.id], log: () => {} });
    expect((await db.getProduct(u(), 'p1'))!.summary).toMatchObject({ bestPrice: 1399, bestStoreName: 'Siman' });
  });
});
