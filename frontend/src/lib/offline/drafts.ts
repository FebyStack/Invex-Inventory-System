import { useCallback, useState } from 'react';
import { ownerId } from '@/lib/session';

// Forms being filled in, in memory only: going to another page and back keeps them. Nothing here is a record yet.
const drafts = new Map<string, unknown>();
let owner = 0;

/** The drafts of whoever is signed in: another person's are thrown away. */
function mine() {
  const id = ownerId();
  if (id !== owner) { drafts.clear(); owner = id; }
  return drafts;
}

/** Every form that is being filled in, with its key. */
export const openDrafts = () => [...mine()];

/** For a page that is not open yet. */
export function putDraft<T>(key: string, next: (draft?: T) => T) {
  mine().set(key, next(mine().get(key) as T | undefined));
}

/** Like useState for a form, kept under `key` while the app is open. Change to null to empty it. */
export function useDraft<T>(key: string, empty: T) {
  const [draft, setDraft] = useState<T>(() => (mine().get(key) as T | undefined) ?? empty);
  const change = useCallback((next: null | ((draft: T) => T)) => {
    const value = next ? next((mine().get(key) as T | undefined) ?? empty) : empty;
    mine().set(key, value);
    setDraft(value);
  }, [key, empty]);
  return [draft, change] as const;
}
