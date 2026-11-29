import { evaluateAlerts } from '../shared/alerts';
import { dayKey, pickBestListing, summarize } from '../shared/analysis';
import type { Listing, PricePoint, Product, ScrapeResult } from '../shared/types';
import { getHistories, getHistory, getProduct, getSettings, listProducts, newId, saveHistory, saveProduct } from './db';
import { notify, type OutgoingNotification } from './notify';
import { adapterFor, scrapeUrl } from './stores';
import { mergeSignals } from './signals';
import { archiveTokens, fetchSnapshot, listSnapshots, tsToIso } from './wayback';

const HOUR = 3_600_000;
/** Re-check a listing once it's this old (daily cadence). */
export const CHECK_EVERY_MS = 20 * HOUR;
/** Retry a failing listing sooner. */
const RETRY_FAILED_MS = 5 * HOUR;

export function newListing(url: string, r: ScrapeResult): Listing {
  const now = new Date().toISOString();
  return {
    id: newId(),
    url,
    store: r.store,
    storeName: r.storeName,
    title: r.title,
    image: r.image,
    sku: r.sku,
    currentPrice: r.ok ? (r.price ?? null) : null,
    regularPrice: r.ok ? (r.regularPrice ?? null) : null,
    inStock: r.ok ? (r.inStock ?? null) : null,
    lastCheckedAt: now,
    lastSuccessAt: r.ok ? now : null,
    lastError: r.ok ? null : (r.error ?? 'Error desconocido'),
    consecutiveFailures: r.ok ? 0 : 1,
    backfill: { status: 'pending' },
    signals: r.ok && r.signals ? mergeSignals(undefined, r.signals) : undefined,
    addedAt: now,
  };
}

/** Append a point, collapsing repeated same-day readings from the same source. */
export function appendPoint(history: PricePoint[], pt: PricePoint): PricePoint[] {
  const last = history[history.length - 1];
  if (last && last.src === pt.src && dayKey(last.t) === dayKey(pt.t)) {
    history[history.length - 1] = pt;
  } else {
    history.push(pt);
  }
  return history;
}

export function pointFromResult(r: ScrapeResult, t = new Date().toISOString()): PricePoint | null {
  if (!r.ok) return null;
  return { t, p: r.price ?? null, r: r.regularPrice ?? null, s: r.inStock ?? null, src: 'scrape' };
}

function applyResult(l: Listing, r: ScrapeResult) {
  const now = new Date().toISOString();
  l.lastCheckedAt = now;
  if (r.ok) {
    l.currentPrice = r.price ?? null;
    l.regularPrice = r.regularPrice ?? null;
    l.inStock = r.inStock ?? (r.price != null ? true : null);
    if (r.title) l.title = r.title;
    if (r.image) l.image = r.image;
    if (r.sku) l.sku = r.sku;
    if (r.signals) l.signals = mergeSignals(l.signals, r.signals);
    l.lastSuccessAt = now;
    l.lastError = null;
    l.consecutiveFailures = 0;
  } else {
    l.lastError = r.error ?? 'Error desconocido';
    l.consecutiveFailures = (l.consecutiveFailures ?? 0) + 1;
  }
}

const anyInStock = (ls: Listing[]) => ls.some((l) => l.currentPrice != null && l.inStock !== false);

/**
 * Re-scrapes the given listings of a product (all by default), records history, recomputes the summary,
 * evaluates alerts and sends notifications. Returns the updated product.
 */
export async function checkProduct(p: Product, opts: { listingIds?: string[]; silent?: boolean } = {}): Promise<Product> {
  const targets = p.listings.filter((l) => !opts.listingIds || opts.listingIds.includes(l.id));
  const prevBest = p.summary?.bestPrice ?? pickBestListing(p.listings)?.currentPrice ?? null;
  const prevMin = p.summary?.minPrice ?? null;
  const wasInStock = anyInStock(p.listings);
  const notes: OutgoingNotification[] = [];
  const settings = await getSettings();

  const histories = await getHistories(p);
  await Promise.all(
    targets.map(async (l) => {
      const r = await scrapeUrl(l.url);
      applyResult(l, r);
      const pt = pointFromResult(r);
      if (pt) {
        histories[l.id] = appendPoint(histories[l.id] ?? [], pt);
        await saveHistory(l.id, histories[l.id]);
      } else if (l.consecutiveFailures === 3 && settings.notifyErrors) {
        notes.push({
          title: `No pudimos leer el precio en ${l.storeName}`,
          body: `${p.name}: ${l.lastError}. Revisa si el enlace sigue activo.`,
          productId: p.id,
          kind: 'error',
          external: false,
        });
      }
    }),
  );

  if (!p.image) p.image = p.listings.find((l) => l.image)?.image;
  p.summary = summarize(p.listings, histories);
  const best = pickBestListing(p.listings);
  const triggered = evaluateAlerts(p.alerts, {
    productName: p.name,
    prevBest,
    newBest: best?.currentPrice ?? null,
    newBestStore: best?.storeName ?? null,
    prevMin,
    wasInStock,
    isInStock: anyInStock(p.listings),
  });
  await saveProduct(p);
  if (!opts.silent) {
    for (const t of triggered) notes.push({ title: t.title, body: t.body, productId: p.id, kind: 'alert' });
  }
  await notify(notes);
  return p;
}

export async function recomputeSummary(p: Product): Promise<Product> {
  p.summary = summarize(p.listings, await getHistories(p));
  return p;
}

export function isDue(l: Listing, now = Date.now()): boolean {
  if (!l.lastCheckedAt) return true;
  const age = now - Date.parse(l.lastCheckedAt);
  return age >= (l.lastError ? RETRY_FAILED_MS : CHECK_EVERY_MS);
}

/**
 * Processes Wayback snapshots for one listing until `deadline`. Safe to call repeatedly; state is
 * persisted on the listing so a later run resumes where this one stopped.
 */
export interface BackfillProgress {
  listingId: string;
  storeName: string;
  processed: number;
  total: number;
  found: number;
  detail?: string;
}

export async function backfillListing(
  p: Product,
  l: Listing,
  deadline: number,
  onProgress?: (x: BackfillProgress) => void,
): Promise<boolean> {
  const st = l.backfill ?? { status: 'pending' };
  if (st.status === 'done' || st.status === 'empty' || st.status === 'skipped') return false;
  const adapter = adapterFor(l.url);
  if (!adapter.parseHtml) {
    l.backfill = { status: 'skipped', updatedAt: new Date().toISOString(), error: 'Tienda sin soporte de historial' };
    return true;
  }
  if (!st.queue) {
    try {
      const report = (detail: string) =>
        onProgress?.({ listingId: l.id, storeName: l.storeName, processed: 0, total: 0, found: 0, detail });
      const snaps = await listSnapshots(l.url, { tokens: archiveTokens(l.url, l.title ?? p.name, l.sku), onStatus: report });
      st.queue = snaps.map((s) => `${s.ts}|${s.original}`);
      st.found = 0;
      st.processed = 0;
      st.status = st.queue.length ? 'running' : 'empty';
    } catch (e) {
      st.status = 'error';
      st.error = (e as Error).message;
    }
    st.updatedAt = new Date().toISOString();
    l.backfill = st;
    if (st.status !== 'running') return true;
  }
  const history = await getHistory(l.id);
  const haveDays = new Set(history.map((h) => dayKey(h.t)));
  let changed = false;
  const total = (st.processed ?? 0) + st.queue!.length;
  const tick = (detail?: string) =>
    onProgress?.({ listingId: l.id, storeName: l.storeName, processed: st.processed ?? 0, total, found: st.found ?? 0, detail });
  tick(`${total} captura${total === 1 ? '' : 's'} encontradas`);
  while (st.queue!.length && Date.now() < deadline) {
    const [ts, original] = st.queue!.shift()!.split(/\|(.*)/s);
    st.processed = (st.processed ?? 0) + 1;
    const iso = tsToIso(ts);
    if (haveDays.has(dayKey(iso))) continue;
    try {
      const html = await fetchSnapshot(ts, original);
      const x = adapter.parseHtml(html, original);
      if (x.price != null) {
        history.push({ t: iso, p: x.price, r: x.regularPrice ?? null, s: x.inStock ?? null, src: 'archive' });
        haveDays.add(dayKey(iso));
        st.found = (st.found ?? 0) + 1;
        changed = true;
      }
    } catch (e) {
      console.warn('snapshot failed', ts, (e as Error).message);
      if ((e as any)?.status === 429) {
        // Archive is rate-limiting: put it back and resume on a later run.
        st.queue!.unshift(`${ts}|${original}`);
        st.processed = (st.processed ?? 1) - 1;
        break;
      }
    }
    tick(`Captura ${st.processed} de ${total}`);
    // Be polite with archive.org.
    await new Promise((r) => setTimeout(r, 1200));
  }
  if (!st.queue!.length) {
    st.status = (st.found ?? 0) > 0 ? 'done' : 'empty';
    delete st.queue;
  }
  st.updatedAt = new Date().toISOString();
  l.backfill = st;
  if (changed) await saveHistory(l.id, history);
  return true;
}

export async function backfillProduct(productId: string, deadline: number, onProgress?: (x: BackfillProgress) => void): Promise<void> {
  const p = await getProduct(productId);
  if (!p) return;
  let touched = false;
  for (const l of p.listings) {
    if (Date.now() > deadline) break;
    touched = (await backfillListing(p, l, deadline, onProgress)) || touched;
  }
  if (touched) {
    // Reload to avoid clobbering edits made while we were fetching snapshots.
    const fresh = await getProduct(productId);
    if (!fresh) return;
    for (const l of fresh.listings) {
      const mine = p.listings.find((x) => x.id === l.id);
      if (mine) l.backfill = mine.backfill;
    }
    await recomputeSummary(fresh);
    await saveProduct(fresh);
  }
}

/** Daily job: check due listings, then use leftover time for history backfill. */
export async function runCron(
  deadline: number,
  log: (s: string) => void = console.log,
  force = false,
): Promise<{ checked: number; backfilled: number }> {
  const products = (await listProducts()).filter((p) => !p.archived);
  let checked = 0;
  // Oldest first so a short budget still rotates through everything.
  const due = products
    .map((p) => ({ p, ids: p.listings.filter((l) => force || isDue(l)).map((l) => l.id) }))
    .filter((x) => x.ids.length)
    .sort((a, b) => (a.p.summary?.computedAt ?? '').localeCompare(b.p.summary?.computedAt ?? ''));
  const queue = [...due];
  const workers = Array.from({ length: 4 }, async () => {
    while (queue.length && Date.now() < deadline - 15_000) {
      const { p, ids } = queue.shift()!;
      try {
        // Re-read to pick up edits made since listProducts.
        const fresh = (await getProduct(p.id)) ?? p;
        await checkProduct(fresh, { listingIds: ids });
        checked++;
        log(`checked ${p.name}`);
      } catch (e) {
        log(`check failed ${p.name}: ${(e as Error).message}`);
      }
    }
  });
  await Promise.all(workers);

  let backfilled = 0;
  for (const p of products) {
    if (Date.now() > deadline - 10_000) break;
    if (!p.listings.some((l) => ['pending', 'running'].includes(l.backfill?.status))) continue;
    await backfillProduct(p.id, deadline - 5_000);
    backfilled++;
  }
  return { checked, backfilled };
}
