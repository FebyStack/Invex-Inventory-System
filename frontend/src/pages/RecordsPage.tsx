import { useState } from 'react';
import { Link } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import { recordsFile } from '@/lib/exports';
import { fmtDateTime, fmtDay } from '@/lib/format';
import { itemText, type HeldItem, type SavedLater } from '@/lib/records';
import { can, isShared } from '@/lib/session';
import { useLoad } from '@/lib/useLoad';
import ExportButtons from '@/components/ExportButtons';
import { ErrorText } from '@/components/Modal';
import Pager from '@/components/Pager';
import Select from '@/components/Select';
import { TableSkeletonRows } from '@/components/Skeleton';
import StatusBadge, { type Tone } from '@/components/StatusBadge';
import UndoDialog from '@/components/UndoDialog';

// Field names follow GET /api/records.
type Kind = 'stock_in' | 'stock_out' | 'correction' | 'transfer' | 'write_off' | 'count';
type Status = 'saved' | 'waiting' | 'approved' | 'refused' | 'closed' | 'undone';
type RecordRow = {
  kind: Kind; id: string; at: string; made_at: string | null; location_name: string | null; to_location_name: string | null;
  by: string | null; picked_by: string | null; sent_by: string | null; device: string | null; reference_no: string | null; reason: string | null; note: string | null;
  /** Of a transfer: where its steps are, and what can still be done about it. */ transfer_id: number | null;
  /** `quantity` of a transfer is what was sent; null while this person has to count it first. */
  items: { product_id: number; product_name: string; quantity: number | null; received?: number | null; short: number | null; /** Only while the numbers are not told: more was taken than there was. */ too_many?: boolean; lot: string | null; expiry: string | null; label_code: string | null }[];
  /** Of this record: what waits for an admin, and what one saved later as records of their own. */ not_saved: HeldItem[]; saved_later: SavedLater[];
  status: Status; undone_by: string | null; undone_at: string | null; undo_reason: string | null; can_undo: boolean;
};
type Option = { id: number; name: string };
type Filters = { location_id: string; kind: string; user_id: string; from: string; to: string };

const KIND: Record<Kind, [string, string]> = {
  stock_in: ['Stock in', 'success'], stock_out: ['Stock out', 'info'], correction: ['Correction', 'warning'], transfer: ['Transfer', 'info'], write_off: ['Write-off', 'danger'], count: ['Count', 'warning'],
};
const STATUS: Record<Status, [string, Tone]> = { saved: ['Saved', 'ok'], waiting: ['Waiting for an admin', 'warn'], approved: ['Approved', 'ok'], refused: ['Refused', 'neutral'], closed: ['Closed', 'neutral'], undone: ['Undone', 'neutral'] };
const NO_FILTERS: Filters = { location_id: '', kind: '', user_id: '', from: '', to: '' };
const PAGE = 50;

/** Everything that changed the stock, newest first, with Undo for whoever may still do that. */
export default function RecordsPage() {
  const [filters, setFilters] = useState(NO_FILTERS);
  const [page, setPage] = useState(0);
  const [undoing, setUndoing] = useState<RecordRow | null>(null);
  const query = new URLSearchParams(Object.entries({ ...filters, page: String(page + 1), limit: String(PAGE) }).filter(([, value]) => value)).toString();
  const { data, error, reload } = useLoad(() => apiJson<{ total: number; data: RecordRow[] }>(`/records?${query}`), [query]);
  const sites = useLoad(() => (can('sites.all') ? apiJson<{ data: Option[] }>('/locations').then((r) => r.data) : Promise.resolve(null)), []);
  const people = useLoad(() => (can('users.staff') ? apiJson<{ data: { id: number; full_name: string }[] }>('/users').then((r) => r.data) : Promise.resolve(null)), []);
  const filter = (next: Partial<Filters>) => { setFilters({ ...filters, ...next }); setPage(0); };
  const filtered = Object.values(filters).some(Boolean);
  const file = recordsFile(filters);

  return (
    <>
      <header className="top-header">
        <div className="header-title"><h1>Records</h1><p>Every stock in, stock out, transfer, write-off and correction, and counts that wait</p></div>
      </header>
      <section className="page-shell page-pad">
        <div className="record-filters">
          {sites.data && <Select ariaLabel="Site" value={filters.location_id} onChange={(location_id) => filter({ location_id })}
            options={[{ value: '', label: 'All sites' }, ...sites.data.map((s) => ({ value: String(s.id), label: s.name }))]} />}
          <Select ariaLabel="Kind" value={filters.kind} onChange={(kind) => filter({ kind })}
            options={[{ value: '', label: 'All kinds' }, ...Object.entries(KIND).map(([value, [label]]) => ({ value, label }))]} />
          {people.data && <Select ariaLabel="Person" value={filters.user_id} onChange={(user_id) => filter({ user_id })}
            options={[{ value: '', label: 'Everyone' }, ...people.data.map((p) => ({ value: String(p.id), label: p.full_name }))]} />}
          <label>From <input type="date" className="form-control" max={filters.to || undefined} value={filters.from} onChange={(e) => filter({ from: e.target.value })} /></label>
          <label>To <input type="date" className="form-control" min={filters.from || undefined} value={filters.to} onChange={(e) => filter({ to: e.target.value })} /></label>
          {filtered && <button type="button" className="btn btn-ghost" onClick={() => filter(NO_FILTERS)}>Clear</button>}
        </div>
        {!isShared() && (file
          ? <ExportButtons path={file} name="records" empty={data?.total === 0}>{!filters.kind && 'Transfers have a file of their own: choose the kind Transfer.'}</ExportButtons>
          : <p className="export field-hint">The file of transfers has no period and no person. Clear those to export it.</p>)}
        <ErrorText message={error} onRetry={reload} />
        {(data || !error) && (
          <table className="list-table stack-table record-list">
            <thead><tr><th>Items</th><th>Kind</th><th>Made</th><th>Status</th></tr></thead>
            <tbody>
              {!data && <TableSkeletonRows rows={7} cols={[{ w: '70%', lines: 2 }, { w: 56, pill: 56 }, { w: '70%', lines: 2 }, { w: '60%' }]} />}
              {data?.data.map((r) => (
                <tr key={`${r.kind} ${r.id}`}>
                  <td><Items record={r} />{r.not_saved.length > 0 && <div className="sub why">Not saved, waits for an admin: {r.not_saved.map(itemText).join('; ')}</div>}{(r.reason || r.note) && <div className="sub why">{[r.reason, r.note].filter(Boolean).join(': ')}</div>}</td>
                  <td data-label="Kind"><span className={`pill ${KIND[r.kind][1]}`}>{KIND[r.kind][0]}</span></td>
                  <td data-label="Made">
                    <div>
                      <div>{r.by ?? (r.picked_by ? `${r.picked_by} (not confirmed)` : 'Person not confirmed')}{r.device && ` on ${r.device}`}</div>
                      <div className="sub">{[[r.location_name, r.to_location_name].filter(Boolean).join(' → '), fmtDateTime(r.made_at ?? r.at)].filter(Boolean).join(' · ')}</div>
                      {r.sent_by && <div className="sub">Handed over by {r.sent_by}</div>}
                      {r.reference_no && <div className="sub">{r.reference_no}</div>}
                    </div>
                  </td>
                  <td data-label="Status">
                    <div className="record-status">
                      <StatusBadge tone={STATUS[r.status][1]}>{STATUS[r.status][0]}</StatusBadge>
                      {r.undone_at && <div className="sub">{r.undone_by && `by ${r.undone_by}, `}{fmtDateTime(r.undone_at)}{r.undo_reason && `: ${r.undo_reason}`}</div>}
                      {r.transfer_id && <Link to={`/transfers/${r.transfer_id}`} className="btn btn-sm btn-secondary" aria-label={`See the transfer of ${fmtDateTime(r.made_at ?? r.at)}`}>See the transfer</Link>}
                      {r.can_undo && <button type="button" className="btn btn-sm btn-secondary" aria-label={`Undo ${KIND[r.kind][0]} of ${fmtDateTime(r.made_at ?? r.at)}`} onClick={() => setUndoing(r)}>Undo</button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {data?.data.length === 0 && (
          <div className="list-empty">
            <div className="title">{filtered ? 'Nothing matches these filters' : 'No records yet'}</div>
            {!filtered && can('stock.move') && <div>Press + to make the first one.</div>}
          </div>
        )}
        <Pager page={page} total={data?.total ?? 0} size={PAGE} onPage={setPage} />
      </section>
      {undoing && (
        <UndoDialog record={undoing} what={KIND[undoing.kind][0].toLowerCase()} onClose={() => setUndoing(null)} onDone={() => { setUndoing(null); reload(); }}>
          <Items record={undoing} />
        </UndoDialog>
      )}
    </>
  );
}

const LINES = 10;
/** An import can have 2,000 items: the rest opens on a press. */
const Items = ({ record }: { record: RecordRow }) => (
  <>
    <ItemList record={record} items={record.items.slice(0, LINES)} />
    {record.items.length > LINES && <details className="more-items"><summary>{record.items.length - LINES} more</summary><ItemList record={record} items={record.items.slice(LINES)} /></details>}
  </>
);

const ItemList = ({ record, items }: { record: RecordRow; items: RecordRow['items'] }) => (
  <ul className="lots">
    {items.map((i, n) => (
      <li key={n}>
        {i.quantity !== null && <><b>{['correction', 'count'].includes(record.kind) && i.quantity > 0 && '+'}{i.quantity}</b> × </>}{i.product_name}{i.lot && `, lot ${i.lot}`}{i.expiry && ` (${fmtDay(i.expiry)})`}
        {i.label_code && <span className="sub"> · label {i.label_code}</span>}
        {typeof i.received === 'number' && i.received !== i.quantity && <span className="warn"> · {i.received} received</span>}
        {(!!i.short || (i.too_many && record.kind !== 'count')) && <span className="warn"> · {i.short ? `${i.short} more` : 'more'} taken than Invex had</span>}
      </li>
    ))}
  </ul>
);
