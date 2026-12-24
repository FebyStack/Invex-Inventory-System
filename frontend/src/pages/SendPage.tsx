import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { fmtDay, fmtRecent, fullName } from '@/lib/format';
import { fieldError } from '@/lib/formErrors';
import type { OpenTransfer, Person, Snapshot, StockProduct } from '@/lib/offline/db';
import { syncNow, useSync } from '@/lib/offline/sync';
import { useWayBack } from '@/lib/phone';
import { wordsOf } from '@/lib/offline/unanswered';
import type { Pin } from '@/lib/pin';
import { isPast, labelTrouble, type Row } from '@/lib/scan';
import { can, getUser, isShared } from '@/lib/session';
import { wakeSound } from '@/lib/sound';
import { requestsOf, sendData } from '@/lib/transfers';
import { ErrorText } from '@/components/Modal';
import ListSheet from '@/components/scan/ListSheet';
import Scanner from '@/components/scan/Scanner';
import { useSheet } from '@/components/scan/useSheet';
import Select from '@/components/Select';
import ItemList from '@/components/stock/ItemList';
import KeptNote from '@/components/stock/KeptNote';
import SavedSheet from '@/components/stock/SavedSheet';
import SiteStock from '@/components/stock/SiteStock';
import Checklist from '@/components/transfers/Checklist';
import ListDialogs from '@/components/transfers/ListDialogs';
import { useListForm, type Form as ListOnScreen } from '@/components/transfers/useListForm';
import { ExpiredDialog, LabelledBox, LotChoice } from './ScanPage';

/** `request`: what another site asked for; 0 is none, also when the address names one. `answers`: the one this list was sent for. */
type Form = ListOnScreen & { to: number | null; request: number | null; answers?: OpenTransfer };
const EMPTY: Form = { rows: [], started: 0, to: null, request: null };
const EXPIRED = 'Take it out with Stock out, reason Expired.';

export default function SendPage() {
  const back = useWayBack('/stock');
  return (
    <>
      <header className="top-header">
        <div className="header-title"><h1>Send</h1><p>What goes to another site</p></div>
        <div className="header-actions"><Link to={back} className="btn btn-secondary">Close</Link></div>
      </header>
      <section className="page-shell page-pad stock-form">
        <SiteStock>{(stock) => <SendForm key={stock.site.id} stock={stock} />}</SiteStock>
      </section>
    </>
  );
}

const nameOf = (stock: Snapshot, id: number) => {
  const product = stock.products.find((p) => p.id === id);
  return product ? fullName(product) : 'A product that is no longer in Invex';
};

function SendForm({ stock }: { stock: Snapshot }) {
  const navigate = useNavigate();
  const back = useWayBack('/stock');
  const { syncing } = useSync();
  const param = Number(useParams().request) || null;
  const list = useListForm<Form>({ kind: 'transfer_send', siteId: stock.site.id, listKey: `transfer_send ${stock.site.id}`, empty: EMPTY, cannot: isPast, dataOf });
  const { form: { rows, sent, answers, to: chosen, request }, change, error, saved, question } = list;
  const others = stock.sites.filter((s) => s.id !== stock.site.id);
  const requests = requestsOf(stock.transfers);
  const wanted = request ?? param;
  // One that was sent without an answer may have ended its own request.
  const asked = wanted ? sent && answers?.id === wanted ? answers : requests.find((r) => r.id === wanted) : undefined;
  const to = asked?.to.id ?? chosen ?? (others.length === 1 ? others[0].id : null);
  const site = others.find((s) => s.id === to)?.name ?? 'another site';
  const [sentTo, setSentTo] = useState(site); // still known when the list was saved and the form is empty
  if (to && sentTo !== site) setSentTo(site);
  useEffect(() => { if (param) void syncNow(); }, [param]); // the page this came from can know more than the device

  const choose = (r: OpenTransfer) => change((f) => ({ ...f, request: r.id, to: r.to.id }));
  const mine = (r: OpenTransfer, id: number | null | undefined) => r.requested_by_id !== null && r.requested_by_id === id;
  const own = asked && !isShared() && mine(asked, getUser()?.id);
  const trouble = error || (own ? 'You asked for this yourself. Someone else has to send it.' : '');
  const sheet = useSheet(rows, trouble);

  function dataOf(): object { return sendData(to!, asked?.id ?? null, rows); }
  function save(pin?: Pin) {
    change((f) => ({ ...f, answers: asked }));
    return list.save({
      title: `Send to ${site}`,
      lines: rows.map((r) => {
        const lot = r.label ?? r.lot;
        return `${r.quantity} × ${nameOf(stock, r.product_id)}${lot?.lot ? ` (lot ${lot.lot}${lot.expiry ? `, expires ${fmtDay(lot.expiry)}` : ''})` : ''}`;
      }),
    }, pin);
  }
  function done(e: FormEvent) {
    e.preventDefault();
    if (list.isLeft() || own) return;
    if (!to) { sheet.setView('camera'); return fieldError('send-to', 'Choose a site.'); } // on a phone the list may cover it
    if (!rows.length) return fieldError('item-search', 'Add an item first.');
    wakeSound();
    if (list.asks()) return;
    if (isShared()) list.setAsking(true);
    else void save();
  }
  function onPerson(person: Person) {
    if (!asked || !mine(asked, person.id)) return true;
    list.setAsking(false);
    list.setError(`${person.full_name} asked for this. Someone else has to send it.`);
    return false;
  }

  if (!others.length) return <div className="list-empty"><div className="title">No other site</div><div>Stock can be sent once Invex has a second site.</div></div>;
  return (
    <form onSubmit={done} className="scan-form with-about">
      <fieldset disabled={list.saving} className="scan-about">
        {asked ? (
          <div className="about-line">
            <p>To <b>{asked.to.name}</b>, who asked for this {fmtRecent(Date.parse(asked.requested_at!))}.{asked.note && <> “{asked.note}”</>}</p>
            <button type="button" className="btn btn-secondary" onClick={() => change((f) => ({ ...f, request: 0 }))}>Not for this request</button>
          </div>
        ) : (
          <>
            {!!wanted && <p className="field-hint warn" role="status">{syncing ? 'Looking for the request…' : 'This request does not wait any more. Somebody may have answered it already.'}</p>}
            {requests.length > 0 && (
              <section aria-labelledby="requests-title">
                <h2 id="requests-title">Asked for</h2>
                <ul className="choice-list">
                  {requests.map((r) => (
                    <li key={r.id}>
                      <button type="button" disabled={!isShared() && mine(r, getUser()?.id)} onClick={() => choose(r)}>
                        <span className="name">{r.to.name}</span>
                        <span>{r.items.map((i) => `${i.requested} × ${nameOf(stock, i.product_id)}`).join(', ')}</span>
                        <span className="sub">{fmtRecent(Date.parse(r.requested_at!))}{r.note && `, “${r.note}”`}</span>
                        {!isShared() && mine(r, getUser()?.id) && <span className="sub">You asked for this yourself. Someone else has to send it.</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <div className="form-group">
              <label htmlFor="send-to">{requests.length ? 'Or send without a request, to' : 'To'}</label>
              <Select id="send-to" value={to ? String(to) : ''} placeholder="Choose a site" onChange={(v) => change((f) => ({ ...f, to: Number(v) }))}
                options={others.map((s) => ({ value: String(s.id), label: s.name }))} />
            </div>
          </>
        )}
      </fieldset>
      <fieldset disabled={list.saving} className="scan-find">
        <Scanner stock={stock} onBox={list.onBox} refuse={(label) => labelTrouble(label, true)} status={list.status} removed={list.removed} paused={list.paused || sheet.view === 'list'} />
      </fieldset>
      <ListSheet sheet={sheet} items={rows.length} busy={list.saving}>
        {!sent && <KeptNote listKey={list.listKey} button={wordsOf(list.kind).button} />}
        {asked && <Checklist title={`What ${asked.to.name} asked for`} lines={asked.items.map((i) => {
          const n = rows.filter((r) => r.product_id === i.product_id).reduce((sum, r) => sum + (Number(r.quantity) || 0), 0);
          return { id: i.product_id, name: nameOf(stock, i.product_id), done: n >= i.requested!, text: `${n} of ${i.requested}` };
        })} />}
        <ErrorText message={trouble} />
        <ItemList rows={rows} now={sheet.now} products={stock.products} onChange={(key, next) => { list.setStatus(''); list.setRow(key, next); }} onRemove={list.remove}
          pieces={({ label }) => (label ? { max: (boxNow(stock, label.code) ?? label).pieces_left ?? undefined } : {})}
          detail={(row, product) => (row.label ? <Box row={row} stock={stock} product={product} />
            : <LotChoice row={row} product={product} reason="used" advice={EXPIRED} onChange={(lot) => list.setRow(row.key, { lot, error: undefined })} />)} />
      </ListSheet>

      <ListDialogs list={list} stock={stock} onPerson={onPerson} onSave={save}
        why={question && isPast(question.box) && <ExpiredDialog box={question.box} advice={`Do not send it. ${EXPIRED}`} onClose={list.answered} />} />
      {saved && (
        <SavedSheet saved={saved.result} lines={saved.lines}
          note={`${sentTo} counts it when it arrives.${can('transfers.manage') ? ' Until then you can cancel it in Transfers.' : ' Until then an admin can cancel it.'}`}
          onAnother={() => { list.closeSaved(); if (param) navigate('/scan/send', { replace: true }); document.querySelector('.scanner')?.scrollIntoView({ block: 'center' }); }}
          onClose={() => navigate(back)} />
      )}
    </form>
  );
}

const boxNow = (stock: Snapshot, code: string) => stock.labels.find((l) => l.code === code);
function Box({ row, stock, product }: { row: Row; stock: Snapshot; product: StockProduct }) {
  const label = boxNow(stock, row.label!.code) ?? row.label!;
  return (
    <>
      <LabelledBox row={row} label={label} product={product} reason="used" advice={EXPIRED} onChange={() => {}} />
      <p className="field-hint" role="status">{label.pieces_left === null ? 'If you take pieces out of the box, its label stays on it.' : Number(row.quantity) < label.pieces_left! ? 'The label stays on this box. Send the pieces loose.' : 'Send the whole box, with its label on it.'}</p>
    </>
  );
}
