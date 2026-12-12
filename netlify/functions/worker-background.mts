import type { Config } from '@netlify/functions';
import { isWorkerToken } from '../../server/auth';
import { forUser, isValidUserId, rootDB, type KV } from '../../server/db';
import { ALL_STEPS, type DiscoveryStep, runDiscovery } from '../../server/jobs';
import { runCron } from '../../server/tracker';

/**
 * Background function: up to 15 minutes. Invoked by the scheduler, after adding a product and from
 * "Revisar todo ahora". Only reachable with the internal token; the person is named by `userId`, which the
 * API takes from the verified Identity token, never from the browser.
 */
export default async (req: Request) => {
  if (!(await isWorkerToken(req.headers.get('x-worker-token')))) {
    console.warn('worker: bad token');
    return;
  }
  const { task, userId, productId, force, steps } = (await req.json().catch(() => ({}))) as {
    task?: string;
    userId?: string;
    productId?: string;
    force?: boolean;
    steps?: DiscoveryStep[];
  };
  if (userId !== undefined && !isValidUserId(userId)) {
    console.warn('worker: bad user id');
    return;
  }
  const deadline = Date.now() + 13 * 60_000;
  if ((task === 'discover' || task === 'backfill') && productId && userId) {
    const s = task === 'backfill' ? (['archive'] as DiscoveryStep[]) : (steps ?? ALL_STEPS).filter((x) => ALL_STEPS.includes(x));
    await runDiscovery(forUser(userId), productId, s, deadline);
    console.log('discovery done', productId, s);
    return;
  }
  if (task === 'cron') {
    // The automatic run covers everyone and has one app-wide lock; a run someone asked for covers only them.
    const lockStore: KV = userId ? forUser(userId).meta : rootDB().meta;
    const lock = await lockStore.get<{ until: number }>('cron-lock');
    if (lock && lock.until > Date.now()) {
      console.log('cron already running');
      return;
    }
    await lockStore.set('cron-lock', { until: deadline });
    try {
      const r = await runCron(deadline, { force: !!force, userIds: userId ? [userId] : undefined, via: userId ? 'manual' : 'background' });
      console.log('cron done', r);
    } finally {
      await lockStore.set('cron-lock', { until: 0 });
    }
  }
};

export const config: Config = {};
