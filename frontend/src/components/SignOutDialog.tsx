import { useEffect, useState } from 'react';
import { count, getSync, holdBack, signOut, syncNow, useSync } from '@/lib/offline/sync';
import { unsaved } from '@/lib/offline/drafts';
import { useOnline } from '@/lib/online';
import { ownerId } from '@/lib/session';
import { ConfirmDialog, ErrorText, Modal } from '@/components/Modal';

const mine = () => getSync().waiting.filter((e) => e.user_id === ownerId());

/** Signing out clears this device, so records that were not sent yet come first. */
export default function SignOutDialog({ onClose }: { onClose: () => void }) {
  const { blocked } = useSync();
  const online = useOnline();
  const left = mine();
  const [asked, setAsked] = useState<typeof left>([]); // these are being deleted: the dialog stays, so that its error is seen
  const waiting = left.length ? left : asked;
  const them = waiting.length === 1 ? 'it' : 'them';
  const maybe = waiting.filter((e) => e.tries).length;
  const lists = unsaved();
  const lost = lists ? ` ${lists === 1 ? 'A list that is' : `${lists} lists that are`} not saved yet will be deleted.` : '';
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (deleting) { holdBack(mine()); return () => holdBack([]); } }, [deleting]);

  async function syncAndSignOut() {
    setBusy(true); setError('');
    try {
      await syncNow();
      const unsent = mine().length;
      if (unsent) throw new Error(getSync().error || `${count(unsent)} could not be sent. Check your connection, then try again.`);
      await signOut();
    } catch (e: any) { setError(e.message); setBusy(false); }
  }

  if (!waiting.length && !busy) return (
    <ConfirmDialog key="plain" title="Log out" confirmLabel="Log out" danger onConfirm={() => signOut()} onClose={onClose}
      text={blocked ? `Records may still wait on this device, but Invex cannot read them. ${blocked}${lost}` : online ? `This removes your site's stock from this device.${lost} You need to sign in again to use Invex.` : 'Logging out needs the internet. Try again when the connection is back.'} />
  );
  if (deleting) return (
    <ConfirmDialog title={`Delete ${count(waiting.length)}?`} confirmLabel="Delete and sign out" danger onConfirm={() => { setAsked(left); return signOut(left); }}
      onClose={() => { if (!left.length) return onClose(); setAsked([]); setDeleting(false); }}
      text={maybe ? `${maybe === waiting.length ? them === 'it' ? 'It' : 'They' : `${maybe} of them`} may already be in Invex. What Invex has is undone there first, as far as it can be. The rest is deleted, and that cannot be undone.`
        : `This cannot be undone, and the stock in Invex will not include ${them}.`} />
  );
  return (
    <Modal title={waiting.length === 1 ? '1 record is still waiting' : `${count(waiting.length)} are still waiting`} onClose={onClose} width={420}>
      <div className="modal-body">
        <ErrorText message={error} />
        <p>{online ? `Send ${them} to Invex before you sign out.` : `You are offline. Sending ${them} and signing out both need the internet.`}{lost}</p>
      </div>
      <div className="modal-footer sign-out-choices">
        <button type="button" className="btn btn-primary" onClick={syncAndSignOut} disabled={busy} autoFocus>{busy ? 'Syncing…' : 'Sync and sign out'}</button>
        <button type="button" className="btn btn-secondary" onClick={onClose}>Stay signed in</button>
        <button type="button" className="btn btn-danger" onClick={() => setDeleting(true)} disabled={busy}>Delete {them} and sign out</button>
      </div>
    </Modal>
  );
}
