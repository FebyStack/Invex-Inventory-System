import type { StockProduct } from './offline/db';
import type { Reason } from './offline/stock';
import type { Sent } from './offline/unanswered';
import { addBox, type Row } from './scan.ts';

/**
 * A stock in or stock out that is being made. `expired`: found among the boxes of another reason. They become the next record, because
 * one record has one reason. `same`: product → the expiry date somebody said its next boxes have too. `started`: when the first box came
 * on the list.
 */
export type StockList = { rows: Row[]; reason: Reason; note: string; expired: Row[]; same: Record<number, string>; started: number; sent?: Sent };
export const emptyList: StockList = { rows: [], reason: 'used', note: '', expired: [], same: {}, started: 0 };
export const startOf = (f: StockList) => (f.rows.length + f.expired.length ? f.started : Date.now());

/** Puts expired pieces on the list of a stock out. What is on it with another reason, or was sent already, goes first. */
export const withExpired = (f: StockList, add: (rows: Row[]) => Row[]): StockList => ({ ...f, started: startOf(f),
  ...(f.sent || (f.rows.length && f.reason !== 'expired') ? { expired: add(f.expired) } : { reason: 'expired', rows: add(f.rows) }) });

/** A whole expired lot on the list, once. */
export function withLot(f: StockList, product: StockProduct, lot: NonNullable<Row['lot']>, quantity: number) {
  if ([...f.rows, ...f.expired].some((r) => r.lot?.id === lot.id)) return f;
  const [row] = addBox([], { product, raw: null, barcode: null, lot: null, expiry: null, count: null }, { out: true });
  return withExpired(f, (rows) => [{ ...row, lot, quantity: String(quantity) }, ...rows]);
}
