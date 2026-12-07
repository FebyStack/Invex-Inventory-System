/** The one export control: ghost button, download icon, "CSV" / "Excel". */
export default function ExportButton({ format, onClick, label }: { format: 'csv' | 'xlsx'; onClick: () => void; label?: string }) {
  return (
    <button type="button" className="btn btn-ghost btn-sm" onClick={onClick} aria-label={label}>
      <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></svg>
      {format === 'csv' ? 'CSV' : 'Excel'}
    </button>
  );
}
