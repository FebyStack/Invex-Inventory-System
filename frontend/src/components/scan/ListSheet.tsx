import type { ReactNode } from 'react';
import { usePhone } from '@/lib/phone';
import DoneBar from '@/components/stock/DoneBar';
import Sheet from './Sheet';
import type { useSheet } from './useSheet';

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
