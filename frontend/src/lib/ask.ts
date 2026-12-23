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

// The conversation outlives the overlay (closed or unmounted) but not the page: answers hold prices and other sites'
// stock, which are never kept on a device.
type AskState = { exchanges: Exchange[]; asking: boolean; threadStart: number };

function clearAskSession() {
  owner = undefined;
  state = { exchanges: [], asking: false, threadStart: 0 };
  listeners.forEach((l) => l());
}

// Conversations kept by earlier versions.
try { Object.keys(localStorage).filter((k) => k.startsWith('invex_ask_thread_') || k === 'invex.adjustments.lastLocation').forEach((k) => localStorage.removeItem(k)); } catch { /* storage blocked */ }

let owner: number | undefined; // set by startThread: nobody is signed in yet when this file loads
let state: AskState = { exchanges: [], asking: false, threadStart: 0 };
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
    owner = id;
    set({ exchanges: [], asking: false, threadStart: 0 });
  } else {
    set({ threadStart: state.exchanges.length });
  }
}

/** One question at a time: resolves to the finished exchange, or undefined when another is still running. */
export async function send(question: string, history: Exchange[], extra?: AskExtra): Promise<Exchange | undefined> {
  if (state.asking) return undefined;
  const askedBy = owner;
  const entry: Exchange = { question };
  set({ exchanges: [...state.exchanges, entry], asking: true });
  let done: Exchange;
  try {
    done = { question, result: await askQuestion(question, history, extra) };
  } catch (e) {
    done = { question, error: e instanceof ApiError ? e.message : 'Could not reach the server. Try again.' };
  }
  if (owner !== askedBy) return undefined;
  set({ exchanges: state.exchanges.map((x) => (x === entry ? done : x)), asking: false });
  return done;
}

/** Sends clarify choice `i` of exchange `from` as the next exchange; the choice buttons stay disabled unless it failed. */
export async function choose(from: Exchange, i: number) {
  const choice = from.result?.choices?.[i];
  if (!choice || state.asking || from.chosen !== undefined) return;
  const marked = { ...from, chosen: i };
  set({ exchanges: state.exchanges.map((x) => (x === from ? marked : x)) });
  const done = await send(from.question, [], { choice: { tool: choice.tool, params: choice.params } });
  if (done?.error) set({ exchanges: state.exchanges.map((x) => (x === marked ? from : x)) });
}

window.addEventListener('invex:session-cleared', clearAskSession);
