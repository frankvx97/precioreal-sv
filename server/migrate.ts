import { createHash } from 'node:crypto';
import { isValidUserId, type DB, type KV } from './db';

/**
 * Moves the single-user data (keys without a folder) into one person's folder (`<userId>/<key>`).
 *
 * Three steps, each one a separate run of scripts/migrate-to-user.ts:
 *   1. plan   — read-only: lists what would be copied and any conflict.
 *   2. copy   — copies every key, reads each copy back and compares it with the original, and records the
 *               result in the `migration-legacy` marker. Nothing is deleted.
 *   3. delete — only after a verified copy for the same user. For every original it checks that it hasn't
 *               changed since it was copied (same fingerprint) and that the copy is still there; if any
 *               check fails nothing is deleted. Then the marker says the migration is done and any later
 *               run refuses to do anything. (The copy itself may have changed by then: that's the person
 *               using the app, which is fine.)
 */

export const MARKER_KEY = 'migration-legacy';
/** App-wide keys in pt-meta that stay where they are. */
const GLOBAL_META_KEYS = new Set(['vapid', 'cron-lock', 'cron-last', 'worker-secret', MARKER_KEY]);

export type StoreName = keyof DB;
const STORES: StoreName[] = ['products', 'history', 'meta'];

export interface LegacyKey {
  store: StoreName;
  key: string;
}
export interface Marker {
  userId: string;
  keys: number;
  copiedAt: string;
  verifiedAt: string;
  /** sha256 of each original as it was when the copy was verified, by `store:key`. */
  hashes: Record<string, string>;
  deletedAt?: string;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const fingerprint = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const id = (k: LegacyKey) => `${k.store}:${k.key}`;

/** Keys of the old single-user layout: top-level (no `/`) and not app-wide. */
export async function legacyKeys(db: DB): Promise<LegacyKey[]> {
  const out: LegacyKey[] = [];
  for (const store of STORES) {
    for (const key of await db[store].keys()) {
      if (key.includes('/')) continue;
      if (store === 'meta' && GLOBAL_META_KEYS.has(key)) continue;
      out.push({ store, key });
    }
  }
  return out;
}

const dest = (userId: string, key: string) => `${userId}/${key}`;

export interface Plan {
  keys: LegacyKey[];
  counts: Record<StoreName, number>;
  /** Destination already has a different value. */
  conflicts: LegacyKey[];
  /** Destination already has exactly the same value (a previous copy). */
  alreadyCopied: number;
  marker: Marker | null;
}

function assertUser(userId: string) {
  if (!isValidUserId(userId)) throw new Error(`"${userId}" no parece un id de usuario de Netlify Identity`);
}

export async function plan(db: DB, userId: string): Promise<Plan> {
  assertUser(userId);
  const keys = await legacyKeys(db);
  const counts = { products: 0, history: 0, meta: 0 };
  const conflicts: LegacyKey[] = [];
  let alreadyCopied = 0;
  for (const k of keys) {
    counts[k.store]++;
    const [src, dst] = await Promise.all([db[k.store].get(k.key), db[k.store].get(dest(userId, k.key))]);
    if (dst === null) continue;
    if (same(src, dst)) alreadyCopied++;
    else conflicts.push(k);
  }
  return { keys, counts, conflicts, alreadyCopied, marker: await db.meta.get<Marker>(MARKER_KEY) };
}

function checkMarker(marker: Marker | null, userId: string) {
  if (marker?.deletedAt) throw new Error(`La migración ya terminó el ${marker.deletedAt} (usuario ${marker.userId}). No hay nada más que hacer.`);
  if (marker && marker.userId !== userId)
    throw new Error(`Ya se copió para otro usuario (${marker.userId}). Revisa el id; no se hizo ningún cambio.`);
}

/** Copies each key into the user's folder and checks every copy. Never deletes. */
export async function copy(
  db: DB,
  userId: string,
  opts: { overwrite?: boolean; log?: (s: string) => void } = {},
): Promise<{ copied: number; skipped: number; marker: Marker }> {
  const log = opts.log ?? (() => {});
  const p = await plan(db, userId);
  checkMarker(p.marker, userId);
  if (p.conflicts.length && !opts.overwrite) {
    throw new Error(
      `Hay ${p.conflicts.length} llave(s) que ya existen en la cuenta con otro contenido (${p.conflicts
        .slice(0, 5)
        .map((k) => `${k.store}:${k.key}`)
        .join(', ')}). No se copió nada. Usa --overwrite si quieres que los datos viejos las reemplacen.`,
    );
  }
  let copied = 0;
  let skipped = 0;
  for (const k of p.keys) {
    const kv: KV = db[k.store];
    const src = await kv.get(k.key);
    if (src === null) continue;
    const existing = await kv.get(dest(userId, k.key));
    if (existing !== null && same(existing, src)) {
      skipped++;
      continue;
    }
    await kv.set(dest(userId, k.key), src);
    copied++;
    if (copied % 25 === 0) log(`  ${copied} copiadas…`);
  }
  const bad = await verify(db, userId, p.keys);
  if (bad.length) throw new Error(`La verificación falló en ${bad.length} llave(s): ${bad.slice(0, 5).map((k) => `${k.store}:${k.key}`).join(', ')}. No se borró nada.`);
  const hashes: Record<string, string> = {};
  for (const k of p.keys) {
    const src = await db[k.store].get(k.key);
    if (src !== null) hashes[id(k)] = fingerprint(src);
  }
  const now = new Date().toISOString();
  const marker: Marker = { userId, keys: p.keys.length, copiedAt: now, verifiedAt: now, hashes };
  await db.meta.set(MARKER_KEY, marker);
  return { copied, skipped, marker };
}

/** Keys whose copy is missing or differs from the original. */
export async function verify(db: DB, userId: string, keys: LegacyKey[]): Promise<LegacyKey[]> {
  const bad: LegacyKey[] = [];
  for (const k of keys) {
    const [src, dst] = await Promise.all([db[k.store].get(k.key), db[k.store].get(dest(userId, k.key))]);
    if (src === null) continue; // already gone (an earlier, interrupted delete)
    if (dst === null || !same(src, dst)) bad.push(k);
  }
  return bad;
}

/** Deletes the originals, only after a verified copy for this same user, and only if no original changed since. */
export async function deleteOriginals(db: DB, userId: string, log: (s: string) => void = () => {}): Promise<{ deleted: number }> {
  assertUser(userId);
  const marker = await db.meta.get<Marker>(MARKER_KEY);
  checkMarker(marker, userId);
  if (!marker?.verifiedAt || !marker.hashes) throw new Error('Primero corre la copia (--copy); no se borró nada.');
  const keys = await legacyKeys(db);
  const problems: string[] = [];
  for (const k of keys) {
    const [src, dst] = await Promise.all([db[k.store].get(k.key), db[k.store].get(dest(userId, k.key))]);
    if (src === null) continue;
    if (marker.hashes[id(k)] !== fingerprint(src)) problems.push(`${id(k)} (cambió o es nueva después de copiar)`);
    else if (dst === null) problems.push(`${id(k)} (falta la copia)`);
  }
  if (problems.length)
    throw new Error(`${problems.length} llave(s) no están listas: ${problems.slice(0, 5).join(', ')}. Corre --copy otra vez. No se borró nada.`);
  let deleted = 0;
  for (const k of keys) {
    await db[k.store].del(k.key);
    deleted++;
    if (deleted % 25 === 0) log(`  ${deleted} borradas…`);
  }
  await db.meta.set(MARKER_KEY, { ...marker, deletedAt: new Date().toISOString() });
  return { deleted };
}
