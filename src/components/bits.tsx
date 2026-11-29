import { type ReactNode, useEffect, useRef, useState } from 'react';
import { VERDICT_LABEL } from '../../shared/analysis';
import type { Verdict } from '../../shared/types';
import { useToasts } from '../util';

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

const VERDICT_ICON: Record<Verdict, string> = {
  all_time_low: '★',
  good: '↓',
  normal: '≈',
  insufficient: '…',
  high: '↑',
  fake_sale: '!',
  inflated: '!',
  unavailable: '×',
};

export function VerdictChip({ verdict, size = 'sm' }: { verdict: Verdict; size?: 'sm' | 'lg' }) {
  return (
    <span className={`chip chip-${VERDICT_TONE[verdict]} chip-${size}`}>
      <span aria-hidden className="chip-icon">
        {VERDICT_ICON[verdict]}
      </span>
      {VERDICT_LABEL[verdict]}
    </span>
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
      {src ? <img src={src} alt={alt} loading="lazy" referrerPolicy="no-referrer" /> : <span aria-hidden>🛒</span>}
    </div>
  );
}

export const Icon = {
  plus: (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
      <path d="M12 5v14M5 12h14" />
    </svg>
  ),
  home: (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 7h18M3 12h18M3 17h12" />
    </svg>
  ),
  bell: (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </svg>
  ),
  gear: (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  ),
  back: (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M15 18l-6-6 6-6" />
    </svg>
  ),
  ext: (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
    </svg>
  ),
  refresh: (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6" />
    </svg>
  ),
  trash: (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" />
    </svg>
  ),
  paste: (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="8" y="3" width="8" height="4" rx="1" />
      <path d="M16 5h2a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h2" />
    </svg>
  ),
};
