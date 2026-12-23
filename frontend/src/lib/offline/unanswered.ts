import { isLeaving } from '@/lib/session';
import { read, write, type Note } from './waiting';

// In a browser on an iPhone or iPad a list is sent at once and never waits (lib/homeScreen.ts). When no answer comes,
// nobody knows whether Invex has it. So its number is kept here from before it is sent until somebody was told what
// became of it: whatever happens to the page meanwhile, Invex is asked (sync.ts, settleLists) and it is said once.

/** `who`: the person who entered their PIN, on a shared device. `transfer_id`: the transfer that was counted. */
export type SentList = { id: string; owner: number; kind: string; site: number; who: { id: number; name: string } | null; made_at: string; title: string; lines: string[]; transfer_id?: number };
/** On a list on the screen that was given to Invex. True: it is on its way. Else no answer came, and `data` is what was sent, whatever is on the list now. */
export type Sent = true | (SentList & { data: string });

const KEY = 'invex_unanswered';
let unkept: SentList[] = []; // the browser did not take these: known as long as Invex is open
const kept = () => read<SentList[]>(KEY) ?? [];
const all = () => [...kept(), ...unkept];

export const unansweredOf = (owner: number) => all().filter((l) => l.owner === owner);
export const isKept = (id: string) => all().some((l) => l.id === id);
export const keepList = (list: SentList) => { if (!write(KEY, [...kept(), list])) unkept.push(list); };
/** Somebody was told. Not when the app is about to start again: nobody sees what is on the screen then. */
export function forget(id: string) {
  if (isLeaving() || !isKept(id)) return;
  const rest = kept().filter((l) => l.id !== id);
  write(KEY, rest.length && rest);
  unkept = unkept.filter((l) => l.id !== id);
}

/** What to say about a list that is no longer on the screen as it was sent. `here`: they can still enter something for its site. */
export function outcomeNote({ owner, title, lines, ...list }: SentList, { status, message }: { status: string; message?: string }, when: string, here: boolean): Omit<Note, 'id'> {
  const saved = status !== 'refused';
  const next = !here ? 'It was for another site, so ask an admin to record what is missing.' : list.transfer_id && saved ? 'If something was counted wrong, tell an admin.' : saved ? 'Enter only what is not in it.' : 'Enter it again, unless you did that already.';
  return {
    owner, lines, saved, list: { id: list.id, kind: list.kind, site: list.site, who: list.who, made_at: list.made_at, title, transfer_id: list.transfer_id },
    title: `${list.who ? `The list of ${list.who.name}` : 'Your list'} ${saved ? 'is saved' : 'was not saved'}`,
    text: `${title}, ${when}. ${saved ? 'Invex has this list.' : message ? `Invex did not take it: ${message}` : 'Invex does not have it.'} ${next}`,
  };
}

/** The unread message that a list of this person, of this kind and for this site, is saved: the one on the screen may be the same. A count only of the same transfer. */
export const maybeSame = (notes: Note[], kind: string, site: number, who?: number, transfer_id?: number) =>
  notes.find(({ saved, list }) => saved && list?.kind === kind && list.site === site && list.who?.id === who && list.transfer_id === transfer_id) ?? null;
