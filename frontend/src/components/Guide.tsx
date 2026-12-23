import { useEffect, useRef, useState } from 'react';
import { guideOf } from '@/lib/guide';
import { usePhone } from '@/lib/phone';
import { can, isShared } from '@/lib/session';
import { Modal } from '@/components/Modal';

/** How Invex works, one card at a time. `onClose`: read to the end or skipped. */
export default function Guide({ onClose }: { onClose: () => void }) {
  const cards = guideOf(can, isShared(), usePhone());
  const [at, setAt] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), [at]); // so that each card is read out
  const last = at === cards.length - 1;
  return (
    <Modal title="How Invex works" onClose={onClose} width={480}>
      <div className="modal-body guide">
        <p className="sub">{at + 1} of {cards.length}</p>
        <h3 ref={title} tabIndex={-1}>{cards[at].title}</h3>
        <ul>{cards[at].lines.map((line) => <li key={line}>{line}</li>)}</ul>
      </div>
      <div className="modal-footer">
        {!last && <button type="button" className="btn btn-ghost" onClick={onClose}>Skip</button>}
        {at > 0 && <button type="button" className="btn btn-secondary" onClick={() => setAt(at - 1)}>Back</button>}
        <button type="button" className="btn btn-primary" onClick={() => (last ? onClose() : setAt(at + 1))}>{last ? 'Done' : 'Next'}</button>
      </div>
    </Modal>
  );
}
