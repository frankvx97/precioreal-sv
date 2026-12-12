import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';

export const money = (n: number | null | undefined, opts: { cents?: boolean } = {}) => {
  if (n == null) return '—';
  const cents = opts.cents ?? n % 1 !== 0;
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: 2 });
};

export const pct = (n: number | null | undefined) => (n == null ? '—' : `${Math.round(n * 100)}%`);

const rtf = new Intl.RelativeTimeFormat('es', { numeric: 'auto' });
export function ago(iso: string | null | undefined): string {
  if (!iso) return 'nunca';
  const diff = (Date.parse(iso) - Date.now()) / 1000;
  const abs = Math.abs(diff);
  if (abs < 60) return 'hace un momento';
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  if (abs < 86400 * 30) return rtf.format(Math.round(diff / 86400), 'day');
  if (abs < 86400 * 365) return rtf.format(Math.round(diff / (86400 * 30)), 'month');
  return rtf.format(Math.round(diff / (86400 * 365)), 'year');
}

export const fmtDay = (day: string, withYear = false) =>
  new Date(day.length === 10 ? day + 'T12:00:00Z' : day).toLocaleDateString('es-SV', {
    day: 'numeric',
    month: 'short',
    ...(withYear ? { year: 'numeric' } : {}),
    timeZone: 'America/El_Salvador',
  });

/** Extracts the first http(s) URL from shared text ("Mira esto https://..."). */
export function findUrl(text: string | null | undefined): string | null {
  if (!text) return null;
  const m = text.match(/https?:\/\/[^\s"'<>]+/i);
  return m ? m[0].replace(/[),.;]+$/, '') : null;
}

// ---------- tiny router ----------
const listeners = new Set<() => void>();
type Dir = 'push' | 'pop' | 'swap';

/** Position in this tab's history, so a popstate can tell back from forward. */
let index: number = (history.state as { i?: number } | null)?.i ?? 0;
if ((history.state as { i?: number } | null)?.i == null) history.replaceState({ i: index }, '');
/** Scroll offset of each history entry, restored when coming back to it. */
const scrolls = new Map<number, number>();
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

/** Tabs (products, notices) are the root; a product, adding one and account settings stack on top. */
const depth = (path: string) => (/^\/(p\/|agregar|share|ajustes)/.test(path) ? 1 : 0);
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Renders the new route, inside a view transition when the browser has them (push / pop like a native stack). */
function commit(dir: Dir, scrollTop: number) {
  const run = () => {
    flushSync(() => listeners.forEach((l) => l()));
    window.scrollTo({ top: scrollTop });
  };
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
  if (!doc.startViewTransition || reduceMotion()) return run();
  document.documentElement.dataset.nav = dir;
  doc.startViewTransition(run);
}

export function navigate(to: string, opts: { replace?: boolean } = {}) {
  const from = location.pathname;
  const toPath = new URL(to, location.origin).pathname;
  scrolls.set(index, window.scrollY);
  if (opts.replace) history.replaceState({ i: index }, '', to);
  else history.pushState({ i: ++index }, '', to);
  const dir: Dir = depth(toPath) > depth(from) ? 'push' : depth(toPath) < depth(from) ? 'pop' : 'swap';
  commit(dir, 0);
}
let lastPath = location.pathname;
window.addEventListener('popstate', (e) => {
  const next = (e.state as { i?: number } | null)?.i ?? 0;
  scrolls.set(index, window.scrollY);
  const dir: Dir = next < index ? 'pop' : 'push';
  index = next;
  // Query-only changes (filters) don't animate.
  commit(location.pathname === lastPath ? 'swap' : dir, scrolls.get(next) ?? 0);
});
const track = () => (lastPath = location.pathname);
listeners.add(track);
export function useLocation() {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => location.pathname + location.search,
  );
}

// ---------- async data hook ----------
/** Last result per key, shown at once when a view mounts again (then refreshed). Cleared on sign-out. */
const cache = new Map<string, unknown>();
export const clearCache = () => cache.clear();

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[], cacheKey?: string) {
  const [data, setDataState] = useState<T | null>(() => (cacheKey ? ((cache.get(cacheKey) as T | undefined) ?? null) : null));
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  const keyRef = useRef(cacheKey);
  keyRef.current = cacheKey;
  const setData = useCallback((v: T | null | ((d: T | null) => T | null)) => {
    setDataState((prev) => {
      const next = typeof v === 'function' ? (v as (d: T | null) => T | null)(prev) : v;
      if (keyRef.current) next == null ? cache.delete(keyRef.current) : cache.set(keyRef.current, next);
      return next;
    });
  }, []);
  const run = useCallback(async () => {
    const id = ++seq.current;
    setLoading(true);
    try {
      const d = await fn();
      if (id === seq.current) {
        setData(d);
        setError(null);
      }
    } catch (e) {
      if (id === seq.current) setError((e as Error).message);
    } finally {
      if (id === seq.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    run();
  }, [run]);
  return { data, setData, error, loading, reload: run };
}

// ---------- toasts ----------
type Toast = { id: number; text: string; tone: 'ok' | 'err' };
let toasts: Toast[] = [];
const toastListeners = new Set<() => void>();
export function toast(text: string, tone: Toast['tone'] = 'ok') {
  const t = { id: Date.now() + Math.random(), text, tone };
  toasts = [...toasts, t];
  toastListeners.forEach((l) => l());
  setTimeout(() => {
    toasts = toasts.filter((x) => x.id !== t.id);
    toastListeners.forEach((l) => l());
  }, 3800);
}
export function useToasts() {
  return useSyncExternalStore(
    (cb) => {
      toastListeners.add(cb);
      return () => toastListeners.delete(cb);
    },
    () => toasts,
  );
}
