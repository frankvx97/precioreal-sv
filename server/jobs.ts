import type { DiscoveryStep, JobStep, MarketScan, Product, ProductJob } from '../shared/types';
import { getProduct, saveProduct, type UserDB } from './db';
import { imageLastModified, mergeSignals } from './signals';
import { backfillProduct, recomputeSummary } from './tracker';

export type { DiscoveryStep };
export const ALL_STEPS: DiscoveryStep[] = ['signals', 'market', 'archive'];

const LABELS: Record<DiscoveryStep, string> = {
  signals: 'Revisando datos de la tienda',
  market: 'Buscando en otras tiendas',
  archive: 'Buscando precios pasados',
};

const jobKey = (id: string) => `job:${id}`;
const scanKey = (id: string) => `scan:${id}`;

export const getJob = (u: UserDB, productId: string) => u.meta.get<ProductJob>(jobKey(productId));
export const getScan = (u: UserDB, productId: string) => u.meta.get<MarketScan>(scanKey(productId));
export const saveScan = (u: UserDB, productId: string, s: MarketScan) => u.meta.set(scanKey(productId), s);
export async function deleteJobData(u: UserDB, productId: string) {
  await Promise.all([u.meta.del(jobKey(productId)), u.meta.del(scanKey(productId))]);
}

/**
 * A job is considered dead if it hasn't reported anything for this long (background function was killed or
 * never started). Running jobs write a heartbeat every HEARTBEAT_MS, even while waiting on a slow request.
 */
const STALE_MS = 2 * 60_000;
const HEARTBEAT_MS = 30_000;
export const jobIsLive = (j: ProductJob | null | undefined) =>
  !!j && j.status === 'running' && Date.now() - Date.parse(j.updatedAt) < STALE_MS;

/** Creates the job record right away so the UI shows progress before the background function starts. */
export async function queueJob(u: UserDB, productId: string, steps: DiscoveryStep[]): Promise<ProductJob> {
  const now = new Date().toISOString();
  const job: ProductJob = {
    productId,
    status: 'running',
    startedAt: now,
    updatedAt: now,
    steps: steps.map((k) => ({ key: k, label: LABELS[k], status: 'pending' })),
  };
  await u.meta.set(jobKey(productId), job);
  return job;
}

/** Keeps the job record in sync, throttling writes for chatty progress updates. */
class JobTracker {
  private lastWrite = 0;
  /** Writes are chained so a slow early write can never overwrite a newer one. */
  private chain: Promise<void> = Promise.resolve();
  private heartbeat: ReturnType<typeof setInterval>;
  constructor(
    private u: UserDB,
    public job: ProductJob,
  ) {
    this.heartbeat = setInterval(() => void this.flush(), HEARTBEAT_MS);
  }

  step(key: DiscoveryStep): JobStep | undefined {
    return this.job.steps.find((s) => s.key === key);
  }

  async update(key: DiscoveryStep, patch: Partial<JobStep>, force = false) {
    const s = this.step(key);
    if (!s) return;
    Object.assign(s, patch);
    if (!force && Date.now() - this.lastWrite < 1_500) return;
    await this.flush();
  }

  flush(): Promise<void> {
    this.lastWrite = Date.now();
    this.chain = this.chain.then(async () => {
      this.job.updatedAt = new Date().toISOString();
      try {
        await this.u.meta.set(jobKey(this.job.productId), this.job);
      } catch (e) {
        console.warn('job write failed', (e as Error).message);
      }
    });
    return this.chain;
  }

  async finish() {
    clearInterval(this.heartbeat);
    this.job.status = this.job.steps.some((s) => s.status === 'error') && this.job.steps.every((s) => s.status !== 'done') ? 'error' : 'done';
    this.job.finishedAt = new Date().toISOString();
    await this.flush();
  }
}

/** Re-reads the product and applies a change, so concurrent edits from the UI aren't lost. */
async function patchProduct(u: UserDB, id: string, fn: (p: Product) => void | Promise<void>) {
  const p = await getProduct(u, id);
  if (!p) return null;
  await fn(p);
  await saveProduct(u, p);
  return p;
}

async function stepSignals(u: UserDB, t: JobTracker, productId: string) {
  const p = await getProduct(u, productId);
  if (!p) return;
  const targets = p.listings.filter((l) => l.image && !l.signals?.imageDate && !l.signals?.releaseDate);
  await t.update('signals', { status: 'running', done: 0, total: Math.max(targets.length, 1) }, true);
  const found: Record<string, string> = {};
  let i = 0;
  for (const l of targets) {
    await t.update('signals', { detail: l.storeName });
    const d = await imageLastModified(l.image);
    if (d) found[l.id] = d;
    await t.update('signals', { done: ++i });
  }
  if (Object.keys(found).length) {
    await patchProduct(u, productId, (fresh) => {
      for (const l of fresh.listings) if (found[l.id]) l.signals = mergeSignals(l.signals, { imageDate: found[l.id] });
    });
  }
  await t.update('signals', { status: 'done', done: targets.length, total: Math.max(targets.length, 1), detail: undefined }, true);
}

async function stepMarket(u: UserDB, t: JobTracker, productId: string) {
  const p = await getProduct(u, productId);
  if (!p) return;
  await t.update('market', { status: 'running', done: 0, total: undefined, detail: 'Preparando búsqueda' }, true);
  const { runMarketScan } = await import('./market');
  const scan = await runMarketScan(p, (done, total, name) => t.update('market', { done, total, detail: name }));
  await saveScan(u, productId, scan);
  const n = scan.sv.length + scan.us.length;
  await t.update(
    'market',
    { status: 'done', detail: n ? `${n} coincidencia${n === 1 ? '' : 's'}` : 'Sin coincidencias', done: undefined, total: undefined },
    true,
  );
}

async function stepArchive(u: UserDB, t: JobTracker, productId: string, deadline: number) {
  await t.update('archive', { status: 'running', detail: 'Buscando en Internet Archive' }, true);
  // Progress across listings: each listing reports processed/total of its own queue.
  const per: Record<string, { processed: number; total: number; found: number }> = {};
  await backfillProduct(u, productId, deadline, (x) => {
    if (x.total) per[x.listingId] = { processed: x.processed, total: x.total, found: x.found };
    const vals = Object.values(per);
    const total = vals.reduce((a, v) => a + v.total, 0);
    const done = vals.reduce((a, v) => a + v.processed, 0);
    void t.update('archive', {
      done: total ? done : undefined,
      total: total || undefined,
      detail: `${x.storeName}: ${x.detail ?? ''}`.trim(),
    });
  });
  const p = await getProduct(u, productId);
  const states = p?.listings.map((l) => l.backfill?.status) ?? [];
  const found = p?.listings.reduce((a, l) => a + (l.backfill?.found ?? 0), 0) ?? 0;
  const unfinished = states.some((s) => s === 'pending' || s === 'running');
  // Any listing whose lookup failed makes the step retryable, unless we still imported something.
  const failed = states.includes('error') && found === 0;
  await t.update(
    'archive',
    {
      status: failed ? 'error' : 'done',
      error: failed ? p?.listings.find((l) => l.backfill?.status === 'error')?.backfill.error : undefined,
      detail: unfinished
        ? `Continuará en la próxima revisión automática (${found} precios hasta ahora)`
        : found
          ? `${found} precio${found === 1 ? '' : 's'} pasados importados`
          : failed
            ? 'Internet Archive no respondió'
            : 'Sin capturas en Internet Archive',
    },
    true,
  );
}

/** Runs the discovery steps for a product, reporting progress in its job record. */
export async function runDiscovery(u: UserDB, productId: string, steps: DiscoveryStep[], deadline: number): Promise<void> {
  let job = await getJob(u, productId);
  if (!job || job.status !== 'running' || steps.some((s) => !job!.steps.find((x) => x.key === s))) job = await queueJob(u, productId, steps);
  const t = new JobTracker(u, job);
  try {
    for (const key of steps) {
      try {
        if (key === 'signals') await stepSignals(u, t, productId);
        else if (key === 'market') await stepMarket(u, t, productId);
        else if (key === 'archive') await stepArchive(u, t, productId, deadline);
      } catch (e) {
        console.error('discovery step failed', key, e);
        await t.update(key, { status: 'error', error: `Error inesperado (${(e as Error).message}); inténtalo de nuevo`, detail: undefined }, true);
      }
    }
    // Signals/backfill can change the verdict.
    await patchProduct(u, productId, async (p) => void (await recomputeSummary(u, p))).catch(() => {});
  } finally {
    await t.finish();
  }
}
