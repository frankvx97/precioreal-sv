import type { Config, Context } from '@netlify/functions';
import { assess, dailyBest, dailySeries, dayKey, pickBestListing } from '../../shared/analysis';
import type { Alert, AlertType, PricePoint, Product, Settings } from '../../shared/types';
import { clearCookie, isAuthed, passwordMatches, sessionCookie, workerToken } from '../../server/auth';
import {
  deleteProduct,
  db,
  getChecks,
  getHistories,
  getHistory,
  getNotifications,
  getProduct,
  getPushSubs,
  getSettings,
  listProducts,
  newId,
  saveHistory,
  saveNotifications,
  saveProduct,
  savePushSubs,
  saveSettings,
} from '../../server/db';
import { normalizeSchedule } from '../../shared/schedule';
import { appUrl, getVapid, sendPush, sendWhatsApp } from '../../server/notify';
import { STORES, normalizeUrl, scrapeUrl } from '../../server/stores';
import { ALL_STEPS, type DiscoveryStep, deleteJobData, getJob, getScan, jobIsLive, queueJob } from '../../server/jobs';
import { appendPoint, backfillProduct, checkProduct, newListing, pointFromResult, recomputeSummary } from '../../server/tracker';

export const config: Config = { path: '/api/*' };

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });
const err = (message: string, status = 400) => json({ error: message }, status);

class BadRequest extends Error {}

async function body<T = any>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new BadRequest('JSON inválido');
  }
}

const ALERT_TYPES: AlertType[] = ['drop_amount', 'drop_percent', 'target', 'new_low', 'back_in_stock', 'price_change'];

function buildAlert(input: any, currentBest: number | null): Alert {
  if (!ALERT_TYPES.includes(input?.type)) throw new BadRequest('Tipo de alerta inválido');
  const needsValue = ['drop_amount', 'drop_percent', 'target'].includes(input.type);
  const value = input.value != null ? Number(input.value) : undefined;
  if (needsValue && !(value! > 0)) throw new BadRequest('Ingresa un valor mayor a 0');
  if (input.type === 'drop_percent' && value! >= 100) throw new BadRequest('El porcentaje debe ser menor a 100');
  return {
    id: newId(),
    type: input.type,
    value: needsValue ? value : undefined,
    basePrice: input.type.startsWith('drop_') ? (input.basePrice != null ? Number(input.basePrice) : currentBest) : undefined,
    enabled: true,
    createdAt: new Date().toISOString(),
    lastTriggeredAt: null,
    lastTriggeredPrice: null,
  };
}

/**
 * Starts the discovery job (store signals, other-store search, Wayback history) in a background function.
 * The job record is created first so the UI can show progress immediately. Pending backfills are also
 * picked up by the daily cron if the background function fails.
 */
async function kickDiscovery(productId: string, steps: DiscoveryStep[], ctx: Context) {
  await queueJob(productId, steps);
  try {
    const url = appUrl('/.netlify/functions/worker-background');
    const p = fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-worker-token': await workerToken() },
      body: JSON.stringify({ task: 'discover', productId, steps }),
    }).catch(() => {});
    ctx.waitUntil?.(p);
    await Promise.race([p, new Promise((r) => setTimeout(r, 1500))]);
  } catch {
    /* cron will pick it up */
  }
}

async function productDetail(p: Product) {
  const histories = await getHistories(p);
  const series = dailyBest(histories);
  const best = pickBestListing(p.listings);
  const assessment = assess(series, best?.regularPrice ?? null);
  const from = series[0]?.day;
  const to = series[series.length - 1]?.day;
  const perListing: Record<string, (number | null)[]> = {};
  if (from && to) for (const l of p.listings) perListing[l.id] = dailySeries(histories[l.id] ?? [], from, to);
  const [job, scan, checks, settings] = await Promise.all([getJob(p.id), getScan(p.id), getChecks(p.id), getSettings()]);
  return {
    product: p,
    histories,
    series,
    perListing,
    assessment,
    job: publicJob(job),
    scan,
    checks,
    defaultSchedule: settings.defaultSchedule,
  };
}

/** A "running" job that stopped reporting was killed (timeout / failed start): show it as failed. */
function publicJob(j: Awaited<ReturnType<typeof getJob>>) {
  if (!j || j.status !== 'running' || jobIsLive(j)) return j;
  return {
    ...j,
    status: 'error' as const,
    steps: j.steps.map((s) =>
      s.status === 'running' || s.status === 'pending' ? { ...s, status: 'error' as const, error: 'El proceso se detuvo; inténtalo de nuevo' } : s,
    ),
  };
}

async function route(req: Request, ctx: Context): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api/, '').replace(/\/$/, '') || '/';
  const m = req.method;
  const seg = path.split('/').filter(Boolean);

  // ---- public ----
  if (path === '/login' && m === 'POST') {
    const { password } = await body(req);
    if (!passwordMatches(String(password ?? ''))) {
      await new Promise((r) => setTimeout(r, 600));
      return err('Contraseña incorrecta', 401);
    }
    return json({ ok: true }, 200, { 'set-cookie': await sessionCookie() });
  }
  if (path === '/logout' && m === 'POST') return json({ ok: true }, 200, { 'set-cookie': clearCookie() });
  if (path === '/session') return json({ authed: await isAuthed(req), passwordRequired: !!process.env.APP_PASSWORD });
  if (path === '/health') return json({ ok: true, time: new Date().toISOString() });

  if (!(await isAuthed(req))) return err('No autorizado', 401);

  // ---- stores ----
  if (path === '/stores') return json(STORES);
  if (path === '/status') {
    return json({ cronLast: await db().meta.get('cron-last'), cronLock: await db().meta.get('cron-lock'), now: new Date().toISOString() });
  }

  // ---- preview a URL without saving ----
  if (path === '/preview' && m === 'POST') {
    const { url: raw } = await body(req);
    const u = normalizeUrl(String(raw ?? ''));
    if (!u) return err('No encontré un enlace válido');
    const r = await scrapeUrl(u);
    const products = await listProducts();
    const existing = products.find((p) => p.listings.some((l) => normalizeUrl(l.url) === u));
    return json({ ...r, url: u, existingProductId: existing?.id ?? null });
  }

  // ---- products ----
  if (path === '/products' && m === 'GET') {
    const all = await listProducts();
    return json(all);
  }
  if (path === '/products' && m === 'POST') {
    const b = await body(req);
    const u = b.url ? normalizeUrl(String(b.url)) : null;
    if (b.url && !u) return err('Enlace inválido');
    const now = new Date().toISOString();
    let p: Product;
    if (b.productId) {
      const existing = await getProduct(String(b.productId));
      if (!existing) return err('Producto no encontrado', 404);
      p = existing;
    } else {
      p = { id: newId(), name: '', listings: [], alerts: [], createdAt: now, updatedAt: now };
    }
    if (u) {
      if (p.listings.some((l) => normalizeUrl(l.url) === u)) return err('Ese enlace ya está en este producto');
      // Reuse a fresh preview result if the client sends it, otherwise scrape now.
      const r = b.preview?.ok && b.preview.url === u ? b.preview : await scrapeUrl(u);
      const l = newListing(u, r);
      if (b.manualPrice != null && !r.ok) {
        l.currentPrice = Number(b.manualPrice);
        l.inStock = true;
      }
      p.listings.push(l);
      const pt = pointFromResult(r) ?? (b.manualPrice != null ? { t: now, p: Number(b.manualPrice), src: 'manual' as const } : null);
      if (pt) await saveHistory(l.id, appendPoint(await getHistory(l.id), pt));
      if (b.backfill === false) l.backfill = { status: 'skipped' };
    }
    if (!p.name) p.name = String(b.name || p.listings[0]?.title || 'Producto sin nombre').slice(0, 200);
    if (!p.image) p.image = p.listings.find((l) => l.image)?.image;
    await recomputeSummary(p);
    if (Array.isArray(b.alerts)) for (const a of b.alerts) p.alerts.push(buildAlert(a, p.summary?.bestPrice ?? null));
    await saveProduct(p);
    // If a discovery run is already going, leave it alone: the new store's history stays "pending" and the
    // daily cron imports it.
    if (u && !jobIsLive(await getJob(p.id))) await kickDiscovery(p.id, b.backfill === false ? ['signals', 'market'] : ALL_STEPS, ctx);
    return json(p, 201);
  }

  if (seg[0] === 'products' && seg[1]) {
    const p = await getProduct(seg[1]);
    if (!p) return err('Producto no encontrado', 404);

    if (seg.length === 2) {
      if (m === 'GET') return json(await productDetail(p));
      if (m === 'PATCH') {
        const b = await body(req);
        if (typeof b.name === 'string' && b.name.trim()) p.name = b.name.trim().slice(0, 200);
        if (typeof b.notes === 'string') p.notes = b.notes.slice(0, 2000);
        if (typeof b.archived === 'boolean') p.archived = b.archived;
        if (typeof b.image === 'string') p.image = b.image;
        if (b.schedule === null) delete p.schedule;
        else if (b.schedule !== undefined) {
          const sc = normalizeSchedule(b.schedule);
          if (!sc) return err('Frecuencia inválida');
          p.schedule = sc;
        }
        await saveProduct(p);
        return json(p);
      }
      if (m === 'DELETE') {
        await deleteProduct(p);
        await deleteJobData(p.id);
        return json({ ok: true });
      }
    }

    if (seg[2] === 'refresh' && m === 'POST') {
      // Opens each store link again and compares with the stored price (all stores, or the ones asked for).
      const b = await body(req).catch(() => ({}) as any);
      const ids = Array.isArray(b?.listingIds) ? p.listings.filter((l) => b.listingIds.includes(l.id)).map((l) => l.id) : undefined;
      if (ids && !ids.length) return err('Tienda no encontrada', 404);
      await checkProduct(p, { listingIds: ids, trigger: 'manual' });
      return json(await productDetail(p));
    }
    if (seg[2] === 'backfill' && m === 'POST') {
      if (jobIsLive(await getJob(p.id))) return err('Ya hay una búsqueda en curso');
      for (const l of p.listings) l.backfill = { status: 'pending' };
      await saveProduct(p);
      await kickDiscovery(p.id, ['archive'], ctx);
      return json(await productDetail(p));
    }
    if (seg[2] === 'discover' && m === 'POST') {
      if (jobIsLive(await getJob(p.id))) return err('Ya hay una búsqueda en curso');
      const b = await body(req);
      const steps = (Array.isArray(b.steps) ? b.steps : ALL_STEPS).filter((s: string) => ALL_STEPS.includes(s as DiscoveryStep));
      if (!steps.length) return err('Nada que buscar');
      if (steps.includes('archive')) {
        for (const l of p.listings) l.backfill = { status: 'pending' };
        await saveProduct(p);
      }
      await kickDiscovery(p.id, steps, ctx);
      return json(await productDetail(p));
    }
    if (seg[2] === 'job' && m === 'GET') {
      return json({ job: publicJob(await getJob(p.id)) });
    }
    if (seg[2] === 'backfill-now' && m === 'POST') {
      // Synchronous slice of backfill work (used when background functions are unavailable).
      await backfillProduct(p.id, Date.now() + 20_000);
      return json(await productDetail((await getProduct(p.id))!));
    }

    if (seg[2] === 'listings' && seg[3]) {
      const l = p.listings.find((x) => x.id === seg[3]);
      if (!l) return err('Tienda no encontrada', 404);
      if (m === 'DELETE' && seg.length === 4) {
        p.listings = p.listings.filter((x) => x.id !== l.id);
        await db().history.del(l.id);
        await recomputeSummary(p);
        await saveProduct(p);
        return json(p);
      }
      if (seg[4] === 'points' && m === 'POST') {
        // Manual price entry (e.g. price seen in store or from a flyer).
        const b = await body(req);
        const price = Number(b.price);
        if (!(price > 0)) return err('Precio inválido');
        const t = b.date ? new Date(b.date + 'T18:00:00Z').toISOString() : new Date().toISOString();
        const h = await getHistory(l.id);
        h.push({ t, p: price, r: b.regular ? Number(b.regular) : null, s: true, src: 'manual' });
        await saveHistory(l.id, h);
        if (!b.date || dayKey(t) === dayKey(new Date())) {
          l.currentPrice = price;
          l.inStock = true;
        }
        await recomputeSummary(p);
        await saveProduct(p);
        return json(await productDetail(p));
      }
      if (seg[4] === 'points' && m === 'DELETE') {
        const b = await body(req);
        const h = (await getHistory(l.id)).filter((x: PricePoint) => x.t !== b.t);
        await saveHistory(l.id, h);
        await recomputeSummary(p);
        await saveProduct(p);
        return json(await productDetail(p));
      }
    }

    if (seg[2] === 'alerts') {
      if (seg.length === 3 && m === 'POST') {
        const a = buildAlert(await body(req), p.summary?.bestPrice ?? null);
        p.alerts.push(a);
        await saveProduct(p);
        return json(p, 201);
      }
      const a = p.alerts.find((x) => x.id === seg[3]);
      if (!a) return err('Alerta no encontrada', 404);
      if (m === 'PATCH') {
        const b = await body(req);
        if (typeof b.enabled === 'boolean') a.enabled = b.enabled;
        if (b.value != null && Number(b.value) > 0) a.value = Number(b.value);
        if (b.resetBase) a.basePrice = p.summary?.bestPrice ?? a.basePrice;
        await saveProduct(p);
        return json(p);
      }
      if (m === 'DELETE') {
        p.alerts = p.alerts.filter((x) => x.id !== a.id);
        await saveProduct(p);
        return json(p);
      }
    }
  }

  // ---- notifications ----
  if (path === '/notifications' && m === 'GET') return json(await getNotifications());
  if (path === '/notifications/read' && m === 'POST') {
    const { ids } = await body<{ ids?: string[] }>(req);
    const all = await getNotifications();
    for (const n of all) if (!ids || ids.includes(n.id)) n.read = true;
    await saveNotifications(all);
    return json({ ok: true });
  }
  if (path === '/notifications' && m === 'DELETE') {
    await saveNotifications([]);
    return json({ ok: true });
  }

  // ---- settings ----
  if (path === '/settings' && m === 'GET') {
    const s = await getSettings();
    return json({ ...s, callmebotApiKey: s.callmebotApiKey ? '••••' + s.callmebotApiKey.slice(-3) : '', hasApiKey: !!s.callmebotApiKey });
  }
  if (path === '/settings' && m === 'PUT') {
    const b = await body<Partial<Settings>>(req);
    const s = await getSettings();
    if (typeof b.whatsappEnabled === 'boolean') s.whatsappEnabled = b.whatsappEnabled;
    if (typeof b.whatsappPhone === 'string') s.whatsappPhone = b.whatsappPhone.trim();
    if (typeof b.callmebotApiKey === 'string' && !b.callmebotApiKey.startsWith('••••')) s.callmebotApiKey = b.callmebotApiKey.trim();
    if (typeof b.pushEnabled === 'boolean') s.pushEnabled = b.pushEnabled;
    if (typeof b.notifyErrors === 'boolean') s.notifyErrors = b.notifyErrors;
    if (b.defaultSchedule !== undefined) {
      const sc = normalizeSchedule(b.defaultSchedule);
      if (!sc) return err('Frecuencia inválida');
      s.defaultSchedule = sc;
    }
    await saveSettings(s);
    return json({ ok: true });
  }
  if (path === '/test/whatsapp' && m === 'POST') {
    const r = await sendWhatsApp(await getSettings(), '✅ Prueba de PrecioSV: las alertas de WhatsApp funcionan.\n' + appUrl());
    return json(r, r.ok ? 200 : 502);
  }
  if (path === '/test/push' && m === 'POST') {
    const r = await sendPush('✅ Prueba de PrecioSV', 'Las notificaciones push funcionan.', '/notificaciones');
    return json(r);
  }

  // ---- push ----
  if (path === '/push/key') return json({ publicKey: (await getVapid()).publicKey });
  if (path === '/push/subscribe' && m === 'POST') {
    const sub = await body(req);
    if (!sub?.endpoint || !sub?.keys?.p256dh) return err('Suscripción inválida');
    const subs = (await getPushSubs()).filter((s) => s.endpoint !== sub.endpoint);
    subs.push({ endpoint: sub.endpoint, keys: sub.keys, createdAt: new Date().toISOString(), ua: req.headers.get('user-agent') ?? '' });
    await savePushSubs(subs);
    return json({ ok: true, count: subs.length });
  }
  if (path === '/push/unsubscribe' && m === 'POST') {
    const { endpoint } = await body(req);
    await savePushSubs((await getPushSubs()).filter((s) => s.endpoint !== endpoint));
    return json({ ok: true });
  }

  // ---- maintenance ----
  if (path === '/check-all' && m === 'POST') {
    const token = await workerToken();
    const r = await fetch(appUrl('/.netlify/functions/worker-background'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-worker-token': token },
      body: JSON.stringify({ task: 'cron', force: true }),
    }).catch((e) => ({ status: 0, statusText: String(e) }) as Response);
    return json({ ok: r.status === 202 || r.status === 200, status: r.status });
  }
  if (path === '/export' && m === 'GET') {
    const products = await listProducts();
    const histories: Record<string, PricePoint[]> = {};
    for (const p of products) Object.assign(histories, await getHistories(p));
    return json({ exportedAt: new Date().toISOString(), products, histories }, 200, {
      'content-disposition': `attachment; filename="preciosv-${dayKey(new Date())}.json"`,
    });
  }

  return err('Ruta no encontrada', 404);
}

export default async (req: Request, ctx: Context) => {
  try {
    return await route(req, ctx);
  } catch (e) {
    if (e instanceof BadRequest) return err(e.message, 400);
    console.error(e);
    return err('Error interno: ' + (e as Error).message, 500);
  }
};
