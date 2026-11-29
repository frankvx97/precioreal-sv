import type { MarketMatch } from '../../shared/types';

export interface SearchQuery {
  name: string;
  model: string | null;
  sku: string | null;
  brand: string | null;
  excludeUrl?: string;
  excludeStore?: string;
  /** Optional: the tracked product's current price. Hits far below it (accessories, parts) are dropped. */
  price?: number | null;
}

/** Each provider searches one store. Never throws: returns { matches: [], error } instead. */
export interface SearchProvider {
  id: string;
  name: string;
  country: 'SV' | 'US';
  search(q: SearchQuery): Promise<{ matches: MarketMatch[]; error?: string }>;
}

/** A raw search hit before scoring. */
export interface Candidate {
  title: string;
  url: string;
  price: number | null;
  regularPrice?: number | null;
  inStock?: boolean | null;
  image?: string;
  sku?: string;
  /** Manufacturer model number when the store gives it separately from the title (used for scoring only). */
  model?: string;
}
