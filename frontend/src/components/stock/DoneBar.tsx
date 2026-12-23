/** The last step of every stock form, always in reach of the thumb. `said`: how far it is, when that is not a number of items. */
export default function DoneBar({ items = 0, said = items === 0 ? 'No items yet' : `${items} item${items === 1 ? '' : 's'}`, button = 'Done', busy }: { items?: number; said?: string; button?: string; busy: boolean }) {
  return (
    <div className="done-bar">
      <span aria-live="polite">{said}</span>
      <button type="submit" className="btn btn-primary btn-lg" disabled={busy}>{busy ? 'Saving…' : button}</button>
    </div>
  );
}
