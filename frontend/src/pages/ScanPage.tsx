import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useBlocker, useNavigate } from 'react-router-dom';
import { fmtDay, fullName } from '@/lib/format';
import { fieldError } from '@/lib/formErrors';
import type { Lot, Snapshot, StockLabel, StockProduct } from '@/lib/offline/db';
import { useDraft } from '@/lib/offline/drafts';
import { isExpired, lotKey, pickLots, today, type Reason } from '@/lib/offline/stock';
import { getSync, syncNow } from '@/lib/offline/sync';
import type { Sent } from '@/lib/offline/unanswered';
import { leaveText, useSaveList } from '@/lib/offline/useSaveList';
import type { Pin } from '@/lib/pin';
import { addBox, isPast, labelTrouble, lotOf, packOf, type Box, type Row } from '@/lib/scan';
import { can, isLeaving, isShared } from '@/lib/session';
import { wakeSound } from '@/lib/sound';
import { ConfirmDialog, ErrorText, Modal } from '@/components/Modal';
import Scanner from '@/components/scan/Scanner';
import WhoAreYou from '@/components/scan/WhoAreYou';
import Select from '@/components/Select';
import DoneBar from '@/components/stock/DoneBar';
import ItemList from '@/components/stock/ItemList';
import SameList from '@/components/stock/SameList';
import SavedSheet from '@/components/stock/SavedSheet';
import SiteStock from '@/components/stock/SiteStock';
import Stepper from '@/components/stock/Stepper';

type Kind = 'stock_out' | 'stock_in';
/** `expired`: found among the boxes of another reason. They become the next record, because one record has one reason. */
type Form = { rows: Row[]; reason: Reason; note: string; expired: Row[]; sent?: Sent };

const EMPTY: Form = { rows: [], reason: 'used', note: '', expired: [] };
const REASONS: [Reason, string][] = [['used', 'Used'], ['damaged', 'Damaged'], ['expired', 'Expired'], ['other', 'Other']];
const MAX_ITEMS = 100;
const ABOUT_PIN = /^(PIN_|WHO_)/;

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
  const [{ rows, reason, note, expired, sent }, change] = useDraft<Form>(`${kind} ${stock.site.id}`, EMPTY);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [questions, setQuestions] = useState<{ box: Box; again: boolean }[]>([]);
  const [asking, setAsking] = useState(false);
  const last = useRef<{ before: Row[]; after: Row[]; product: number }>(null); // so that a box read better a moment later is not counted twice
  const unsaved = rows.length + expired.length > 0;
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => { if (!isLeaving()) e.preventDefault(); }; // then there is a message with the items
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);
  const person = useRef<number>(undefined); // on a shared device: who entered their PIN last
  const { send, saving, saved, closeSaved, twin, answerTwin } = useSaveList<Form>({
    kind, siteId: stock.site.id, sent, change, takeOff: takeOffScreen,
    now: () => ({ data: dataOf(), who: person.current }), say: (text) => { setAsking(false); setError(text); },
  });
  const left = useRef(false);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => unsaved && !left.current && currentLocation.pathname !== nextLocation.pathname);

  const setRow = (key: number, next: Partial<Row>) => change((f) => ({ ...f, rows: f.rows.map((r) => (r.key === key ? { ...r, ...next } : r)) }));
  /** Off the list again, when nothing else changed since. */
  const takeOffLast = () => change((f) => (f.rows === last.current?.after ? { ...f, rows: last.current.before } : f));

  function put(box: Box, again: boolean, pack: number | null, asked = false) {
    change((f) => {
      const before = again && f.rows === last.current?.after && last.current.product === box.product.id ? last.current.before : f.rows;
      if (again && before === f.rows && !box.label) return f; // counted already, and changed by hand since
      const after = addBox(before, box, { out, pack: pack ?? 1, asked });
      if (after.length > MAX_ITEMS) { setError(`One record holds up to ${MAX_ITEMS} items. Press Done, then add the rest.`); return f; }
      last.current = { before, after, product: box.product.id };
      const row = after.find((r) => !before.includes(r))!;
      setStatus(`${fullName(box.product)}: ${box.label ? `${out ? `the box with ${box.label.pieces_left} left` : `a box of ${box.label.pieces}`} is` : row.quantity} on the list.`);
      return { ...f, rows: after };
    });
  }
  function onBox(box: Box, again: boolean) {
    setError('');
    if (box.label && [...rows, ...expired].some((r) => r.label?.code === box.label!.code)) return setStatus(`${fullName(box.product)}: this box is on the list already.`);
    const pack = box.raw && box.barcode ? packOf(box.barcode, rows, getSync().waiting.map((e) => e.record)) : 1;
    const refused = isPast(box) && !(out && (reason === 'expired' || reason === 'damaged'));
    if (refused && again) takeOffLast();
    if (refused || !pack) setQuestions((q) => [...q, { box, again: again && !refused }]);
    else put(box, again, pack);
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
    change((f) => (f.rows.length ? { ...f, expired: add(f.expired) } : { ...f, reason: 'expired', rows: add([]) }));
    setStatus(rows.length ? `${fullName(box.product)}: comes next, as expired. Press Done for this list first.` : `${fullName(box.product)}: on the list as expired.`);
  }

  /** What Invex gets. */
  function dataOf() {
    const items = rows.map((r) => ({
      product_id: r.product_id, quantity: Number(r.quantity), code: r.raw ?? undefined, pack_size: r.pack_size ?? undefined, label_code: r.label?.code,
      ...(out ? r.lot && { batch_id: r.lot.id ?? undefined, lot: r.lot.lot } : r.expiry && { lot: r.lotNo.trim() || undefined, expiry: r.expiry }),
    }));
    return out ? { reason, ...(reason === 'other' && { note: note.trim() }), items } : { items };
  }
  /** This list is in Invex. Expired boxes found among the others come next. */
  function takeOffScreen() {
    change((f) => (f.expired.length ? { ...EMPTY, reason: 'expired', rows: f.expired } : EMPTY));
    last.current = null;
    setAsking(false); setStatus(''); setError('');
  }
  async function save(pin?: Pin) {
    setError('');
    person.current = pin?.user_id;
    const lines = rows.map((r) => {
      const product = stock.products.find((p) => p.id === r.product_id);
      const lot = !out ? { lot: r.lotNo.trim(), expiry: r.expiry } : r.label ?? r.lot;
      const from = lot && lotText(lot);
      return `${r.quantity} × ${product ? fullName(product) : 'Unknown product'}${from ? ` (${from})` : ''}`;
    });
    const title = !out ? 'Stock in' : reason === 'used' ? 'Stock out' : `Stock out, ${reason}`;
    try {
      const refused = await send(dataOf(), { title, lines }, pin);
      if (!refused) return;
      void syncNow(); // the numbers on this screen, or the names, were old
      if (pin && ABOUT_PIN.test(refused.code)) return refused.message;
      const row = refused.item === undefined ? undefined : rows[refused.item];
      if (row) { setRow(row.key, { error: refused.message }); document.getElementById(`quantity-${row.key}`)?.scrollIntoView({ block: 'center' }); }
      setError(row ? 'Not saved. Check the item marked below.' : `Not saved. ${refused.message}`);
      setAsking(false);
    } catch (err: any) {
      if (pin) return err.message as string;
      setError(err.message);
    }
  }
  function done(e: FormEvent) {
    e.preventDefault();
    if (!rows.length) return fieldError('item-search', 'Add an item first.');
    wakeSound();
    if (isShared()) setAsking(true);
    else void save();
  }

  const onRemove = (key: number) => change((f) => {
    const kept = f.rows.filter((r) => r.key !== key);
    return { ...f, rows: kept, sent: kept.length ? f.sent : undefined }; // emptied: what comes next is another list
  });

  const [question] = questions;
  return (
    <form onSubmit={done} className="scan-form">
      <fieldset disabled={saving} className="scan-find">
        <Scanner stock={stock} onBox={onBox} refuse={(label) => labelTrouble(label, out)} status={status} paused={saving || asking || !!question || !!saved || !!twin || blocker.state === 'blocked'} />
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
            : product.track_expiry && <LotEntry row={row} onChange={(next) => setRow(row.key, { ...next, error: undefined })} />)} />
        {expired.length > 0 && <p className="field-hint warn">{expired.length === 1 ? '1 expired item comes' : `${expired.length} expired items come`} next. Press Done for this list first.</p>}
      </fieldset>
      <DoneBar items={rows.length} busy={saving} />

      {question && (isPast(question.box) && !(out && (reason === 'expired' || reason === 'damaged')) ? (
        <ExpiredDialog box={question.box} onClose={() => answered()} onRecord={out ? () => answered(() => recordExpired(question.box)) : undefined}
          onWrongDate={question.box.raw ? undefined : () => answered(() => put({ ...question.box, lot: null, expiry: null }, false, 1))} />
      ) : <PackSizeDialog box={question.box} onClose={() => answered()} onSave={(pack) => answered(() => put(question.box, question.again, pack, true))} />)}
      {asking && <WhoAreYou people={stock.people ?? []} onPin={save} onClose={() => setAsking(false)} />}
      {saved && <SavedSheet saved={saved.result} lines={saved.lines} onAnother={() => { closeSaved(); document.querySelector('.scanner')?.scrollIntoView({ block: 'center' }); }} onClose={() => { if (unsaved) closeSaved(); else navigate('/stock'); }} />}
      {twin && <SameList note={twin} onSame={() => answerTwin(true)} onOther={() => { answerTwin(false); if (isShared()) setAsking(true); else void save(); }} />}
      {blocker.state === 'blocked' && (
        <ConfirmDialog title="Leave without saving?" danger confirmLabel="Leave" text={leaveText(sent)}
          onConfirm={() => { left.current = true; change(null); blocker.proceed(); }} onClose={() => { if (!left.current) blocker.reset(); }} />
      )}
    </form>
  );
}

/** Asked once for every barcode: stock is counted in pieces, and one box can hold many. */
function PackSizeDialog({ box, onSave, onClose }: { box: Box; onSave: (pack: number) => void; onClose: () => void }) {
  const [value, setValue] = useState('1');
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
          <button type="submit" className="btn btn-primary btn-lg" autoFocus>Add</button>
        </div>
      </form>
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
        <input id={`expiry-${row.key}`} type="date" className="form-control" required min="2000-01-01" max="2099-12-31" value={row.expiry} onChange={(e) => onChange({ expiry: e.target.value })} />
        {row.expiry && row.expiry < today() && <p className="field-hint warn" role="status">This date has passed.</p>}
      </div>
      {!lotOnLabel && <div className="form-group">
        <label htmlFor={`lot-no-${row.key}`}>Lot number (optional)</label>
        <input id={`lot-no-${row.key}`} type="text" className="form-control" maxLength={50} autoComplete="off" value={row.lotNo} onChange={(e) => onChange({ lotNo: e.target.value })} />
      </div>}
    </div>
  );
}
