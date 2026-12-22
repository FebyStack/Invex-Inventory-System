import type { ReactNode } from 'react';
import { isLow, type Levels } from '@/lib/offline/stock';

export type Tone = 'ok' | 'warn' | 'danger' | 'neutral';

/** The one status tag: stock levels, batch expiry, order state. Mono caps with a colored dot. */
export default function StatusBadge({ tone, children, title }: { tone: Tone; children: ReactNode; title?: string }) {
  return <span className={`status-badge tone-${tone}`} title={title}>{children}</span>;
}

/** How the stock that can be used stands against the levels of its site. */
export const stockTone = (usable: number, levels: Levels): Tone => (usable <= 0 ? 'danger' : isLow(levels, usable) ? 'warn' : 'ok');
