import { describe, expect, it } from 'vitest';
import { evaluateAlerts } from '../shared/alerts';
import { compareCheck, describeSchedule, isScheduleDue, nextCheckAt, normalizeSchedule, presetKey } from '../shared/schedule';
import type { Alert, CheckSchedule, ListingCheck } from '../shared/types';

const auto = (every: number, unit: CheckSchedule['unit']): CheckSchedule => ({ mode: 'auto', every, unit });
const H = 3_600_000;
const at = (iso: string) => Date.parse(iso);

describe('schedule due logic', () => {
  it('daily keeps the old ~20 h rule', () => {
    const last = '2026-12-01T00:00:00Z';
    expect(isScheduleDue(last, auto(1, 'day'), false, at(last) + 19 * H)).toBe(false);
    expect(isScheduleDue(last, auto(1, 'day'), false, at(last) + 20 * H)).toBe(true);
  });
  it('weekly and every N days', () => {
    const last = '2026-12-01T00:00:00Z';
    expect(isScheduleDue(last, auto(1, 'week'), false, at('2026-12-07T12:00:00Z'))).toBe(false);
    expect(isScheduleDue(last, auto(1, 'week'), false, at('2026-12-07T20:00:00Z'))).toBe(true);
    expect(isScheduleDue(last, auto(3, 'day'), false, at('2026-12-03T12:00:00Z'))).toBe(false);
    expect(isScheduleDue(last, auto(3, 'day'), false, at('2026-12-03T20:00:00Z'))).toBe(true);
  });
  it('months use the calendar and clamp to month end', () => {
    expect(nextCheckAt('2026-01-31T06:00:00Z', auto(1, 'month'))!.toISOString()).toBe('2026-02-28T06:00:00.000Z');
    expect(nextCheckAt('2026-11-15T06:00:00Z', auto(3, 'month'))!.toISOString()).toBe('2027-02-15T06:00:00.000Z');
    expect(isScheduleDue('2026-11-15T06:00:00Z', auto(1, 'month'), false, at('2026-12-10T00:00:00Z'))).toBe(false);
    expect(isScheduleDue('2026-11-15T06:00:00Z', auto(1, 'month'), false, at('2026-12-15T02:00:00Z'))).toBe(true);
  });
  it('manual never runs on its own; never-checked runs right away', () => {
    expect(isScheduleDue('2020-01-01T00:00:00Z', { mode: 'manual', every: 1, unit: 'day' })).toBe(false);
    expect(isScheduleDue(null, auto(6, 'month'))).toBe(true);
  });
  it('failed checks retry after 5 h even on a monthly schedule', () => {
    const last = '2026-12-01T00:00:00Z';
    expect(isScheduleDue(last, auto(1, 'month'), true, at(last) + 4 * H)).toBe(false);
    expect(isScheduleDue(last, auto(1, 'month'), true, at(last) + 5 * H)).toBe(true);
  });
});

describe('schedule helpers', () => {
  it('validates input', () => {
    expect(normalizeSchedule({ mode: 'auto', every: '2', unit: 'week' })).toEqual(auto(2, 'week'));
    expect(normalizeSchedule({ mode: 'auto', every: 0, unit: 'day' })).toBeNull();
    expect(normalizeSchedule({ mode: 'auto', every: 30, unit: 'month' })).toBeNull();
    expect(normalizeSchedule({ mode: 'auto', every: 1, unit: 'hour' })).toBeNull();
    expect(normalizeSchedule('daily')).toBeNull();
  });
  it('describes schedules', () => {
    expect(describeSchedule(auto(1, 'day'))).toBe('Diario');
    expect(describeSchedule(auto(1, 'month'))).toBe('Mensual');
    expect(describeSchedule(auto(4, 'month'))).toBe('Cada 4 meses');
    expect(describeSchedule(auto(10, 'day'))).toBe('Cada 10 días');
    expect(presetKey(auto(4, 'month'))).toBe('custom');
    expect(presetKey({ mode: 'manual', every: 9, unit: 'week' })).toBe('manual');
  });
});

describe('compareCheck', () => {
  const ok = (price: number | null, stock: boolean | null = true) => ({ ok: true, price, stock });
  it('same / down / up', () => {
    expect(compareCheck({ price: 100, stock: true }, ok(100))).toBe('same');
    expect(compareCheck({ price: 100, stock: true }, ok(89.99))).toBe('down');
    expect(compareCheck({ price: 100, stock: true }, ok(120))).toBe('up');
  });
  it('stock changes and errors', () => {
    expect(compareCheck({ price: 100, stock: true }, ok(100, false))).toBe('out_of_stock');
    expect(compareCheck({ price: 100, stock: false }, ok(100, true))).toBe('back_in_stock');
    expect(compareCheck({ price: null, stock: null }, ok(50))).toBe('new');
    expect(compareCheck({ price: 100, stock: true }, { ok: false, price: 100, stock: true })).toBe('error');
  });
});

describe('price_change alert', () => {
  const alert: Alert = { id: 'a', type: 'price_change', enabled: true, createdAt: '' };
  const base = { productName: 'TV', prevBest: 100, newBest: 90, newBestStore: 'Siman', prevMin: 80, wasInStock: true, isInStock: true };
  const change = (before: number, after: number, storeName = 'Siman'): ListingCheck => ({
    listingId: storeName, storeName, status: after < before ? 'down' : after > before ? 'up' : 'same', before, after,
  });
  it('fires when any store changes price', () => {
    const t = evaluateAlerts([{ ...alert }], { ...base, changes: [change(100, 90), change(200, 200, 'Prado')] });
    expect(t).toHaveLength(1);
    expect(t[0].title).toMatch(/cambió de precio/);
    expect(t[0].body).toBe('Siman: $100 → $90');
  });
  it('stays quiet when nothing changed', () => {
    expect(evaluateAlerts([{ ...alert }], { ...base, changes: [change(100, 100)] })).toHaveLength(0);
    expect(evaluateAlerts([{ ...alert }], base)).toHaveLength(0);
  });
});
