const COOKIE = 'pt_session';
const MAX_AGE_S = 60 * 60 * 24 * 365;

function secret(): string {
  const s = process.env.SESSION_SECRET || process.env.APP_PASSWORD;
  if (!s) throw new Error('SESSION_SECRET / APP_PASSWORD no configurados');
  return s;
}

async function hmac(data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret()), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return Buffer.from(sig).toString('base64url');
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export function passwordMatches(input: string): boolean {
  const pw = process.env.APP_PASSWORD;
  if (!pw) return false;
  return safeEqual(input.trim(), pw);
}

export async function sessionCookie(): Promise<string> {
  const issued = Date.now().toString(36);
  const token = `${issued}.${await hmac('v1:' + issued)}`;
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${MAX_AGE_S}`;
}

export function clearCookie(): string {
  return `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

export async function isAuthed(req: Request): Promise<boolean> {
  if (!process.env.APP_PASSWORD) return true; // no password configured → open (local dev)
  const cookie = req.headers.get('cookie') ?? '';
  const m = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (!m) return false;
  const [issued, sig] = m[1].split('.');
  if (!issued || !sig) return false;
  const age = Date.now() - parseInt(issued, 36);
  if (!(age >= 0 && age < MAX_AGE_S * 1000)) return false;
  return safeEqual(sig, await hmac('v1:' + issued));
}

/** Shared secret for internal calls (scheduler → background worker). */
export async function workerToken(): Promise<string> {
  return hmac('worker');
}
