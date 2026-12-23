import { Link } from 'react-router-dom';
import { useSync, type Saved, type SavedItem } from '@/lib/offline/sync';
import { useOnline } from '@/lib/online';
import { backText } from '@/lib/records';
import { can } from '@/lib/session';
import { Modal } from '@/components/Modal';

const difference = ({ sent, missing, extra }: SavedItem) => (missing ? `${sent} were sent, so ${missing} ${missing === 1 ? 'is' : 'are'} missing.`
  : extra ? `${sent} were sent. The other ${extra} ${extra === 1 ? 'is' : 'are'} not in the stock: an admin looks at ${extra === 1 ? 'it' : 'them'} first.` : '');

/** What is missing comes first, then what was too much: the list can be long. */
const rank = ({ missing, extra }: SavedItem) => (missing ? 0 : extra ? 1 : 2);

/** Focus on Close, while the sheet stays at its top. */
const focusStill = (button: HTMLButtonElement | null) => button?.focus({ preventScroll: true });

/** After the count: only now it is said how much was sent. `lines`: what was counted, in words, while Invex does not have it yet. */
export default function ReceivedSheet({ saved, lines, onClose }: { saved: Saved; lines: string[]; onClose: () => void }) {
  const online = useOnline();
  const answer = useSync().sent[saved.id] ?? saved; // sent while this sheet is open
  const items = 'record' in answer ? [...answer.record.items].sort((a, b) => rank(a) - rank(b)) : [];
  const missing = items.some((i) => i.missing);
  const title = answer.status === 'waiting' ? 'Saved on this device' : answer.status === 'held' ? 'Sent to an admin' : answer.status === 'refused' ? 'Not saved'
    : items.some(difference) ? 'Received, with a difference' : 'Received';
  return (
    <Modal title={title} onClose={onClose} width={440}>
      <div className="modal-body saved-sheet">
        <p role="status">
          {answer.status === 'waiting' ? 'It will sync by itself. If something is missing, the transfer is then in Transfers, under On the way. If not, it is under Done.'
            : answer.status === 'held' ? 'Invex could not use this count as it is. An admin will look at it.'
            : answer.status === 'refused' ? answer.message
            : missing ? can('transfers.manage') ? 'Look for what is missing. Then say in Transfers what became of it.' : 'Look for what is missing. An admin says what became of it.'
            : items.some(difference) ? 'What was sent is in the stock.' : 'Everything that was sent is here.'}
        </p>
        <ul>
          {'record' in answer ? items.map((item) => (
            <li key={item.product_id}>
              <span><b>{item.quantity}</b> × {item.name}</span>
              {difference(item) && <span className="difference">{difference(item)}</span>}
              {item.on_hand !== null && <span className="sub">{item.on_hand} on hand now</span>}
            </li>
          )) : lines.map((line) => <li key={line}>{line}</li>)}
        </ul>
        {'back' in answer && answer.back && <p>{backText(answer.back)}</p>}
      </div>
      <div className="modal-footer">
        {'record' in answer && online && <Link to={`/transfers/${answer.record.id}`} className="btn btn-secondary btn-lg">See the transfer</Link>}
        <button type="button" className="btn btn-primary btn-lg" onClick={onClose} ref={focusStill}>Close</button>
      </div>
    </Modal>
  );
}
