import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

type Kind = 'success' | 'error';
type Item = { id: number; text: string; kind: Kind };

let push: ((t: Item) => void) | null = null;
let early: Item[] = []; // said while the app opens
let seq = 0;

/** Brief confirmation after a save or delete, e.g. toast('Product added'). Needs <Toaster /> mounted (AppLayout). */
export function toast(text: string, kind: Kind = 'success') {
  const item = { id: ++seq, text, kind };
  if (push) push(item); else early.push(item);
}

export function Toaster() {
  const [items, setItems] = useState<Item[]>([]);
  const dismiss = (id: number) => setItems((l) => l.filter((x) => x.id !== id));

  useEffect(() => {
    push = (t) => {
      setItems((l) => [...l.filter((x) => x.text !== t.text).slice(-2), t]); // at most three on screen, each once
      setTimeout(() => dismiss(t.id), Math.max(4000, t.text.length * 60)); // a long one takes longer to read
    };
    early.forEach(push);
    early = [];
    return () => { push = null; };
  }, []);

  // Portal to <body>: stays above modals and outside the layout that goes `inert` behind the no-location dialog.
  return createPortal(
    <div className="toast-region" role="status" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`}>
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            {t.kind === 'success' ? <polyline points="20 6 9 17 4 12" /> : <><circle cx="12" cy="12" r="9" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" /></>}
          </svg>
          <span>{t.text}</span>
          <button type="button" className="toast-close" aria-label="Dismiss" onClick={() => dismiss(t.id)}>×</button>
        </div>
      ))}
    </div>,
    document.body,
  );
}
