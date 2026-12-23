export const esc = (s: unknown) => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#039;');
// One date style app-wide: "Dec 7, 2026" and "Dec 7, 2026 · 3:04 PM".
export const fmtDate = (d?: string | number | Date | null) => d ? new Date(d).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}) : '—';
export const fmtTime = (d: string | number | Date) => new Date(d).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'});
export const fmtDateTime = (d?: string | number | Date | null) => d ? `${fmtDate(d)} · ${fmtTime(d)}` : '—';
/** A date without a time ("2028-03-31", as expiry dates are stored): the same day in every time zone. */
export const fmtDay = (d?: string | null) => fmtDate(d && `${d}T00:00`);
/** "3:04 PM" today, else with the date. */
export const fmtRecent = (d: number) => new Date(d).toDateString() === new Date().toDateString() ? fmtTime(d) : fmtDateTime(d);
export const timeAgo = (date?: string | number | Date | null) => {
  if (!date) return '—'; const s = Math.floor((Date.now() - new Date(date).getTime())/1000);
  if (s < 60) return 'just now'; if (s < 3600) return `${Math.floor(s/60)}m ago`; if (s < 86400) return `${Math.floor(s/3600)}h ago`; return `${Math.floor(s/86400)}d ago`;
};
/** "super_admin" → "Super admin". */
export const roleLabel = (role?: string | null) => (role ? humanize(role) : '—');
/** "ADJUST_STOCK_BATCH" / "stock_adjustments" → "Adjust stock batch" / "Stock adjustments", for filter labels. */
export const humanize = (code: string) => { const s = code.replace(/_/g, ' ').toLowerCase(); return s.charAt(0).toUpperCase() + s.slice(1); };
/** The name of a field as it stands in a sentence: "Unit price (₱)" → "Unit price", "How many inside?" → "How many inside". */
export const labelText = (label: string) => label.replace(/\s*\(.*\)\s*$/, '').replace(/[*:?]\s*$/, '').trim();
/** "Dermavex 250 mg": two strengths are two products, so the strength always stands with the name. */
export const fullName = (p: { name: string; strength?: string | null }) => (p.strength ? `${p.name} ${p.strength}` : p.name);
