// Shared domain types used by the Netlify functions and the web app.

export type PointSource = 'scrape' | 'archive' | 'manual';

/** One observation of a listing's price. Kept short because histories are stored as JSON arrays. */
export interface PricePoint {
  /** ISO timestamp */
  t: string;
  /** Price paid today (sale price if on sale). null = could not read / unavailable */
  p: number | null;
  /** Regular / "antes" price the store claimed, when different from p */
  r?: number | null;
  /** In stock? */
  s?: boolean | null;
  src: PointSource;
}

export type BackfillStatus = 'pending' | 'running' | 'done' | 'empty' | 'error' | 'skipped';

export interface BackfillState {
  status: BackfillStatus;
  /** Wayback timestamps still to process */
  queue?: string[];
  /** Points imported so far */
  found?: number;
  /** Snapshots processed so far */
  processed?: number;
  updatedAt?: string;
  error?: string;
}

export interface Listing {
  id: string;
  url: string;
  store: string;
  storeName: string;
  title?: string;
  image?: string;
  sku?: string;
  currentPrice: number | null;
  regularPrice: number | null;
  inStock: boolean | null;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  consecutiveFailures: number;
  backfill: BackfillState;
  addedAt: string;
}

export type AlertType = 'drop_amount' | 'drop_percent' | 'target' | 'new_low' | 'back_in_stock';

export interface Alert {
  id: string;
  type: AlertType;
  /** $ for drop_amount / target, % for drop_percent */
  value?: number;
  /** Reference price for drop alerts (price when created, rebased after each trigger) */
  basePrice?: number | null;
  enabled: boolean;
  createdAt: string;
  lastTriggeredAt?: string | null;
  lastTriggeredPrice?: number | null;
}

export type Verdict =
  | 'insufficient'
  | 'all_time_low'
  | 'good'
  | 'normal'
  | 'high'
  | 'fake_sale'
  | 'inflated'
  | 'unavailable';

export interface ProductSummary {
  bestPrice: number | null;
  bestListingId: string | null;
  bestStoreName: string | null;
  /** Previous distinct best price (for "bajó $X" badges) */
  previousPrice: number | null;
  changedAt: string | null;
  minPrice: number | null;
  minAt: string | null;
  maxPrice: number | null;
  median90: number | null;
  verdict: Verdict;
  verdictText: string;
  historyDays: number;
  /** ~30 recent daily best prices for sparklines */
  spark: (number | null)[];
  computedAt: string;
}

export interface Product {
  id: string;
  name: string;
  image?: string;
  notes?: string;
  listings: Listing[];
  alerts: Alert[];
  summary?: ProductSummary;
  archived?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AppNotification {
  id: string;
  createdAt: string;
  productId?: string;
  title: string;
  body: string;
  kind: 'alert' | 'error' | 'info';
  read: boolean;
  url?: string;
}

export interface Settings {
  whatsappEnabled: boolean;
  whatsappPhone: string;
  callmebotApiKey: string;
  pushEnabled: boolean;
  /** Notify when a listing keeps failing to scrape */
  notifyErrors: boolean;
}

export interface ScrapeResult {
  ok: boolean;
  url: string;
  store: string;
  storeName: string;
  title?: string;
  price?: number | null;
  regularPrice?: number | null;
  inStock?: boolean | null;
  image?: string;
  sku?: string;
  currency?: string;
  /** Which strategy produced the data, for debugging */
  via?: string;
  error?: string;
}

export interface StoreInfo {
  id: string;
  name: string;
  hosts: string[];
  homepage: string;
  supported: 'full' | 'partial' | 'generic';
  note?: string;
}
