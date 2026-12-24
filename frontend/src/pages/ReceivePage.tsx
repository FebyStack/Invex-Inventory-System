import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { fmtRecent, fullName } from '@/lib/format';
import type { Person, Snapshot } from '@/lib/offline/db';
import { syncNow, useSync } from '@/lib/offline/sync';
import { useWayBack } from '@/lib/phone';
import { wordsOf } from '@/lib/offline/unanswered';
import type { Pin } from '@/lib/pin';
import { receiveTrouble } from '@/lib/scan';
import { getUser, isShared } from '@/lib/session';
import { wakeSound } from '@/lib/sound';
import { incomingOf, isSender, isUnknown, notCounted, receiveData, type Incoming } from '@/lib/transfers';
import { ErrorText, Modal } from '@/components/Modal';
import ListSheet from '@/components/scan/ListSheet';
import Scanner from '@/components/scan/Scanner';
import { useSheet } from '@/components/scan/useSheet';
import { Skeleton } from '@/components/Skeleton';
import ItemList from '@/components/stock/ItemList';
import SiteStock from '@/components/stock/SiteStock';
import Checklist from '@/components/transfers/Checklist';
import ListDialogs from '@/components/transfers/ListDialogs';
import KeptNote from '@/components/stock/KeptNote';
import ReceivedSheet from '@/components/transfers/ReceivedSheet';
import { cannotCount, whyNot } from '@/components/transfers/sender';
import { useListForm, type Form } from '@/components/transfers/useListForm';

const EMPTY: Form = { rows: [], started: 0 };

/** Nothing on this page says how much was sent: whoever counts must not know it. Admins are not told either. */
export default function ReceivePage() {
  const { id } = useParams();
  const back = useWayBack('/stock');
  return (
    <>
      <header className="top-header">
        <div className="header-title"><h1>Receive</h1><p>Count what came from another site</p></div>
        <div className="header-actions"><Link to={id ? '/scan/receive' : back} className="btn btn-secondary">{id ? 'Back' : 'Close'}</Link></div>
      </header>
      <section className="page-shell page-pad stock-form">
        <SiteStock>{(stock) => (id ? <Arrival key={`${stock.site.id} ${id}`} id={id} stock={stock} /> : <Arrivals stock={stock} />)}</SiteStock>
      </section>
    </>
  );
}

const nameOf = (stock: Snapshot, id: number) => {
  const product = stock.products.find((p) => p.id === id);
  return product ? fullName(product) : 'A product that is no longer in Invex';
};

function Arrivals({ stock }: { stock: Snapshot }) {
  const { waiting } = useSync();
  const arrivals = incomingOf(stock, waiting);
  if (!arrivals.length) return <div className="list-empty"><div className="title">Nothing is on its way to {stock.site.name}</div><div>What another site sends here appears on this page.</div></div>;
  return (
    <ul className="choice-list arrivals">
      {arrivals.map((t) => (
        <li key={t.key}>
          <Link to={`/scan/receive/${t.key}`} aria-disabled={cannotCount(t) || undefined} onClick={(e) => { if (cannotCount(t)) e.preventDefault(); }}>
            <span className="name">From {t.from}</span>
            <span>{t.product_ids.map((id) => nameOf(stock, id)).join(', ')}</span>
            <span className="sub">Sent {fmtRecent(Date.parse(t.sent_at!))}</span>
            {cannotCount(t) && <span className="sub">{whyNot(t)}</span>}
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Arrival({ id, stock }: { id: string; stock: Snapshot }) {
  const { waiting, syncing } = useSync();
  const now = incomingOf(stock, waiting).find((t) => t.key === id);
  const [kept, keep] = useState(now); // it leaves the list when it is received, here or by somebody else, and the count is still on the screen
  if (now && !kept) keep(now);
  useEffect(() => { void syncNow(); }, []); // the page this came from can know more than the device
  if (kept) return <Count transfer={kept} here={!!now} stock={stock} />;
  if (syncing) return <div role="status"><span className="sr-only">Loading the transfer…</span><Skeleton height={56} radius={8} style={{ marginBottom: 12 }} /><Skeleton height={220} radius={8} /></div>;
  return (
    <div className="list-empty">
      <div className="title">This transfer is not on its way to {stock.site.name}</div>
      <div>Somebody may have received it already, or it was cancelled. <Link to="/scan/receive" className="link">See what is on its way</Link></div>
    </div>
  );
}

function Count({ transfer: t, here, stock }: { transfer: Incoming; here: boolean; stock: Snapshot }) {
  const navigate = useNavigate();
  const back = useWayBack('/stock');
  const products = stock.products.filter((p) => t.product_ids.includes(p.id));
  const list = useListForm<Form>({
    kind: 'transfer_receive', siteId: stock.site.id, listKey: `transfer_receive ${stock.site.id} ${t.key}`, empty: EMPTY, counting: true,
    cannot: ({ product }) => !t.product_ids.includes(product.id), dataOf,
  });
  const { form: { rows, sent }, error, saved, question } = list;
  const sheet = useSheet(rows, error);
  const [reason, setReason] = useState('');
  const [sharedNeeds, setSharedNeeds] = useState(false);
  const [nothing, setNothing] = useState<number[] | null>(null);
  const needsReason = isShared() ? sharedNeeds : isSender(t, getUser()?.id);

  function dataOf(who = getUser()?.id): object { return receiveData(t, rows, isSender(t, who) ? reason : ''); }
  const save = (pin?: Pin) => list.save({
    title: `Receive from ${t.from}`,
    lines: [
      ...rows.map((r) => `${r.quantity} × ${nameOf(stock, r.product_id)}${r.lotNo ? ` (lot ${r.lotNo})` : ''}`),
      ...notCounted(t, rows).map((id) => `Nothing of ${nameOf(stock, id)}`),
    ],
  }, pin);
  function proceed() {
    setNothing(null);
    if (isShared()) list.setAsking(true);
    else void save();
  }
  function done(e: FormEvent) {
    e.preventDefault();
    if (list.isLeft()) return;
    wakeSound();
    const left = notCounted(t, rows);
    if (left.length) setNothing(left);
    else proceed();
  }
  function onPerson(person: Person) {
    if (!isSender(t, person.id) || reason.trim()) return true;
    list.setAsking(false);
    setSharedNeeds(true);
    list.setError(`${isUnknown(t) ? 'Invex does not know who sent this' : `${person.full_name} had a part in sending this`}. ${isUnknown(t) ? 'An' : 'Somebody else has to receive it, or an'} admin gives the reason below.`);
    return false;
  }

  if (cannotCount(t) && !saved) return <div className="list-empty"><div className="title">Somebody else counts this</div><div>{whyNot(t)}</div></div>;
  return (
    <form onSubmit={done} className="scan-form with-about">
      <div className="scan-about">
        <p>From <b>{t.from}</b>, sent {fmtRecent(Date.parse(t.sent_at!))}. Count every piece that came.</p>
        {!here && !saved && !sent && !error && <p className="field-hint warn" role="status">This transfer is not on its way here any more. Somebody may have received it already.</p>}
      </div>
      <fieldset disabled={list.saving} className="scan-find">
        <Scanner stock={stock} counting="receive" only={products} onBox={list.onBox} refuse={receiveTrouble} status={list.status} removed={list.removed} paused={list.paused || !!nothing || sheet.view === 'list'} />
      </fieldset>
      <ListSheet sheet={sheet} items={rows.length} busy={list.saving}>
        {!sent && <KeptNote listKey={list.listKey} button={wordsOf(list.kind).button} />}
        <Checklist title="In this transfer" lines={t.product_ids.map((id) => {
          const n = rows.filter((r) => r.product_id === id).reduce((sum, r) => sum + (Number(r.quantity) || 0), 0);
          return { id, name: nameOf(stock, id), done: n > 0, text: n ? `${n} counted` : 'Not counted' };
        })} />
        <ErrorText message={error} />
        {needsReason && (
          <div className="form-group">
            <label htmlFor="receive-reason">Reason</label>
            <textarea id="receive-reason" className="form-control" rows={2} maxLength={500} required aria-describedby="receive-reason-hint" value={reason} onChange={(e) => setReason(e.target.value)} />
            <p className="field-hint" id="receive-reason-hint">{isUnknown(t) ? 'Invex does not know who sent it. Say why you receive it.' : isShared() ? 'Only an admin can send and receive. Say why one person does both.' : 'You had a part in sending it. Say why you also receive it.'} The reason stays with the transfer. Do not enter patient details.</p>
          </div>
        )}
        <ItemList rows={rows} now={sheet.now} products={stock.products} onChange={(key, next) => { list.setStatus(''); list.setRow(key, next); }} onRemove={list.remove}
          detail={(row) => (row.label ? <p className="field-hint">Box with an Invex label{row.lotNo && `, lot ${row.lotNo}`}. Count what is inside.</p> : row.lotNo && <p className="field-hint">Lot {row.lotNo}</p>)} />
      </ListSheet>

      <ListDialogs list={list} stock={stock} onPerson={onPerson} onSave={save}
        why={question && !t.product_ids.includes(question.box.product.id) && (
          <Modal title="Not in this transfer" onClose={list.answered} width={420}>
            <div className="modal-body"><p><b>{fullName(question.box.product)}</b> is not in this transfer. Put it aside and tell an admin.</p></div>
            <div className="modal-footer"><button type="button" className="btn btn-primary btn-lg" onClick={list.answered} autoFocus>Go on</button></div>
          </Modal>
        )} />
      {nothing && (
        <Modal title={rows.length ? 'Did nothing of this come?' : 'Did nothing come at all?'} onClose={() => setNothing(null)} width={420}>
          <div className="modal-body saved-sheet">
            <p>You counted nothing of:</p>
            <ul>{nothing.map((id) => <li key={id}><b>{nameOf(stock, id)}</b></li>)}</ul>
          </div>
          <div className="modal-footer sign-out-choices">
            <button type="button" className="btn btn-secondary btn-lg" onClick={proceed}>Nothing came</button>
            <button type="button" className="btn btn-primary btn-lg" onClick={() => setNothing(null)} autoFocus>Go back and count</button>
          </div>
        </Modal>
      )}
      {saved && <ReceivedSheet saved={saved.result} lines={saved.lines} onClose={() => navigate(back)} />}
    </form>
  );
}
