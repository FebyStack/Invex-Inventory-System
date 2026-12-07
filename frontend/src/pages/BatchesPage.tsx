import { useState } from 'react';
import { apiJson } from '@/lib/api';
import { useLoad } from '@/lib/useLoad';
import { ErrorText } from '@/components/Modal';
import { Skeleton, TableSkeletonRows } from '@/components/Skeleton';
import StatusBadge from '../components/StatusBadge';
import { fmtDate } from '@/lib/format';

// Field names follow GET /api/batches.
type Batch = {
  id: number; batch_no: string | null; product_name: string | null; sku: string | null; quantity: number | null;
  manufacture_date?: string | null; created_at?: string | null; expiry_date: string | null; location_name: string | null;
};
type Status = 'active' | 'expiring' | 'expired';
const FILTERS = [['all', 'All'], ['active', 'Active'], ['expiring', 'Expiring'], ['expired', 'Expired']] as const;


function statusOf(b: Batch): Status {
  if (!b.expiry_date) return 'active';
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const exp = new Date(b.expiry_date); exp.setHours(0, 0, 0, 0);
  const days = Math.floor((exp.getTime() - today.getTime()) / 86400000);
  return days < 0 ? 'expired' : days < 90 ? 'expiring' : 'active';
}

// "Active" means not expired, so it includes expiring batches.
const matches = (filter: string, status: Status) => filter === 'all' || (filter === 'active' ? status !== 'expired' : status === filter);

export default function BatchesPage() {
  const [filter, setFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const { data, error, reload } = useLoad(() => apiJson<any>('/batches').then((r) => (r.data ?? []) as Batch[]), []);

  const batches = (data ?? []).map((b) => ({ ...b, status: statusOf(b) }));
  const q = search.toLowerCase().trim();
  const shown = batches.filter((b) => matches(filter, b.status)
    && (!q || [b.product_name, b.sku, b.batch_no].some((s) => (s || '').toLowerCase().includes(q))));

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <div className="header-eyebrow"><span>Lots &middot; Expiry watch</span></div>
          <h1>Batches</h1>
          <p>Lot numbers, receipt dates, and shelf-life monitoring</p>
        </div>
      </header>

      <section className="page-shell">
        {!data && !error ? (
          <>
            <div className="tab-bar" aria-hidden="true">
              {FILTERS.map(([key, label]) => (
                <button key={key} className={key==='all' ? 'active' : ''} type="button" tabIndex={-1}>
                  {label} <span className="count-pill"><span className="skel" style={{display:'inline-block',width:10,height:10,borderRadius:3,verticalAlign:'middle'}} /></span>
                </button>
              ))}
              <div style={{ flex: 1 }} />
              <div className="search"><Skeleton width={280} height={36} radius={6} /></div>
            </div>
            <div className="list-wrap"><table className="list-table"><thead><tr><th>Batch #</th><th>Product</th><th className="num">Qty</th><th>Manufactured</th><th>Expires</th><th>Loc</th><th>Status</th></tr></thead><tbody><TableSkeletonRows rows={7} cols={[{w:'65%',lines:2},{w:'70%',lines:2},{w:36,right:true},{w:'60%'},{w:'60%'},{w:52},{w:72,pill:72}]} /></tbody></table></div>
          </>
        ) : (
          <>
            <div className="tab-bar">
              {FILTERS.map(([key, label]) => (
                <button key={key} className={filter === key ? 'active' : ''} onClick={() => setFilter(key)}>
                  {label} <span className="count-pill">{batches.filter((b) => matches(key, b.status)).length}</span>
                </button>
              ))}
              <div style={{ flex: 1 }} />
              <div className="search">
                <input type="text" placeholder="Search product or SKU…" aria-label="Search batches" value={search} onChange={(e) => setSearch(e.target.value)} />
                <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>
              </div>
            </div>

            <div className="list-wrap">
              <table className="list-table stack-table">
                <thead>
                  <tr><th>Batch #</th><th>Product</th><th className="num">Qty</th><th>Manufactured</th><th>Expires</th><th>Loc</th><th>Status</th></tr>
                </thead>
                <tbody>
                  {!data && error && <tr><td colSpan={7}><ErrorText message={error} onRetry={reload} /></td></tr>}
                  {data && data.length > 0 && shown.length === 0 && <tr><td colSpan={7} className="list-loading">No batches match the current filter.</td></tr>}
                  {shown.map((b) => (
                    <tr key={b.id}>
                      <td data-label="Batch" className="mono" style={{ fontSize: 12, color: 'var(--fg-2)' }}>{b.batch_no || '—'}</td>
                      <td data-label="Product"><div className="name">{b.product_name || 'Unknown'}</div><div className="sub">{b.sku || ''}</div></td>
                      <td data-label="Qty" className="num">{b.quantity ?? 0}</td>
                      <td data-label="Made" className="muted">{fmtDate(b.manufacture_date || b.created_at)}</td>
                      <td data-label="Expires" className="mono" style={{ fontSize: 12, color: b.status === 'expired' ? 'var(--danger)' : b.status === 'expiring' ? 'var(--warning)' : 'var(--fg-3)' }}>{fmtDate(b.expiry_date)}</td>
                      <td data-label="Location" className="mono" style={{ fontSize: 12, color: 'var(--fg-3)' }}>{b.location_name ? b.location_name.slice(0, 6).toUpperCase() : '—'}</td>
                      <td data-label="Status"><StatusBadge tone={b.status === 'expired' ? 'danger' : b.status === 'expiring' ? 'warn' : 'ok'}>{b.status}</StatusBadge></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {data?.length === 0 && (
                <div className="list-empty">
                  <div className="title">No batches yet</div>
                  <div>New batches appear here when you receive stock.</div>
                </div>
              )}
            </div>
          </>
        )}
      </section>
    </>
  );
}
