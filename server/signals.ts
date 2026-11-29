import type { ListingSignals } from '../shared/types';

export type RawSignals = Omit<ListingSignals, 'fetchedAt'>;

const isoDay = (s: string | undefined | null) => {
  if (!s) return undefined;
  const t = Date.parse(s);
  return Number.isNaN(t) ? undefined : new Date(t).toISOString().slice(0, 10);
};

/**
 * Siman names VTEX collections with a DDMMYY prefix: "271126 - SV BLACK FRIDAY PANTALLAS", "161126- SV LIVE…".
 * Returns the ISO day or null when the prefix isn't a plausible date.
 */
export function clusterDate(name: string): string | null {
  const m = name.trim().match(/^(\d{2})(\d{2})(\d{2})(?!\d)/);
  if (!m) return null;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), 2000 + Number(m[3])];
  if (d < 1 || d > 31 || mo < 1 || mo > 12 || y < 2015 || y > 2099) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1) return null;
  return dt.toISOString().slice(0, 10);
}

/** Pretty campaign name: drop the date prefix and country/channel noise. */
function campaignName(name: string): string {
  return name
    .replace(/^\d{6}\s*-?\s*/, '')
    .replace(/^(SV|REG)\s*[-–]?\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Signals from a VTEX catalog product (Siman, Walmart, La Despensa). */
export function vtexSignals(p: any): RawSignals {
  const out: RawSignals = {};
  const rel = isoDay(p?.releaseDate);
  // VTEX uses 0001-01-01 / far-future placeholders; ignore those.
  if (rel && rel > '2005-01-01' && rel <= new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)) out.releaseDate = rel;
  let img: string | undefined;
  for (const it of p?.items ?? []) {
    for (const im of it.images ?? []) {
      const d = im.imageLastModified;
      if (d && (!img || d > img)) img = d;
    }
  }
  if (img) out.imageDate = isoDay(img);
  const names: string[] = Object.values(p?.productClusters ?? {}).map(String);
  const campaigns: { date: string; name: string }[] = [];
  for (const n of names) {
    const date = clusterDate(n);
    // "PERM" collections are permanent catalog groupings, not promotions.
    if (!date || /\bPERM\b/i.test(n)) continue;
    campaigns.push({ date, name: campaignName(n) || n });
  }
  if (campaigns.length) out.campaigns = campaigns.sort((a, b) => a.date.localeCompare(b.date));
  return out;
}

/** Signals from a PriceSmart commercetools product (SV values). */
export function pricesmartSignals(raw: any[], country = 'SV'): RawSignals {
  const out: RawSignals = {};
  const get = (name: string) => raw.find((a) => a?.name === name)?.value;
  const parse = (v: any) => {
    if (typeof v !== 'string') return v;
    try {
      return JSON.parse(v);
    } catch {
      return v;
    }
  };
  const created = parse(get('creation_date'));
  if (typeof created === 'string') out.releaseDate = isoDay(created);
  const perCountry = (name: string) => {
    const v = parse(get(name));
    return Array.isArray(v) ? v.filter((x: any) => x?.country === country) : [];
  };
  const exp = perCountry('saving_expiration_date')
    .map((x: any) => isoDay(String(x.value ?? '')))
    .filter(Boolean) as string[];
  if (exp.length) out.saleEndsAt = exp.sort()[0];
  const tags = new Set<string>();
  for (const x of perCountry('promoid')) for (const t of Array.isArray(x.value) ? x.value : [x.value]) if (t) tags.add(String(t));
  if (tags.size) out.tags = [...tags].slice(0, 10);
  return out;
}

/** Combine fresh signals with what we already know (keep older non-empty fields). */
export function mergeSignals(prev: ListingSignals | undefined, next: RawSignals | undefined): ListingSignals | undefined {
  if (!next && !prev) return undefined;
  const out: ListingSignals = { ...(prev ?? {}), fetchedAt: new Date().toISOString() };
  for (const [k, v] of Object.entries(next ?? {})) {
    if (v == null || (Array.isArray(v) && !v.length)) continue;
    (out as any)[k] = v;
  }
  return out;
}

/** Last-Modified of an image URL (≈ when the store uploaded the listing's photo). */
export async function imageLastModified(url: string | undefined): Promise<string | undefined> {
  if (!url || !/^https?:/i.test(url)) return undefined;
  try {
    const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(8_000), redirect: 'follow' });
    const lm = res.headers.get('last-modified');
    return res.ok && lm ? isoDay(lm) : undefined;
  } catch {
    return undefined;
  }
}
