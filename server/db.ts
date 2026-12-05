import { getStore } from '@netlify/blobs';
import { DEFAULT_SCHEDULE, normalizeSchedule } from '../shared/schedule';
import type { AppNotification, CheckReport, CheckSchedule, PricePoint, Product, Settings } from '../shared/types';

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
  defaultSchedule: DEFAULT_SCHEDULE,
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
  await db().meta.del(checksKey(p.id));
  await db().products.del(p.id);
}

// ---- log of recent re-checks, per product (shown as "Revisiones" in the detail view) ----
const checksKey = (productId: string) => `checks:${productId}`;
const MAX_CHECKS = 40;
export async function getChecks(productId: string): Promise<CheckReport[]> {
  return (await db().meta.get<CheckReport[]>(checksKey(productId))) ?? [];
}
export async function addCheck(productId: string, r: CheckReport) {
  const cur = await getChecks(productId);
  await db().meta.set(checksKey(productId), [r, ...cur].slice(0, MAX_CHECKS));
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
  const s = { ...DEFAULT_SETTINGS, ...((await db().meta.get<Partial<Settings>>('settings')) ?? {}) };
  s.defaultSchedule = normalizeSchedule(s.defaultSchedule) ?? DEFAULT_SCHEDULE;
  return s;
}

/** The frequency that applies to a product: its own, or the default from Settings. */
export const scheduleFor = (p: Product, s: Settings): CheckSchedule => p.schedule ?? s.defaultSchedule;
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
