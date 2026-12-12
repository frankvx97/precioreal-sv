import { initials } from '../look';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { VERDICT_LABEL } from '../../shared/analysis';
import type { Verdict } from '../../shared/types';
import { money, useToasts } from '../util';

export const VERDICT_TONE: Record<Verdict, 'good' | 'bad' | 'warn' | 'neutral'> = {
  all_time_low: 'good',
  good: 'good',
  normal: 'neutral',
  insufficient: 'neutral',
  high: 'warn',
  fake_sale: 'bad',
  inflated: 'bad',
  unavailable: 'neutral',
};

export function VerdictChip({ verdict, size = 'sm' }: { verdict: Verdict; size?: 'sm' | 'lg' }) {
  return (
    <span className={`chip chip-${VERDICT_TONE[verdict]} chip-${size}`}>
      <i className="chip-dot" aria-hidden />
      {VERDICT_LABEL[verdict]}
    </span>
  );
}

/**
 * Where today's price sits between the lowest and highest recorded: a track with the typical price as a tick
 * and today's price as a dot. Renders nothing when there is no range yet.
 */
export function PriceGauge({
  price,
  min,
  max,
  typical,
  verdict,
  labels = 'ends',
}: {
  price: number | null | undefined;
  min: number | null | undefined;
  max: number | null | undefined;
  typical?: number | null;
  verdict: Verdict;
  /** ends: min · verdict · max under the track (lists). none: the caller labels it. */
  labels?: 'ends' | 'none';
}) {
  if (price == null || min == null || max == null || max - min < 0.01) return null;
  const pos = (v: number) => `${Math.max(0, Math.min(100, ((v - min) / (max - min)) * 100))}%`;
  const tone = VERDICT_TONE[verdict];
  return (
    <div className={`gauge tone-${tone}`}>
      <div
        className="gauge-track"
        role="img"
        aria-label={`Hoy ${money(price)}; mínimo registrado ${money(min)}, máximo ${money(max)}${typical != null ? `, típico ${money(typical)}` : ''}`}
      >
        {typical != null && typical >= min && typical <= max && <i className="gauge-typ" style={{ left: pos(typical) }} />}
        <b className="gauge-dot" style={{ left: pos(price) }} />
      </div>
      {labels === 'ends' && (
        <div className="gauge-labels" aria-hidden>
          <span>{money(min)}</span>
          <span className="gauge-verdict">{VERDICT_LABEL[verdict]}</span>
          <span>{money(max)}</span>
        </div>
      )}
    </div>
  );
}

export function Sparkline({ values, width = 96, height = 32 }: { values: (number | null)[]; width?: number; height?: number }) {
  const pts = values.map((v, i) => ({ v, i })).filter((p): p is { v: number; i: number } => p.v != null);
  if (pts.length < 2) return <svg width={width} height={height} aria-hidden />;
  const min = Math.min(...pts.map((p) => p.v));
  const max = Math.max(...pts.map((p) => p.v));
  const span = max - min || 1;
  const n = values.length - 1 || 1;
  const x = (i: number) => (i / n) * (width - 4) + 2;
  const y = (v: number) => height - 3 - ((v - min) / span) * (height - 6);
  // Step path: prices hold until they change.
  let d = `M${x(pts[0].i)},${y(pts[0].v)}`;
  for (let k = 1; k < pts.length; k++) d += ` H${x(pts[k].i)} V${y(pts[k].v)}`;
  const last = pts[pts.length - 1];
  const first = pts[0];
  const tone = last.v < first.v ? 'var(--good)' : last.v > first.v ? 'var(--bad)' : 'var(--muted)';
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden className="spark">
      <path d={d} fill="none" stroke={tone} strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(last.i)} cy={y(last.v)} r="2.5" fill={tone} />
    </svg>
  );
}

/** Segmented control whose selected background slides between options. */
export function Segmented<K extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: readonly { key: K; label: string }[];
  value: K;
  onChange: (k: K) => void;
  label: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ x: number; w: number } | null>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const measure = () => {
      const on = box.querySelector<HTMLButtonElement>('button.on');
      if (on) setThumb({ x: on.offsetLeft, w: on.offsetWidth });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    return () => ro.disconnect();
  }, [value]);
  return (
    <div className="seg" role="group" aria-label={label} ref={ref}>
      {thumb && <i className="seg-thumb" aria-hidden style={{ width: thumb.w, transform: `translateX(${thumb.x}px)` }} />}
      {options.map((o) => (
        <button key={o.key} type="button" className={value === o.key ? 'on' : ''} aria-pressed={value === o.key} onClick={() => onChange(o.key)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Avatar({ name, email, src, size = 40 }: { name?: string | null; email?: string | null; src?: string | null; size?: number }) {
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: Math.round(size * 0.38) }} aria-hidden>
      {src ? <img src={src} alt="" width={size} height={size} /> : initials(name, email)}
    </span>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <span className="spinner-wrap" role="status">
      <span className="spinner" aria-hidden />
      {label && <span>{label}</span>}
    </span>
  );
}

/**
 * Progress bar. `value` 0..1 = determinate; null = indeterminate (animated stripe).
 */
export function ProgressBar({ value, label, detail, tone = 'accent' }: { value: number | null; label?: ReactNode; detail?: ReactNode; tone?: 'accent' | 'bad' }) {
  const pctVal = value == null ? null : Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <div className={`progress progress-${tone}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pctVal ?? undefined}>
      {(label || pctVal != null) && (
        <div className="progress-head">
          <span>{label}</span>
          {pctVal != null && <b>{pctVal}%</b>}
        </div>
      )}
      <div className="progress-track">
        <div className={pctVal == null ? 'progress-fill indeterminate' : 'progress-fill'} style={pctVal == null ? undefined : { width: `${pctVal}%` }} />
      </div>
      {detail && <div className="progress-detail">{detail}</div>}
    </div>
  );
}

/**
 * Time-based progress for a single request whose duration we can only estimate. Moves fast at first and
 * slows down near the end (never reaches 100% until `active` turns false), and walks through `stages` labels.
 */
export function useTimedProgress(active: boolean, expectedMs: number, stages: string[] = []) {
  const [elapsed, setElapsed] = useState(0);
  const start = useRef(0);
  useEffect(() => {
    if (!active) {
      setElapsed(0);
      return;
    }
    start.current = Date.now();
    setElapsed(0);
    const t = setInterval(() => setElapsed(Date.now() - start.current), 200);
    return () => clearInterval(t);
  }, [active]);
  const value = Math.min(0.95, 1 - Math.exp(-elapsed / (expectedMs * 0.6)));
  const stage = stages.length ? stages[Math.min(stages.length - 1, Math.floor((elapsed / expectedMs) * stages.length))] : undefined;
  const slow = elapsed > expectedMs * 1.6;
  return { value, stage, slow, seconds: Math.floor(elapsed / 1000) };
}

/** A progress bar for one pending request, with staged labels and a "still working" note when it runs long. */
export function TimedProgress({ active, expectedMs, stages }: { active: boolean; expectedMs: number; stages: string[] }) {
  const { value, stage, slow, seconds } = useTimedProgress(active, expectedMs, stages);
  if (!active) return null;
  return (
    <ProgressBar
      value={value}
      label={stage}
      detail={slow ? `Sigue trabajando (${seconds} s)… algunas tiendas tardan en responder.` : `${seconds} s`}
    />
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function Toasts() {
  const items = useToasts();
  return (
    <div className="toasts" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`toast toast-${t.tone}`}>
          {t.text}
        </div>
      ))}
    </div>
  );
}

export function StoreBadge({ name }: { name: string }) {
  return <span className="store-badge">{name}</span>;
}

export function ProductImage({ src, alt, size = 64 }: { src?: string; alt: string; size?: number }) {
  return (
    <div className="pimg" style={{ width: size, height: size }}>
      {src ? <img src={src} alt={alt} loading="lazy" decoding="async" referrerPolicy="no-referrer" /> : <span className="pimg-empty" aria-hidden>{Icon.box}</span>}
    </div>
  );
}

const svg = (size: number, children: ReactNode) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {children}
  </svg>
);

/** One line icon set: 24 grid, 1.6 stroke, round caps. */
export const Icon = {
  plus: svg(22, <path d="M12 5v14M5 12h14" />),
  home: svg(22, <path d="M4 7h16M4 12h16M4 17h10" />),
  bell: svg(22, <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0" />),
  gear: svg(
    22,
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </>,
  ),
  back: svg(22, <path d="M15 18l-6-6 6-6" />),
  ext: svg(16, <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />),
  refresh: svg(18, <path d="M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6" />),
  trash: svg(18, <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" />),
  paste: svg(
    18,
    <>
      <rect x="8" y="3" width="8" height="4" rx="1" />
      <path d="M16 5h2a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h2" />
    </>,
  ),
  search: svg(
    18,
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-3.5-3.5" />
    </>,
  ),
  close: svg(18, <path d="M6 6l12 12M18 6L6 18" />),
  box: svg(
    24,
    <>
      <path d="M21 8l-9-5-9 5v8l9 5 9-5z" />
      <path d="M3 8l9 5 9-5M12 13v8" />
    </>,
  ),
  photos: svg(
    18,
    <>
      <rect x="3" y="5" width="14" height="14" rx="2" />
      <path d="M7 3h12a2 2 0 0 1 2 2v12M3 15l4-4 4 4 2-2 4 4" />
    </>,
  ),
  chart: svg(22, <path d="M4 19V5M4 19h16M8 15l3-4 3 2 5-6" />),
  tag: svg(
    22,
    <>
      <path d="M20 12.6 12.6 20a2 2 0 0 1-2.8 0L3 13.2V4h9.2l7.8 7.8a2 2 0 0 1 0 2.8z" />
      <circle cx="8" cy="8.5" r="1.3" />
    </>,
  ),
  store: svg(22, <path d="M4 10v10h16V10M3 4h18l-1 6H4zM9 20v-5h6v5" />),
  phone: svg(
    22,
    <>
      <rect x="7" y="3" width="10" height="18" rx="2" />
      <path d="M11 18h2" />
    </>,
  ),
  lock: svg(
    22,
    <>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </>,
  ),
};
