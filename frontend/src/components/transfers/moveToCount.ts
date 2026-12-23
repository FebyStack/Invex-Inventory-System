import { putDraft } from '@/lib/offline/drafts';
import { touchList } from '@/lib/offline/leftList';
import type { Row } from '@/lib/scan';
import type { Incoming } from '@/lib/transfers';

/** Rows of a stock in that are this transfer become its count, so that nobody scans them twice. Gives the rows that stay. */
export function moveToCount(siteId: number, t: Incoming, rows: Row[]) {
  const key = `transfer_receive ${siteId} ${t.key}`; // as ReceivePage keeps it
  const goes = rows.filter((r) => !r.label && t.product_ids.includes(r.product_id));
  putDraft<{ rows: Row[]; started: number }>(key, (f) => ({ rows: [...goes.map((r) => ({ ...r, error: undefined })), ...f?.rows ?? []], started: Date.now() }));
  touchList(key);
  return rows.filter((r) => !goes.includes(r));
}
