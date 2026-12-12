import * as webpush from 'web-push';
import type { AppNotification, Settings } from '../shared/types';
import { addNotifications, getPushSubs, getSettings, newId, rootDB, savePushSubs, type UserDB } from './db';

export interface OutgoingNotification {
  title: string;
  body: string;
  productId?: string;
  kind?: AppNotification['kind'];
  /** Also send to WhatsApp / push (in-app always) */
  external?: boolean;
}

export function appUrl(path = ''): string {
  const base = process.env.URL || process.env.DEPLOY_PRIME_URL || 'http://localhost:8888';
  return base.replace(/\/$/, '') + path;
}

interface Vapid {
  publicKey: string;
  privateKey: string;
}

/**
 * VAPID keys are generated once and kept in Blobs, so push works without manual env setup. They identify the
 * app (not a person), so they are app-wide; each person's subscriptions live in their own folder.
 */
export async function getVapid(): Promise<Vapid> {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY)
    return { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  const existing = await rootDB().meta.get<Vapid>('vapid');
  if (existing) return existing;
  const keys = webpush.generateVAPIDKeys();
  await rootDB().meta.set('vapid', keys);
  return keys;
}

export async function sendWhatsApp(settings: Settings, text: string): Promise<{ ok: boolean; detail: string }> {
  if (!settings.whatsappPhone || !settings.callmebotApiKey) return { ok: false, detail: 'Falta teléfono o API key' };
  const phone = settings.whatsappPhone.replace(/[^\d+]/g, '');
  const url =
    'https://api.callmebot.com/whatsapp.php?' +
    new URLSearchParams({ phone: phone.startsWith('+') ? phone : '+' + phone, text, apikey: settings.callmebotApiKey.trim() });
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    const body = (await res.text()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
    const ok = res.ok && !/error|invalid|not active|apikey is/i.test(body);
    return { ok, detail: body || `HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, detail: (e as Error).message };
  }
}

export async function sendPush(u: UserDB, title: string, body: string, url: string): Promise<{ sent: number; failed: number }> {
  const subs = await getPushSubs(u);
  if (!subs.length) return { sent: 0, failed: 0 };
  const vapid = await getVapid();
  webpush.setVapidDetails('mailto:alertas@pricetracker-sv.local', vapid.publicKey, vapid.privateKey);
  let sent = 0;
  let failed = 0;
  const keep = [];
  for (const s of subs) {
    try {
      await webpush.sendNotification(s, JSON.stringify({ title, body, url }), { TTL: 60 * 60 * 24 });
      sent++;
      keep.push(s);
    } catch (e: any) {
      failed++;
      // 404/410 = subscription gone; drop it.
      if (e?.statusCode !== 404 && e?.statusCode !== 410) keep.push(s);
    }
  }
  if (keep.length !== subs.length) await savePushSubs(u, keep);
  return { sent, failed };
}

/** Stores notifications in the person's in-app panel and fans out to their WhatsApp / push. */
export async function notify(u: UserDB, items: OutgoingNotification[]): Promise<void> {
  if (!items.length) return;
  const now = new Date().toISOString();
  await addNotifications(
    u,
    items.map((n) => ({
      id: newId(),
      createdAt: now,
      productId: n.productId,
      title: n.title,
      body: n.body,
      kind: n.kind ?? 'alert',
      read: false,
      url: n.productId ? `/p/${n.productId}` : undefined,
    })),
  );
  const external = items.filter((n) => n.external !== false);
  if (!external.length) return;
  const settings = await getSettings(u);
  if (settings.whatsappEnabled) {
    // CallMeBot rate-limits; send one combined message per run.
    const text = external
      .map((n) => `*${n.title}*\n${n.body}\n${appUrl(n.productId ? `/p/${n.productId}` : '/notificaciones')}`)
      .join('\n\n');
    const r = await sendWhatsApp(settings, text.slice(0, 3500));
    if (!r.ok) console.warn('WhatsApp failed:', r.detail);
  }
  for (const n of external) {
    if (settings.pushEnabled) {
      await sendPush(u, n.title, n.body, n.productId ? `/p/${n.productId}` : '/notificaciones').catch((e) =>
        console.warn('push failed', e),
      );
    }
  }
}
