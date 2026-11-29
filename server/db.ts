import { getStore } from '@netlify/blobs';
import type { AppNotification, PricePoint, Product, Settings } from '../shared/types';

/** Minimal KV interface so the logic can run against Netlify Blobs or memory (tests / scripts). */
export interface KV {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
  keys(prefix?: string): Promise<string[]>;
}

function blobKV(name: string): KV {
  const store = getStore({ name, consistency: 'strong' });
  return {
    async get<T>(key: string) {
      return ((await store.get(key, { type: 'json' })) as T) ?? null;
    },
    async set(key, value) {
      await store.setJSON(key, value);
    },
    async del(key) {
      await store.delete(key);
    },
    async keys(prefix) {
      const { blobs } = await store.list(prefix ? { prefix } : undefined);
      return blobs.map((b) => b.key);
    },
  };
}

export function memoryKV(): KV {
  const m = new Map<string, string>();
  return {
    async get<T>(key: string) {
      const v = m.get(key);
      return v == null ? null : (JSON.parse(v) as T);
    },
    async set(key, value) {
      m.set(key, JSON.stringify(value));
    },
    async del(key) {
      m.delete(key);
    },
    async keys(prefix = '') {
      return [...m.keys()].filter((k) => k.startsWith(prefix));
    },
  };
}

export interface DB {
  products: KV;
  history: KV;
  meta: KV;
}

let _db: DB | null = null;
export function db(): DB {
  if (!_db) _db = { products: blobKV('pt-products'), history: blobKV('pt-history'), meta: blobKV('pt-meta') };
  return _db;
}
export function setDB(d: DB) {
  _db = d;
}

export const DEFAULT_SETTINGS: Settings = {
  whatsappEnabled: false,
  whatsappPhone: '',
  callmebotApiKey: '',
  pushEnabled: true,
  notifyErrors: true,
};

export async function listProducts(): Promise<Product[]> {
  const keys = await db().products.keys();
  const all = await Promise.all(keys.map((k) => db().products.get<Product>(k)));
  return all.filter((p): p is Product => !!p).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export const getProduct = (id: string) => db().products.get<Product>(id);
export async function saveProduct(p: Product) {
  p.updatedAt = new Date().toISOString();
  await db().products.set(p.id, p);
}
export async function deleteProduct(p: Product) {
  await Promise.all(p.listings.map((l) => db().history.del(l.id)));
  await db().products.del(p.id);
}

export async function getHistory(listingId: string): Promise<PricePoint[]> {
  return (await db().history.get<PricePoint[]>(listingId)) ?? [];
}
export async function saveHistory(listingId: string, pts: PricePoint[]) {
  pts.sort((a, b) => a.t.localeCompare(b.t));
  await db().history.set(listingId, pts);
}
export async function getHistories(p: Product): Promise<Record<string, PricePoint[]>> {
  const entries = await Promise.all(p.listings.map(async (l) => [l.id, await getHistory(l.id)] as const));
  return Object.fromEntries(entries);
}

export async function getSettings(): Promise<Settings> {
  return { ...DEFAULT_SETTINGS, ...((await db().meta.get<Partial<Settings>>('settings')) ?? {}) };
}
export const saveSettings = (s: Settings) => db().meta.set('settings', s);

const NOTIF_KEY = 'notifications';
const MAX_NOTIFS = 300;
export async function getNotifications(): Promise<AppNotification[]> {
  return (await db().meta.get<AppNotification[]>(NOTIF_KEY)) ?? [];
}
export async function addNotifications(items: AppNotification[]) {
  if (!items.length) return;
  const cur = await getNotifications();
  await db().meta.set(NOTIF_KEY, [...items, ...cur].slice(0, MAX_NOTIFS));
}
export async function saveNotifications(items: AppNotification[]) {
  await db().meta.set(NOTIF_KEY, items.slice(0, MAX_NOTIFS));
}

export interface PushSub {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  createdAt: string;
  ua?: string;
}
export async function getPushSubs(): Promise<PushSub[]> {
  return (await db().meta.get<PushSub[]>('push-subs')) ?? [];
}
export const savePushSubs = (s: PushSub[]) => db().meta.set('push-subs', s);

export function newId(len = 10): string {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}
