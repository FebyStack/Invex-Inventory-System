import { fmtRecent } from '@/lib/format';
import type { Twice } from '@/lib/offline/entered';
import { Modal } from '@/components/Modal';

/** The same was recorded a short time ago, by this person or somebody else. Nothing is saved before one of the buttons answers; closing goes back to the list. */
export default function EnteredBefore({ twice, onSame, onOther, onClose }: { twice: Twice[]; onSame: () => void; onOther: () => void; onClose: () => void }) {
  const shown = twice.slice(0, 3);
  return (
    <Modal title="Is this recorded already?" onClose={onClose} width={440}>
      <div className="modal-body">
        {shown.map((r) => (
          <div key={r.id} className="entered-before">
            <p><b>{r.by ?? 'Somebody'}</b>, {fmtRecent(Date.parse(r.made_at))}{r.here && ', still on this device'}:</p>
            <ul className="twin-lines">{r.items.map((i, n) => <li key={n}>{i.quantity || '1 box'} × {i.name ?? 'A product'}</li>)}</ul>
          </div>
        ))}
        {twice.length > shown.length && <p className="field-hint">And {twice.length - shown.length} more.</p>}
        <p>Is yours the same one? Then it is not counted again.</p>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn btn-secondary btn-lg" onClick={onSame}>Yes, the same</button>
        <button type="button" className="btn btn-secondary btn-lg" onClick={onOther}>No, another one</button>
      </div>
    </Modal>
  );
}
