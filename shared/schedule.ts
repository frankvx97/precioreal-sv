import type { CheckSchedule, ListingCheck, ListingCheckStatus, ScheduleUnit } from './types';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/**
 * The scheduler runs every 6 h, so a listing counts as due this long before its exact time. That keeps a
 * daily schedule at "once a day" (the 20 h rule it replaces) instead of drifting to every 30 h.
 */
export const SCHEDULE_SLACK_MS = 4 * HOUR;
/** A failing listing is retried this soon, whatever its schedule. */
export const RETRY_FAILED_MS = 5 * HOUR;

export const DEFAULT_SCHEDULE: CheckSchedule = { mode: 'auto', every: 1, unit: 'day' };

export const MAX_EVERY: Record<ScheduleUnit, number> = { day: 365, week: 52, month: 24 };

export const SCHEDULE_PRESETS: { key: string; label: string; schedule: CheckSchedule }[] = [
  { key: 'd1', label: 'Diario', schedule: { mode: 'auto', every: 1, unit: 'day' } },
  { key: 'd3', label: 'Cada 3 días', schedule: { mode: 'auto', every: 3, unit: 'day' } },
  { key: 'w1', label: 'Semanal', schedule: { mode: 'auto', every: 1, unit: 'week' } },
  { key: 'w2', label: 'Cada 2 semanas', schedule: { mode: 'auto', every: 2, unit: 'week' } },
  { key: 'm1', label: 'Mensual', schedule: { mode: 'auto', every: 1, unit: 'month' } },
  { key: 'm3', label: 'Cada 3 meses', schedule: { mode: 'auto', every: 3, unit: 'month' } },
  { key: 'm6', label: 'Cada 6 meses', schedule: { mode: 'auto', every: 6, unit: 'month' } },
  { key: 'manual', label: 'Solo manual', schedule: { mode: 'manual', every: 1, unit: 'day' } },
];

export const UNIT_LABEL: Record<ScheduleUnit, [string, string]> = {
  day: ['día', 'días'],
  week: ['semana', 'semanas'],
  month: ['mes', 'meses'],
};

/** Validates untrusted input. Returns null when it isn't a usable schedule. */
export function normalizeSchedule(x: unknown): CheckSchedule | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  const mode = o.mode === 'manual' ? 'manual' : o.mode === 'auto' ? 'auto' : null;
  const unit = (['day', 'week', 'month'] as const).find((u) => u === o.unit) ?? null;
  const every = Math.round(Number(o.every));
  if (!mode || !unit || !(every >= 1) || every > MAX_EVERY[unit]) return null;
  return { mode, every, unit };
}

export const sameSchedule = (a: CheckSchedule, b: CheckSchedule) =>
  a.mode === b.mode && (a.mode === 'manual' || (a.every === b.every && a.unit === b.unit));

export function presetKey(s: CheckSchedule): string {
  return SCHEDULE_PRESETS.find((p) => sameSchedule(p.schedule, s))?.key ?? 'custom';
}

export function describeSchedule(s: CheckSchedule): string {
  if (s.mode === 'manual') return 'Solo manual';
  const preset = SCHEDULE_PRESETS.find((p) => sameSchedule(p.schedule, s));
  if (preset) return preset.label;
  const [one, many] = UNIT_LABEL[s.unit];
  return s.every === 1 ? `Cada ${one}` : `Cada ${s.every} ${many}`;
}

/** Adds calendar months in UTC, clamping to the end of shorter months (31 ene + 1 mes = 28/29 feb). */
function addMonths(d: Date, n: number): Date {
  const out = new Date(d);
  const day = out.getUTCDate();
  out.setUTCDate(1);
  out.setUTCMonth(out.getUTCMonth() + n);
  const last = new Date(Date.UTC(out.getUTCFullYear(), out.getUTCMonth() + 1, 0)).getUTCDate();
  out.setUTCDate(Math.min(day, last));
  return out;
}

/** When the next automatic check is planned after a check at `last`. null = never (manual). */
export function nextCheckAt(last: string | null | undefined, s: CheckSchedule, lastFailed = false): Date | null {
  if (s.mode === 'manual') return null;
  if (!last) return new Date(0);
  const t = new Date(last);
  if (lastFailed) return new Date(t.getTime() + RETRY_FAILED_MS);
  switch (s.unit) {
    case 'day':
      return new Date(t.getTime() + s.every * DAY);
    case 'week':
      return new Date(t.getTime() + s.every * 7 * DAY);
    case 'month':
      return addMonths(t, s.every);
  }
}

export function isScheduleDue(last: string | null | undefined, s: CheckSchedule, lastFailed = false, now = Date.now()): boolean {
  const next = nextCheckAt(last, s, lastFailed);
  if (!next) return false;
  // Retries are already short; don't pull them earlier.
  return now >= next.getTime() - (lastFailed ? 0 : SCHEDULE_SLACK_MS);
}

/** Compares a listing before and after a re-check. */
export function compareCheck(
  before: { price: number | null; stock: boolean | null },
  after: { ok: boolean; price: number | null; stock: boolean | null },
): ListingCheckStatus {
  if (!after.ok) return 'error';
  const wasOut = before.stock === false || before.price == null;
  const isOut = after.stock === false || after.price == null;
  if (!wasOut && isOut) return 'out_of_stock';
  if (wasOut && !isOut) return before.price == null && before.stock == null ? 'new' : 'back_in_stock';
  if (before.price != null && after.price != null) {
    const d = after.price - before.price;
    if (d <= -0.01) return 'down';
    if (d >= 0.01) return 'up';
  }
  return 'same';
}

export const hasPriceChange = (r: ListingCheck) => r.status === 'down' || r.status === 'up';
