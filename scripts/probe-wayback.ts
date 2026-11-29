// Usage: node --experimental-strip-types scripts/probe-wayback.ts <url> [maxSnapshots] [title]
import { adapterFor } from '../server/stores';
import { archiveTokens, fetchSnapshot, listSnapshots } from '../server/wayback';

const url = process.argv[2];
const max = Number(process.argv[3] ?? 4);
const title = process.argv[4] ?? '';
const tokens = archiveTokens(url, title);
console.log('tokens', tokens);
const snaps = await listSnapshots(url, { tokens, onStatus: (m) => console.log('·', m) });
console.log(`${snaps.length} snapshots`, snaps.slice(0, 8).map((s) => s.ts).join(' '));
const ad = adapterFor(url);
for (const s of snaps.slice(0, max)) {
  try {
    const html = await fetchSnapshot(s.ts, s.original);
    const x = ad.parseHtml!(html, s.original);
    console.log(s.ts, x.price, x.regularPrice, x.via, (x.title ?? '').slice(0, 50));
  } catch (e) { console.log(s.ts, 'ERR', (e as Error).message); }
}
