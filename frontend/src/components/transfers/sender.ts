import { can, getUser, isShared } from '@/lib/session';
import { isSender, type Incoming } from '@/lib/transfers';

/** Somebody else has to count it. On a shared device that is known only after the name. */
export const cannotCount = (t: Pick<Incoming, 'sent_by_id'>) => !isShared() && !can('transfers.manage') && isSender(t, getUser()?.id);
export const whyNot = (t: Pick<Incoming, 'sent_by_id'>) => (t.sent_by_id === null ? 'Invex does not know who sent this. An admin has to receive it.' : 'You sent this. A colleague has to count it.');
