import { useEffect, useRef, useState } from 'react';
import type { Person } from '@/lib/offline/db';
import type { Pin } from '@/lib/pin';
import { Modal } from '@/components/Modal';

const FAST_MS = 30;
const Name = ({ of: { full_name, username } }: { of: Person }) => <>{full_name}{username && <small> ({username})</small>}</>;

/**
 * On a shared device: tap your name, enter your PIN. `onPin` gives back what is wrong, to try again. The digits are
 * never in React's state, only how many there are. `onPerson` can say no to a name.
 */
export default function WhoAreYou({ people, onPerson, onPin, onClose }: { people: Person[]; onPerson?: (person: Person) => boolean; onPin: (pin: Pin) => Promise<string | void>; onClose: () => void }) {
  const [person, setPerson] = useState<Person | null>(null);
  const [entered, setEntered] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const digits = useRef('');
  const lastKey = useRef(0);
  const typing = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => { digits.current = ''; clearTimeout(typing.current); }, []);

  function type(next: string) {
    digits.current = next;
    setEntered(next.length);
  }
  async function press(digit: string) {
    if (busy || !person) return;
    setError('');
    type(digits.current + digit);
    if (digits.current.length < 4) return;
    const pin = digits.current;
    digits.current = '';
    setBusy(true);
    const wrong = await onPin({ user_id: person.id, pin });
    setBusy(false); setEntered(0);
    if (wrong) setError(wrong);
  }
  const back = () => type(digits.current.slice(0, -1));

  useEffect(() => {
    if (!person) return;
    const onKey = (e: KeyboardEvent) => {
      const pause = e.timeStamp - lastKey.current;
      lastKey.current = e.timeStamp;
      // A hand scanner types much faster than a person: its digits would use up the tries, and its Enter press a button.
      if (pause < FAST_MS) { clearTimeout(typing.current); e.preventDefault(); return; }
      if (/^\d$/.test(e.key)) typing.current = setTimeout(() => press(e.key), FAST_MS); // the first of a scan is known by the next
      else if (e.key === 'Backspace') back();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  return (
    <Modal title={person ? 'Enter your PIN' : 'Who are you?'} onClose={() => { if (!busy) onClose(); }} width={420}>
      <div className="modal-body who">
        {!person ? (
          people.length ? (
            <ul className="who-list">
              {people.map((p) => <li key={p.id}><button type="button" className="btn btn-secondary btn-lg" onClick={() => { if (onPerson?.(p) ?? true) setPerson(p); }}><Name of={p} /></button></li>)}
            </ul>
          ) : <p>Nobody at this site has a PIN yet. Set one in your Profile on your own phone, or ask an admin.</p>
        ) : (
          <>
            <p className="who-name"><Name of={person} /></p>
            <p className="pin-dots" role="status" aria-label={busy ? 'Checking' : `${entered} of 4 digits`}>
              {[0, 1, 2, 3].map((i) => <span key={i} className={i < entered ? 'on' : ''} />)}
            </p>
            <div className="pin-error" role="alert">{error && <p className="field-error">{error}</p>}</div>
            <div className="pin-pad">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => <button key={d} type="button" className="btn btn-secondary" autoFocus={d === '1'} disabled={busy} onClick={() => press(d)}>{d}</button>)}
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => { type(''); setError(''); setPerson(null); }}>Not you?</button>
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => press('0')}>0</button>
              <button type="button" className="btn btn-ghost" disabled={busy || !entered} onClick={back}>Delete</button>
            </div>
          </>
        )}
      </div>
      <div className="modal-footer"><button type="button" className="btn btn-ghost btn-lg" onClick={onClose} disabled={busy}>Cancel</button></div>
    </Modal>
  );
}
