import type { Assessment, DailyPoint } from '../shared/analysis';
import { freshToken } from './auth';
import type { AppNotification, HeroFit, CheckReport, CheckSchedule, DiscoveryStep, MarketScan, PricePoint, Product, ProductJob, ScrapeResult, Settings, StoreInfo } from '../shared/types';

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

async function req<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  // The Identity token travels in the nf_jwt cookie; renew it first if it's about to expire.
  await freshToken();
  const res = await fetch('/api' + path, {
    ...rest,
    headers: { ...(json !== undefined ? { 'content-type': 'application/json' } : {}), ...rest.headers },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
    credentials: 'same-origin',
  });
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* empty */
  }
  if (res.status === 401) window.dispatchEvent(new Event('pt:unauthorized'));
  if (!res.ok) throw new ApiError(data?.error ?? `Error ${res.status}`, res.status);
  return data as T;
}

export interface ProductDetail {
  product: Product;
  histories: Record<string, PricePoint[]>;
  series: DailyPoint[];
  perListing: Record<string, (number | null)[]>;
  assessment: Assessment;
  job: ProductJob | null;
  scan: MarketScan | null;
  /** Recent re-checks, newest first */
  checks: CheckReport[];
  /** Frequency from Settings, used when the product has none of its own */
  defaultSchedule: CheckSchedule;
}

export interface ManualStoreBody {
  storeName: string;
  /** WhatsApp number or link, @instagram, or the post's link; '' for none */
  link: string;
  price: number;
  regularPrice?: number | null;
  /** YYYY-MM-DD */
  validUntil?: string;
  title?: string;
}

export type Preview = ScrapeResult & { existingProductId: string | null };
export type SettingsView = Settings & { hasApiKey: boolean };

export interface Me {
  id: string;
  email: string | null;
  /** Name to show; the account itself only has an email. */
  name: string | null;
  /** Small square photo (data: URL); null = initials. */
  avatar: string | null;
  since: string;
  limits: { maxProducts: number; maxListings: number; inactiveDays: number; checkAllCooldownMin: number; exempt: boolean };
  usage: { activeProducts: number };
}

export const api = {
  me: () => req<Me>('/me'),
  updateMe: (body: { name?: string | null; avatar?: string | null }) =>
    req<{ name: string | null; avatar: string | null }>('/me', { method: 'PATCH', json: body }),
  /** Same-origin copy of one of the product's photos (to read its colours). */
  photoUrl: (id: string, src: string) => `/api/products/${id}/photo?u=${encodeURIComponent(src)}`,
  stores: () => req<StoreInfo[]>('/stores'),
  preview: (url: string) => req<Preview>('/preview', { method: 'POST', json: { url } }),
  products: () => req<Product[]>('/products'),
  product: (id: string) => req<ProductDetail>(`/products/${id}`),
  createProduct: (body: {
    url?: string;
    name?: string;
    productId?: string;
    preview?: Preview;
    alerts?: { type: string; value?: number }[];
    manualPrice?: number;
    /** A store without a website; the photo it may come from is never sent, only these fields. */
    manual?: ManualStoreBody;
  }) => req<Product>('/products', { method: 'POST', json: body }),
  updateProduct: (
    id: string,
    body: Partial<Pick<Product, 'name' | 'notes' | 'archived' | 'image'>> & { heroImage?: string | null; heroFit?: HeroFit | null; schedule?: CheckSchedule | null },
  ) =>
    req<Product>(`/products/${id}`, { method: 'PATCH', json: body }),
  deleteProduct: (id: string) => req(`/products/${id}`, { method: 'DELETE' }),
  refresh: (id: string, listingIds?: string[]) =>
    req<ProductDetail>(`/products/${id}/refresh`, { method: 'POST', json: listingIds ? { listingIds } : {} }),
  backfill: (id: string) => req<ProductDetail>(`/products/${id}/backfill`, { method: 'POST', json: {} }),
  discover: (id: string, steps: DiscoveryStep[]) =>
    req<ProductDetail>(`/products/${id}/discover`, { method: 'POST', json: { steps } }),
  job: (id: string) => req<{ job: ProductJob | null }>(`/products/${id}/job`),
  deleteListing: (id: string, lid: string) => req<Product>(`/products/${id}/listings/${lid}`, { method: 'DELETE' }),
  updateListing: (id: string, lid: string, body: { storeName?: string; link?: string }) =>
    req<ProductDetail>(`/products/${id}/listings/${lid}`, { method: 'PATCH', json: body }),
  addPoint: (id: string, lid: string, body: { price: number; date?: string; regular?: number; validUntil?: string }) =>
    req<ProductDetail>(`/products/${id}/listings/${lid}/points`, { method: 'POST', json: body }),
  deletePoint: (id: string, lid: string, t: string) =>
    req<ProductDetail>(`/products/${id}/listings/${lid}/points`, { method: 'DELETE', json: { t } }),
  addAlert: (id: string, body: { type: string; value?: number }) => req<Product>(`/products/${id}/alerts`, { method: 'POST', json: body }),
  updateAlert: (id: string, aid: string, body: { enabled?: boolean; value?: number; resetBase?: boolean }) =>
    req<Product>(`/products/${id}/alerts/${aid}`, { method: 'PATCH', json: body }),
  deleteAlert: (id: string, aid: string) => req<Product>(`/products/${id}/alerts/${aid}`, { method: 'DELETE' }),
  notifications: () => req<AppNotification[]>('/notifications'),
  markRead: (ids?: string[]) => req('/notifications/read', { method: 'POST', json: { ids } }),
  clearNotifications: () => req('/notifications', { method: 'DELETE' }),
  settings: () => req<SettingsView>('/settings'),
  saveSettings: (s: Partial<Settings>) => req('/settings', { method: 'PUT', json: s }),
  testWhatsApp: () => req<{ ok: boolean; detail: string }>('/test/whatsapp', { method: 'POST', json: {} }),
  testPush: () => req<{ sent: number; failed: number }>('/test/push', { method: 'POST', json: {} }),
  pushKey: () => req<{ publicKey: string }>('/push/key'),
  subscribePush: (sub: PushSubscriptionJSON) => req('/push/subscribe', { method: 'POST', json: sub }),
  unsubscribePush: (endpoint: string) => req('/push/unsubscribe', { method: 'POST', json: { endpoint } }),
  status: () => req<{ cronLast: { at: string; checked: number; via: string } | null }>('/status'),
  checkAll: () => req<{ ok: boolean; status: number }>('/check-all', { method: 'POST', json: {} }),
};
