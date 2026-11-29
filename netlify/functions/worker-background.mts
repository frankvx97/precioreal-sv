import type { Config } from '@netlify/functions';
import { workerToken } from '../../server/auth';
import { db } from '../../server/db';
import { backfillProduct, runCron } from '../../server/tracker';

// Background function: up to 15 minutes. Invoked by the scheduler and after adding a product.
export default async (req: Request) => {
  if (req.headers.get('x-worker-token') !== (await workerToken())) {
    console.warn('worker: bad token');
    return;
  }
  const { task, productId, force } = (await req.json().catch(() => ({}))) as { task?: string; productId?: string; force?: boolean };
  const deadline = Date.now() + 13 * 60_000;
  if (task === 'backfill' && productId) {
    await backfillProduct(productId, deadline);
    console.log('backfill done', productId);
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
