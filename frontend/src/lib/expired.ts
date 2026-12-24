import type { NavigateFunction } from 'react-router-dom';
import { toast } from '@/components/Toast';
import type { Pieces } from './offline/db';
import { putDraft } from './offline/drafts';
import { touchList } from './offline/leftList';
import { chooseSite, getSync, syncNow } from './offline/sync';
import { can } from './session';
import { emptyList, withExpired, withLot, type StockList } from './stockList';

/** GET /api/batches/expired. `left`: without what somebody reported already. The numbers are null while the product is still to be counted today. */
export type ExpiredLot = { id: number; product_id: number; location_id: number; batch_no: string; expiry: string; quantity: Pieces; reported: Pieces; left: Pieces; product_name: string; location_name: string };

/** Opens a stock out with the whole lot on it. */
export async function recordExpired(lot: ExpiredLot, navigate: NavigateFunction) {
  if (can('sites.all') && getSync().snapshot?.site.id !== lot.location_id) await chooseSite(lot.location_id);
  else await syncNow();
  const product = getSync().snapshot?.products.find((p) => p.id === lot.product_id);
  if (!product) throw new Error('This device does not have this product yet. Try again in a moment.');
  const key = `stock_out ${lot.location_id}`; // as ScanPage keeps it
  if (product.is_controlled) toast(`This is a controlled product: scan its barcode, then choose lot ${lot.batch_no}.`);
  putDraft<StockList>(key, (f = emptyList) => (product.is_controlled ? withExpired(f, (rows) => rows)
    : withLot(f, product, { id: lot.id, lot: lot.batch_no, expiry: lot.expiry, quantity: lot.quantity }, lot.left!)));
  touchList(key);
  navigate('/scan/out');
}
