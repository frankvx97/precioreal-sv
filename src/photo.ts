import { api } from './api';
import { freshToken } from './auth';
import { measure, N, type PhotoLook } from './look';

export { autoFit, photoTone, type Fit, type PhotoLook } from './look';

const KEY = 'pr-photo-looks';
const MAX = 150;

function readCache(): Record<string, PhotoLook> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}');
  } catch {
    return {};
  }
}

export const cachedLook = (src: string): PhotoLook | undefined => readCache()[src];

function remember(src: string, look: PhotoLook) {
  try {
    const all = readCache();
    delete all[src];
    all[src] = look;
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX))) delete all[k];
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* private mode or full storage: just don't cache */
  }
}

/**
 * Downloads the photo as bytes the page may read. Stores rarely allow it (CORS), so the fallback is a same-origin
 * copy from our API, which only serves the product's own photos.
 */
async function photoBlob(productId: string, src: string): Promise<Blob | null> {
  try {
    const r = await fetch(src, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (r.ok) return await r.blob();
  } catch {
    /* no CORS: try our copy */
  }
  try {
    await freshToken();
    const r = await fetch(api.photoUrl(productId, src), { credentials: 'same-origin' });
    if (r.ok) return await r.blob();
  } catch {
    /* offline */
  }
  return null;
}

/** Samples a tiny copy of the photo: border colour and flatness, and brightness behind the top buttons. */
export async function analyzePhoto(productId: string, src: string): Promise<PhotoLook | null> {
  const hit = cachedLook(src);
  if (hit) return hit;
  const blob = await photoBlob(productId, src);
  if (!blob) return null;
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(blob);
  } catch {
    return null;
  }
  const canvas = document.createElement('canvas');
  canvas.width = N;
  canvas.height = N;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  // Transparent PNGs sit on white in the stores, so they do here too.
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, N, N);
  ctx.drawImage(bmp, 0, 0, N, N);
  const { data } = ctx.getImageData(0, 0, N, N);
  const look = measure(data, bmp.width, bmp.height);
  bmp.close();
  remember(src, look);
  return look;
}

