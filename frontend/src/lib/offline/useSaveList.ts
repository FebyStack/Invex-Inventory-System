import { useEffect, useRef, useState } from 'react';
import { needsHomeScreen } from '@/lib/homeScreen';
import { isLeaving } from '@/lib/session';
import type { Entry } from './db';
import { beforeSaving, saveRecord, tell, useSync, type Refused, type Saved } from './sync';
import { forget, type Sent } from './unanswered';
import { tickNote, type Note } from './waiting';

/**
 * Saves the list on the screen, and does what is right when Invex did not answer for it (unanswered.ts). The form keeps
 * `sent`, which only this hook changes. `now`: the list as it is. `takeOff`: it is in Invex, so it leaves the screen.
 * `say`: shows this text, or none, on the page.
 */
export function useSaveList<F extends { sent?: Sent }>({ kind, siteId, sent, change, now, takeOff, say }: {
  kind: string; siteId: number; sent?: Sent; change: (next: (form: F) => F) => void;
  now: () => object; takeOff: () => void; say: (text: string) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<{ result: Saved; lines: string[] } | null>(null);
  const [twin, setTwin] = useState<Note | null>(null);
  const busy = useRef(false); // a double tap comes before React has disabled the button
  const leaving = useRef<AbortController | null>(null);
  const given = useRef({ sent, takeOff });
  useEffect(() => { given.current = { sent, takeOff }; });
  // A form stays when somebody goes to another page. Not a list that was given to Invex and cannot wait here: a message says what became of it.
  useEffect(() => () => {
    leaving.current?.abort();
    if (given.current.sent && needsHomeScreen()) given.current.takeOff();
  }, []);
  useEffect(() => (saved ? () => forget(saved.result.id) : undefined), [saved]); // told, once the sheet is closed

  function show(result: Saved, lines: string[]) {
    takeOff();
    setSaved({ result, lines });
  }

  // Invex said what became of this list, which it had not answered for.
  const list = sent === true ? undefined : sent;
  const outcome = useSync().sent[list?.id ?? ''];
  useEffect(() => {
    if (!list || !outcome) return;
    if (outcome.status === 'refused') { // never saved: Done sends it as a new one
      forget(list.id);
      change((f) => (f.sent === list ? { ...f, sent: undefined } : f));
      if (!busy.current) say('This list was not saved. Press Done again.');
      return;
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Invex answered: nothing on the page set this off
    if (JSON.stringify(now()) === list.data) return show(outcome, list.lines);
    takeOff(); // changed since
    tell(list, outcome);
    setTimeout(() => [...document.querySelectorAll('.page-note[role=alert]')].at(-1)?.scrollIntoView({ block: 'center' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for every answer, with the list as it is then
  }, [list, outcome]);

  /** Gives what Invex refused, for the page to say. Null: it is saved, or the rest is said here. Throws what went wrong. */
  async function send(data: object, label: Entry['label']): Promise<Refused | null> {
    if (busy.current) return null;
    busy.current = true;
    setSaving(true);
    const { signal } = leaving.current = new AbortController();
    try {
      const before = await beforeSaving(kind, siteId, list);
      if (signal.aborted || isLeaving() || before === 'known') return null; // known: the effect above says it
      if (before) { setTwin(before); return null; }
      change((f) => ({ ...f, sent: true }));
      let next: Sent | undefined;
      try {
        const result = await saveRecord(kind, siteId, data, label, signal);
        if (result.status === 'refused') return signal.aborted ? null : result;
        if (!signal.aborted) show(result, label.lines);
        else if (!needsHomeScreen()) takeOff(); // else it left the page with the person, and there can be another one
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
  };
}
