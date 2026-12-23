import { useEffect, useState } from 'react';
import { aboutOf, detailsText, thingOf } from '@/lib/activity';
import { apiJson } from '@/lib/api';
import { useLoad } from '@/lib/useLoad';
import { ErrorText } from '@/components/Modal';
import Select from '@/components/Select';
import { TableSkeletonRows } from '@/components/Skeleton';
import StatusBadge, { type Tone } from '@/components/StatusBadge';
import { fmtDateTime, roleLabel } from '@/lib/format';

type Log = {
  id: number; user_id: number | null; username: string | null; full_name: string | null; role: string | null; device_name: string | null;
  action: string; /** Its name in words. */ action_label: string; entity_type: string | null; entity_id: number | string | null; details: unknown;
  location_name: string | null; created_at: string;
};
type Filters = { user_id: string; action: string; entity_type: string; start_date: string; end_date: string };

const PAGE_SIZE = 50;
const noFilters: Filters = { user_id: '', action: '', entity_type: '', start_date: '', end_date: '' };

function toneOf(action: string): Tone {
  if (/^(DELETE|REMOVE|VOID|PIN_WRONG|PIN_LOCKED|SECURITY|REFUSE)/.test(action)) return 'danger';
  if (/^(CREATE|IMPORT|RESTORE|RECEIVE)/.test(action)) return 'ok';
  return /^(UPDATE|CHANGE|SET|UNDO|REVERSE|CANCEL|STOCK)/.test(action) ? 'warn' : 'neutral';
}

/** Who did what, and when: every action, filterable and paged. */
export default function ActivityLogPage() {
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<Filters>(noFilters);
  const [page, setPage] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => { setSearch(searchInput.trim()); setPage(0); }, 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  const facets = useLoad(() => Promise.all([apiJson<any>('/users'), apiJson<any>('/activity-logs/facets')])
    .then(([u, f]) => ({
      users: u.data as { id: number; username: string; full_name: string | null }[],
      actions: f.data.action_labels as Record<string, string>,
      things: f.data.entity_types as string[],
    })), []);

  const logs = useLoad(() => {
    const qs = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE) });
    Object.entries({ search, ...filters }).forEach(([k, val]) => { if (val) qs.set(k, val); });
    return apiJson<any>(`/activity-logs?${qs}`).then((r) => (r.data ?? []) as Log[]);
  }, [search, filters, page]);

  const setFilter = (k: keyof Filters) => (value: string) => { setFilters((f) => ({ ...f, [k]: value })); setPage(0); };
  const byName = (options: { value: string; label: string }[]) => options.sort((a, b) => a.label.localeCompare(b.label));
  const rows = logs.data ?? [];

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <h1>Activity</h1>
          <p>Who did what, and when</p>
        </div>
        <div className="header-actions"><button type="button" className="btn btn-ghost" onClick={logs.reload}>Refresh</button></div>
      </header>

      <section className="page-shell page-pad">
        <div className="log-filters">
          <input type="search" className="form-control" placeholder="Search" aria-label="Search" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} />
          <Select ariaLabel="Person" value={filters.user_id} onChange={setFilter('user_id')}
            options={[{ value: '', label: 'Everyone' }, ...(facets.data?.users.map((u) => ({ value: String(u.id), label: `${u.full_name || u.username} (${u.username})` })) ?? [])]} />
          <Select ariaLabel="Action" value={filters.action} onChange={setFilter('action')}
            options={[{ value: '', label: 'All actions' }, ...byName(Object.entries(facets.data?.actions ?? {}).map(([value, label]) => ({ value, label })))]} />
          <Select ariaLabel="About" value={filters.entity_type} onChange={setFilter('entity_type')}
            options={[{ value: '', label: 'About anything' }, ...byName(facets.data?.things.map((value) => ({ value, label: thingOf(value) })) ?? [])]} />
          <label>From <input type="date" className="form-control" value={filters.start_date} onChange={(e) => setFilter('start_date')(e.target.value)} /></label>
          <label>To <input type="date" className="form-control" value={filters.end_date} onChange={(e) => setFilter('end_date')(e.target.value)} /></label>
        </div>
        <ErrorText message={logs.error || facets.error} onRetry={() => { logs.reload(); facets.reload(); }} />

        {(logs.data || !logs.error) && (
          <table className="list-table stack-table log-table">
            <thead><tr><th>When</th><th>Who</th><th>Action</th><th>About</th><th>Details</th><th>Site</th></tr></thead>
            <tbody>
              {logs.loading ? <TableSkeletonRows rows={8} cols={[{ w: '70%' }, { w: '55%', lines: 2 }, { w: 90, pill: 90 }, { w: '60%', lines: 2 }, { w: '80%' }, { w: '50%' }]} />
                : rows.map((r) => {
                  const [about, more] = aboutOf(r);
                  return (
                    <tr key={r.id}>
                      <td>{fmtDateTime(r.created_at)}</td>
                      <td data-label="Who"><div><div className="name">{r.full_name || r.username || (r.user_id ? `Person ${r.user_id}` : r.device_name || 'Not known')}</div>{r.role && <div className="sub">{roleLabel(r.role)}</div>}</div></td>
                      <td data-label="Action"><StatusBadge tone={toneOf(r.action)}>{r.action_label}</StatusBadge></td>
                      <td data-label="About"><div>{about ?? '—'}{more && <div className="sub">{more}</div>}</div></td>
                      <td data-label="Details">{detailsText(r.action, r.details) || '—'}</td>
                      <td data-label="Site">{r.location_name ?? '—'}</td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        )}
        {!logs.loading && logs.data?.length === 0 && (
          <div className="list-empty"><div className="title">{page > 0 ? 'No more on this page' : search || Object.values(filters).some(Boolean) ? 'Nothing matches these filters' : 'Nothing yet'}</div></div>
        )}
        {(page > 0 || rows.length === PAGE_SIZE) && (
          <div className="log-pager">
            <button type="button" className="btn btn-ghost" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Previous</button>
            <span>Page {page + 1}</span>
            <button type="button" className="btn btn-ghost" disabled={rows.length < PAGE_SIZE} onClick={() => setPage((p) => p + 1)}>Next</button>
          </div>
        )}
      </section>
    </>
  );
}
