import { useEffect, useMemo, useRef, useState } from 'react';
import type { Product } from '../../shared/types';
import { api, type Preview } from '../api';
import { Icon, ProductImage, Spinner, TimedProgress } from '../components/bits';
import { ManualStoreForm, type ManualStoreValues } from '../components/manual';
import { findUrl, money, navigate, toast, useAsync } from '../util';

type QuickAlert = { key: string; type: string; value?: number; label: string };

function quickAlerts(price: number | null | undefined): QuickAlert[] {
  const base: QuickAlert[] = [];
  if (price && price >= 150) {
    const steps = price >= 1500 ? [100, 200, 300] : price >= 600 ? [50, 100, 200] : [20, 50, 100];
    for (const s of steps) base.push({ key: `a${s}`, type: 'drop_amount', value: s, label: `Baje $${s}` });
  }
  base.push({ key: 'p10', type: 'drop_percent', value: 10, label: 'Baje 10%' });
  base.push({ key: 'low', type: 'new_low', label: 'Mínimo histórico' });
  return base;
}

export function AddProduct({
  initialUrl,
  intoProductId,
  manual: startManual = false,
}: {
  initialUrl?: string | null;
  intoProductId?: string | null;
  /** Start on "Sin sitio web" (a seller on WhatsApp / Instagram / Marketplace) */
  manual?: boolean;
}) {
  const [mode, setMode] = useState<'link' | 'manual'>(startManual ? 'manual' : 'link');
  const [url, setUrl] = useState(initialUrl ?? '');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [manualPrice, setManualPrice] = useState('');
  const [groupWith, setGroupWith] = useState<string>(intoProductId ?? '');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState('');
  const products = useAsync(() => api.products(), []);
  const inputRef = useRef<HTMLInputElement>(null);
  const autoRan = useRef(false);

  async function check(raw = url) {
    const u = findUrl(raw) ?? raw.trim();
    if (!u) return;
    setUrl(u);
    setChecking(true);
    setPreview(null);
    try {
      const r = await api.preview(u);
      setPreview(r);
      setName(r.title ?? '');
      const qa = quickAlerts(r.price);
      // Sensible default: the middle "$" step + historic low.
      const drops = qa.filter((a) => a.type === 'drop_amount');
      setSelected(new Set([drops[1]?.key ?? drops[0]?.key ?? 'p10', 'low']));
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setChecking(false);
    }
  }

  useEffect(() => {
    if (mode === 'manual') return;
    if (initialUrl && !autoRan.current) {
      autoRan.current = true;
      check(initialUrl);
    } else inputRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Suggest grouping with a product that shares words in the name (e.g. same model number).
  const suggestions = useMemo(() => {
    if (!preview?.title || !products.data) return [];
    const tokens = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
    const t = tokens(preview.title);
    const models = [...t].filter((w) => /\d/.test(w) && /[a-z]/.test(w));
    return products.data
      .map((p) => {
        const pt = tokens(p.name + ' ' + p.listings.map((l) => l.title ?? '').join(' '));
        const model = models.some((m) => pt.has(m));
        const overlap = [...t].filter((w) => pt.has(w)).length;
        return { p, score: (model ? 10 : 0) + overlap };
      })
      .filter((x) => x.score >= 4 && !x.p.listings.some((l) => l.url === preview.url))
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map((x) => x.p);
  }, [preview, products.data]);

  const qa = quickAlerts(preview?.price);

  async function save() {
    if (!preview) return;
    setSaving(true);
    try {
      const alerts = qa.filter((a) => selected.has(a.key)).map(({ type, value }) => ({ type, value }));
      if (target && Number(target) > 0) alerts.push({ type: 'target', value: Number(target) });
      const p: Product = await api.createProduct({
        url: preview.url,
        name: groupWith ? undefined : name || preview.title,
        productId: groupWith || undefined,
        preview: preview.ok ? preview : undefined,
        alerts: groupWith ? [] : alerts,
        manualPrice: !preview.ok && manualPrice ? Number(manualPrice) : undefined,
      });
      if (groupWith && alerts.length) for (const a of alerts) await api.addAlert(p.id, a).catch(() => {});
      toast(groupWith ? 'Tienda agregada al producto' : 'Producto agregado. Buscando historial…');
      navigate(`/p/${p.id}`, { replace: true });
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setSaving(false);
    }
  }

  /** A store without a website: only the confirmed fields go to the server (the photo stays on the device). */
  async function saveManual(v: ManualStoreValues) {
    setSaving(true);
    try {
      const p: Product = await api.createProduct({
        productId: intoProductId || undefined,
        name: intoProductId ? undefined : v.name,
        manual: { storeName: v.storeName, link: v.link, price: v.price, regularPrice: v.regularPrice, validUntil: v.validUntil, title: v.title },
      });
      toast(intoProductId ? `${v.storeName} agregada al producto` : 'Producto agregado. Buscando el mismo modelo en otras tiendas…');
      navigate(`/p/${p.id}`, { replace: true });
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setSaving(false);
    }
  }

  async function pasteFromClipboard() {
    try {
      const t = await navigator.clipboard.readText();
      const u = findUrl(t);
      if (u) {
        setUrl(u);
        check(u);
      } else toast('No hay un enlace en el portapapeles', 'err');
    } catch {
      inputRef.current?.focus();
      toast('Mantén presionado el campo y elige "Pegar"', 'err');
    }
  }

  const intoProduct = products.data?.find((p) => p.id === intoProductId);

  return (
    <div className="page narrow">
      <header className="page-head">
        <button className="icon-btn" onClick={() => (history.length > 1 ? history.back() : navigate('/'))} aria-label="Volver">
          {Icon.back}
        </button>
        <h1>{intoProduct ? 'Agregar otra tienda' : 'Agregar producto'}</h1>
      </header>
      {intoProduct && <p className="sub">Para comparar «{intoProduct.name}» en otra tienda.</p>}

      <div className="seg mode-switch" role="tablist" aria-label="Tipo de tienda">
        <button type="button" role="tab" aria-selected={mode === 'link'} className={mode === 'link' ? 'on' : ''} onClick={() => setMode('link')}>
          Tienda en línea
        </button>
        <button type="button" role="tab" aria-selected={mode === 'manual'} className={mode === 'manual' ? 'on' : ''} onClick={() => setMode('manual')}>
          Sin sitio web
        </button>
      </div>

      {mode === 'manual' && <ManualStoreForm askName={!intoProductId} saving={saving} onSave={saveManual} />}

      {mode === 'link' && (
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          check();
        }}
      >
        <label className="label" htmlFor="url">
          Enlace del producto
        </label>
        <div className="input-row">
          <input
            ref={inputRef}
            id="url"
            className="input"
            type="url"
            inputMode="url"
            placeholder="https://sv.siman.com/…"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onPaste={(e) => {
              const u = findUrl(e.clipboardData.getData('text'));
              if (u) {
                e.preventDefault();
                setUrl(u);
                check(u);
              }
            }}
            autoComplete="off"
          />
          <button type="button" className="btn btn-ghost" onClick={pasteFromClipboard} title="Pegar">
            {Icon.paste}
            <span className="hide-mobile">Pegar</span>
          </button>
        </div>
        <button className="btn btn-primary block" disabled={checking || !url.trim()}>
          {checking ? <Spinner label="Leyendo la página…" /> : 'Buscar precio'}
        </button>
        <TimedProgress
          active={checking}
          expectedMs={7000}
          stages={['Conectando con la tienda…', 'Descargando la página…', 'Buscando el precio y el precio «antes»…', 'Revisando disponibilidad…']}
        />
        <p className="hint">Tip: en Android puedes usar «Compartir → PrecioReal» desde el navegador o la app de la tienda.</p>
      </form>
      )}

      {mode === 'link' && preview && (
        <div className="card preview">
          {preview.existingProductId && (
            <div className="callout">
              Ya rastreas este enlace.{' '}
              <button className="link" onClick={() => navigate(`/p/${preview.existingProductId}`)}>
                Ver producto
              </button>
            </div>
          )}
          <div className="preview-head">
            <ProductImage src={preview.image} alt="" size={84} />
            <div>
              <div className="store-line">{preview.storeName}</div>
              <div className="preview-title">{preview.title ?? 'Sin título'}</div>
              {preview.ok ? (
                <div className="preview-price">
                  <b>{money(preview.price)}</b>
                  {preview.regularPrice && <s>{money(preview.regularPrice)}</s>}
                  {preview.inStock === false && <span className="chip chip-warn chip-sm">Agotado</span>}
                </div>
              ) : (
                <div className="callout callout-bad">No pude leer el precio: {preview.error}</div>
              )}
            </div>
          </div>

          {!preview.ok && (
            <div className="field">
              <label className="label">Precio actual (manual, opcional)</label>
              <input className="input" inputMode="decimal" placeholder="Ej. 2399" value={manualPrice} onChange={(e) => setManualPrice(e.target.value)} />
              <p className="hint">Lo guardamos igual y volveremos a intentar leerlo automáticamente cada día.</p>
            </div>
          )}

          {!intoProductId && suggestions.length > 0 && (
            <div className="field">
              <label className="label">¿Es el mismo producto que uno que ya rastreas?</label>
              <div className="radio-list">
                <label className="radio">
                  <input type="radio" name="g" checked={!groupWith} onChange={() => setGroupWith('')} />
                  <span>No, es un producto nuevo</span>
                </label>
                {suggestions.map((s) => (
                  <label key={s.id} className="radio">
                    <input type="radio" name="g" checked={groupWith === s.id} onChange={() => setGroupWith(s.id)} />
                    <span>
                      Sí, compararlo con <b>{s.name}</b> ({s.listings.map((l) => l.storeName).join(', ')})
                    </span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {!groupWith && (
            <div className="field">
              <label className="label" htmlFor="pname">
                Nombre
              </label>
              <input id="pname" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ej. TV TCL 98 pulgadas" />
            </div>
          )}

          <div className="field">
            <label className="label">Avísame cuando…</label>
            <div className="chips">
              {qa.map((a) => (
                <button
                  type="button"
                  key={a.key}
                  className={`tog ${selected.has(a.key) ? 'on' : ''}`}
                  aria-pressed={selected.has(a.key)}
                  onClick={() =>
                    setSelected((s) => {
                      const n = new Set(s);
                      n.has(a.key) ? n.delete(a.key) : n.add(a.key);
                      return n;
                    })
                  }
                >
                  {a.label}
                </button>
              ))}
            </div>
            <div className="input-row">
              <span className="prefix">Precio objetivo $</span>
              <input className="input" inputMode="decimal" placeholder="opcional" value={target} onChange={(e) => setTarget(e.target.value)} />
            </div>
          </div>

          <button className="btn btn-primary block" onClick={save} disabled={saving || (!preview.ok && !name && !groupWith)}>
            {saving ? <Spinner label="Guardando…" /> : groupWith ? 'Agregar tienda al producto' : 'Rastrear producto'}
          </button>
          <TimedProgress active={saving} expectedMs={3000} stages={['Guardando producto…', 'Creando alertas…', 'Preparando búsqueda de historial y otras tiendas…']} />
          {!saving && (
            <p className="hint">
              Al guardar buscaremos precios pasados en Internet Archive y el mismo modelo en otras tiendas de El Salvador y EE.UU.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
