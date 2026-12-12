import type { Config, Context } from '@netlify/functions';
import { assess, dailyBest, dailySeries, dayKey, pickBestListing, withOfferEnds } from '../../shared/analysis';
import { isDay, isManual, normalizeContact, parseManualInput } from '../../shared/manual';
import type { Alert, AlertType, PricePoint, Product, Settings } from '../../shared/types';
import { currentUser, sameOrigin, workerToken } from '../../server/auth';
import {
  deleteProduct,
  forUser,
  getChecks,
  getCronLast,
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
  saveProfile,
  touchProfile,
  type UserDB,
} from '../../server/db';
import { isExempt, limits } from '../../server/limits';
import { normalizeSchedule } from '../../shared/schedule';
import { isKnownPhoto } from '../../shared/photos';
import { BROWSER_HEADERS } from '../../server/http';
import { appUrl, getVapid, sendPush, sendWhatsApp } from '../../server/notify';
import { STORES, normalizeUrl, scrapeUrl } from '../../server/stores';
import { ALL_STEPS, type DiscoveryStep, deleteJobData, getJob, getScan, jobIsLive, queueJob } from '../../server/jobs';
import {
  appendPoint,
  backfillProduct,
  checkProduct,
  newListing,
  newManualListing,
  pointFromResult,
  recomputeSummary,
  settleExpiredOffers,
} from '../../server/tracker';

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
/** The background worker of this same deploy (a preview calls its own worker, not production's). */
const workerUrl = (req: Request) => new URL('/.netlify/functions/worker-background', req.url).toString();

async function kickDiscovery(req: Request, u: UserDB, productId: string, steps: DiscoveryStep[], ctx: Context) {
  await queueJob(u, productId, steps);
  try {
    const url = workerUrl(req);
    const p = fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-worker-token': await workerToken() },
      body: JSON.stringify({ task: 'discover', userId: u.userId, productId, steps }),
    }).catch(() => {});
    ctx.waitUntil?.(p);
    await Promise.race([p, new Promise((r) => setTimeout(r, 1500))]);
  } catch {
    /* cron will pick it up */
  }
}

async function productDetail(u: UserDB, p: Product) {
  await settleExpiredOffers(u, [p]);
  const histories = await getHistories(u, p);
  // Charts stop carrying a manual store's flyer price past its "válido hasta" day.
  const shown = withOfferEnds(p.listings, histories);
  const series = dailyBest(shown);
  const best = pickBestListing(p.listings);
  const assessment = assess(series, best?.regularPrice ?? null);
  const from = series[0]?.day;
  const to = series[series.length - 1]?.day;
  const perListing: Record<string, (number | null)[]> = {};
  if (from && to) for (const l of p.listings) perListing[l.id] = dailySeries(shown[l.id] ?? [], from, to);
  const [job, scan, checks, settings] = await Promise.all([getJob(u, p.id), getScan(u, p.id), getChecks(u, p.id), getSettings(u)]);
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
  if (path === '/health') return json({ ok: true, time: new Date().toISOString() });

  // ---- everything else: the person comes from their Identity token, and only their data is reachable ----
  if (m !== 'GET' && m !== 'HEAD' && !sameOrigin(req)) return err('Origen no permitido', 403);
  const user = await currentUser();
  if (!user) return err('No autorizado', 401);
  const u = forUser(user.id);
  const lim = limits();
  const exempt = isExempt(user.email);

  if (path === '/me' && m === 'PATCH') {
    const b = await body<{ name?: string | null; avatar?: string | null }>(req);
    const profile = await touchProfile(u, user.email);
    if (b.name === null || (typeof b.name === 'string' && !b.name.trim())) delete profile.name;
    else if (typeof b.name === 'string') profile.name = b.name.trim().replace(/\s+/g, ' ').slice(0, 60);
    if (b.avatar === null) delete profile.avatar;
    else if (typeof b.avatar === 'string') {
      // A small square the browser already resized (see src/views/Settings.tsx), not the original photo.
      if (!/^data:image\/(jpeg|png|webp);base64,[a-z0-9+/=]+$/i.test(b.avatar) || b.avatar.length > 60_000) return err('Foto inválida');
      profile.avatar = b.avatar;
    }
    await saveProfile(u, profile);
    return json({ name: profile.name ?? null, avatar: profile.avatar ?? null });
  }
  if (path === '/me') {
    const [profile, products] = await Promise.all([touchProfile(u, user.email), listProducts(u)]);
    return json({
      id: user.id,
      email: user.email ?? null,
      name: profile.name ?? null,
      avatar: profile.avatar ?? null,
      since: profile.firstSeenAt,
      limits: { ...lim, exempt },
      usage: { activeProducts: products.filter((p) => !p.archived).length },
    });
  }

  // ---- stores ----
  if (path === '/stores') return json(STORES);
  if (path === '/status') {
    return json({ cronLast: await getCronLast(u), now: new Date().toISOString() });
  }

  // ---- preview a URL without saving ----
  if (path === '/preview' && m === 'POST') {
    const { url: raw } = await body(req);
    const url = normalizeUrl(String(raw ?? ''));
    if (!url) return err('No encontré un enlace válido');
    const r = await scrapeUrl(url);
    const products = await listProducts(u);
    const existing = products.find((p) => p.listings.some((l) => normalizeUrl(l.url) === url));
    return json({ ...r, url, existingProductId: existing?.id ?? null });
  }

  // ---- products ----
  if (path === '/products' && m === 'GET') {
    const all = await listProducts(u);
    return json(all);
  }
  if (path === '/products' && m === 'POST') {
    const b = await body(req);
    const url = b.url ? normalizeUrl(String(b.url)) : null;
    if (b.url && !url) return err('Enlace inválido');
    // A store without a website (WhatsApp, Instagram, Marketplace): the price comes from the form, which the
    // browser may have filled by reading a photo. The photo itself never reaches the server.
    const manual = b.manual ? parseManualInput(b.manual) : null;
    if (manual && 'error' in manual) return err(manual.error);
    if (manual && url) return err('Envía un enlace de tienda o una tienda manual, no ambos');
    const now = new Date().toISOString();
    let p: Product;
    if (b.productId) {
      const existing = await getProduct(u, String(b.productId));
      if (!existing) return err('Producto no encontrado', 404);
      p = existing;
    } else {
      if (!exempt) {
        const active = (await listProducts(u)).filter((x) => !x.archived).length;
        if (active >= lim.maxProducts)
          return err(`Llegaste al máximo de ${lim.maxProducts} productos activos. Archiva o borra uno para agregar otro.`, 409);
      }
      p = { id: newId(), name: '', listings: [], alerts: [], createdAt: now, updatedAt: now };
    }
    if (url) {
      if (p.listings.some((l) => normalizeUrl(l.url) === url)) return err('Ese enlace ya está en este producto');
      if (!exempt && p.listings.length >= lim.maxListings) return err(`Un producto puede tener hasta ${lim.maxListings} tiendas.`, 409);
      // Reuse a fresh preview result if the client sends it, otherwise scrape now.
      const r = b.preview?.ok && b.preview.url === url ? b.preview : await scrapeUrl(url);
      const l = newListing(url, r);
      if (b.manualPrice != null && !r.ok) {
        l.currentPrice = Number(b.manualPrice);
        l.inStock = true;
      }
      p.listings.push(l);
      const pt = pointFromResult(r) ?? (b.manualPrice != null ? { t: now, p: Number(b.manualPrice), src: 'manual' as const } : null);
      if (pt) await saveHistory(u, l.id, appendPoint(await getHistory(u, l.id), pt));
      if (b.backfill === false) l.backfill = { status: 'skipped' };
    }
    if (manual) {
      if (!exempt && p.listings.length >= lim.maxListings) return err(`Un producto puede tener hasta ${lim.maxListings} tiendas.`, 409);
      const l = newManualListing(manual);
      p.listings.push(l);
      await saveHistory(u, l.id, [{ t: now, p: manual.price, r: manual.regularPrice, s: true, src: 'manual' }]);
    }
    if (!p.name) p.name = String(b.name || p.listings[0]?.title || 'Producto sin nombre').trim().slice(0, 200) || 'Producto sin nombre';
    if (!p.image) p.image = p.listings.find((l) => l.image)?.image;
    await recomputeSummary(u, p);
    if (Array.isArray(b.alerts)) for (const a of b.alerts) p.alerts.push(buildAlert(a, p.summary?.bestPrice ?? null));
    await saveProduct(u, p);
    // If a discovery run is already going, leave it alone: the new store's history stays "pending" and the
    // daily cron imports it.
    if (url && !jobIsLive(await getJob(u, p.id))) await kickDiscovery(req, u, p.id, b.backfill === false ? ['signals', 'market'] : ALL_STEPS, ctx);
    // A new product that starts from a seller's flyer: look for the same model in the stores we can read.
    else if (manual && !b.productId && !jobIsLive(await getJob(u, p.id))) await kickDiscovery(req, u, p.id, ['market'], ctx);
    return json(p, 201);
  }

  if (seg[0] === 'products' && seg[1]) {
    const p = await getProduct(u, seg[1]);
    if (!p) return err('Producto no encontrado', 404);

    // Same-origin copy of one of the product's photos, so the page can read its pixels (background colour,
    // brightness behind the buttons) when the store's server doesn't allow it. Only known photos: no open proxy.
    if (seg[2] === 'photo' && seg.length === 3 && m === 'GET') {
      const src = new URL(req.url).searchParams.get('u') ?? '';
      if (!isKnownPhoto(p, await getScan(u, p.id), src)) return err('Foto desconocida', 404);
      try {
        const r = await fetch(src, { headers: { ...BROWSER_HEADERS, Accept: 'image/avif,image/webp,image/*;q=0.8' }, signal: AbortSignal.timeout(8000) });
        const type = r.headers.get('content-type') ?? '';
        if (!r.ok || !type.startsWith('image/')) return err('No se pudo abrir la foto', 502);
        const bytes = await r.arrayBuffer();
        if (bytes.byteLength > 8 * 1024 * 1024) return err('Foto demasiado grande', 413);
        return new Response(bytes, { headers: { 'content-type': type, 'cache-control': 'private, max-age=604800' } });
      } catch {
        return err('No se pudo abrir la foto', 502);
      }
    }

    if (seg.length === 2) {
      if (m === 'GET') return json(await productDetail(u, p));
      if (m === 'PATCH') {
        const b = await body(req);
        if (typeof b.name === 'string' && b.name.trim()) p.name = b.name.trim().slice(0, 200);
        if (typeof b.notes === 'string') p.notes = b.notes.slice(0, 2000);
        if (typeof b.archived === 'boolean') {
          if (p.archived && !b.archived && !exempt) {
            const active = (await listProducts(u)).filter((x) => !x.archived).length;
            if (active >= lim.maxProducts) return err(`Ya tienes ${lim.maxProducts} productos activos. Archiva otro primero.`, 409);
          }
          p.archived = b.archived;
        }
        if (typeof b.image === 'string') p.image = b.image;
        // Header photo: one of the stores' photos (or null to go back to the default).
        // Header photo: one of the stores' photos, or of the same model in another store (null = default).
        if (b.heroImage === null) delete p.heroImage;
        else if (typeof b.heroImage === 'string') {
          if (!isKnownPhoto(p, await getScan(u, p.id), b.heroImage)) return err('Esa imagen no es de ninguna tienda del producto');
          p.heroImage = b.heroImage;
        }
        if (b.heroFit === null) delete p.heroFit;
        else if (b.heroFit === 'cover' || b.heroFit === 'contain') p.heroFit = b.heroFit;
        if (b.schedule === null) delete p.schedule;
        else if (b.schedule !== undefined) {
          const sc = normalizeSchedule(b.schedule);
          if (!sc) return err('Frecuencia inválida');
          p.schedule = sc;
        }
        await saveProduct(u, p);
        return json(p);
      }
      if (m === 'DELETE') {
        await deleteProduct(u, p);
        await deleteJobData(u, p.id);
        return json({ ok: true });
      }
    }

    if (seg[2] === 'refresh' && m === 'POST') {
      // Opens each store link again and compares with the stored price (all stores, or the ones asked for).
      const b = await body(req).catch(() => ({}) as any);
      const asked = Array.isArray(b?.listingIds) ? p.listings.filter((l) => b.listingIds.includes(l.id)) : undefined;
      if (asked && !asked.length) return err('Tienda no encontrada', 404);
      const pool = asked ?? p.listings;
      if (pool.length && pool.every(isManual))
        return err('Las tiendas sin sitio web no se pueden refrescar: registra su precio nuevo a mano o desde una imagen.');
      const ids = asked?.map((l) => l.id);
      await checkProduct(u, p, { listingIds: ids, trigger: 'manual' });
      return json(await productDetail(u, p));
    }
    if (seg[2] === 'backfill' && m === 'POST') {
      if (jobIsLive(await getJob(u, p.id))) return err('Ya hay una búsqueda en curso');
      for (const l of p.listings) l.backfill = { status: 'pending' };
      await saveProduct(u, p);
      await kickDiscovery(req, u, p.id, ['archive'], ctx);
      return json(await productDetail(u, p));
    }
    if (seg[2] === 'discover' && m === 'POST') {
      if (jobIsLive(await getJob(u, p.id))) return err('Ya hay una búsqueda en curso');
      const b = await body(req);
      const steps = (Array.isArray(b.steps) ? b.steps : ALL_STEPS).filter((s: string) => ALL_STEPS.includes(s as DiscoveryStep));
      if (!steps.length) return err('Nada que buscar');
      if (steps.includes('archive')) {
        for (const l of p.listings) l.backfill = { status: 'pending' };
        await saveProduct(u, p);
      }
      await kickDiscovery(req, u, p.id, steps, ctx);
      return json(await productDetail(u, p));
    }
    if (seg[2] === 'job' && m === 'GET') {
      return json({ job: publicJob(await getJob(u, p.id)) });
    }
    if (seg[2] === 'backfill-now' && m === 'POST') {
      // Synchronous slice of backfill work (used when background functions are unavailable).
      await backfillProduct(u, p.id, Date.now() + 20_000);
      return json(await productDetail(u, (await getProduct(u, p.id))!));
    }

    if (seg[2] === 'listings' && seg[3]) {
      const l = p.listings.find((x) => x.id === seg[3]);
      if (!l) return err('Tienda no encontrada', 404);
      if (m === 'PATCH' && seg.length === 4) {
        // Only a manual store's name and contact can be edited; a web store's data comes from its page.
        if (!isManual(l)) return err('Solo se pueden editar las tiendas sin sitio web');
        const b = await body(req);
        if (b.storeName !== undefined) {
          const name = String(b.storeName).trim().replace(/\s+/g, ' ').slice(0, 80);
          if (!name) return err('Escribe el nombre de la tienda');
          l.storeName = name;
        }
        if (b.link !== undefined) {
          const link = normalizeContact(b.link);
          if (link === null) return err('El enlace no es válido. Usa un enlace https, un número de WhatsApp o un @usuario.');
          l.url = link;
        }
        await recomputeSummary(u, p);
        await saveProduct(u, p);
        return json(await productDetail(u, p));
      }
      if (m === 'DELETE' && seg.length === 4) {
        p.listings = p.listings.filter((x) => x.id !== l.id);
        await u.history.del(l.id);
        await recomputeSummary(u, p);
        await saveProduct(u, p);
        return json(p);
      }
      if (seg[4] === 'points' && m === 'POST') {
        // Manual price entry (e.g. price seen in store or from a flyer).
        const b = await body(req);
        const price = Number(b.price);
        if (!(price > 0)) return err('Precio inválido');
        if (b.validUntil && !isDay(b.validUntil)) return err('La fecha «válido hasta» no es válida');
        const t = b.date ? new Date(b.date + 'T18:00:00Z').toISOString() : new Date().toISOString();
        const h = await getHistory(u, l.id);
        h.push({ t, p: price, r: b.regular ? Number(b.regular) : null, s: true, src: 'manual' });
        await saveHistory(u, l.id, h);
        if (!b.date || dayKey(t) === dayKey(new Date())) {
          l.currentPrice = price;
          l.inStock = true;
          if (isManual(l)) {
            // For a store without a website this is its only reading: the flyer's "regular" and end date go with it.
            const regular = b.regular ? Number(b.regular) : null;
            l.regularPrice = regular && regular > price ? regular : null;
            if (b.validUntil) l.validUntil = b.validUntil;
            else delete l.validUntil;
            l.lastCheckedAt = l.lastSuccessAt = new Date().toISOString();
          }
        }
        await recomputeSummary(u, p);
        await saveProduct(u, p);
        return json(await productDetail(u, p));
      }
      if (seg[4] === 'points' && m === 'DELETE') {
        const b = await body(req);
        const h = (await getHistory(u, l.id)).filter((x: PricePoint) => x.t !== b.t);
        await saveHistory(u, l.id, h);
        await recomputeSummary(u, p);
        await saveProduct(u, p);
        return json(await productDetail(u, p));
      }
    }

    if (seg[2] === 'alerts') {
      if (seg.length === 3 && m === 'POST') {
        const a = buildAlert(await body(req), p.summary?.bestPrice ?? null);
        p.alerts.push(a);
        await saveProduct(u, p);
        return json(p, 201);
      }
      const a = p.alerts.find((x) => x.id === seg[3]);
      if (!a) return err('Alerta no encontrada', 404);
      if (m === 'PATCH') {
        const b = await body(req);
        if (typeof b.enabled === 'boolean') a.enabled = b.enabled;
        if (b.value != null && Number(b.value) > 0) a.value = Number(b.value);
        if (b.resetBase) a.basePrice = p.summary?.bestPrice ?? a.basePrice;
        await saveProduct(u, p);
        return json(p);
      }
      if (m === 'DELETE') {
        p.alerts = p.alerts.filter((x) => x.id !== a.id);
        await saveProduct(u, p);
        return json(p);
      }
    }
  }

  // ---- notifications ----
  if (path === '/notifications' && m === 'GET') return json(await getNotifications(u));
  if (path === '/notifications/read' && m === 'POST') {
    const { ids } = await body<{ ids?: string[] }>(req);
    const all = await getNotifications(u);
    for (const n of all) if (!ids || ids.includes(n.id)) n.read = true;
    await saveNotifications(u, all);
    return json({ ok: true });
  }
  if (path === '/notifications' && m === 'DELETE') {
    await saveNotifications(u, []);
    return json({ ok: true });
  }

  // ---- settings ----
  if (path === '/settings' && m === 'GET') {
    const s = await getSettings(u);
    return json({ ...s, callmebotApiKey: s.callmebotApiKey ? '••••' + s.callmebotApiKey.slice(-3) : '', hasApiKey: !!s.callmebotApiKey });
  }
  if (path === '/settings' && m === 'PUT') {
    const b = await body<Partial<Settings>>(req);
    const s = await getSettings(u);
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
    await saveSettings(u, s);
    return json({ ok: true });
  }
  if (path === '/test/whatsapp' && m === 'POST') {
    const r = await sendWhatsApp(await getSettings(u), '✅ Prueba de PrecioSV: las alertas de WhatsApp funcionan.\n' + appUrl());
    return json(r, r.ok ? 200 : 502);
  }
  if (path === '/test/push' && m === 'POST') {
    const r = await sendPush(u, '✅ Prueba de PrecioSV', 'Las notificaciones push funcionan.', '/notificaciones');
    return json(r);
  }

  // ---- push ----
  if (path === '/push/key') return json({ publicKey: (await getVapid()).publicKey });
  if (path === '/push/subscribe' && m === 'POST') {
    const sub = await body(req);
    if (!sub?.endpoint || !sub?.keys?.p256dh) return err('Suscripción inválida');
    const subs = (await getPushSubs(u)).filter((s) => s.endpoint !== sub.endpoint);
    subs.push({ endpoint: sub.endpoint, keys: sub.keys, createdAt: new Date().toISOString(), ua: req.headers.get('user-agent') ?? '' });
    await savePushSubs(u, subs);
    return json({ ok: true, count: subs.length });
  }
  if (path === '/push/unsubscribe' && m === 'POST') {
    const { endpoint } = await body(req);
    await savePushSubs(u, (await getPushSubs(u)).filter((s) => s.endpoint !== endpoint));
    return json({ ok: true });
  }

  // ---- maintenance ----
  if (path === '/check-all' && m === 'POST') {
    // Re-checks only this person's products. Rate-limited: each run is billed function time.
    const last = await u.meta.get<{ at: string }>('check-all-last');
    const waitMs = last ? Date.parse(last.at) + lim.checkAllCooldownMin * 60_000 - Date.now() : 0;
    if (waitMs > 0 && !exempt) {
      const mins = Math.ceil(waitMs / 60_000);
      return err(`Ya pediste una revisión hace poco. Podrás volver a hacerlo en ${mins >= 90 ? `${Math.round(mins / 60)} h` : `${mins} min`}.`, 429);
    }
    const token = await workerToken();
    const r = await fetch(workerUrl(req), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-worker-token': token },
      body: JSON.stringify({ task: 'cron', userId: u.userId, force: true }),
    }).catch((e) => ({ status: 0, statusText: String(e) }) as Response);
    const ok = r.status === 202 || r.status === 200;
    if (ok) await u.meta.set('check-all-last', { at: new Date().toISOString() });
    return json({ ok, status: r.status });
  }
  if (path === '/export' && m === 'GET') {
    const products = await listProducts(u);
    const histories: Record<string, PricePoint[]> = {};
    for (const p of products) Object.assign(histories, await getHistories(u, p));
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
