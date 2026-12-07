import type { ReactNode } from 'react';

export type Tone = 'ok' | 'warn' | 'danger' | 'neutral';

/** The one status tag: stock levels, batch expiry, order state. Mono caps with a colored dot. */
export default function StatusBadge({ tone, children, title }: { tone: Tone; children: ReactNode; title?: string }) {
  return <span className={`status-badge tone-${tone}`} title={title}>{children}</span>;
}

/** Stock level for an on-hand quantity against its reorder level. */
export function stockTone(qty: number, reorder: number): Tone {
  return qty <= 0 ? 'danger' : qty <= reorder ? 'warn' : 'ok';
}
