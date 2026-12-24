import type { Snapshot, StockProduct } from './offline/db';
import { manilaDay } from './offline/stock.ts';
import type { Saved, SavedItem } from './offline/sync';
import type { Row } from './scan';

// Counting (GET /api/counts). Nobody reads how many there should be before the count is saved: not here either.

export type Task = { product: StockProduct; done: boolean };
/** What this site counts today, what is still to do first. Null: the list on this device is of another day. */
export const tasksOf = ({ counts, products }: Pick<Snapshot, 'counts' | 'products'>): Task[] | null => (counts.day !== manilaDay() ? null
  : counts.items.flatMap(({ product_id, done }) => { const product = products.find((p) => p.id === product_id); return product ? [{ product, done }] : []; })
    .sort((a, b) => Number(a.done) - Number(b.done) || a.product.name.localeCompare(b.product.name)));

/** One product with what was counted. Nothing entered is sent as null, which Invex refuses: it is never 0. */
export const countData = (r: Row, as_used?: boolean, of_transfer?: boolean) => ({ items: [{
  product_id: r.product_id, counted: r.quantity.trim() ? Number(r.quantity) : null, as_used: as_used || undefined, of_transfer, code: r.raw ?? undefined, chosen: r.chosen, label_code: r.label?.code,
}] });

export type CountStatus = 'matched' | 'corrected' | 'waiting' | 'approved' | 'refused' | 'closed' | 'undone';
/** The numbers are null when the product is to be counted again today. */
export type Counted = { counted: number | null; expected: number | null; difference: number | null; reported: number | null; as_used: boolean; status: CountStatus };

/** What Invex answered when it is about a count: one product each. */
export const countOf = (saved: Saved) => ('record' in saved && 'counted' in saved.record.items[0] ? saved.record.items[0] as unknown as Counted & Pick<SavedItem, 'name' | 'on_hand'> : null);

/** The answer to a count, in words. */
export function countText({ counted, expected, difference, reported, as_used, status }: Counted) {
  if (expected === null) return 'Invex has it.'; // it is to be counted again
  return [`You counted ${counted}. Invex expected ${expected}${status === 'matched' ? ' too' : ''}${reported ? `, without ${reported} that ${reported === 1 ? 'waits' : 'wait'} to be written off` : ''}.`,
    status === 'waiting' && 'An admin will check this.',
    status === 'closed' && 'The stock stays as it is: the transfer puts the extra pieces in.',
    status === 'corrected' && (as_used && difference! < 0 ? `Corrected: ${-difference!} recorded as used.` : 'Corrected.')].filter(Boolean).join(' ');
}
