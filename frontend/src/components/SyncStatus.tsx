import { useState } from 'react';
import { fmtDateTime, fmtRecent, fmtTime } from '@/lib/format';
import { needsHomeScreen } from '@/lib/homeScreen';
import type { Entry } from '@/lib/offline/db';
import { count, syncAll, takeBack, undoRecord, useSync } from '@/lib/offline/sync';
import { useOnline } from '@/lib/online';
import { undoneText } from '@/lib/records';
import { isShared, ownerId } from '@/lib/session';
import { ConfirmDialog, ErrorText, Modal } from '@/components/Modal';
import { toast } from '@/components/Toast';

/** The header label: whether this device and Invex agree, in words. Opens the sheet with what is waiting. */
export function SyncLabel({ onClick }: { onClick: () => void }) {
  const { waiting, syncedAt, error, blocked } = useSync();
  const online = useOnline();
  const [tone, text] = blocked || (online && (error || waiting.some((e) => e.message))) ? ['attention', 'Needs attention']
    : waiting.length ? ['waiting', online ? `${waiting.length} waiting` : `Offline, ${waiting.length} waiting`]
    : !online ? ['offline', 'Offline']
    : ['synced', syncedAt ? `Synced ${fmtRecent(syncedAt)}` : 'Not synced yet'];
  return <button type="button" className={`sync-label ${tone}`} aria-haspopup="dialog" onClick={onClick}>{text}</button>;
}

/** What waits on this device, with Sync now and Remove. */
export function SyncSheet({ onClose }: { onClose: () => void }) {
  const { waiting, syncedAt, syncing, error, blocked } = useSync();
  const online = useOnline();
  const [removing, setRemoving] = useState<Entry | null>(null);
  const me = ownerId();
  const mine = waiting.filter((e) => e.user_id === me);
  const others = waiting.length - mine.length;
  const [busy, setBusy] = useState(false);

  async function sync() {
    setBusy(true);
    await syncAll();
    setBusy(false);
  }
  async function remove(entry: Entry) {
    const inInvex = await takeBack(entry.record.id);
    if (inInvex === 'later') return;
    toast(inInvex ? `It was in Invex already and is undone. ${undoneText(await undoRecord(inInvex, {}))}` : 'Record removed');
  }

  if (removing) return (
    <ConfirmDialog title="Remove this record?" danger confirmLabel="Remove" onClose={() => setRemoving(null)} onConfirm={() => remove(removing)}
      text={<>{removing.label.title}: {removing.label.lines.join(', ')}. {removing.tries
        ? 'This may already be in Invex. If it is, it is undone there, now or at the next connection.' : 'It was not sent to Invex. Once removed, it cannot be brought back.'}</>} />
  );
  return (
    <Modal title="Sync" onClose={onClose} width={480}>
      <div className="modal-body">
        <p className="field-hint">
          {!online && (needsHomeScreen() ? 'No connection. Nothing can be saved in this browser until it is back. ' : 'No connection. Records are saved on this device and sent by themselves when it is back. ')}
          {syncedAt ? `Last synced ${fmtDateTime(syncedAt)}.` : 'Not synced yet.'}
        </p>
        {online && !needsHomeScreen() && !navigator.serviceWorker?.controller && <p className="field-hint">Invex is not ready to open without the internet yet. Keep it open for a moment.</p>}
        <ErrorText message={blocked || (online ? error : '')} />
        {waiting.length === 0 ? <p>{blocked ? 'Invex cannot see whether records wait on this device.' : 'Nothing of yours is waiting on this device.'}</p> : (
          <>
            <h3 className="waiting-head">{count(waiting.length)} waiting on this device</h3>
            <ul className="waiting-list">
              {/* On a shared device the next person sees only how many wait. */}
              {!isShared() && mine.map((e) => (
                <li key={e.seq}>
                  <div>
                    <div className="name">{e.label.title}</div>
                    <div className="sub">{fmtDateTime(e.record.made_at)}</div>
                    {e.label.lines.map((line, i) => <div key={i}>{line}</div>)}
                    <div className={e.message ? 'attention' : 'sub'}>
                      {e.message ? `Needs attention: ${e.message}${e.fails ? ` Tried ${e.fails === 1 ? 'once' : `${e.fails} times`}${e.retry_at ? `, next at ${fmtTime(e.retry_at)}` : ''}.` : ''}`
                        : e.undo ? 'This may already be in Invex. It is sorted out at the next connection.' : e.tries ? 'Sent, no answer yet. It is sent again by itself.' : 'Saved on this device, not sent yet.'}
                    </div>
                  </div>
                  {!e.undo && <button type="button" className="btn btn-sm btn-ghost" aria-label={`Remove ${e.label.title}, ${fmtDateTime(e.record.made_at)}`} onClick={() => setRemoving(e)}>Remove</button>}
                </li>
              ))}
            </ul>
            {others > 0 && <p className="field-hint">{count(others)} from someone else who used this device. {waiting.find((e) => !mine.includes(e) && e.message)?.message ?? 'Invex sends what is left to an admin.'}</p>}
          </>
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>
        <button type="button" className="btn btn-primary" onClick={sync} disabled={busy} autoFocus>{busy || syncing ? 'Syncing…' : 'Sync now'}</button>
      </div>
    </Modal>
  );
}
