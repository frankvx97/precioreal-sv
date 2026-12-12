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
  /** Every product photo the store page lists (first = `image`). Lets the person pick the detail photo. */
  images?: string[];
  sku?: string;
  currentPrice: number | null;
  regularPrice: number | null;
  inStock: boolean | null;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  consecutiveFailures: number;
  backfill: BackfillState;
  /** Clues from the store about the listing's age / promotions (no prices). */
  signals?: ListingSignals;
  /**
   * 'manual' = a seller without a website (WhatsApp, Instagram, Facebook, Marketplace). Its price comes only
   * from the person (typed or read from a photo of the flyer); `url` is the contact link and may be empty.
   * Missing = a store page we can read ('web').
   */
  kind?: 'web' | 'manual';
  /** Manual stores: last day (YYYY-MM-DD) the flyer says the price is valid. After it, the price stops counting as current. */
  validUntil?: string;
  addedAt: string;
}

/** Store-side clues used to spot fake offers. All dates ISO (YYYY-MM-DD or full timestamps). */
export interface ListingSignals {
  /** When the store says the product was released / created in its catalog */
  releaseDate?: string;
  /** Last-Modified of the main product image (≈ when the listing was created or refreshed) */
  imageDate?: string;
  /** Dated promotion campaigns the product was part of (Siman VTEX clusters like "271126 - SV BLACK FRIDAY") */
  campaigns?: { date: string; name: string }[];
  /** Undated promo tags (PriceSmart promoid, Walmart clusters) */
  tags?: string[];
  /** When the current discount ends, if the store says so */
  saleEndsAt?: string;
  fetchedAt: string;
}

/** A product found in another store while searching by model / SKU / name. */
export interface MarketMatch {
  /** Store id from server/stores (SV) or a US store id like 'bestbuy' */
  store: string;
  storeName: string;
  country: 'SV' | 'US';
  title: string;
  url: string;
  price: number | null;
  regularPrice?: number | null;
  inStock?: boolean | null;
  image?: string;
  sku?: string;
  /** How it matched the tracked product */
  matchedBy: 'sku' | 'model' | 'name';
  /** 0..1 confidence that it's the same product */
  score: number;
}

export type DiscoveryStep = 'signals' | 'market' | 'archive';

export type JobStepStatus = 'pending' | 'running' | 'done' | 'error' | 'skipped';

export interface JobStep {
  key: DiscoveryStep;
  label: string;
  status: JobStepStatus;
  done?: number;
  total?: number;
  /** Short human text about the current sub-task ("Siman…", "Captura 3 de 12") */
  detail?: string;
  error?: string;
}

/** Progress + results of the background "discovery" run for a product (stored apart from the product). */
export interface ProductJob {
  productId: string;
  status: 'running' | 'done' | 'error';
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  steps: JobStep[];
}

export interface MarketScan {
  query: { model: string | null; sku: string | null; name: string; brand: string | null };
  scannedAt: string;
  sv: MarketMatch[];
  us: MarketMatch[];
  /** Stores that failed or were skipped, for transparency */
  errors: { store: string; error: string }[];
}

export type AlertType = 'drop_amount' | 'drop_percent' | 'target' | 'new_low' | 'back_in_stock' | 'price_change';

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

export type ScheduleUnit = 'day' | 'week' | 'month';

/** How often a product is re-checked automatically. */
export interface CheckSchedule {
  /** 'manual' = only when the user taps "Refrescar" */
  mode: 'auto' | 'manual';
  every: number;
  unit: ScheduleUnit;
}

export type ListingCheckStatus = 'same' | 'down' | 'up' | 'out_of_stock' | 'back_in_stock' | 'new' | 'error';

/** What one re-check of a listing found, compared with the price stored before it. */
export interface ListingCheck {
  listingId: string;
  storeName: string;
  status: ListingCheckStatus;
  before: number | null;
  after: number | null;
  regularBefore?: number | null;
  regularAfter?: number | null;
  stockBefore?: boolean | null;
  stockAfter?: boolean | null;
  error?: string;
}

export interface CheckReport {
  at: string;
  trigger: 'manual' | 'auto';
  results: ListingCheck[];
}

export interface Product {
  id: string;
  name: string;
  /** Thumbnail for lists (usually the store's packshot) */
  image?: string;
  /** Photo for the product page header, chosen by the person among the stores' photos. Missing = `image`. */
  heroImage?: string;
  /** How the header photo sits: fill the header (cropped) or fit whole. Missing = decided from the photo. */
  heroFit?: HeroFit;
  notes?: string;
  listings: Listing[];
  alerts: Alert[];
  summary?: ProductSummary;
  /** Automatic re-check frequency. Missing = follow Settings.defaultSchedule. */
  schedule?: CheckSchedule;
  /** Result of the most recent re-check (manual or automatic). */
  lastCheck?: CheckReport;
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

export type HeroFit = 'cover' | 'contain';

export interface Settings {
  whatsappEnabled: boolean;
  whatsappPhone: string;
  callmebotApiKey: string;
  pushEnabled: boolean;
  /** Notify when a listing keeps failing to scrape */
  notifyErrors: boolean;
  /** Frequency for products without their own schedule. */
  defaultSchedule: CheckSchedule;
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
  images?: string[];
  sku?: string;
  currency?: string;
  /** Which strategy produced the data, for debugging */
  via?: string;
  error?: string;
  signals?: Omit<ListingSignals, 'fetchedAt'>;
}

export interface StoreInfo {
  id: string;
  name: string;
  hosts: string[];
  homepage: string;
  supported: 'full' | 'partial' | 'generic';
  note?: string;
}
