// Reads the text of a photo or screenshot in the browser (Tesseract, WebAssembly). The image never leaves the
// device: it is drawn on a canvas, read, and dropped. Nothing is uploaded or stored.
//
// The OCR engine is downloaded only the first time someone uses it (a few MB from the jsDelivr CDN, then cached
// by the browser), so it adds nothing to the app's normal load.

const TESSERACT_VERSION = '7.0.0';
const TESSERACT_URL = `https://cdn.jsdelivr.net/npm/tesseract.js@${TESSERACT_VERSION}/dist/tesseract.esm.min.js`;

/** Longest side we hand to the OCR: big enough for small print, small enough to be quick on a phone. */
const MAX_SIDE = 2000;

interface TesseractWorker {
  setParameters(params: Record<string, string>): Promise<unknown>;
  recognize(image: HTMLCanvasElement): Promise<{ data: { text: string } }>;
  terminate(): Promise<unknown>;
}
interface TesseractModule {
  createWorker(
    langs: string[],
    oem?: number,
    options?: { logger?: (m: { status: string; progress: number }) => void },
  ): Promise<TesseractWorker>;
}

let mod: Promise<TesseractModule> | null = null;
function loadTesseract(): Promise<TesseractModule> {
  mod ??= import(/* @vite-ignore */ TESSERACT_URL)
    .then((m) => (m.default ?? m) as TesseractModule)
    .catch((e) => {
      mod = null;
      throw e;
    });
  return mod;
}

async function toCanvas(file: Blob): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(file);
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    bmp.close();
  }
}

const STATUS: Record<string, string> = {
  'loading tesseract core': 'Preparando el lector (solo la primera vez tarda más)…',
  'initializing tesseract': 'Preparando el lector…',
  'loading language traineddata': 'Cargando español e inglés…',
  'initializing api': 'Preparando el lector…',
  'recognizing text': 'Leyendo el texto de la imagen…',
};

/** Returns the text in the image. `onProgress` gets 0..1 and a short Spanish status. */
export async function readImageText(file: Blob, onProgress?: (value: number, status: string) => void): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('Elige una imagen (foto o captura de pantalla)');
  onProgress?.(0, 'Abriendo la imagen…');
  const canvas = await toCanvas(file).catch(() => {
    throw new Error('No pude abrir esa imagen. Prueba con una captura de pantalla en JPG o PNG.');
  });
  let tesseract: TesseractModule;
  try {
    tesseract = await loadTesseract();
  } catch {
    throw new Error('No pude descargar el lector de imágenes. Revisa tu conexión e inténtalo de nuevo.');
  }
  const worker = await tesseract.createWorker(['spa', 'eng'], 1, {
    logger: (m) => {
      const label = STATUS[m.status];
      if (!label) return;
      // Loading counts as the first 30%, reading as the rest.
      const v = m.status === 'recognizing text' ? 0.3 + 0.7 * m.progress : 0.3 * m.progress;
      onProgress?.(v, label);
    },
  });
  try {
    // Automatic page layout ('3'): flyers mix big titles, prices and small print in columns. Tesseract.js
    // defaults to a single block ('6'), which on a real promo image lost the main price.
    await worker.setParameters({ tessedit_pageseg_mode: '3' });
    const { data } = await worker.recognize(canvas);
    return data.text ?? '';
  } finally {
    // Free the pixels right away; the canvas was never attached to the page.
    canvas.width = canvas.height = 0;
    void worker.terminate();
  }
}
