import type { ListingSignals } from './types';

export interface SignalInsight {
  tone: 'bad' | 'warn' | 'neutral';
  text: string;
}

const DAY = 86_400_000;
const daysAgo = (iso: string, now: number) => Math.floor((now - Date.parse(iso)) / DAY);

/**
 * Human-readable insights for the "¿Es buena oferta?" card. `claimedDiscount` = the store shows an "antes" price.
 */
export function signalInsights(s: ListingSignals | undefined, claimedDiscount: boolean, storeName: string, now = Date.now()): SignalInsight[] {
  if (!s) return [];
  const out: SignalInsight[] = [];
  const born = s.releaseDate ?? s.imageDate;
  if (born) {
    const d = daysAgo(born, now);
    const what = s.releaseDate ? 'en el catálogo' : 'la foto del producto se subió';
    if (d >= 0 && d <= 45) {
      out.push({
        tone: claimedDiscount ? 'bad' : 'warn',
        text: s.releaseDate
          ? `${storeName} lo tiene ${what} desde hace solo ${d} día${d === 1 ? '' : 's'}${claimedDiscount ? ': es difícil que el precio «antes» haya estado vigente mucho tiempo.' : '.'}`
          : `En ${storeName}, ${what} hace ${d} día${d === 1 ? '' : 's'}${claimedDiscount ? ': la publicación es reciente, así que el «antes» pudo durar poco.' : '.'}`,
      });
    } else if (d > 45) {
      const months = Math.round(d / 30);
      out.push({ tone: 'neutral', text: `${storeName} lo vende desde hace ~${months >= 24 ? `${Math.round(months / 12)} años` : `${months} meses`}.` });
    }
  }
  const recent = (s.campaigns ?? []).filter((c) => daysAgo(c.date, now) <= 90 && daysAgo(c.date, now) >= -7);
  if (recent.length >= 3) {
    out.push({
      tone: claimedDiscount ? 'warn' : 'neutral',
      text: `Estuvo en ${recent.length} campañas en los últimos 3 meses (${recent
        .slice(-3)
        .map((c) => c.name.toLowerCase())
        .join(', ')}…). Si siempre está «en oferta», el precio con descuento es el precio real.`,
    });
  } else if (recent.length) {
    out.push({ tone: 'neutral', text: `Campañas recientes: ${recent.map((c) => c.name.toLowerCase()).join(', ')}.` });
  }
  if (s.saleEndsAt) {
    const d = -daysAgo(s.saleEndsAt, now);
    if (d >= 0) out.push({ tone: 'neutral', text: `El ahorro termina el ${s.saleEndsAt.split('-').reverse().join('/')}.` });
  }
  return out;
}

type ScanLike = {
  sv: { storeName: string; price: number | null; score: number; inStock?: boolean | null }[];
  us: { storeName: string; price: number | null; score: number }[];
};

/** Insights from the other-store search: cheaper elsewhere in SV, "antes" above the US price. */
export function marketInsights(scan: ScanLike | null | undefined, bestPrice: number | null, claimedRegular: number | null): SignalInsight[] {
  if (!scan || bestPrice == null) return [];
  const out: SignalInsight[] = [];
  const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
  const sv = scan.sv.filter((m) => m.price != null && m.score >= 0.75 && m.inStock !== false).sort((a, b) => a.price! - b.price!);
  if (sv[0] && sv[0].price! < bestPrice - 1) {
    out.push({ tone: 'warn', text: `En ${sv[0].storeName} parece estar más barato: ${money(sv[0].price!)} (${money(bestPrice - sv[0].price!)} menos).` });
  } else if (sv.length) {
    out.push({ tone: 'neutral', text: `Es el mejor precio entre ${sv.length + 1} tiendas salvadoreñas con este modelo.` });
  }
  const us = scan.us.filter((m) => m.price != null && m.score >= 0.6).sort((a, b) => a.price! - b.price!);
  if (us[0]) {
    const ref = us[0].price!;
    if (claimedRegular && claimedRegular > ref * 1.25) {
      out.push({
        tone: 'warn',
        text: `El precio «antes» (${money(claimedRegular)}) está ${Math.round((claimedRegular / ref - 1) * 100)}% por encima del precio en EE.UU. (${money(ref)} en ${us[0].storeName}, sin IVA ni importación).`,
      });
    } else {
      const diff = bestPrice / ref - 1;
      out.push({
        tone: 'neutral',
        text: `Referencia EE.UU.: ${money(ref)} en ${us[0].storeName} (aquí ${diff >= 0 ? '+' : ''}${Math.round(diff * 100)}%; allá sin IVA ni importación).`,
      });
    }
  }
  return out;
}
