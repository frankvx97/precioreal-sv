import { beforeEach, describe, expect, it } from 'vitest';
import { forUser, getProduct, getSettings, listProducts, memoryKV, setDB, type DB } from '../server/db';
import { copy, deleteOriginals, MARKER_KEY, plan } from '../server/migrate';

const OWNER = 'aaaaaaaa-0000-4000-8000-000000000001';
let db: DB;

beforeEach(async () => {
  db = { products: memoryKV(), history: memoryKV(), meta: memoryKV() };
  setDB(db);
  // The old single-user layout.
  await db.products.set('p1', { id: 'p1', name: 'TV', listings: [{ id: 'l1' }], alerts: [], createdAt: '2026-01-01', updatedAt: '' });
  await db.history.set('l1', [{ t: '2026-01-01', p: 500 }]);
  await db.meta.set('settings', { whatsappPhone: '+50370000000' });
  await db.meta.set('notifications', [{ id: 'n1' }]);
  await db.meta.set('checks:p1', []);
  // App-wide keys that must stay.
  await db.meta.set('vapid', { publicKey: 'pub', privateKey: 'priv' });
  await db.meta.set('cron-lock', { until: 0 });
});

describe('migration to the owner account', () => {
  it('plans without changing anything', async () => {
    const p = await plan(db, OWNER);
    expect(p.counts).toEqual({ products: 1, history: 1, meta: 3 });
    expect(await db.products.keys()).toEqual(['p1']);
  });

  it('copies and verifies, keeps the originals, then deletes them', async () => {
    const r = await copy(db, OWNER);
    expect(r.copied).toBe(5);
    // Originals untouched; the owner now sees the data.
    expect(await db.products.get('p1')).not.toBeNull();
    const u = forUser(OWNER);
    expect((await listProducts(u)).map((p) => p.id)).toEqual(['p1']);
    expect((await getProduct(u, 'p1'))?.name).toBe('TV');
    expect((await getSettings(u)).whatsappPhone).toBe('+50370000000');

    // Using the app in between (a new notification) does not block the delete.
    await u.meta.set('notifications', [{ id: 'n2' }, { id: 'n1' }]);
    const d = await deleteOriginals(db, OWNER);
    expect(d.deleted).toBe(5);
    expect(await db.products.keys()).toEqual([`${OWNER}/p1`]);
    expect(await db.meta.get('vapid')).toEqual({ publicKey: 'pub', privateKey: 'priv' });
    expect((await db.meta.get<any>(MARKER_KEY)).deletedAt).toBeTruthy();
    // Runs only once.
    await expect(copy(db, OWNER)).rejects.toThrow(/ya terminó/);
    await expect(deleteOriginals(db, OWNER)).rejects.toThrow(/ya terminó/);
  });

  it('never deletes without a verified copy', async () => {
    await expect(deleteOriginals(db, OWNER)).rejects.toThrow(/Primero corre la copia/);
    expect(await db.products.keys()).toEqual(['p1']);
  });

  it('refuses to delete if an original changed after the copy', async () => {
    await copy(db, OWNER);
    await db.history.set('l1', [{ t: '2026-01-01', p: 500 }, { t: '2026-01-02', p: 450 }]);
    await expect(deleteOriginals(db, OWNER)).rejects.toThrow(/history:l1/);
    expect(await db.history.get('l1')).not.toBeNull();
  });

  it('refuses to delete if a copy went missing', async () => {
    await copy(db, OWNER);
    await db.history.del(`${OWNER}/l1`);
    await expect(deleteOriginals(db, OWNER)).rejects.toThrow(/falta la copia/);
  });

  it('stops on conflicts unless told to overwrite, and on a different user', async () => {
    await db.meta.set(`${OWNER}/settings`, { whatsappPhone: '+50379999999' });
    await expect(copy(db, OWNER)).rejects.toThrow(/--overwrite/);
    expect(await db.products.get(`${OWNER}/p1`)).toBeNull();
    await copy(db, OWNER, { overwrite: true });
    await expect(copy(db, 'bbbbbbbb-0000-4000-8000-000000000002')).rejects.toThrow(/otro usuario/);
    await expect(plan(db, 'no-es-un-id/')).rejects.toThrow();
  });
});
