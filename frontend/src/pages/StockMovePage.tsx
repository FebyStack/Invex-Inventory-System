import { useEffect, useRef, useState, type FormEvent } from 'react';
import { fmtDay, fullName } from '@/lib/format';
import { fieldError } from '@/lib/formErrors';
import type { Lot, Snapshot, StockProduct } from '@/lib/offline/db';
import { useDraft } from '@/lib/offline/drafts';
import { isExpired, lotKey, pickLots, today, type Reason } from '@/lib/offline/stock';
import { saveRecord, syncNow, type Saved } from '@/lib/offline/sync';
import { can } from '@/lib/session';
import { ErrorText } from '@/components/Modal';
import Select from '@/components/Select';
import DoneBar from '@/components/stock/DoneBar';
import ItemList, { type ItemRow } from '@/components/stock/ItemList';
import ItemSearch from '@/components/stock/ItemSearch';
import SavedSheet from '@/components/stock/SavedSheet';
import SiteStock from '@/components/stock/SiteStock';

type Kind = 'stock_out' | 'stock_in';
/** `lot`: the one somebody chose to take from; `lotNo` and `expiry`: what is written on a box that comes in. */
type Row = ItemRow & { lot: Lot | null; lotNo: string; expiry: string };
type Form = { rows: Row[]; reason: Reason; note: string };

const EMPTY: Form = { rows: [], reason: 'used', note: '' };
const REASONS: [Reason, string][] = [['used', 'Used'], ['damaged', 'Damaged'], ['expired', 'Expired'], ['other', 'Other']];
const MAX_ITEMS = 100;
let rowKey = 0;

const lotText = (lot: Pick<Lot, 'lot' | 'expiry'>) => `Lot ${lot.lot}${lot.expiry ? `, ${isExpired(lot) ? 'expired' : 'expires'} ${fmtDay(lot.expiry)}` : ''}`;

export default function StockMovePage({ kind }: { kind: Kind }) {
  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <h1>{kind === 'stock_out' ? 'Stock out' : 'Stock in'}</h1>
          <p>{kind === 'stock_out' ? 'What leaves the shelf' : 'What arrives at your site'}</p>
        </div>
      </header>
      <section className="page-shell page-pad stock-form">
        <SiteStock>{(stock) => <MoveForm key={stock.site.id} kind={kind} stock={stock} />}</SiteStock>
      </section>
    </>
  );
}

function MoveForm({ kind, stock }: { kind: Kind; stock: Snapshot }) {
  const out = kind === 'stock_out';
  const [{ rows, reason, note }, change] = useDraft<Form>(`${kind} ${stock.site.id}`, EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<{ result: Saved; lines: string[] } | null>(null);
  const busy = useRef(false); // a double tap comes before React has disabled the button
  const leaving = useRef<AbortController | null>(null);
  useEffect(() => () => leaving.current?.abort(), []);
  useEffect(() => {
    if (!rows.length) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [rows.length]);

  const setRow = (key: number, next: Partial<Row>) => change((f) => ({ ...f, rows: f.rows.map((r) => (r.key === key ? { ...r, ...next } : r)) }));

  /** The same item again is one more of it; what comes in with an expiry date is a new line, because the date can differ. */
  function add(product: StockProduct) {
    const same = rows.find((r) => r.product_id === product.id && (out ? !r.lot : !product.track_expiry));
    if (same) return setRow(same.key, { quantity: String(Number(same.quantity) + 1), error: undefined });
    if (rows.length === MAX_ITEMS) return setError(`One record holds up to ${MAX_ITEMS} items. Press Done, then add the rest.`);
    change((f) => ({ ...f, rows: [{ key: ++rowKey, product_id: product.id, quantity: '1', lot: null, lotNo: '', expiry: '' }, ...f.rows] }));
  }

  async function done(e: FormEvent) {
    e.preventDefault();
    if (busy.current) return;
    if (!rows.length) return fieldError('item-search', 'Add an item first.');
    busy.current = true;
    setSaving(true); setError('');
    const items = rows.map((r) => ({
      product_id: r.product_id, quantity: Number(r.quantity),
      ...(out ? r.lot && { batch_id: r.lot.id ?? undefined, lot: r.lot.lot } : r.expiry && { lot: r.lotNo.trim() || undefined, expiry: r.expiry }),
    }));
    const lines = rows.map((r) => {
      const product = stock.products.find((p) => p.id === r.product_id);
      const lot = out ? r.lot : r.expiry ? { lot: r.lotNo.trim(), expiry: r.expiry } : null;
      return `${r.quantity} × ${product ? fullName(product) : 'Unknown product'}${lot ? ` (${lot.lot ? lotText(lot) : `expires ${fmtDay(lot.expiry)}`})` : ''}`;
    });
    const title = !out ? 'Stock in' : reason === 'used' ? 'Stock out' : `Stock out, ${reason}`;
    try {
      leaving.current = new AbortController();
      const result = await saveRecord(kind, stock.site.id, out ? { reason, ...(reason === 'other' && { note: note.trim() }), items } : { items }, { title, lines }, leaving.current.signal);
      if (result.status !== 'refused') {
        change(null);
        setSaved({ result, lines });
      } else {
        const row = result.item === undefined ? undefined : rows[result.item];
        if (row) { setRow(row.key, { error: result.message }); document.getElementById(`quantity-${row.key}`)?.scrollIntoView({ block: 'center' }); }
        setError(row ? 'Not saved. Check the item marked below.' : `Not saved. ${result.message}`);
        void syncNow(); // the numbers on this screen were old
      }
    } catch (err: any) { setError(err.message); }
    busy.current = false;
    setSaving(false);
  }

  return (
    <form onSubmit={done}>
      <fieldset disabled={saving}>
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
        <ItemSearch products={stock.products} onPick={add} />
        <ErrorText message={error} />
        <ItemList rows={rows} products={stock.products} onChange={setRow} onRemove={(key) => change((f) => ({ ...f, rows: f.rows.filter((r) => r.key !== key) }))}
          detail={(row, product) => (out
            ? <LotChoice row={row} product={product} reason={reason} onChange={(lot) => setRow(row.key, { lot, error: undefined })} />
            : product.track_expiry && <LotEntry row={row} onChange={(next) => setRow(row.key, { ...next, error: undefined })} />)} />
      </fieldset>
      <DoneBar items={rows.length} busy={saving} />
      {saved && <SavedSheet saved={saved.result} lines={saved.lines} onAnother={() => { setSaved(null); document.getElementById('item-search')?.focus(); }} />}
    </form>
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
  return (
    <>
      {lots.length > 0 && (
        <div className="lot-choice">
          <label htmlFor={`lot-${row.key}`}>Lot</label>
          <Select id={`lot-${row.key}`} value={chosen ? lotKey(chosen) : ''} onChange={(key) => onChange(lots.find((l) => lotKey(l) === key) ?? null)}
            options={[
              { value: '', label: first.length > 1 ? first.map((f) => `${f.quantity} from ${f.lot.lot}`).join(', ') : first.length ? lotText(first[0].lot) : 'The one that expires first' },
              ...lots.map((l) => ({ value: lotKey(l), label: `${lotText(l)} (${l.quantity} here)` })),
            ]} />
        </div>
      )}
      {warning && !row.error && <p className="field-hint warn" role="status">{warning}</p>}
    </>
  );
}

/** Stock in: what is written on the box. */
function LotEntry({ row, onChange }: { row: Row; onChange: (next: Partial<Row>) => void }) {
  return (
    <div className="lot-entry">
      <div className="form-group">
        <label htmlFor={`expiry-${row.key}`}>Expiry date</label>
        <input id={`expiry-${row.key}`} type="date" className="form-control" required min="2000-01-01" max="2099-12-31" value={row.expiry} onChange={(e) => onChange({ expiry: e.target.value })} />
        {row.expiry && row.expiry < today() && <p className="field-hint warn" role="status">This date has passed.</p>}
      </div>
      <div className="form-group">
        <label htmlFor={`lot-no-${row.key}`}>Lot number (optional)</label>
        <input id={`lot-no-${row.key}`} type="text" className="form-control" maxLength={50} autoComplete="off" value={row.lotNo} onChange={(e) => onChange({ lotNo: e.target.value })} />
      </div>
    </div>
  );
}
