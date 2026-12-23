import { useEffect, useRef, useState } from 'react';
import { useBlocker } from 'react-router-dom';
import { fullName } from '@/lib/format';
import type { Entry } from '@/lib/offline/db';
import { useDraft } from '@/lib/offline/drafts';
import { finishedList, isLeft, touchList, useLeftList } from '@/lib/offline/leftList';
import { getSync, saveRecord, syncNow, type Saved } from '@/lib/offline/sync';
import type { Pin } from '@/lib/pin';
import { addBox, packOf, type Box, type Row } from '@/lib/scan';
import { playSaved } from '@/lib/sound';

type Form = { rows: Row[]; started: number };
const MAX_ITEMS = 100;
const ABOUT_PIN = /^(PIN_|WHO_)/;

/**
 * What the pages to send and to receive share: a list of scanned boxes, kept in memory under `listKey`, asked about before
 * it is lost or taken over by somebody else, and saved once. `cannot`: this box may not be on it; the page then says why.
 */
export function useListForm<F extends Form>({ kind, siteId, listKey, empty, counting = false, cannot }: {
  kind: 'transfer_send' | 'transfer_receive'; siteId: number; listKey: string; empty: F; counting?: boolean; cannot: (box: Box) => boolean;
}) {
  const [form, change] = useDraft<F>(listKey, empty);
  const { rows } = form;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [questions, setQuestions] = useState<{ box: Box; again: boolean }[]>([]);
  const [removed, setRemoved] = useState(0);
  const [asking, setAsking] = useState(false);
  const [saved, setSaved] = useState<{ result: Saved; lines: string[] } | null>(null);
  const last = useRef<{ before: Row[]; after: Row[]; product: number }>(null); // a box read better a moment later is not counted twice
  const busy = useRef(false); // a double tap comes before React has disabled the button
  const leaving = useRef<AbortController | null>(null);
  useEffect(() => () => leaving.current?.abort(), []);
  const unsaved = rows.length > 0;
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);
  // Without items nobody is asked before leaving, so what was chosen goes too.
  const isEmpty = useRef(true);
  useEffect(() => { isEmpty.current = !unsaved; }, [unsaved]);
  useEffect(() => () => { if (isEmpty.current) change(null); }, [change]);
  const left = useRef(false);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => unsaved && !left.current && currentLocation.pathname !== nextLocation.pathname);
  function leave() {
    left.current = true;
    change(null);
    blocker.proceed?.();
  }
  const stay = () => { if (!left.current) blocker.reset?.(); };
  const [found, goOn] = useLeftList(listKey, unsaved, saving || !!saved || blocker.state === 'blocked');

  const setRow = (key: number, next: Partial<Row>) => change((f) => ({ ...f, rows: f.rows.map((r) => (r.key === key ? { ...r, ...next } : r)) }));
  function add(box: Box, again: boolean, pack: number, asked = false) {
    change((f) => {
      const before = again && f.rows === last.current?.after && last.current.product === box.product.id ? last.current.before : f.rows;
      if (again && before === f.rows && !box.label) return f; // counted already, and changed by hand since
      const after = addBox(before, box, { out: !counting, counting, whole: !counting, pack, asked });
      if (after.length > MAX_ITEMS) { setError(`One record holds up to ${MAX_ITEMS} items. Press Done, then add the rest.`); return f; }
      last.current = { before, after, product: box.product.id };
      const row = after.find((r) => !before.includes(r))!;
      setStatus(`${fullName(box.product)}: ${!box.label ? `${row.quantity || 0} on the list` : counting ? 'the box is on the list. Count what is inside' : `the box with ${box.label.pieces_left} left is on the list`}.`);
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
    change((f) => ({ ...f, rows: f.rows.filter((r) => r.key !== key) }));
  }
  /** What to do with a list that somebody may have left. */
  function decide(keep: boolean) {
    setAsking(false); // whoever goes on says who they are again
    if (!keep) { change(null); last.current = null; setQuestions([]); setError(''); setStatus(''); }
    goOn();
  }

  /** Gives back what is wrong with the PIN, to try it again. */
  async function save(data: object, label: Entry['label'], pin?: Pin): Promise<string | void> {
    if (busy.current) return;
    busy.current = true;
    setSaving(true); setError('');
    try {
      leaving.current = new AbortController();
      const result = await saveRecord(kind, siteId, data, label, leaving.current.signal, pin);
      if (result.status !== 'refused') {
        finishedList(listKey);
        change(null);
        last.current = null;
        setAsking(false); setStatus('');
        setSaved({ result, lines: label.lines });
        playSaved();
        return;
      }
      void syncNow(); // the numbers on this screen, or the names, were old
      if (pin && ABOUT_PIN.test(result.code)) return result.message;
      const row = result.item === undefined ? undefined : rows[result.item];
      if (row) { setRow(row.key, { error: result.message }); document.getElementById(`quantity-${row.key}`)?.scrollIntoView({ block: 'center' }); }
      setError(row ? 'Not saved. Check the item marked below.' : `Not saved. ${result.message}`);
      setAsking(false);
    } catch (err: any) {
      if (pin) return err.message as string;
      setError(err.message);
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  const [question] = questions;
  return {
    kind, siteId, form, change, setRow, remove, add, onBox, save, decide, found,
    /** Going to another page with items on the list. */
    leaves: blocker.state === 'blocked', leave, stay,
    saving, error, setError, status, setStatus, removed, asking, setAsking, saved, setSaved,
    /** A box that waits for an answer. */
    question, answered: () => setQuestions((q) => q.slice(1)),
    /** Something else is on screen than the list. */
    paused: saving || asking || found || !!question || !!saved || blocker.state === 'blocked',
    /** Nothing may be saved before somebody said whose list this is. */
    isLeft: () => found || (unsaved && isLeft(listKey)),
  };
}
export type ListForm = ReturnType<typeof useListForm<Form>>;
