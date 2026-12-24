import type { Capability } from './session';

/** The modes of the camera, as they stand at its bottom. */
const MODES: { to: string; label: string; needs: Capability }[] = [
  { to: '/scan/in', label: 'Stock in', needs: 'stock.move' }, { to: '/scan/out', label: 'Stock out', needs: 'stock.move' }, { to: '/scan/count', label: 'Count', needs: 'stock.count' },
  { to: '/scan/send', label: 'Send', needs: 'transfers.move' }, { to: '/scan/receive', label: 'Receive', needs: 'transfers.move' },
];
export const modesFor = (can: (capability: Capability) => boolean) => MODES.filter((m) => can(m.needs));

/** Another page would lose this list: somebody has to say so first. `items`: how many are on it. */
export const asksFirst = (items: number, from: string, to: string) => items > 0 && from !== to;
