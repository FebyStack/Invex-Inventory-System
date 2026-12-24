import { useState } from 'react';
import { usePhone } from '@/lib/phone';
import type { Row } from '@/lib/scan';

/** On a phone. `camera`: the list is out of the way. `card`: the line that was scanned last. `list`: all of it. */
type View = 'camera' | 'card' | 'list';

/** A scan shows its card; trouble, or a list that was there already, the whole list. From 768 px everything is on the page, so it stays `camera`. */
export function useSheet(rows: Row[], error: string) {
  const phone = usePhone();
  const [seen, see] = useState({ rows, error: '', now: 0, view: (rows.length ? 'list' : 'camera') as View });
  if (rows !== seen.rows || error !== seen.error) {
    const scanned = rows.find((r) => !seen.rows.includes(r));
    const gone = !rows.some((r) => r.key === seen.now);
    const view = error && error !== seen.error ? 'list' : !rows.length ? 'camera' : seen.view === 'camera' && scanned ? 'card' : seen.view === 'card' && gone && !scanned ? 'camera' : seen.view;
    see({ rows, error, now: scanned?.key ?? seen.now, view });
  }
  return { view: phone ? seen.view : 'camera' as View, now: seen.now, setView: (view: View) => see((s) => ({ ...s, view })) };
}
