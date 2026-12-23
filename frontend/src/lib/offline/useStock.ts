import { useMemo } from 'react';
import { can, getUser } from '@/lib/session';
import { applyRecords } from './stock';
import { useSync } from './sync';

/** The stock of this device's site with this person's waiting records already counted, or null when none is kept here. */
export function useStock() {
  const { snapshot, waiting } = useSync();
  const me = getUser()?.id;
  const approves = can('reviews.decide');
  return useMemo(() => snapshot && {
    ...snapshot,
    products: applyRecords(snapshot.products, waiting.filter((e) => e.user_id === me && e.record.location_id === snapshot.site.id).map((e) => e.record), approves),
  }, [snapshot, waiting, me, approves]);
}
