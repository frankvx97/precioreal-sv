import { useMemo, useState } from 'react';
import type { Product } from '../../shared/types';
import { api } from '../api';
import { Empty, Icon, ProductImage, Sparkline, Spinner, VerdictChip } from '../components/bits';
import { ago, money, navigate, useAsync } from '../util';

type Sort = 'recent' | 'drop' | 'name' | 'deal';

export function Home() {
  const { data, error, loading, reload } = useAsync(() => api.products(), []);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<Sort>('recent');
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
          <h1>Mis productos</h1>
          <p className="sub">{data ? `${data.filter((p) => !p.archived).length} en seguimiento · revisión diaria` : ' '}</p>
        </div>
        <button className="btn btn-primary hide-mobile" onClick={() => navigate('/agregar')}>
          {Icon.plus} Agregar
        </button>
      </header>

      {data && data.length > 0 && (
        <div className="toolbar">
          <input className="input search" type="search" placeholder="Buscar…" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="input select" value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Ordenar">
            <option value="recent">Recientes</option>
            <option value="drop">Mayor bajada</option>
            <option value="deal">Mejores ofertas</option>
            <option value="name">Nombre</option>
          </select>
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
  return (
    <a
      className="prow"
      href={`/p/${p.id}`}
      onClick={(e) => {
        e.preventDefault();
        navigate(`/p/${p.id}`);
      }}
    >
      <ProductImage src={p.image} alt="" size={60} />
      <div className="prow-main">
        <div className="prow-name">{p.name}</div>
        <div className="prow-meta">
          {s?.bestStoreName ?? p.listings[0]?.storeName}
          {stores > 1 && ` · ${stores} tiendas`}
          {failing && <span className="warn-dot" title="Alguna tienda falló en la última revisión"> · ⚠︎</span>}
        </div>
        {s && <VerdictChip verdict={s.verdict} />}
      </div>
      <div className="prow-side">
        <div className="prow-price">{money(s?.bestPrice)}</div>
        {diff != null && Math.abs(diff) >= 0.01 && (
          <div className={`delta ${diff < 0 ? 'down' : 'up'}`}>
            {diff < 0 ? '▼' : '▲'} {money(Math.abs(diff))}
          </div>
        )}
        {s && s.spark.filter((v) => v != null).length > 1 ? (
          <Sparkline values={s.spark} width={84} height={26} />
        ) : (
          <div className="prow-ago">{ago(p.listings[0]?.lastCheckedAt)}</div>
        )}
      </div>
    </a>
  );
}
