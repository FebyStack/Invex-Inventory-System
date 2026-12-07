export const esc = (s: unknown) => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#039;');
// One date style app-wide: "Dec 7, 2026" and "Dec 7, 2026 · 3:04 PM".
export const fmtDate = (d?: string | number | Date | null) => d ? new Date(d).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}) : '—';
export const fmtTime = (d: string | number | Date) => new Date(d).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'});
export const fmtDateTime = (d?: string | number | Date | null) => d ? `${fmtDate(d)} · ${fmtTime(d)}` : '—';
export const timeAgo = (date?: string | number | Date | null) => {
  if (!date) return '—'; const s = Math.floor((Date.now() - new Date(date).getTime())/1000);
  if (s < 60) return 'just now'; if (s < 3600) return `${Math.floor(s/60)}m ago`; if (s < 86400) return `${Math.floor(s/3600)}h ago`; return `${Math.floor(s/86400)}d ago`;
};
