import { useEffect, useRef, useState } from 'react';
import { useBlocker } from 'react-router-dom';
import { fullName } from '@/lib/format';
import type { Entry } from '@/lib/offline/db';
import { asksFirst } from '@/lib/modes';
import { useDraft } from '@/lib/offline/drafts';
import { finishedList, isLeft, touchList, useLeftList } from '@/lib/offline/leftList';
import { getSync, syncNow } from '@/lib/offline/sync';
import type { Sent } from '@/lib/offline/unanswered';
import { useSaveList } from '@/lib/offline/useSaveList';
import type { Pin } from '@/lib/pin';
import { addBox, packOf, type Box, type Row } from '@/lib/scan';
import { isLeaving } from '@/lib/session';

export type Form = { rows: Row[]; started: number; sent?: Sent };
const MAX_ITEMS = 100;
const ABOUT_PIN = /^(PIN_|WHO_)/;

/**
 * What the pages to send, to receive and to count share: a list of scanned boxes (when counting, one product), kept under `listKey`, asked about before
 * it is lost or taken over by somebody else, and saved once. `cannot`: this box may not be on it; the page then says why.
 * `dataOf`: the list as Invex gets it from this person.
 */
export function useListForm<F extends Form>({ kind, siteId, listKey, empty, counting = false, cannot, dataOf }: {
  kind: 'transfer_send' | 'transfer_receive' | 'count'; siteId: number; listKey: string; empty: F; counting?: boolean; cannot: (box: Box) => boolean; dataOf: (who?: number) => object;
}) {
  const [form, change] = useDraft<F>(listKey, empty);
  const { rows } = form;
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [questions, setQuestions] = useState<{ box: Box; again: boolean }[]>([]);
  const [removed, setRemoved] = useState(0);
  const [asking, setAsking] = useState(false);
  const [ofTransfer, askOfTransfer] = useState(''); // Invex asks an admin who counts: are the extra pieces those of a transfer?
  const last = useRef<{ before: Row[]; after: Row[]; product: number }>(null); // a box read better a moment later is not counted twice
  const unsaved = kind === 'count' ? !!rows[0]?.quantity : rows.length > 0;
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => { if (!isLeaving()) e.preventDefault(); }; // then there is a message with the items
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);
  // Without items nobody is asked before leaving, so what was chosen goes too.
  const isEmpty = useRef(true);
  useEffect(() => { isEmpty.current = !unsaved; }, [unsaved]);
  useEffect(() => () => { if (isEmpty.current) change(null); }, [change]);
  const who = useRef<number>(undefined); // entered their PIN last
  const { send, saving, saved, closeSaved, twin, answerTwin, twice, asks, answerTwice } = useSaveList<F>({
    kind, siteId, listKey, sent: form.sent, change, now: () => ({ data: dataOf(who.current), who: who.current }),
    takeOff: () => {
      finishedList(listKey);
      change(null);
      last.current = null; who.current = undefined;
      setAsking(false); setStatus(''); setError('');
    },
    drop: (lines) => change((f) => ({ ...f, rows: f.rows.filter((_, i) => !lines.includes(i)) })),
    say: (text) => { setAsking(false); setError(text); },
  });
  const left = useRef(false);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => !left.current && asksFirst(Number(unsaved), currentLocation.pathname, nextLocation.pathname));
  function leave() {
    left.current = true;
    change(null);
    blocker.proceed?.();
  }
  const stay = () => { if (!left.current) blocker.reset?.(); };
  useEffect(() => { if (blocker.state === 'blocked' && (saved || !unsaved) && !left.current) blocker.reset(); }, [blocker, saved, unsaved]); // saved while it was asked
  const [found, goOn] = useLeftList(listKey, unsaved, saving || !!saved || !!twin || !!twice || blocker.state === 'blocked');

  const setRow = (key: number, next: Partial<Row>) => change((f) => ({ ...f, rows: f.rows.map((r) => (r.key === key ? { ...r, ...next } : r)) }));
  function add(box: Box, again: boolean, pack: number, asked = false) {
    change((f) => {
      const before = again && f.rows === last.current?.after && last.current.product === box.product.id ? last.current.before : f.rows;
      if (again && before === f.rows && !box.label) return f; // counted already, and changed by hand since
      const after = addBox(before, box, { out: !counting, counting, whole: !counting, pack, asked });
      if (after.length > MAX_ITEMS) { setError(`One record holds up to ${MAX_ITEMS} items. Save this list, then add the rest.`); return f; }
      last.current = { before, after, product: box.product.id };
      const row = after.find((r) => !before.includes(r))!;
      setStatus(`${fullName(box.product)}: ${!box.label ? `${row.quantity || 0} on the list` : counting ? 'the box is on the list. Count what is inside' : `the box${box.label.pieces_left === null ? '' : ` with ${box.label.pieces_left} left`} is on the list`}.`);
      return { ...f, rows: after, started: f.rows.length ? f.started : Date.now() };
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
    if (box.label && rows.some((r) => r.label?.code === box.label!.code)) return setStatus(`${fullName(box.product)}: this box is on the list already.`);
    const pack = box.raw && box.barcode ? packOf(box, rows, getSync().waiting.map((e) => e.record)) : 1;
    const stop = cannot(box);
    // Its date was readable only now: off the list again, when nothing else changed since.
    if (stop && again) change((f) => (f.rows === last.current?.after ? { ...f, rows: last.current.before } : f));
    if (stop || !pack) setQuestions((q) => [...q, { box, again: again && !stop }]);
    else add(box, again, pack);
  }
  function remove(key: number) {
    setStatus('');
    setRemoved(rows.find((r) => r.key === key)!.product_id);
    change((f) => {
      const stay = f.rows.filter((r) => r.key !== key);
      return { ...f, rows: stay, sent: stay.length ? f.sent : undefined }; // emptied: what comes next is another list
    });
  }
  /** What to do with a list that somebody may have left. */
  function decide(keep: boolean) {
    setAsking(false); // whoever goes on says who they are again
    if (!keep) { change(null); last.current = null; setQuestions([]); setError(''); setStatus(''); }
    goOn();
  }

  /** Gives back what is wrong with the PIN, to try it again. */
  async function save(label: Entry['label'], pin?: Pin): Promise<string | void> {
    setError('');
    who.current = pin?.user_id;
    try {
      const refused = await send(dataOf(pin?.user_id), label, pin);
      if (!refused) return;
      void syncNow(); // the numbers on this screen, or the names, were old
      if (pin && ABOUT_PIN.test(refused.code)) return refused.message;
      if (refused.transfers) { setAsking(false); askOfTransfer(refused.message); return; }
      const row = refused.item === undefined || kind === 'count' ? undefined : rows[refused.item];
      if (row) { setRow(row.key, { error: refused.message }); setTimeout(() => document.getElementById(`quantity-${row.key}`)?.scrollIntoView({ block: 'center' })); } // after the error above the list came into view
      setError(row ? 'Not saved. Check the item marked below.' : `Not saved. ${refused.message}`);
      setAsking(false);
    } catch (err: any) {
      if (pin) return err.message as string;
      setError(err.message);
    }
  }

  const [question] = questions;
  return {
    listKey, kind, form, change, setRow, remove, add, onBox, save, decide, found,
    /** Going to another page with items on the list. */
    leaves: blocker.state === 'blocked', leave, stay,
    saving, error, setError, status, setStatus, removed, asking, setAsking, saved, closeSaved, twin, answerTwin, twice, answerTwice, ofTransfer, askOfTransfer,
    /** Asks first when the same was recorded a short time ago. */
    asks: () => !form.sent && asks(dataOf(who.current)),
    /** A box that waits for an answer. */
    question, answered: () => setQuestions((q) => q.slice(1)),
    /** Something else is on screen than the list. */
    paused: saving || asking || found || !!question || !!saved || !!twin || !!twice || blocker.state === 'blocked',
    /** Nothing may be saved before somebody said whose list this is. */
    isLeft: () => found || (unsaved && isLeft(listKey)),
  };
}
export type ListForm = ReturnType<typeof useListForm<Form>>;
