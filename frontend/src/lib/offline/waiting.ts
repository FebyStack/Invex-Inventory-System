import type { Entry } from './db';
import type { SentList } from './unanswered';

// About the records that wait on this device: when one that fails is tried again, how the device notices that some are
// gone, and the messages that stay on the screen until somebody ticks them.

const REST_MS = 30_000;
const LONGEST_REST_MS = 60 * 60_000;
/** A record that failed alone rests, twice as long each time. */
export const restUntil = (fails: number, now = Date.now()) => now + Math.min(LONGEST_REST_MS, REST_MS * 2 ** (fails - 1));
/** The upper bound is for a clock that was set back meanwhile. */
export const isResting = ({ retry_at = 0 }: Pick<Entry, 'retry_at'>, now = Date.now()) => retry_at > now && retry_at <= now + LONGEST_REST_MS;

// Only words for a person, in the other storage of the browser. Without it the app still works.
export const read = <T>(key: string): T | null => { try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; } };
/** False: the browser did not take it. */
export const write = (key: string, value: unknown) => { try { if (value) localStorage.setItem(key, JSON.stringify(value)); else localStorage.removeItem(key); return true; } catch { return false; /* full or blocked */ } };

// ---- Messages ----

const NOTES = 'invex_notes';
const KEEP_MS = 14 * 24 * 60 * 60_000;
/** `id` is when it was added. `list`: it says whether this one is saved (unanswered.ts). */
export type Note = { id: number; owner: number; title: string; lines: string[]; text: string; saved?: boolean; list?: Pick<SentList, 'id' | 'kind' | 'site' | 'who' | 'made_at' | 'title' | 'transfer_id'> };
let notes: Note[] | null = null;
let shown: { from: Note[]; owner: number; notes: Note[] } | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
const keep = (next: Note[]) => { notes = next; write(NOTES, next.length && next); changed(); };
const all = () => (notes ??= (read<Note[]>(NOTES) ?? []).filter((n) => n.id > Date.now() - KEEP_MS));
/** The messages for `owner` (session.ts, ownerId). They name products, so nobody else sees them, also not before signing in. */
export function notesOf(owner: number) {
  const from = all();
  if (shown?.from !== from || shown.owner !== owner) shown = { from, owner, notes: from.filter((n) => n.owner === owner) };
  return shown.notes;
}
export const addNote = (note: Omit<Note, 'id'>) => keep([...all(), { id: Date.now() + Math.random(), ...note }]);
export const tickNote = (id: number) => keep(all().filter((n) => n.id !== id));
export function onNotes(listener: () => void) {
  const elsewhere = (e: StorageEvent) => { if (e.key === NOTES) { notes = null; listener(); } }; // another tab
  listeners.add(listener);
  window.addEventListener('storage', elsewhere);
  return () => { listeners.delete(listener); window.removeEventListener('storage', elsewhere); };
}

// ---- Records that are gone ----

// The browser can throw away the database with the waiting records. So there is a short second list outside of it, with
// the mark of the database it belongs to (db.ts).
const LIST = 'invex_waiting';
type List = { mark: number | null; waiting: { owner: number; label: string; time: string }[] };
let last: List | null = null;

/** What waited in a database that is another one now. */
export const gone = (before: List | null, mark: number | null) => (before?.mark && before.mark !== mark ? before.waiting : []);

/** Called with all the device holds after every change: tells when records vanished that were neither sent nor removed. */
export function compareWaiting(mark: number | null, entries: Entry[], when: (time: string) => string) {
  const lost = gone(read<List>(LIST) ?? last, mark).filter((l) => !entries.some((e) => e.record.made_at === l.time));
  last = { mark, waiting: entries.map(({ user_id, label, record }) => ({ owner: user_id, label: `${label.title}: ${label.lines.join(', ')}`.slice(0, 200), time: record.made_at })) };
  write(LIST, entries.length && last);
  for (const owner of new Set(lost.map((r) => r.owner))) {
    const lines = lost.filter((r) => r.owner === owner).map((r) => `${when(r.time)}. ${r.label}`);
    addNote({
      owner, lines, title: `${lines.length === 1 ? '1 record is' : `${lines.length} records are`} gone from this device`,
      text: 'The browser deleted what Invex kept here, and Invex may not have them. Check these on the shelf and in Records, then enter what is missing.',
    });
  }
}
