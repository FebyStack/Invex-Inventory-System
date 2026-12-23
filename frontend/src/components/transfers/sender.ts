import { can, getUser, isShared } from '@/lib/session';
import type { Incoming } from '@/lib/transfers';

/** One person may not send and receive: only an admin can, with a reason. Also when Invex does not know who sent it. */
export const isSender = (t: Pick<Incoming, 'sent_by_id'>, id: number | null | undefined) => t.sent_by_id === null || t.sent_by_id === id;
/** Somebody else has to count it. On a shared device that is known only after the name. */
export const cannotCount = (t: Pick<Incoming, 'sent_by_id'>) => !isShared() && !can('transfers.manage') && isSender(t, getUser()?.id);
export const whyNot = (t: Pick<Incoming, 'sent_by_id'>) => (t.sent_by_id === null ? 'Invex does not know who sent this. An admin has to receive it.' : 'You sent this. A colleague has to count it.');
