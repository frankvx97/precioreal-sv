import { useEffect, useState } from 'react';
import { isManual } from '../../shared/manual';
import { MAX_EVERY, SCHEDULE_PRESETS, UNIT_LABEL, describeSchedule, hasPriceChange, nextCheckAt, presetKey } from '../../shared/schedule';
import type { CheckReport, CheckSchedule, ListingCheck, Product, ScheduleUnit } from '../../shared/types';
import { ago, money } from '../util';
import { Icon } from './bits';

const tz = 'America/El_Salvador';
export const fmtWhen = (iso: string | Date) =>
  new Date(iso).toLocaleString('es-SV', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: tz });
const fmtDate = (d: Date) => d.toLocaleDateString('es-SV', { weekday: 'short', day: 'numeric', month: 'short', timeZone: tz });

/** One-line verdict for a whole check: did anything change? */
export function reportSummary(r: CheckReport): { text: string; tone: 'good' | 'bad' | 'warn' | 'neutral' } {
  const ok = r.results.filter((x) => x.status !== 'error');
  if (!ok.length) return { text: 'No se pudo leer el precio', tone: 'bad' };
  const changed = ok.filter((x) => x.status !== 'same');
  if (!changed.length) return { text: ok.length > 1 ? 'Mismo precio en todas las tiendas' : 'Mismo precio', tone: 'neutral' };
  const prices = changed.filter(hasPriceChange);
  if (prices.length === 1 && changed.length === 1) {
    const c = prices[0];
    const d = c.after! - c.before!;
    return { text: `${d < 0 ? 'Bajó' : 'Subió'} ${money(Math.abs(d))}${ok.length > 1 ? ` en ${c.storeName}` : ''}`, tone: d < 0 ? 'good' : 'bad' };
  }
  if (prices.length) return { text: `Cambió el precio en ${prices.length} tienda${prices.length === 1 ? '' : 's'}`, tone: 'warn' };
  const c = changed[0];
  return { text: STATUS_TEXT[c.status](c), tone: c.status === 'out_of_stock' ? 'warn' : 'good' };
}

const STATUS_TEXT: Record<ListingCheck['status'], (c: ListingCheck) => string> = {
  same: () => 'Sin cambios',
  down: (c) => `Bajó ${money(c.before! - c.after!)}`,
  up: (c) => `Subió ${money(c.after! - c.before!)}`,
  out_of_stock: () => 'Se agotó',
  back_in_stock: () => 'Volvió a estar disponible',
  new: () => 'Primer precio leído',
  error: (c) => `No se pudo leer: ${c.error ?? 'error'}`,
};
const STATUS_TONE: Record<ListingCheck['status'], string> = {
  same: 'neutral',
  down: 'good',
  up: 'bad',
  out_of_stock: 'warn',
  back_in_stock: 'good',
  new: 'neutral',
  error: 'bad',
};

/** Result of a re-check, store by store: same price or what changed. */
export function CheckResultCard({ report, onClose }: { report: CheckReport; onClose?: () => void }) {
  const s = reportSummary(report);
  return (
    <section className={`card check-result tone-${s.tone}`} aria-live="polite">
      <div className="section-head">
        <div>
          <h2 className="check-title">
            <i className="chip-dot" aria-hidden />
            {s.text}
          </h2>
          <p className="sub">Revisado {ago(report.at)}</p>
        </div>
        {onClose && (
          <button className="icon-btn sm" onClick={onClose} aria-label="Cerrar">
            {Icon.close}
          </button>
        )}
      </div>
      <ul className="check-rows">
        {report.results.map((c) => (
          <li key={c.listingId}>
            <span className="check-store">{c.storeName}</span>
            <span className="check-prices">
              {hasPriceChange(c) ? (
                <>
                  <s>{money(c.before)}</s> → <b>{money(c.after)}</b>
                </>
              ) : (
                <b>{c.after != null ? money(c.after) : '—'}</b>
              )}
            </span>
            <span className={`chip chip-sm chip-${STATUS_TONE[c.status]}`}>{c.status === 'error' ? 'Error' : STATUS_TEXT[c.status](c)}</span>
            {c.status === 'error' && <small className="check-err">{c.error}</small>}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Frequency picker: presets, "cada N días/semanas/meses", manual, or (per product) "use the default". */
export function ScheduleEditor({
  value,
  fallback,
  onChange,
  disabled,
}: {
  /** null = follow the default */
  value: CheckSchedule | null;
  /** The default frequency; when given, a "Predeterminada" option is shown */
  fallback?: CheckSchedule;
  onChange: (s: CheckSchedule | null) => void | Promise<void>;
  disabled?: boolean;
}) {
  const key = value ? presetKey(value) : 'default';
  const [custom, setCustom] = useState(key === 'custom');
  const [every, setEvery] = useState(String(value?.every ?? 2));
  const [unit, setUnit] = useState<ScheduleUnit>(value?.unit ?? 'month');
  useEffect(() => {
    if (value && presetKey(value) === 'custom') {
      setCustom(true);
      setEvery(String(value.every));
      setUnit(value.unit);
    }
  }, [value]);

  const n = Math.round(Number(every));
  const valid = n >= 1 && n <= MAX_EVERY[unit];
  const customDirty = custom && (!value || value.mode !== 'auto' || value.every !== n || value.unit !== unit);

  return (
    <div className="schedule-editor">
      <select
        className="input select"
        value={custom ? 'custom' : key}
        disabled={disabled}
        onChange={(e) => {
          const k = e.target.value;
          if (k === 'custom') {
            setCustom(true);
            return;
          }
          setCustom(false);
          if (k === 'default') onChange(null);
          else onChange(SCHEDULE_PRESETS.find((p) => p.key === k)!.schedule);
        }}
      >
        {fallback && <option value="default">Predeterminada ({describeSchedule(fallback).toLowerCase()})</option>}
        {SCHEDULE_PRESETS.map((p) => (
          <option key={p.key} value={p.key}>
            {p.label}
          </option>
        ))}
        <option value="custom">Personalizada…</option>
      </select>
      {custom && (
        <form
          className="input-row schedule-custom"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) onChange({ mode: 'auto', every: n, unit });
          }}
        >
          <span className="prefix">Cada</span>
          <input
            className="input num"
            inputMode="numeric"
            value={every}
            onChange={(e) => setEvery(e.target.value.replace(/\D/g, ''))}
            aria-label="Cantidad"
            disabled={disabled}
          />
          <select className="input select" value={unit} onChange={(e) => setUnit(e.target.value as ScheduleUnit)} disabled={disabled}>
            {(Object.keys(UNIT_LABEL) as ScheduleUnit[]).map((u) => (
              <option key={u} value={u}>
                {UNIT_LABEL[u][n === 1 ? 0 : 1]}
              </option>
            ))}
          </select>
          <button className="btn btn-primary sm" disabled={disabled || !valid || !customDirty}>
            Guardar
          </button>
        </form>
      )}
      {custom && !valid && every !== '' && <p className="hint">Máximo {MAX_EVERY[unit]} {UNIT_LABEL[unit][1]}.</p>}
    </div>
  );
}

/** "Próxima revisión" text for a product, from the listing that is due first. */
export function nextCheckText(p: Product, sched: CheckSchedule): string {
  if (p.archived) return 'Archivado: no se revisa automáticamente.';
  const web = p.listings.filter((l) => !isManual(l));
  if (!web.length) return 'Las tiendas sin sitio web no se revisan solas: actualiza su precio cuando veas uno nuevo.';
  if (sched.mode === 'manual') return 'No se revisa sola: usa «Refrescar precio» cuando quieras.';
  const next = web
    .map((l) => nextCheckAt(l.lastCheckedAt, sched, !!l.lastError))
    .filter((d): d is Date => !!d)
    .sort((a, b) => a.getTime() - b.getTime())[0];
  if (!next) return '';
  // The scheduler runs every 6 hours, so anything due now happens in the next round.
  if (next.getTime() - Date.now() < 6 * 3_600_000) return 'Próxima revisión: en las próximas horas.';
  return `Próxima revisión: ${fmtDate(next)} (aprox.)`;
}

/** Recent re-checks, newest first. */
export function CheckLog({ checks, limit = 8 }: { checks: CheckReport[]; limit?: number }) {
  const [all, setAll] = useState(false);
  if (!checks.length) return <p className="hint">Todavía no hay revisiones registradas.</p>;
  const shown = all ? checks : checks.slice(0, limit);
  return (
    <>
      <ul className="hist check-log">
        {shown.map((r) => {
          const s = reportSummary(r);
          return (
            <li key={r.at}>
              <span className="hist-day">{fmtWhen(r.at)}</span>
              <span className="hist-store">
                <span className="src">{r.trigger === 'manual' ? 'Manual' : 'Automática'}</span>
              </span>
              <span className={`check-sum ${s.tone}`}>{s.text}</span>
            </li>
          );
        })}
      </ul>
      {checks.length > limit && (
        <button className="link" onClick={() => setAll((x) => !x)}>
          {all ? 'Ver menos' : `Ver las ${checks.length} revisiones`}
        </button>
      )}
    </>
  );
}
