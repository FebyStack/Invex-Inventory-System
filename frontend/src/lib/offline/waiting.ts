import type { Entry } from './db';

// About the records that wait on this device: when one that fails is tried again, how the device notices that some are
// gone, and the messages that stay on the screen until somebody ticks them.

const REST_MS = 30_000;
const LONGEST_REST_MS = 60 * 60_000;
/** A record that failed alone rests, twice as long each time. */
export const restUntil = (fails: number, now = Date.now()) => now + Math.min(LONGEST_REST_MS, REST_MS * 2 ** (fails - 1));
/** The upper bound is for a clock that was set back meanwhile. */
export const isResting = ({ retry_at = 0 }: Pick<Entry, 'retry_at'>, now = Date.now()) => retry_at > now && retry_at <= now + LONGEST_REST_MS;

// Only words for a person, in the other storage of the browser. Without it the app still works.
const read = <T>(key: string): T | null => { try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; } };
const write = (key: string, value: unknown) => { try { if (value) localStorage.setItem(key, JSON.stringify(value)); else localStorage.removeItem(key); } catch { /* full or blocked */ } };

// ---- Messages ----

const NOTES = 'invex_notes';
export type Note = { id: number; title: string; lines: string[]; text: string };
let notes: Note[] | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
const keep = (next: Note[]) => { notes = next; write(NOTES, next.length && next); changed(); };
export const getNotes = () => (notes ??= read<Note[]>(NOTES) ?? []);
export const addNote = (note: Omit<Note, 'id'>) => keep([...getNotes(), { id: Date.now() + Math.random(), ...note }]);
export const tickNote = (id: number) => keep(getNotes().filter((n) => n.id !== id));
export const clearNotes = () => keep([]);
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
type List = { mark: number | null; waiting: { label: string; time: string }[] };
let last: List | null = null;

/** What waited in a database that is another one now. */
export const gone = (before: List | null, mark: number | null) => (before?.mark && before.mark !== mark ? before.waiting : []);

/** Called with all the device holds after every change: tells when records vanished that were neither sent nor removed. */
export function compareWaiting(mark: number | null, entries: Entry[], when: (time: string) => string) {
  const lost = gone(read<List>(LIST) ?? last, mark).filter((l) => !entries.some((e) => e.record.made_at === l.time));
  last = { mark, waiting: entries.map(({ label, record }) => ({ label: `${label.title}: ${label.lines.join(', ')}`.slice(0, 200), time: record.made_at })) };
  write(LIST, entries.length && last);
  if (!lost.length) return;
  addNote({
    title: `${lost.length === 1 ? '1 record is' : `${lost.length} records are`} gone from this device`,
    lines: lost.map((r) => `${when(r.time)}. ${r.label}`),
    text: 'The browser deleted what Invex kept here, and Invex may not have them. Check these on the shelf and in Records, then enter what is missing.',
  });
}
