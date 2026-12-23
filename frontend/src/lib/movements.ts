/** GET /api/products/:id/history. The number is null for who still has to count the product, when more was taken than there was. */
export type Movement = {
  movement_id: number; movement_date: string; quantity_change: number | string | null; source_type: string | null;
  notes: string | null; location_name: string | null; performed_by: string | null; reason_code: string | null;
};

const LABELS: Record<string, string> = {
  STOCK_IN: 'Stock in', STOCK_OUT: 'Stock out', ADJUSTMENT: 'Correction', TRANSFER: 'Transfer', TRANSFER_IN: 'Transfer received', TRANSFER_OUT: 'Transfer sent',
};
export const sourceOf = (m: Pick<Movement, 'source_type'>) => (m.source_type ?? '').toUpperCase();
export function movementLabel(m: Pick<Movement, 'source_type' | 'quantity_change'> & { reason_code?: string | null }) {
  const source = sourceOf(m);
  if (m.reason_code === 'COUNT') return 'Count';
  if (m.reason_code === 'DAMAGED' || m.reason_code === 'EXPIRED') return 'Write-off';
  if (source === 'ORDER') return Number(m.quantity_change) > 0 ? LABELS.STOCK_IN : LABELS.STOCK_OUT;
  return LABELS[source] ?? 'Stock changed';
}
/** "+5", "−3", or a dash when the number is not told. */
export const changeText = ({ quantity_change }: Pick<Movement, 'quantity_change'>) => (quantity_change === null ? '—' : `${Number(quantity_change) < 0 ? '−' : '+'}${Math.abs(Number(quantity_change))}`);
