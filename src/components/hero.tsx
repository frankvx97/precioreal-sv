import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { modelPhotos, storePhotos } from '../../shared/photos';
import type { HeroFit } from '../../shared/types';
import type { ProductDetail as Detail } from '../api';
import { analyzePhoto, autoFit, cachedLook, photoTone, type PhotoLook } from '../photo';
import { Icon, Segmented, Spinner } from './bits';

type FitChoice = HeroFit | 'auto';
const FITS: { key: FitChoice; label: string }[] = [
  { key: 'auto', label: 'Automático' },
  { key: 'cover', label: 'Llenar' },
  { key: 'contain', label: 'Ajustar' },
];

/**
 * Full-bleed photo at the top of the product page. It fills the header, or is shown whole on its own background
 * colour when cropping would look bad (a packshot on white, a very wide photo). The person can override both the
 * photo and the fit from "Editar foto". Reports whether the photo is light behind the top buttons.
 */
export function HeroPhoto({
  detail,
  onPick,
  onFit,
  onSearch,
  onTone,
}: {
  detail: Detail;
  onPick: (url: string | null) => Promise<void>;
  onFit: (fit: HeroFit | null) => Promise<void>;
  /** Starts the other-stores search, which also finds photos of the same model */
  onSearch: () => Promise<void>;
  onTone: (tone: 'light' | 'dark') => void;
}) {
  const p = detail.product;
  const own = storePhotos(p);
  const current = p.heroImage ?? p.image;
  const [failed, setFailed] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const src = current && current !== failed ? current : own.find((u) => u !== failed);

  const boxRef = useRef<HTMLDivElement>(null);
  const [ratio, setRatio] = useState(0.7);
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => el.offsetHeight && setRatio(el.offsetWidth / el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Size from the <img> right away; colours when the analysis arrives (cached per photo after the first time).
  const [look, setLook] = useState<PhotoLook | null>(() => (src ? (cachedLook(src) ?? null) : null));
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    setSize(null);
    if (!src) return setLook(null);
    let live = true;
    setLook(cachedLook(src) ?? null);
    analyzePhoto(p.id, src).then((l) => live && l && setLook(l));
    return () => {
      live = false;
    };
  }, [p.id, src]);

  const measured = look ?? (size ? { ...size, solid: false } : null);
  const fit = p.heroFit ?? autoFit(measured, ratio);
  const tone = src ? photoTone(look, fit) : 'dark';
  useEffect(() => onTone(tone), [tone, onTone]);

  const solidBg = fit === 'contain' && look?.solid ? look.bg : undefined;
  const cls = ['detail-hero', src ? `fit-${fit}` : 'empty', solidBg ? 'solid' : '', tone === 'light' ? 'tone-light' : ''].filter(Boolean).join(' ');

  return (
    <>
      <div className={cls} ref={boxRef} style={solidBg ? { background: solidBg } : undefined}>
        {src && fit === 'contain' && !solidBg && <img className="detail-hbackdrop" src={src} alt="" aria-hidden referrerPolicy="no-referrer" />}
        {src ? (
          <img
            key={src}
            className="detail-himg"
            src={src}
            alt={p.name}
            decoding="async"
            referrerPolicy="no-referrer"
            onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            onError={() => setFailed(src)}
          />
        ) : (
          <span className="detail-noimg" aria-hidden>
            {Icon.box}
          </span>
        )}
        <button type="button" className="photo-btn glass-btn" aria-haspopup="dialog" onClick={() => setOpen(true)}>
          {Icon.photos}
          <span>Editar foto</span>
        </button>
      </div>
      {open && (
        <PhotoSheet
          detail={detail}
          src={src}
          fitChoice={p.heroFit ?? 'auto'}
          autoLabel={autoFit(measured, ratio) === 'contain' ? 'ajustada' : 'llenando el encabezado'}
          onClose={() => setOpen(false)}
          onPick={onPick}
          onFit={onFit}
          onSearch={onSearch}
        />
      )}
    </>
  );
}

function PhotoSheet({
  detail,
  src,
  fitChoice,
  autoLabel,
  onClose,
  onPick,
  onFit,
  onSearch,
}: {
  detail: Detail;
  src: string | undefined;
  fitChoice: FitChoice;
  autoLabel: string;
  onClose: () => void;
  onPick: (url: string | null) => Promise<void>;
  onFit: (fit: HeroFit | null) => Promise<void>;
  onSearch: () => Promise<void>;
}) {
  const p = detail.product;
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  const own = storePhotos(p);
  const others = modelPhotos(p, detail.scan);
  const marketStep = detail.job?.status === 'running' ? detail.job.steps.find((s) => s.key === 'market') : undefined;
  const searching = busy || (marketStep && (marketStep.status === 'running' || marketStep.status === 'pending'));

  const thumbs = (list: string[], label: string) => (
    <div className="photo-grid" role="group" aria-label={label}>
      {list.map((u, i) => (
        <button
          key={u}
          type="button"
          className={u === src ? 'on' : ''}
          aria-pressed={u === src}
          onClick={() => u !== src && onPick(u === p.image ? null : u)}
        >
          <img src={u} alt={`${label}: foto ${i + 1}`} loading="lazy" decoding="async" referrerPolicy="no-referrer" />
        </button>
      ))}
    </div>
  );

  return (
    <dialog
      ref={ref}
      className="sheet"
      aria-labelledby="photo-sheet-title"
      onClose={onClose}
      // Tap outside the panel (on the backdrop) closes it.
      onClick={(e) => e.target === e.currentTarget && e.currentTarget.close()}
    >
      <div className="sheet-body">
        <i className="grabber" aria-hidden />
        <div className="sheet-head">
          <h2 id="photo-sheet-title">Foto del encabezado</h2>
          <button type="button" className="icon-btn sm" aria-label="Cerrar" onClick={() => ref.current?.close()}>
            {Icon.close}
          </button>
        </div>

        <h3 className="subhead">Cómo se ve</h3>
        <Segmented label="Cómo se ve la foto" options={FITS} value={fitChoice} onChange={(k) => onFit(k === 'auto' ? null : k)} />
        <p className="hint">
          {fitChoice === 'auto'
            ? `Ahora se ve ${autoLabel}: las fotos con fondo liso se muestran completas y las demás llenan el encabezado.`
            : fitChoice === 'cover'
              ? 'Llena todo el encabezado; los bordes de la foto pueden quedar recortados.'
              : 'Muestra la foto completa, sobre su propio color de fondo.'}
        </p>

        {own.length > 0 && (
          <>
            <h3 className="subhead">De {p.listings.length > 1 ? 'tus tiendas' : (p.listings[0]?.storeName ?? 'la tienda')}</h3>
            {thumbs(own, 'Fotos de la tienda')}
          </>
        )}

        <h3 className="subhead">Mismo modelo en otras tiendas</h3>
        {others.length > 0 && thumbs(others, 'Fotos de otras tiendas')}
        {searching ? (
          <p className="hint">
            <Spinner label="Buscando el modelo en otras tiendas…" />
          </p>
        ) : !detail.scan ? (
          <div className="sheet-empty">
            <p className="hint">Buscamos el mismo modelo en otras tiendas; sus fotos a veces encajan mejor.</p>
            <button
              type="button"
              className="btn sm"
              disabled={detail.job?.status === 'running'}
              onClick={async () => {
                setBusy(true);
                try {
                  await onSearch();
                } finally {
                  setBusy(false);
                }
              }}
            >
              {Icon.search} Buscar fotos
            </button>
          </div>
        ) : (
          others.length === 0 && <p className="hint">No encontramos fotos del mismo modelo en otras tiendas.</p>
        )}
      </div>
    </dialog>
  );
}
