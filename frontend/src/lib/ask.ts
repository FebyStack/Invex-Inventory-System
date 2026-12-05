import { apiJson, ApiError } from './api';
import { getUser } from './session';

export type AskSource = { tool: string; label: string; private: boolean; params: Record<string, unknown>; link: string | null };
export type AskChoice = { label: string; tool: string; params: Record<string, unknown> };
export type AskResult = {
  answer: string;
  source: AskSource | null;
  columns: { key: string; label: string }[];
  rows: Record<string, unknown>[];
  truncated: boolean;
  outcome: 'answered' | 'no_rows' | 'navigate' | 'cant_answer' | 'forbidden_location' | 'unknown_location'
    | 'which_location' | 'product_not_found' | 'which_product' | 'needs_migration' | 'clarify';
  via: 'rule' | 'checked' | 'choice' | 'unchecked' | 'memory' | 'sql' | 'help' | null;
  aiWritten: boolean;
  /** Super admins only, on AI-written query answers. */
  sql?: string;
  /** Only on `clarify`. */
  choices?: AskChoice[];
  lang: 'ceb' | 'en';
  remembered: boolean;
};
/** `chosen`: index of the clarify choice already sent from this exchange. */
export type Exchange = { question: string; result?: AskResult; error?: string; chosen?: number };
/** Sent with a clarify choice (`choice`) or after "Not this" (`retry`, with the pick it `rejected`); both go with an empty history. */
export type AskExtra = {
  choice?: { tool: string; params: Record<string, unknown> };
  retry?: boolean;
  rejected?: { tool: string; params: Record<string, unknown> };
};

export const getAskInfo = () =>
  apiJson<{ data: { ai_configured: boolean; recent: string[] } }>('/ask').then((r) => r.data);

/** Asks the server. Of `history` (the thread so far) the last three answered exchanges go along, as query and parameters. */
export const askQuestion = (question: string, history: Exchange[], extra: AskExtra = {}) =>
  apiJson<{ data: AskResult }>('/ask', {
    method: 'POST',
    body: JSON.stringify({
      question,
      history: history
        .flatMap((x) => (x.result ? [{ question: x.question, tool: x.result.source?.tool ?? null, params: x.result.source?.params ?? {} }] : []))
        .slice(-3),
      ...extra,
    }),
  }).then((r) => r.data);

// The conversation outlives the overlay (closed or unmounted) but is temporary. It is persisted in localStorage
// per signed-in user so refresh keeps it, and cleared on logout/user switch so no leftovers leak to next account.
type AskState = { exchanges: Exchange[]; asking: boolean; threadStart: number };
const STORAGE_PREFIX = 'invex_ask_thread_';
const storageKey = (id: unknown) => `${STORAGE_PREFIX}${id ?? 'anon'}`;

function loadExchanges(id: unknown): Exchange[] {
  try {
    const raw = localStorage.getItem(storageKey(id));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => x && typeof x.question === 'string') : [];
  } catch {
    return [];
  }
}

function persistExchanges(id: unknown, exchanges: Exchange[]) {
  try {
    localStorage.setItem(storageKey(id), JSON.stringify(exchanges.slice(-50)));
  } catch {
    /* ignore quota/private mode */
  }
}

export function clearAskStorage(id?: unknown) {
  try {
    if (id !== undefined && id !== null) localStorage.removeItem(storageKey(id));
    // also clear any leftover ask-thread keys (prevents cross-account leftovers)
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith(STORAGE_PREFIX)) localStorage.removeItem(k);
    }
  } catch {
    /* ignore */
  }
}

export function clearAskSession() {
  clearAskStorage(owner);
  owner = undefined;
  state = { exchanges: [], asking: false, threadStart: 0 };
  listeners.forEach((l) => l());
}

let owner = getUser()?.id;
let state: AskState = { exchanges: loadExchanges(owner), asking: false, threadStart: loadExchanges(owner).length };
const listeners = new Set<() => void>();
const set = (next: Partial<AskState>) => {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
};

export const askStore = {
  get: () => state,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};

/** Called on each opening of the overlay: a new thread starts after the exchanges so far. */
export function startThread() {
  const id = getUser()?.id;
  if (id !== owner) {
    clearAskStorage(owner);
    owner = id;
    const exchanges = loadExchanges(id);
    set({ exchanges, asking: false, threadStart: exchanges.length });
  } else {
    set({ threadStart: state.exchanges.length });
  }
}

/** One question at a time: resolves to the finished exchange, or undefined when another is still running. */
export async function send(question: string, history: Exchange[], extra?: AskExtra): Promise<Exchange | undefined> {
  if (state.asking) return undefined;
  const askedBy = owner;
  const entry: Exchange = { question };
  const next = [...state.exchanges, entry];
  set({ exchanges: next, asking: true });
  persistExchanges(askedBy, next);
  let done: Exchange;
  try {
    done = { question, result: await askQuestion(question, history, extra) };
  } catch (e) {
    done = { question, error: e instanceof ApiError ? e.message : 'Could not reach the server. Try again.' };
  }
  if (owner !== askedBy) return undefined;
  const finished = state.exchanges.map((x) => (x === entry ? done : x));
  set({ exchanges: finished, asking: false });
  persistExchanges(askedBy, finished);
  return done;
}

/** Sends clarify choice `i` of exchange `from` as the next exchange; the choice buttons stay disabled unless it failed. */
export async function choose(from: Exchange, i: number) {
  const choice = from.result?.choices?.[i];
  if (!choice || state.asking || from.chosen !== undefined) return;
  const marked = { ...from, chosen: i };
  const markedList = state.exchanges.map((x) => (x === from ? marked : x));
  set({ exchanges: markedList });
  persistExchanges(owner, markedList);
  const done = await send(from.question, [], { choice: { tool: choice.tool, params: choice.params } });
  if (done?.error) {
    const reverted = state.exchanges.map((x) => (x === marked ? from : x));
    set({ exchanges: reverted });
    persistExchanges(owner, reverted);
  }
}


if (typeof window !== 'undefined') {
  window.addEventListener('invex:session-cleared', () => {
    clearAskSession();
  });
}
