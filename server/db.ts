import { getStore } from '@netlify/blobs';
import { DEFAULT_SCHEDULE, normalizeSchedule } from '../shared/schedule';
import type { AppNotification, CheckReport, CheckSchedule, PricePoint, Product, Settings } from '../shared/types';

/** Minimal KV interface so the logic can run against Netlify Blobs or memory (tests / scripts). */
export interface KV {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
  keys(prefix?: string): Promise<string[]>;
  /** Top-level "folders" (the part of a key before the first `/`). */
  dirs(): Promise<string[]>;
}

export function blobKV(name: string, opts: { siteID?: string; token?: string } = {}): KV {
  const store = getStore({ name, consistency: 'strong', ...opts });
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
    async dirs() {
      const { directories } = await store.list({ directories: true });
      return directories.map((d) => d.replace(/\/+$/, ''));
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
    async dirs() {
      return [...new Set([...m.keys()].filter((k) => k.includes('/')).map((k) => k.split('/')[0]))];
    },
  };
}

// ---------------------------------------------------------------------------------------------------------
// Storage layout
//
// Three Blobs stores (pt-products, pt-history, pt-meta). Every key that belongs to a person is written as
// `<userId>/<key>`, where userId is their Netlify Identity id. The only keys without a prefix are app-wide
// ones in pt-meta (`vapid`, `cron-lock`, `worker-secret`, `migration-legacy`), plus the pre-multiuser data
// that scripts/migrate-to-user.ts moves into the owner's folder.
//
// Request handlers only ever get a `UserDB` (built from the authenticated user's id), so there is no code path
// that can read another person's keys: every get/set/del/list goes through `scoped()`, which adds the prefix
// and rejects keys that try to escape it.
// ---------------------------------------------------------------------------------------------------------

export interface DB {
  products: KV;
  history: KV;
  meta: KV;
}

let _db: DB | null = null;
/** The unscoped stores. Only for app-wide keys (cron lock, VAPID), the cron's user listing and the migration. */
export function rootDB(): DB {
  if (!_db) _db = { products: blobKV('pt-products'), history: blobKV('pt-history'), meta: blobKV('pt-meta') };
  return _db;
}
export function setDB(d: DB) {
  _db = d;
}

/** Netlify Identity ids are UUIDs. Anything else is refused so a crafted id can never form another prefix. */
const USER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/;
export const isValidUserId = (id: unknown): id is string => typeof id === 'string' && USER_ID_RE.test(id);

/** Ids we generate (newId) for products, listings and alerts. Used to validate ids taken from URLs. */
const ID_RE = /^[a-z0-9]{1,40}$/;
export const isValidId = (id: unknown): id is string => typeof id === 'string' && ID_RE.test(id);

/**
 * Keys inside a person's folder use a strict alphabet. The Blobs client puts the key into a URL path, where
 * `..`, `%2e%2e` or a `/` could otherwise walk out of `<userId>/` into someone else's folder.
 */
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,199}$/;
function checkKey(key: string) {
  if (!KEY_RE.test(key)) throw new Error('Llave inválida');
}

/** A view of `kv` restricted to keys under `<userId>/`. */
export function scoped(kv: KV, userId: string): KV {
  if (!isValidUserId(userId)) throw new Error('Usuario inválido');
  const prefix = userId + '/';
  return {
    async get<T>(key: string) {
      checkKey(key);
      return kv.get<T>(prefix + key);
    },
    async set(key, value) {
      checkKey(key);
      return kv.set(prefix + key, value);
    },
    async del(key) {
      checkKey(key);
      return kv.del(prefix + key);
    },
    async keys(p = '') {
      if (p) checkKey(p);
      return (await kv.keys(prefix + p)).filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
    },
    async dirs() {
      return [];
    },
  };
}

/** One person's data. Every data function below takes one of these first. */
export interface UserDB extends DB {
  userId: string;
}
export function forUser(userId: string): UserDB {
  const root = rootDB();
  return {
    userId,
    products: scoped(root.products, userId),
    history: scoped(root.history, userId),
    meta: scoped(root.meta, userId),
  };
}

/**
 * Users that have data, found from the folders of the products store (no Identity admin call needed). Users
 * without products have nothing for the cron to do.
 */
export async function listUserIds(): Promise<string[]> {
  return (await rootDB().products.dirs()).filter(isValidUserId);
}

// ---- profile: last time the person opened the app (the cron pauses people who stopped using it) ----
export interface Profile {
  email?: string;
  /** Name the person chose to show (the account only has an email). */
  name?: string;
  /** Small square photo as a data: URL, resized in the browser. Missing = initials. */
  avatar?: string;
  firstSeenAt: string;
  lastSeenAt: string;
}
export const getProfile = (u: UserDB) => u.meta.get<Profile>('profile');
export const saveProfile = (u: UserDB, p: Profile) => u.meta.set('profile', p);
/** Records a visit. Writes at most every 12 h. */
export async function touchProfile(u: UserDB, email?: string): Promise<Profile> {
  const now = new Date().toISOString();
  const cur = await getProfile(u);
  if (cur && cur.email === email && Date.now() - Date.parse(cur.lastSeenAt) < 12 * 3600_000) return cur;
  const next: Profile = { ...cur, email, firstSeenAt: cur?.firstSeenAt ?? now, lastSeenAt: now };
  await u.meta.set('profile', next);
  return next;
}

export const DEFAULT_SETTINGS: Settings = {
  whatsappEnabled: false,
  whatsappPhone: '',
  callmebotApiKey: '',
  pushEnabled: true,
  notifyErrors: true,
  defaultSchedule: DEFAULT_SCHEDULE,
};

export async function listProducts(u: UserDB): Promise<Product[]> {
  const keys = await u.products.keys();
  const all = await Promise.all(keys.map((k) => u.products.get<Product>(k)));
  return all.filter((p): p is Product => !!p).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export const getProduct = (u: UserDB, id: string) => (isValidId(id) ? u.products.get<Product>(id) : Promise.resolve(null));
export async function saveProduct(u: UserDB, p: Product) {
  p.updatedAt = new Date().toISOString();
  await u.products.set(p.id, p);
}
export async function deleteProduct(u: UserDB, p: Product) {
  await Promise.all(p.listings.map((l) => u.history.del(l.id)));
  await u.meta.del(checksKey(p.id));
  await u.products.del(p.id);
}

// ---- log of recent re-checks, per product (shown as "Revisiones" in the detail view) ----
const checksKey = (productId: string) => `checks:${productId}`;
const MAX_CHECKS = 40;
export async function getChecks(u: UserDB, productId: string): Promise<CheckReport[]> {
  return (await u.meta.get<CheckReport[]>(checksKey(productId))) ?? [];
}
export async function addCheck(u: UserDB, productId: string, r: CheckReport) {
  const cur = await getChecks(u, productId);
  await u.meta.set(checksKey(productId), [r, ...cur].slice(0, MAX_CHECKS));
}

export async function getHistory(u: UserDB, listingId: string): Promise<PricePoint[]> {
  return (await u.history.get<PricePoint[]>(listingId)) ?? [];
}
export async function saveHistory(u: UserDB, listingId: string, pts: PricePoint[]) {
  pts.sort((a, b) => a.t.localeCompare(b.t));
  await u.history.set(listingId, pts);
}
export async function getHistories(u: UserDB, p: Product): Promise<Record<string, PricePoint[]>> {
  const entries = await Promise.all(p.listings.map(async (l) => [l.id, await getHistory(u, l.id)] as const));
  return Object.fromEntries(entries);
}

export async function getSettings(u: UserDB): Promise<Settings> {
  const s = { ...DEFAULT_SETTINGS, ...((await u.meta.get<Partial<Settings>>('settings')) ?? {}) };
  s.defaultSchedule = normalizeSchedule(s.defaultSchedule) ?? DEFAULT_SCHEDULE;
  return s;
}

/** The frequency that applies to a product: its own, or the default from Settings. */
export const scheduleFor = (p: Product, s: Settings): CheckSchedule => p.schedule ?? s.defaultSchedule;
export const saveSettings = (u: UserDB, s: Settings) => u.meta.set('settings', s);

const NOTIF_KEY = 'notifications';
const MAX_NOTIFS = 300;
export async function getNotifications(u: UserDB): Promise<AppNotification[]> {
  return (await u.meta.get<AppNotification[]>(NOTIF_KEY)) ?? [];
}
export async function addNotifications(u: UserDB, items: AppNotification[]) {
  if (!items.length) return;
  const cur = await getNotifications(u);
  await u.meta.set(NOTIF_KEY, [...items, ...cur].slice(0, MAX_NOTIFS));
}
export async function saveNotifications(u: UserDB, items: AppNotification[]) {
  await u.meta.set(NOTIF_KEY, items.slice(0, MAX_NOTIFS));
}

export interface PushSub {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  createdAt: string;
  ua?: string;
}
export async function getPushSubs(u: UserDB): Promise<PushSub[]> {
  return (await u.meta.get<PushSub[]>('push-subs')) ?? [];
}
export const savePushSubs = (u: UserDB, s: PushSub[]) => u.meta.set('push-subs', s);

/** Result of this person's last automatic check (shown in Ajustes). */
export interface CronLast {
  at: string;
  checked: number;
  via: string;
}
export const getCronLast = (u: UserDB) => u.meta.get<CronLast>('cron-last');
export const saveCronLast = (u: UserDB, r: CronLast) => u.meta.set('cron-last', r);

export function newId(len = 10): string {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}
