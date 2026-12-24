import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useBlocker, useNavigate } from 'react-router-dom';
import { fmtDay, fmtRecent, fullName } from '@/lib/format';
import { fieldError } from '@/lib/formErrors';
import { asksFirst } from '@/lib/modes';
import type { Lot, Person, Snapshot, StockLabel, StockProduct } from '@/lib/offline/db';
import { restOf, useDraft } from '@/lib/offline/drafts';
import { finishedList, isLeft, touchList, useLeftList } from '@/lib/offline/leftList';
import { expiredOf, isExpired, lotKey, pickLots, today, type Reason } from '@/lib/offline/stock';
import { getSync, syncNow } from '@/lib/offline/sync';
import { wordsOf } from '@/lib/offline/unanswered';
import { leaveText, useSaveList } from '@/lib/offline/useSaveList';
import type { Pin } from '@/lib/pin';
import { useWayBack } from '@/lib/phone';
import { addBox, datedLine, isPast, labelTrouble, lotOf, packOf, piecesApart, takeOff, withDate, type Box, type Row } from '@/lib/scan';
import { can, isLeaving, isShared } from '@/lib/session';
import { wakeSound } from '@/lib/sound';
import { emptyList, startOf, withExpired, type StockList } from '@/lib/stockList';
import { comingWith, type Incoming } from '@/lib/transfers';
import { ConfirmDialog, ErrorText, Modal } from '@/components/Modal';
import ListSheet from '@/components/scan/ListSheet';
import Scanner from '@/components/scan/Scanner';
import { useSheet } from '@/components/scan/useSheet';
import WhoAreYou from '@/components/scan/WhoAreYou';
import Select from '@/components/Select';
import EnteredBefore from '@/components/stock/EnteredBefore';
import ItemList from '@/components/stock/ItemList';
import KeptNote from '@/components/stock/KeptNote';
import SameList from '@/components/stock/SameList';
import SavedSheet from '@/components/stock/SavedSheet';
import SiteStock from '@/components/stock/SiteStock';
import Stepper from '@/components/stock/Stepper';
import { moveToCount } from '@/components/transfers/moveToCount';
import OnItsWay from '@/components/transfers/OnItsWay';

type Kind = 'stock_out' | 'stock_in';
/** A box that waits for an answer. `line`: does it have the date of this line? */
type Question = { box: Box; again: boolean; pack?: number; asked?: boolean; line?: Row };
/** The last box, when it got the date of the line it went to (`key`). `box`: as it was read, without that date. */
type Taken = { key: number; box: Box; pack: number; asked: boolean };

const REASONS: [Reason, string][] = [['used', 'Used'], ['damaged', 'Damaged'], ['expired', 'Expired'], ['other', 'Other']];
const MAX_ITEMS = 100;
const ABOUT_PIN = /^(PIN_|WHO_)/;

/** "3 on the list, all expire Mar 31, 2028", so that a box with another date is noticed. */
const countText = ({ quantity, expiry }: Row) => `${quantity || 0} on the list${expiry && `, ${quantity === '1' ? 'expires' : 'all expire'} ${fmtDay(expiry)}`}`;
const lotText = ({ lot, expiry }: { lot: string | null; expiry: string | null }) => [lot && `lot ${lot}`, expiry && `${isExpired({ expiry }) ? 'expired' : 'expires'} ${fmtDay(expiry)}`].filter(Boolean).join(', ');

export default function ScanPage({ kind }: { kind: Kind }) {
  const back = useWayBack('/stock');
  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <h1>{kind === 'stock_out' ? 'Stock out' : 'Stock in'}</h1>
          <p>{kind === 'stock_out' ? 'What leaves the shelf' : 'What arrives at your site'}</p>
        </div>
        <div className="header-actions"><Link to={back} className="btn btn-secondary">Close</Link></div>
      </header>
      <section className="page-shell page-pad stock-form">
        <SiteStock>{(stock) => <ScanForm key={stock.site.id} kind={kind} stock={stock} />}</SiteStock>
      </section>
    </>
  );
}

function ScanForm({ kind, stock }: { kind: Kind; stock: Snapshot }) {
  const out = kind === 'stock_out';
  const navigate = useNavigate();
  const back = useWayBack('/stock');
  const listKey = `${kind} ${stock.site.id}`;
  const [{ rows, reason, note, expired, same, started, sent }, change] = useDraft<StockList>(listKey, emptyList);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [questions, setQuestions] = useState<Question[]>([]);
  const [removed, setRemoved] = useState(0);
  const [asking, setAsking] = useState(false);
  const [taken, setTaken] = useState<Taken | null>(null);
  const [coming, setComing] = useState<Incoming[]>([]); // on its way here: is this stock in that transfer?
  const [separate, setSeparate] = useState(''); // why it is not
  const last = useRef<{ before: Row[]; after: Row[]; product: number; apart: boolean; pieces?: number }>(null); // so that a box read better a moment later is not counted twice
  const unsaved = rows.length + expired.length > 0;
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => { if (!isLeaving()) e.preventDefault(); }; // then there is a message with the items
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);
  // The reason and the note belong to whoever chose them. Without items nobody is asked before leaving, so they go too.
  const empty = useRef(true);
  useEffect(() => { empty.current = !unsaved; }, [unsaved]);
  useEffect(() => () => { if (empty.current) change(null); }, [change]);
  const chosen = useRef<Person>(null);
  /** On a shared device: another person than the one before takes this list over. Gives false when they have to look at it first. */
  function takesOver(person: Person) {
    const before = chosen.current;
    chosen.current = person;
    if (!out || !before || before.id === person.id || (reason === 'used' && !note)) return true;
    change((f) => ({ ...f, reason: 'used', note: '' }));
    setAsking(false);
    setError(`The reason was chosen by ${before.full_name}, so it is "Used" again. Choose the reason, then save.`);
    return false;
  }
  const { send, saving, saved, closeSaved, twin, answerTwin, twice, asks, answerTwice } = useSaveList<StockList>({
    kind, siteId: stock.site.id, listKey, sent, change, takeOff: takeOffScreen, drop: (lines) => change((f) => ({ ...f, rows: f.rows.filter((_, i) => !lines.includes(i)) })),
    now: () => ({ data: dataOf(), who: chosen.current?.id }), say: (text) => { setAsking(false); setError(text); },
  });
  const left = useRef(false);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => !left.current && asksFirst(Number(unsaved), currentLocation.pathname, nextLocation.pathname));
  useEffect(() => { if (blocker.state === 'blocked' && (saved || !unsaved) && !left.current) blocker.reset(); }, [blocker, saved, unsaved]); // saved while it was asked
  const [found, goOn] = useLeftList(listKey, unsaved, saving || !!saved || !!twin || !!twice || blocker.state === 'blocked');

  const setRow = (key: number, next: Partial<Row>) => change((f) => ({ ...f, rows: f.rows.map((r) => (r.key === key ? { ...r, ...next } : r)) }));
  /** Off the list again, when nothing else changed since. */
  const takeOffLast = () => change((f) => (f.rows === last.current?.after ? { ...f, rows: last.current.before } : f));

  /** `own`: this box, before it got the date of its line. `from`: the line it is on already, with a date it does not have. */
  function put(box: Box, again: boolean, pack: number, asked = false, { apart = false, own, from }: { apart?: boolean; own?: Box; from?: number } = {}) {
    change((f) => {
      const before = from ? takeOff(f.rows, from, pack * (box.count || 1)) : again && f.rows === last.current?.after && last.current.product === box.product.id ? last.current.before : f.rows;
      if (again && before === f.rows && !box.label) return f; // counted already, and changed by hand since
      const alone = apart || (again && !box.expiry && !!last.current?.apart); // read better, it still has another date
      const pieces = from ? piecesApart(f.rows, from, pack * (box.count || 1)) : again && before !== f.rows ? last.current?.pieces : undefined; // what somebody typed
      const after = addBox(before, box, { out, pack, asked, apart: alone, pieces });
      if (after.length > MAX_ITEMS) { setError(`One record holds up to ${MAX_ITEMS} items. Save this list, then add the rest.`); return f; }
      last.current = { before, after, product: box.product.id, apart: alone, pieces };
      const row = after.find((r) => !before.includes(r))!;
      const now = box.label ? `${!out ? `a box of ${box.label.pieces}` : box.label.pieces_left === null ? 'the box' : `the box with ${box.label.pieces_left} left`} is on the list` : countText(row);
      setStatus(`${fullName(box.product)}: ${now}.${!out && !box.label && box.product.track_expiry && !row.expiry ? ' Enter the expiry date.' : ''}`);
      setTaken(own ? { key: row.key, box: own, pack, asked } : null);
      return { ...f, rows: after, started: startOf(f) };
    });
  }
  /** On the list, once it is known which expiry date it has: a code without one says nothing about it. */
  function add(box: Box, again: boolean, pack: number, asked = false) {
    // The same box again has the date of the line it went to.
    const lines = !again ? rows : rows === last.current?.after ? rows.filter((r) => !last.current!.before.includes(r)) : [];
    const line = out ? null : datedLine(lines, box);
    if (!line) put(box, again, pack, asked);
    else if (again || same[box.product.id] === line.expiry || (box.lot && box.lot === line.lotNo)) put(withDate(box, line), again, pack, asked, { own: box });
    else setQuestions((q) => [...q, { box, again, pack, asked, line }]);
  }
  /** It has another date than the one it was asked about, or was counted under (`from`): a line of its own, and there the date is next. */
  function putApart({ box, again = false, pack = 1, asked, from }: Partial<Question> & { box: Box; from?: number }) {
    put(box, again, pack, asked, { apart: true, from });
    setTimeout(() => {
      const date = document.querySelector<HTMLElement>('.item-list > li input[type="date"]'); // the new line is on top
      date?.scrollIntoView({ block: 'center' });
      date?.focus({ preventScroll: true });
    });
  }
  function onBox(box: Box, again: boolean) {
    if (unsaved && isLeft(listKey)) return setStatus('Scan this box again.'); // first the question about the list
    touchList(listKey);
    setError('');
    if (!again) setRemoved(0);
    // Read better while it still waits for an answer: this one takes its place.
    const waits = again && questions.find((q) => q.box.product.id === box.product.id);
    if (waits) { setQuestions((q) => q.filter((other) => other !== waits)); again = waits.again; }
    if (box.label && [...rows, ...expired].some((r) => r.label?.code === box.label!.code)) return setStatus(`${fullName(box.product)}: this box is on the list already.`);
    const pack = box.raw && box.barcode ? packOf(box, rows, getSync().waiting.map((e) => e.record)) : 1;
    const refused = isPast(box) && !(out && (reason === 'expired' || reason === 'damaged'));
    if (refused && again) takeOffLast();
    if (refused || !pack) setQuestions((q) => [...q, { box, again: again && !refused }]);
    else add(box, again, pack);
  }
  function answered(next?: () => void) {
    setQuestions((q) => q.slice(1));
    next?.();
  }
  /** Expired boxes are one record of their own: this one, when it is still empty. */
  function recordExpired(box: Box) {
    const known = lotOf(box);
    const lot = known && isExpired(known) ? known : null;
    const add = (list: Row[]) => addBox(list, box, { out }).map((r) => (r.product_id === box.product.id && !r.lot ? { ...r, lot } : r));
    change((f) => withExpired(f, add));
    setStatus(rows.length ? `${fullName(box.product)}: comes next, as expired. Save this list first.` : `${fullName(box.product)}: on the list as expired.`);
  }

  /** What Invex gets. */
  function dataOf(why = separate) {
    const items = rows.map((r) => ({
      product_id: r.product_id, quantity: Number(r.quantity), code: r.raw ?? undefined, pack_size: r.pack_size ?? undefined, label_code: r.label?.code, chosen: r.chosen,
      ...(out ? r.lot && { batch_id: r.lot.id ?? undefined, lot: r.lot.lot } : r.expiry && { lot: r.lotNo.trim() || undefined, expiry: r.expiry }),
    }));
    return out ? { reason, ...(reason === 'other' && { note: note.trim() }), items } : { items, ...(why && { separate_delivery: { reason: why } }) };
  }
  /** This list is in Invex. Expired boxes found among the others come next. */
  function takeOffScreen() {
    finishedList(listKey);
    change((f) => restOf(f) ?? emptyList);
    last.current = null; chosen.current = null; setSeparate('');
    setAsking(false); setStatus(''); setError('');
  }
  async function save(pin?: Pin, why = separate) {
    setError('');
    const lines = rows.map((r) => {
      const product = stock.products.find((p) => p.id === r.product_id);
      const lot = !out ? { lot: r.lotNo.trim(), expiry: r.expiry } : r.label ?? r.lot;
      const from = lot && lotText(lot);
      return `${r.quantity} × ${product ? fullName(product) : 'Unknown product'}${from ? ` (${from})` : ''}`;
    });
    const title = !out ? 'Stock in' : reason === 'used' ? 'Stock out' : `Stock out, ${reason}`;
    try {
      const refused = await send(dataOf(why), { title, lines }, pin);
      if (!refused) return;
      void syncNow(); // the numbers on this screen, or the names, were old
      if (pin && ABOUT_PIN.test(refused.code)) return refused.message;
      if (refused.transfers) { // this device did not know about it yet
        setAsking(false);
        return setComing(refused.transfers.map((t) => ({ key: String(t.id), from: t.from.name, sent_at: t.sent_at, sent_by_id: 0, product_ids: [rows[refused.item!].product_id] })));
      }
      const row = refused.item === undefined ? undefined : rows[refused.item];
      if (row) { setRow(row.key, { error: refused.message }); setTimeout(() => document.getElementById(`quantity-${row.key}`)?.scrollIntoView({ block: 'center' })); } // after the error above the list came into view
      setError(row ? 'Not saved. Check the item marked below.' : `Not saved. ${refused.message}`);
      setAsking(false);
    } catch (err: any) {
      if (pin) return err.message as string;
      setError(err.message);
    }
  }
  function done(e: FormEvent) {
    e.preventDefault();
    if (found || (unsaved && isLeft(listKey))) return;
    if (!rows.length) return fieldError('item-search', 'Add an item first.');
    wakeSound();
    // A list that was sent without an answer may be in the stock already: Invex says that first, and asks about a transfer if it is not.
    const arrivals = out || sent ? [] : comingWith(stock, getSync().waiting, rows.map((r) => r.product_id));
    if (arrivals.length) setComing(arrivals);
    else proceed(sent ? separate : '');
  }
  function proceed(why: string) {
    setSeparate(why);
    setComing([]);
    if (!sent && asks(dataOf(why))) return; // one that was sent: Invex says first what became of it
    enter(why);
  }
  function enter(why = separate) {
    if (isShared()) setAsking(true);
    else void save(undefined, why);
  }

  function onRemove(key: number) {
    setStatus('');
    setRemoved(rows.find((r) => r.key === key)!.product_id);
    change((f) => {
      const left = f.rows.filter((r) => r.key !== key);
      return { ...f, rows: left, sent: left.length ? f.sent : undefined }; // emptied: what comes next is another list
    });
  }

  /** What to do with a list that somebody may have left. */
  function decide(keep: boolean) {
    setAsking(false); // whoever goes on says who they are again
    if (!keep) { change(null); last.current = null; setQuestions([]); setError(''); setStatus(''); }
    goOn();
  }

  const [question] = questions;
  const sheet = useSheet(rows, error);
  const takenRow = taken && rows.find((r) => r.key === taken.key && r.expiry);
  const otherDate = takenRow && <button type="button" className="btn btn-secondary other-date" onClick={() => putApart({ ...taken, from: taken.key })}>Another date</button>;
  return (
    <form onSubmit={done} className="scan-form">
      <fieldset disabled={saving} className="scan-find">
        <Scanner stock={stock} onBox={onBox} refuse={(label) => labelTrouble(label, out)} status={status} action={otherDate} removed={removed} paused={saving || asking || found || !!question || !!saved || !!twin || !!twice || !!coming.length || blocker.state === 'blocked' || sheet.view === 'list'} />
      </fieldset>
      <ListSheet sheet={sheet} items={rows.length} busy={saving}>
        {!sent && <KeptNote listKey={listKey} button={wordsOf(kind).button} />}
        {out && (
          <fieldset className="reasons">
            <legend>Reason</legend>
            {REASONS.map(([value, label]) => (
              <label key={value}>
                <input type="radio" name="reason" value={value} checked={reason === value} onChange={() => change((f) => ({ ...f, reason: value, rows: f.rows.map((r) => ({ ...r, error: undefined })) }))} />
                <span>{label}</span>
              </label>
            ))}
            {(reason === 'damaged' || reason === 'expired') && <p className="field-hint" role="status">{can('reviews.decide') ? 'This is written off at once.' : 'An admin will check this.'}</p>}
          </fieldset>
        )}
        {out && reason === 'other' && (
          <div className="form-group">
            <label htmlFor="stock-note">What happened</label>
            <textarea id="stock-note" className="form-control" rows={2} maxLength={500} required aria-describedby="stock-note-hint" value={note} onChange={(e) => change((f) => ({ ...f, note: e.target.value }))} />
            <p className="field-hint" id="stock-note-hint">Do not enter patient details.</p>
          </div>
        )}
        <ErrorText message={error} />
        <ItemList rows={rows} now={sheet.now} products={stock.products} onChange={(key, next) => { setStatus(''); setRow(key, next); }} onRemove={onRemove}
          pieces={({ label }) => (label ? out ? { max: (stock.labels.find((l) => l.code === label.code) ?? label).pieces_left ?? undefined } : { fixed: true } : {})}
          detail={(row, product) => (row.label
            ? <LabelledBox row={row} label={stock.labels.find((l) => l.code === row.label!.code) ?? row.label} product={product} reason={out ? reason : null} onChange={(next) => setRow(row.key, { ...next, error: undefined })} />
            : out
            ? <LotChoice row={row} product={product} reason={reason} onChange={(lot) => setRow(row.key, { lot, error: undefined })} />
            : product.track_expiry && (
              <>
                <LotEntry row={row} onChange={(next) => { if (next.expiry !== undefined) setStatus(''); setRow(row.key, { ...next, error: undefined }); }} />
                {row === takenRow && <div className="scan-said counted"><p>{countText(row)}.</p>{otherDate}</div>}
              </>
            ))} />
        {expired.length > 0 && <p className="field-hint warn">{expired.length === 1 ? '1 expired item comes' : `${expired.length} expired items come`} next. Save this list first.</p>}
      </ListSheet>

      {!found && question && (isPast(question.box) && !(out && (reason === 'expired' || reason === 'damaged')) ? (
        <ExpiredDialog box={question.box} onClose={() => answered()} onRecord={out ? () => answered(() => recordExpired(question.box)) : undefined}
          onWrongDate={question.box.raw ? undefined : () => answered(() => put({ ...question.box, lot: null, expiry: null }, false, 1))} />
      ) : question.line ? (
        <SameDateDialog box={question.box} expiry={question.line.expiry} onClose={() => answered()}
          onYes={() => answered(() => {
            change((f) => ({ ...f, same: { ...f.same, [question.box.product.id]: question.line!.expiry } }));
            put(withDate(question.box, question.line!), question.again, question.pack!, question.asked, { own: question.box });
          })}
          onOther={() => answered(() => putApart(question))} />
      ) : <PackSizeDialog box={question.box} onClose={() => answered()} onSave={(pack) => answered(() => add(question.box, question.again, pack, true))} />)}
      {!!coming.length && !found && <OnItsWay arrivals={coming} reason={separate} nameOf={(id) => { const p = stock.products.find((x) => x.id === id); return p ? fullName(p) : 'A deleted product'; }}
        stays={(t) => rows.some((r) => r.label || !t.product_ids.includes(r.product_id))} onClose={() => setComing([])} onSeparate={proceed}
        onReceive={(t) => { left.current = true; const stay = moveToCount(stock.site.id, t, rows); change((f) => ({ ...f, rows: stay })); navigate(`/scan/receive/${t.key}`); }} />}
      {asking && !found && <WhoAreYou people={stock.people ?? []} onPerson={takesOver} onPin={save} onClose={() => setAsking(false)} />}
      {saved && <SavedSheet saved={saved.result} lines={saved.lines} onAnother={() => { closeSaved(); document.querySelector('.scanner')?.scrollIntoView({ block: 'center' }); }} onClose={() => { if (unsaved) closeSaved(); else navigate(back); }} />}
      {twin && <SameList note={twin} onSame={() => answerTwin(true)} onOther={() => { answerTwin(false); enter(); }} />}
      {twice && <EnteredBefore twice={twice} onSame={() => answerTwice(true)} onOther={() => { if (answerTwice(false)) enter(); }} onClose={() => answerTwice(null)} />}
      {found && <FoundList started={started} rows={[...rows, ...expired]} products={stock.products} onDecide={decide} />}
      {blocker.state === 'blocked' && (
        <ConfirmDialog title={sent ? 'Leave this page?' : 'Leave without saving?'} danger confirmLabel="Leave"
          text={leaveText(kind, sent)}
          onConfirm={() => { left.current = true; change(null); blocker.proceed(); }} onClose={() => { if (!left.current) blocker.reset(); }} />
      )}
    </form>
  );
}

/** On a shared device: a list somebody started and left. Only one of the two buttons answers, so neither has the focus. */
export function FoundList({ what = 'list', started, rows, products, onDecide }: { what?: string; started: number; rows: Pick<Row, 'product_id' | 'quantity'>[]; products: StockProduct[]; onDecide: (keep: boolean) => void }) {
  const items = rows.map((r) => {
    const product = products.find((p) => p.id === r.product_id);
    return `${r.quantity || 0} ${product ? fullName(product) : 'Unknown product'}`;
  });
  const more = items.length - 5;
  return (
    <Modal title={`Is this your ${what}?`} onClose={() => {}} width={420}>
      <div className="modal-body">
        <p>This {what} was started at {fmtRecent(started)}: <b>{items.slice(0, 5).join(', ')}{more > 0 && ` and ${more} more`}</b>. Go on, or start again?</p>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn btn-secondary btn-lg" onClick={() => onDecide(false)}>Start again</button>
        <button type="button" className="btn btn-secondary btn-lg" onClick={() => onDecide(true)}>Go on</button>
      </div>
    </Modal>
  );
}

/** Asked once for every barcode: stock is counted in pieces, and one box can hold many. */
export function PackSizeDialog({ box, onSave, onClose }: { box: Box; onSave: (pack: number) => void; onClose: () => void }) {
  const [value, setValue] = useState('');
  useEffect(() => document.getElementById('pack-size')?.focus(), []);
  return (
    <Modal title="How many inside?" onClose={onClose} width={420}>
      <form onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); onSave(Number(value)); }}>
        <div className="pack-size">
          <p><b>{fullName(box.product)}</b></p>
          <p className="field-hint">Invex sees this barcode for the first time. How many does one scan count for?{box.product.unit_of_measure && ` The stock of this product is counted per ${box.product.unit_of_measure}.`} You are asked this once.</p>
          <Stepper id="pack-size" label="How many inside" value={value} onChange={setValue} />
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn-ghost btn-lg" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary btn-lg">Add</button>
        </div>
      </form>
    </Modal>
  );
}

/** Stock in: the code of this box has no date, and the one before it had one. Asked once for each date. */
function SameDateDialog({ box, expiry, onYes, onOther, onClose }: { box: Box; expiry: string; onYes: () => void; onOther: () => void; onClose: () => void }) {
  return (
    <Modal title="Same expiry date?" onClose={onClose} width={420}>
      <div className="modal-body">
        <p><b>{fullName(box.product)}</b></p>
        <p className="same-date">{fmtDay(expiry)}</p>
        <p>The barcode does not say the date. Look at the box.</p>
      </div>
      <div className="modal-footer sign-out-choices">
        <button type="button" className="btn btn-secondary btn-lg" onClick={onOther}>Another date</button>
        <button type="button" className="btn btn-primary btn-lg" onClick={onYes} autoFocus>Yes</button>
      </div>
    </Modal>
  );
}

/** `onRecord`: only where expired pieces can go out. `onWrongDate`: only for a date that was read from a photo. `advice`: what to do instead. */
export function ExpiredDialog({ box, advice = 'It cannot go into the stock. Put it aside for the supplier.', onRecord, onWrongDate, onClose }: { box: Box; advice?: string; onRecord?: () => void; onWrongDate?: () => void; onClose: () => void }) {
  const expiry = box.expiry ?? lotOf(box)?.expiry;
  const known = box.product.lots.some((l) => isExpired(l) && l.quantity !== 0);
  return (
    <Modal title="This box has expired" onClose={onClose} width={440}>
      <div className="modal-body">
        <p><b>{fullName(box.product)}</b>{box.lot && `, lot ${box.lot}`}</p>
        <p className="expired-on">Expired {fmtDay(expiry)}</p>
        <p>{onRecord ? known ? 'Do not use it. Take it off the shelf and record it as expired.'
          : 'Do not use it. Take it off the shelf and show it to an admin. Invex has no expired pieces of this product here, so there is nothing to record.' : advice}</p>
      </div>
      <div className="modal-footer sign-out-choices">
        <button type="button" className="btn btn-ghost btn-lg" onClick={onClose}>Close</button>
        {onWrongDate && <button type="button" className="btn btn-secondary btn-lg" onClick={onWrongDate}>The date was read wrong</button>}
        {onRecord && known && <button type="button" className="btn btn-primary btn-lg" onClick={onRecord} autoFocus>Record as expired</button>}
      </div>
    </Modal>
  );
}

const THROW_AWAY = 'If you are throwing it away, choose Expired as the reason.';
/** Stock out: which lot the pieces come from. Left alone, the one that expires first. `advice`: what to do with expired pieces. */
export function LotChoice({ row, product, reason, advice = THROW_AWAY, onChange }: { row: Row; product: StockProduct; reason: Reason; advice?: string; onChange: (lot: Lot | null) => void }) {
  const quantity = Number(row.quantity) || 0;
  const first = pickLots(product, Math.max(1, quantity), reason);
  const chosen = row.lot && (product.lots.find((l) => lotKey(l) === lotKey(row.lot!)) ?? { ...row.lot, quantity: 0 });
  const expired = expiredOf(product);
  const mustBeGood = product.track_expiry && (reason === 'used' || reason === 'other');
  // Null: nobody may know, so nothing is said about it.
  const here = chosen ? chosen.quantity : product.on_hand === null ? null : reason === 'expired' ? expired : mustBeGood ? product.on_hand - expired : product.on_hand;
  const lots = chosen && !product.lots.some((l) => lotKey(l) === lotKey(chosen)) ? [chosen, ...product.lots] : product.lots;
  const warning = here !== null && quantity > here
    ? here <= 0 && !chosen && expired > 0 && mustBeGood ? `What is left here has expired. ${advice}`
      : `Invex has ${Math.max(0, here)} ${chosen ? 'in this lot' : reason === 'expired' ? 'expired here' : 'here'}.`
    : chosen && isExpired(chosen) && mustBeGood ? 'This lot has expired.' : '';
  const scanned = lotOf({ product, lot: row.box?.lot ?? null });
  const other = row.box?.lot && first.length > 0 && !(chosen ? scanned && lotKey(chosen) === lotKey(scanned) : first.some((f) => scanned && lotKey(f.lot) === lotKey(scanned)));
  return (
    <>
      {lots.length > 0 && (
        <div className="lot-choice">
          <label htmlFor={`lot-${row.key}`}>Take</label>
          <Select id={`lot-${row.key}`} value={chosen ? lotKey(chosen) : ''} onChange={(key) => onChange(lots.find((l) => lotKey(l) === key) ?? null)}
            options={[
              { value: '', label: first.length > 1 ? first.map((f) => `${f.quantity} from lot ${f.lot.lot}`).join(', ') : first.length ? `${first[0].lot.quantity === null ? 'First' : 'Take'} ${lotText(first[0].lot)}` : 'The one that expires first' },
              ...lots.map((l) => ({ value: lotKey(l), label: `Take ${lotText(l)}${l.quantity === null ? '' : ` (${l.quantity} here)`}` })),
            ]} />
        </div>
      )}
      {other && (
        <p className="field-hint lot-other" role="status">
          The box you scanned is another lot: {row.box!.lot}. {scanned
            ? <button type="button" className="btn btn-secondary btn-sm" onClick={() => onChange(scanned)}>Use the scanned lot</button>
            : 'Invex has no pieces of it here.'}
        </p>
      )}
      {warning && !row.error && <p className="field-hint warn" role="status">{warning}</p>}
    </>
  );
}

/** A box with an Invex label: what is known about it, and its expiry date when the label has none. `reason`: null for stock in. */
export function LabelledBox({ row, label, product, reason, advice = THROW_AWAY, onChange }: { row: Row; label: StockLabel; product: StockProduct; reason: Reason | null; advice?: string; onChange: (next: Partial<Row>) => void }) {
  const past = product.track_expiry && isExpired(label);
  const warning = !reason ? '' : past && (reason === 'used' || reason === 'other') ? `This box has expired. ${advice}`
    : !past && reason === 'expired' && label.expiry ? 'This box has not expired yet.' : '';
  return (
    <>
      <p className="box-left"><b>{label.pieces_left === null ? 'Box with an Invex label' : reason ? `Box: ${label.pieces_left} of ${label.pieces} left` : `Box of ${label.pieces}`}</b>{' '}<span className="sub">{lotText(label)}</span></p>
      {!reason && product.track_expiry && !label.expiry && <LotEntry row={row} lotOnLabel={!!label.lot} onChange={onChange} />}
      {warning && !row.error && <p className="field-hint warn" role="status">{warning}</p>}
    </>
  );
}

/** Stock in: what is written on the box. */
function LotEntry({ row, lotOnLabel, onChange }: { row: Row; lotOnLabel?: boolean; onChange: (next: Partial<Row>) => void }) {
  return (
    <div className="lot-entry">
      <div className="form-group">
        <label htmlFor={`expiry-${row.key}`}>Expiry date</label>
        <input id={`expiry-${row.key}`} type="date" className="form-control" required min="2000-01-01" max="2099-12-31" value={row.expiry} onChange={(e) => onChange({ expiry: e.target.value, photo: false })} />
        {row.expiry && row.expiry < today() && <p className="field-hint warn" role="status">This date has passed.</p>}
        {row.photo && <p className="field-hint read" role="status">Read from the photo{row.expiry && `: ${fmtDay(row.expiry)}`}. Check it with the box.</p>}
      </div>
      {!lotOnLabel && <div className="form-group">
        <label htmlFor={`lot-no-${row.key}`}>Lot number (optional)</label>
        <input id={`lot-no-${row.key}`} type="text" className="form-control" maxLength={50} autoComplete="off" value={row.lotNo} onChange={(e) => onChange({ lotNo: e.target.value, photo: false })} />
      </div>}
    </div>
  );
}
