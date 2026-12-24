import { useState } from 'react';
import { countOf, countText } from '@/lib/counts';
import { fmtDay, fmtTime } from '@/lib/format';
import { isExpired } from '@/lib/offline/stock';
import { takeBack, undoRecord, useSync, type Saved } from '@/lib/offline/sync';
import type { Pin } from '@/lib/pin';
import { undoneText } from '@/lib/records';
import { can, isShared } from '@/lib/session';
import { ErrorText, Modal } from '@/components/Modal';
import WhoAreYou from '@/components/scan/WhoAreYou';

/** Staff can undo their own record this long. The server decides. */
const UNDO_MS = 5 * 60_000;

/** What Done saved, and where: on the device or in Invex. `lines` are the items in words, for a record not sent yet. `note`: what happens next. */
export default function SavedSheet({ saved, lines, note, more = 'Scan more', onAnother, onClose }: { saved: Saved; lines: string[]; note?: string; more?: string; onAnother: () => void; onClose: () => void }) {
  const { sent, snapshot } = useSync();
  const later = saved.status === 'waiting' ? sent[saved.id] : undefined; // sent while this sheet is open
  const status = later?.status ?? saved.status;
  const answer = later ?? saved;
  const count = countOf(answer);
  const leftOut = later && 'left_out' in later ? later.left_out : undefined;
  const [until] = useState(() => Date.now() + UNDO_MS);
  const [undoing, setUndoing] = useState(false);
  const [asking, setAsking] = useState(false);
  const [undone, setUndone] = useState<'' | 'now' | 'later'>('');
  const [undoneSays, setUndoneSays] = useState('');
  const [error, setError] = useState('');

  /** Gives back what went wrong. */
  async function undo(pin?: Pin): Promise<string | void> {
    setUndoing(true); setError('');
    try {
      const inInvex = 'record' in saved ? saved.record.undo : await takeBack(saved.id);
      if (inInvex === 'later') return setUndone('later');
      if (inInvex && isShared() && !pin) return setAsking(true);
      setUndoneSays(undoneText(inInvex ? await undoRecord(inInvex, { pin }) : undefined));
      setAsking(false); setUndone('now');
    } catch (e: any) {
      if (pin && /^(PIN_|WHO_)/.test(e.code ?? '')) return e.message as string;
      setAsking(false); setError(e.message);
    } finally { setUndoing(false); }
  }

  const title = undone ? undone === 'now' ? 'Undone' : 'Not undone yet' : saved.status === 'waiting' && !later ? 'Saved on this device' : status === 'held' ? 'Sent to an admin' : status === 'refused' ? 'Not saved' : 'Saved';
  if (asking) return <WhoAreYou people={snapshot?.people ?? []} onPin={undo} onClose={() => setAsking(false)} />; // instead of the sheet: Escape closes one of them
  return (
    <Modal title={title} onClose={onClose} width={440}>
      <div className="modal-body saved-sheet">
        <p role="status">
          {undone === 'now' ? undoneSays
            : undone ? 'This may already be in Invex. It is sorted out at the next connection, and a message here says how.'
            : status === 'waiting' ? 'It will sync by itself.'
            : status === 'held' ? 'code' in answer && answer.code === 'MAYBE_TWICE' ? 'This may be recorded already, so it is not counted yet. An admin will look at it first.' : 'Invex could not use this record as it is. An admin will look at it.'
            : 'message' in answer ? answer.message
            : count ? countText(count)
            : status === 'review' ? `${later ? 'Synced. ' : ''}An admin will check this.`
            : later ? 'Synced.' : 'Invex has it.'}
        </p>
        <ErrorText message={error} />
        {!undone && (
          <>
            <ul>
              {count ? <li><b>{count.name}</b>{count.on_hand !== null && <span className="sub">{count.on_hand} on hand now</span>}</li> : 'record' in saved ? saved.record.items.map((item, i) => (
                <li key={i}>
                  <span><b>{item.quantity}</b> × {item.name}</span>
                  {item.lots.filter((l) => l.lot).map((l) => <span className="sub" key={l.lot}>{l.quantity} from lot {l.lot}{l.expiry && `, ${isExpired(l) ? 'expired' : 'expires'} ${fmtDay(l.expiry)}`}</span>)}
                  {item.too_many && <span className="sub">More than Invex has</span>}
                  {item.on_hand !== null && <span className="sub">{item.on_hand} on hand now</span>}
                </li>
              )) : lines.map((line, i) => (
                <li key={i}>{line}{leftOut?.some((l) => l.item === i) && <span className="sub">Not saved yet. An admin looks at it first.</span>}</li>
              ))}
            </ul>
            {note && status !== 'held' && <p>{note}</p>}
            {status !== 'held' && status !== 'refused' && !('record' in answer && !answer.record.undo) && (
              <div className="saved-undo">
                <button type="button" className="btn btn-secondary btn-lg" onClick={() => undo()} disabled={undoing}>{undoing ? 'Undoing…' : 'Undo'}</button>
                {!can('records.undo') && <span className="field-hint">You can undo this until {fmtTime(until)}.</span>}
              </div>
            )}
          </>
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn btn-ghost btn-lg" onClick={onClose}>Close</button>
        <button type="button" className="btn btn-primary btn-lg" onClick={onAnother} autoFocus>{more}</button>
      </div>
    </Modal>
  );
}
