// Stores without a website (WhatsApp, Instagram, Facebook, Marketplace): read the price from a photo of the
// flyer, then the person confirms it. The photo stays on the device; only the confirmed fields are saved.
import { useEffect, useRef, useState } from 'react';
import { parseFlyerText, type FlyerData } from '../../shared/flyer';
import { readImageText } from '../ocr';
import { money, toast } from '../util';
import { ProgressBar, Spinner } from './bits';

const camera = (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" />
    <circle cx="12" cy="13.5" r="3.5" />
  </svg>
);

/** Picks a photo / screenshot (or a pasted image), reads it in the browser and hands back what it found. */
export function ImageReader({ onRead }: { onRead: (d: FlyerData) => void }) {
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ value: number; label: string } | null>(null);
  const [thumb, setThumb] = useState<string | null>(null);
  const [text, setText] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);

  // The preview lives only in this tab's memory; release it when replaced or when leaving the form.
  useEffect(() => () => void (thumb && URL.revokeObjectURL(thumb)), [thumb]);

  async function read(file: Blob) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setText('');
    setThumb(URL.createObjectURL(file));
    try {
      const t = await readImageText(file, (value, label) => setProgress({ value, label }));
      setText(t.trim());
      const d = parseFlyerText(t);
      onRead(d);
      toast(d.price != null ? `Encontré ${money(d.price)}. Revisa los datos antes de guardar.` : 'No encontré un precio en la imagen. Escríbelo abajo.', d.price != null ? 'ok' : 'err');
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      busyRef.current = false;
      setBusy(false);
      setProgress(null);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  // On a computer, a screenshot can be pasted straight into the form.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
      if (!file) return;
      e.preventDefault();
      void read(file);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="image-reader">
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void read(f);
        }}
      />
      <button type="button" className="btn btn-ghost block" onClick={() => fileRef.current?.click()} disabled={busy}>
        {busy ? <Spinner label="Leyendo la imagen…" /> : <>{camera} {thumb ? 'Leer otra imagen' : 'Leer el precio desde una imagen'}</>}
      </button>
      {progress && <ProgressBar value={progress.value} label={progress.label} />}
      {thumb && (
        <div className="reader-preview">
          <img src={thumb} alt="Imagen que se está leyendo" />
          <p className="hint">Esta imagen no se sube ni se guarda: se lee en este dispositivo y se descarta al salir.</p>
        </div>
      )}
      {!thumb && (
        <p className="hint">Una foto o captura del catálogo, el post o el chat. Se lee en tu dispositivo, no se sube ni se guarda.</p>
      )}
      {text && (
        <details className="reader-text">
          <summary>Texto que leí</summary>
          <pre>{text}</pre>
        </details>
      )}
    </div>
  );
}

/** Prices found in the image, to fix a wrong guess with one tap. */
function PriceChips({ data, onPick }: { data: FlyerData | null; onPick: (v: number) => void }) {
  if (!data || data.prices.length < 2) return null;
  return (
    <div className="field">
      <span className="hint">Precios que vi en la imagen (toca para usarlo como precio):</span>
      <div className="chips">
        {data.prices.map((p) => (
          <button type="button" key={p.value} className="tog" onClick={() => onPick(p.value)} title={p.line}>
            {money(p.value)}
            {p.role === 'regular' ? ' (regular)' : p.role === 'offer' ? ' (oferta)' : ''}
          </button>
        ))}
      </div>
    </div>
  );
}

const num = (s: string) => (s.trim() ? Number(s.replace(/[$,\s]/g, '')) : null);
const today = () => new Date(Date.now() - 6 * 3_600_000).toISOString().slice(0, 10);

/** Price, "regular" price and "válido hasta", shared by the new-store form and the "actualizar precio" form. */
function PriceFields({
  price,
  regular,
  validUntil,
  set,
}: {
  price: string;
  regular: string;
  validUntil: string;
  set: (k: 'price' | 'regular' | 'validUntil', v: string) => void;
}) {
  return (
    <div className="manual-prices">
      <label className="field">
        <span className="label">Precio *</span>
        <input className="input" inputMode="decimal" placeholder="Ej. 1275" value={price} onChange={(e) => set('price', e.target.value)} />
      </label>
      <label className="field">
        <span className="label">Precio regular (antes)</span>
        <input className="input" inputMode="decimal" placeholder="opcional" value={regular} onChange={(e) => set('regular', e.target.value)} />
      </label>
      <label className="field">
        <span className="label">Válido hasta</span>
        <input className="input" type="date" min={today()} value={validUntil} onChange={(e) => set('validUntil', e.target.value)} />
      </label>
    </div>
  );
}

export interface ManualStoreValues {
  storeName: string;
  link: string;
  price: number;
  regularPrice: number | null;
  validUntil?: string;
  /** Product name (only asked when this creates a new product) */
  name?: string;
  title?: string;
}

/** Form for a new store without a website. `askName` = it also creates the product. */
export function ManualStoreForm({
  askName,
  saving,
  onSave,
}: {
  askName: boolean;
  saving: boolean;
  onSave: (v: ManualStoreValues) => Promise<void>;
}) {
  const [data, setData] = useState<FlyerData | null>(null);
  const [f, setF] = useState({ storeName: '', link: '', price: '', regular: '', validUntil: '', name: '' });
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));

  function apply(d: FlyerData) {
    setData(d);
    setF((x) => ({
      ...x,
      price: d.price != null ? String(d.price) : x.price,
      regular: d.regularPrice != null ? String(d.regularPrice) : d.price != null ? '' : x.regular,
      validUntil: d.validUntil && d.validUntil >= today() ? d.validUntil : x.validUntil,
      link: x.link || d.contacts[0] || '',
      name: x.name || d.title || '',
    }));
  }

  const price = num(f.price);
  const regular = num(f.regular);
  const problems = [
    !f.storeName.trim() && 'el nombre de la tienda',
    !(price! > 0) && 'el precio',
    askName && !f.name.trim() && 'el nombre del producto',
  ].filter(Boolean);

  return (
    <form
      className="card manual-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (problems.length) return toast(`Falta ${problems.join(' y ')}`, 'err');
        if (regular != null && !(regular > 0)) return toast('El precio regular no es válido', 'err');
        void onSave({
          storeName: f.storeName.trim(),
          link: f.link.trim(),
          price: price!,
          regularPrice: regular && regular > price! ? regular : null,
          validUntil: f.validUntil || undefined,
          name: askName ? f.name.trim() : undefined,
          title: data?.title ?? undefined,
        });
      }}
    >
      <p className="hint">
        Para negocios que venden por WhatsApp, Instagram, Facebook o Marketplace. Su precio no se revisa solo: lo actualizas tú con una
        imagen nueva o a mano.
      </p>
      <ImageReader onRead={apply} />
      <PriceChips data={data} onPick={(v) => set('price', String(v))} />
      <label className="field">
        <span className="label">Nombre de la tienda *</span>
        <input className="input" placeholder="Ej. Por Todo SV" value={f.storeName} onChange={(e) => set('storeName', e.target.value)} maxLength={80} />
      </label>
      <label className="field">
        <span className="label">Dónde la encontraste</span>
        <input
          className="input"
          placeholder="Número de WhatsApp, @usuario o enlace del post"
          value={f.link}
          onChange={(e) => set('link', e.target.value)}
          autoComplete="off"
        />
        <span className="hint">Un número de 8 dígitos se guarda como enlace de WhatsApp (+503).</span>
      </label>
      {askName && (
        <label className="field">
          <span className="label">Nombre del producto *</span>
          <input className="input" placeholder="Ej. JBL Bar 1300 MK2" value={f.name} onChange={(e) => set('name', e.target.value)} />
        </label>
      )}
      <PriceFields price={f.price} regular={f.regular} validUntil={f.validUntil} set={set} />
      <button className="btn btn-primary block" disabled={saving}>
        {saving ? <Spinner label="Guardando…" /> : askName ? 'Rastrear producto' : 'Agregar tienda al producto'}
      </button>
    </form>
  );
}

/** "Actualizar precio" for a manual store: a new photo or typed price. */
export function ManualPriceForm({
  current,
  onSave,
  onCancel,
}: {
  current: { price: number | null; regular: number | null; validUntil?: string };
  onSave: (v: { price: number; regular?: number; validUntil?: string }) => Promise<void>;
  onCancel: () => void;
}) {
  const [data, setData] = useState<FlyerData | null>(null);
  const [f, setF] = useState({ price: current.price != null ? String(current.price) : '', regular: current.regular != null ? String(current.regular) : '', validUntil: '' });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));
  const price = num(f.price);
  const regular = num(f.regular);
  return (
    <form
      className="manual-update"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!(price! > 0)) return toast('Escribe el precio', 'err');
        setBusy(true);
        try {
          await onSave({ price: price!, regular: regular && regular > price! ? regular : undefined, validUntil: f.validUntil || undefined });
        } finally {
          setBusy(false);
        }
      }}
    >
      <ImageReader
        onRead={(d) => {
          setData(d);
          setF((x) => ({
            price: d.price != null ? String(d.price) : x.price,
            regular: d.regularPrice != null ? String(d.regularPrice) : d.price != null ? '' : x.regular,
            validUntil: d.validUntil && d.validUntil >= today() ? d.validUntil : x.validUntil,
          }));
        }}
      />
      <PriceChips data={data} onPick={(v) => set('price', String(v))} />
      <PriceFields price={f.price} regular={f.regular} validUntil={f.validUntil} set={set} />
      <div className="row">
        <button className="btn btn-primary sm" disabled={busy}>
          {busy ? <Spinner label="Guardando…" /> : 'Guardar precio de hoy'}
        </button>
        <button type="button" className="btn btn-ghost sm" onClick={onCancel} disabled={busy}>
          Cancelar
        </button>
      </div>
    </form>
  );
}

/** Rename a manual store or change where to contact it. */
export function ManualEditForm({
  storeName,
  link,
  onSave,
  onCancel,
}: {
  storeName: string;
  link: string;
  onSave: (v: { storeName: string; link: string }) => Promise<void>;
  onCancel: () => void;
}) {
  const [f, setF] = useState({ storeName, link });
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="manual-update"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!f.storeName.trim()) return toast('Escribe el nombre de la tienda', 'err');
        setBusy(true);
        try {
          await onSave({ storeName: f.storeName.trim(), link: f.link.trim() });
        } finally {
          setBusy(false);
        }
      }}
    >
      <label className="field">
        <span className="label">Nombre de la tienda</span>
        <input className="input" value={f.storeName} maxLength={80} onChange={(e) => setF({ ...f, storeName: e.target.value })} />
      </label>
      <label className="field">
        <span className="label">Dónde la encontraste</span>
        <input
          className="input"
          placeholder="Número de WhatsApp, @usuario o enlace del post"
          value={f.link}
          onChange={(e) => setF({ ...f, link: e.target.value })}
        />
      </label>
      <div className="row">
        <button className="btn btn-primary sm" disabled={busy}>
          {busy ? <Spinner label="Guardando…" /> : 'Guardar'}
        </button>
        <button type="button" className="btn btn-ghost sm" onClick={onCancel} disabled={busy}>
          Cancelar
        </button>
      </div>
    </form>
  );
}
