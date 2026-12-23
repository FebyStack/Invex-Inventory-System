import { read, write, type Note } from './waiting';

// In a browser on an iPhone or iPad a list is sent at once and never waits (lib/homeScreen.ts). When no answer comes,
// nobody knows whether Invex has it. Its number is kept here, also when the page is loaded again, until Invex was asked
// what became of it (sync.ts, settleLists).

/** `list`: the kind of record and the site, as the key of its draft. `who`: the person who entered their PIN, on a shared device. */
export type SentList = { id: string; owner: number; list: string; who: { id: number; name: string } | null; made_at: string; title: string; lines: string[] };

const KEY = 'invex_unanswered';
const all = () => read<SentList[]>(KEY) ?? [];
const keep = (lists: SentList[]) => write(KEY, lists.length && lists);

export const unansweredOf = (owner: number) => all().filter((l) => l.owner === owner);
export const keepList = (list: SentList) => keep([...all(), list]);
/** True for whoever is first: another tab may have asked at the same moment. */
export function forget(id: string) {
  const lists = all();
  keep(lists.filter((l) => l.id !== id));
  return lists.some((l) => l.id === id);
}

/** What to say about a list that is no longer on the screen as it was sent. */
export const outcomeNote = (sent: SentList, saved: boolean, when: string): Omit<Note, 'id'> => ({
  owner: sent.owner, lines: sent.lines, ...(saved && { saved: sent }),
  title: `${sent.who ? `The list of ${sent.who.name}` : 'Your list'} ${saved ? 'is saved' : 'was not saved'}`,
  text: `${sent.title}, ${when}. ${saved ? 'Invex did not answer in time, but it has this list. Enter only what is not in it.' : 'It did not reach Invex. Enter it again, unless you did that already.'}`,
});

/** The message that this person's list before the one on the screen is saved, when they began this one without knowing that: it may be the same. */
export const maybeSame = (notes: Note[], list: string, started: number, who?: number) =>
  notes.find((n) => n.saved && n.id > started && n.saved.list === list && n.saved.who?.id === who) ?? null;
