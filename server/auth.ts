import { getUser } from '@netlify/identity';
import { isValidUserId, rootDB } from './db';

/**
 * Authentication is Netlify Identity. The browser logs in with @netlify/identity, which stores the access
 * token (a JWT) in the `nf_jwt` cookie; every /api request carries it. On the server, `getUser()` from the
 * same package checks that token with the Identity service (or uses the claims Netlify already verified) and
 * gives us the user. Nothing here trusts an id sent by the client: the id always comes from the token.
 */
export interface AuthUser {
  id: string;
  email?: string;
}

export async function currentUser(): Promise<AuthUser | null> {
  try {
    const u = await getUser();
    if (!u || !isValidUserId(u.id)) return null;
    return { id: u.id, email: u.email };
  } catch {
    return null;
  }
}

/**
 * CSRF guard for state-changing requests. The session cookie is SameSite=Lax, and browsers always send
 * `Origin` on non-GET fetches, so a request from another site is refused here.
 */
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return true;
  try {
    const host = req.headers.get('x-forwarded-host') || new URL(req.url).host;
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// ---- internal calls (scheduler / API → background worker) ----

let cachedSecret: string | null = null;
/** WORKER_SECRET (or the old SESSION_SECRET) if set; otherwise a random secret generated once and kept in Blobs. */
async function workerSecret(): Promise<string> {
  const env = process.env.WORKER_SECRET || process.env.SESSION_SECRET;
  if (env) return env;
  if (cachedSecret) return cachedSecret;
  const meta = rootDB().meta;
  let s = await meta.get<string>('worker-secret');
  if (!s) {
    s = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
    await meta.set('worker-secret', s);
  }
  cachedSecret = s;
  return s;
}

async function hmac(data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(await workerSecret()), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return Buffer.from(sig).toString('base64url');
}

/** Shared secret for internal calls (scheduler → background worker). */
export async function workerToken(): Promise<string> {
  return hmac('worker');
}
export async function isWorkerToken(token: string | null): Promise<boolean> {
  return !!token && safeEqual(token, await workerToken());
}
