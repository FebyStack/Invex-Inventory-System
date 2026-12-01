import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import { useLoad } from '@/lib/useLoad';

// Field names follow GET /api/products/:id/history (stock_movements view).
type Movement = {
  movement_id: number; movement_date: string; quantity_change: number | string; source_type: string | null;
  notes: string | null; location_name: string | null; performed_by: string | null;
};

const LABELS: Record<string, string> = {
  ORDER: 'Stock Order', STOCK_IN: 'Stock In', STOCK_OUT: 'Stock Out', ADJUSTMENT: 'Adjustment',
  TRANSFER: 'Transfer', TRANSFER_IN: 'Transfer In', TRANSFER_OUT: 'Transfer Out',
};

function matchesType(filter: string, src: string) {
  if (filter === 'ORDER') return src.includes('ORDER') || src.includes('STOCK');
  if (filter === 'ADJUSTMENT') return src === 'ADJUSTMENT';
  if (filter === 'TRANSFER') return src.includes('TRANSFER');
  return true;
}

/** Full movement timeline for one product, opened from "View History" on the Products page (?product_id=N). */
export default function StockHistoryPage() {
  const [params] = useSearchParams();
  const productId = params.get('product_id');
  const navigate = useNavigate();
  const [type, setType] = useState('');
  const product = useLoad(() => (productId ? apiJson<any>(`/products/${encodeURIComponent(productId)}`).then((r) => r.data) : Promise.resolve(null)), [productId]);
  const history = useLoad(() => (productId ? apiJson<any>(`/products/${encodeURIComponent(productId)}/history`).then((r) => (r.data ?? []) as Movement[]) : Promise.resolve([])), [productId]);

  const shown = (history.data ?? []).filter((m) => !type || matchesType(type, (m.source_type || '').toUpperCase()));
  const status = !productId ? 'No product specified. Go back and click "View History" on a product.'
    : history.error ? history.error
    : !history.data ? 'Loading history…'
    : shown.length === 0 ? 'No stock movements found for this product.' : '';

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <h1>Stock History</h1>
          <p>Full movement timeline for a product</p>
        </div>
      </header>

      <section className="stock-history-page" style={{ padding: '0 32px' }}>
        <div className="history-header">
          <button className="back-btn" onClick={() => navigate(-1)} title="Go back" aria-label="Go back">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M19 12H5M12 19l-7-7 7-7" /></svg>
          </button>
          <div className="product-info">
            <h2>{product.data?.name ?? (productId && product.loading ? 'Loading…' : '—')}</h2>
            <div className="sku">{product.data ? product.data.current_sku || product.data.sku : ''}</div>
          </div>
        </div>

        <div className="filter-bar">
          <select className="form-control" style={{ maxWidth: 160, height: 32, fontSize: 12 }} aria-label="Movement type" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">All types</option>
            <option value="ORDER">Orders</option>
            <option value="ADJUSTMENT">Adjustments</option>
            <option value="TRANSFER">Transfers</option>
          </select>
        </div>

        {status ? <div className="empty-state" role={history.error ? 'alert' : undefined}>{status}</div> : (
          <div className="timeline">
            {shown.map((m) => {
              const src = (m.source_type || '').toUpperCase();
              const qty = Number(m.quantity_change) || 0;
              const dot = src === 'ORDER' || src === 'STOCK_IN' ? 'dot-in' : src === 'STOCK_OUT' ? 'dot-out' : 'dot-adjustment';
              const date = new Date(m.movement_date);
              return (
                <div className="timeline-item" key={`${src}-${m.movement_id}`}>
                  <div className={`timeline-dot ${dot}`} />
                  <div className="timeline-row">
                    <div className="timeline-main">
                      <div className="timeline-type">{LABELS[src] || src}</div>
                      <div className="timeline-meta">
                        <span>{date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} at {date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                        <span>{m.location_name || '-'}</span>
                        {m.performed_by && <span>by {m.performed_by}</span>}
                      </div>
                      {m.notes && <div className="timeline-notes">{m.notes}</div>}
                    </div>
                    <div className={`timeline-qty ${qty > 0 ? 'positive' : 'negative'}`}>{qty > 0 ? '+' : ''}{qty}</div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </>
  );
}
