/** Pure helpers for how photos and avatars look: no DOM, no network (unit-tested). */

/** What the product page needs to know about a photo to place it well. */
export interface PhotoLook {
  /** Natural size */
  w: number;
  h: number;
  /** The border is one flat colour (a packshot on white, grey, black…) */
  solid: boolean;
  /** Average border colour, as #rrggbb */
  bg: string;
  /** 0..1 brightness of the border */
  edgeLum: number;
  /** 0..1 brightness of the top-centre of the photo: what sits behind the back/refresh buttons */
  topLum: number;
}

export const N = 48;
export const lum = (r: number, g: number, b: number) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
const hex = (n: number) => Math.round(n).toString(16).padStart(2, '0');

/** Border colour/flatness and top brightness of an N×N RGBA sample of a photo of natural size w×h. */
export function measure(data: Uint8ClampedArray, w: number, h: number): PhotoLook {
  const px = (x: number, y: number) => {
    const i = (y * N + x) * 4;
    return [data[i], data[i + 1], data[i + 2]] as const;
  };
  // Border ring, 2 px deep.
  const ring: (readonly [number, number, number])[] = [];
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) if (x < 2 || y < 2 || x >= N - 2 || y >= N - 2) ring.push(px(x, y));
  const mean = [0, 1, 2].map((c) => ring.reduce((s, p) => s + p[c], 0) / ring.length);
  const spread = Math.max(...[0, 1, 2].map((c) => Math.sqrt(ring.reduce((s, p) => s + (p[c] - mean[c]) ** 2, 0) / ring.length)));
  // Top centre: the middle half of the width, top fifth of the height.
  let top = 0;
  let n = 0;
  for (let y = 0; y < Math.round(N / 5); y++)
    for (let x = N / 4; x < (3 * N) / 4; x++) {
      const [r, g, b] = px(x, y);
      top += lum(r, g, b);
      n++;
    }
  return {
    w,
    h,
    solid: spread < 10,
    bg: `#${hex(mean[0])}${hex(mean[1])}${hex(mean[2])}`,
    edgeLum: +lum(mean[0], mean[1], mean[2]).toFixed(3),
    topLum: +(top / n).toFixed(3),
  };
}

export type Fit = 'cover' | 'contain';

/**
 * How to place a photo in the header when the person hasn't chosen:
 * a packshot on a flat background is shown whole on that colour; any other photo fills the header,
 * unless it is so much wider than the header that filling it would cut off most of the product.
 */
export function autoFit(look: Pick<PhotoLook, 'w' | 'h' | 'solid'> | null, headerRatio: number): Fit {
  if (!look || !look.w || !look.h) return 'cover';
  if (look.solid) return 'contain';
  return look.w / look.h / headerRatio > 1.6 ? 'contain' : 'cover';
}

/** Light photo behind the buttons → dark icons. */
export function photoTone(look: PhotoLook | null, fit: Fit): 'light' | 'dark' {
  if (!look) return 'dark';
  const l = fit === 'contain' && look.solid ? look.edgeLum : look.topLum;
  return l > 0.62 ? 'light' : 'dark';
}

/** Two letters for an avatar: from the name ("Ana López" → AL), else from the email ("frank@…" → FR). */
export function initials(name?: string | null, email?: string | null): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[words.length - 1][0]).toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  const local = (email ?? '').split('@')[0].replace(/[^\p{L}\p{N}]/gu, '');
  return (local.slice(0, 2) || '?').toUpperCase();
}
