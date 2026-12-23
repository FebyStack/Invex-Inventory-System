import { useEffect, useState, type ReactNode } from 'react';
import { apiJson } from '@/lib/api';
import { useLoad } from '@/lib/useLoad';
import { ErrorText } from '@/components/Modal';
import Select from '@/components/Select';
import { TableSkeletonRows } from '@/components/Skeleton';
import { fmtDateTime, fmtDay, humanize, roleLabel } from '@/lib/format';

type Log = {
  id: number; user_id: number | null; username: string | null; full_name: string | null; role: string | null; device_name: string | null;
  action: string; entity_type: string | null; entity_id: number | string | null; details: unknown;
  location_name: string | null; location_code: string | null; created_at: string;
};
type Filters = { user_id: string; action: string; entity_type: string; start_date: string; end_date: string };

const PAGE_SIZE = 50;
const noFilters: Filters = { user_id: '', action: '', entity_type: '', start_date: '', end_date: '' };
const muted = { color: 'var(--fg-4)' };

function parseDetails(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw); } catch { return raw; }
}

/** Turns a log entry's details into a readable sentence. */
function details(raw: unknown, action: string): ReactNode {
  if (raw === null || raw === undefined || raw === '') return '—';
  const parsed = parseDetails(raw);
  if (parsed === null) return '—';
  if (typeof parsed !== 'object') return String(parsed);
  const p = parsed as Record<string, any>;
  const v = (k: string, fallback = '—') => String(p[k] || fallback);
  const b = (k: string, fallback = '—') => <strong>{v(k, fallback)}</strong>;

  switch (action) {
    case 'LOGIN': return 'Successfully logged into the system.';
    case 'LOGOUT': return 'Logged out of the session.';
    case 'CREATE_IN_ORDER': return <>Created stock-in order {b('reference_no')} with {p.itemCount || 0} item(s).</>;
    case 'CREATE_OUT_ORDER': return <>Created stock-out order {b('reference_no')} with {p.itemCount || 0} item(s).</>;
    case 'CREATE_TRANSFER_ORDER': return <>Created internal transfer {b('reference_no')} moving {p.itemCount || 0} item(s).</>;
    case 'UPDATE_ORDER': return <>Updated order details for {b('reference_no')}.</>;
    case 'DELETE_ORDER': return 'Deleted order and reversed stock movements.';
    case 'CREATE_PRODUCT': return <>Registered new product: {b('name')} ({v('sku')}).</>;
    case 'UPDATE_PRODUCT': return <>Modified product details for {b('name')}.</>;
    case 'DELETE_PRODUCT': return 'Removed product from catalog.';
    case 'RESTORE_PRODUCT': return <>Put {b('name')} back in Products, because there are pieces of it.</>;
    case 'CREATE_CATEGORY': return <>Created new category: {b('name')}.</>;
    case 'UPDATE_CATEGORY': return <>Updated category details for {b('name')}.</>;
    case 'DELETE_CATEGORY': return 'Removed category from the system.';
    case 'CREATE_SUPPLIER': return <>Added new supplier: {b('name')}.</>;
    case 'UPDATE_SUPPLIER': return <>Updated supplier info for {b('name')}.</>;
    case 'DELETE_SUPPLIER': return 'Removed supplier record.';
    case 'CREATE_LOCATION': return <>Created new site: {b('name')} ({v('code')}).</>;
    case 'UPDATE_LOCATION': return <>Modified site details for {b('name')}.</>;
    case 'DELETE_LOCATION': return 'Removed site from the system.';
    case 'STOCK_INCREASE':
    case 'STOCK_DECREASE':
    case 'STOCK_ADJUSTMENT': {
      const direction = p.adjustment_type === 'INCREASE' || action === 'STOCK_INCREASE' ? 'Added' : 'Removed';
      return <>{direction} {String(p.quantity_change || p.quantity)} unit(s) of <strong>{String(p.product_name || `product #${p.product_id}`)}</strong> due to {v('reason', 'a correction')}.</>;
    }
    case 'STOCK_TRANSFER':
      return <>Transferred {String(p.quantity_change)} unit(s) of <strong>{String(p.product_name || `product #${p.product_id}`)}</strong> between sites.</>;
    case 'CREATE_BATCH': return <>Created new batch {b('batch_no')} for {b('product_name', 'product')}.</>;
    case 'UPDATE_BATCH': return <>Updated batch details for {b('batch_no')}.</>;
    case 'DELETE_BATCH': return 'Removed product batch from the system.';
    case 'CHANGE_LOT_DATE': return <>Changed the date of {p.quantity ? <>{p.quantity} pieces of </> : null}lot {b('batch_no')} of {b('product_name')} from {p.old_date ? fmtDay(String(p.old_date)) : 'no date'} to {fmtDay(String(p.new_date))}: {v('reason')}.</>;
    case 'CREATE_USER': return <>Created new user account: {b('username')} with role {b('role', 'staff')}.</>;
    case 'UPDATE_USER': return <>Updated account details for {b('username')}.</>;
    case 'DELETE_USER': return 'Deactivated user account.';
    case 'RESET_PASSWORD': return <>New password for {b('username')}, set on the server itself.</>;
    case 'CHANGE_PASSWORD': return 'Successfully changed account password.';
    case 'REGISTER': return <>New user account registered: {b('username')}.</>;
    case 'PIN_WRONG': return <>Someone entered a wrong PIN for {b('full_name')} on {v('device', 'a shared device')}.</>;
    case 'REFUSE_HELD': return <>Refused <strong>{String(p.refused)}</strong> records that were waiting: {v('note')}</>;
    case 'SECURITY_VIOLATION': return <span style={{ color: 'var(--danger)' }}>Security alert: {v('message', 'Suspicious activity detected')}.</span>;
    case 'CREATE_REASON_CODE': return <>Added new reason code: {b('code')}.</>;
    case 'DELETE_REASON_CODE': return 'Removed reason code from the system.';
    case 'DELETE_TRANSFER': return 'Deleted transfer record and reversed stock movements.';
    case 'DELETE_ADJUSTMENT': return 'Deleted a stock correction.';
    case 'ADJUST_STOCK_BATCH':
      return <>Corrected the stock of {b('product_name', 'product')} across {Array.isArray(p.applied) ? p.applied.length : 0} site(s).</>;
    case 'COUNT': return 'Counted stock.';
    case 'IMPORT_PRODUCTS': return <>Imported <strong>{String(p.count || 0)}</strong> product(s) from a file.</>;
    case 'IMPORT_STOCK':
      return <>Bulk imported <strong>{String(p.total_units || p.count || 0)}</strong> unit(s) across <strong>{String(p.location_count || 1)}</strong> site(s).</>;
    case 'EXPORT_PRODUCTS': return 'Generated product export file.';
    case 'ASK': {
      // Ask Invex logs the question and how it went: show those, not the raw JSON.
      const outcome = p.outcome === 'answered' ? `answered${p.rows ? ` with ${p.rows} row${p.rows === 1 ? '' : 's'}` : ''}`
        : String(p.outcome || 'no answer').replace(/_/g, ' ');
      return <>Asked Invex <strong>“{v('question')}”</strong> · {outcome}.</>;
    }
  }
  const name = p.name || p.full_name || p.username || p.reference_no || p.code;
  if (action.startsWith('CREATE')) return <>Created new entry{name ? <>: <strong>{String(name)}</strong></> : null}.</>;
  if (action.startsWith('UPDATE')) return <>Updated details for {name ? <strong>{String(name)}</strong> : 'an entry'}.</>;
  if (action.startsWith('DELETE')) return 'Deleted entry from the system.';
  const json = JSON.stringify(parsed);
  return <span style={{ color: 'var(--fg-4)', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", fontSize: 12 }}>{json.slice(0, 80)}{json.length > 80 ? '...' : ''}</span>;
}

function entity(r: Log): ReactNode {
  if (!r.entity_id) return r.entity_type || '—';
  const p = parseDetails(r.details) as Record<string, any> | null;
  const name = p && typeof p === 'object' ? p.reference_no || p.full_name || p.name || p.username || p.code : null;
  if (name) return <><strong>{String(name)}</strong> <span style={{ ...muted, fontSize: 12 }}>({r.entity_type})</span></>;
  return <>{r.entity_type || '—'} <span style={muted}>#{r.entity_id}</span></>;
}

function when(d: string) {
  return fmtDateTime(d);
}

const initials = (s: string) => s.trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

// Chip color by kind of action.
function actionTone(action: string) {
  if (!action) return 'tone-neutral';
  if (action.startsWith('LOGIN') || action.startsWith('CREATE') || action.startsWith('REGISTER')) return 'tone-ok';
  if (action.startsWith('DELETE') || action.startsWith('LOGOUT')) return 'tone-danger';
  if (action.startsWith('UPDATE') || action.startsWith('PIN_') || action.includes('STOCK') || action.includes('CHANGE')) return 'tone-warn';
  return 'tone-neutral';
}

/** Audit trail: every action in the workspace, filterable and paged. */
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
      users: (u.data ?? []) as { id: number; username: string; full_name: string | null }[],
      actions: (f.data?.actions ?? []) as string[],
      entities: (f.data?.entity_types ?? []) as string[],
    })), []);

  const logs = useLoad(() => {
    const qs = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE) });
    Object.entries({ search, ...filters }).forEach(([k, val]) => { if (val) qs.set(k, val); });
    return apiJson<any>(`/activity-logs?${qs}`).then((r) => (r.data ?? []) as Log[]);
  }, [search, filters, page]);

  const setFilter = (k: keyof Filters) => (e: { target: { value: string } }) => {
    setFilters((f) => ({ ...f, [k]: e.target.value }));
    setPage(0);
  };

  const rows = logs.data ?? [];
  const count = logs.loading ? 'Loading' : logs.error ? '' : rows.length === 0
    ? (page === 0 ? 'No matching activity.' : 'No more entries on this page.')
    : `Showing ${rows.length} entr${rows.length === 1 ? 'y' : 'ies'} (page ${page + 1}).`;

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <div className="header-eyebrow"><span>Audit &middot; Trail</span></div>
          <h1>Activity Log</h1>
          <p>Every action performed in this workspace — logins, edits, deletes, stock movements</p>
        </div>
        <div className="header-actions">
          <button className="btn btn-ghost" onClick={logs.reload}>
            <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="23 4 23 10 17 10" /><polyline points="1 20 1 14 7 14" /><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" /></svg>
            Refresh
          </button>
        </div>
      </header>

      <section className="page-shell" style={{ paddingTop: 32 }}>
        <div className="list-toolbar audit-filters" style={{ padding: 0, marginBottom: 16, display: 'grid', gridTemplateColumns: 'minmax(180px, 1.2fr) minmax(160px, 1fr) minmax(160px, 1fr) minmax(160px, 1fr) minmax(150px, 180px) minmax(150px, 180px)', gap: 12, alignItems: 'end', justifyContent: 'start' }}>
          <input type="text" className="form-control" placeholder="Search action, user, details…" aria-label="Search"
            value={searchInput} onChange={(e) => setSearchInput(e.target.value)} />
          <Select ariaLabel="User" value={filters.user_id} onChange={(v) => { setPage(0); setFilters((f) => ({ ...f, user_id: v })); }}
            options={[{ value: '', label: 'All users' }, ...(facets.data?.users.map((u) => ({ value: String(u.id), label: `${u.full_name?.replace(/\s+/g, ' ').trim() || u.username} (@${u.username})` })) || [])]} />
          <Select ariaLabel="Action" value={filters.action} onChange={(v) => { setPage(0); setFilters((f) => ({ ...f, action: v })); }}
            options={[{ value: '', label: 'All actions' }, ...(facets.data?.actions.map((a) => ({ value: a, label: humanize(a) })) || [])]} />
          <Select ariaLabel="Entity" value={filters.entity_type} onChange={(v) => { setPage(0); setFilters((f) => ({ ...f, entity_type: v })); }}
            options={[{ value: '', label: 'All entities' }, ...(facets.data?.entities.map((e) => ({ value: e, label: humanize(e) })) || [])]} />
          <input type="date" className="form-control" title="Start date" aria-label="Start date" value={filters.start_date} onChange={setFilter('start_date')} />
          <input type="date" className="form-control" title="End date" aria-label="End date" value={filters.end_date} onChange={setFilter('end_date')} />
        </div>

        <div className="section-head" style={{ padding: '0 0 14px' }}>
          <div><div className="title">Recent activity</div><div className="sub">{count}</div></div>
        </div>

        <div className="list-wrap" style={{ padding: 0 }}>
          <div className="table-container">
          <table className="list-table stack-table">
            <thead>
              <tr>
                <th style={{ width: 140 }}>When</th><th style={{ width: 160 }}>User</th><th style={{ width: 180 }}>Action</th>
                <th style={{ width: 120 }}>Entity</th><th>Details</th><th style={{ width: 120 }}>Site</th>
              </tr>
            </thead>
            <tbody>
              {logs.loading ? <TableSkeletonRows rows={8} cols={[{w:'70%'},{w:72,pill:72},{w:'55%'},{w:'80%'},{w:'55%'},{w:'50%'}]} />
                : logs.error ? <tr><td colSpan={6}><ErrorText message={logs.error} onRetry={logs.reload} /></td></tr>
                : rows.map((r) => {
                  const userLabel = r.full_name || r.username || (r.user_id ? `User #${r.user_id}` : r.device_name || 'Not known');
                  return (
                    <tr key={r.id}>
                      <td className="mono" style={{ color: 'var(--fg-3)', fontSize: 12 }}>{r.created_at ? when(r.created_at) : '—'}</td>
                      <td data-label="User">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <div className="avatar-circle sm">{initials(userLabel)}</div>
                          <div>
                            <div style={{ fontSize: 13, color: 'var(--fg-1)' }}>{userLabel}</div>
                            <div style={{ fontSize: 12, color: 'var(--fg-4)' }}>{r.role && roleLabel(r.role)}</div>
                          </div>
                        </div>
                      </td>
                      <td data-label="Action"><span className={`status-badge ${actionTone(r.action)}`}>{r.action || '—'}</span></td>
                      <td data-label="Entity" style={{ color: 'var(--fg-2)', fontSize: 12 }}><span>{entity(r)}</span></td>
                      <td data-label="Details" style={{ color: 'var(--fg-2)', fontSize: 12 }}><span>{details(r.details, r.action || '')}</span></td>
                      <td data-label="Site">
                        {r.location_name
                          ? <><span className="mono" style={{ fontSize: 12, color: 'var(--fg-3)' }}>{r.location_code || '—'}</span> <span style={{ color: 'var(--fg-2)', fontSize: 12 }}>{r.location_name}</span></>
                          : <span style={muted}>—</span>}
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
          </div>
        </div>

        {!logs.loading && !logs.error && rows.length === 0 && page === 0 && (
          <div className="list-empty" style={{ margin: '24px 32px' }}>
            <div className="title">No activity yet</div>
            <div>Once people start using the system, their actions will appear here.</div>
          </div>
        )}

        <div style={{ margin: '16px 0 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ color: 'var(--fg-4)', fontSize: 12 }}>Page {page + 1}</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn-ghost" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Previous</button>
            <button className="btn btn-ghost" disabled={rows.length < PAGE_SIZE} onClick={() => setPage((p) => p + 1)}>Next</button>
          </div>
        </div>
      </section>
    </>
  );
}
