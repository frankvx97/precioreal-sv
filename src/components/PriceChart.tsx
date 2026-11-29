import { useMemo, useState } from 'react';
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { DailyPoint } from '../../shared/analysis';
import type { Listing, PricePoint } from '../../shared/types';
import { fmtDay, money } from '../util';

const RANGES = [
  { key: '1m', label: '1M', days: 31 },
  { key: '3m', label: '3M', days: 92 },
  { key: '6m', label: '6M', days: 183 },
  { key: '1a', label: '1A', days: 366 },
  { key: 'all', label: 'Todo', days: Infinity },
] as const;

export const STORE_COLORS = ['#2563eb', '#e11d48', '#059669', '#d97706', '#7c3aed', '#0891b2', '#db2777'];

interface Props {
  series: DailyPoint[];
  perListing: Record<string, (number | null)[]>;
  listings: Listing[];
  histories: Record<string, PricePoint[]>;
  median90: number | null;
  claimedRegular: number | null;
}

export function PriceChart({ series, perListing, listings, histories, median90, claimedRegular }: Props) {
  const [range, setRange] = useState<(typeof RANGES)[number]['key']>(() => (series.length > 200 ? '1a' : 'all'));
  const multi = listings.length > 1;

  const archiveDays = useMemo(() => {
    const s = new Set<string>();
    for (const pts of Object.values(histories)) for (const p of pts) if (p.src === 'archive') s.add(p.t.slice(0, 10));
    return s;
  }, [histories]);

  const data = useMemo(() => {
    const days = RANGES.find((r) => r.key === range)!.days;
    const start = Math.max(0, series.length - (Number.isFinite(days) ? days : series.length));
    return series.slice(start).map((p, i) => {
      const row: Record<string, number | string | null> = { day: p.day, best: p.price };
      if (multi) for (const l of listings) row[l.id] = perListing[l.id]?.[start + i] ?? null;
      return row;
    });
  }, [series, range, perListing, listings, multi]);

  const values = data.flatMap((r) => Object.entries(r).filter(([k, v]) => k !== 'day' && typeof v === 'number').map(([, v]) => v as number));
  if (claimedRegular) values.push(claimedRegular);
  const min = values.length ? Math.min(...values) : 0;
  const max = values.length ? Math.max(...values) : 1;
  const pad = Math.max((max - min) * 0.12, max * 0.02, 1);

  if (series.length < 1) return <div className="chart-empty">Aún no hay datos para graficar.</div>;

  return (
    <div className="chart">
      <div className="seg" role="tablist" aria-label="Rango del gráfico">
        {RANGES.map((r) => (
          <button key={r.key} role="tab" aria-selected={range === r.key} className={range === r.key ? 'on' : ''} onClick={() => setRange(r.key)}>
            {r.label}
          </button>
        ))}
      </div>
      <div className="chart-box">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="var(--grid)" vertical={false} />
            <XAxis
              dataKey="day"
              tickFormatter={(d) => fmtDay(d)}
              tick={{ fill: 'var(--muted)', fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              minTickGap={28}
            />
            <YAxis
              domain={[Math.max(0, Math.floor(min - pad)), Math.ceil(max + pad)]}
              tickFormatter={(v) => '$' + (v >= 1000 ? (v / 1000).toFixed(v % 1000 ? 1 : 0) + 'k' : v)}
              tick={{ fill: 'var(--muted)', fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              width={44}
            />
            <Tooltip
              content={({ active, payload, label }) => {
                if (!active || !payload?.length) return null;
                return (
                  <div className="tip">
                    <div className="tip-day">
                      {fmtDay(String(label), true)}
                      {archiveDays.has(String(label)) && <span className="tip-src"> · Archive</span>}
                    </div>
                    {payload
                      .filter((p) => p.value != null)
                      .map((p) => (
                        <div key={String(p.dataKey)} className="tip-row">
                          <span className="dot" style={{ background: p.color }} />
                          <span>{p.dataKey === 'best' ? (multi ? 'Mejor precio' : 'Precio') : listings.find((l) => l.id === p.dataKey)?.storeName}</span>
                          <b>{money(p.value as number)}</b>
                        </div>
                      ))}
                  </div>
                );
              }}
            />
            {median90 != null && (
              <ReferenceLine y={median90} stroke="var(--muted)" strokeDasharray="4 4" label={{ value: 'típico 90d', position: 'insideTopLeft', fill: 'var(--muted)', fontSize: 10 }} />
            )}
            {claimedRegular != null && (
              <ReferenceLine y={claimedRegular} stroke="var(--bad)" strokeDasharray="2 4" label={{ value: '"antes" según tienda', position: 'insideTopRight', fill: 'var(--bad)', fontSize: 10 }} />
            )}
            {multi &&
              listings.map((l, i) => (
                <Line key={l.id} dataKey={l.id} type="stepAfter" stroke={STORE_COLORS[i % STORE_COLORS.length]} strokeOpacity={0.45} strokeWidth={1.5} dot={false} connectNulls={false} isAnimationActive={false} />
              ))}
            <Line dataKey="best" type="stepAfter" stroke="var(--accent)" strokeWidth={2.5} dot={false} connectNulls={false} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      {multi && (
        <div className="legend">
          <span>
            <i style={{ background: 'var(--accent)' }} /> Mejor precio
          </span>
          {listings.map((l, i) => (
            <span key={l.id}>
              <i style={{ background: STORE_COLORS[i % STORE_COLORS.length] }} /> {l.storeName}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
