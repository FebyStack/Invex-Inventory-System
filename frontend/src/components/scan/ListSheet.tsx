import { useState, type ReactNode } from 'react';
import { usePhone } from '@/lib/phone';
import type { Row } from '@/lib/scan';
import DoneBar from '@/components/stock/DoneBar';
import Sheet from './Sheet';

/** On a phone. `camera`: the list is out of the way. `card`: the line that was scanned last. `list`: all of it. */
type View = 'camera' | 'card' | 'list';

/** A scan shows its card, and trouble shows the whole list. From 768 px everything is on the page, so it stays `camera`. */
export function useSheet(rows: Row[], error: string) {
  const phone = usePhone();
  const [seen, see] = useState({ rows, error: '', now: 0, view: 'camera' as View });
  if (rows !== seen.rows || error !== seen.error) {
    const scanned = rows.find((r) => !seen.rows.includes(r));
    const gone = !rows.some((r) => r.key === seen.now);
    const view = error && error !== seen.error ? 'list' : !rows.length ? 'camera' : seen.view === 'camera' && scanned ? 'card' : seen.view === 'card' && gone && !scanned ? 'camera' : seen.view;
    see({ rows, error, now: scanned?.key ?? seen.now, view });
  }
  return { view: phone ? seen.view : 'camera' as View, now: seen.now, setView: (view: View) => see((s) => ({ ...s, view })) };
}

/** The list of a scan page with its last step. */
export default function ListSheet({ sheet: { view, setView }, items, busy, children }: { sheet: ReturnType<typeof useSheet>; items: number; busy: boolean; children: ReactNode }) {
  const phone = usePhone();
  const things = `${items} item${items === 1 ? '' : 's'}`;
  const close = () => setView('camera');
  return (
    <Sheet open={view !== 'camera'} all={view === 'list'} onClose={close}>
      <fieldset disabled={busy} className="scan-list">
        {children}
        {view === 'card' && items > 1 && <button type="button" className="btn btn-ghost see-all" onClick={() => setView('list')}>See all {things}</button>}
      </fieldset>
      {!phone ? <DoneBar items={items} busy={busy} /> : (
        <div className="done-bar">
          {view === 'camera' ? <button type="button" className="btn btn-secondary btn-lg" onClick={() => setView('list')}>{items ? `See ${things}` : 'See the list'}</button>
            : <button type="button" className="btn btn-secondary btn-lg" onClick={close}>Scan the next one</button>}
          <button type="submit" className="btn btn-primary btn-lg" disabled={busy}>{busy ? 'Saving…' : items ? `Save ${things}` : 'Save'}</button>
        </div>
      )}
    </Sheet>
  );
}
