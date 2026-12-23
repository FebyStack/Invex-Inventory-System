import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import { Skeleton } from '@/components/Skeleton';
import Select from '@/components/Select';
import { changeText, movementLabel, sourceOf, type Movement } from '@/lib/movements';
import { useLoad } from '@/lib/useLoad';
import { ErrorText } from '@/components/Modal';
import { fmtDateTime, fullName } from '@/lib/format';

function matchesType(filter: string, src: string) {
  if (filter === 'ORDER') return src.includes('ORDER') || src.includes('STOCK');
  if (filter === 'ADJUSTMENT') return src === 'ADJUSTMENT';
  if (filter === 'TRANSFER') return src.includes('TRANSFER');
  return true;
}

/** Everything that changed the stock of one product (?product_id=N). Opened from Products and from the product. */
export default function StockHistoryPage() {
  const [params] = useSearchParams();
  const productId = params.get('product_id');
  const navigate = useNavigate();
  const [type, setType] = useState('');
  const product = useLoad(() => (productId ? apiJson<any>(`/products/${encodeURIComponent(productId)}`).then((r) => r.data) : Promise.resolve(null)), [productId]);
  const history = useLoad(() => (productId ? apiJson<any>(`/products/${encodeURIComponent(productId)}/history`).then((r) => (r.data ?? []) as Movement[]) : Promise.resolve([])), [productId]);

  const shown = (history.data ?? []).filter((m) => !type || matchesType(type, sourceOf(m)));
  const error = history.error || product.error;

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <h1>Stock history</h1>
          <p>Everything that changed the stock of a product</p>
        </div>
      </header>

      <section className="stock-history-page page-pad">
        <div className="history-header">
          <button className="back-btn" onClick={() => (window.history.state?.idx ? navigate(-1) : navigate('/products'))} title="Go back" aria-label="Go back">
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M19 12H5M12 19l-7-7 7-7" /></svg>
          </button>
          <div className="product-info">
            <h2>{product.data ? fullName(product.data) : (productId && product.loading ? <span className="skel" style={{display:'inline-block',width:220,height:22,borderRadius:6,verticalAlign:'middle'}} /> : '—')}</h2>
            <div className="sku">{product.data ? product.data.sku : ''}</div>
          </div>
        </div>

        <div className="filter-bar">
          <Select
            style={{ maxWidth: 180 }}
            ariaLabel="Movement type"
            value={type}
            onChange={setType}
            options={[
              { value: '', label: 'All types' },
              { value: 'ORDER', label: 'Stock in and out' },
              { value: 'ADJUSTMENT', label: 'Counts, write-offs and corrections' },
              { value: 'TRANSFER', label: 'Transfers' },
            ]}
          />
        </div>

        {history.loading && !history.data ? <div style={{padding:'16px 0'}} aria-hidden="true">{Array.from({length:5}).map((_,i)=><div key={i} style={{display:'grid',gridTemplateColumns:'60px 1fr',gap:16,padding:'16px 0',borderBottom:'1px solid var(--border)'}}><Skeleton width={44} height={44} radius={8} /><div><Skeleton width="45%" height={12} style={{marginBottom:10}} /><Skeleton width="70%" height={12} style={{marginBottom:8}} /><Skeleton width="30%" height={10} /></div></div>)}</div> : error ? <ErrorText message={error} onRetry={() => { history.reload(); product.reload(); }} />
          : !productId ? <div className="empty-state">Choose a product on <Link to="/products">Products</Link> first, then press its history.</div>
          : shown.length === 0 ? <div className="empty-state">{type ? 'Nothing of this kind yet.' : 'Nothing has changed the stock of this product yet.'}</div> : (
          <div className="timeline">
            {shown.map((m) => {
              const src = sourceOf(m);
              const positive = Number(m.quantity_change) > 0;
              const dot = src === 'ADJUSTMENT' ? 'dot-adjustment' : positive ? 'dot-in' : 'dot-out';
              const date = new Date(m.movement_date);
              return (
                <div className="timeline-item" key={`${src}-${m.movement_id}`}>
                  <div className={`timeline-dot ${dot}`} />
                  <div className="timeline-row">
                    <div className="timeline-main">
                      <div className="timeline-type">{movementLabel(m)}</div>
                      <div className="timeline-meta">
                        <span>{fmtDateTime(date)}</span>
                        <span>{m.location_name || '-'}</span>
                        {m.performed_by && <span>by {m.performed_by}</span>}
                      </div>
                      {m.notes && <div className="timeline-notes">{m.notes}</div>}
                    </div>
                    <div className={`timeline-qty ${positive ? 'positive' : 'negative'}`}>{changeText(m)}</div>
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
