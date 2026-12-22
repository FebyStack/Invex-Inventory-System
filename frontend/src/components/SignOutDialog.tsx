import { useState } from 'react';
import { count, getSync, signOut, syncNow, useSync } from '@/lib/offline/sync';
import { useOnline } from '@/lib/online';
import { getUser } from '@/lib/session';
import { ConfirmDialog, ErrorText, Modal } from '@/components/Modal';

const mine = () => getSync().waiting.filter((e) => e.user_id === getUser()?.id);

/** Signing out clears this device, so records that were not sent yet come first. */
export default function SignOutDialog({ onClose }: { onClose: () => void }) {
  useSync();
  const online = useOnline();
  const waiting = mine();
  const them = waiting.length === 1 ? 'it' : 'them';
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function syncAndSignOut() {
    setBusy(true); setError('');
    try {
      await syncNow();
      const left = mine().length;
      if (left) throw new Error(getSync().error || `${count(left)} could not be sent. Check your connection, then try again.`);
      await signOut();
    } catch (e: any) { setError(e.message); setBusy(false); }
  }

  if (!waiting.length && !busy) return (
    <ConfirmDialog title="Log out" confirmLabel="Log out" danger onConfirm={() => signOut()} onClose={onClose}
      text={online ? 'This removes your site\'s stock from this device. You need to sign in again to use Invex.' : 'Logging out needs the internet. Try again when the connection is back.'} />
  );
  if (deleting) return (
    <ConfirmDialog title={`Delete ${count(waiting.length)}?`} confirmLabel="Delete and sign out" danger onConfirm={() => signOut(waiting)} onClose={() => setDeleting(false)}
      text={`This cannot be undone, and the stock in Invex will not include ${them}.`} />
  );
  return (
    <Modal title={waiting.length === 1 ? '1 record is not sent yet' : `${count(waiting.length)} are not sent yet`} onClose={onClose} width={420}>
      <div className="modal-body">
        <ErrorText message={error} />
        <p>{online ? `Send ${them} to Invex before you sign out.` : `You are offline. Sending ${them} and signing out both need the internet.`}</p>
      </div>
      <div className="modal-footer sign-out-choices">
        <button type="button" className="btn btn-primary" onClick={syncAndSignOut} disabled={busy} autoFocus>{busy ? 'Syncing…' : 'Sync and sign out'}</button>
        <button type="button" className="btn btn-secondary" onClick={onClose}>Stay signed in</button>
        <button type="button" className="btn btn-danger" onClick={() => setDeleting(true)} disabled={busy}>Delete {them} and sign out</button>
      </div>
    </Modal>
  );
}
