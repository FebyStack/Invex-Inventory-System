import { useState } from 'react';
import { fmtDateTime, fmtRecent } from '@/lib/format';
import { needsHomeScreen } from '@/lib/homeScreen';
import { removeUnsent, type Entry } from '@/lib/offline/db';
import { count, deviceChanged, syncNow, useSync } from '@/lib/offline/sync';
import { useOnline } from '@/lib/online';
import { isShared, ownerId } from '@/lib/session';
import { ConfirmDialog, ErrorText, Modal } from '@/components/Modal';
import { toast } from '@/components/Toast';

/** The header label: whether this device and Invex agree, in words. Opens the sheet with what is waiting. */
export function SyncLabel({ onClick }: { onClick: () => void }) {
  const { waiting, syncedAt, error } = useSync();
  const online = useOnline();
  const [tone, text] = online && (error || waiting.some((e) => e.message)) ? ['attention', 'Needs attention']
    : waiting.length ? ['waiting', online ? `${waiting.length} waiting` : `Offline, ${waiting.length} waiting`]
    : !online ? ['offline', 'Offline']
    : ['synced', syncedAt ? `Synced ${fmtRecent(syncedAt)}` : 'Not synced yet'];
  return <button type="button" className={`sync-label ${tone}`} aria-haspopup="dialog" onClick={onClick}>{text}</button>;
}

/** What waits on this device, with Sync now and, for a record that was never sent, Remove. */
export function SyncSheet({ onClose }: { onClose: () => void }) {
  const { waiting, syncedAt, syncing, error } = useSync();
  const online = useOnline();
  const [removing, setRemoving] = useState<Entry | null>(null);
  const me = ownerId();
  const mine = waiting.filter((e) => e.user_id === me);
  const others = waiting.length - mine.length;
  const [busy, setBusy] = useState(false);

  async function sync() {
    setBusy(true);
    await syncNow();
    setBusy(false);
  }
  async function remove(entry: Entry) {
    const removed = await removeUnsent(entry.seq, me);
    await deviceChanged();
    if (!removed) throw new Error('This record was already on its way to Invex, so it cannot be removed here.');
    toast('Record removed');
  }

  if (removing) return (
    <ConfirmDialog title="Remove this record?" danger confirmLabel="Remove" onClose={() => setRemoving(null)} onConfirm={() => remove(removing)}
      text={<>{removing.label.title}: {removing.label.lines.join(', ')}. It was not sent to Invex. Once removed, it cannot be brought back.</>} />
  );
  return (
    <Modal title="Sync" onClose={onClose} width={480}>
      <div className="modal-body">
        <p className="field-hint">
          {!online && (needsHomeScreen() ? 'No connection. Nothing can be saved in this browser until it is back. ' : 'No connection. Records are saved on this device and sent by themselves when it is back. ')}
          {syncedAt ? `Last synced ${fmtDateTime(syncedAt)}.` : 'Not synced yet.'}
        </p>
        <ErrorText message={online ? error : ''} />
        {waiting.length === 0 ? <p>Nothing is waiting on this device.</p> : (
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
                      {e.message ? `Needs attention: ${e.message}` : e.tries ? 'Sent, no answer yet. It is sent again by itself.' : 'Saved on this device, not sent yet.'}
                    </div>
                  </div>
                  {e.tries === 0 && <button type="button" className="btn btn-sm btn-ghost" aria-label={`Remove ${e.label.title}, ${fmtDateTime(e.record.made_at)}`} onClick={() => setRemoving(e)}>Remove</button>}
                </li>
              ))}
            </ul>
            {others > 0 && <p className="field-hint">{count(others)} from someone else who used this device. Invex sends what is left to an admin.</p>}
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
