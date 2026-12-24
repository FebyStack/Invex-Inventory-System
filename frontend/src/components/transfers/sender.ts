import { can, getUser, isShared } from '@/lib/session';
import { isSender, isUnknown, type Incoming } from '@/lib/transfers';

/** Somebody else has to count it. On a shared device that is known only after the name. */
export const cannotCount = (t: Pick<Incoming, 'sent_by_id' | 'also_sent'>) => !isShared() && !can('transfers.manage') && isSender(t, getUser()?.id);
export const whyNot = (t: Pick<Incoming, 'sent_by_id' | 'also_sent'>) => (isUnknown(t) ? 'Invex does not know who sent this. An admin has to receive it.' : 'You had a part in sending this. A colleague has to count it.');
