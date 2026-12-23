import { useState } from 'react';
import { Link } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import { fmtDateTime, fmtDay } from '@/lib/format';
import { undoRecord, useSync } from '@/lib/offline/sync';
import type { Pin } from '@/lib/pin';
import { itemText, staysText, undoneText, type HeldItem, type SavedLater } from '@/lib/records';
import { can, isShared } from '@/lib/session';
import { useLoad } from '@/lib/useLoad';
import { ErrorText, Modal } from '@/components/Modal';
import Pager from '@/components/Pager';
import WhoAreYou from '@/components/scan/WhoAreYou';
import Select from '@/components/Select';
import { TableSkeletonRows } from '@/components/Skeleton';
import StatusBadge, { type Tone } from '@/components/StatusBadge';
import { toast } from '@/components/Toast';

// Field names follow GET /api/records.
type Kind = 'stock_in' | 'stock_out' | 'correction' | 'transfer' | 'write_off';
type Status = 'saved' | 'waiting' | 'approved' | 'refused' | 'undone';
type RecordRow = {
  kind: Kind; id: string; at: string; made_at: string | null; location_name: string | null; to_location_name: string | null;
  by: string | null; picked_by: string | null; sent_by: string | null; device: string | null; reference_no: string | null; reason: string | null; note: string | null;
  /** Of a transfer: where its steps are, and what can still be done about it. */ transfer_id: number | null;
  /** `quantity` of a transfer is what was sent; null while this person has to count it first. */
  items: { product_id: number; product_name: string; quantity: number | null; received?: number | null; short: number; lot: string | null; expiry: string | null; label_code: string | null }[];
  /** Of this record: what waits for an admin, and what one saved later as records of their own. */ not_saved: HeldItem[]; saved_later: SavedLater[];
  status: Status; undone_by: string | null; undone_at: string | null; undo_reason: string | null; can_undo: boolean;
};
type Option = { id: number; name: string };
type Filters = { location_id: string; kind: string; user_id: string; from: string; to: string };

const KIND: Record<Kind, [string, string]> = {
  stock_in: ['Stock in', 'success'], stock_out: ['Stock out', 'info'], correction: ['Correction', 'warning'], transfer: ['Transfer', 'info'], write_off: ['Write-off', 'danger'],
};
const STATUS: Record<Status, [string, Tone]> = { saved: ['Saved', 'ok'], waiting: ['Waiting for an admin', 'warn'], approved: ['Approved', 'ok'], refused: ['Refused', 'neutral'], undone: ['Undone', 'neutral'] };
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

  return (
    <>
      <header className="top-header">
        <div className="header-title"><h1>Records</h1><p>Every stock in, stock out, transfer, write-off and correction</p></div>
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
      {undoing && <UndoDialog record={undoing} onClose={() => setUndoing(null)} onDone={(text) => { setUndoing(null); toast(`Undone. ${text}`); reload(); }} />}
    </>
  );
}

const Items = ({ record }: { record: RecordRow }) => (
  <ul className="lots">
    {record.items.map((i, n) => (
      <li key={n}>
        {i.quantity !== null && <><b>{record.kind === 'correction' && i.quantity > 0 && '+'}{i.quantity}</b> × </>}{i.product_name}{i.lot && `, lot ${i.lot}`}{i.expiry && ` (${fmtDay(i.expiry)})`}
        {i.label_code && <span className="sub"> · label {i.label_code}</span>}
        {typeof i.received === 'number' && i.received !== i.quantity && <span className="warn"> · {i.received} received</span>}
        {i.short > 0 && <span className="warn"> · {i.short} more taken than Invex had</span>}
      </li>
    ))}
  </ul>
);

/** Whoever moves no stock must say why (the server asks for it); on a shared device the PIN says who undoes it. */
function UndoDialog({ record, onClose, onDone }: { record: RecordRow; onClose: () => void; onDone: (text: string) => void }) {
  const { snapshot } = useSync();
  const own = !can('records.undo'); // only what they made just now: no reason needed
  const required = !can('stock.move');
  const [reason, setReason] = useState('');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  /** Gives back what went wrong. */
  async function undo(pin?: Pin): Promise<string | void> {
    setBusy(true); setError('');
    try {
      onDone(undoneText(await undoRecord(record, { reason: reason.trim() || undefined, pin })));
    } catch (e: any) {
      setBusy(false);
      if (pin && /^(PIN_|WHO_)/.test(e.code ?? '')) return e.message as string;
      setAsking(false); setError(e.message);
    }
  }
  if (asking) return <WhoAreYou people={snapshot?.people ?? []} onPin={undo} onClose={() => setAsking(false)} />;
  return (
    <Modal title={`Undo this ${KIND[record.kind][0].toLowerCase()}?`} onClose={onClose} width={440}>
      <form onSubmit={(e) => { e.preventDefault(); if (isShared()) setAsking(true); else void undo(); }}>
        <ErrorText message={error} />
        <Items record={record} />
        <p style={{ margin: '12px 0' }}>The pieces go back to where they were. The record stays in this list as undone.</p>
        {record.saved_later.length > 0 && <p style={{ margin: '12px 0' }}>{staysText(record.saved_later)}</p>}
        {record.not_saved.length > 0 && <p style={{ margin: '12px 0' }}>What was not saved of it is not looked at any more: {record.not_saved.map(itemText).join('; ')}.</p>}
        {!own && (
          <div className="form-group">
            <label htmlFor="undo-reason">Reason{required ? '' : ' (optional)'}</label>
            <textarea id="undo-reason" className="form-control" rows={2} maxLength={500} required={required} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
        )}
        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Undoing…' : 'Undo'}</button>
        </div>
      </form>
    </Modal>
  );
}
