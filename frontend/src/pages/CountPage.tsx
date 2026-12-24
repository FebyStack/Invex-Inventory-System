import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { countData } from '@/lib/counts';
import { fullName } from '@/lib/format';
import type { Snapshot, StockProduct } from '@/lib/offline/db';
import { touchList } from '@/lib/offline/leftList';
import { syncNow, useSync } from '@/lib/offline/sync';
import { useWayBack } from '@/lib/phone';
import type { Pin } from '@/lib/pin';
import { addBox, countTrouble, type Box } from '@/lib/scan';
import { isShared } from '@/lib/session';
import { wakeSound } from '@/lib/sound';
import { useHandScanner } from '@/lib/useHandScanner';
import { ErrorText, Modal } from '@/components/Modal';
import ProductPhoto from '@/components/ProductPhoto';
import MatchCard from '@/components/scan/MatchCard';
import Scanner from '@/components/scan/Scanner';
import Sheet from '@/components/scan/Sheet';
import { Skeleton } from '@/components/Skeleton';
import DoneBar from '@/components/stock/DoneBar';
import KeptNote from '@/components/stock/KeptNote';
import SavedSheet from '@/components/stock/SavedSheet';
import SiteStock from '@/components/stock/SiteStock';
import Stepper from '@/components/stock/Stepper';
import ListDialogs from '@/components/transfers/ListDialogs';
import { useListForm, type Form as ListState } from '@/components/transfers/useListForm';

/** One row: the `product` in somebody's hand. Its quantity is empty until they enter one. */
type Form = ListState & { product?: StockProduct; as_used?: boolean };
const EMPTY: Form = { rows: [], started: 0 };

/** Nothing on this page says how many there should be, or that this device does not know it: whoever counts must not guess. */
export default function CountPage() {
  const id = Number(useParams().product) || 0;
  const back = useWayBack('/counts');
  return (
    <>
      <header className="top-header">
        <div className="header-title"><h1>Count</h1><p>How many are really here</p></div>
        <div className="header-actions"><Link to={back} className="btn btn-secondary">Close</Link></div>
      </header>
      <section className="page-shell page-pad stock-form">
        <SiteStock>{(stock) => <Count key={`${stock.site.id} ${id}`} id={id} stock={stock} />}</SiteStock>
      </section>
    </>
  );
}

/** `id`: the product somebody came to count, from today's list or from a review. 0: whatever they scan. */
function Count({ id, stock }: { id: number; stock: Snapshot }) {
  const navigate = useNavigate();
  const back = useWayBack('/counts');
  const listKey = `count ${stock.site.id} ${id}`;
  const list = useListForm<Form>({ kind: 'count', siteId: stock.site.id, listKey, empty: EMPTY, cannot: () => false, dataOf });
  const { form: { rows: [row], product, as_used }, change, saved } = list;
  const answer = useRef<boolean>(undefined); // are the extra pieces those of a transfer? Only for the number that was asked about
  function dataOf(): object { return countData(row, as_used, answer.current); }
  const { syncing } = useSync();
  const now = stock.products.find((p) => p.id === id);
  const [wanted, keep] = useState(now); // it stays when it leaves the list on this device
  if (now && !wanted) keep(now);
  useEffect(() => { void syncNow(); }, []); // the page this came from can know more than the device
  const [other, setOther] = useState<Box | null>(null);

  function pick(box: Box) {
    touchList(listKey);
    list.setError('');
    answer.current = undefined;
    change(() => ({ product: box.product, rows: addBox([], box, { out: false, counting: true }).map((r) => ({ ...r, quantity: '' })), started: Date.now() }));
  }
  const onBox = (box: Box) => (id && box.product.id !== id ? setOther(box) : pick(box));
  const save = (pin?: Pin) => list.save({ title: 'Count', lines: [`${fullName(product!)}: ${row.quantity} counted`] }, pin);
  const notThis = () => { change(null); list.setError(''); };
  function done(e: FormEvent) {
    e.preventDefault();
    if (!row || list.isLeft()) return;
    wakeSound();
    go();
  }
  function go() {
    if (isShared()) list.setAsking(true);
    else void save();
  }
  function say(ofTransfer: boolean) {
    list.askOfTransfer('');
    answer.current = ofTransfer;
    go();
  }

  const sheet = saved && <SavedSheet saved={saved.result} lines={saved.lines} more="Count another"
    onAnother={() => { list.closeSaved(); navigate('/scan/count', { replace: true }); }} onClose={() => navigate(back)} />;
  if (id && !wanted && !saved) return syncing ? <div role="status"><span className="sr-only">Loading the product…</span><Skeleton height={220} radius={8} /></div> : (
    <div className="list-empty">
      <div className="title">This product is not in Invex any more</div>
      <div>Somebody may have deleted it. <Link to="/counts" className="link">See what is to be counted</Link></div>
    </div>
  );
  return (
    <form onSubmit={done} className="scan-form with-about">
      {!row && !saved && (
        <>
          {wanted && <Wanted product={wanted} onYes={() => pick({ product: wanted, raw: null, barcode: null, lot: null, expiry: null, count: null })} />}
          <div className="scan-find">
            <Scanner stock={stock} counting="count" onBox={onBox} refuse={countTrouble} status={wanted ? `Hold its barcode in view${wanted.is_controlled ? '' : ', or take a photo of the box'}.` : 'Show one box of what you want to count: its barcode, or a photo.'} removed={0} paused={list.paused || !!other} />
          </div>
        </>
      )}
      {row && (
        <Sheet open onClose={row.quantity ? undefined : notThis}>
          {product && (
            <fieldset disabled={list.saving} className="count-form">
              {!list.form.sent && <KeptNote listKey={listKey} />}
              <HowMany product={product} value={row.quantity} onChange={(quantity) => { answer.current = undefined; list.setRow(row.key, { quantity }); }} />
              <label className="check-line">
                <input type="checkbox" checked={!!as_used} onChange={(e) => change((f) => ({ ...f, as_used: e.target.checked }))} />
                <span>If some are missing, they were used<small>They are recorded as used, not as a correction.</small></span>
              </label>
              <ErrorText message={list.error} />
              <button type="button" className="btn btn-ghost" onClick={notThis}>Not this product</button>
            </fieldset>
          )}
          <DoneBar said={row.quantity ? `${row.quantity} counted` : 'Not counted yet'} button="Save" busy={list.saving} />
        </Sheet>
      )}

      <ListDialogs list={list} stock={stock} why={null} onPerson={() => true} onSave={save} />
      {list.ofTransfer && (
        <Modal title="Pieces of a transfer?" onClose={() => list.askOfTransfer('')} width={440}>
          <div className="modal-body">
            <p>{list.ofTransfer}</p>
            <p>Those of the transfer: it puts them in the stock itself, when it is received or settled. Really extra: they are added now.</p>
          </div>
          <div className="modal-footer sign-out-choices">
            <button type="button" className="btn btn-secondary btn-lg" onClick={() => say(false)}>Really extra</button>
            <button type="button" className="btn btn-primary btn-lg" onClick={() => say(true)} autoFocus>Those of the transfer</button>
          </div>
        </Modal>
      )}
      {other && (
        <Modal title="Another product" onClose={() => setOther(null)} width={420}>
          <div className="modal-body"><p>This is <b>{fullName(other.product)}</b>. You came to count {fullName(wanted!)}.</p></div>
          <div className="modal-footer sign-out-choices">
            <button type="button" className="btn btn-secondary btn-lg" onClick={() => { setOther(null); pick(other); }}>Count this one</button>
            <button type="button" className="btn btn-primary btn-lg" onClick={() => setOther(null)} autoFocus>Go back</button>
          </div>
        </Modal>
      )}
      {sheet}
    </form>
  );
}

/** What to fetch from the shelf. A photo confirms it, except for a controlled product. */
function Wanted({ product, onYes }: { product: StockProduct; onYes: () => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <div className="scan-about about-line">
      <ProductPhoto product={product} />
      <p><b>{fullName(product)}</b><br />{product.is_controlled ? 'This is a controlled product. Scan its barcode to count it.' : 'Scan it, or compare it with its photo.'}</p>
      {!product.is_controlled && <button type="button" className="btn btn-secondary" onClick={() => setAsking(true)}>Compare with the photo</button>}
      {asking && <MatchCard product={product} onYes={onYes} onNo={() => setAsking(false)} />}
    </div>
  );
}

function HowMany({ product, value, onChange }: { product: StockProduct; value: string; onChange: (value: string) => void }) {
  const [scanned, setScanned] = useState(false);
  useHandScanner(() => setScanned(true)); // else its digits would become the number
  useEffect(() => document.getElementById('counted')?.focus(), []);
  return (
    <>
      <div className="item-head">
        <ProductPhoto product={product} />
        <div className="item-name"><b>{fullName(product)}</b><span className="sub">{product.sku}</span></div>
      </div>
      <h2>How many are there?</h2>
      <Stepper id="counted" label="How many there are" min={0} max={2147483647 /* what the stock can be */} value={value} onChange={onChange} />
      <p className="field-hint" role="status">{scanned ? 'Scans are not added up here. Count the pieces and enter the number.'
        : `Count every piece at this site, also in opened boxes and also what has expired.${product.unit_of_measure ? ` Its unit is ${product.unit_of_measure}.` : ''}`}</p>
    </>
  );
}
