/**
 * Per-person limits that keep the app inside the Netlify Free plan (300 credits/month) with several users.
 * Every automatic check is function time, so what costs credits is how many store links are checked and how
 * often. All of them can be changed with environment variables, without touching code.
 */
const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : def;
};

export interface Limits {
  /** Active (not archived) products per person. */
  maxProducts: number;
  /** Store links per product. */
  maxListings: number;
  /** Automatic checks pause for people who haven't opened the app in this many days (they resume on the next visit). */
  inactiveDays: number;
  /** Minimum minutes between two "Revisar todo ahora" for the same person. */
  checkAllCooldownMin: number;
}

export function limits(): Limits {
  return {
    maxProducts: num('MAX_PRODUCTS_PER_USER', 25),
    maxListings: num('MAX_LISTINGS_PER_PRODUCT', 6),
    inactiveDays: num('PAUSE_AFTER_INACTIVE_DAYS', 45),
    checkAllCooldownMin: num('CHECK_ALL_COOLDOWN_MIN', 360),
  };
}

/** People exempt from the product/store limits (comma-separated emails in LIMIT_EXEMPT_EMAILS), e.g. the owner. */
export function isExempt(email: string | undefined): boolean {
  if (!email) return false;
  const list = (process.env.LIMIT_EXEMPT_EMAILS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return list.includes(email.toLowerCase());
}
