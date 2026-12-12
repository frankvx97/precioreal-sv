// Reads prices, dates and contacts out of the text of a promo image (OCR output from the browser).
// OCR text is noisy: "$1,275.°°" for $1,275.00, "S" for "$", stray spaces. Everything here is a suggestion
// that the person confirms in the form before saving.

export interface FlyerPrice {
  value: number;
  /** What the words around it say it is */
  role: 'offer' | 'regular' | 'unknown';
  /** The line it came from, for the "texto leído" view */
  line: string;
}

export interface FlyerData {
  price: number | null;
  regularPrice: number | null;
  /** Every distinct price found, in reading order */
  prices: FlyerPrice[];
  /** Best guess for the product name (a line with a model code, like "BAR 1300 MK2") */
  title: string | null;
  /** Last day of the promotion (YYYY-MM-DD) */
  validUntil: string | null;
  /** Contact suggestions found in the image: WhatsApp link, @instagram, web links */
  contacts: string[];
}

const MONTHS: Record<string, number> = {
  enero: 1, ene: 1, febrero: 2, feb: 2, marzo: 3, mar: 3, abril: 4, abr: 4, mayo: 5, may: 5, junio: 6, jun: 6,
  julio: 7, jul: 7, agosto: 8, ago: 8, septiembre: 9, setiembre: 9, sep: 9, sept: 9, set: 9, octubre: 10, oct: 10,
  noviembre: 11, nov: 11, diciembre: 12, dic: 12,
};
const MONTH_RE = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|');

const REGULAR_RE = /\b(regular|reg\.?|antes|normal|precio\s+normal|precio\s+regular|de\s*:|was|before|valor)\b/i;
const OFFER_RE = /\b(oferta|ahora|hoy|promo(?:ci[oó]n)?|especial|solo|s[oó]lo|precio\s+(?:de\s+)?oferta|descuento|liquidaci[oó]n|now|sale|black\s*friday|remate)\b/i;
const VALIDITY_RE = /v[aá]lid|vigen|hasta|promoci|existencias|aplica|del?\s+\d/i;

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const validDate = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};

/** "$1,275.°°" → 1275, "$12.99" → 12.99, "$ 1.275" → 1275. null when it isn't a price. */
export function parseMoney(intPart: string, decPart?: string): number | null {
  const raw = intPart.replace(/\s/g, '');
  let whole: string;
  if (/^\d{1,3}([.,]\d{3})+$/.test(raw)) whole = raw.replace(/[.,]/g, '');
  else if (/^\d+$/.test(raw)) whole = raw;
  else return null;
  let cents = 0;
  if (decPart && /^\d{1,2}$/.test(decPart)) cents = Number(decPart.length === 1 ? decPart + '0' : decPart);
  const v = Number(whole) + cents / 100;
  return v > 0 && v < 1_000_000 ? v : null;
}

// "$1,275.°°", "US$ 45", "S1,399.00" (OCR reads $ as S), "$12.99"
const PRICE_RE = /(?:US\s?)?([$S])\s?(\d{1,3}(?:[.,]\s?\d{3})+|\d{1,6})(?:[.,](\d{1,2}|[°ºoO⁰]{1,2}))?(?![\d%])/g;

interface PriceHit {
  value: number;
  index: number;
  end: number;
}

function pricesIn(line: string): PriceHit[] {
  const out: PriceHit[] = [];
  for (const m of line.matchAll(PRICE_RE)) {
    // An "S" is only a misread "$" when the number clearly looks like money (thousands or cents).
    if (m[1] === 'S' && !(/[.,]/.test(m[2]) || m[3])) continue;
    if (m[1] === 'S' && m.index! > 0 && /[A-Za-z0-9]/.test(line[m.index! - 1])) continue;
    const v = parseMoney(m[2], m[3] && /\d/.test(m[3]) ? m[3] : undefined);
    if (v != null) out.push({ value: v, index: m.index!, end: m.index! + m[0].length });
  }
  return out;
}

function roleOf(text: string): FlyerPrice['role'] {
  if (REGULAR_RE.test(text)) return 'regular';
  if (OFFER_RE.test(text)) return 'offer';
  return 'unknown';
}

function datesIn(line: string, today: Date): string[] {
  const out: string[] = [];
  const thisYear = today.getUTCFullYear();
  const todayKey = today.toISOString().slice(0, 10);
  const withYear = (d: number, m: number, y?: number) => {
    let year = y ?? thisYear;
    if (year < 100) year += 2000;
    if (!validDate(year, m, d)) return;
    let k = iso(year, m, d);
    // No year written: a date long past this year most likely means next year (a January promo seen in December).
    if (y == null && Date.parse(k) < Date.parse(todayKey) - 60 * 86400_000 && validDate(year + 1, m, d)) k = iso(year + 1, m, d);
    out.push(k);
  };
  const words = new RegExp(`(\\d{1,2})\\s*(?:de\\s+)?(${MONTH_RE})\\b\\.?(?:\\s*(?:de(?:l)?\\s+)?(\\d{4}))?`, 'gi');
  for (const m of line.matchAll(words)) withYear(Number(m[1]), MONTHS[m[2].toLowerCase()], m[3] ? Number(m[3]) : undefined);
  // Numeric dates only on lines that talk about validity, so model codes like "11.1.4" don't count.
  if (VALIDITY_RE.test(line)) {
    for (const m of line.matchAll(/\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\b/g)) {
      withYear(Number(m[1]), Number(m[2]), m[3] ? Number(m[3]) : undefined);
    }
  }
  return out;
}

function contactsIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?:\+?503[\s-]?)?\b([67]\d{3})[\s-]?(\d{4})\b/g)) out.push(`https://wa.me/503${m[1]}${m[2]}`);
  for (const m of text.matchAll(/https?:\/\/[^\s"'<>]+/gi)) out.push(m[0].replace(/[),.;]+$/, ''));
  for (const m of text.matchAll(/(?:^|[\s(])@([A-Za-z0-9._]{3,30})\b/g)) {
    out.push(`https://www.instagram.com/${m[1].replace(/\.+$/, '')}`);
  }
  return [...new Set(out)];
}

const SENTENCE_WORDS = /\b(de|con|por|para|hasta|y|el|la|los|las|en|del|al|que|mientras)\b/gi;

/** A line that looks like a product name: has a model-like token (letters + digits) and isn't a sentence. */
function titleScore(line: string): number {
  const l = line.trim();
  if (l.length < 4 || l.length > 70) return -1;
  if (pricesIn(l).length || /[$]|\d+\s*%|v[aá]lid|promoci|existencias|whatsapp|@|https?:/i.test(l)) return -1;
  const words = l.split(/\s+/);
  let score = 0;
  if (/\b(?=[A-Za-z]*\d)(?=\d*[A-Za-z])[A-Za-z0-9-]{2,}\b/.test(l)) score += 4; // "MK2", "A15", "65U8K"
  if (/\b\d{3,5}\b/.test(l) && /[A-Za-z]{2,}/.test(l)) score += 2; // "BAR 1300"
  const letters = l.replace(/[^A-Za-zÁÉÍÓÚÑáéíóúñ]/g, '');
  if (letters && letters === letters.toUpperCase()) score += 2;
  score -= (l.match(SENTENCE_WORDS)?.length ?? 0) * 2;
  if (/^[a-záéíóúñ]/.test(l)) score -= 2;
  if (words.length > 8) score -= 3;
  return score;
}

const clean = (line: string) => line.replace(/[|_~=«»“”"]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Extracts the price, the "regular" price, the promo end date, a product name guess and contacts from OCR text. */
export function parseFlyerText(text: string, today: Date = new Date()): FlyerData {
  const lines = text.split(/\r?\n/).map(clean).filter(Boolean);
  const prices: FlyerPrice[] = [];
  const dates: string[] = [];
  lines.forEach((line, i) => {
    const hits = pricesIn(line);
    const prev = lines[i - 1] ?? '';
    const prevLabel = pricesIn(prev).length ? 'unknown' : roleOf(prev);
    hits.forEach((h, j) => {
      // The label is usually right before the price ("regular $1,399", "antes $15 ahora $12"), else just after
      // it on the same line, else alone on the line above ("OFERTA" over "$1,275").
      const before = line.slice(j ? hits[j - 1].end : 0, h.index);
      const after = line.slice(h.end, hits[j + 1]?.index ?? line.length);
      let role = roleOf(before);
      if (role === 'unknown' && hits.length === 1) role = roleOf(after);
      if (role === 'unknown' && j === 0) role = prevLabel;
      const seen = prices.find((p) => p.value === h.value);
      if (!seen) prices.push({ value: h.value, role, line });
      else if (seen.role === 'unknown') seen.role = role;
    });
    dates.push(...datesIn(line, today));
  });

  const offer = prices.find((p) => p.role === 'offer');
  const regular = prices.find((p) => p.role === 'regular');
  const unknown = prices.filter((p) => p.role === 'unknown');
  let price: number | null = offer?.value ?? null;
  let regularPrice: number | null = regular?.value ?? null;
  if (price == null) {
    if (regularPrice != null) {
      // "regular $X" plus one unlabeled lower price: that one is the offer.
      price = unknown.filter((p) => p.value < regularPrice!).sort((a, b) => b.value - a.value)[0]?.value ?? null;
    } else if (unknown.length === 2) {
      // Two unlabeled prices on a flyer are almost always "antes / ahora".
      price = Math.min(unknown[0].value, unknown[1].value);
      regularPrice = Math.max(unknown[0].value, unknown[1].value);
    } else if (unknown.length) {
      price = unknown[0].value;
    }
  }
  if (price != null && regularPrice != null && regularPrice <= price) regularPrice = null;
  if (price == null && regularPrice != null) {
    price = regularPrice;
    regularPrice = null;
  }

  const best = lines.map((l) => ({ l, s: titleScore(l) })).filter((x) => x.s >= 4).sort((a, b) => b.s - a.s)[0];

  return {
    price,
    regularPrice,
    prices,
    title: best?.l ?? null,
    validUntil: dates.sort().pop() ?? null,
    contacts: contactsIn(text),
  };
}
