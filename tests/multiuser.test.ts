import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Product, ScrapeResult } from '../shared/types';

// ---- mocks: Identity (who is calling), stores (no network), notifications (record who gets what) ----
let caller: { id: string; email: string } | null = null;
vi.mock('@netlify/identity', () => ({ getUser: async () => caller }));

const prices: Record<string, number> = {};
vi.mock('../server/stores', async (orig) => ({
  ...(await orig<typeof import('../server/stores')>()),
  scrapeUrl: async (url: string): Promise<ScrapeResult> =>
    prices[url] === undefined
      ? { ok: false, url, store: 'x', storeName: 'X', error: 'HTTP 503' }
      : { ok: true, url, store: 'x', storeName: 'X', title: 'Producto', price: prices[url], inStock: true },
}));

const sent: { user: string; title: string }[] = [];
vi.mock('../server/notify', async (orig) => ({
  ...(await orig<typeof import('../server/notify')>()),
  notify: async (u: { userId: string }, n: { title: string }[]) => void sent.push(...n.map((x) => ({ user: u.userId, title: x.title }))),
}));

// The API kicks the background worker with fetch: pretend it accepted.
vi.stubGlobal('fetch', async () => new Response(null, { status: 202 }));

const db = await import('../server/db');
const { runCron } = await import('../server/tracker');
// (a variable path: TypeScript won't import a `.mts` file by name here, Vitest will)
const apiPath = '../netlify/functions/api.mts';
const { default: api } = (await import(apiPath)) as { default: (req: Request, ctx: unknown) => Promise<Response> };

const ANA = { id: 'aaaaaaaa-0000-4000-8000-000000000001', email: 'ana@example.com' };
const BETO = { id: 'bbbbbbbb-0000-4000-8000-000000000002', email: 'beto@example.com' };
const ctx = { waitUntil: () => {} } as any;

async function call(who: typeof ANA | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  caller = who;
  const res = await api(
    new Request('https://precioreal.test/api' + path, {
      method,
      headers: { 'content-type': 'application/json', origin: 'https://precioreal.test', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    ctx,
  );
  return { status: res.status, data: await res.json() };
}

const listing = (id: string, url: string, price: number, checkedAt: string) => ({
  id, url, store: 'x', storeName: id, currentPrice: price, regularPrice: null, inStock: true,
  lastCheckedAt: checkedAt, lastSuccessAt: checkedAt, lastError: null, consecutiveFailures: 0,
  backfill: { status: 'skipped' as const }, addedAt: checkedAt,
});
const product = (id: string, url: string, extra: Partial<Product> = {}): Product => ({
  id, name: 'TV ' + id, alerts: [{ id: 'a1', type: 'price_change', enabled: true, createdAt: '' }],
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '',
  listings: [listing('l' + id, url, 500, '2026-12-01T00:00:00Z')],
  ...extra,
});

beforeEach(() => {
  db.setDB({ products: db.memoryKV(), history: db.memoryKV(), meta: db.memoryKV() });
  for (const k of Object.keys(prices)) delete prices[k];
  sent.length = 0;
  caller = null;
});

describe('storage isolation', () => {
  it('keeps each person in their own folder, even with the same product id', async () => {
    const a = db.forUser(ANA.id);
    const b = db.forUser(BETO.id);
    await db.saveProduct(a, product('p1', 'https://a/1'));
    await db.saveProduct(b, product('p1', 'https://b/1', { name: 'De Beto' }));
    await db.saveSettings(a, { ...db.DEFAULT_SETTINGS, whatsappPhone: '+50370000000' });
    expect((await db.getProduct(a, 'p1'))?.listings[0].url).toBe('https://a/1');
    expect((await db.getProduct(b, 'p1'))?.name).toBe('De Beto');
    expect((await db.listProducts(b)).map((p) => p.listings[0].url)).toEqual(['https://b/1']);
    expect((await db.getSettings(b)).whatsappPhone).toBe('');
    expect(await db.rootDB().products.keys()).toEqual([`${ANA.id}/p1`, `${BETO.id}/p1`]);
    expect((await db.listUserIds()).sort()).toEqual([ANA.id, BETO.id]);
  });

  it('refuses keys and ids that could reach another folder', async () => {
    const a = db.forUser(ANA.id);
    for (const bad of ['../x', `../${BETO.id}/p1`, '%2e%2e', 'a/b', '', '.hidden']) {
      await expect(a.products.get(bad)).rejects.toThrow('Llave inválida');
    }
    expect(await db.getProduct(a, `../${BETO.id}/p1`)).toBeNull();
    for (const bad of ['', 'abc', 'a/b', '../../x', 'x'.repeat(65)]) expect(() => db.forUser(bad)).toThrow();
  });

  it('ignores the old unprefixed data until it is migrated', async () => {
    await db.rootDB().products.set('legacy1', product('legacy1', 'https://old/1'));
    expect(await db.listUserIds()).toEqual([]);
    expect(await db.listProducts(db.forUser(ANA.id))).toEqual([]);
  });
});

describe('API: every route only sees the caller’s data', () => {
  it('requires a valid Identity user', async () => {
    expect((await call(null, 'GET', '/products')).status).toBe(401);
    expect((await call({ id: '../../etc', email: 'x@x' } as any, 'GET', '/products')).status).toBe(401);
    expect((await call(null, 'GET', '/health')).status).toBe(200);
  });

  it('rejects state-changing requests from another site', async () => {
    const r = await call(ANA, 'POST', '/products', { url: 'https://sv.siman.com/x/p' }, { origin: 'https://evil.example' });
    expect(r.status).toBe(403);
  });

  it('cannot read, change or delete another person’s product', async () => {
    prices['https://sv.siman.com/tv/p'] = 499;
    const created = await call(ANA, 'POST', '/products', { url: 'https://sv.siman.com/tv/p', backfill: false });
    expect(created.status).toBe(201);
    const id = created.data.id;

    expect((await call(ANA, 'GET', `/products/${id}`)).status).toBe(200);
    expect((await call(BETO, 'GET', '/products')).data).toEqual([]);
    expect((await call(BETO, 'GET', `/products/${id}`)).status).toBe(404);
    expect((await call(BETO, 'PATCH', `/products/${id}`, { name: 'hack' })).status).toBe(404);
    expect((await call(BETO, 'POST', `/products/${id}/refresh`, {})).status).toBe(404);
    expect((await call(BETO, 'DELETE', `/products/${id}`)).status).toBe(404);
    expect((await call(BETO, 'POST', '/products', { productId: id, url: 'https://sv.siman.com/otro/p' })).status).toBe(404);
    expect((await call(BETO, 'GET', '/export')).data.products).toEqual([]);
    // Ana's product is intact.
    expect((await call(ANA, 'GET', `/products/${id}`)).data.product.name).not.toBe('hack');
  });

  it('keeps settings, notifications and push subscriptions per person', async () => {
    await call(ANA, 'PUT', '/settings', { whatsappPhone: '+50371111111', callmebotApiKey: '123456' });
    await call(ANA, 'POST', '/push/subscribe', { endpoint: 'https://push/ana', keys: { p256dh: 'k', auth: 'a' } });
    await db.addNotifications(db.forUser(ANA.id), [{ id: 'n1', createdAt: '', title: 'Bajó', body: '', kind: 'alert', read: false }]);
    const beto = await call(BETO, 'GET', '/settings');
    expect(beto.data.whatsappPhone).toBe('');
    expect(beto.data.hasApiKey).toBe(false);
    expect((await call(BETO, 'GET', '/notifications')).data).toEqual([]);
    expect(await db.getPushSubs(db.forUser(BETO.id))).toEqual([]);
    expect((await call(ANA, 'GET', '/notifications')).data).toHaveLength(1);
  });

  it('enforces the per-person product limit', async () => {
    vi.stubEnv('MAX_PRODUCTS_PER_USER', '2');
    try {
      expect((await call(ANA, 'POST', '/products', { name: 'Uno' })).status).toBe(201);
      expect((await call(ANA, 'POST', '/products', { name: 'Dos' })).status).toBe(201);
      const third = await call(ANA, 'POST', '/products', { name: 'Tres' });
      expect(third.status).toBe(409);
      expect(third.data.error).toMatch(/máximo de 2/);
      // Someone else's count is separate.
      expect((await call(BETO, 'POST', '/products', { name: 'Uno' })).status).toBe(201);
      expect((await call(ANA, 'GET', '/me')).data).toMatchObject({ id: ANA.id, usage: { activeProducts: 2 }, limits: { maxProducts: 2 } });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('rate-limits "check everything now" per person', async () => {
    expect((await call(ANA, 'POST', '/check-all', {})).data.ok).toBe(true);
    expect((await call(ANA, 'POST', '/check-all', {})).status).toBe(429);
    expect((await call(BETO, 'POST', '/check-all', {})).data.ok).toBe(true);
  });
});

describe('cron covers everyone with their own settings', () => {
  it('checks every person’s due products and notifies the owner of each', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-05T00:00:00Z'));
    try {
      const a = db.forUser(ANA.id);
      const b = db.forUser(BETO.id);
      const c = db.forUser('cccccccc-0000-4000-8000-000000000003');
      await db.saveProduct(a, product('p1', 'https://a/1'));
      await db.saveProduct(b, product('p1', 'https://b/1'));
      await db.saveProduct(b, product('p2', 'https://b/2', { schedule: { mode: 'manual', every: 1, unit: 'day' } }));
      // Carla hasn't opened the app in months: paused.
      await db.saveProduct(c, product('p1', 'https://c/1'));
      await c.meta.set('profile', { firstSeenAt: '2026-01-01T00:00:00Z', lastSeenAt: '2026-06-01T00:00:00Z' });
      prices['https://a/1'] = 450;
      prices['https://b/1'] = 480;
      prices['https://c/1'] = 400;

      const r = await runCron(Date.now() + 60_000, { log: () => {} });
      expect(r).toMatchObject({ users: 2, paused: 1, checked: 2 });
      expect(sent.map((s) => s.user).sort()).toEqual([ANA.id, BETO.id]);
      expect((await db.getProduct(a, 'p1'))?.listings[0].currentPrice).toBe(450);
      expect((await db.getProduct(b, 'p1'))?.listings[0].currentPrice).toBe(480);
      expect((await db.getProduct(b, 'p2'))?.lastCheck).toBeUndefined();
      expect((await db.getProduct(c, 'p1'))?.listings[0].currentPrice).toBe(500);
      expect(await db.getCronLast(a)).toMatchObject({ checked: 1 });

      // A run someone asked for covers only them.
      sent.length = 0;
      const own = await runCron(Date.now() + 60_000, { log: () => {}, force: true, userIds: [BETO.id] });
      expect(own).toMatchObject({ users: 1, checked: 2 });
    } finally {
      vi.useRealTimers();
    }
  });
});
