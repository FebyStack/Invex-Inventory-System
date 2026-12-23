import { useState, type ReactNode } from 'react';
import { undoRecord, useSync, type Undo } from '@/lib/offline/sync';
import type { Pin } from '@/lib/pin';
import { itemText, staysText, undoneText, type HeldItem, type SavedLater } from '@/lib/records';
import { can, isShared } from '@/lib/session';
import { ErrorText, Modal } from '@/components/Modal';
import WhoAreYou from '@/components/scan/WhoAreYou';
import { toast } from '@/components/Toast';

/** Asks before a record is undone, and says what comes of it. `children`: the record in words. Whoever moves no stock must say why (the server asks for it); on a shared device the PIN says who undoes it. */
export default function UndoDialog({ record, what, children, onClose, onDone }: {
  record: Undo & { not_saved?: HeldItem[]; saved_later?: SavedLater[] }; what: string; children: ReactNode; onClose: () => void; onDone: () => void;
}) {
  const { snapshot } = useSync();
  const own = !can('records.undo'); // only what they made just now: no reason needed
  const required = !can('stock.move');
  const [reason, setReason] = useState('');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  /** Gives back what went wrong. */
  async function undo(pin?: Pin): Promise<string | void> {
    setBusy(true); setError('');
    try {
      toast(`Undone. ${undoneText(await undoRecord(record, { reason: reason.trim() || undefined, pin }))}`);
      onDone();
    } catch (e: any) {
      setBusy(false);
      if (pin && /^(PIN_|WHO_)/.test(e.code ?? '')) return e.message as string;
      setAsking(false); setError(e.message);
    }
  }
  const stays = staysText(record.saved_later ?? []);
  if (asking) return <WhoAreYou people={snapshot?.people ?? []} onPin={undo} onClose={() => setAsking(false)} />;
  return (
    <Modal title={`Undo this ${what}?`} onClose={onClose} width={440}>
      <form onSubmit={(e) => { e.preventDefault(); if (isShared()) setAsking(true); else void undo(); }}>
        <ErrorText message={error} />
        {children}
        <p style={{ margin: '12px 0' }}>The pieces go back to where they were. The record stays in this list as undone.</p>
        {stays && <p style={{ margin: '12px 0' }}>{stays}</p>}
        {!!record.not_saved?.length && <p style={{ margin: '12px 0' }}>What was not saved of it is not looked at any more: {record.not_saved.map(itemText).join('; ')}.</p>}
        {!own && (
          <div className="form-group">
            <label htmlFor="undo-reason">Reason{required ? '' : ' (optional)'}</label>
            <textarea id="undo-reason" className="form-control" rows={2} maxLength={500} required={required} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
        )}
        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Undoing…' : 'Undo'}</button>
        </div>
      </form>
    </Modal>
  );
}
