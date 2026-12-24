import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { siteDetour } from '@/lib/detour';
import { useSync } from '@/lib/offline/sync';
import type { Pin } from '@/lib/pin';
import { doneText } from '@/lib/records';
import { can, isShared } from '@/lib/session';
import { cameLate, stateOf, TRANSFERS_EVENT, type Action, type Outcome, type StepBody, type TimelineStep, type TransferDetails, type TransferItem } from '@/lib/transfers';
import { useLoad } from '@/lib/useLoad';
import { useTransferStep, type TransferAnswer } from '@/lib/useTransferStep';
import { ErrorText, Modal } from '@/components/Modal';
import ProductPhoto from '@/components/ProductPhoto';
import WhoAreYou from '@/components/scan/WhoAreYou';
import { Skeleton } from '@/components/Skeleton';
import StatusBadge from '@/components/StatusBadge';
import { toast } from '@/components/Toast';

/** A step that needs only a yes, or a reason. `path` as in the address. */
type Step = { path: string; button: string; title: string; text: string; reason?: 'optional' | 'required'; danger?: boolean; done: string };
const steps = ({ from, to }: TransferDetails): Partial<Record<Action, Step>> => ({
  decline: { path: 'decline', button: 'Decline', title: 'Decline this request?', text: `${to.name} is told. Nothing is sent.`, reason: 'optional', done: 'Declined' },
  withdraw: { path: 'withdraw', button: 'Withdraw', title: 'Withdraw this request?', text: `${from.name} sees it as cancelled and sends nothing.`, reason: 'optional', done: 'Withdrawn' },
  confirm_back: { path: 'confirm-back', button: 'It is back', title: 'Is everything back?', text: `All pieces go back into the stock of ${from.name}. ${can('transfers.manage') ? 'If some are missing, confirm it all the same. Then count the item, and Invex has what is really there.' : 'If some are missing, tell an admin first.'}`, done: `Back in the stock of ${from.name}` },
  cancel: { path: 'cancel', button: 'Cancel transfer', title: 'Cancel this transfer?', text: `${to.name} is told, and cannot receive it any more. The pieces are in the stock of ${from.name} again once somebody there says that they are back.`, reason: 'required', danger: true, done: `Cancelled. ${from.name} says when it is back.` },
  reverse: { path: 'reverse', button: 'Reverse', title: 'Reverse this transfer?', text: `What ${to.name} received goes back into the stock of ${from.name}. This is for a transfer that was recorded by mistake.`, reason: 'required', danger: true, done: `Reversed. The pieces are in the stock of ${from.name} again.` },
});
const WHAT: Record<TimelineStep['what'], string> = {
  requested: 'Asked for', sent: 'Sent', declined: 'Declined', withdrawn: 'Withdrawn', cancelled: 'Cancelled', confirmed_back: 'Confirmed back', received: 'Received',
  found: 'Found', returned: 'Returned', lost: 'Lost', reversed: 'Reversed',
};
const isOpen = (i: TransferItem) => !!i.missing && !i.outcome;

/** One transfer: what is in it, what this person can do now, and what happened to it. */
export default function TransferPage() {
  const { id } = useParams();
  const [asked, setAsked] = useState<string>(); // the transfer of which an admin wants the number before the count
  const { data: t, error, loading, reload } = useLoad(() => apiJson<{ data: TransferDetails }>(`/transfers/${id}${asked === id ? '/sent' : ''}`).then((r) => r.data), [id, asked]);
  const navigate = useNavigate();
  const [step, setStep] = useState<Step | null>(null);
  const [going, setGoing] = useState('');
  const [late, setLate] = useState<{ id?: string; message: string; /** What had happened as far as the page knew. */ seen: number } | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const acted = useRef(false);
  useEffect(() => { if (acted.current && document.activeElement === document.body) title.current?.focus(); }, [t]); // the button that was pressed is gone
  useEffect(() => { window.addEventListener(TRANSFERS_EVENT, reload); return () => window.removeEventListener(TRANSFERS_EVENT, reload); }, [reload]);

  /** The scan pages work for the site of this device: for someone who works at every site it changes until they are done. */
  async function go(site: number, to: string) {
    setGoing('');
    try {
      if (can('sites.all')) await siteDetour(site, to.replace(/\/\d+$/, ''));
      navigate(to);
    } catch (e: any) { setGoing(e.message); }
  }
  /** Somebody else was faster: the page loads again (useTransferStep) and says what is saved. */
  function onLate(message: string) {
    setStep(null);
    setLate({ id, message, seen: t!.timeline.length });
    acted.current = true;
    title.current?.focus();
  }
  function done(text: string, answer?: TransferAnswer) {
    setStep(null); setLate(null);
    toast(doneText(text, answer?.back));
    acted.current = true;
    title.current?.focus();
    if (answer && String(answer.id) !== id) navigate(`/transfers/${answer.id}`); // a reversal is a transfer of its own
  }

  const actions = t && can('transfers.move') ? t.actions : [];
  const plain = t ? steps(t) : {};
  return (
    <>
      <header className="top-header">
        <div className="header-title"><h1 ref={title} tabIndex={-1}>{t ? `${t.from.name} → ${t.to.name}` : 'Transfer'}</h1><p>Transfer {id}</p></div>
        <div className="header-actions"><Link to="/transfers" className="btn btn-secondary">All transfers</Link></div>
      </header>
      <section className="page-shell page-pad transfer-page">
        <ErrorText message={error} onRetry={reload} />
        {!t && !error && <div role="status"><span className="sr-only">Loading the transfer…</span><Skeleton height={120} radius={10} style={{ marginBottom: 16 }} /><Skeleton height={220} radius={10} /></div>}
        {t && (
          <>
            {late && late.id === id && (
              <div className="transfer-late" role="alert">
                <p>Not saved. {late.message}</p>
                {t.timeline.length > late.seen && <><p>What is saved:</p><Timeline t={t} from={late.seen} /></>}
              </div>
            )}
            <div className="transfer-now">
              <StatusBadge tone={stateOf(t)[1]}>{stateOf(t)[0]}</StatusBadge>
              <p>{sentence(t)}</p>
              {t.note && <p className="sub">Note: {t.note}</p>}
              {t.reversal_of && <p><Link to={`/transfers/${t.reversal_of}`} className="link">This takes back an earlier transfer</Link></p>}
              {t.reversed_by && <p><Link to={`/transfers/${t.reversed_by}`} className="link">See the transfer that took it back</Link></p>}
              <ErrorText message={going} />
              <div className="transfer-actions">
                {actions.includes('send') && <button type="button" className="btn btn-primary btn-lg" onClick={() => go(t.from.id, `/scan/send/${t.id}`)}>Send it</button>}
                {(actions.includes('receive') || actions.includes('override')) && <button type="button" className="btn btn-primary btn-lg" onClick={() => go(t.to.id, `/scan/receive/${t.id}`)}>Receive it</button>}
                {actions.map((a) => plain[a]).filter((s) => !!s).map((s) => (
                  <button key={s.path} type="button" className={`btn btn-lg ${s.path === 'confirm-back' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setStep(s)}>{s.button}</button>
                ))}
              </div>
            </div>
            <Items t={t} asking={asked === id && loading} onAsk={() => { setAsked(id); acted.current = true; reload(); }} />
            {actions.includes('resolve') && <Resolve t={t} onDone={done} onLate={onLate} />}
            <section aria-labelledby="timeline-title">
              <h2 id="timeline-title">What happened</h2>
              <Timeline t={t} />
            </section>
          </>
        )}
      </section>
      {step && t && <StepDialog id={t.id} step={step} onClose={() => { setStep(null); reload(); }} onDone={(answer) => done(step.done, answer)} onLate={onLate} />}
    </>
  );
}

const Timeline = ({ t, from = 0 }: { t: TransferDetails; from?: number }) => (
  <ol className="timeline">
    {t.timeline.slice(from).map((s, i) => (
      <li key={i}>
        <b>{WHAT[s.what]}{s.product_name && `: ${s.product_name}`}</b>
        <span>{s.by ?? 'Person not confirmed'}{s.device && ` on ${s.device}`}</span>
        {s.handed_by && <span>Handed over by {s.handed_by}</span>}
        <time dateTime={s.at}>{fmtDateTime(s.at)}</time>
        {s.reason && <span className="why">{s.what === 'received' && !t.reversal_of ? `Allowed by an admin: ${s.reason}` : s.reason}</span>}
      </li>
    ))}
  </ol>
);

function sentence(t: TransferDetails) {
  const missing = t.items.filter(isOpen).reduce((sum, i) => sum + i.missing!, 0);
  switch (t.status) {
    case 'requested': return `${t.to.name} asked ${t.from.name} for this. Nothing was sent yet.`;
    case 'declined': return `${t.from.name} does not send this.`;
    case 'in_transit': return `${t.on_the_way === null ? 'The pieces are' : `${t.on_the_way} ${t.on_the_way === 1 ? 'piece is' : 'pieces are'}`} on the way${t.late ? ' for more than a day' : ''}. ${t.to.name} counts what comes.`;
    case 'short': return !missing ? 'Pieces are missing. An admin says what became of them.' : `${missing} ${missing === 1 ? 'piece is' : 'pieces are'} missing. An admin says what became of ${missing === 1 ? 'it' : 'them'}.`;
    case 'cancelling': return `The transfer was cancelled. The pieces have to come back to ${t.from.name}.`;
    case 'cancelled': return t.sent_at ? `The pieces are back in the stock of ${t.from.name}.` : 'The request was withdrawn.';
    case 'reversed': return `The pieces are back in the stock of ${t.from.name}.`;
    case 'received': return t.reversal_of ? `The pieces are back in the stock of ${t.to.name}.` : t.items.some((i) => i.outcome) ? 'What came is in the stock, and it is said what became of the rest.' : 'Everything that was sent is here.';
  }
}

/** Only the columns there is something in: staff are not told that a number is hidden from them, only that it is counted first. */
function Items({ t, asking, onAsk }: { t: TransferDetails; asking: boolean; onAsk: () => void }) {
  const has = (key: 'requested' | 'sent' | 'received' | 'missing') => t.items.some((i) => (key === 'missing' ? i.missing : i[key] !== null));
  const [requested, sent, received, missing] = [has('requested'), has('sent'), has('received'), has('missing')];
  return (
    <section aria-label="Items">
      <table className="list-table stack-table">
        <thead><tr><th>Item</th>{requested && <th className="num">Asked for</th>}{sent && <th className="num">Sent</th>}{received && <th className="num">Received</th>}{missing && <th>Missing</th>}</tr></thead>
        <tbody>
          {t.items.map((i) => (
            <tr key={i.product_id}>
              <td><div className="with-photo"><ProductPhoto product={{ id: i.product_id, name: i.product_name, photo_version: i.photo_version }} /><div><span className="name">{i.product_name}</span><div className="sub">{i.sku}</div>{i.too_many && <div className="sub warn">More was sent than Invex had</div>}</div></div></td>
              {requested && <td data-label="Asked for" className="num">{i.requested ?? '—'}</td>}
              {sent && <td data-label="Sent" className="num">{i.sent ?? '—'}</td>}
              {received && <td data-label="Received" className="num">{i.received ?? '—'}</td>}
              {missing && <td data-label="Missing">{i.missing ? `${i.missing}${i.outcome ? `, ${WHAT[i.outcome].toLowerCase()}` : ''}` : '—'}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {t.status === 'in_transit' && !sent && <p className="field-hint">How many were sent is shown after the count.</p>}
      {t.sent_at && !sent && can('sites.all') && <button type="button" className="btn btn-secondary btn-lg" disabled={asking} onClick={onAsk}>{asking ? 'Loading…' : 'Show the number sent'}</button>}
    </section>
  );
}

/** On a shared device the PIN comes last: it is given for exactly what is on the screen. `run` gives back what went wrong with it. */
function useSigned(run: (pin?: Pin) => Promise<void>, onLate: (message: string) => void) {
  const { snapshot } = useSync();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function go(pin?: Pin): Promise<string | void> {
    setBusy(true); setError('');
    try { await run(pin); setAsking(false); }
    catch (e: any) {
      if (pin && /^(PIN_|WHO_)/.test(e.code ?? '')) return e.message as string;
      setAsking(false);
      if (cameLate(e)) onLate(e.message); else setError(e.message);
    } finally { setBusy(false); }
  }
  return {
    busy, error, start: () => { if (isShared()) setAsking(true); else void go(); },
    pin: asking && <WhoAreYou people={snapshot?.people ?? []} onPin={go} onClose={() => setAsking(false)} />,
  };
}

function StepDialog({ id, step, onDone, onLate, onClose }: { id: number; step: Step; onDone: (answer?: TransferAnswer) => void; onLate: (message: string) => void; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const send = useTransferStep();
  const signed = useSigned(async (pin) => {
    const body: StepBody = reason.trim() ? { reason: reason.trim() } : {};
    onDone(await send.step(id, step.path, body, pin));
  }, onLate);
  if (signed.pin) return signed.pin; // instead of the dialog: Escape closes one of them
  return (
    <Modal title={step.title} onClose={onClose} width={440}>
      <form onSubmit={(e) => { e.preventDefault(); signed.start(); }}>
        <div className="modal-body">
          <ErrorText message={signed.error} />
          <p>{step.text}</p>
          {step.reason && (
            <div className="form-group" style={{ marginTop: 16 }}>
              <label htmlFor="step-reason">Reason{step.reason === 'optional' && ' (optional)'}</label>
              <textarea id="step-reason" className="form-control" rows={2} maxLength={500} required={step.reason === 'required'} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} />
              <p className="field-hint">Do not enter patient details.</p>
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn-ghost btn-lg" onClick={onClose}>Close</button>
          <button type="submit" className={`btn btn-lg ${step.danger ? 'btn-danger' : 'btn-primary'}`} disabled={signed.busy} autoFocus={!step.reason}>{signed.busy ? 'Saving…' : step.button}</button>
        </div>
      </form>
    </Modal>
  );
}

/** What became of the pieces that did not come, item by item; the rest can wait. */
function Resolve({ t, onDone, onLate }: { t: TransferDetails; onDone: (text: string, answer?: TransferAnswer) => void; onLate: (message: string) => void }) {
  const [chosen, setChosen] = useState<Record<number, Outcome>>({});
  const items = t.items.filter((i) => isOpen(i) && chosen[i.product_id]).map((i) => ({ product_id: i.product_id, outcome: chosen[i.product_id] }));
  const send = useTransferStep();
  const signed = useSigned(async (pin) => {
    onDone('Saved', await send.step(t.id, 'resolve', { items }, pin));
  }, onLate);
  const choices: [Outcome, string][] = [['found', `Found at ${t.to.name}`], ['returned', `Back at ${t.from.name}`], ['lost', 'Lost']];
  function submit(e: FormEvent) { e.preventDefault(); signed.start(); }
  return (
    <form className="resolve" onSubmit={submit}>
      <h2>What became of the missing pieces?</h2>
      <ErrorText message={signed.error} />
      {t.items.filter(isOpen).map((i) => (
        <fieldset key={i.product_id} className="reasons" disabled={signed.busy}>
          <legend>{i.missing} × {i.product_name}</legend>
          {choices.map(([value, label]) => (
            <label key={value}>
              <input type="radio" name={`outcome-${i.product_id}`} value={value} checked={chosen[i.product_id] === value} onChange={() => setChosen({ ...chosen, [i.product_id]: value })} />
              <span>{label}</span>
            </label>
          ))}
        </fieldset>
      ))}
      <p className="field-hint">Found and back go into the stock of that site. Lost pieces stay out of the stock.</p>
      <button type="submit" className="btn btn-primary btn-lg" disabled={signed.busy || !items.length}>{signed.busy ? 'Saving…' : 'Save'}</button>
      {signed.pin}
    </form>
  );
}
