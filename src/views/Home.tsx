import { useMemo, useState } from 'react';
import { VERDICT_LABEL } from '../../shared/analysis';
import type { Product } from '../../shared/types';
import { api } from '../api';
import { Empty, Icon, PriceGauge, ProductImage, Spinner } from '../components/bits';
import { ago, money, navigate, useAsync } from '../util';

type Sort = 'recent' | 'drop' | 'name' | 'deal';

const SORTS: { key: Sort; label: string }[] = [
  { key: 'recent', label: 'Recientes' },
  { key: 'drop', label: 'Mayor bajada' },
  { key: 'deal', label: 'Mejores ofertas' },
  { key: 'name', label: 'Nombre' },
];

/** Remembered while the app is open, so coming back from a product keeps the same order. */
let lastSort: Sort = 'recent';

export function Home({ account }: { account?: React.ReactNode }) {
  const { data, error, loading, reload } = useAsync(() => api.products(), [], 'products');
  const [q, setQ] = useState('');
  const [sort, setSortState] = useState<Sort>(lastSort);
  const setSort = (v: Sort) => setSortState((lastSort = v));
  const [showArchived, setShowArchived] = useState(false);

  const list = useMemo(() => {
    let items = (data ?? []).filter((p) => !!p.archived === showArchived);
    if (q.trim()) {
      const s = q.toLowerCase();
      items = items.filter((p) => p.name.toLowerCase().includes(s) || p.listings.some((l) => l.storeName.toLowerCase().includes(s)));
    }
    const change = (p: Product) =>
      p.summary?.bestPrice != null && p.summary.previousPrice != null ? (p.summary.bestPrice - p.summary.previousPrice) / p.summary.previousPrice : 0;
    const dealRank: Record<string, number> = { all_time_low: 0, good: 1, normal: 2, insufficient: 3, high: 4, fake_sale: 5, inflated: 5, unavailable: 6 };
    if (sort === 'drop') items = [...items].sort((a, b) => change(a) - change(b));
    if (sort === 'name') items = [...items].sort((a, b) => a.name.localeCompare(b.name));
    if (sort === 'deal') items = [...items].sort((a, b) => (dealRank[a.summary?.verdict ?? 'unavailable'] ?? 9) - (dealRank[b.summary?.verdict ?? 'unavailable'] ?? 9));
    return items;
  }, [data, q, sort, showArchived]);

  const archivedCount = (data ?? []).filter((p) => p.archived).length;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1 className="page-title">Mis productos</h1>
          <p className="sub">{data ? `${data.filter((p) => !p.archived).length} en seguimiento · revisión diaria` : ' '}</p>
        </div>
        <button className="btn btn-primary hide-mobile" onClick={() => navigate('/agregar')}>
          {Icon.plus} Agregar
        </button>
        {account}
      </header>

      {data && data.length > 0 && (
        <div className="toolbar">
          <label className="search">
            {Icon.search}
            <input className="input" type="search" placeholder="Buscar producto o tienda" aria-label="Buscar" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          <div className="sort-chips" role="group" aria-label="Ordenar">
            {SORTS.map((o) => (
              <button key={o.key} type="button" className={sort === o.key ? 'on' : ''} aria-pressed={sort === o.key} onClick={() => setSort(o.key)}>
                {o.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {loading && !data && <Spinner label="Cargando…" />}
      {error && (
        <div className="callout callout-bad">
          {error} <button className="link" onClick={reload}>Reintentar</button>
        </div>
      )}

      {data && data.length === 0 && (
        <Empty
          title="Empieza a rastrear un producto"
          action={
            <button className="btn btn-primary" onClick={() => navigate('/agregar')}>
              {Icon.plus} Agregar el primero
            </button>
          }
        >
          Pega el enlace de un producto de Siman, La Curacao, Omnisport, PriceSmart, Prado, Tropigas, Walmart… y te avisamos cuando baje de precio.
        </Empty>
      )}

      <ul className="plist">
        {list.map((p) => (
          <li key={p.id}>
            <ProductRow p={p} />
          </li>
        ))}
      </ul>

      {archivedCount > 0 && (
        <button className="link center" onClick={() => setShowArchived((s) => !s)}>
          {showArchived ? 'Ver activos' : `Ver archivados (${archivedCount})`}
        </button>
      )}
    </div>
  );
}

function ProductRow({ p }: { p: Product }) {
  const s = p.summary;
  const diff = s?.bestPrice != null && s.previousPrice != null ? s.bestPrice - s.previousPrice : null;
  const stores = p.listings.length;
  const failing = p.listings.some((l) => l.lastError);
  const store = s?.bestStoreName ?? p.listings[0]?.storeName;
  const hasRange = s?.bestPrice != null && s.minPrice != null && s.maxPrice != null && s.maxPrice - s.minPrice >= 0.01;
  return (
    <a
      className="prow"
      href={`/p/${p.id}`}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey) return;
        e.preventDefault();
        navigate(`/p/${p.id}`);
      }}
    >
      <ProductImage src={p.image} alt="" size={64} />
      <div className="prow-main">
        <div className="prow-name">{p.name}</div>
        <div className="prow-line">
          <span className="prow-price">{money(s?.bestPrice)}</span>
          {diff != null && Math.abs(diff) >= 0.01 && (
            <span className={`delta ${diff < 0 ? 'down' : 'up'}`}>
              <span className="sr-only">{diff < 0 ? 'Bajó' : 'Subió'} </span>
              {diff < 0 ? '−' : '+'}
              {money(Math.abs(diff))}
            </span>
          )}
          <span className="prow-meta">
            {store}
            {stores > 1 && ` +${stores - 1}`}
          </span>
        </div>
      </div>
      <div className="prow-foot">
        {hasRange ? (
          <PriceGauge price={s.bestPrice} min={s.minPrice} max={s.maxPrice} typical={s.median90} verdict={s.verdict} />
        ) : (
          <div className="prow-note">
            {s ? VERDICT_LABEL[s.verdict] : 'Sin precio todavía'} · {ago(p.listings[0]?.lastCheckedAt)}
          </div>
        )}
        {failing && <div className="prow-warn">Alguna tienda falló en la última revisión</div>}
      </div>
    </a>
  );
}
