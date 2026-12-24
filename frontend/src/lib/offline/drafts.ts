import { useCallback, useState } from 'react';
import { ownerId } from '@/lib/session';
import { keepList, readLists, type KeptList } from './db';
import { touchedAt, touchList } from './leftList';
import type { Sent, SentList } from './unanswered';

// Forms being filled in: going to another page and back keeps them, and closing the app too, once there is something on the
// list. Nothing here is a record yet.
type Line = { product_id: number; quantity: string };
type List = { rows?: Line[]; expired?: Line[]; sent?: Sent };
const drafts = new Map<string, unknown>();
let owner = 0;
/** The lists from before the app was closed. `new`: no page showed it since. */
const back = new Map<string, 'new' | 'seen'>();

/** The drafts of whoever is signed in: another person's are thrown away. */
function mine(id = ownerId()) {
  if (id !== owner) { drafts.clear(); back.clear(); owner = id; }
  return drafts;
}

/** What would be lost with this form. A count without a number is nothing yet. */
export function linesOf(key: string, draft: unknown): Line[] {
  const { rows = [], expired = [] } = (draft ?? {}) as List;
  return [...(key.startsWith('count ') ? rows.filter((r) => r.quantity) : rows), ...expired];
}
/** What comes next once the rows are saved: the expired boxes that were found among them. Null: nothing. */
export const restOf = <T extends object>(draft: T) => ((draft as List).expired?.length
  ? { ...draft, reason: 'expired', note: '', rows: (draft as List).expired, expired: [], same: {}, sent: undefined } as T : null);

/** Without what Invex may hide from this device by the time it is opened again, and what it said about these numbers. */
const bare = (draft: object) => JSON.parse(JSON.stringify(draft, (key, value) => (key === 'error' ? undefined : key === 'on_hand' || key === 'pieces_left' ? null
  : key === 'lots' ? [] : key === 'lot' && value && typeof value === 'object' ? { ...value, quantity: null } : value)));
const asKept = (key: string, draft: unknown): KeptList | null => (linesOf(key, draft).length ? { owner, at: touchedAt(key) || Date.now(), draft: bare(draft as object) } : null);

// One tab keeps its lists on the device. With two, saving a list in one would leave it in the other, to be saved again: the
// second keeps its own only as long as it is open. Browsers offer locks only over https (and on localhost).
let keeps = !globalThis.navigator?.locks;
const known = keeps ? Promise.resolve() : new Promise<void>((resolve) => {
  navigator.locks.request('invex-lists', () => { keeps = true; keepAll(); resolve(); return new Promise(() => {}); }).catch(() => {});
  setTimeout(resolve, 300);
});

const due = new Set<string>();
let writing: Promise<unknown> = Promise.resolve();
/** Puts the form on the device as it is by then. When the device is full it is there as long as the app is open. */
function keep(key: string) {
  if (due.has(key)) return;
  due.add(key);
  writing = writing.then(() => {
    due.delete(key);
    const draft = drafts.get(key) as List | undefined;
    if (!keeps || !owner || ownerId() !== owner || draft?.sent === true) return; // on its way: see listChanges
    return keepList({ key, list: asKept(key, draft) });
  }).catch(() => {});
}
export const keepAll = () => { for (const key of drafts.keys()) keep(key); };
/** Everything so far is on the device. */
export const draftsKept = () => writing;
/** For a list that is saved now: what stays of it on the device (`rest`), and the list itself (`list`) for when Invex refuses it. */
export function listChanges(key?: string) {
  const draft = key && keeps ? mine().get(key) as List | undefined : undefined;
  return key && draft ? { rest: { key, list: asKept(key, restOf(draft)) }, list: { key, list: asKept(key, { ...draft, sent: undefined }) } } : null;
}
/** Before a list goes to Invex without waiting on the device: its number stays with it, so that Invex can be asked about it. */
export async function keepSent(key: string | undefined, sent: Sent) {
  if (key && keeps && mine().has(key)) await keepList({ key, list: asKept(key, { ...mine().get(key) as List, sent }) }).catch(() => {});
}

/** The app opens: the lists of this person are back. `isOver`: nobody needs this one any more. */
export async function openLists(id: number, isOver: (key: string, draft: List) => boolean) {
  await known;
  const lists = keeps ? await readLists().catch(() => []) : [];
  const all = mine(id);
  for (const [key, { owner: whose, at, draft }] of lists) {
    if (whose !== id || isOver(key, draft as List)) await keepList({ key, list: null }).catch(() => {});
    else if (!all.has(key)) { all.set(key, draft); back.set(key, 'new'); touchList(key, at); }
  }
}
/** It is from before the app was closed. */
export const isBack = (key: string) => back.has(key);
/** The same, and no page showed it yet. */
export const isNew = (key: string) => back.get(key) === 'new';

/** Every form that is being filled in, with its key. */
export const openDrafts = (id?: number) => [...mine(id)];
/** How many lists are not saved yet. */
export const unsaved = () => openDrafts().filter(([key, draft]) => linesOf(key, draft).length).length;
/** The list that was sent as `list`, when no page shows it: it leaves the screen here. */
export function answeredUnseen(list: SentList, saved: boolean) {
  const [key, draft] = openDrafts().find(([k, d]) => isNew(k) && ((d as List).sent as SentList | undefined)?.id === list.id) ?? [];
  if (key) putDraft<object>(key, () => (saved ? restOf(draft as object) ?? {} : { ...draft as object, sent: undefined }));
  return !!key;
}

function put(key: string, value: unknown) {
  mine().set(key, value);
  if (!linesOf(key, value).length) back.delete(key);
  keep(key);
}
/** They are for a site this person does not belong to any more. */
export const emptyAll = () => { for (const [key] of openDrafts()) put(key, {}); };
/** For a page that is not open yet. */
export function putDraft<T>(key: string, next: (draft?: T) => T) {
  put(key, next(mine().get(key) as T | undefined));
}

/** Like useState for a form, kept under `key`. Change to null to empty it. */
export function useDraft<T>(key: string, empty: T) {
  const [draft, setDraft] = useState<T>(() => {
    if (isNew(key)) back.set(key, 'seen');
    return (mine().get(key) as T | undefined) ?? empty;
  });
  const change = useCallback((next: null | ((draft: T) => T)) => {
    const value = next ? next((mine().get(key) as T | undefined) ?? empty) : empty;
    put(key, value);
    setDraft(value);
  }, [key, empty]);
  return [draft, change] as const;
}
