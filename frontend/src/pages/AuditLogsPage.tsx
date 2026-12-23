import { useState } from 'react';
import { apiJson } from '@/lib/api';
import { useLoad } from '@/lib/useLoad';
import { ErrorText, Modal } from '@/components/Modal';
import Select from '@/components/Select';
import { TableSkeletonRows } from '@/components/Skeleton';
import { humanize } from '@/lib/format';

type Audit = {
  id: number; table_name: string; record_id: number | string | null; action: 'INSERT' | 'UPDATE' | 'DELETE';
  old_data: Record<string, unknown> | null; new_data: Record<string, unknown> | null;
  changed_by: number | null; changed_by_name: string | null; changed_at: string;
};
type Filters = { table_name: string; action: string; start_date: string; end_date: string };

const PAGE_SIZE = 25;
const noFilters: Filters = { table_name: '', action: '', start_date: '', end_date: '' };
const TABLES = ['products', 'product_stock', 'orders', 'stock_adjustments', 'users'];
const ACTIONS = ['INSERT', 'UPDATE', 'DELETE'];
const TONE = { INSERT: 'tone-ok', UPDATE: 'tone-warn', DELETE: 'tone-danger' };
const muted = { color: 'var(--fg-4)' };
const pre = {
  margin: 0, padding: 12, maxHeight: '50vh', overflow: 'auto', fontSize: 12, lineHeight: 1.5,
  fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", background: 'var(--bg-2, rgba(127,127,127,.08))', borderRadius: 6,
  whiteSpace: 'pre-wrap' as const, wordBreak: 'break-word' as const,
};

const when = (d: string) => new Date(d).toLocaleString('en-US', {
  year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});

const state = (data: Audit['old_data'], empty: string) =>
  data && Object.keys(data).length > 0 ? JSON.stringify(data, null, 2) : empty;

/** The row-level audit trail (`GET /audit-logs`): who changed which row, with before and after. */
export default function AuditLogsPage() {
  const [draft, setDraft] = useState<Filters>(noFilters);
  const [filters, setFilters] = useState<Filters>(noFilters);
  const [page, setPage] = useState(0);
  const [inspect, setInspect] = useState<Audit | null>(null);

  const logs = useLoad(() => {
    const qs = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE) });
    Object.entries(filters).forEach(([k, v]) => { if (v) qs.set(k, v); });
    return apiJson<any>(`/audit-logs?${qs}`).then((r) => ({ rows: (r.data ?? []) as Audit[], total: (r.count ?? 0) as number }));
  }, [filters, page]);

  const set = (k: keyof Filters) => (e: { target: { value: string } }) => setDraft((f) => ({ ...f, [k]: e.target.value }));
  const apply = () => { setFilters(draft); setPage(0); };
  const reset = () => { setDraft(noFilters); setFilters(noFilters); setPage(0); };

  const rows = logs.data?.rows ?? [];
  const total = logs.data?.total ?? 0;
  const last = Math.min((page + 1) * PAGE_SIZE, total);
  const count = logs.loading ? 'Loading' : logs.error ? '' : `Showing ${total === 0 ? 0 : page * PAGE_SIZE + 1}-${last} of ${total} logs`;

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <div className="header-eyebrow"><span>Audit &middot; Trail</span></div>
          <h1>Audit Logs</h1>
          <p>Immutable record of every insert, update and delete, with the row before and after</p>
        </div>
        <div className="header-actions">
          <button className="btn btn-ghost" onClick={logs.reload}>Refresh</button>
        </div>
      </header>

      <section className="page-shell" style={{ paddingTop: 32 }}>
        <div className="list-toolbar audit-filters" style={{ padding: 0, marginBottom: 16, display: 'grid', gridTemplateColumns: 'minmax(180px, 220px) minmax(180px, 220px) minmax(160px, 200px) minmax(160px, 200px) auto', gap: 12, alignItems: 'end', justifyContent: 'start' }}>
          <Select ariaLabel="Table" value={draft.table_name} onChange={(v) => setDraft((f) => ({ ...f, table_name: v }))}
            options={[{ value: '', label: 'All tables' }, ...TABLES.map((t) => ({ value: t, label: humanize(t) }))]} />
          <Select ariaLabel="Action" value={draft.action} onChange={(v) => setDraft((f) => ({ ...f, action: v }))}
            options={[{ value: '', label: 'All actions' }, ...ACTIONS.map((a) => ({ value: a, label: humanize(a) }))]} />
          <input type="date" className="form-control" title="Start date" aria-label="Start date" value={draft.start_date} onChange={set('start_date')} />
          <input type="date" className="form-control" title="End date" aria-label="End date" value={draft.end_date} onChange={set('end_date')} />
          <div style={{ display: 'flex', gap: 8, justifySelf: 'start' }}>
            <button className="btn btn-primary" onClick={apply}>Apply filters</button>
            <button className="btn btn-ghost" onClick={reset}>Reset</button>
          </div>
        </div>

        <div className="section-head" style={{ padding: '0 0 14px' }}>
          <div><div className="title">Row changes</div><div className="sub">{count}</div></div>
        </div>

        <div className="list-wrap" style={{ padding: 0 }}>
          <div className="table-container">
            <table className="list-table stack-table">
              <thead>
                <tr>
                  <th style={{ width: 170 }}>Timestamp</th><th style={{ width: 160 }}>Target table</th><th style={{ width: 100 }}>Record ID</th>
                  <th style={{ width: 110 }}>Action</th><th>Changed by</th><th style={{ width: 130, textAlign: 'right' }}>State inspector</th>
                </tr>
              </thead>
              <tbody>
                {logs.loading ? <TableSkeletonRows rows={8} cols={[{w:'55%'},{w:70,pill:70},{w:40},{w:'45%'},{w:'75%'},{w:64,right:true}]} />
                  : logs.error ? <tr><td colSpan={6}><ErrorText message={logs.error} onRetry={logs.reload} /></td></tr>
                  : rows.length === 0 ? <tr><td colSpan={6} className="list-loading">No audit records found matching criteria.</td></tr>
                  : rows.map((r) => (
                    <tr key={r.id}>
                      <td className="mono" style={{ color: 'var(--fg-3)', fontSize: 12 }}>{r.changed_at ? when(r.changed_at) : '—'}</td>
                      <td className="mono" data-label="Table" style={{ fontSize: 12 }}>{r.table_name}</td>
                      <td data-label="Record" style={{ color: 'var(--fg-1)' }}>{r.record_id ?? '—'}</td>
                      <td data-label="Action"><span className={`status-badge ${TONE[r.action] ?? 'tone-neutral'}`}>{r.action}</span></td>
                      <td data-label="Changed by"><div>
                        <div style={{ fontSize: 13, color: 'var(--fg-1)' }}>{r.changed_by_name || 'System / Batch'}</div>
                        {r.changed_by && <div style={{ fontSize: 12, ...muted }}>User ID: {r.changed_by}</div>}
                      </div></td>
                      <td style={{ textAlign: 'right' }} data-label="Details">
                        <button className="btn btn-ghost" onClick={() => setInspect(r)}>Inspect diff</button>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>

        <div style={{ margin: '16px 0 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ fontSize: 12, ...muted }}>Page {page + 1}</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn-ghost" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>&larr; Previous</button>
            <button className="btn btn-ghost" disabled={last >= total} onClick={() => setPage((p) => p + 1)}>Next &rarr;</button>
          </div>
        </div>
      </section>

      {inspect && (
        <Modal title={`Record mutation: ${inspect.table_name} (ID: ${inspect.record_id ?? 'N/A'}) - ${inspect.action}`} onClose={() => setInspect(null)} width={900}>
          <div className="modal-body" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16 }}>
            <div>
              <div style={{ marginBottom: 6, fontSize: 12, fontWeight: 600, color: 'var(--danger)' }}>Before (old_data)</div>
              <pre style={pre}>{state(inspect.old_data, '// Prior state was NULL (Record was created via INSERT)')}</pre>
            </div>
            <div>
              <div style={{ marginBottom: 6, fontSize: 12, fontWeight: 600, color: 'var(--success, #34d399)' }}>After (new_data)</div>
              <pre style={pre}>{state(inspect.new_data, '// New state is NULL (Record was removed via DELETE)')}</pre>
            </div>
          </div>
          <div className="modal-footer">
            <button type="button" className="btn btn-ghost" onClick={() => setInspect(null)} autoFocus>Close</button>
          </div>
        </Modal>
      )}
    </>
  );
}
