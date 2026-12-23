import { useSyncExternalStore } from 'react';
import { notesOf, onNotes, tickNote } from '@/lib/offline/waiting';
import { ownerId } from '@/lib/session';

/** Messages about records of this device, on every page until the person they are for has read them. */
export default function PageNotes() {
  return useSyncExternalStore(onNotes, () => notesOf(ownerId())).map((note) => (
    <div key={note.id} className="page-note" role="alert">
      <p><b>{note.title}</b></p>
      {note.lines.length > 0 && <ul>{note.lines.map((line, i) => <li key={i}>{line}</li>)}</ul>}
      <p>{note.text}</p>
      <button type="button" className="btn btn-secondary" onClick={() => tickNote(note.id)}>OK, I have read this</button>
    </div>
  ));
}
