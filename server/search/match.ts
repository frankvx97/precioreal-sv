// Pure query parsing + same-product scoring (no I/O).
import type { MarketMatch } from '../../shared/types';
import type { SearchQuery } from './types';

const BRANDS = [
  'hisense', 'tcl', 'samsung', 'lg', 'sony', 'panasonic', 'philips', 'xiaomi', 'vizio', 'roku', 'sharp', 'toshiba', 'rca', 'jvc', 'hyundai',
  'whirlpool', 'mabe', 'frigidaire', 'electrolux', 'ge', 'haier', 'midea', 'daewoo', 'indurama', 'bosch', 'kitchenaid', 'maytag', 'amana', 'beko',
  'oster', 'black+decker', 'black & decker', 'hamilton beach', 'ninja', 'cuisinart', 't-fal', 'tefal', 'imusa', 'nutribullet', 'instant pot', 'dyson', 'irobot',
  'apple', 'huawei', 'motorola', 'honor', 'oppo', 'realme', 'nokia', 'zte', 'infinix', 'tecno', 'google', 'oneplus',
  'lenovo', 'hp', 'dell', 'asus', 'acer', 'msi', 'microsoft', 'epson', 'canon', 'brother', 'nintendo', 'playstation', 'xbox',
  'jbl', 'bose', 'sennheiser', 'logitech', 'anker', 'garmin', 'amazfit', 'klipx', 'argom', 'premier', 'atvio', 'kalley', 'westinghouse',
];
const BRAND_DISPLAY: Record<string, string> = { lg: 'LG', tcl: 'TCL', hp: 'HP', ge: 'GE', jbl: 'JBL', msi: 'MSI', rca: 'RCA', jvc: 'JVC', zte: 'ZTE' };

/** Very rough brand guess from a TV model code when the title doesn't name the brand (Omnisport). */
const MODEL_BRAND: [RegExp, string][] = [
  [/^(UN|QN)\d{2}/, 'samsung'],
  [/^(OLED\d{2}|\d{2}(UR|UQ|UP|UT|UA|NANO|QNED)\d)/, 'lg'],
  [/^(KD|XR|XBR|K)\d{2,3}[A-Z]/, 'sony'],
  [/^\d{2,3}(U\d|A\d|H\d|E\d|R\d)/, 'hisense'],
  [/^\d{2,3}(C\d|QM\d|P\d|S\d|X\d)/, 'tcl'],
];

const STOP = new Set(
  'de del con para el la los las y en un una al por sin the with and for of a an in on to by w new nuevo nueva modelo model series serie class pulgadas pulgada pulg inch inches in cm color negro black blanco white gris plata silver'.split(
    ' ',
  ),
);
const SYN: Record<string, string> = {
  refrigeradora: 'refrigerador', refrigeradoras: 'refrigerador', refrigerator: 'refrigerador', refri: 'refrigerador', fridge: 'refrigerador',
  pantalla: 'tv', televisor: 'tv', television: 'tv', televisión: 'tv', pantallas: 'tv',
  lavadora: 'lavadora', washer: 'lavadora', secadora: 'secadora', dryer: 'secadora', microondas: 'microondas', microwave: 'microondas',
  pies: 'ft', cubicos: 'ft3', 'cúbicos': 'ft3',
};

/** Accessories / parts that mention the model they fit ("Compatible with Ninja AF101", "Soporte para TV 100\""). */
const ACCESSORY_RE =
  /\b(compatible|compatibles|replacement|repuestos?|accesorios?|accessor(y|ies)|covers?|fundas?|protector(es)?|soportes?|wall mounts?|brackets?|trays?|bandejas?|remote|control remoto|cables?|adaptador|adapter|parts?|piezas?|stickers?|skins?|para|for)\b/i;

/** The part of a title before it names the product's brand/model: "Soporte para TV Hisense 100U7Q" → "Soporte para TV ". */
function lead(title: string, q: SearchQuery): string {
  const f = fold(title).toLowerCase();
  const idx = [q.brand ?? '', q.model?.toLowerCase() ?? ''].filter((x) => x.length >= 2)
    .map((x) => f.search(new RegExp(`(^|[^a-z0-9])${x.replace(/[^a-z0-9]/g, '.')}($|[^a-z0-9])`)))
    .filter((i) => i >= 0);
  return idx.length ? f.slice(0, Math.min(...idx)) : '';
}

const UNIT_RE =
  /^\d+(GB|TB|MB|GHZ|HZ|MHZ|W|KW|V|VAC|MAH|BTU|BTUS|PULG|PULGADAS|IN|INCH|CM|MM|M|L|LT|LTS|ML|LB|LBS|KG|G|OZ|P|K|MP|PIES|PCU|CP|PC|PZ|PZS|PCS|X|NITS|ZONAS|ZONES|FT|CU|TON)$/;
const PREFIX_REJECT = /^(HDR|DDR|LPDDR|USB|HDMI|WIFI|SEER|IP|GEN|DOLBY|IMAX|ATMOS|DTS|PCIE|NVME|SATA|LTE|BT|VRR|HZ)\d/;

export const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '');

function decode(s: string): string {
  return s.replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&').replace(/[“”″]/g, '"');
}

/** All model-like tokens in a title, normalized (uppercase, no dashes). */
export function modelTokens(title: string): string[] {
  const out: string[] = [];
  for (const raw of decode(title).split(/[^A-Za-z0-9-]+/)) {
    const t = raw.replace(/^-+|-+$/g, '');
    if (t.length < 4) continue;
    const n = norm(t);
    if (n.length < 5 || n.length > 20) continue;
    const digits = (n.match(/\d/g) || []).length;
    const letters = (n.match(/[A-Z]/g) || []).length;
    if (digits < 2 || letters < 1) continue;
    if (UNIT_RE.test(n) || PREFIX_REJECT.test(n) || /^\d+X\d+/.test(n) || /^(19|20)\d{2}[A-Z]?$/.test(n)) continue;
    // "4K", "8K" glued to numbers or pure resolutions
    if (/^\d{3,4}P$/.test(n)) continue;
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

function pickModel(title: string): string | null {
  const toks = modelTokens(title);
  if (!toks.length) return null;
  // Prefer tokens that mix letters and digits several times (98C7L, UN50U8000HPXPA), then length.
  const rank = (t: string) => (t.match(/[A-Z]+|\d+/g) || []).length * 10 + t.length;
  return [...toks].sort((a, b) => rank(b) - rank(a))[0];
}

/** Brands that also name platforms/features ("Google TV", "Roku TV", "Apple AirPlay"): only used when nothing else matches. */
const SECONDARY = new Set(['google', 'roku', 'microsoft', 'apple', 'xbox', 'playstation', 'nintendo', 'dolby']);

/** First brand named in the title (by position), preferring real makers over platform names. */
export function brandOf(title: string): string | null {
  const t = ' ' + fold(decode(title).toLowerCase()).replace(/[^a-z0-9+&]+/g, ' ') + ' ';
  let best: { b: string; i: number; sec: boolean } | null = null;
  for (const b of BRANDS) {
    const i = t.indexOf(' ' + b + ' ');
    if (i < 0) continue;
    const sec = SECONDARY.has(b);
    if (!best || (best.sec && !sec) || (best.sec === sec && i < best.i)) best = { b, i, sec };
  }
  return best?.b ?? null;
}

/** Screen size in inches, from 98" / 98 pulgadas / 98-Inch / 100'' or a leading-digit TV model. */
export function sizeOf(title: string, model?: string | null): number | null {
  const t = decode(title);
  const m = t.match(/(?:^|[^\d.])(\d{2,3})(?:\.\d)?\s*(?:"|''|”|-?\s*(?:pulgadas|pulgada|pulg|inch(?:es)?|in\b|class\b))/i);
  if (m) return Number(m[1]);
  const mm = model ?? null;
  if (mm && /(tv|pantalla|televisor|monitor|miniled|qled|oled|uhd|4k)/i.test(t)) {
    const lead = mm.match(/^(?:UN|QN|KD|XR|XBR|K|OLED)?(\d{2,3})[A-Z]/);
    if (lead) {
      const n = Number(lead[1]);
      if (n >= 19 && n <= 120) return n;
    }
  }
  return null;
}

/** Leading size digits + series code: 100U7Q → { size: '100', series: 'U7' }, 98QM7L → { '98', 'QM7' }. */
export function seriesOf(model: string | null): { size: string; series: string } | null {
  if (!model) return null;
  const m = norm(model).match(/^(?:UN|QN|KD|XR|XBR|K|OLED)?(\d{2,3})([A-Z]{1,4}\d{1,4})/);
  return m ? { size: m[1], series: m[2] } : null;
}

function tokens(title: string, drop: string[] = []): Set<string> {
  const out = new Set<string>();
  const dropN = new Set(drop.map(norm));
  for (let w of fold(decode(title).toLowerCase()).replace(/(\d),(\d{3})/g, '$1$2').split(/(?:[^a-z0-9+.]|\.(?!\d))+/)) {
    w = w.replace(/^\.+|\.+$/g, '');
    if (!w || (w.length < 2 && !/\d/.test(w)) || STOP.has(w)) continue;
    if (dropN.has(norm(w))) continue;
    w = SYN[w] ?? w;
    out.add(w);
  }
  return out;
}

export function cleanTitle(title: string): string {
  return decode(title).replace(/\|/g, ' ').replace(/\s+/g, ' ').trim();
}

export function parseQuery(title: string, sku?: string | null): SearchQuery {
  const name = cleanTitle(title);
  let model = pickModel(name);
  // A store SKU that looks like a model code (letters + digits) is also useful.
  const s = sku?.trim() || null;
  if (!model && s && /[A-Za-z]/.test(s) && /\d/.test(s) && modelTokens(s).length) model = norm(s);
  let brand = brandOf(name);
  if (!brand && model) brand = MODEL_BRAND.find(([re]) => re.test(model!))?.[1] ?? null;
  return { name, model, sku: s, brand };
}

export function displayBrand(b: string | null): string {
  if (!b) return '';
  return BRAND_DISPLAY[b] ?? b.replace(/\b\w/g, (c) => c.toUpperCase());
}

function lcp(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

/** 0..1 similarity between two model codes (already normalized). */
export function modelSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const p = lcp(a, b);
  const min = Math.min(a.length, b.length);
  const max = Math.max(a.length, b.length);
  if (p === min && p >= 5 && max - min <= 4) return 0.9; // WRJ43BKTWW vs WRJ43BKTWWA, UN50U8000 vs UN50U8000HPXPA
  if (p >= 7 && p >= 0.6 * max) return 0.8; // UN50U8000HPXPA vs UN50U8000FPXPA (regional/year letters)
  const sa = seriesOf(a);
  const sb = seriesOf(b);
  if (sa && sb && sa.size === sb.size && sameSeries(sa.series, sb.series)) return 0.7; // 100U7Q vs 100U75QG: same size + U7 series
  return 0;
}

/** "U7" ≈ "U7" and "U7" ≈ "U75" (one extra trailing digit = sub-series), but not "U7" vs "U8" or "C7" vs "QM7". */
function sameSeries(a: string, b: string): boolean {
  if (a === b) return true;
  const [, la, da] = a.match(/^([A-Z]+)(\d+)$/) ?? [];
  const [, lb, db] = b.match(/^([A-Z]+)(\d+)$/) ?? [];
  if (!la || la !== lb) return false;
  const [s, l] = da.length <= db.length ? [da, db] : [db, da];
  return l.length - s.length === 1 && l.startsWith(s);
}

function brandConflict(qBrand: string | null, candTitle: string): boolean {
  if (!qBrand) return false;
  const cb = brandOf(candTitle);
  return !!cb && cb !== qBrand;
}

export function scoreMatch(
  q: SearchQuery,
  candidateTitle: string,
  candidateSku?: string,
): { score: number; matchedBy: MarketMatch['matchedBy'] } {
  const title = cleanTitle(candidateTitle);
  if (ACCESSORY_RE.test(lead(title, q)) && !ACCESSORY_RE.test(lead(q.name, q))) return { score: 0, matchedBy: 'name' };
  const conflict = brandConflict(q.brand, title);
  let best: { score: number; matchedBy: MarketMatch['matchedBy'] } = { score: 0, matchedBy: 'name' };
  const take = (score: number, matchedBy: MarketMatch['matchedBy']) => {
    if (score > best.score) best = { score, matchedBy };
  };

  const qm = q.model ? norm(q.model) : null;
  const candModels = modelTokens(title);
  if (candidateSku && modelTokens(candidateSku).length) candModels.push(norm(candidateSku));

  // 1. Model code
  if (qm && !conflict) {
    // Short codes (AF101, 98C7L) collide across brands (furnace igniters, wheels…): require the brand in the title.
    // Long codes (WRJ43BKTWW, UN55U8000FPXPA) are distinctive enough on their own.
    const brandOk = !q.brand || brandOf(title) === q.brand || new RegExp(`(^|[^a-z0-9])${q.brand.replace(/[^a-z0-9]/g, '.')}($|[^a-z0-9])`).test(fold(title).toLowerCase());
    const factor = brandOk ? 1 : qm.length >= 8 ? 0.85 : 0;
    const compact = norm(title);
    if (qm.length >= 5 && compact.includes(qm)) take(0.95 * factor, 'model');
    for (const c of candModels) take(modelSimilarity(qm, c) * factor, 'model');
  }

  // 2. Store SKU (e.g. Unicomer shares SKUs between La Curacao and Tropigas)
  if (q.sku && candidateSku) {
    const a = norm(q.sku);
    const b = norm(candidateSku);
    if (a.length >= 5 && a === b) take(0.9, 'sku');
  }
  if (best.score >= 0.7) return { score: round(best.score), matchedBy: best.matchedBy };
  if (conflict) return { score: round(best.score), matchedBy: best.matchedBy };

  // 3. Name similarity (capped: never as sure as a model code)
  const qSize = sizeOf(q.name, q.model);
  const cSize = sizeOf(title, candModels[0]);
  if (qSize && cSize && Math.abs(qSize - cSize) > 1) return { score: round(best.score), matchedBy: best.matchedBy };
  if (quantityConflict(q.name, title)) return { score: round(Math.min(best.score, 0.3)), matchedBy: best.matchedBy };
  const qt = tokens(q.name, qm ? [qm] : []);
  const ct = tokens(title, candModels);
  let inter = 0;
  for (const t of qt) if (ct.has(t)) inter++;
  if (qt.size && ct.size) {
    const dice = (2 * inter) / (qt.size + ct.size);
    const overlap = inter / Math.min(qt.size, ct.size);
    const sim = (dice + overlap) / 2;
    const cBrand = brandOf(title);
    const brandMatch = !!q.brand && cBrand === q.brand;
    const sizeMatch = !!qSize && qSize === cSize;
    let s = Math.min(0.62, 0.6 * sim + (brandMatch ? 0.1 : 0) + (sizeMatch ? 0.05 : 0));
    // We know the model code but the candidate doesn't carry it: names alone aren't enough
    // (a "Hisense 100\" TV" is as likely a sibling model). Sibling models with their own code score even lower.
    if (qm) s = Math.min(s, candModels.length ? 0.35 : 0.45);
    // Same size + same series word ("Hisense 100\" Class U7" for 100U7Q): US naming without model code.
    const ser = seriesOf(qm);
    if (ser && sizeMatch && (brandMatch || !q.brand) && !candModels.length) {
      const words = seriesWords(title);
      if (words.includes(ser.series)) s = Math.max(s, 0.6 + 0.05 * sim);
    }
    take(s, 'name');
  }
  return { score: round(best.score), matchedBy: best.matchedBy };
}

const round = (n: number) => Math.round(n * 100) / 100;

const QTY_UNITS: [RegExp, string][] = [
  [/^(pies|pie|ft|cp|pcu|cu)$/, 'ft3'],
  [/^(l|lt|lts|litros?|liters?)$/, 'l'],
  [/^(gb)$/, 'gb'],
  [/^(tb)$/, 'tb'],
  [/^(btu|btus)$/, 'btu'],
  [/^(w|watts?|vatios)$/, 'w'],
  [/^(qt|quarts?|cuartos?)$/, 'qt'],
  [/^(kg|kilos?)$/, 'kg'],
  [/^(lb|lbs|libras?)$/, 'lb'],
];

/** "0.7 pies" vs "0.9 pies", "128GB" vs "256GB", "12000 BTU" vs "18000 BTU". */
function quantities(title: string): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  const t = fold(decode(title).toLowerCase()).replace(/(\d),(\d{3})/g, '$1$2');
  for (const m of t.matchAll(/(\d+(?:\.\d+)?)\s*(?:-\s*)?([a-z]+)/g)) {
    const unit = QTY_UNITS.find(([re]) => re.test(m[2]))?.[1];
    if (!unit) continue;
    if (!out.has(unit)) out.set(unit, new Set());
    out.get(unit)!.add(Number(m[1]));
  }
  return out;
}

export function quantityConflict(a: string, b: string): boolean {
  const qa = quantities(a);
  const qb = quantities(b);
  for (const [u, va] of qa) {
    const vb = qb.get(u);
    if (vb && ![...va].some((x) => vb.has(x))) return true;
  }
  return false;
}

/** Standalone series words like "U7", "QM7", "UR8", "C7" (not 4K / HDR10 / sizes). */
function seriesWords(title: string): string[] {
  return decode(title)
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter((w) => /^[A-Z]{1,3}\d{1,2}$/.test(w) && !/^(HDR|DDR|USB|HDMI|WIFI|GEN|BT|PS|IP)\d|^R\d{2}$/.test(w));
}

/** Search terms to try in order: model code, then brand + size/name tokens. */
export function searchTerms(q: SearchQuery, opts: { country: 'SV' | 'US'; sku?: boolean } = { country: 'SV' }): string[] {
  const terms: string[] = [];
  const add = (t: string | null | undefined) => {
    const v = t?.replace(/\s+/g, ' ').trim();
    if (v && v.length >= 3 && !terms.some((x) => x.toLowerCase() === v.toLowerCase())) terms.push(v);
  };
  const brand = displayBrand(q.brand);
  // US engines are noisy on bare codes ("AF101" → furnace parts); prefix the brand there.
  if (q.model) add(opts.country === 'US' && brand ? `${brand} ${q.model}` : q.model);
  if (opts.sku && q.sku && /^\d{8,}$/.test(q.sku)) add(q.sku);
  const size = sizeOf(q.name, q.model);
  const ser = seriesOf(q.model);
  if (opts.country === 'US') {
    if (brand && size && ser) add(`${brand} ${size} ${ser.series}`);
    else if (brand && size) add(`${brand} ${size} inch ${/(tv|pantalla|televisor|miniled|qled|oled)/i.test(q.name) ? 'TV' : ''}`);
    // No model and no size: a Spanish keyword search on a US store finds nothing useful, so skip it.
    return terms;
  }
  if (brand && size) add(`${brand} ${size}`);
  else if (brand) add([brand, ...keyWords(q, 2)].join(' '));
  else if (!q.model) add(keyWords(q, 4).join(' '));
  return terms;
}

function keyWords(q: SearchQuery, n: number): string[] {
  const drop = new Set([q.brand ?? '', q.model ? q.model.toLowerCase() : '']);
  return cleanTitle(q.name)
    .split(/\s+/)
    .filter((w) => {
      const f = fold(w.toLowerCase()).replace(/[^a-z0-9]/g, '');
      return f.length >= 3 && !STOP.has(f) && !drop.has(f) && !/^\d+$/.test(f);
    })
    .slice(0, n);
}
