// Usage: npx tsx scripts/probe.ts [url ...]  — runs the live scrapers against sample URLs.
import { scrapeUrl } from '../server/stores';

const SAMPLES = [
  'https://sv.siman.com/tv-led-smart-98-crystal-uhd-4k-105266645/p',
  'https://www.walmart.com.sv/pantalla-samsung-led-smart-4k-un65u8000-65-pulgadas-1-in-2-54-cm-0/p',
  'https://www.lacuracaonline.com/elsalvador/televisor-tcl-50s5lr-roku-tv-qled-50-fhd-472540900018/p',
  'https://www.almacenestropigas.com.sv/televisor-tcl-98-qd-miniled-4k-uhd-98c7l-472543000012/p',
  'https://www.omnisport.com/productos/4k-tv-85nu850-85',
  'https://www.pricesmart.com/es-sv/producto/tcl-127-cm-50-pulgadas-google-tv-4k-uhd-hdr-tv-50s551g-525860/525860',
  'https://www.prado.com.sv/pantalla-mini-led-4k-samsung-50-pulgadas-un50m70hapxp-201334',
  'https://www.officedepot.com.sv/officedepotSV/en/Archivadores/ARCHIVADOR-OFFICE-DEPOT-T-C/p/1203000020',
];
const urls = process.argv.slice(2).length ? process.argv.slice(2) : SAMPLES;
const results = await Promise.all(urls.map(async (u) => { const t = Date.now(); const r = await scrapeUrl(u); return { ms: Date.now() - t, ...r }; }));
for (const r of results) {
  console.log(`${r.ok ? 'OK ' : 'ERR'} ${r.storeName.padEnd(18)} ${String(r.price ?? '-').padStart(8)} reg=${r.regularPrice ?? '-'} stock=${r.inStock} via=${r.via ?? '-'} ${r.ms}ms`);
  console.log(`    ${r.title ?? ''} | sku=${r.sku ?? '-'} | img=${(r.image ?? '-').slice(0, 70)} ${r.error ? '| ' + r.error : ''}`);
}
