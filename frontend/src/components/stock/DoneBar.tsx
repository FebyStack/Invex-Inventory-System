/** The last step of every stock form, always in reach of the thumb. */
export default function DoneBar({ items, busy }: { items: number; busy: boolean }) {
  return (
    <div className="done-bar">
      <span aria-live="polite">{items === 0 ? 'No items yet' : `${items} item${items === 1 ? '' : 's'}`}</span>
      <button type="submit" className="btn btn-primary btn-lg" disabled={busy}>{busy ? 'Saving…' : 'Done'}</button>
    </div>
  );
}
