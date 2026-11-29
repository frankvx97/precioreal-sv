import type { Config } from '@netlify/functions';
import { workerToken } from '../../server/auth';
import { db } from '../../server/db';
import { ALL_STEPS, type DiscoveryStep, runDiscovery } from '../../server/jobs';
import { runCron } from '../../server/tracker';

// Background function: up to 15 minutes. Invoked by the scheduler and after adding a product.
export default async (req: Request) => {
  if (req.headers.get('x-worker-token') !== (await workerToken())) {
    console.warn('worker: bad token');
    return;
  }
  const { task, productId, force, steps } = (await req.json().catch(() => ({}))) as {
    task?: string;
    productId?: string;
    force?: boolean;
    steps?: DiscoveryStep[];
  };
  const deadline = Date.now() + 13 * 60_000;
  if ((task === 'discover' || task === 'backfill') && productId) {
    const s = task === 'backfill' ? (['archive'] as DiscoveryStep[]) : (steps ?? ALL_STEPS).filter((x) => ALL_STEPS.includes(x));
    await runDiscovery(productId, s, deadline);
    console.log('discovery done', productId, s);
    return;
  }
  if (task === 'cron') {
    const lock = await db().meta.get<{ until: number }>('cron-lock');
    if (lock && lock.until > Date.now()) {
      console.log('cron already running');
      return;
    }
    await db().meta.set('cron-lock', { until: deadline });
    try {
      const r = await runCron(deadline, console.log, !!force);
      await db().meta.set('cron-last', { at: new Date().toISOString(), ...r, via: 'background' });
      console.log('cron done', r);
    } finally {
      await db().meta.set('cron-lock', { until: 0 });
    }
  }
};

export const config: Config = {};
