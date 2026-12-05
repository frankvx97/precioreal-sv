import type { Alert, AlertType, ListingCheck } from './types';

export interface AlertContext {
  productName: string;
  /** Best in-stock price before this check */
  prevBest: number | null;
  /** Best in-stock price after this check */
  newBest: number | null;
  newBestStore: string | null;
  /** Lowest price ever observed BEFORE this check */
  prevMin: number | null;
  /** Was any listing in stock before / after */
  wasInStock: boolean;
  isInStock: boolean;
  /** Per-store results of this check (for "any change" alerts) */
  changes?: ListingCheck[];
}

export interface Triggered {
  alert: Alert;
  title: string;
  body: string;
}

const money = (n: number) =>
  '$' + n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });

export function describeAlert(a: Pick<Alert, 'type' | 'value' | 'basePrice'>): string {
  switch (a.type) {
    case 'drop_amount':
      return `Baja de ${money(a.value ?? 0)} o más` + (a.basePrice ? ` (desde ${money(a.basePrice)})` : '');
    case 'drop_percent':
      return `Baja de ${a.value ?? 0}% o más` + (a.basePrice ? ` (desde ${money(a.basePrice)})` : '');
    case 'target':
      return `Precio igual o menor a ${money(a.value ?? 0)}`;
    case 'new_low':
      return 'Nuevo mínimo histórico';
    case 'back_in_stock':
      return 'Vuelve a estar disponible';
    case 'price_change':
      return 'Cualquier cambio de precio (sube o baja)';
  }
}

export const ALERT_TYPES: { type: AlertType; label: string; needsValue: boolean; unit?: '$' | '%' }[] = [
  { type: 'drop_amount', label: 'Baja de $', needsValue: true, unit: '$' },
  { type: 'drop_percent', label: 'Baja de %', needsValue: true, unit: '%' },
  { type: 'target', label: 'Precio objetivo', needsValue: true, unit: '$' },
  { type: 'new_low', label: 'Mínimo histórico', needsValue: false },
  { type: 'back_in_stock', label: 'Vuelve a haber stock', needsValue: false },
  { type: 'price_change', label: 'Cualquier cambio de precio', needsValue: false },
];

/**
 * Evaluates alerts after a price check. Mutates the alerts that fire (lastTriggered*, and rebases
 * drop alerts so the next notification needs another drop of the same size).
 * Drop alerts also rebase upward when the price rises above the base, so "baja de $100" always
 * means $100 below the most recent reference instead of an old, lower price.
 */
export function evaluateAlerts(alerts: Alert[], ctx: AlertContext, now = new Date()): Triggered[] {
  const out: Triggered[] = [];
  const { newBest, prevBest } = ctx;
  const where = ctx.newBestStore ? ` en ${ctx.newBestStore}` : '';
  for (const a of alerts) {
    if (!a.enabled) continue;
    const fire = (title: string, body: string) => {
      a.lastTriggeredAt = now.toISOString();
      a.lastTriggeredPrice = newBest;
      out.push({ alert: a, title, body });
    };
    switch (a.type) {
      case 'drop_amount':
      case 'drop_percent': {
        if (newBest == null) break;
        if (a.basePrice == null) {
          a.basePrice = newBest;
          break;
        }
        const threshold =
          a.type === 'drop_amount' ? a.basePrice - (a.value ?? 0) : a.basePrice * (1 - (a.value ?? 0) / 100);
        if (newBest <= threshold + 0.004) {
          const diff = a.basePrice - newBest;
          fire(
            `⬇️ ${ctx.productName} bajó ${money(diff)}`,
            `Ahora ${money(newBest)}${where} (antes ${money(a.basePrice)}, -${Math.round((diff / a.basePrice) * 100)}%).`,
          );
          a.basePrice = newBest;
        } else if (newBest > a.basePrice) {
          a.basePrice = newBest;
        }
        break;
      }
      case 'target': {
        if (newBest == null || a.value == null) break;
        const crossed = newBest <= a.value && (prevBest == null || prevBest > a.value || a.lastTriggeredPrice == null);
        const lowerAgain = newBest <= a.value && a.lastTriggeredPrice != null && newBest < a.lastTriggeredPrice - 0.004;
        if (crossed || lowerAgain) {
          fire(`🎯 ${ctx.productName} llegó a tu precio objetivo`, `Ahora ${money(newBest)}${where} (objetivo ${money(a.value)}).`);
        } else if (newBest > a.value) {
          // Reset so it fires again next time it crosses below.
          a.lastTriggeredPrice = null;
        }
        break;
      }
      case 'new_low': {
        if (newBest == null || ctx.prevMin == null) break;
        if (newBest < ctx.prevMin - 0.004) {
          fire(
            `📉 Mínimo histórico: ${ctx.productName}`,
            `${money(newBest)}${where}. El mínimo anterior era ${money(ctx.prevMin)}.`,
          );
        }
        break;
      }
      case 'price_change': {
        const moved = (ctx.changes ?? []).filter((c) => c.before != null && c.after != null && Math.abs(c.after - c.before) >= 0.01);
        if (!moved.length) break;
        const lines = moved.map((c) => `${c.storeName}: ${money(c.before!)} → ${money(c.after!)}`);
        const down = moved.every((c) => c.after! < c.before!);
        const up = moved.every((c) => c.after! > c.before!);
        fire(`${down ? '⬇️' : up ? '⬆️' : '↕️'} ${ctx.productName} cambió de precio`, lines.join('\n'));
        break;
      }
      case 'back_in_stock': {
        if (!ctx.wasInStock && ctx.isInStock) {
          fire(`✅ ${ctx.productName} volvió a estar disponible`, newBest != null ? `Precio: ${money(newBest)}${where}.` : '');
        }
        break;
      }
    }
  }
  return out;
}
