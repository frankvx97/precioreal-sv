// Manual stores: sellers without a website (WhatsApp, Instagram, Facebook, Marketplace). Shared by the API and the UI.
import type { Listing } from './types';

export const MANUAL_STORE_ID = 'manual';

export const isManual = (l: Pick<Listing, 'kind'>): boolean => l.kind === 'manual';

/** El Salvador's calendar day (UTC-6, no DST), same convention as dayKey in analysis.ts. */
const svDay = (now: number | Date) => new Date(new Date(now).getTime() - 6 * 3_600_000).toISOString().slice(0, 10);

/** A manual store's offer whose "válido hasta" day already passed. */
export function isOfferExpired(l: Pick<Listing, 'kind' | 'validUntil'>, now: number | Date = Date.now()): boolean {
  return isManual(l) && !!l.validUntil && l.validUntil < svDay(now);
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const isDay = (s: unknown): s is string => typeof s === 'string' && DAY_RE.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z'));

/**
 * Turns what the person typed into a link they can open: a phone number becomes a WhatsApp link (8 digits =
 * El Salvador, +503), "@usuario" becomes an Instagram profile, and anything else must be an http(s) address.
 * '' = no link. null = not something we can open (so a "javascript:" or other scheme never reaches an href).
 */
export function normalizeContact(input: unknown): string | null {
  const s = String(input ?? '').trim();
  if (!s) return '';
  const digits = s.replace(/[\s().-]/g, '');
  if (/^\+?\d{8,15}$/.test(digits)) {
    const n = digits.replace(/^\+/, '');
    return `https://wa.me/${n.length === 8 ? '503' + n : n}`;
  }
  const handle = s.match(/^@([A-Za-z0-9._]{1,30})$/);
  if (handle) return `https://www.instagram.com/${handle[1]}`;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^https?:\/\//i.test(s)) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s);
    if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.') || /\s/.test(s)) return null;
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|igsh|igshid|mibextid|rdid|share_url)/i.test(k)) u.searchParams.delete(k);
    return u.toString();
  } catch {
    return null;
  }
}

/** Short text for the contact button ("WhatsApp", "Instagram", "Facebook"…). */
export function contactLabel(url: string): string {
  let host = '';
  try {
    host = new URL(url).hostname.replace(/^www\.|^m\./, '');
  } catch {
    return 'Contacto';
  }
  if (/(^|\.)(wa\.me|whatsapp\.com)$/.test(host)) return 'WhatsApp';
  if (/(^|\.)instagram\.com$/.test(host)) return 'Instagram';
  if (/(^|\.)(facebook\.com|fb\.com|fb\.me)$/.test(host)) return /marketplace/.test(url) ? 'Marketplace' : 'Facebook';
  if (/(^|\.)tiktok\.com$/.test(host)) return 'TikTok';
  return host;
}

export interface ManualInput {
  storeName: string;
  /** Contact link, '' when none */
  url: string;
  price: number;
  regularPrice: number | null;
  validUntil?: string;
  title?: string;
}

const money = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN;
};

/** Validates the manual-store form (from the API body). Returns the clean data or a Spanish error. */
export function parseManualInput(b: any): ManualInput | { error: string } {
  const storeName = String(b?.storeName ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);
  if (!storeName) return { error: 'Escribe el nombre de la tienda' };
  const url = normalizeContact(b?.link ?? b?.url);
  if (url === null) return { error: 'El enlace no es válido. Usa un enlace https, un número de WhatsApp o un @usuario.' };
  const price = money(b?.price);
  if (!(price! > 0) || price! > 1_000_000) return { error: 'Escribe un precio válido' };
  let regularPrice = money(b?.regularPrice ?? b?.regular);
  if (Number.isNaN(regularPrice)) return { error: 'El precio regular no es válido' };
  if (regularPrice != null && regularPrice <= price!) regularPrice = null;
  const out: ManualInput = { storeName, url, price: price!, regularPrice };
  if (b?.validUntil) {
    if (!isDay(b.validUntil)) return { error: 'La fecha «válido hasta» no es válida' };
    out.validUntil = b.validUntil;
  }
  const title = String(b?.title ?? '').trim().replace(/\s+/g, ' ').slice(0, 200);
  if (title) out.title = title;
  return out;
}
