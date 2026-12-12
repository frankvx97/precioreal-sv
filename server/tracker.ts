import { evaluateAlerts } from '../shared/alerts';
import { dayKey, pickBestListing, summarize } from '../shared/analysis';
import { isManual, isOfferExpired, MANUAL_STORE_ID, type ManualInput } from '../shared/manual';
import { compareCheck, isScheduleDue } from '../shared/schedule';
import type { CheckReport, CheckSchedule, Listing, ListingCheck, PricePoint, Product, ScrapeResult } from '../shared/types';
import {
  addCheck,
  forUser,
  getHistories,
  getHistory,
  getProduct,
  getProfile,
  getSettings,
  listProducts,
  listUserIds,
  newId,
  saveCronLast,
  saveHistory,
  saveProduct,
  scheduleFor,
  type UserDB,
} from './db';
import { limits } from './limits';
import { notify, type OutgoingNotification } from './notify';
import { adapterFor, scrapeUrl } from './stores';
import { mergeSignals } from './signals';
import { archiveTokens, fetchSnapshot, listSnapshots, tsToIso } from './wayback';

export function newListing(url: string, r: ScrapeResult): Listing {
  const now = new Date().toISOString();
  return {
    id: newId(),
    url,
    store: r.store,
    storeName: r.storeName,
    title: r.title,
    image: r.image,
    images: r.images,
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

/** A store without a website: its price comes from the person (typed or read from a photo), never from a page. */
export function newManualListing(m: ManualInput): Listing {
  const now = new Date().toISOString();
  return {
    id: newId(),
    url: m.url,
    store: MANUAL_STORE_ID,
    storeName: m.storeName,
    title: m.title,
    currentPrice: m.price,
    regularPrice: m.regularPrice,
    inStock: true,
    lastCheckedAt: now,
    lastSuccessAt: now,
    lastError: null,
    consecutiveFailures: 0,
    backfill: { status: 'skipped' },
    kind: 'manual',
    ...(m.validUntil ? { validUntil: m.validUntil } : {}),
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
    if (r.images?.length) l.images = r.images;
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
 * evaluates alerts and sends notifications. Returns the updated product; `p.lastCheck` says, per store,
 * whether the price stayed the same or changed.
 */
export async function checkProduct(
  u: UserDB,
  p: Product,
  opts: { listingIds?: string[]; silent?: boolean; trigger?: CheckReport['trigger'] } = {},
): Promise<Product> {
  // Manual stores have no page to open: their price only changes when the person records a new one.
  const targets = p.listings.filter((l) => !isManual(l) && (!opts.listingIds || opts.listingIds.includes(l.id)));
  const prevBest = p.summary?.bestPrice ?? pickBestListing(p.listings)?.currentPrice ?? null;
  const prevMin = p.summary?.minPrice ?? null;
  const wasInStock = anyInStock(p.listings);
  const notes: OutgoingNotification[] = [];
  const settings = await getSettings(u);

  const histories = await getHistories(u, p);
  const results: ListingCheck[] = [];
  await Promise.all(
    targets.map(async (l) => {
      const before = { price: l.currentPrice, regular: l.regularPrice, stock: l.inStock };
      const r = await scrapeUrl(l.url);
      applyResult(l, r);
      results.push({
        listingId: l.id,
        storeName: l.storeName,
        status: compareCheck(before, { ok: r.ok, price: l.currentPrice, stock: l.inStock }),
        before: before.price,
        after: r.ok ? l.currentPrice : before.price,
        regularBefore: before.regular,
        regularAfter: r.ok ? l.regularPrice : before.regular,
        stockBefore: before.stock,
        stockAfter: r.ok ? l.inStock : before.stock,
        ...(r.ok ? {} : { error: l.lastError ?? 'Error desconocido' }),
      });
      const pt = pointFromResult(r);
      if (pt) {
        histories[l.id] = appendPoint(histories[l.id] ?? [], pt);
        await saveHistory(u, l.id, histories[l.id]);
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
    changes: results,
  });
  // Keep the listing order stable in the report.
  results.sort((a, b) => p.listings.findIndex((l) => l.id === a.listingId) - p.listings.findIndex((l) => l.id === b.listingId));
  p.lastCheck = { at: new Date().toISOString(), trigger: opts.trigger ?? 'auto', results };
  await saveProduct(u, p);
  await addCheck(u, p.id, p.lastCheck);
  if (!opts.silent) {
    for (const t of triggered) notes.push({ title: t.title, body: t.body, productId: p.id, kind: 'alert' });
  }
  await notify(u, notes);
  return p;
}

export async function recomputeSummary(u: UserDB, p: Product): Promise<Product> {
  p.summary = summarize(p.listings, await getHistories(u, p));
  return p;
}

/**
 * Products whose best price was a manual store's offer that has now ended get their summary recomputed, so
 * the home screen stops showing that price as current. Returns how many changed.
 */
export async function settleExpiredOffers(u: UserDB, products: Product[], now = Date.now()): Promise<number> {
  let n = 0;
  for (const p of products) {
    const best = p.listings.find((l) => l.id === p.summary?.bestListingId);
    if (!best || !isOfferExpired(best, now)) continue;
    await recomputeSummary(u, p);
    await saveProduct(u, p);
    n++;
  }
  return n;
}

/** Whether the cron should re-check this listing now, given the product's frequency. */
export function isDue(l: Listing, schedule: CheckSchedule, now = Date.now()): boolean {
  if (isManual(l)) return false;
  return isScheduleDue(l.lastCheckedAt, schedule, !!l.lastError, now);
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
  u: UserDB,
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
  const history = await getHistory(u, l.id);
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
  if (changed) await saveHistory(u, l.id, history);
  return true;
}

export async function backfillProduct(
  u: UserDB,
  productId: string,
  deadline: number,
  onProgress?: (x: BackfillProgress) => void,
): Promise<void> {
  const p = await getProduct(u, productId);
  if (!p) return;
  let touched = false;
  for (const l of p.listings) {
    if (Date.now() > deadline) break;
    touched = (await backfillListing(u, p, l, deadline, onProgress)) || touched;
  }
  if (touched) {
    // Reload to avoid clobbering edits made while we were fetching snapshots.
    const fresh = await getProduct(u, productId);
    if (!fresh) return;
    for (const l of fresh.listings) {
      const mine = p.listings.find((x) => x.id === l.id);
      if (mine) l.backfill = mine.backfill;
    }
    await recomputeSummary(u, fresh);
    await saveProduct(u, fresh);
  }
}

export interface CronResult {
  /** People whose products were looked at */
  users: number;
  /** People skipped because they haven't opened the app in a while */
  paused: number;
  checked: number;
  backfilled: number;
}

/** Time of each cron run that may go to Internet Archive history (it waits between requests, and waiting is billed). */
const backfillBudgetMs = () => (Number(process.env.CRON_BACKFILL_SECONDS) > 0 ? Number(process.env.CRON_BACKFILL_SECONDS) : 120) * 1000;

/**
 * Scheduled job, for every person (or only `userIds`): checks the listings that are due per each product's
 * frequency and that person's default, then spends a bounded slice of time on pending history backfill.
 * Each product is checked with its owner's data, settings and notification channels.
 */
export async function runCron(
  deadline: number,
  opts: { log?: (s: string) => void; force?: boolean; userIds?: string[]; via?: string } = {},
): Promise<CronResult> {
  const { log = console.log, force = false, via = 'cron' } = opts;
  const lim = limits();
  const ids = opts.userIds ?? (await listUserIds());
  const people: { u: UserDB; products: Product[]; due: { p: Product; ids: string[] }[] }[] = [];
  let paused = 0;
  for (const uid of ids) {
    const u = forUser(uid);
    // A run the person started themselves always goes; the automatic one skips people who stopped using the app.
    if (!opts.userIds) {
      const prof = await getProfile(u);
      if (prof && Date.now() - Date.parse(prof.lastSeenAt) > lim.inactiveDays * 86400_000) {
        paused++;
        continue;
      }
    }
    const products = (await listProducts(u)).filter((p) => !p.archived);
    await settleExpiredOffers(u, products);
    const settings = await getSettings(u);
    // Oldest first so a short budget still rotates through everything.
    const due = products
      .map((p) => {
        const sched = scheduleFor(p, settings);
        return { p, ids: p.listings.filter((l) => !isManual(l) && (force || isDue(l, sched))).map((l) => l.id) };
      })
      .filter((x) => x.ids.length)
      .sort((a, b) => (a.p.summary?.computedAt ?? '').localeCompare(b.p.summary?.computedAt ?? ''));
    people.push({ u, products, due });
  }

  // Interleave people so one long list can't starve everyone else when time runs short.
  const queue: { u: UserDB; p: Product; ids: string[] }[] = [];
  for (let i = 0; people.some((x) => i < x.due.length); i++) for (const x of people) if (i < x.due.length) queue.push({ u: x.u, ...x.due[i] });

  const checkedBy = new Map<string, number>();
  let checked = 0;
  const workers = Array.from({ length: 4 }, async () => {
    while (queue.length && Date.now() < deadline - 15_000) {
      const { u, p, ids } = queue.shift()!;
      try {
        // Re-read to pick up edits made since listProducts.
        const fresh = (await getProduct(u, p.id)) ?? p;
        await checkProduct(u, fresh, { listingIds: ids, trigger: 'auto' });
        checked++;
        checkedBy.set(u.userId, (checkedBy.get(u.userId) ?? 0) + 1);
        log(`checked ${u.userId.slice(0, 8)}…/${p.id}`);
      } catch (e) {
        log(`check failed ${u.userId.slice(0, 8)}…/${p.id}: ${(e as Error).message}`);
      }
    }
  });
  await Promise.all(workers);

  let backfilled = 0;
  const backfillUntil = Math.min(deadline - 5_000, Date.now() + backfillBudgetMs());
  const pending = people.flatMap((x) =>
    x.products.filter((p) => p.listings.some((l) => ['pending', 'running'].includes(l.backfill?.status))).map((p) => ({ u: x.u, p })),
  );
  for (const { u, p } of pending) {
    if (Date.now() > backfillUntil - 5_000) break;
    await backfillProduct(u, p.id, backfillUntil);
    backfilled++;
  }

  const at = new Date().toISOString();
  await Promise.all(people.map((x) => saveCronLast(x.u, { at, checked: checkedBy.get(x.u.userId) ?? 0, via }).catch(() => {})));
  return { users: people.length, paused, checked, backfilled };
}
