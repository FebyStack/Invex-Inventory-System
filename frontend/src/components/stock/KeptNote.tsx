import { isBack } from '@/lib/offline/drafts';

/** Over a list from before Invex was closed. `button`: what saves it. */
export default function KeptNote({ listKey, button = 'Save', children }: { listKey: string; button?: string; children?: string }) {
  return isBack(listKey) && <p className="field-hint kept-note" role="status">{children ?? `Invex was closed before this was saved. Look if it is right, then press ${button}.`}</p>;
}
