import { describe, expect, it } from 'vitest';
import { evaluateAlerts } from '../shared/alerts';
import type { Alert } from '../shared/types';

const alert = (a: Partial<Alert>): Alert => ({ id: 'x', type: 'drop_amount', enabled: true, createdAt: '', ...a });
const ctx = (prevBest: number | null, newBest: number | null, extra = {}) => ({
  productName: 'TV', prevBest, newBest, newBestStore: 'Siman', prevMin: 900, wasInStock: true, isInStock: true, ...extra,
});

describe('drop_amount (Newegg style)', () => {
  it('ignores a $10 drop when the alert is $100', () => {
    const a = alert({ value: 100, basePrice: 1000 });
    expect(evaluateAlerts([a], ctx(1000, 990))).toHaveLength(0);
  });
  it('fires on a $100+ drop and rebases', () => {
    const a = alert({ value: 100, basePrice: 1000 });
    const t = evaluateAlerts([a], ctx(1000, 880));
    expect(t).toHaveLength(1);
    expect(t[0].title).toMatch(/bajó \$120/);
    expect(a.basePrice).toBe(880);
    // Same price next day → no repeat
    expect(evaluateAlerts([a], ctx(880, 880))).toHaveLength(0);
  });
  it('accumulates small drops until the threshold', () => {
    const a = alert({ value: 100, basePrice: 1000 });
    expect(evaluateAlerts([a], ctx(1000, 960))).toHaveLength(0);
    expect(evaluateAlerts([a], ctx(960, 899))).toHaveLength(1);
  });
  it('rebases upward when the price rises', () => {
    const a = alert({ value: 100, basePrice: 1000 });
    evaluateAlerts([a], ctx(1000, 1200));
    expect(a.basePrice).toBe(1200);
    expect(evaluateAlerts([a], ctx(1200, 1050))).toHaveLength(1);
  });
});

describe('other alert types', () => {
  it('percent', () => {
    expect(evaluateAlerts([alert({ type: 'drop_percent', value: 10, basePrice: 1000 })], ctx(1000, 905))).toHaveLength(0);
    expect(evaluateAlerts([alert({ type: 'drop_percent', value: 10, basePrice: 1000 })], ctx(1000, 899))).toHaveLength(1);
  });
  it('target fires once when crossing, again only if lower', () => {
    const a = alert({ type: 'target', value: 2000 });
    expect(evaluateAlerts([a], ctx(2100, 1990))).toHaveLength(1);
    expect(evaluateAlerts([a], ctx(1990, 1990))).toHaveLength(0);
    expect(evaluateAlerts([a], ctx(1990, 1950))).toHaveLength(1);
  });
  it('new low', () => {
    expect(evaluateAlerts([alert({ type: 'new_low' })], ctx(950, 899))).toHaveLength(1);
    expect(evaluateAlerts([alert({ type: 'new_low' })], ctx(950, 900))).toHaveLength(0);
  });
  it('back in stock', () => {
    expect(evaluateAlerts([alert({ type: 'back_in_stock' })], ctx(null, 1000, { wasInStock: false }))).toHaveLength(1);
  });
  it('disabled alerts never fire', () => {
    expect(evaluateAlerts([alert({ value: 1, basePrice: 1000, enabled: false })], ctx(1000, 500))).toHaveLength(0);
  });
});
