import { useState } from 'react';
import { changesOf } from '@/lib/activity';
import { apiJson } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { useLoad } from '@/lib/useLoad';
import { ErrorText, Modal } from '@/components/Modal';
import Pager from '@/components/Pager';
import Select from '@/components/Select';
import { TableSkeletonRows } from '@/components/Skeleton';
import StatusBadge from '@/components/StatusBadge';

type Change = {
  id: number; table_name: string; table_label: string; record_id: number | string | null; action: 'INSERT' | 'UPDATE' | 'DELETE'; action_label: string;
  old_data: Record<string, unknown> | null; new_data: Record<string, unknown> | null; changed_by_name: string | null; changed_at: string;
};
type Filters = { table_name: string; action: string; start_date: string; end_date: string };

const PAGE_SIZE = 25;
const noFilters: Filters = { table_name: '', action: '', start_date: '', end_date: '' };
const TONE = { INSERT: 'ok', UPDATE: 'warn', DELETE: 'danger' } as const;

/** What changed in the data itself, line by line, with before and after (`GET /audit-logs`). */
export default function AuditLogsPage() {
  const [filters, setFilters] = useState<Filters>(noFilters);
  const [page, setPage] = useState(0);
  const [seeing, setSeeing] = useState<Change | null>(null);

  const { data, error, loading, reload } = useLoad(() => {
    const qs = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE) });
    Object.entries(filters).forEach(([k, v]) => { if (v) qs.set(k, v); });
    return apiJson<{ data: Change[]; count: number; table_labels: Record<string, string> }>(`/audit-logs?${qs}`);
  }, [filters, page]);
  const setFilter = (k: keyof Filters) => (value: string) => { setFilters((f) => ({ ...f, [k]: value })); setPage(0); };

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <h1>Data changes</h1>
          <p>What was added, changed or deleted, with before and after</p>
        </div>
        <div className="header-actions"><button type="button" className="btn btn-ghost" onClick={reload}>Refresh</button></div>
      </header>

      <section className="page-shell page-pad">
        <div className="log-filters">
          <Select ariaLabel="What" value={filters.table_name} onChange={setFilter('table_name')}
            options={[{ value: '', label: 'Everything' }, ...Object.entries(data?.table_labels ?? {}).map(([value, label]) => ({ value, label }))]} />
          <Select ariaLabel="Change" value={filters.action} onChange={setFilter('action')}
            options={[{ value: '', label: 'All changes' }, { value: 'INSERT', label: 'Added' }, { value: 'UPDATE', label: 'Changed' }, { value: 'DELETE', label: 'Deleted' }]} />
          <label>From <input type="date" className="form-control" value={filters.start_date} onChange={(e) => setFilter('start_date')(e.target.value)} /></label>
          <label>To <input type="date" className="form-control" value={filters.end_date} onChange={(e) => setFilter('end_date')(e.target.value)} /></label>
        </div>
        <ErrorText message={error} onRetry={reload} />

        {(data || !error) && (
          <table className="list-table stack-table log-table">
            <thead><tr><th>When</th><th>What</th><th>Change</th><th>By</th><th className="right">Before and after</th></tr></thead>
            <tbody>
              {loading ? <TableSkeletonRows rows={8} cols={[{ w: '55%' }, { w: '50%' }, { w: 70, pill: 70 }, { w: '45%' }, { w: 64, right: true }]} />
                : data?.data.map((r) => (
                  <tr key={r.id}>
                    <td>{fmtDateTime(r.changed_at)}</td>
                    <td data-label="What"><div><div className="name">{r.table_label}</div>{r.record_id && <div className="sub">no. {r.record_id}</div>}</div></td>
                    <td data-label="Change"><StatusBadge tone={TONE[r.action]}>{r.action_label}</StatusBadge></td>
                    <td data-label="By">{r.changed_by_name || 'Invex itself'}</td>
                    <td className="right" data-label="Before and after"><button type="button" className="btn btn-sm btn-ghost" aria-label={`See the change of ${r.table_label} no. ${r.record_id}`} onClick={() => setSeeing(r)}>See</button></td>
                  </tr>
                ))}
            </tbody>
          </table>
        )}
        {!loading && data?.data.length === 0 && <div className="list-empty"><div className="title">{Object.values(filters).some(Boolean) ? 'Nothing matches these filters' : 'Nothing yet'}</div></div>}
        <Pager page={page} total={data?.count ?? 0} size={PAGE_SIZE} onPage={setPage} />
      </section>

      {seeing && (
        <Modal title={`${seeing.table_label} no. ${seeing.record_id}: ${seeing.action_label.toLowerCase()}`} onClose={() => setSeeing(null)} width={720}>
          <div className="modal-body">
            <table className="list-table stack-table change-table">
              <thead><tr><th>Field</th><th>Before</th><th>After</th></tr></thead>
              <tbody>{changesOf(seeing.old_data, seeing.new_data).map(([field, before, after]) => (
                <tr key={field}><td className="name">{field}</td><td data-label="Before">{before}</td><td data-label="After">{after}</td></tr>
              ))}</tbody>
            </table>
          </div>
          <div className="modal-footer"><button type="button" className="btn btn-ghost" onClick={() => setSeeing(null)}>Close</button></div>
        </Modal>
      )}
    </>
  );
}
