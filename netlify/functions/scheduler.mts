import type { Config } from '@netlify/functions';
import { workerToken } from '../../server/auth';
import { db } from '../../server/db';
import { appUrl } from '../../server/notify';
import { runCron } from '../../server/tracker';

// Runs every 6 hours (UTC). Each listing is only re-checked once ~20h have passed (failed ones after 5h),
// so in practice prices are read once a day with automatic retries.
export default async () => {
  const res = await fetch(appUrl('/.netlify/functions/worker-background'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-worker-token': await workerToken() },
    body: JSON.stringify({ task: 'cron' }),
  }).catch((e) => {
    console.warn('could not reach background worker', e);
    return null;
  });
  if (res && res.status === 202) {
    console.log('background worker started');
    return;
  }
  // Fallback: do as much as fits in the 30s scheduled-function limit.
  console.log('background worker unavailable (status', res?.status, '), running inline');
  const r = await runCron(Date.now() + 24_000);
  await db().meta.set('cron-last', { at: new Date().toISOString(), ...r, via: 'scheduled' });
};

export const config: Config = { schedule: '0 0,6,12,18 * * *' };
