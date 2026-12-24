import { useEffect, useRef, useState } from 'react';
import { needsHomeScreen } from '@/lib/homeScreen';
import type { Pin } from '@/lib/pin';
import { isLeaving } from '@/lib/session';
import { playSaved } from '@/lib/sound';
import type { Entry } from './db';
import { draftsKept } from './drafts';
import { enteredBefore, type Twice } from './entered';
import { beforeSaving, getSync, saveRecord, tell, useSync, type Refused, type Saved } from './sync';
import { aboutOf, forget, wordsOf, type Sent } from './unanswered';
import { tickNote, type Note } from './waiting';

/**
 * Saves the list on the screen, and does what is right when Invex did not answer for it (unanswered.ts). The form keeps
 * `sent`, which only this hook changes, under `listKey` (drafts.ts). `now`: the list as it is, with who entered their PIN last. `takeOff`: it is in
 * Invex, so it leaves the screen. `drop`: these lines leave the screen, and others stay. `say`: closes the PIN and shows this text, or none, on the page.
 */
export function useSaveList<F extends { sent?: Sent }>({ kind, siteId, listKey, sent, change, now, takeOff: clear, drop, say }: {
  kind: string; siteId: number; listKey: string; sent?: Sent; change: (next: (form: F) => F) => void;
  now: () => { data: object; who?: number }; takeOff: () => void; drop: (lines: number[]) => void; say: (text: string) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<{ result: Saved; lines: string[] } | null>(null);
  const [twin, setTwin] = useState<Note | null>(null);
  const [twice, setTwice] = useState<Twice[] | null>(null);
  const told = useRef({ items: '', ids: [] as string[] }); // what may be the same as these items, and is not
  const busy = useRef(false); // a double tap comes before React has disabled the button
  const leaving = useRef<AbortController | null>(null);
  useEffect(() => () => leaving.current?.abort(), []);
  useEffect(() => (saved ? () => forget(saved.result.id) : undefined), [saved]); // told, once the sheet is closed

  /** One answer is right for all that say the same part of the list, and for no other. */
  const asOne = (r: Twice) => String(r.lines) === String(twice![0].lines);
  function takeOff() { told.current = { items: '', ids: [] }; clear(); }
  const itemsOf = (data: object) => JSON.stringify((data as { items?: unknown }).items);
  /** Another list than the one it was said about: asked again. */
  const toldOf = (data: object) => (told.current.items === itemsOf(data) ? told.current.ids : []);
  /** Asks when the same was recorded a short time ago, one question for each part of the list. True: nothing may be saved before that is answered. */
  function asks(data: object, found = enteredBefore(getSync(), kind, siteId, data, toldOf(data))) {
    if (found.length) { say(''); setTwice(found); }
    return found.length > 0;
  }

  function show(result: Saved, lines: string[]) {
    takeOff();
    setSaved({ result, lines });
    playSaved();
  }

  // Invex said what became of this list, which it had not answered for.
  const list = sent === true ? undefined : sent;
  const outcome = useSync().sent[list?.id ?? ''];
  useEffect(() => {
    if (!list || !outcome) return;
    if (outcome.status === 'refused') { // never saved: Done or Save sends it as a new one
      forget(list.id);
      change((f) => (f.sent === list ? { ...f, sent: undefined } : f));
      if (!busy.current) say(`This ${wordsOf(kind).list} was not saved. Press ${wordsOf(kind).button} again.`);
      return;
    }
    const { data, who } = now();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Invex answered: nothing on the page set this off
    if (JSON.stringify(data) === list.data && who === list.who?.id) return show(outcome, list.lines);
    takeOff(); // changed since, or taken over by somebody else
    tell(list, outcome);
    setTimeout(() => [...document.querySelectorAll('.page-note[role=alert]')].at(-1)?.scrollIntoView({ block: 'center' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for every answer, with the list as it is then
  }, [list, outcome]);

  /** Gives what Invex refused, for the page to say. Null: it is saved, or the rest is said here. Throws what went wrong. */
  async function send(data: object, label: Entry['label'], pin?: Pin): Promise<Refused | null> {
    if (busy.current) return null;
    busy.current = true;
    setSaving(true);
    const { signal } = leaving.current = new AbortController();
    try {
      const before = await beforeSaving(kind, siteId, pin?.user_id, list, aboutOf(kind, data));
      if (signal.aborted || isLeaving() || before === 'known') return null; // known: the effect above says it
      if (before) { say(''); setTwin(before); return null; }
      if (asks(data)) return null;
      await draftsKept(); // nothing puts it back on the device after it is saved
      change((f) => ({ ...f, sent: true }));
      let next: Sent | undefined;
      try {
        const result = await saveRecord(kind, siteId, data, label, signal, pin, listKey, toldOf(data));
        if (result.status === 'refused' && result.twice && !signal.aborted && asks(data, result.twice)) return null; // others recorded it
        if (result.status === 'refused') return signal.aborted ? null : result;
        if (!signal.aborted) show(result, label.lines); // else what is on this page now is another list
        return null;
      } catch (e: any) {
        next = e.list && { ...e.list, data: JSON.stringify(data) };
        throw e;
      } finally {
        if (!signal.aborted) change((f) => ({ ...f, sent: next }));
      }
    } catch (e) {
      if (signal.aborted) return null;
      throw e;
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return {
    send, saving, saved, closeSaved: () => setSaved(null),
    /** For the question whether this is the same list (SameList). */
    twin, answerTwin: (same: boolean) => { tickNote(twin!.id); setTwin(null); if (same) takeOff(); },
    /** The same for records of anybody (EnteredBefore). `asks` before somebody enters their PIN. Null: back to the list. True: it can be saved now. */
    twice: twice && twice.filter(asOne), asks, answerTwice(same: boolean | null) {
      const found = twice!.filter(asOne);
      setTwice(null);
      if (same === null) return false;
      const data = now().data as { items: unknown[] };
      if (!same) {
        told.current = { items: itemsOf(data), ids: [...toldOf(data), ...found.map((r) => r.id)] };
        return !asks(data, twice!.filter((r) => !found.includes(r)));
      }
      const { lines } = found[0];
      if (lines.length === data.items.length) takeOff();
      else {
        told.current = { items: itemsOf({ items: data.items.filter((_, i) => !lines.includes(i)) }), ids: toldOf(data) };
        drop(lines);
        say(`What was recorded already is off the list. Press ${wordsOf(kind).button} to save the rest.`);
      }
      return false;
    },
  };
}

/** What becomes of the list when somebody goes to another page now. */
export const leaveText = (kind: string, sent?: Sent) => (!sent ? kind === 'count' ? 'What you counted is not saved.' : 'The items on this list are not saved. Nothing leaves or enters the stock.'
  : needsHomeScreen() ? `Invex did not answer yet, so this ${wordsOf(kind).list} may be saved already. Invex tells you as soon as it knows.`
  : `This ${wordsOf(kind).list} is saved on this device and is sent by itself.`);
