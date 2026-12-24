import { useEffect, useState } from 'react';
import { isShared } from '@/lib/session';
import { read, write } from './waiting';

// On a shared device the next person may find a list that somebody else left. Before it goes on, Invex asks whose it is.
// It works offline too, and for a list that comes back when the app is opened again (drafts.ts).
const AWAY_MS = 10 * 60_000;
const LOOK_MS = 15_000;
const touched = new Map<string, number>();
const FINISHED = 'invex_finished';
let finished = read<number>(FINISHED) ?? 0;
const tabs = new BroadcastChannel('invex_finished');
tabs.onmessage = () => { finished = Date.now(); };

/** Nobody touched this list for ten minutes, or (looked at only when it is `opened` again) a record was finished here since. */
export function isLeft(key: string, opened = false) {
  const at = touched.get(key) ?? 0;
  return isShared() && (Date.now() - at > AWAY_MS || (opened && finished > at));
}
/** Somebody works on this list now. */
export const touchList = (key: string, at = Date.now()) => { touched.set(key, at); };
export const touchedAt = (key: string) => touched.get(key);
/** A record was finished from this list; what is still on it belongs to the same person. */
export function finishedList(key: string) {
  finished = Date.now();
  write(FINISHED, finished);
  tabs.postMessage('finished');
  touchList(key);
}

/** Whether to ask about the list under `key`, and how to say that this was answered. `busy`: something else is asked or saved now. */
export function useLeftList(key: string, hasItems: boolean, busy: boolean) {
  const [left, setLeft] = useState(() => hasItems && isLeft(key, true));
  useEffect(() => {
    if (!isShared() || left || busy) return;
    const look = (opened = false) => { if (hasItems && isLeft(key, opened)) { setLeft(true); return true; } };
    const onTouch = () => { if (!look()) touchList(key); };
    const onShow = () => { if (document.visibilityState === 'visible') look(true); };
    const timer = setInterval(look, LOOK_MS);
    document.addEventListener('pointerdown', onTouch, true);
    document.addEventListener('keydown', onTouch, true);
    document.addEventListener('visibilitychange', onShow);
    return () => {
      clearInterval(timer);
      document.removeEventListener('pointerdown', onTouch, true);
      document.removeEventListener('keydown', onTouch, true);
      document.removeEventListener('visibilitychange', onShow);
    };
  }, [key, hasItems, busy, left]);
  return [left, () => { touchList(key); setLeft(false); }] as const;
}
