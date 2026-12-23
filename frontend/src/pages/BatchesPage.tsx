import { useState, type FormEvent } from 'react';
import { apiJson } from '@/lib/api';
import { useLoad } from '@/lib/useLoad';
import { useOnline } from '@/lib/online';
import { syncNow } from '@/lib/offline/sync';
import { today } from '@/lib/offline/stock';
import { can } from '@/lib/session';
import { ErrorText, Modal } from '@/components/Modal';
import { toast } from '@/components/Toast';
import { Skeleton, TableSkeletonRows } from '@/components/Skeleton';
import StatusBadge from '../components/StatusBadge';
import { fmtDate } from '@/lib/format';

// Field names follow GET /api/batches.
type Batch = {
  id: number; batch_no: string | null; product_name: string | null; sku: string | null; quantity: number | null;
  manufacture_date?: string | null; created_at?: string | null; expiry_date: string | null; location_name: string | null;
};
type Status = 'active' | 'expiring' | 'expired' | 'needs a date';
const FILTERS = [['all', 'All'], ['active', 'Active'], ['expiring', 'Expiring'], ['expired', 'Expired'], ['needs a date', 'Needs a date']] as const;

function statusOf(b: Batch): Status {
  if (!b.expiry_date) return b.quantity ? 'needs a date' : 'active';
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
  const [changing, setChanging] = useState<Batch | null>(null);
  const corrects = can('stock.correct');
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
                <input type="text" placeholder="Search product or code…" aria-label="Search batches" value={search} onChange={(e) => setSearch(e.target.value)} />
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
                      <td data-label="Site" className="mono" style={{ fontSize: 12, color: 'var(--fg-3)' }}>{b.location_name || '—'}</td>
                      <td data-label="Status"><div className="lot-status"><StatusBadge tone={b.status === 'expired' ? 'danger' : b.status === 'active' ? 'ok' : 'warn'}>{b.status}</StatusBadge>
                        {corrects && <button type="button" className="btn btn-sm btn-ghost" aria-label={`Change the date of lot ${b.batch_no} of ${b.product_name}`} onClick={() => setChanging(b)}>Change the date</button>}</div></td>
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
      {changing && <DateDialog batch={changing} onClose={() => setChanging(null)} onSaved={() => { setChanging(null); reload(); void syncNow(); }} />}
    </>
  );
}

function DateDialog({ batch, onClose, onSaved }: { batch: Batch; onClose: () => void; onSaved: () => void }) {
  const online = useOnline();
  const [date, setDate] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true); setError('');
    try {
      await apiJson(`/batches/${batch.id}/expiry`, { method: 'PUT', body: JSON.stringify({ expiry_date: date, reason }) });
      toast('Date changed');
      onSaved();
    } catch (err: any) { setError(err.message); setSaving(false); }
  }

  return (
    <Modal title="Change the date" onClose={onClose} width={480}>
      <form onSubmit={save}>
        <div className="modal-body">
          <ErrorText message={error} />
          <p style={{ marginBottom: 12 }}>{batch.product_name}, lot {batch.batch_no}, {batch.quantity} at {batch.location_name}. {batch.expiry_date ? `Now it expires ${fmtDate(batch.expiry_date)}.` : 'It has no date yet.'}</p>
          <div className="form-group">
            <label htmlFor="lot-date">Expiry date on the box</label>
            <input id="lot-date" type="date" className="form-control" required autoFocus min="2000-01-01" max="2099-12-31" value={date} onChange={(e) => setDate(e.target.value)} />
            {date && date < today() && <p className="field-hint warn" role="status">This date has passed. Stock out will only take these pieces as expired.</p>}
          </div>
          <div className="form-group">
            <label htmlFor="lot-reason">Why does it change?</label>
            <input id="lot-reason" type="text" className="form-control" required maxLength={500} placeholder="Day and month were swapped" value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          {!online && <p className="field-hint warn" role="status">Changing a date needs the internet.</p>}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={!online || saving}>{saving ? 'Saving…' : 'Change the date'}</button>
        </div>
      </form>
    </Modal>
  );
}
