const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

export const BROWSER_HEADERS: Record<string, string> = {
  'User-Agent': UA,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'es-SV,es;q=0.9,en;q=0.8',
  'Cache-Control': 'no-cache',
  'Upgrade-Insecure-Requests': '1',
};

export class HttpError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

/**
 * Fallback for sites whose response headers exceed undici's 16KB limit (e.g. Prado sends huge
 * Set-Cookie headers): node:https lets us raise maxHeaderSize per request.
 */
async function httpsGetLarge(url: string, headers: Record<string, string>, timeoutMs: number, redirects = 5): Promise<{ text: string; finalUrl: string; status: number }> {
  const https = await import('node:https');
  const zlib = await import('node:zlib');
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { ...headers, 'Accept-Encoding': 'gzip, deflate, br' }, maxHeaderSize: 256 * 1024, timeout: timeoutMs }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location && redirects > 0) {
        res.resume();
        resolve(httpsGetLarge(new URL(res.headers.location, url).toString(), headers, timeoutMs, redirects - 1));
        return;
      }
      const enc = String(res.headers['content-encoding'] ?? '');
      const stream =
        enc.includes('br') ? res.pipe(zlib.createBrotliDecompress()) : enc.includes('gzip') ? res.pipe(zlib.createGunzip()) : enc.includes('deflate') ? res.pipe(zlib.createInflate()) : res;
      const chunks: Buffer[] = [];
      stream.on('data', (c: Buffer) => chunks.push(c));
      stream.on('end', () => resolve({ text: Buffer.concat(chunks).toString('utf8'), finalUrl: url, status }));
      stream.on('error', reject);
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { name: 'TimeoutError' })));
    req.on('error', reject);
  });
}

export async function fetchText(
  url: string,
  opts: { timeoutMs?: number; headers?: Record<string, string>; retries?: number; method?: string; body?: string } = {},
): Promise<{ text: string; finalUrl: string; status: number }> {
  const { timeoutMs = 12_000, retries = 1 } = opts;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        method: opts.method ?? 'GET',
        body: opts.body,
        headers: { ...BROWSER_HEADERS, ...opts.headers },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      if (!res.ok) {
        if (res.status === 404 || res.status === 410) throw new HttpError(`La página no existe (HTTP ${res.status})`, res.status);
        if (res.status === 403 || res.status === 429 || res.status === 503)
          throw new HttpError(`La tienda bloqueó la consulta (HTTP ${res.status})`, res.status);
        throw new HttpError(`HTTP ${res.status}`, res.status);
      }
      return { text, finalUrl: res.url || url, status: res.status };
    } catch (e) {
      lastErr = e;
      if ((e as any)?.cause?.code === 'UND_ERR_HEADERS_OVERFLOW' && (opts.method ?? 'GET') === 'GET') {
        const r = await httpsGetLarge(url, { ...BROWSER_HEADERS, ...opts.headers }, timeoutMs);
        if (r.status >= 400) throw new HttpError(`HTTP ${r.status}`, r.status);
        return r;
      }
      if (e instanceof HttpError && e.status === 404) break;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
  }
  if (lastErr instanceof Error && lastErr.name === 'TimeoutError') throw new Error('La tienda tardó demasiado en responder');
  throw lastErr;
}

export async function fetchJson<T = any>(url: string, opts: Parameters<typeof fetchText>[1] = {}): Promise<T> {
  const { text } = await fetchText(url, { ...opts, headers: { Accept: 'application/json', ...opts.headers } });
  return JSON.parse(text) as T;
}
