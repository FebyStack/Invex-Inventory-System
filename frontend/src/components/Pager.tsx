/** "Showing 51–100 of 306" with Previous/Next. Renders nothing when everything fits on one page. */
export default function Pager({ page, total, size, onPage }: { page: number; total: number; size: number; onPage: (p: number) => void }) {
  if (total <= size) return null;
  const from = page * size + 1;
  const to = Math.min(total, (page + 1) * size);
  return (
    <div style={{ margin: '16px 0 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
      <div style={{ color: 'var(--fg-3)', fontSize: 12 }} aria-live="polite">Showing {from}–{to} of {total}</div>
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" className="btn btn-ghost" disabled={page === 0} onClick={() => onPage(page - 1)}>Previous</button>
        <button type="button" className="btn btn-ghost" disabled={to >= total} onClick={() => onPage(page + 1)}>Next</button>
      </div>
    </div>
  );
}
