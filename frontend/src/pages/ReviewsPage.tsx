import { useState, type FormEvent } from 'react';
import { apiJson, REVIEWS_EVENT } from '@/lib/api';
import { codeText } from '@/lib/barcode';
import { fmtDate, fmtDateTime, fmtDay, humanize } from '@/lib/format';
import { can } from '@/lib/session';
import { useLoad } from '@/lib/useLoad';
import { ErrorText, Modal } from '@/components/Modal';
import Pager from '@/components/Pager';
import { Skeleton } from '@/components/Skeleton';
import StatusBadge, { type Tone } from '@/components/StatusBadge';
import { toast } from '@/components/Toast';

// Field names follow GET /api/reviews.
type LotPart = { lot: string | null; expiry: string | null; quantity: number };
type Review = {
  id: number; kind: string; status: 'waiting' | 'approved' | 'refused' | 'checked' | 'undone'; location_name: string | null; device: string | null;
  product_name: string | null; sku: string | null; lot: string | null; expiry: string | null; quantity: number | null;
  reason: string | null; note: string | null; made_by: string | null; made_at: string | null; created_at: string;
  decided_by_name: string | null; decided_at: string | null; decision_note: string | null; details: any;
  label_code: string | null; /** What one scan of the barcode counts for now; null when the barcode is gone. */ pack_size: number | null;
};
type Action = 'approve' | 'apply' | 'checked' | 'refuse';

const PAGE = 50;
const TABS = [['waiting', 'Waiting'], ['', 'All']] as const;
const KIND: Record<string, string> = { short: 'Not enough', expired_lot: 'Expired lot', lot_changed: 'Lot changed', clock: 'Date to check', write_off: 'Write-off', held: 'Not applied', person: 'Person not confirmed', no_barcode: 'No barcode', other_product: 'Barcode of another product', pack_size: 'How many inside', label_used: 'Label used before' };
const TONE: Record<Review['status'], Tone> = { waiting: 'warn', approved: 'ok', checked: 'ok', refused: 'neutral', undone: 'neutral' };
const DONE: Record<Action, string> = { approve: 'Written off', apply: 'Applied', checked: 'Marked as checked', refuse: 'Refused' };

const pieces = (n: number | null) => `${n} piece${n === 1 ? '' : 's'}`;
const lotParts = (lots?: LotPart[]) => (lots ?? []).map((l) => `${l.quantity} from ${l.lot ? `lot ${l.lot}` : 'stock without a lot'}${l.expiry ? ` (expires ${fmtDay(l.expiry)})` : ''}`).join(', ');

/** Why Invex does not know who made a record on a shared device. */
const UNSURE: Record<string, string> = {
  wrong: 'but the PIN was wrong', locked: 'but the PIN was locked after too many wrong tries', unreadable: 'but the PIN could not be read', unknown: 'but cannot use this device',
};

/** What happened and what to do about it, in one or two plain sentences. */
function sentence(r: Review) {
  const who = r.made_by ?? (r.device ? `Someone on ${r.device}` : 'Someone');
  const d = r.details ?? {};
  switch (r.kind) {
    case 'short': return `${who} took ${d.asked}, Invex had ${d.had}. Count this item.`;
    case 'expired_lot': return `${who} recorded ${pieces(r.quantity)} of a lot that has expired: ${lotParts(d.lots)}. Check the shelf.`;
    case 'lot_changed': return d.saved_lot
      ? `${who} received lot ${d.asked_lot}, expiring ${fmtDay(d.expiry)}, but Invex has that lot with ${d.saved_expiry ? fmtDay(d.saved_expiry) : 'no date'}. It is saved as lot ${d.saved_lot}. Check the box.`
      : `${who} took ${pieces(r.quantity)} from lot ${d.asked_lot}, but Invex had that lot as used up. It took ${lotParts(d.lots)} instead. Check which lot is on the shelf.`;
    case 'clock': return r.reason === 'late' ? `${who} made this record on ${fmtDateTime(d.made_at)}. It arrived on ${fmtDateTime(d.arrived_at)}.`
      : r.reason === 'clock_off' ? `The clock on the device of ${who} was wrong: it said ${fmtDateTime(d.device_time)} at ${fmtDateTime(d.arrived_at)}. Set the clock of that device.`
      : `The date on this record of ${who} cannot be right: ${fmtDateTime(d.made_at)}. It arrived on ${fmtDateTime(d.arrived_at)}.`;
    case 'write_off': return `${who} wants to write off ${pieces(r.quantity)} as ${r.reason}${r.lot ? `, from lot ${r.lot}${r.expiry ? ` (expires ${fmtDay(r.expiry)})` : ''}` : ''}.`;
    case 'person': return `${d.picked_name ? `${d.picked_name} was chosen on ${r.device}, ${UNSURE[d.why] ?? 'without a PIN'}` : `A record came from ${r.device} without a name`}. The stock has changed. Ask who made this record.`;
    case 'no_barcode': return d.products ? `${who} recorded ${pieces(r.quantity)} of this controlled product. Its barcode is also on ${d.products.join(' and ')}, and nobody said which one it was. Check the shelf.`
      : `${who} recorded ${pieces(r.quantity)} of this controlled product without scanning its barcode. Check the shelf.`;
    case 'other_product': return `${who} recorded ${pieces(r.quantity)} of this product, but the barcode that was scanned is on ${d.products.join(' and ')} now. Check which box it was.`;
    case 'pack_size': return `${who} said that one scan of barcode ${codeText(d.code)} counts for ${pieces(d.pack_size)}. ${r.status !== 'waiting' ? r.pack_size && r.pack_size !== d.pack_size ? `It is ${r.pack_size} now.` : '' : r.pack_size === null ? 'This barcode is no longer on the product.' : 'Look at the box. What was recorded before stays as it is, so count this item if the number is wrong.'}`;
    case 'label_used': return d.status === 'void' ? `${who} received a box with a label that was cancelled. Nothing was added. Print a new label for the box, then record it as stock in.`
      : `${who} received a box that Invex already had${d.received_at ? `, since ${fmtDate(d.received_at)}` : ''}${d.location_name ? ` at ${d.location_name}` : ''}. Nothing was added. Check that the box was counted once.`;
    case 'held': return `A record of ${who} was not applied${d.sent_by_name ? `, sent by ${d.sent_by_name}` : ''}. ${d.message ?? ''}`;
    default: return `${who} made a record that needs a look.`;
  }
}

export default function ReviewsPage() {
  const [status, setStatus] = useState<string>('waiting');
  const [page, setPage] = useState(0);
  const [refusing, setRefusing] = useState<Review | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [failed, setFailed] = useState<{ id: number; text: string } | null>(null);
  const { data, error, reload } = useLoad(() => apiJson<{ total: number; data: Review[] }>(`/reviews?status=${status}&limit=${PAGE}&offset=${page * PAGE}`), [status, page]);

  async function decide(r: Review, action: Action, more?: { note?: string; pack_size?: number }) {
    const { result } = await apiJson<{ result?: { reviews: string[] } }>(`/reviews/${r.id}/decide`, { method: 'POST', body: JSON.stringify({ action, ...more }) });
    toast(result?.reviews.length ? 'Applied, with something new to check' : DONE[action]);
    changed();
  }
  const changed = () => { reload(); window.dispatchEvent(new Event(REVIEWS_EVENT)); };
  async function press(r: Review, action: Action, more?: { pack_size: number }) {
    setBusy(r.id); setFailed(null);
    try { await decide(r, action, more); } catch (e: any) {
      setFailed({ id: r.id, text: e.message });
      if (e.code === 'ALREADY_DECIDED') changed();
    }
    setBusy(null);
  }

  return (
    <>
      <header className="top-header">
        <div className="header-title"><h1>To review</h1><p>Records Invex could not match with its stock, and write-offs</p></div>
      </header>
      <section className="page-shell page-pad">
        <div className="tab-bar">
          {TABS.map(([value, label]) => (
            <button key={label} type="button" className={status === value ? 'active' : ''} aria-pressed={status === value} onClick={() => { setStatus(value); setPage(0); }}>{label}</button>
          ))}
        </div>
        <ErrorText message={error} onRetry={reload} />
        {!data && !error && <div role="status"><span className="sr-only">Loading…</span>{[0, 1, 2].map((i) => <Skeleton key={i} height={110} radius={8} style={{ marginBottom: 12 }} />)}</div>}
        {data?.data.length === 0 && (
          <div className="list-empty"><div className="title">{status ? 'Nothing to review' : 'No reviews yet'}</div><div>Records that need a look, and write-offs, appear here.</div></div>
        )}
        <ul className="review-list">
          {data?.data.map((r) => (
            <li key={r.id}>
              <div className="review-head">
                <span className="name">{r.product_name ?? humanize(r.details?.kind ?? 'record')}</span>
                <StatusBadge tone={TONE[r.status]}>{r.status === 'waiting' ? KIND[r.kind] ?? humanize(r.kind) : r.status}</StatusBadge>
              </div>
              <p>{sentence(r)}</p>
              {r.note && <p>Note: {r.note}</p>}
              {r.kind === 'held' && r.details?.items?.length > 0 && (
                <ul className="lots">
                  {r.details.items.map((i: any, n: number) => <li key={n}><b>{i.quantity}</b> × {i.name ?? 'Unknown product'}{i.lot && `, lot ${i.lot}`}{i.label_code && `, label ${i.label_code}`}</li>)}
                </ul>
              )}
              <p className="sub">{[r.location_name, r.device, r.sku, r.label_code && `Label ${r.label_code}`, `Made ${fmtDateTime(r.made_at ?? r.created_at)}`].filter(Boolean).join(' · ')}</p>
              {r.status !== 'waiting' && <p className="sub">{humanize(r.status)} by {r.decided_by_name ?? 'someone'} on {fmtDateTime(r.decided_at)}{r.decision_note && `: ${r.decision_note}`}</p>}
              {failed?.id === r.id && <ErrorText message={failed.text} />}
              {r.status === 'waiting' && can('reviews.decide') && (
                <div className="review-actions">
                  {r.kind === 'pack_size' && r.pack_size !== null ? <PackSizeForm review={r} busy={busy === r.id} onSave={(pack_size) => press(r, 'checked', { pack_size })} /> : r.kind === 'write_off' || r.kind === 'held' ? (
                    <>
                      <button type="button" className="btn btn-secondary" disabled={busy === r.id} onClick={() => setRefusing(r)}>Refuse</button>
                      <button type="button" className="btn btn-primary" disabled={busy === r.id} onClick={() => press(r, r.kind === 'held' ? 'apply' : 'approve')}>{r.kind === 'held' ? 'Apply it now' : 'Approve'}</button>
                    </>
                  ) : <button type="button" className="btn btn-primary" disabled={busy === r.id} onClick={() => press(r, 'checked')}>Mark as checked</button>}
                </div>
              )}
            </li>
          ))}
        </ul>
        <Pager page={page} total={data?.total ?? 0} size={PAGE} onPage={setPage} />
      </section>
      {refusing && <RefuseDialog review={refusing} onRefuse={(note) => decide(refusing, 'refuse', { note })} onClose={() => setRefusing(null)} />}
    </>
  );
}

/** The number staff gave, to leave or to correct. */
function PackSizeForm({ review, busy, onSave }: { review: Review; busy: boolean; onSave: (pack_size: number) => void }) {
  const [value, setValue] = useState(String(review.pack_size));
  return (
    <form className="pack-size-form" onSubmit={(e) => { e.preventDefault(); onSave(Number(value)); }}>
      <div className="form-group">
        <label htmlFor={`pack-${review.id}`}>How many inside?</label>
        <input id={`pack-${review.id}`} type="number" inputMode="numeric" className="form-control" required min={1} max={100000} step={1} value={value} onChange={(e) => setValue(e.target.value)} />
      </div>
      <button type="submit" className="btn btn-primary" disabled={busy}>{Number(value) === review.pack_size ? 'The number is right' : 'Save the new number'}</button>
    </form>
  );
}

function RefuseDialog({ review, onRefuse, onClose }: { review: Review; onRefuse: (note: string) => Promise<void>; onClose: () => void }) {
  const held = review.kind === 'held';
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try { await onRefuse(note.trim()); onClose(); } catch (err: any) { setError(err.message); setBusy(false); }
  }
  return (
    <Modal title={held ? 'Refuse this record' : 'Refuse this write-off'} onClose={onClose} width={440}>
      <form onSubmit={submit}>
        <div className="modal-body">
          <ErrorText message={error} />
          <p style={{ marginBottom: 12 }}>{held ? 'The stock stays as it is. The record is kept here with your reason.' : 'The pieces stay in stock.'}</p>
          <div className="form-group">
            <label htmlFor="refuse-note">Reason{held ? '' : ' (optional)'}</label>
            <textarea id="refuse-note" className="form-control" rows={3} maxLength={500} required={held} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Refuse'}</button>
        </div>
      </form>
    </Modal>
  );
}
