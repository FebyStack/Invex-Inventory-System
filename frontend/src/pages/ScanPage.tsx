import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useBlocker, useNavigate } from 'react-router-dom';
import { fmtDateTime, fmtDay, fmtRecent, fullName } from '@/lib/format';
import { fieldError } from '@/lib/formErrors';
import type { Lot, Person, Snapshot, StockLabel, StockProduct } from '@/lib/offline/db';
import { useDraft } from '@/lib/offline/drafts';
import { finishedList, isLeft, touchList, useLeftList } from '@/lib/offline/leftList';
import { isExpired, lotKey, pickLots, today, type Reason } from '@/lib/offline/stock';
import { beforeSaving, getSync, saveRecord, syncNow, useSync, type Saved } from '@/lib/offline/sync';
import { outcomeNote, type SentList } from '@/lib/offline/unanswered';
import { addNote, tickNote, type Note } from '@/lib/offline/waiting';
import type { Pin } from '@/lib/pin';
import { addBox, datedLine, isPast, labelTrouble, lotOf, packOf, piecesApart, takeOff, withDate, type Box, type Row } from '@/lib/scan';
import { needsHomeScreen } from '@/lib/homeScreen';
import { can, isLeaving, isShared } from '@/lib/session';
import { playSaved, wakeSound } from '@/lib/sound';
import { ConfirmDialog, ErrorText, Modal } from '@/components/Modal';
import Scanner from '@/components/scan/Scanner';
import WhoAreYou from '@/components/scan/WhoAreYou';
import Select from '@/components/Select';
import DoneBar from '@/components/stock/DoneBar';
import ItemList from '@/components/stock/ItemList';
import SavedSheet from '@/components/stock/SavedSheet';
import SiteStock from '@/components/stock/SiteStock';
import Stepper from '@/components/stock/Stepper';

type Kind = 'stock_out' | 'stock_in';
/**
 * `expired`: found among the boxes of another reason. They become the next record, because one record has one reason.
 * `same`: product → the expiry date somebody said its next boxes have too. `started`: when the first box came on the list.
 * `sent`: Invex did not answer when this list was sent, and `data` is what it was then.
 */
type Form = { rows: Row[]; reason: Reason; note: string; expired: Row[]; same: Record<number, string>; started: number; sent?: { list: SentList; data: string } };
/** A box that waits for an answer. `line`: does it have the date of this line? */
type Question = { box: Box; again: boolean; pack?: number; asked?: boolean; line?: Row };
/** The last box, when it got the date of the line it went to (`key`). `box`: as it was read, without that date. */
type Taken = { key: number; box: Box; pack: number; asked: boolean };

const EMPTY: Form = { rows: [], reason: 'used', note: '', expired: [], same: {}, started: 0 };
const startOf = (f: Form) => (f.rows.length + f.expired.length ? f.started : Date.now());
const REASONS: [Reason, string][] = [['used', 'Used'], ['damaged', 'Damaged'], ['expired', 'Expired'], ['other', 'Other']];
const MAX_ITEMS = 100;
const ABOUT_PIN = /^(PIN_|WHO_)/;

/** "3 on the list, all expire Mar 31, 2028", so that a box with another date is noticed. */
const countText = ({ quantity, expiry }: Row) => `${quantity || 0} on the list${expiry && `, ${quantity === '1' ? 'expires' : 'all expire'} ${fmtDay(expiry)}`}`;
const lotText = ({ lot, expiry }: { lot: string | null; expiry: string | null }) => [lot && `lot ${lot}`, expiry && `${isExpired({ expiry }) ? 'expired' : 'expires'} ${fmtDay(expiry)}`].filter(Boolean).join(', ');

export default function ScanPage({ kind }: { kind: Kind }) {
  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <h1>{kind === 'stock_out' ? 'Stock out' : 'Stock in'}</h1>
          <p>{kind === 'stock_out' ? 'What leaves the shelf' : 'What arrives at your site'}</p>
        </div>
        <div className="header-actions"><Link to="/stock" className="btn btn-secondary">Close</Link></div>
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
  const listKey = `${kind} ${stock.site.id}`;
  const [{ rows, reason, note, expired, same, started, sent }, change] = useDraft<Form>(listKey, EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [questions, setQuestions] = useState<Question[]>([]);
  const [removed, setRemoved] = useState(0);
  const [asking, setAsking] = useState(false);
  const [saved, setSaved] = useState<{ result: Saved; lines: string[] } | null>(null);
  const [twin, setTwin] = useState<Note | null>(null);
  const [taken, setTaken] = useState<Taken | null>(null);
  const last = useRef<{ before: Row[]; after: Row[]; product: number; apart: boolean; pieces?: number }>(null); // so that a box read better a moment later is not counted twice
  const busy = useRef(false); // a double tap comes before React has disabled the button
  const leaving = useRef<AbortController | null>(null);
  useEffect(() => () => leaving.current?.abort(), []);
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
    setError(`The reason was chosen by ${before.full_name}, so it is "Used" again. Choose the reason, then press Done.`);
    return false;
  }
  const left = useRef(false);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => unsaved && !left.current && currentLocation.pathname !== nextLocation.pathname);
  const [found, goOn] = useLeftList(listKey, unsaved, saving || !!saved || !!twin || blocker.state === 'blocked');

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
      if (after.length > MAX_ITEMS) { setError(`One record holds up to ${MAX_ITEMS} items. Press Done, then add the rest.`); return f; }
      last.current = { before, after, product: box.product.id, apart: alone, pieces };
      const row = after.find((r) => !before.includes(r))!;
      const now = box.label ? `${out ? `the box with ${box.label.pieces_left} left` : `a box of ${box.label.pieces}`} is on the list` : countText(row);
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
    change((f) => ({ ...f, started: startOf(f), ...(f.rows.length ? { expired: add(f.expired) } : { reason: 'expired', rows: add([]) }) }));
    setStatus(rows.length ? `${fullName(box.product)}: comes next, as expired. Press Done for this list first.` : `${fullName(box.product)}: on the list as expired.`);
  }

  /** What Invex gets. */
  function dataOf() {
    const items = rows.map((r) => ({
      product_id: r.product_id, quantity: Number(r.quantity), code: r.raw ?? undefined, pack_size: r.pack_size ?? undefined, label_code: r.label?.code, chosen: r.chosen,
      ...(out ? r.lot && { batch_id: r.lot.id ?? undefined, lot: r.lot.lot } : r.expiry && { lot: r.lotNo.trim() || undefined, expiry: r.expiry }),
    }));
    return out ? { reason, ...(reason === 'other' && { note: note.trim() }), items } : { items };
  }
  /** This list is in Invex. Expired boxes found among the others come next. */
  function takeOffScreen() {
    finishedList(listKey);
    change((f) => (f.expired.length ? { ...EMPTY, reason: 'expired', rows: f.expired, started: f.started } : EMPTY));
    last.current = null; chosen.current = null;
    setAsking(false); setStatus(''); setError('');
  }
  function showSaved(result: Saved, lines: string[]) {
    takeOffScreen();
    setSaved({ result, lines });
    playSaved();
  }

  // Invex said what became of this list, which it had not answered for.
  const outcome = useSync().sent[sent?.list.id ?? ''];
  useEffect(() => {
    if (!sent || !outcome) return;
    if (outcome.status === 'refused') { // never saved: Done sends it as a new one
      change((f) => ({ ...f, sent: undefined }));
      if (!busy.current) setError('This list was not saved. Press Done again.');
    } else if (sent.data === JSON.stringify(dataOf()) && (chosen.current?.id ?? null) === (sent.list.who?.id ?? null)) showSaved(outcome, sent.list.lines);
    else { // changed since, or taken over by somebody else
      takeOffScreen();
      addNote(outcomeNote(sent.list, true, fmtDateTime(sent.list.made_at)));
      setTimeout(() => [...document.querySelectorAll('.page-note[role=alert]')].at(-1)?.scrollIntoView({ block: 'center' }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for every answer, with the list as it is then
  }, [sent, outcome]);

  async function save(pin?: Pin) {
    if (busy.current) return;
    busy.current = true;
    setSaving(true); setError('');
    const data = dataOf();
    const lines = rows.map((r) => {
      const product = stock.products.find((p) => p.id === r.product_id);
      const lot = !out ? { lot: r.lotNo.trim(), expiry: r.expiry } : r.label ?? r.lot;
      const from = lot && lotText(lot);
      return `${r.quantity} × ${product ? fullName(product) : 'Unknown product'}${from ? ` (${from})` : ''}`;
    });
    const title = !out ? 'Stock in' : reason === 'used' ? 'Stock out' : `Stock out, ${reason}`;
    const { signal } = leaving.current = new AbortController();
    try {
      const before = await beforeSaving(listKey, started, pin?.user_id, sent?.list);
      if (before === 'known') return; // the effect above says it
      if (before) { setAsking(false); return setTwin(before); }
      const result = await saveRecord(kind, stock.site.id, data, { title, lines }, signal, pin);
      if (result.status !== 'refused') return showSaved(result, lines);
      void syncNow(); // the numbers on this screen, or the names, were old
      if (pin && ABOUT_PIN.test(result.code)) return result.message;
      const row = result.item === undefined ? undefined : rows[result.item];
      if (row) { setRow(row.key, { error: result.message }); setTimeout(() => document.getElementById(`quantity-${row.key}`)?.scrollIntoView({ block: 'center' })); } // after the error above the list came into view
      setError(row ? 'Not saved. Check the item marked below.' : `Not saved. ${result.message}`);
      setAsking(false);
    } catch (err: any) {
      if (signal.aborted) return; // another list may be on the screen now
      if (err.list) change((f) => ({ ...f, sent: { list: err.list, data: JSON.stringify(data) } }));
      if (pin) return err.message as string;
      setError(err.message);
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }
  function done(e: FormEvent) {
    e.preventDefault();
    if (found || (unsaved && isLeft(listKey))) return;
    if (!rows.length) return fieldError('item-search', 'Add an item first.');
    wakeSound();
    if (isShared()) setAsking(true);
    else void save();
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
  const takenRow = taken && rows.find((r) => r.key === taken.key && r.expiry);
  const otherDate = takenRow && <button type="button" className="btn btn-secondary other-date" onClick={() => putApart({ ...taken, from: taken.key })}>Another date</button>;
  return (
    <form onSubmit={done} className="scan-form">
      <fieldset disabled={saving} className="scan-find">
        <Scanner stock={stock} onBox={onBox} refuse={(label) => labelTrouble(label, out)} status={status} action={otherDate} removed={removed} paused={saving || asking || found || !!question || !!saved || !!twin || blocker.state === 'blocked'} />
      </fieldset>
      <fieldset disabled={saving} className="scan-list">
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
        <ItemList rows={rows} products={stock.products} onChange={setRow} onRemove={onRemove}
          pieces={({ label }) => (label ? out ? { max: (stock.labels.find((l) => l.code === label.code) ?? label).pieces_left } : { fixed: true } : {})}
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
        {expired.length > 0 && <p className="field-hint warn">{expired.length === 1 ? '1 expired item comes' : `${expired.length} expired items come`} next. Press Done for this list first.</p>}
      </fieldset>
      <DoneBar items={rows.length} busy={saving} />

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
      {asking && !found && <WhoAreYou people={stock.people ?? []} onPerson={takesOver} onPin={save} onClose={() => setAsking(false)} />}
      {saved && <SavedSheet saved={saved.result} lines={saved.lines} onAnother={() => { setSaved(null); document.querySelector('.scanner')?.scrollIntoView({ block: 'center' }); }} onClose={() => { if (unsaved) setSaved(null); else navigate('/stock'); }} />}
      {twin && <SameList note={twin} onSame={() => { tickNote(twin.id); setTwin(null); takeOffScreen(); }}
        onOther={() => { tickNote(twin.id); setTwin(null); if (isShared()) setAsking(true); else void save(); }} />}
      {found && <FoundList started={started} rows={[...rows, ...expired]} products={stock.products} onDecide={decide} />}
      {blocker.state === 'blocked' && (
        <ConfirmDialog title="Leave without saving?" danger confirmLabel="Leave"
          text={sent || (saving && needsHomeScreen()) ? 'Invex did not answer yet, so this list may be saved already. Invex tells you as soon as it knows.' : 'The items on this list are not saved. Nothing leaves or enters the stock.'}
          onConfirm={() => { left.current = true; change(null); blocker.proceed(); }} onClose={() => { if (!left.current) blocker.reset(); }} />
      )}
    </form>
  );
}

/** On a shared device: a list somebody started and left. Only one of the two buttons answers, so neither has the focus. */
function FoundList({ started, rows, products, onDecide }: { started: number; rows: Row[]; products: StockProduct[]; onDecide: (keep: boolean) => void }) {
  const items = rows.map((r) => {
    const product = products.find((p) => p.id === r.product_id);
    return `${r.quantity || 0} ${product ? fullName(product) : 'Unknown product'}`;
  });
  const more = items.length - 5;
  return (
    <Modal title="Is this your list?" onClose={() => {}} width={420}>
      <div className="modal-body">
        <p>This list was started at {fmtRecent(started)}: <b>{items.slice(0, 5).join(', ')}{more > 0 && ` and ${more} more`}</b>. Go on, or start again?</p>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn btn-secondary btn-lg" onClick={() => onDecide(false)}>Start again</button>
        <button type="button" className="btn btn-secondary btn-lg" onClick={() => onDecide(true)}>Go on</button>
      </div>
    </Modal>
  );
}

/** This person's list before this one is saved, which they could not know when they made this one. Only a button answers. */
function SameList({ note, onSame, onOther }: { note: Note; onSame: () => void; onOther: () => void }) {
  return (
    <Modal title="Is this the same list?" onClose={() => {}} width={420}>
      <div className="modal-body">
        <p>Invex did not answer for your list before, but it is saved ({fmtDateTime(note.saved!.made_at)}):</p>
        <ul className="twin-lines">{note.lines.map((line, i) => <li key={i}>{line}</li>)}</ul>
        <p>Is the list on the screen the same one?</p>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn btn-secondary btn-lg" onClick={onSame}>Yes, the same</button>
        <button type="button" className="btn btn-secondary btn-lg" onClick={onOther}>No, save this one too</button>
      </div>
    </Modal>
  );
}

/** Asked once for every barcode: stock is counted in pieces, and one box can hold many. */
function PackSizeDialog({ box, onSave, onClose }: { box: Box; onSave: (pack: number) => void; onClose: () => void }) {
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

/** `onRecord`: only where expired pieces can go out. `onWrongDate`: only for a date that was read from a photo. */
function ExpiredDialog({ box, onRecord, onWrongDate, onClose }: { box: Box; onRecord?: () => void; onWrongDate?: () => void; onClose: () => void }) {
  const expiry = box.expiry ?? lotOf(box)?.expiry;
  const known = box.product.lots.some((l) => isExpired(l) && l.quantity > 0);
  return (
    <Modal title="This box has expired" onClose={onClose} width={440}>
      <div className="modal-body">
        <p><b>{fullName(box.product)}</b>{box.lot && `, lot ${box.lot}`}</p>
        <p className="expired-on">Expired {fmtDay(expiry)}</p>
        <p>{onRecord ? known ? 'Do not use it. Take it off the shelf and record it as expired.'
          : 'Do not use it. Take it off the shelf and show it to an admin. Invex has no expired pieces of this product here, so there is nothing to record.' : 'It cannot go into the stock. Put it aside for the supplier.'}</p>
      </div>
      <div className="modal-footer sign-out-choices">
        <button type="button" className="btn btn-ghost btn-lg" onClick={onClose}>Close</button>
        {onWrongDate && <button type="button" className="btn btn-secondary btn-lg" onClick={onWrongDate}>The date was read wrong</button>}
        {onRecord && known && <button type="button" className="btn btn-primary btn-lg" onClick={onRecord} autoFocus>Record as expired</button>}
      </div>
    </Modal>
  );
}

/** Stock out: which lot the pieces come from. Left alone, the one that expires first. */
function LotChoice({ row, product, reason, onChange }: { row: Row; product: StockProduct; reason: Reason; onChange: (lot: Lot | null) => void }) {
  const quantity = Number(row.quantity) || 0;
  const first = pickLots(product, Math.max(1, quantity), reason);
  const chosen = row.lot && (product.lots.find((l) => lotKey(l) === lotKey(row.lot!)) ?? { ...row.lot, quantity: 0 });
  const expired = product.lots.filter(isExpired).reduce((sum, l) => sum + l.quantity, 0);
  const mustBeGood = product.track_expiry && (reason === 'used' || reason === 'other');
  const here = chosen ? chosen.quantity : reason === 'expired' ? expired : mustBeGood ? product.on_hand - expired : product.on_hand;
  const lots = chosen && !product.lots.some((l) => lotKey(l) === lotKey(chosen)) ? [chosen, ...product.lots] : product.lots;
  const warning = quantity > here
    ? here <= 0 && !chosen && expired > 0 && mustBeGood ? 'What is left here has expired. If you are throwing it away, choose Expired as the reason.'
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
              { value: '', label: first.length > 1 ? first.map((f) => `${f.quantity} from lot ${f.lot.lot}`).join(', ') : first.length ? `Take ${lotText(first[0].lot)}` : 'The one that expires first' },
              ...lots.map((l) => ({ value: lotKey(l), label: `Take ${lotText(l)} (${l.quantity} here)` })),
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
function LabelledBox({ row, label, product, reason, onChange }: { row: Row; label: StockLabel; product: StockProduct; reason: Reason | null; onChange: (next: Partial<Row>) => void }) {
  const past = product.track_expiry && isExpired(label);
  const warning = !reason ? '' : past && (reason === 'used' || reason === 'other') ? 'This box has expired. If you are throwing it away, choose Expired as the reason.'
    : !past && reason === 'expired' && label.expiry ? 'This box has not expired yet.' : '';
  return (
    <>
      <p className="box-left"><b>{reason ? `Box: ${label.pieces_left} of ${label.pieces} left` : `Box of ${label.pieces}`}</b>{' '}<span className="sub">{lotText(label)}</span></p>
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
