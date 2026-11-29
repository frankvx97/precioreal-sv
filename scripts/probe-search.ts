// Usage: node --experimental-strip-types scripts/probe-search.ts "<product title>" [sku] [--sv|--us] [--exclude=<storeId>]
// Runs the live cross-store search and prints matches per store.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

// The server code uses extensionless imports (bundler style) and TS parameter properties (server/http.ts);
// teach Node to resolve them to .ts files and transform (not just strip) the TypeScript.
registerHooks({
  load(url, context, next) {
    if (url.startsWith('file:') && url.endsWith('.ts') && !url.includes('/node_modules/')) {
      const src = readFileSync(fileURLToPath(url), 'utf8');
      return { format: 'module', source: stripTypeScriptTypes(src, { mode: 'transform', sourceUrl: url }), shortCircuit: true };
    }
    return next(url, context);
  },
  resolve(specifier, context, next) {
    if ((specifier.startsWith('.') || specifier.startsWith('/')) && context.parentURL?.startsWith('file:') && !/\.[cm]?[jt]s$/.test(specifier)) {
      const base = new URL(specifier, context.parentURL);
      const p = fileURLToPath(base);
      for (const cand of [p + '.ts', p + '/index.ts']) if (existsSync(cand) && statSync(cand).isFile()) return next(new URL('file://' + cand).href, context);
    }
    return next(specifier, context);
  },
});

const args = process.argv.slice(2);
const flags = args.filter((a) => a.startsWith('--'));
const [title, sku] = args.filter((a) => !a.startsWith('--'));
if (!title) {
  console.log('Usage: node --experimental-strip-types scripts/probe-search.ts "<product title>" [sku] [--sv|--us] [--exclude=<storeId>]');
  process.exit(1);
}
const { parseQuery, searchAll, usSearchLinks } = await import('../server/search/index.ts');
const q = parseQuery(title, sku ?? null);
const ex = flags.find((f) => f.startsWith('--exclude='));
if (ex) q.excludeStore = ex.split('=')[1];
const countries: ('SV' | 'US')[] = flags.includes('--sv') ? ['SV'] : flags.includes('--us') ? ['US'] : ['SV', 'US'];
console.log('query:', q);
const t0 = Date.now();
const r = await searchAll(q, {
  countries,
  onProgress: (d, n, name) => console.log(`  [${d}/${n}] ${name} (${((Date.now() - t0) / 1000).toFixed(1)}s)`),
});
for (const [label, list] of [['SV', r.sv], ['US', r.us]] as const) {
  console.log(`\n== ${label}: ${list.length} matches`);
  for (const m of list) {
    console.log(
      `  ${m.storeName.padEnd(18)} ${String(m.price ?? '-').padStart(8)} reg=${m.regularPrice ?? '-'} stock=${m.inStock} ${m.matchedBy}:${m.score}  ${m.title}`,
    );
    console.log(`  ${''.padEnd(18)} ${m.url}`);
  }
}
if (r.errors.length) console.log('\nerrors:', r.errors);
console.log('\nUS links:');
for (const l of usSearchLinks(q)) console.log(`  ${l.name}: ${l.url}`);
console.log(`\n${((Date.now() - t0) / 1000).toFixed(1)}s total`);
