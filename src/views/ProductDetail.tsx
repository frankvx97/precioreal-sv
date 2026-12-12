import { useEffect, useMemo, useRef, useState } from 'react';
import { ALERT_TYPES, describeAlert } from '../../shared/alerts';
import { marketInsights, signalInsights } from '../../shared/insights';
import { contactLabel, isManual, isOfferExpired } from '../../shared/manual';
import { externalLinks } from '../../shared/model';
import type { AlertType, DiscoveryStep, Listing, MarketMatch, PricePoint, ProductJob } from '../../shared/types';
import { api, type ProductDetail as Detail } from '../api';
import { VERDICT_LABEL } from '../../shared/analysis';
import { Empty, Icon, PriceGauge, ProductImage, ProgressBar, Spinner, TimedProgress, VERDICT_TONE } from '../components/bits';
import { CheckLog, CheckResultCard, ScheduleEditor, nextCheckText, reportSummary } from '../components/checks';
import { ManualEditForm, ManualPriceForm } from '../components/manual';
import { PriceChart, STORE_COLORS } from '../components/PriceChart';
import { ago, fmtDay, money, navigate, pct, toast, useAsync } from '../util';

/**
 * Drives the product header: as the page scrolls, the photo shrinks and fades while the sheet below takes over,
 * and the top bar turns into a glass bar with the product name. Writes two CSS variables, no re-renders:
 * --st (scroll px, capped) and --p (0..1 progress).
 */
function useCollapsingHero() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const el = ref.current;
      if (!el) return;
      const y = Math.max(0, window.scrollY);
      const h = el.querySelector<HTMLElement>('.detail-hero')?.offsetHeight ?? 300;
      el.style.setProperty('--st', String(Math.min(y, h)));
      el.style.setProperty('--p', String(Math.min(1, y / (h * 0.75)).toFixed(3)));
      // iOS rubber band at the top: the photo stretches a little instead of leaving a gap.
      el.style.setProperty('--pull', String(Math.max(0, -window.scrollY)));
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(frame);
    };
  }, []);
  return ref;
}

export function ProductDetail({ id }: { id: string }) {
  const { data, setData, error, loading, reload } = useAsync(() => api.product(id), [id], `product:${id}`);
  const rootRef = useCollapsingHero();
  const [refreshing, setRefreshing] = useState<false | 'all' | string>(false);
  /** Show the result card after a re-check started from this screen */
  const [showResult, setShowResult] = useState(false);
  const jobRunning = data?.job?.status === 'running';

  // While a discovery job runs in the background, poll its progress; reload everything when it ends.
  useEffect(() => {
    if (!jobRunning) return;
    let stop = false;
    const t = setInterval(async () => {
      try {
        const { job } = await api.job(id);
        if (stop) return;
        if (job?.status === 'running') setData((d) => (d ? { ...d, job } : d));
        else {
          clearInterval(t);
          setData(await api.product(id));
        }
      } catch {
        /* keep polling */
      }
    }, 2000);
    return () => {
      stop = true;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobRunning, id]);

  if (loading && !data) return <div className="page"><Spinner label="Cargando…" /></div>;
  if (error || !data)
    return (
      <div className="page">
        <Empty title="No encontrado" action={<button className="btn" onClick={() => navigate('/')}>Volver</button>}>
          {error}
        </Empty>
      </div>
    );

  const { product: p, assessment: a } = data;
  const bestListing = p.listings.find((l) => l.id === p.summary?.bestListingId) ?? p.listings[0];
  // Stores without a website have no page to re-open: "Refrescar" only applies to the others.
  const canRefresh = p.listings.some((l) => !isManual(l));
  const delta = p.summary?.bestPrice != null && p.summary.previousPrice != null ? p.summary.bestPrice - p.summary.previousPrice : null;
  const insights = [
    ...p.listings.flatMap((l) => signalInsights(l.signals, l.regularPrice != null, l.storeName)),
    ...marketInsights(data.scan, p.summary?.bestPrice ?? null, a.claimedRegular),
  ];

  /** Opens the store link(s) again and compares with the saved price. */
  async function refresh(listingId?: string) {
    setRefreshing(listingId ?? 'all');
    try {
      const d = await api.refresh(id, listingId ? [listingId] : undefined);
      setData(d);
      setShowResult(true);
      if (d.product.lastCheck) toast(reportSummary(d.product.lastCheck).text);
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setRefreshing(false);
    }
  }

  const stats = a.statsAll;
  const back = () => (history.state?.i > 0 ? history.back() : navigate('/'));

  return (
    <div className="page detail" ref={rootRef}>
      <header className="detail-bar">
        <div className="detail-bar-blur" aria-hidden>
          <i />
          <i />
          <i />
          <i />
          <i />
        </div>
        <button className="icon-btn glass-btn" onClick={back} aria-label="Volver">
          {Icon.back}
        </button>
        <div className="detail-bar-title" aria-hidden>
          {p.name}
        </div>
        {canRefresh ? (
          <button className="icon-btn glass-btn" onClick={() => refresh()} disabled={!!refreshing} aria-label="Refrescar precio" title="Refrescar precio">
            {refreshing ? <span className="spinner" /> : Icon.refresh}
          </button>
        ) : (
          <span className="detail-bar-spacer" aria-hidden />
        )}
      </header>

      <HeroPhoto
        product={p}
        onPick={async (heroImage) => {
          const prev = p;
          setData({ ...data, product: { ...p, heroImage: heroImage ?? undefined } });
          try {
            setData({ ...data, product: await api.updateProduct(id, { heroImage }) });
          } catch (e) {
            setData({ ...data, product: prev });
            toast((e as Error).message, 'err');
          }
        }}
      />

      <div className="detail-sheet">
        <i className="grabber" aria-hidden />
        <div className="detail-head">
          <EditableName name={p.name} onSave={async (name) => setData({ ...data, product: await api.updateProduct(id, { name }) })} />
          <p className="store-line">
            {p.summary?.bestStoreName && p.listings.length > 1
              ? `${p.summary.bestStoreName} · mejor precio de ${p.listings.length} tiendas`
              : (p.summary?.bestStoreName ?? bestListing?.storeName)}
          </p>
          <p className="hero-price">
            {money(p.summary?.bestPrice ?? null)}
            {a.claimedRegular && (
              <s>
                <span className="sr-only">Antes, según la tienda: </span>
                {money(a.claimedRegular)}
              </s>
            )}
          </p>
          {delta != null && Math.abs(delta) >= 0.01 && (
            <p className={`delta ${delta < 0 ? 'down' : 'up'}`}>
              {delta < 0 ? 'Bajó' : 'Subió'} {money(Math.abs(delta))}
              {p.summary?.changedAt && <span className="delta-when"> · {fmtDay(p.summary.changedAt)}</span>}
            </p>
          )}
        </div>

        <section className={`card verdict tone-${VERDICT_TONE[a.verdict]}`} aria-labelledby="verdict-title">
          <PriceGauge price={p.summary?.bestPrice} min={stats.min} max={stats.max} typical={a.stats90.median} verdict={a.verdict} labels="none" />
          {stats.min != null && stats.max != null && stats.max - stats.min >= 0.01 && (
            <div className="gauge-legend">
              <span>
                mín <b>{money(stats.min)}</b>
              </span>
              {a.stats90.median != null && (
                <span>
                  típico <b>{money(a.stats90.median)}</b>
                </span>
              )}
              <span>
                máx <b>{money(stats.max)}</b>
              </span>
            </div>
          )}
          <h2 className="verdict-title" id="verdict-title">
            <i className="chip-dot" aria-hidden />
            {VERDICT_LABEL[a.verdict]}
          </h2>
          <p className="verdict-text">{a.text}</p>
          {(a.claimedDiscountPct != null || a.realDiscountPct != null) && (
            <div className="compare">
              {a.claimedDiscountPct != null && (
                <div>
                  <span>Descuento que anuncia la tienda</span>
                  <b>-{pct(a.claimedDiscountPct)}</b>
                </div>
              )}
              {a.realDiscountPct != null && a.historyDays >= 14 && (
                <div>
                  <span>Contra el típico de 90 días</span>
                  <b className={a.realDiscountPct > 0.01 ? 'good' : a.realDiscountPct < -0.01 ? 'bad' : ''}>
                    {a.realDiscountPct > 0 ? '-' : '+'}
                    {pct(Math.abs(a.realDiscountPct))}
                  </b>
                </div>
              )}
            </div>
          )}
          {insights.length > 0 && (
            <ul className="insights">
              {insights.map((x, i) => (
                <li key={i} className={x.tone}>
                  {x.text}
                </li>
              ))}
            </ul>
          )}
        </section>

        {(bestListing?.url || canRefresh) && (
          <div className="detail-actions">
            {bestListing?.url && (
              <a className="btn btn-primary" href={bestListing.url} target="_blank" rel="noreferrer">
                <span className="btn-label">
                  {isManual(bestListing) ? `Escribir a ${bestListing.storeName} (${contactLabel(bestListing.url)})` : `Ver en ${bestListing.storeName}`}
                </span>
                {Icon.ext}
              </a>
            )}
            {canRefresh && (
              <button className="btn" onClick={() => refresh()} disabled={!!refreshing}>
                {refreshing === 'all' ? <span className="spinner" /> : Icon.refresh}
                {refreshing === 'all' ? 'Revisando…' : 'Refrescar'}
              </button>
            )}
          </div>
        )}

        {refreshing && (
          <section className="card">
            <TimedProgress
              active={!!refreshing}
              expectedMs={6000 + 3000 * (refreshing === 'all' ? p.listings.filter((l) => !isManual(l)).length : 1)}
              stages={['Abriendo el enlace en la tienda…', 'Leyendo el precio…', 'Comparando con el precio guardado…']}
            />
          </section>
        )}
        {!refreshing && showResult && p.lastCheck && <CheckResultCard report={p.lastCheck} onClose={() => setShowResult(false)} />}
        {data.job && <JobPanel job={data.job} onRetry={async (steps) => setData(await api.discover(id, steps))} />}

      <section className="card">
        <h2>Historial</h2>
        <PriceChart
          series={data.series}
          perListing={data.perListing}
          listings={p.listings}
          histories={data.histories}
          median90={a.stats90.count >= 7 ? a.stats90.median : null}
          claimedRegular={a.claimedRegular}
        />
        <dl className="stats">
          <Stat label="Mínimo registrado" value={money(a.statsAll.min)} sub={a.statsAll.minDay ? fmtDay(a.statsAll.minDay, true) : undefined} />
          <Stat label="Máximo registrado" value={money(a.statsAll.max)} />
          <Stat label="Típico 90 días" value={money(a.stats90.median)} />
          <Stat label="Promedio 1 año" value={money(a.stats365.avg != null ? Math.round(a.stats365.avg) : null)} />
        </dl>
        <p className="hint">
          {a.historyDays} día{a.historyDays === 1 ? '' : 's'} de historial
          {p.listings.some((l) => (l.backfill?.found ?? 0) > 0) && ' · incluye precios importados de Internet Archive'}
        </p>
      </section>

      <Listings detail={data} onChange={setData} reload={reload} refreshing={refreshing} onRefresh={refresh} />
      <Automation detail={data} onChange={setData} />
      <Market detail={data} onChange={setData} />
      <Alerts detail={data} onChange={(product) => setData({ ...data, product })} />
      <HistoryTable detail={data} onChange={setData} />
      <Notes detail={data} onChange={(product) => setData({ ...data, product })} />

      <section className="danger-zone">
        <button
          className="btn btn-ghost"
          onClick={async () => {
            const product = await api.updateProduct(id, { archived: !p.archived });
            setData({ ...data, product });
            toast(product.archived ? 'Archivado: ya no se revisará' : 'Reactivado');
          }}
        >
          {p.archived ? 'Reactivar seguimiento' : 'Archivar (dejar de revisar)'}
        </button>
        <button
          className="btn btn-danger"
          onClick={async () => {
            if (!confirm(`¿Eliminar «${p.name}» y todo su historial?`)) return;
            await api.deleteProduct(id);
            toast('Producto eliminado');
            navigate('/', { replace: true });
          }}
        >
          {Icon.trash} Eliminar
        </button>
      </section>
      </div>
    </div>
  );
}

const STEP_ICON: Record<string, string> = { done: '✓', error: '!', pending: '·', skipped: '–' };

/** Overall progress: each step weighs the same; a running step counts its done/total (or half if unknown). */
function jobProgress(job: ProductJob): number {
  const parts = job.steps.map((s) => {
    if (s.status === 'done' || s.status === 'error' || s.status === 'skipped') return 1;
    if (s.status === 'running') return s.total ? 0.1 + 0.9 * Math.min(1, (s.done ?? 0) / s.total) : 0.3;
    return 0;
  });
  return parts.reduce((a, b) => a + b, 0) / Math.max(1, parts.length);
}

function JobPanel({ job, onRetry }: { job: ProductJob; onRetry: (steps: DiscoveryStep[]) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const failed = job.steps.filter((s) => s.status === 'error');
  if (job.status !== 'running' && !failed.length) return null;
  const current = job.steps.find((s) => s.status === 'running');
  return (
    <section className="card job" aria-live="polite">
      <ProgressBar
        value={job.status === 'running' ? jobProgress(job) : 1}
        tone={job.status === 'running' ? 'accent' : 'bad'}
        label={job.status === 'running' ? (current?.label ?? 'Preparando…') + '…' : 'Algunas búsquedas fallaron'}
        detail={job.status === 'running' ? 'Puedes salir de esta página; seguirá trabajando en segundo plano.' : undefined}
      />
      <ul className="job-steps">
        {job.steps.map((s) => (
          <li key={s.key} className={`job-step ${s.status}`}>
            <span className="ico">{s.status === 'running' ? <span className="spinner" /> : STEP_ICON[s.status]}</span>
            <span>
              {s.label}
              {s.status === 'running' && s.total ? ` (${s.done ?? 0}/${s.total})` : ''}
              {(s.detail || s.error) && <small>{s.error ?? s.detail}</small>}
            </span>
          </li>
        ))}
      </ul>
      {job.status !== 'running' && (
        <button
          className="btn btn-ghost sm"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onRetry(failed.map((s) => s.key));
            } catch (e) {
              toast((e as Error).message, 'err');
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? <Spinner label="Reintentando…" /> : 'Reintentar lo que falló'}
        </button>
      )}
    </section>
  );
}

function MatchRow({ m, refPrice, onTrack }: { m: MarketMatch; refPrice: number | null; onTrack?: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const diff = m.price != null && refPrice != null ? m.price - refPrice : null;
  return (
    <li className="match">
      <ProductImage src={m.image} alt={m.title} size={48} />
      <div>
        <div className="match-store">
          {m.storeName}
          {m.score < 0.75 && ' · posible coincidencia'}
          {m.inStock === false && ' · agotado'}
        </div>
        <div className="match-title">{m.title}</div>
      </div>
      <div className="match-price">
        {m.regularPrice && m.price != null && m.regularPrice > m.price && <s className="hint">{money(m.regularPrice)}</s>}
        <b>{money(m.price)}</b>
        {diff != null && Math.abs(diff) >= 1 && (
          <small className={diff < 0 ? 'good' : 'bad'}>
            {diff < 0 ? '−' : '+'}
            {money(Math.abs(diff))}
          </small>
        )}
      </div>
      <div className="match-actions">
        <a className="link" href={m.url} target="_blank" rel="noreferrer">
          Abrir {Icon.ext}
        </a>
        {onTrack && (
          <button
            className="link"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onTrack();
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? 'Agregando…' : '+ Seguir también esta tienda'}
          </button>
        )}
      </div>
    </li>
  );
}

function Market({ detail, onChange }: { detail: Detail; onChange: (d: Detail) => void }) {
  const p = detail.product;
  const scan = detail.scan;
  const step = detail.job?.status === 'running' ? detail.job.steps.find((s) => s.key === 'market') : undefined;
  const searching = step && (step.status === 'running' || step.status === 'pending');
  const best = p.summary?.bestPrice ?? null;
  const links = externalLinks(p.listings[0]?.title ?? p.name, scan?.query.model);
  const [busy, setBusy] = useState(false);
  return (
    <section className="card">
      <div className="section-head">
        <h2>En otras tiendas</h2>
        <button
          className="btn btn-ghost sm"
          disabled={busy || detail.job?.status === 'running'}
          onClick={async () => {
            setBusy(true);
            try {
              onChange(await api.discover(p.id, ['market']));
            } catch (e) {
              toast((e as Error).message, 'err');
            } finally {
              setBusy(false);
            }
          }}
        >
          {scan ? 'Buscar de nuevo' : 'Buscar'}
        </button>
      </div>
      {searching && (
        <ProgressBar
          value={step!.total ? (step!.done ?? 0) / step!.total : null}
          label={step!.status === 'pending' ? 'En cola…' : `Buscando ${scan?.query.model ?? 'el modelo'}…`}
          detail={step!.detail}
        />
      )}
      {!searching && !scan && <p className="hint">Aún no se ha buscado este producto en otras tiendas.</p>}
      {scan && !searching && (
        <>
          <p className="hint">
            Buscado por {scan.query.model ? `modelo «${scan.query.model.toUpperCase()}»` : `nombre`} · {ago(scan.scannedAt)}
          </p>
          <h3 className="subhead">El Salvador</h3>
          {scan.sv.length ? (
            <ul className="matches">
              {scan.sv.map((m) => (
                <MatchRow
                  key={m.url}
                  m={m}
                  refPrice={best}
                  onTrack={async () => {
                    await api.createProduct({ productId: p.id, url: m.url });
                    onChange(await api.product(p.id));
                    toast(`Agregado: ${m.storeName}`);
                  }}
                />
              ))}
            </ul>
          ) : (
            <p className="hint">No lo encontramos en otras tiendas salvadoreñas.</p>
          )}
          <h3 className="subhead">Estados Unidos (referencia)</h3>
          {scan.us.length ? (
            <>
              <ul className="matches">
                {scan.us.map((m) => (
                  <MatchRow key={m.url} m={m} refPrice={best} />
                ))}
              </ul>
              <p className="hint">Precios de EE.UU. sin impuestos ni costos de importación; el modelo puede variar por región.</p>
            </>
          ) : (
            <p className="hint">Sin resultados automáticos en tiendas de EE.UU.</p>
          )}
          {scan.errors.length > 0 && (
            <p className="hint">No se pudo consultar: {scan.errors.map((e) => e.store).join(', ')}.</p>
          )}
        </>
      )}
      <h3 className="subhead">Buscar manualmente</h3>
      <div className="ext-links">
        {links.map((l) => (
          <a key={l.url} className="btn btn-ghost sm" href={l.url} target="_blank" rel="noreferrer" title={l.group === 'sv' ? 'Comparador salvadoreño con historial' : 'Tienda de EE.UU.'}>
            {l.name} {Icon.ext}
          </a>
        ))}
      </div>
    </section>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="stat">
      <dt>
        {label}
        {sub && <small> · {sub}</small>}
      </dt>
      <dd>{value}</dd>
    </div>
  );
}

/** Every distinct photo the stores list for this product, the list thumbnail first. */
function productPhotos(p: Detail['product']): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const u of [p.image, ...p.listings.flatMap((l) => l.images ?? [l.image])]) {
    if (!u) continue;
    const key = u.replace(/[?#].*$/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(u);
  }
  return out;
}

/**
 * Full-bleed photo at the top of the product page: one photo, the store's first by default. When the stores list
 * more than one, "Cambiar foto" opens a strip to pick another (the list keeps the store's main photo).
 */
function HeroPhoto({ product: p, onPick }: { product: Detail['product']; onPick: (url: string | null) => Promise<void> }) {
  const photos = productPhotos(p);
  const current = p.heroImage ?? p.image;
  const [failed, setFailed] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const src = current && current !== failed ? current : photos.find((u) => u !== failed);
  return (
    <>
      <div className={`detail-hero${src ? '' : ' empty'}`}>
        {src ? (
          <img key={src} className="detail-himg" src={src} alt={p.name} decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(src)} />
        ) : (
          <span className="detail-noimg" aria-hidden>
            {Icon.box}
          </span>
        )}
        {photos.length > 1 && !open && (
          <button type="button" className="photo-btn glass-btn" aria-expanded={false} onClick={() => setOpen(true)}>
            {Icon.photos}
            <span>Cambiar foto</span>
          </button>
        )}
        {open && (
          <div className="photo-picker" role="group" aria-label="Elige la foto del encabezado" onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}>
            {photos.map((u, i) => (
              <button
                key={u}
                type="button"
                className={u === src ? 'on' : ''}
                aria-pressed={u === src}
                autoFocus={u === src}
                onClick={async () => {
                  setOpen(false);
                  if (u !== src) await onPick(u === p.image ? null : u);
                }}
              >
                <img src={u} alt={`Foto ${i + 1} de ${photos.length}`} loading="lazy" decoding="async" referrerPolicy="no-referrer" />
              </button>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

function EditableName({ name, onSave }: { name: string; onSave: (n: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState(name);
  if (!editing)
    return (
      <h1 className="title-edit">
        <button type="button" className="title-btn" onClick={() => { setV(name); setEditing(true); }} title="Toca para editar">
          {name}
          <span className="sr-only"> (editar nombre)</span>
        </button>
      </h1>
    );
  return (
    <form
      className="title-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (v.trim() && v !== name) await onSave(v.trim());
        setEditing(false);
      }}
    >
      <input className="input" aria-label="Nombre del producto" value={v} onChange={(e) => setV(e.target.value)} autoFocus onBlur={(e) => e.currentTarget.form?.requestSubmit()} />
    </form>
  );
}

const BACKFILL_TEXT: Record<string, string> = {
  pending: 'Historial: en cola',
  running: 'Historial: importando…',
  done: 'Historial importado',
  empty: 'Sin capturas en Internet Archive',
  error: 'Error al buscar historial',
  skipped: 'Sin historial importado',
};

function Listings({
  detail,
  onChange,
  reload,
  refreshing,
  onRefresh,
}: {
  detail: Detail;
  onChange: (d: Detail) => void;
  reload: () => void;
  refreshing: false | string;
  onRefresh: (listingId: string) => void;
}) {
  const p = detail.product;
  const [busy, setBusy] = useState(false);
  return (
    <section className="card">
      <div className="section-head">
        <h2>Tiendas</h2>
        <div className="row tight">
          <button className="btn btn-ghost sm" onClick={() => navigate(`/agregar?into=${p.id}`)}>
            {Icon.plus} Otra tienda
          </button>
          <button
            className="btn btn-ghost sm"
            onClick={() => navigate(`/agregar?into=${p.id}&modo=sin-sitio`)}
            title="Un negocio que vende por WhatsApp, Instagram, Facebook o Marketplace"
          >
            {Icon.plus} Sin sitio web
          </button>
        </div>
      </div>
      <ul className="listings">
        {[...p.listings]
          .sort((a, b) => (a.currentPrice ?? Infinity) - (b.currentPrice ?? Infinity))
          .map((l) => (
            <ListingRow
              key={l.id}
              l={l}
              color={p.listings.length > 1 ? STORE_COLORS[p.listings.indexOf(l) % STORE_COLORS.length] : undefined}
              best={l.id === p.summary?.bestListingId && p.listings.length > 1}
              productId={p.id}
              onChange={onChange}
              checking={!isManual(l) && (refreshing === l.id || refreshing === 'all')}
              onCheck={p.listings.length > 1 && !refreshing && !isManual(l) ? () => onRefresh(l.id) : undefined}
              onRemove={
                p.listings.length > 1
                  ? async () => {
                      if (!confirm(`¿Quitar ${l.storeName} de este producto?`)) return;
                      await api.deleteListing(p.id, l.id);
                      reload();
                    }
                  : undefined
              }
            />
          ))}
      </ul>
      {detail.job?.status !== 'running' && (
        <button
          className="btn btn-ghost sm"
          disabled={busy}
          title="Vuelve a consultar Internet Archive (por enlace, SKU y modelo) para todas las tiendas"
          onClick={async () => {
            setBusy(true);
            try {
              onChange(await api.backfill(p.id));
            } catch (e) {
              toast((e as Error).message, 'err');
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? <Spinner label="Iniciando búsqueda…" /> : 'Volver a buscar precios pasados'}
        </button>
      )}
    </section>
  );
}

function ListingRow({
  l,
  color,
  best,
  productId,
  onChange,
  checking,
  onCheck,
  onRemove,
}: {
  l: Listing;
  color?: string;
  best: boolean;
  productId: string;
  onChange: (d: Detail) => void;
  checking: boolean;
  onCheck?: () => void;
  onRemove?: () => void;
}) {
  if (isManual(l)) return <ManualListingRow l={l} color={color} best={best} productId={productId} onChange={onChange} onRemove={onRemove} />;
  return (
    <li className="listing">
      <div className="listing-top">
        <span className="listing-store">
          {color && <i className="dot" style={{ background: color }} />}
          {l.storeName}
          {best && <span className="chip chip-good chip-sm">Más barato</span>}
        </span>
        <span className="listing-price">
          {l.regularPrice && <s>{money(l.regularPrice)}</s>} <b>{money(l.currentPrice)}</b>
        </span>
      </div>
      <div className="listing-meta">
        {l.inStock === false && <span className="chip chip-warn chip-sm">Agotado</span>}
        <span>{checking ? 'Revisando…' : `Revisado ${ago(l.lastCheckedAt)}`}</span>
        <span>· {BACKFILL_TEXT[l.backfill?.status] ?? ''}{l.backfill?.found ? ` (${l.backfill.found} precios)` : ''}</span>
      </div>
      {l.lastError && <div className="callout callout-bad sm">Última revisión falló: {l.lastError}</div>}
      <div className="listing-actions">
        <a href={l.url} target="_blank" rel="noreferrer" className="link">
          Abrir en la tienda {Icon.ext}
        </a>
        {onCheck && (
          <button className="link" onClick={onCheck}>
            Revisar solo esta tienda
          </button>
        )}
        {onRemove && (
          <button className="link danger" onClick={onRemove}>
            Quitar
          </button>
        )}
      </div>
    </li>
  );
}

/** A store without a website: its price only changes when the person records a new one (typed or from a photo). */
function ManualListingRow({
  l,
  color,
  best,
  productId,
  onChange,
  onRemove,
}: {
  l: Listing;
  color?: string;
  best: boolean;
  productId: string;
  onChange: (d: Detail) => void;
  onRemove?: () => void;
}) {
  const [open, setOpen] = useState<null | 'price' | 'edit'>(null);
  const expired = isOfferExpired(l);
  return (
    <li className="listing">
      <div className="listing-top">
        <span className="listing-store">
          {color && <i className="dot" style={{ background: color }} />}
          {l.storeName}
          <span className="chip chip-neutral chip-sm" title="Vende por redes o WhatsApp; el precio lo registras tú">
            Sin sitio web
          </span>
          {best && <span className="chip chip-good chip-sm">Más barato</span>}
        </span>
        <span className="listing-price">
          {l.regularPrice && <s>{money(l.regularPrice)}</s>} <b>{money(l.currentPrice)}</b>
        </span>
      </div>
      <div className="listing-meta">
        {expired ? (
          <span className="chip chip-warn chip-sm">Oferta vencida el {fmtDay(l.validUntil!)}</span>
        ) : (
          l.validUntil && <span>Válido hasta el {fmtDay(l.validUntil)}</span>
        )}
        <span>
          {l.validUntil ? '· ' : ''}Precio registrado {ago(l.lastSuccessAt ?? l.lastCheckedAt)}
        </span>
      </div>
      {expired && (
        <div className="callout sm">La oferta terminó y ya no cuenta como precio actual. Si sigue vigente, registra el precio de hoy.</div>
      )}
      {open === 'price' && (
        <ManualPriceForm
          current={{ price: l.currentPrice, regular: l.regularPrice }}
          onCancel={() => setOpen(null)}
          onSave={async (v) => {
            try {
              onChange(await api.addPoint(productId, l.id, { price: v.price, regular: v.regular, validUntil: v.validUntil }));
              toast(`Precio de ${l.storeName} guardado`);
              setOpen(null);
            } catch (e) {
              toast((e as Error).message, 'err');
            }
          }}
        />
      )}
      {open === 'edit' && (
        <ManualEditForm
          storeName={l.storeName}
          link={l.url}
          onCancel={() => setOpen(null)}
          onSave={async (v) => {
            try {
              onChange(await api.updateListing(productId, l.id, v));
              toast('Tienda actualizada');
              setOpen(null);
            } catch (e) {
              toast((e as Error).message, 'err');
            }
          }}
        />
      )}
      {!open && (
        <div className="listing-actions">
          {l.url && (
            <a href={l.url} target="_blank" rel="noreferrer" className="link">
              Abrir {contactLabel(l.url)} {Icon.ext}
            </a>
          )}
          <button className="link" onClick={() => setOpen('price')}>
            Actualizar precio
          </button>
          <button className="link" onClick={() => setOpen('edit')}>
            Editar
          </button>
          {onRemove && (
            <button className="link danger" onClick={onRemove}>
              Quitar
            </button>
          )}
        </div>
      )}
    </li>
  );
}

/** Automatic re-check frequency, "notify me on any change", and the log of recent checks. */
function Automation({ detail, onChange }: { detail: Detail; onChange: (d: Detail) => void }) {
  const p = detail.product;
  const [busy, setBusy] = useState(false);
  const sched = p.schedule ?? detail.defaultSchedule;
  const changeAlert = p.alerts.find((a) => a.type === 'price_change');

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <h2>Revisión automática</h2>
      <p className="hint">Cada cuánto abrimos el enlace de cada tienda para ver si el precio sigue igual o cambió.</p>
      <ScheduleEditor
        value={p.schedule ?? null}
        fallback={detail.defaultSchedule}
        disabled={busy}
        onChange={(schedule) =>
          run(async () => {
            const product = await api.updateProduct(p.id, { schedule });
            onChange({ ...detail, product });
            toast('Frecuencia guardada');
          })
        }
      />
      <p className="hint">{nextCheckText(p, sched)}</p>
      <label className="check">
        <input
          type="checkbox"
          checked={!!changeAlert?.enabled}
          disabled={busy}
          onChange={(e) =>
            run(async () => {
              let product = p;
              if (e.target.checked && !changeAlert) product = await api.addAlert(p.id, { type: 'price_change' });
              else if (changeAlert) product = await api.updateAlert(p.id, changeAlert.id, { enabled: e.target.checked });
              onChange({ ...detail, product });
            })
          }
        />
        Avisarme cada vez que el precio cambie (sube o baja)
      </label>
      <h3 className="subhead">Revisiones recientes</h3>
      <CheckLog checks={detail.checks} />
    </section>
  );
}

function Alerts({ detail, onChange }: { detail: Detail; onChange: (p: Detail['product']) => void }) {
  const p = detail.product;
  const [type, setType] = useState<AlertType>('drop_amount');
  const [value, setValue] = useState('100');
  const meta = ALERT_TYPES.find((t) => t.type === type)!;
  return (
    <section className="card">
      <h2>Alertas</h2>
      {p.alerts.length === 0 && <p className="hint">Sin alertas. Agrega una para que te avisemos por WhatsApp o notificación.</p>}
      <ul className="alerts">
        {p.alerts.map((al) => (
          <li key={al.id} className={al.enabled ? '' : 'off'}>
            <label className="switch">
              <input
                type="checkbox"
                checked={al.enabled}
                onChange={async (e) => onChange(await api.updateAlert(p.id, al.id, { enabled: e.target.checked }))}
              />
              <span />
            </label>
            <div className="alert-main">
              <div>{describeAlert(al)}</div>
              {al.lastTriggeredAt && <small>Última vez: {ago(al.lastTriggeredAt)} a {money(al.lastTriggeredPrice ?? null)}</small>}
            </div>
            <button className="icon-btn sm" aria-label="Eliminar alerta" onClick={async () => onChange(await api.deleteAlert(p.id, al.id))}>
              {Icon.trash}
            </button>
          </li>
        ))}
      </ul>
      <form
        className="alert-form"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            onChange(await api.addAlert(p.id, { type, value: meta.needsValue ? Number(value) : undefined }));
            toast('Alerta creada');
          } catch (err) {
            toast((err as Error).message, 'err');
          }
        }}
      >
        <select
          className="input select"
          value={type}
          onChange={(e) => {
            const t = e.target.value as AlertType;
            setType(t);
            setValue(t === 'drop_percent' ? '10' : t === 'target' ? String(Math.floor((p.summary?.bestPrice ?? 100) * 0.9)) : '100');
          }}
        >
          {ALERT_TYPES.map((t) => (
            <option key={t.type} value={t.type}>
              {t.label}
            </option>
          ))}
        </select>
        {meta.needsValue && (
          <div className="input-row">
            <span className="prefix">{meta.unit}</span>
            <input className="input" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} />
          </div>
        )}
        <button className="btn btn-primary">Agregar</button>
      </form>
      <p className="hint">«Baja de $» compara contra el precio al crear la alerta (o el último aviso). Bajadas menores no te notifican.</p>
    </section>
  );
}

function HistoryTable({ detail, onChange }: { detail: Detail; onChange: (d: Detail) => void }) {
  const p = detail.product;
  const [open, setOpen] = useState(false);
  const [lid, setLid] = useState(p.listings[0]?.id ?? '');
  const [price, setPrice] = useState('');
  const [date, setDate] = useState('');
  // Only show changes, newest first.
  const rows = useMemo(() => {
    const out: { l: Listing; pt: PricePoint; prev: number | null }[] = [];
    for (const l of p.listings) {
      const pts = detail.histories[l.id] ?? [];
      let prev: number | null = null;
      for (const pt of pts) {
        if (pt.p !== prev || pt.src === 'manual') out.push({ l, pt, prev });
        if (pt.p != null) prev = pt.p;
      }
    }
    return out.sort((a, b) => b.pt.t.localeCompare(a.pt.t));
  }, [detail, p.listings]);

  return (
    <section className="card">
      <div className="section-head">
        <h2>Cambios de precio</h2>
        <button className="btn btn-ghost sm" onClick={() => setOpen((o) => !o)}>
          {open ? 'Cerrar' : '+ Precio manual'}
        </button>
      </div>
      {open && (
        <form
          className="manual-form"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              onChange(await api.addPoint(p.id, lid, { price: Number(price), date: date || undefined }));
              setPrice('');
              setDate('');
              setOpen(false);
              toast('Precio agregado');
            } catch (err) {
              toast((err as Error).message, 'err');
            }
          }}
        >
          <p className="hint">¿Viste un precio en tienda física o en un anuncio? Agrégalo para enriquecer el historial.</p>
          {p.listings.length > 1 && (
            <select className="input select" value={lid} onChange={(e) => setLid(e.target.value)}>
              {p.listings.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.storeName}
                </option>
              ))}
            </select>
          )}
          <input className="input" inputMode="decimal" placeholder="Precio $" value={price} onChange={(e) => setPrice(e.target.value)} required />
          <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} max={new Date().toISOString().slice(0, 10)} />
          <button className="btn btn-primary">Guardar</button>
        </form>
      )}
      {rows.length === 0 ? (
        <p className="hint">Sin registros todavía.</p>
      ) : (
        <ul className="hist">
          {rows.slice(0, 60).map(({ l, pt, prev }) => {
            const d = pt.p != null && prev != null ? pt.p - prev : null;
            return (
              <li key={l.id + pt.t}>
                <span className="hist-day">{fmtDay(pt.t, true)}</span>
                <span className="hist-store">
                  {p.listings.length > 1 && l.storeName}
                  {pt.src !== 'scrape' && <span className="src">{pt.src === 'archive' ? 'Archive' : 'Manual'}</span>}
                </span>
                <span className="hist-price">
                  {pt.p == null ? 'No disponible' : money(pt.p)}
                  {d != null && Math.abs(d) >= 0.01 && <small className={d < 0 ? 'good' : 'bad'}>{d < 0 ? '▼' : '▲'}{money(Math.abs(d))}</small>}
                </span>
                {pt.src === 'manual' && (
                  <button className="icon-btn sm" aria-label="Borrar" onClick={async () => onChange(await api.deletePoint(p.id, l.id, pt.t))}>
                    ×
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Notes({ detail, onChange }: { detail: Detail; onChange: (p: Detail['product']) => void }) {
  const p = detail.product;
  const [v, setV] = useState(p.notes ?? '');
  const dirty = v !== (p.notes ?? '');
  return (
    <section className="card">
      <h2>Notas</h2>
      <textarea className="input" rows={3} placeholder="Ej. preguntar por garantía extendida, esperar Black Friday…" value={v} onChange={(e) => setV(e.target.value)} />
      {dirty && (
        <button className="btn btn-primary sm" onClick={async () => { onChange(await api.updateProduct(p.id, { notes: v })); toast('Nota guardada'); }}>
          Guardar nota
        </button>
      )}
    </section>
  );
}
