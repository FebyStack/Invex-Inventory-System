import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { apiJson, REVIEWS_EVENT } from '@/lib/api';
import { codeText } from '@/lib/barcode';
import { fmtDate, fmtDateTime, fmtDay, humanize } from '@/lib/format';
import { amountOf, backText, canApply, countedTwiceText, countOffText, countsText, doneText, maker, openText, refuseCountText, REVIEW_KIND, type CountAfter } from '@/lib/records';
import { can } from '@/lib/session';
import { useLoad } from '@/lib/useLoad';
import { ErrorText, Modal } from '@/components/Modal';
import Pager from '@/components/Pager';
import { Skeleton } from '@/components/Skeleton';
import StatusBadge, { type Tone } from '@/components/StatusBadge';
import CountLink from '@/components/stock/CountLink';
import RecentMovements from '@/components/stock/RecentMovements';
import { toast } from '@/components/Toast';

// Field names follow GET /api/reviews.
type LotPart = { lot: string | null; expiry: string | null; quantity: number | null };
type Review = {
  id: number; kind: string; status: 'waiting' | 'approved' | 'refused' | 'checked' | 'undone'; location_id: number | null; product_id: number | null; location_name: string | null; device: string | null;
  product_name: string | null; sku: string | null; lot: string | null; expiry: string | null; quantity: number | null;
  reason: string | null; note: string | null; made_by: string | null; made_at: string | null; created_at: string;
  decided_by_name: string | null; decided_at: string | null; decision_note: string | null; details: any;
  label_code: string | null; /** What one scan of the barcode counts for now; null when the barcode is gone. */ pack_size: number | null;
  user_id: number | null; device_id: number | null; /** Deleted products that applying this brings back. */ comes_back: string[] | null;
  /** The transfer it is about, and how that is now. */ transfer_id: number | null; transfer_status: string | null; /** The site that sent it. */ from_location_id: number | null; from_location_name: string | null;
  /** The number of the record, as in Records. */ reference_no: string | null;
  /** A count since then did not find the pieces of this write-off. */ count_assumed: boolean;
};
type LeftOut = { item: number; code: string; message: string };
type Action = 'approve' | 'apply' | 'accept' | 'checked' | 'refuse' | 'transfer';

const PAGE = 50;
const TABS = [['waiting', 'Waiting'], ['', 'All']] as const;
/** The record a held review, or one about the person, is about, as its title. */
const RECORD: Record<string, string> = { transfer_send: 'Sending', transfer_receive: 'Count of a transfer', count: 'Count', stock_in: 'Stock in', stock_out: 'Stock out' };
const TONE: Record<Review['status'], Tone> = { waiting: 'warn', approved: 'ok', checked: 'ok', refused: 'neutral', undone: 'neutral' };
const DONE: Record<Action, string> = { approve: 'Approved', apply: 'Applied', accept: 'Accepted', checked: 'Marked as checked', refuse: 'Refused', transfer: 'Closed. The transfer puts these pieces in the stock.' };

// Staff read null in place of a number while they still have to count the product.
const pieces = (n: number | null) => (n === null ? 'pieces' : `${n} piece${n === 1 ? '' : 's'}`);
const lotParts = (lots?: LotPart[]) => (lots ?? []).map((l) => `${l.quantity ?? 'some'} from ${l.lot ? `lot ${l.lot}` : 'stock without a lot'}${l.expiry ? ` (expires ${fmtDay(l.expiry)})` : ''}`).join(', ');

/** Why Invex does not know who made a record on a shared device. */
const UNSURE: Record<string, string> = {
  wrong: 'but the PIN was wrong', locked: 'but the PIN was locked after too many wrong tries', unreadable: 'but the PIN could not be read', unknown: 'but cannot use this device',
  changed: 'but the PIN was changed before the record arrived', old_app: 'but the device sent it from an older version of Invex',
};

/** What happened and what to do about it, in one or two plain sentences. */
function sentence(r: Review) {
  const who = maker(r);
  const d = r.details ?? {};
  switch (r.kind) {
    case 'short': return `${who} took ${d.asked}, ${d.had === null ? 'more than Invex had' : `Invex had ${d.had}`}.${r.status === 'waiting' ? ' Count this item.' : ''}`;
    case 'expired_lot': return `${who} recorded ${pieces(r.quantity)} of a lot that has expired: ${lotParts(d.lots)}. Check the shelf.`;
    case 'lot_changed': return d.saved_lot
      ? `${who} received lot ${d.asked_lot}, expiring ${fmtDay(d.expiry)}, but Invex has that lot with ${d.saved_expiry ? fmtDay(d.saved_expiry) : 'no date'}. It is saved as lot ${d.saved_lot}. Check the box.`
      : `${who} took ${pieces(r.quantity)} from lot ${d.asked_lot}, but Invex had that lot as used up. It took ${lotParts(d.lots)} instead. Check which lot is on the shelf.`;
    case 'clock': return r.reason === 'late' ? `${who} made this record on ${fmtDateTime(d.made_at)}. It arrived on ${fmtDateTime(d.arrived_at)}.`
      : r.reason === 'clock_off' ? `The clock on the device of ${who} was wrong: it said ${fmtDateTime(d.device_time)} at ${fmtDateTime(d.arrived_at)}. Set the clock of that device.`
      : `The date on this record of ${who} cannot be right: ${fmtDateTime(d.made_at)}. It arrived on ${fmtDateTime(d.arrived_at)}.`;
    case 'write_off': return `${who} wants to write off ${pieces(r.quantity)} as ${r.reason}${r.lot ? `, from lot ${r.lot}${r.expiry ? ` (expires ${fmtDay(r.expiry)})` : ''}` : ''}.`;
    case 'person': return `${d.picked_name ? `${d.picked_name} was chosen on ${r.device}, ${UNSURE[d.why] ?? 'without a PIN'}` : `A record came from ${r.device} without a name`}. It is saved${r.reference_no ? ` as ${r.reference_no}` : ''}. Ask who made this record${d.items ? ':' : '.'}`;
    case 'no_barcode': return d.products ? `${who} recorded ${pieces(r.quantity)} of this controlled product. Its barcode is also on ${d.products.join(' and ')}, and nobody said which one it was. Check the shelf.`
      : `${who} recorded ${pieces(r.quantity)} of this controlled product without scanning its barcode. Check the shelf.`;
    case 'other_product': return `${who} recorded ${pieces(r.quantity)} of this product, but the barcode that was scanned is on ${d.products.join(' and ')} now. Check which box it was.`;
    case 'pack_size': return `${who} said that one scan of barcode ${codeText(d.code)} counts for ${pieces(d.pack_size)}${(d.others ?? []).map((o: any) => `. ${o.made_by ?? `Someone on ${o.device}`} said ${pieces(o.pack_size)}`).join('')}${d.saved ? `, but Invex had ${d.saved} already` : ''}. ${(d.others || d.saved) && r.status === 'waiting' && r.pack_size ? `It counts for ${r.pack_size} now. ` : ''}${r.status !== 'waiting' ? r.pack_size && r.pack_size !== d.pack_size ? `It is ${r.pack_size} now.` : '' : r.pack_size === null ? 'This barcode is no longer on the product.' : 'Look at the box. What was recorded before stays as it is, so count this item if the stock is wrong.'}`;
    case 'label_used': return d.status === 'void' ? `${who} received a box with a label that was cancelled. Nothing was added. Print a new label for the box, then record it as stock in.`
      : `${who} received a box that Invex already had${d.received_at ? `, since ${fmtDate(d.received_at)}` : ''}${d.location_name ? ` at ${d.location_name}` : ''}. Nothing was added. Check that the box was counted once.`;
    case 'transfer_difference': return `${d.counted === null ? `${who} counted more than was sent. What was not sent is` : `${who} counted ${d.counted}, but ${d.sent} ${d.sent === 1 ? 'was' : 'were'} sent. The other ${r.quantity} ${r.quantity === 1 ? 'is' : 'are'}`} not in the stock.${r.from_location_name ? ` ${r.from_location_name} can have too many in Invex now, because more left than was recorded there.` : ''}${r.status !== 'waiting' ? '' : r.from_location_name ? ` So both sites have it on their list of counts for that day. Count it at ${r.location_name} and at ${r.from_location_name}: then the stock is what is really there, and this is done.` : ' Count this item: what is really there is then in the stock.'}`;
    case 'count_difference': return countOffText(who, r);
    case 'count_changed': return d.counted === null ? `${who} counted this product. A record from before the count changed what Invex expected.`
      : `${who} counted ${d.counted}. Invex expected ${d.was.expected} then. A record from before the count was added, refused or undone later, so it is ${d.expected} now. The correction of the count was changed with it. Check that nothing was recorded twice.${d.transfers ? ` ${openText(d.transfers)} The pieces that this count added are used already. If they were those of the transfer, count this item once it is received.` : ''}`;
    case 'counted_twice': return countedTwiceText(who, d);
    case 'separate_delivery': return `${who} recorded this delivery while a transfer with the same product was on its way${d.transfers?.length ? ` from ${[...new Set(d.transfers.map((t: any) => t.from.name))].join(' and ')}` : ''}. Make sure it is not counted twice.${r.note ? '' : ' No reason was given.'}`;
    case 'held': return `${d.partly ? `These items of a record of ${who} are not saved yet` : `A record of ${who} was not applied`}${d.sent_by_name ? `, sent by ${d.sent_by_name}` : ''}. ${d.partly ? 'The rest is saved.' : d.items?.some((i: any) => i.code) ? '' : d.message ?? ''}`;
    default: return `${who} made a record that needs a look.`;
  }
}

/** Held sendings and counts: what applying them does, or why it cannot be done. */
function transferHint(r: Review, applies: boolean) {
  const kind = r.kind === 'held' && r.status === 'waiting' && r.details?.kind;
  if (kind === 'transfer_send') return applies && !r.details.partly ? 'If the parcel did leave, apply it. It is then a transfer of its own, without the request.' : '';
  if (kind !== 'transfer_receive') return '';
  if (r.reason === 'transfer_not_found') return 'Its sending is not in Invex yet. Wait until the other device sent it, then apply this.';
  if (r.details.partly) return 'These pieces count as missing. If they did come, open the transfer and say that they were found. Then refuse this.';
  return applies ? '' : 'The transfer was counted already. Compare the two counts, then refuse this one.';
}

const titleOf = (r: Review) => r.product_name ?? (r.kind === 'separate_delivery' ? 'Stock in' : RECORD[r.details?.kind] ?? humanize(r.details?.kind ?? 'record'));

/** What an admin can do about an item that could not be saved. */
const WHAT_NOW: Record<string, string> = {
  COUNT_WAITING: 'An earlier count of this product waits here too. Decide that one first.',
  PRODUCT_NOT_FOUND: 'This product was deleted. If the pieces were really moved, apply it: they are counted.',
  LABEL_UNKNOWN: 'Invex does not know this label. Enter this box by hand.',
  TOO_MANY_PIECES: 'With the rest it was more than 100,000 pieces. Apply it: it is saved as a record of its own.',
  EXPIRY_REQUIRED: 'The expiry date is missing. Read it on the box and enter it here. Without it the pieces go into a lot called "No date".',
};

/** What a count settles. */
const TO_COUNT = new Set(['short', 'transfer_difference', 'pack_size', 'counted_twice']);
const countAgain = (r: Review, what: string) => r.product_id && r.location_id && <CountLink product={r.product_id} site={r.location_id} label={`${r.product_name} at ${r.location_name}`}>{what}</CountLink>;
/** More came than was sent: the stock of both sites can be wrong. */
const countBoth = (r: Review) => can('sites.all') && r.product_id && r.from_location_id && (
  <>{countAgain(r, `Count at ${r.location_name}`)}<CountLink product={r.product_id} site={r.from_location_id} label={`${r.product_name} at ${r.from_location_name}`}>{`Count at ${r.from_location_name}`}</CountLink></>);

export default function ReviewsPage() {
  const [status, setStatus] = useState<string>('waiting');
  const [page, setPage] = useState(0);
  const [refusing, setRefusing] = useState<Review | null>(null);
  const [overriding, setOverriding] = useState<Review | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [failed, setFailed] = useState<{ id: number; text: string; code?: string; left_out?: LeftOut[] } | null>(null);
  const twice = useRef<Record<number, string[]>>({}); // what a review may be the same as, by everything Invex said so far: applied after that, it is something else
  const [decided, setDecided] = useState<{ title: string; text: string; /** A refused count: offer to count again. */ again?: Review } | null>(null); // here, or by somebody else meanwhile
  const [dates, setDates] = useState<Record<string, string>>({}); // `review id-item`: expiry dates filled in
  const { data, error, reload } = useLoad(() => apiJson<{ total: number; data: Review[] }>(`/reviews?status=${status}&limit=${PAGE}&offset=${page * PAGE}`), [status, page]);

  async function decide(r: Review, action: Action, more?: { note?: string; pack_size?: number; override_reason?: string }) {
    const again = action === 'apply' ? twice.current[r.id] : undefined;
    const items = action !== 'apply' ? [] : (r.details?.items ?? []).map((_: unknown, item: number) => ({ item, expiry: dates[`${r.id}-${item}`] })).filter((i: { expiry?: string }) => i.expiry);
    try {
      const { result } = await apiJson<{ result?: { reviews?: string[]; back?: string[]; counts?: CountAfter[] } }>(`/reviews/${r.id}/decide`, { method: 'POST', body: JSON.stringify({ action, ...more, ...(items.length && { items }), again }) });
      const counts = countsText(result?.counts ?? []);
      if (action === 'refuse' && r.kind === 'count_difference') setDecided({ title: 'Count refused', text: counts || `The stock of ${r.product_name} stays as it is. Somebody has to count it again.`, again: r });
      else if (counts) setDecided({ title: DONE[action], text: [counts, result?.back && backText(result.back)].filter(Boolean).join(' ') });
      else toast(doneText(result?.reviews?.length ? 'Applied, with something new to check' : DONE[action], result?.back));
    } catch (e: any) {
      twice.current[r.id] = [...new Set<string>([...again ?? [], ...(e.data?.twice ?? []).map((t: { id: string }) => t.id), ...(e.data?.left_out ?? []).flatMap((l: { twice?: string[] }) => l.twice ?? [])])];
      if (e.code !== 'ALREADY_DECIDED') throw e;
      setDecided({ title: titleOf(r), text: `${e.message}${/[.!?]$/.test(e.message) ? '' : '.'} Your choice changed nothing.` });
    }
    changed();
  }
  async function refuseAll(r: Review, { upTo, total }: Several, note: string) {
    const { data: { refused } } = await apiJson<{ data: { refused: number } }>('/reviews/refuse-held', { method: 'POST', body: JSON.stringify({ ...from(r), up_to: upTo, note }) });
    if (refused < total) setDecided({ title: `Refused ${refused} of ${total} records`, text: `Somebody already decided the other${total - refused === 1 ? ' one' : 's'}. Open All to see who, and what.` });
    else toast(`Refused ${refused} records`);
    changed();
  }
  const changed = () => { reload(); window.dispatchEvent(new Event(REVIEWS_EVENT)); };
  async function press(r: Review, action: Action, more?: { pack_size: number }) {
    setBusy(r.id); setFailed(null);
    try { await decide(r, action, more); } catch (e: any) {
      setFailed({ id: r.id, text: e.message, code: e.code, left_out: e.data?.left_out });
      if (e.code === 'BARCODE_GONE') reload(); // then it can be marked as checked
    }
    setBusy(null);
  }

  return (
    <>
      <header className="top-header">
        <div className="header-title"><h1>To review</h1><p>Counts that are far off, records Invex could not match with its stock, and write-offs</p></div>
      </header>
      <section className="page-shell page-pad">
        <div className="tab-bar">
          {TABS.map(([value, label]) => (
            <button key={label} type="button" className={status === value ? 'active' : ''} aria-pressed={status === value} onClick={() => { setStatus(value); setPage(0); }}>{label}</button>
          ))}
        </div>
        {!can('reviews.decide') && !!data?.data.length && <p className="field-hint">You can read these. An admin decides them.</p>}
        <ErrorText message={error} onRetry={reload} />
        {!data && !error && <div role="status"><span className="sr-only">Loading…</span>{[0, 1, 2].map((i) => <Skeleton key={i} height={110} radius={8} style={{ marginBottom: 12 }} />)}</div>}
        {data?.data.length === 0 && (
          <div className="list-empty"><div className="title">{status ? 'Nothing to review' : 'No reviews yet'}</div><div>Counts that are far off, records that need a look, and write-offs appear here.</div></div>
        )}
        <ul className="review-list">
          {data?.data.map((r) => {
            const applies = r.kind !== 'held' || canApply(r, failed?.id === r.id ? failed : null);
            const hint = transferHint(r, applies);
            const about: number[] = r.transfer_id ? [r.transfer_id] : (r.details?.transfers ?? []).map((t: { id: number }) => t.id);
            const ofTransfer = r.kind === 'count_difference' && r.details?.transfers?.length > 0;
            const samePerson = r.reason === 'same_person' || (failed?.id === r.id && failed.code === 'SAME_PERSON');
            return (
            <li key={r.id}>
              <div className="review-head">
                <span className="name">{titleOf(r)}</span>
                <StatusBadge tone={TONE[r.status]}>{r.status === 'waiting' ? REVIEW_KIND[r.kind] ?? humanize(r.kind) : r.status}</StatusBadge>
              </div>
              <p>{sentence(r)}</p>
              {r.note && <p>Note: {r.note}</p>}
              {r.kind === 'separate_delivery' && (
                <ul className="lots">{r.details?.items?.map((i: any) => <li key={i.product_id}><b>{i.quantity}</b> × {i.name}</li>)}</ul>
              )}
              {r.kind === 'person' && r.details?.items?.length > 0 && (
                <ul className="lots">{r.details.items.map((i: any, n: number) => <li key={n}>{i.quantity !== null && <><b>{i.quantity}</b> × </>}{i.name}</li>)}</ul>
              )}
              {r.kind === 'held' && r.details?.items?.length > 0 && (
                <ul className="lots">
                  {r.details.items.map((i: any, n: number) => {
                    const { code, message } = (failed?.id === r.id && failed.left_out?.find((l) => l.item === n)) || i;
                    const key = `${r.id}-${n}`;
                    return (
                      <li key={n}>
                        <b>{amountOf(i)}</b> × {i.name ?? 'Unknown product'}{i.lot && `, lot ${i.lot}`}{i.label_code && `, label ${i.label_code}`}
                        {code && <div className="sub" id={`why-${key}`}>{code === 'PRODUCT_NOT_FOUND' && !i.name ? 'Invex does not know this product. Enter the pieces by hand.' : WHAT_NOW[code] ?? message}</div>}
                        {code === 'EXPIRY_REQUIRED' && r.status === 'waiting' && can('reviews.decide') && (
                          <label className="review-date">Expiry date <input type="date" className="form-control" aria-label={`Expiry date of ${i.name}`} aria-describedby={`why-${key}`}
                            value={dates[key] ?? ''} onChange={(e) => setDates({ ...dates, [key]: e.target.value })} /></label>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              {hint ? <p>{hint}</p> : !applies && r.status === 'waiting' && <p>This cannot be applied. Refuse it, then enter what is missing by hand.</p>}
              {applies && r.comes_back && <p>If you apply this, {r.comes_back.join(' and ')} {r.comes_back.length === 1 ? 'is back in Products, because there are pieces of it' : 'are back in Products, because there are pieces of them'}.</p>}
              {r.details?.back && <p>{backText(r.details.back)}</p>}
              <p className="sub">{[r.location_name, r.device, r.sku, r.label_code && `Label ${r.label_code}`, `Made ${fmtDateTime(r.made_at ?? r.created_at)}`].filter(Boolean).join(' · ')}</p>
              {['count_difference', 'count_changed', 'counted_twice'].includes(r.kind) && r.status === 'waiting' && can('reviews.decide') && r.product_id && r.location_id && <RecentMovements product={r.product_id} site={r.location_id} />}
              {about.map((id) => <p key={id}><Link to={`/transfers/${id}`} className="link">See transfer {id}</Link></p>)}
              {r.status !== 'waiting' && <p className="sub">{humanize(r.status)} by {r.decided_by_name ?? 'someone'} on {fmtDateTime(r.decided_at)}{r.decision_note && `: ${r.decision_note}`}</p>}
              {failed?.id === r.id && <ErrorText message={failed.text} />}
              {r.status === 'waiting' && (can('reviews.decide') || TO_COUNT.has(r.kind)) && (
                <div className="review-actions">
                  {TO_COUNT.has(r.kind) && ((r.kind === 'transfer_difference' && countBoth(r)) || countAgain(r, 'Count this item'))}
                  {!can('reviews.decide') ? null : r.kind === 'pack_size' && r.pack_size !== null ? <PackSizeForm review={r} busy={busy === r.id} onSave={(pack_size) => press(r, 'checked', { pack_size })} /> : r.kind === 'write_off' || r.kind === 'held' || r.kind === 'separate_delivery' || r.kind === 'count_difference' ? (
                    <>
                      <button type="button" className="btn btn-secondary" disabled={busy === r.id} onClick={() => setRefusing(r)}>Refuse</button>
                      {ofTransfer && <button type="button" className="btn btn-primary" disabled={busy === r.id} onClick={() => press(r, 'transfer')}>Those of the transfer</button>}
                      {applies && <button type="button" className={ofTransfer ? 'btn btn-secondary' : 'btn btn-primary'} disabled={busy === r.id} onClick={() => (samePerson ? setOverriding(r) : press(r, r.kind === 'held' ? 'apply' : r.kind === 'separate_delivery' ? 'accept' : 'approve'))}>{r.kind === 'held' ? 'Apply it now' : r.kind === 'separate_delivery' ? 'Accept' : ofTransfer ? 'Really extra: add them' : 'Approve'}</button>}
                    </>
                  ) : <button type="button" className="btn btn-primary" disabled={busy === r.id} onClick={() => press(r, 'checked')}>Mark as checked</button>}
                </div>
              )}
            </li>
            );
          })}
        </ul>
        <Pager page={page} total={data?.total ?? 0} size={PAGE} onPage={setPage} />
      </section>
      {overriding && <OverrideDialog onApply={(override_reason) => decide(overriding, 'apply', { override_reason })} onClose={() => setOverriding(null)} />}
      {refusing && <RefuseDialog review={refusing} onRefuse={(note, all) => (all ? refuseAll(refusing, all, note) : decide(refusing, 'refuse', { note }))} onClose={() => setRefusing(null)} />}
      {decided && (
        <Modal title={decided.title} onClose={() => setDecided(null)} width={440}>
          <div className="modal-body"><p>{decided.text}</p></div>
          <div className="modal-footer">
            {decided.again && countAgain(decided.again, 'Count again')}
            <button type="button" className="btn btn-primary" autoFocus onClick={() => setDecided(null)}>Close</button>
          </div>
        </Modal>
      )}
    </>
  );
}

/** One person sent and received it, or nobody knows who did: an admin allows it and says why. */
function OverrideDialog({ onApply, onClose }: { onApply: (reason: string) => Promise<void>; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try { await onApply(reason.trim()); onClose(); } catch (err: any) { setError(err.message); setBusy(false); }
  }
  return (
    <Modal title="Why does one person do both?" onClose={onClose} width={440}>
      <form onSubmit={submit}>
        <div className="modal-body">
          <ErrorText message={error} />
          <p style={{ marginBottom: 12 }}>If you apply it, this count goes into the stock. Your reason stays with the transfer.</p>
          <div className="form-group">
            <label htmlFor="override-reason">Reason</label>
            <textarea id="override-reason" className="form-control" rows={3} maxLength={500} required autoFocus value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Apply it'}</button>
        </div>
      </form>
    </Modal>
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

/** Whose held records go together: the person's, or the device's when nobody is known. */
const from = (r: Review) => (r.user_id ? { user_id: r.user_id } : { device_id: r.device_id });

/** All waiting records of the same person or device: how many, and the newest one counted here. */
type Several = { upTo: number; total: number };
function RefuseDialog({ review, onRefuse, onClose }: { review: Review; onRefuse: (note: string, all?: Several) => Promise<void>; onClose: () => void }) {
  const held = review.kind === 'held';
  const delivery = review.kind === 'separate_delivery';
  const count = review.kind === 'count_difference';
  const same = useLoad(() => (held && !review.details?.made_as // not from an account of Invex: one by one
    ? apiJson<{ total: number; data: Review[] }>(`/reviews?status=waiting&kind=held&limit=1&${new URLSearchParams(Object.entries(from(review)).map(([k, v]) => [k, String(v)]))}`)
    : Promise.resolve(null)), [review.id]);
  const total = same.data?.total ?? 0;
  const [all, setAll] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try { await onRefuse(note.trim(), all && same.data ? { upTo: same.data.data[0].id, total } : undefined); onClose(); } catch (err: any) { setError(err.message); setBusy(false); }
  }
  return (
    <Modal title={all ? `Refuse ${total} records` : held ? 'Refuse this record' : delivery ? 'Refuse this delivery' : count ? 'Refuse this count' : 'Refuse this write-off'} onClose={onClose} width={440}>
      <form onSubmit={submit}>
        <div className="modal-body">
          <ErrorText message={error} />
          <p style={{ marginBottom: 12 }}>{delivery ? 'The whole stock in is undone: its pieces leave the stock again.' : count ? refuseCountText(review.details) : !held ? review.count_assumed ? 'A count since then did not find these pieces. If you refuse, the stock is corrected to that count, or the count waits here for you.' : 'The pieces stay in stock.' : all ? 'The stock stays as it is. The records are kept here with your reason.' : 'The stock stays as it is. The record is kept here with your reason.'}</p>
          {total > 1 && (
            <label className="refuse-all"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Refuse all {total} records of {review.made_by ?? review.device} that were not applied</label>
          )}
          <div className="form-group">
            <label htmlFor="refuse-note">Reason{held ? '' : ' (optional)'}</label>
            <textarea id="refuse-note" className="form-control" rows={3} maxLength={500} required={held} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : all ? `Refuse ${total} records` : 'Refuse'}</button>
        </div>
      </form>
    </Modal>
  );
}
