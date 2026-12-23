import { fmtDateTime } from '@/lib/format';
import { wordsOf } from '@/lib/offline/unanswered';
import type { Note } from '@/lib/offline/waiting';
import { Modal } from '@/components/Modal';

/** A list of this person is saved, and they did not say yet that they have read that. Only a button answers. */
export default function SameList({ note, onSame, onOther }: { note: Note; onSame: () => void; onOther: () => void }) {
  const what = wordsOf(note.list!.kind).list;
  return (
    <Modal title={`Is this the same ${what}?`} onClose={() => {}} width={420}>
      <div className="modal-body">
        <p>Invex has this {what} already ({note.list!.title}, {fmtDateTime(note.list!.made_at)}):</p>
        <ul className="twin-lines">{note.lines.map((line, i) => <li key={i}>{line}</li>)}</ul>
        <p>Is the {what} on the screen the same one?</p>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn btn-secondary btn-lg" onClick={onSame}>Yes, the same</button>
        <button type="button" className="btn btn-secondary btn-lg" onClick={onOther}>No, save this one too</button>
      </div>
    </Modal>
  );
}
