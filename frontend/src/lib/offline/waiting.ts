import type { SentList } from './unanswered';

// The messages about records of this device that stay on the screen until somebody ticks them.

// Only words for a person, in the other storage of the browser. Without it the app still works.
export const read = <T>(key: string): T | null => { try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; } };
/** False: the browser did not take it. */
export const write = (key: string, value: unknown) => { try { if (value) localStorage.setItem(key, JSON.stringify(value)); else localStorage.removeItem(key); return true; } catch { return false; /* full or blocked */ } };

const NOTES = 'invex_notes';
const KEEP_MS = 14 * 24 * 60 * 60_000;
/** `id` is when it was added. `list`: it says whether this one is saved (unanswered.ts). */
export type Note = { id: number; owner: number; title: string; lines: string[]; text: string; saved?: boolean; list?: Pick<SentList, 'id' | 'kind' | 'site' | 'who' | 'made_at'> };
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
