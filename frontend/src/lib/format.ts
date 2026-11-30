export const esc = (s: unknown) => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#039;');
export const fmtDate = (d?: string | number | Date | null) => d ? new Date(d).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'}) : '—';
export const fmtDateTime = (d?: string | number | Date | null) => d ? new Date(d).toLocaleString() : '—';
export const timeAgo = (date?: string | number | Date | null) => {
  if (!date) return '—'; const s = Math.floor((Date.now() - new Date(date).getTime())/1000);
  if (s < 60) return 'just now'; if (s < 3600) return `${Math.floor(s/60)}m ago`; if (s < 86400) return `${Math.floor(s/3600)}h ago`; return `${Math.floor(s/86400)}d ago`;
};
