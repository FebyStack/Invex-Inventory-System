import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import { recordExpired, type ExpiredLot } from '@/lib/expired';
import { fmtDay } from '@/lib/format';
import { can } from '@/lib/session';
import { useLoad } from '@/lib/useLoad';
import { ErrorText } from '@/components/Modal';
import CountFirst from '@/components/stock/CountFirst';
import { toast } from '@/components/Toast';

/** Lots past their date that Invex still has in the stock. A button fills in a stock out for the whole lot. */
export default function ExpiredLots() {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(0);
  const { data, error, reload } = useLoad(() => apiJson<{ data: ExpiredLot[] }>('/batches/expired').then((r) => r.data), []);

  async function record(lot: ExpiredLot) {
    setBusy(lot.id);
    try { await recordExpired(lot, navigate); } catch (e: any) { toast(e.message, 'error'); setBusy(0); }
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
