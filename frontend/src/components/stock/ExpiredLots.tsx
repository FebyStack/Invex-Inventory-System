import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import { fmtDay } from '@/lib/format';
import type { Pieces } from '@/lib/offline/db';
import { putDraft } from '@/lib/offline/drafts';
import { touchList } from '@/lib/offline/leftList';
import { chooseSite, getSync, syncNow } from '@/lib/offline/sync';
import { addBox } from '@/lib/scan';
import { can } from '@/lib/session';
import { useLoad } from '@/lib/useLoad';
import { ErrorText } from '@/components/Modal';
import CountFirst from '@/components/stock/CountFirst';
import { toast } from '@/components/Toast';
import { emptyList } from '@/pages/ScanPage';

/** GET /api/batches/expired. `left`: without what somebody reported already. The numbers are null while the product is still to be counted today. */
type ExpiredLot = { id: number; product_id: number; location_id: number; batch_no: string; expiry: string; quantity: Pieces; reported: Pieces; left: Pieces; product_name: string; location_name: string };

/** Lots past their date that Invex still has in the stock. A button fills in a stock out for the whole lot. */
export default function ExpiredLots() {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(0);
  const { data, error, reload } = useLoad(() => apiJson<{ data: ExpiredLot[] }>('/batches/expired').then((r) => r.data), []);

  async function record(lot: ExpiredLot) {
    setBusy(lot.id);
    try {
      if (can('sites.all') && getSync().snapshot?.site.id !== lot.location_id) await chooseSite(lot.location_id);
      else await syncNow();
      const product = getSync().snapshot?.products.find((p) => p.id === lot.product_id);
      if (!product) throw new Error('This device does not have this product yet. Try again in a moment.');
      const key = `stock_out ${lot.location_id}`; // as ScanPage keeps it
      const [row] = addBox([], { product, raw: null, barcode: null, lot: null, expiry: null, count: null }, { out: true });
      if (product.is_controlled) toast(`This is a controlled product: scan its barcode, then choose lot ${lot.batch_no}.`);
      putDraft(key, () => ({ ...emptyList, reason: 'expired', started: Date.now(),
        rows: product.is_controlled ? [] : [{ ...row, quantity: String(lot.left), lot: { id: lot.id, lot: lot.batch_no, expiry: lot.expiry, quantity: lot.quantity } }] }));
      touchList(key);
      navigate('/scan/out');
    } catch (e: any) { toast(e.message, 'error'); setBusy(0); }
  }

  if (error) return <ErrorText message={error} onRetry={reload} />;
  if (!data?.length) return null;
  return (
    <section className="expired-lots" aria-labelledby="expired-title">
      <h2 id="expired-title">Expired</h2>
      <p className="field-hint">Invex still has these in the stock. Take them off the shelf{can('stock.move') && ', then record them as expired'}.</p>
      <ul>
        {data.map((lot) => (
          <li key={lot.id}>
            <div>
              <b>{lot.product_name}</b>, lot {lot.batch_no}
              <div className="sub">Expired {fmtDay(lot.expiry)}{can('sites.all') && ` · ${lot.location_name}`} · {lot.quantity === null ? <CountFirst id={lot.product_id} /> : `${lot.quantity} in stock`}</div>
              {!!lot.reported && <div className="sub">{lot.reported} {lot.reported === 1 ? 'waits' : 'wait'} for an admin already</div>}
            </div>
            {can('stock.move') && !!lot.left && <button type="button" className="btn btn-secondary" disabled={!!busy} aria-label={`Record as expired: ${lot.product_name}, lot ${lot.batch_no}`} onClick={() => record(lot)}>{busy === lot.id ? 'Opening…' : 'Record as expired'}</button>}
          </li>
        ))}
      </ul>
    </section>
  );
}
