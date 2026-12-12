import { isOfferExpired } from './manual';
import type { Listing, PricePoint, ProductSummary, Verdict } from './types';

const DAY = 86_400_000;
/** A listing's last observed price is carried forward at most this many days. */
const MAX_CARRY_DAYS = 100;

export interface DailyPoint {
  day: string; // YYYY-MM-DD
  price: number | null;
  listingId: string | null;
}

export function dayKey(t: string | number | Date): string {
  const d = new Date(t);
  // Use El Salvador local day (UTC-6, no DST) so a 11pm check doesn't land on "tomorrow".
  const sv = new Date(d.getTime() - 6 * 3_600_000);
  return sv.toISOString().slice(0, 10);
}

function addDays(day: string, n: number): string {
  const d = new Date(day + 'T00:00:00Z');
  return new Date(d.getTime() + n * DAY).toISOString().slice(0, 10);
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY);
}

/** Last valid price per day for one listing (null price entries mark unavailability). */
function perDay(points: PricePoint[]): Map<string, number | null> {
  const sorted = [...points].sort((a, b) => a.t.localeCompare(b.t));
  const m = new Map<string, number | null>();
  for (const pt of sorted) {
    const k = dayKey(pt.t);
    // A successful reading beats a failure on the same day.
    if (pt.p == null && m.get(k) != null) continue;
    m.set(k, pt.p == null || pt.s === false ? null : pt.p);
  }
  return m;
}

/**
 * Builds the daily "best price across stores" series, carrying each listing's last price forward
 * until its next observation (prices are step functions).
 */
export function dailyBest(
  histories: Record<string, PricePoint[]>,
  until: Date = new Date(),
): DailyPoint[] {
  const perListing = Object.entries(histories)
    .map(([id, pts]) => ({ id, days: perDay(pts) }))
    .filter((l) => l.days.size > 0);
  if (!perListing.length) return [];
  let first: string | null = null;
  for (const l of perListing) for (const k of l.days.keys()) if (!first || k < first) first = k;
  const last = dayKey(until);
  const out: DailyPoint[] = [];
  const carry = new Map<string, { price: number | null; since: string }>();
  for (let d = first!; d <= last; d = addDays(d, 1)) {
    let best: number | null = null;
    let bestId: string | null = null;
    for (const l of perListing) {
      if (l.days.has(d)) carry.set(l.id, { price: l.days.get(d)!, since: d });
      const c = carry.get(l.id);
      if (!c || c.price == null) continue;
      if (daysBetween(c.since, d) > MAX_CARRY_DAYS) continue;
      if (best == null || c.price < best) {
        best = c.price;
        bestId = l.id;
      }
    }
    out.push({ day: d, price: best, listingId: bestId });
  }
  return out;
}

/** Per-listing daily series (for multi-store chart lines). */
export function dailySeries(points: PricePoint[], from: string, to: string): (number | null)[] {
  const days = perDay(points);
  const out: (number | null)[] = [];
  let cur: { price: number | null; since: string } | null = null;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    if (days.has(d)) cur = { price: days.get(d)!, since: d };
    out.push(cur && cur.price != null && daysBetween(cur.since, d) <= MAX_CARRY_DAYS ? cur.price : null);
  }
  return out;
}

export interface WindowStats {
  min: number | null;
  max: number | null;
  median: number | null;
  avg: number | null;
  minDay: string | null;
  count: number;
}

export function windowStats(series: DailyPoint[], fromDay: string, toDay: string): WindowStats {
  const vals: { v: number; d: string }[] = [];
  for (const p of series) if (p.day >= fromDay && p.day <= toDay && p.price != null) vals.push({ v: p.price, d: p.day });
  if (!vals.length) return { min: null, max: null, median: null, avg: null, minDay: null, count: 0 };
  let min = vals[0];
  let max = vals[0].v;
  let sum = 0;
  for (const x of vals) {
    if (x.v < min.v) min = x;
    if (x.v > max) max = x.v;
    sum += x.v;
  }
  const sorted = vals.map((x) => x.v).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return { min: min.v, max, median, avg: sum / vals.length, minDay: min.d, count: vals.length };
}

export interface Assessment {
  verdict: Verdict;
  title: string;
  text: string;
  current: number | null;
  claimedRegular: number | null;
  claimedDiscountPct: number | null;
  realDiscountPct: number | null; // vs 90-day median (positive = cheaper)
  stats30: WindowStats;
  stats90: WindowStats;
  stats180: WindowStats;
  stats365: WindowStats;
  statsAll: WindowStats;
  historyDays: number;
}

export const VERDICT_LABEL: Record<Verdict, string> = {
  insufficient: 'Historial insuficiente',
  all_time_low: 'Mínimo histórico',
  good: 'Buen precio',
  normal: 'Precio normal',
  high: 'Más caro de lo usual',
  fake_sale: 'Oferta dudosa',
  inflated: 'Precio inflado antes de rebajar',
  unavailable: 'No disponible',
};

const money = (n: number) =>
  '$' + n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
const pct = (n: number) => Math.round(n * 100) + '%';

/**
 * Decide whether the current price is a real deal. `claimedRegular` is the "antes/regular" price the
 * store shows next to the current price, if any.
 */
export function assess(
  series: DailyPoint[],
  claimedRegular: number | null,
  now: Date = new Date(),
): Assessment {
  const today = dayKey(now);
  const current = series.length ? series[series.length - 1].price : null;
  const firstDay = series.find((p) => p.price != null)?.day ?? today;
  const historyDays = daysBetween(firstDay, today) + 1;
  const prior = (n: number) => addDays(today, -n);
  const stats30 = windowStats(series, prior(30), today);
  const stats90 = windowStats(series, prior(90), today);
  const stats180 = windowStats(series, prior(180), today);
  const stats365 = windowStats(series, prior(365), today);
  const statsAll = windowStats(series, '0000-01-01', today);
  // Baseline excludes the last 2 days so a fresh drop doesn't drag the reference with it.
  const base90 = windowStats(series, prior(90), prior(2));
  const older = windowStats(series, prior(180), prior(31));
  const recent = windowStats(series, prior(30), prior(1));

  const claimed = claimedRegular != null && current != null && claimedRegular > current * 1.01 ? claimedRegular : null;
  const claimedDiscountPct = claimed && current != null ? (claimed - current) / claimed : null;
  const ref = base90.median ?? stats90.median;
  const realDiscountPct = ref && current != null ? (ref - current) / ref : null;

  const res = (verdict: Verdict, text: string): Assessment => ({
    verdict,
    title: VERDICT_LABEL[verdict],
    text,
    current,
    claimedRegular: claimed,
    claimedDiscountPct,
    realDiscountPct,
    stats30,
    stats90,
    stats180,
    stats365,
    statsAll,
    historyDays,
  });

  if (current == null) return res('unavailable', 'No pudimos leer un precio disponible en ninguna tienda.');

  const enough = historyDays >= 21 && (base90.count >= 7 || older.count >= 3);

  // 1) Price was raised recently and then "discounted" back to (or above) its older level.
  if (
    older.median != null &&
    recent.max != null &&
    recent.max > older.median * 1.08 &&
    current >= older.median * 0.97 &&
    current < recent.max
  ) {
    return res(
      'inflated',
      `En los últimos 30 días subió hasta ${money(recent.max)} y ahora lo "rebajan" a ${money(current)}, ` +
        `pero entre 1 y 6 meses atrás solía costar ~${money(older.median)}. No es una oferta real.`,
    );
  }

  const realPct = ref != null ? (ref - current) / ref : null;
  // A flat price is not a "low": require being at the minimum AND below the usual price.
  const isLow = enough && historyDays >= 30 && statsAll.min != null && current <= statsAll.min * 1.005 && realPct != null && realPct > 0.01;
  const neverSeen = claimed != null && statsAll.max != null && claimed > statsAll.max * 1.03 && historyDays >= 30;
  // The store's claimed discount is much bigger than the real one vs. the usual price.
  const exaggerated =
    claimed != null && realPct != null && claimedDiscountPct != null && claimedDiscountPct >= 0.1 && realPct < claimedDiscountPct * 0.4;
  const claimNote = () =>
    ` La tienda anuncia -${pct(claimedDiscountPct!)} (antes ${money(claimed!)}), pero contra el precio típico la rebaja real es ` +
    `${realPct! > 0 ? '-' + pct(realPct!) : 'nula'}.` +
    (neverSeen ? ` Nunca hemos visto el precio "antes" de ${money(claimed!)}.` : '');

  // 2) Real historical low beats everything else (but we still call out exaggerated claims).
  if (isLow) {
    const prevLow = windowStats(series, '0000-01-01', prior(1)).min;
    return res(
      'all_time_low',
      `Es el precio más bajo que hemos registrado en ${historyDays} días` +
        (prevLow && prevLow > current ? ` (antes el mínimo era ${money(prevLow)}).` : '.') +
        (ref && realPct! > 0.005 ? ` ${pct(realPct!)} por debajo del precio típico de 90 días.` : '') +
        (exaggerated ? claimNote() : ''),
    );
  }

  // 3) The store claims a discount but the price isn't really (much) lower than usual.
  if (claimed && enough && ref != null && (current >= ref * 0.98 || exaggerated)) {
    return res(
      'fake_sale',
      `La tienda dice que antes costaba ${money(claimed)} (-${pct(claimedDiscountPct!)}), ` +
        `pero el precio típico de los últimos 90 días fue ${money(ref)}` +
        (realPct! > 0.005 ? `: la rebaja real es solo de ${pct(realPct!)}.` : ', así que no hay rebaja real.') +
        (neverSeen ? ` Nunca hemos visto el precio "antes" de ${money(claimed)}.` : ''),
    );
  }

  if (!enough) {
    const extra = claimed
      ? ` La tienda indica precio regular de ${money(claimed)} (-${pct(claimedDiscountPct!)}), pero aún no podemos confirmarlo.`
      : '';
    return res(
      'insufficient',
      `Llevamos ${historyDays} día${historyDays === 1 ? '' : 's'} de historial; necesitamos ~3 semanas para juzgar si es buena oferta.` +
        extra,
    );
  }

  if (ref != null && current <= ref * 0.95) {
    return res(
      'good',
      `${money(current)} está ${pct((ref - current) / ref)} por debajo del precio típico de 90 días (${money(ref)}).` +
        (statsAll.min != null ? ` El mínimo registrado es ${money(statsAll.min)}.` : ''),
    );
  }
  if (ref != null && current >= ref * 1.05) {
    return res(
      'high',
      `Está ${pct((current - ref) / ref)} por encima del precio típico de 90 días (${money(ref)}). Mejor esperar.`,
    );
  }
  return res(
    'normal',
    `Ronda su precio típico de 90 días (${ref != null ? money(ref) : '—'}).` +
      (statsAll.min != null && statsAll.min < current * 0.995
        ? ` Ha llegado a costar ${money(statsAll.min)}.`
        : statsAll.max != null && statsAll.max > current * 1.02
          ? ' Es también el precio más bajo registrado.'
          : ''),
  );
}

/** Computes the cached summary stored on the product doc (used by the list view). */
/**
 * Histories as the charts and stats should see them: a manual store's flyer price stops being carried forward
 * after its "válido hasta" day (nothing is stored; the end is added only for the calculation).
 */
export function withOfferEnds(
  listings: Listing[],
  histories: Record<string, PricePoint[]>,
  now: number | Date = Date.now(),
): Record<string, PricePoint[]> {
  let out = histories;
  for (const l of listings) {
    if (!isOfferExpired(l, now) || !histories[l.id]?.length) continue;
    const end = addDays(l.validUntil!, 1);
    const pts = histories[l.id];
    if (pts.some((x) => dayKey(x.t) >= end)) continue; // a newer price was recorded after the offer
    if (out === histories) out = { ...histories };
    out[l.id] = [...pts, { t: `${end}T18:00:00.000Z`, p: null, src: 'manual' }];
  }
  return out;
}

export function summarize(
  listings: Listing[],
  histories: Record<string, PricePoint[]>,
  now: Date = new Date(),
): ProductSummary {
  const series = dailyBest(withOfferEnds(listings, histories, now), now);
  const best = pickBestListing(listings, now);
  const a = assess(series, best?.regularPrice ?? null, now);
  // Live price wins over series (series may lag if the latest check failed).
  const bestPrice = best?.currentPrice ?? a.current;
  let previousPrice: number | null = null;
  let changedAt: string | null = null;
  let sameSince: string | null = null;
  for (let i = series.length - 1; i >= 0; i--) {
    const p = series[i].price;
    if (p == null || bestPrice == null) continue;
    if (Math.abs(p - bestPrice) <= 0.009) {
      sameSince = series[i].day;
      continue;
    }
    previousPrice = p;
    changedAt = sameSince;
    break;
  }
  return {
    bestPrice,
    bestListingId: best?.id ?? null,
    bestStoreName: best?.storeName ?? null,
    previousPrice,
    changedAt,
    minPrice: a.statsAll.min,
    minAt: a.statsAll.minDay,
    maxPrice: a.statsAll.max,
    median90: a.stats90.median,
    verdict: a.verdict,
    verdictText: a.text,
    historyDays: a.historyDays,
    spark: series.slice(-45).map((p) => p.price),
    computedAt: now.toISOString(),
  };
}

export function pickBestListing(listings: Listing[], now: number | Date = Date.now()): Listing | null {
  let best: Listing | null = null;
  for (const l of listings) {
    if (l.currentPrice == null || l.inStock === false) continue;
    // A seller's flyer price stops counting once its "válido hasta" day has passed.
    if (isOfferExpired(l, now)) continue;
    if (!best || l.currentPrice < best.currentPrice!) best = l;
  }
  return best;
}
