import { useState } from 'react';
import ActionSheet from './ActionSheet';

/** Where every daily action starts, on every page but those where a list is being made. */
export default function PlusButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="plus-button" aria-label="Move stock" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
        <span aria-hidden="true">Stock</span>
      </button>
      {open && <ActionSheet onClose={() => setOpen(false)} />}
    </>
  );
}
