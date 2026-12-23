import { Link } from 'react-router-dom';
import { fmtDay } from '@/lib/format';
import { useSync, type Saved } from '@/lib/offline/sync';
import { Modal } from '@/components/Modal';

/** What Done saved, and where: on the device or in Invex. `lines` are the items in words, for a record not sent yet. */
export default function SavedSheet({ saved, lines, onAnother }: { saved: Saved; lines: string[]; onAnother: () => void }) {
  const { sent } = useSync();
  const later = saved.status === 'waiting' ? sent[saved.id] : undefined; // sent while this sheet is open
  const status = later?.status ?? saved.status;
  return (
    <Modal title={saved.status === 'waiting' ? 'Saved on this device' : status === 'held' ? 'Sent to an admin' : 'Saved'} onClose={onAnother} width={440}>
      <div className="modal-body saved-sheet">
        <p role="status">
          {status === 'waiting' ? 'It will sync by itself.'
            : status === 'held' ? 'Invex could not use this record as it is. An admin will look at it.'
            : status === 'review' ? `${later ? 'Synced. ' : ''}An admin will check this.`
            : later ? 'Synced.' : 'Invex has it.'}
        </p>
        <ul>
          {'record' in saved ? saved.record.items.map((item, i) => (
            <li key={i}>
              <span><b>{item.quantity}</b> × {item.name}</span>
              {item.lots.filter((l) => l.lot).map((l) => <span className="sub" key={l.lot}>{l.quantity} from lot {l.lot}{l.expiry && `, expires ${fmtDay(l.expiry)}`}</span>)}
              <span className="sub">{item.on_hand} on hand now</span>
            </li>
          )) : lines.map((line, i) => <li key={i}>{line}</li>)}
        </ul>
      </div>
      <div className="modal-footer">
        <Link to="/stock" className="btn btn-ghost">Go to Stock</Link>
        <button type="button" className="btn btn-primary" onClick={onAnother} autoFocus>Do another</button>
      </div>
    </Modal>
  );
}
