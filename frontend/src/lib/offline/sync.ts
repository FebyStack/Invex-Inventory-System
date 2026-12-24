import { useSyncExternalStore } from 'react';
import { toast } from '@/components/Toast';
import { ApiError, apiFetch, apiJson, friendlyError, lastSyncAt, newSubmitKey, refreshSession, refusal, REVIEWS_EVENT } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { needsHomeScreen } from '@/lib/homeScreen';
import { isOnline } from '@/lib/online';
import { sealPin, type Pin } from '@/lib/pin';
import { dropPush, renewPush } from '@/lib/push';
import { notSaved, undoneText, type CountAfter, type SavedLater } from '@/lib/records';
import { can, canAtSite, getToken, getUser, isLeaving, isShared, LEAVING_EVENT, needsLocation, ownerId, setSession, signOutAllTabs, type InvexUser } from '@/lib/session';
import {
  addEntry, clearDevice, keepSnapshot, keepSynced, keepUser, lockDevice, readDevice, readMark, removeUnsent, settle, StorageError, takeBatch,
  type Entry, type Kept, type OfflineRecord, type OpenTransfer, type Pieces, type Snapshot,
} from './db';
import { remember, type Twice } from './entered';
import { fetchPhotos } from './photos';
import { applyRecords } from './stock';
import { answeredUnseen, emptyAll, isNew, keepAll, keepSent, linesOf, listChanges, openDrafts, openLists, putDraft } from './drafts';
import { aboutOf, forget, isKept, keepList, maybeSame, outcomeNote, unansweredOf, wordsOf, type Sent, type SentList } from './unanswered';
import { addNote, compareWaiting, isResting, notesOf, restUntil, type Note } from './waiting';

// Every daily action is a record: kept on the device first (db.ts), then sent from here, online or not. A record leaves
// the device only after the server's answer for it arrived. Whatever happens in between, it is sent again: the server
// saves each id once.

const BATCH = 20;
const EVERY_MS = 30_000;
/** How long someone waits at the screen for the server before "Saved on this device". */
const LIVE_MS = 8_000;
const SEND_MS = 30_000;
/** Opening the app waits this long for the server before it uses what is on the device. */
const OPEN_MS = 4_000;
/** Offline use stops this long after the last contact with the server. */
const OFFLINE_LIMIT_MS = 7 * 24 * 60 * 60 * 1000;

type SyncState = {
  /** `unreachable`: no connection and nobody is signed in here. `locked`: too long without contact. */
  phase: 'opening' | 'ready' | 'unreachable' | 'locked';
  waiting: Entry[];
  snapshot: Snapshot | null;
  siteId: number | null;
  syncedAt: number | null;
  syncing: boolean;
  /** Why the last sync could not finish although there is a connection. */
  error: string;
  /** Why the app cannot read what this device keeps, so nobody can say what waits. */
  blocked: string;
  /** For the sign-in page: why this device is signed out. */
  notice: string;
  /** What became of the records sent since the app was opened, by id. */
  sent: Record<string, Result | undefined>;
};
/** Also after a reload, until somebody signs in: it can say that records are missing. */
const NOTICE = 'invex_notice';
const oldNotice = () => { try { return localStorage.getItem(NOTICE) ?? ''; } catch { return ''; } };
const setNotice = (notice: string) => {
  try { if (notice) localStorage.setItem(NOTICE, notice); else localStorage.removeItem(NOTICE); } catch { /* storage blocked: until the reload */ }
  set({ notice });
};
let state: SyncState = { phase: 'opening', waiting: [], snapshot: null, siteId: null, syncedAt: null, syncing: false, error: '', blocked: '', notice: oldNotice(), sent: {} };
let lastContact: number | null = null;
let endedUserId: number | null = null;
let mark: number | null = null;
const listeners = new Set<() => void>();
const set = (next: Partial<SyncState>) => { state = { ...state, ...next }; listeners.forEach((l) => l()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const getSync = () => state;
export const useSync = () => useSyncExternalStore(subscribe, getSync);

/** "1 record", "3 waiting records". */
export const count = (n: number, noun = 'record') => `${n} ${noun}${n === 1 ? '' : 's'}`;

const tabs = new BroadcastChannel('invex_offline');
tabs.onmessage = () => { void readAgain(); };

const storageTrouble = (e: unknown) => (e instanceof StorageError && e.updated ? 'Invex was updated. Close it and open it again.'
  : 'This device does not let Invex save on it. Free some space, or leave private browsing, then try again.');

/** Shows what is on the device now. Null when the device does not let the app read it. */
async function readAgain(): Promise<Kept | null> {
  let kept = await readDevice().catch((e) => { set({ blocked: storageTrouble(e) }); return null; });
  if (kept) {
    compareWaiting(kept.mark, kept.entries, fmtDateTime);
    const me = getUser();
    if (mark && mark !== kept.mark && me) { // the browser threw it away while Invex is open: what is known here goes back
      await keepUser(me).then(() => state.snapshot && keepSnapshot(state.snapshot)).catch(() => {});
      kept = await readDevice().catch(() => kept!);
    }
    ({ lastContact, endedUserId, mark } = kept);
    set({ waiting: kept.entries, snapshot: kept.snapshot, siteId: kept.siteId, syncedAt: kept.syncedAt, blocked: '' });
  }
  return kept;
}
/** After every change: this tab and the others show it. */
export async function deviceChanged() {
  tabs.postMessage('changed');
  await readAgain();
}

// One sender at a time across tabs. Browsers offer locks only over https (and on localhost); elsewhere it is one per tab.
let turn: Promise<unknown> = Promise.resolve();
const inTurn = <T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
  if (navigator.locks) return navigator.locks.request('invex-sync', signal ? { signal } : {}, () => work()) as Promise<T>;
  const mine = turn.then(work, work);
  turn = mine;
  return mine;
};

// ---- Sending ----

type Lots = { lot: string | null; expiry: string | null; quantity: number }[];
/** What the server saved, in the order it was sent. `short` is the part Invex did not have. */
export type SavedItem = {
  product_id: number; name: string; quantity: number; /** Null: to be counted first. */ short: Pieces; on_hand: Pieces; /** In place of `short`. */ too_many?: boolean; lots: Lots;
  /** Only of a received transfer, and only now that it was counted. `extra` is not in the stock. */
  sent?: number; received?: number; missing?: number; extra?: number;
};
/** What POST /records/:kind/:id/undo needs. */
export type Undo = { kind: string; id: string | number };
type Result =
  | { id: string; status: 'saved' | 'review'; record: { id: string | number; items: SavedItem[]; undo: Undo | null }; reviews: string[]; left_out?: { item: number }[]; /** Products that are back because pieces of them came. */ back?: string[] }
  | { id: string; status: 'held'; code?: string; message: string }
  | Refused;
export type Refused = { id: string; status: 'refused'; code: string; message: string; item?: number; /** TRANSFER_ON_WAY */ transfers?: Pick<OpenTransfer, 'id' | 'from' | 'sent_at'>[]; /** MAYBE_TWICE */ twice?: Twice[] };
export type Saved = Result | { id: string; status: 'waiting' };

/** Someone at the screen waiting for the answer to one record. `claim` is true once: whoever gets it says the outcome. */
type Live = { seq: number; signal: AbortSignal; isOpen: () => boolean; claim: () => boolean; tell: (saved: Saved) => void; /** Its list, for when it is refused. */ list?: Parameters<typeof settle>[3] };

async function post(path: string, body: object, signal = AbortSignal.timeout(SEND_MS)): Promise<{ results: Result[] }> {
  const data = await apiJson(path, { method: 'POST', body: JSON.stringify({ device_time: new Date().toISOString(), ...body }), signal });
  if (!Array.isArray(data?.results)) throw new ApiError(friendlyError(502), 502); // half an answer: it may be saved
  return data;
}

/** After records failed: throws when the server itself is the trouble, so that nothing else is tried now. */
async function orStop(e: unknown) {
  if (!(e instanceof ApiError) || [0, 401, 403, 429].includes(e.status)) throw e;
  await apiJson('/health', { signal: AbortSignal.timeout(SEND_MS) }).catch(() => { throw e; });
}
/** This one failed alone. It stays, and does not hold up the ones behind it. */
const rest = ({ seq, fails = 0 }: Entry, message: string) => ({ seq, message, fails: fails + 1, retry_at: restUntil(fails + 1) });

/** Gives records to an admin to look at. They leave the device once the server has them. */
async function handOver(entries: Entry[], whose: { from_user_id: number } | { from_device_id: number } | { more: boolean }) {
  const { results } = await post('/sync/handover', { ...whose, records: entries.map((e) => e.record) });
  const kept = entries.filter((e) => results.some((r: Result) => r.id === e.record.id && r.status !== 'refused'));
  await settle(kept.map((e) => e.seq));
  await deviceChanged();
  if (kept.length < entries.length) throw new ApiError('Invex could not take over every record. They stay on this device.', 400);
}

/** Hands over everything `which` picks. `whose` also hears whether some are left behind this batch. */
async function handOverAll(which: (e: Entry) => boolean, whose: (from: number, more: boolean) => Parameters<typeof handOver>[1], told?: (n: number) => void) {
  let limit = BATCH;
  for (;;) {
    const all = (await readDevice()).entries.filter(which);
    const due = all.filter((e) => !isResting(e));
    if (!due.length) return;
    const from = due[0].user_id;
    const batch = due.filter((e) => e.user_id === from).slice(0, limit);
    try {
      await handOver(batch, whose(from, all.length > batch.length));
      told?.(batch.length);
    } catch (e) {
      await orStop(e);
      if (batch.length > 1) { limit = 1; continue; }
      await settle([], [rest(batch[0], (e as Error).message)]);
      limit = BATCH;
    }
  }
}

/** Records another person left on this device, never sent under the name of whoever is signed in now. */
const handOverOthers = () => handOverAll((e) => e.user_id !== ownerId(), (from) => (from < 0 ? { from_device_id: -from } : { from_user_id: from }),
  (n) => toast(`${count(n)} left here by someone else ${n === 1 ? 'was' : 'were'} sent to an admin`));

let heldBack: number[] = [];
/** While somebody is asked whether to delete these, nothing sends them. */
export const holdBack = (entries: Entry[]) => { heldBack = entries.map((e) => e.seq); };

/** Sends everything `userId` has waiting, in order. Throws when it had to stop. */
async function drain(userId: number, live?: Live) {
  const asked = new Set<number>();
  let limit = BATCH;
  for (;;) {
    const batch = await takeBatch(userId, limit, new Set([...asked, ...heldBack]), live?.seq);
    if (!batch.length) return;
    const isLive = (e: Entry) => e.seq === live?.seq && live.isOpen();
    let results: Result[];
    try {
      ({ results } = await post('/sync', {
        waiting: Math.max(0, state.waiting.length - batch.length),
        // One that was taken back is live too: when Invex cannot use it, it is refused and not kept for an admin.
        records: batch.map((e) => ({ ...e.record, live: isLive(e) || (!!e.undo && !e.fails) })),
      }, live?.isOpen() ? live.signal : undefined));
    } catch (e) {
      // They count as sent from now on, whatever the answer was: a browser sends a request again by itself when the
      // connection breaks, so an error can be the answer to the second one while the first was saved.
      await deviceChanged();
      await orStop(e);
      if (batch.length > 1) { limit = 1; continue; } // one of them may be the trouble: ask one at a time
      await settle([], [rest(batch[0], (e as Error).message)]);
      await deviceChanged();
      limit = BATCH;
      continue;
    }

    const done: number[] = [];
    const applied: OfflineRecord[] = [];
    const known: Entry[] = []; // in Invex now, or with an admin
    const notes: Parameters<typeof settle>[1] = [];
    const sent: SyncState['sent'] = {};
    const takenBack: [Entry, Result][] = [];
    const missing: string[] = []; // items an admin looks at first
    let answer: Saved | null = null;
    for (const entry of batch) {
      asked.add(entry.seq);
      const { id } = entry.record;
      const result = results.find((r) => r.id === id);
      const mine = !!result && !entry.undo && isLive(entry) && live!.claim();
      if (!result || (!mine && result.status === 'refused' && result.code === 'TRY_LATER')) {
        notes.push(rest(entry, result?.message ?? 'Invex gave no answer for this record.'));
        continue;
      }
      if (entry.undo) { takenBack.push([entry, result]); continue; }
      // Refused, but nobody is looking any more: it stays and is sent as a record made earlier.
      if (result.status === 'refused' && !mine && result.code !== 'ALREADY_SAVED') { notes.push({ seq: entry.seq, message: null }); continue; }
      done.push(entry.seq);
      if (result.status !== 'refused') known.push(entry);
      if (result.status === 'saved' || result.status === 'review') {
        const { data } = entry.record;
        const out = result.left_out?.map((l) => l.item); // an admin looks at these first, so they did not move
        applied.push(out ? { ...entry.record, data: { ...data, items: data.items.filter((_: unknown, i: number) => !out.includes(i)) } } : entry.record);
      }
      if (mine) answer = result;
      else {
        sent[id] = result;
        missing.push(...notSaved(result, entry.label.lines).map((line) => `${entry.label.title}: ${line}`));
      }
    }
    // The stock kept here follows at once: the numbers must not jump back until the new ones arrive.
    const approves = can('reviews.decide');
    const back = (answer as Saved | null)?.status === 'refused' ? live!.list : undefined;
    try {
      await settle(done, notes, (stock) => ({ ...remember(applyRecords(stock, applied.filter((r) => r.location_id === stock.site.id), approves), known), etag: null }), back)
        .catch(() => settle(done, notes, undefined, back)); // full: taking records off still works
    } catch (e) {
      // It is still on the device and is sent again, so that is what the person must hear.
      if (answer) live!.tell({ status: 'waiting', id: answer.id });
      throw e;
    }
    set({ sent: { ...state.sent, ...sent } });
    await deviceChanged();
    if (answer) live!.tell(answer);
    const toCheck = Object.values(sent).filter((r) => r?.status === 'review' || r?.status === 'held').length;
    if (toCheck) toast(`${count(toCheck)} sent. An admin will check ${toCheck === 1 ? 'it' : 'them'}.`);
    // Stays until it was read: the rest of these lists is saved, so nobody would notice.
    if (missing.length) addNote({
      owner: userId, title: `${missing.length === 1 ? '1 item is' : `${missing.length} items are`} not saved yet`, lines: missing,
      text: `An admin looks at ${missing.length === 1 ? 'it' : 'them'} first. Do not enter ${missing.length === 1 ? 'it' : 'them'} again.`,
    });

    for (const [entry, result] of takenBack) {
      try {
        const text = await undoSent(entry, result);
        await settle([entry.seq]);
        addNote({ owner: entry.user_id, title: entry.label.title, lines: entry.label.lines, text });
      } catch (e) {
        await orStop(e);
        await settle([], [rest(entry, (e as Error).message)]);
      }
      await deviceChanged();
    }
  }
}

/** Taken back while Invex may have had it already, and now Invex answered for it. Gives what became of it, in words. */
async function undoSent({ record }: Entry, result: Result): Promise<Note['text']> {
  if (result.status === 'refused' && result.code !== 'ALREADY_SAVED') return 'It was not in Invex and is removed from this device.';
  if (result.status === 'held') return 'Invex could not use this record as it is. An admin will look at it: ask them to refuse it.';
  if (!('record' in result) || !result.record.undo) return 'It is in Invex and was not undone. Look for it in Records.';
  if (record.who) return 'It is in Invex and was not undone yet. Open Records and undo it there with your PIN.';
  try {
    return `It is undone in Invex. ${undoneText(await undoRecord(result.record.undo, {}))}`;
  } catch (e) {
    if (!(e instanceof ApiError) || !e.code || ![400, 403, 404, 409].includes(e.status)) throw e;
    return `It is in Invex and was not undone. ${e.message}`;
  }
}

/** The stock of the site this device works for. Null when it is already here. */
async function fetchStock(siteId: number, etag: string | null): Promise<Snapshot | null> {
  const res = await apiFetch(`/sync/snapshot?location_id=${siteId}&waiting=${state.waiting.length}`, {
    headers: etag ? { 'If-None-Match': etag } : {}, signal: AbortSignal.timeout(SEND_MS),
  });
  if (res.status === 304) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.site) throw new ApiError(data?.message || friendlyError(res.status), res.status, data?.code, data);
  const { site, products, restock_orders, labels, transfers, counts, sites, recent, people, pin_key } = data;
  return { site, products, restock_orders, labels, transfers, counts, sites, recent, people, pin_key, etag: res.headers.get('ETag') };
}

async function keepStock(snapshot: Snapshot) {
  // Storage full: the numbers are still shown, until the app is closed.
  await keepSnapshot(snapshot).then(deviceChanged, () => set({ snapshot, siteId: snapshot.site.id }));
}

async function markSynced() {
  lastContact = Date.now();
  await keepSynced(lastContact).catch(() => {});
  tabs.postMessage('changed');
  set({ error: '', syncedAt: lastContact });
}

async function run(live?: Live) {
  const me = getUser();
  if (!me) return;
  set({ syncing: true });
  try {
    if ((await readMark().catch(() => null) ?? null) !== mark) await readAgain(); // the browser can throw the storage away at any time
    // Only once the server is known to answer: a record that was sent without an answer can no longer be taken back.
    if (!isOnline() || !getToken()) await apiFetch('/health', { signal: live?.signal ?? AbortSignal.timeout(SEND_MS) });
    let trouble: unknown;
    if (!sending) await settleLists().catch((e) => { trouble = e; });
    if (!live) await handOverOthers().catch((e) => { trouble = e; });
    await drain(ownerId(me), live);
    const siteId = can('sites.all') ? state.siteId : me.location_id;
    if (siteId) {
      const fresh = await fetchStock(siteId, state.snapshot?.site.id === siteId ? state.snapshot.etag : null);
      if (fresh) await keepStock(fresh);
    }
    // Refused, for example because too much of others waits already: this device was in contact all the same.
    if (!trouble || (trouble instanceof ApiError && trouble.status)) await markSynced();
    if (trouble) throw trouble;
    void fetchPhotos();
  } catch (e) {
    // Moved to another site while this device was away: the new site comes with a new sign-in token (refreshSession
    // starts the app again when the site changed).
    if (e instanceof ApiError && /^(LOCATION_FORBIDDEN|NO_LOCATION_ASSIGNMENT)$/.test(e.code ?? '')) await refreshSession();
    // Asked too often: nothing was read or saved, and it goes on by itself as soon as the server lets it.
    const wait = e instanceof ApiError && e.status === 429 && Number(e.data?.retry_after_seconds);
    if (wait) setTimeout(() => { void syncNow(); }, wait * 1000);
    set({ error: e instanceof ApiError ? (e.status && !wait ? e.message : '') : storageTrouble(e) });
  } finally {
    set({ syncing: false });
  }
}

let running: Promise<void> | null = null;
let next: Promise<void> | null = null;
/** Sends what is waiting and gets the newest stock. Never throws: see `error` and `waiting`. */
export function syncNow(): Promise<void> {
  if (!running) return (running = inTurn(run).finally(() => { running = null; }));
  // The one under way may have started before the last change, so another follows it.
  return (next ||= running.then(() => { next = null; return syncNow(); }));
}

/** Somebody asks for it: the ones that rest are tried now as well. */
export async function syncAll() {
  await settle([], state.waiting.filter((e) => e.retry_at).map(({ seq }) => ({ seq, retry_at: 0 }))).catch(() => {});
  return syncNow();
}

// ---- Where nothing may wait on the device (lib/homeScreen.ts) ----

/** The id of the list that is on its way to Invex. */
let sending = '';
const retry = (kind: string) => (isShared() ? 'enter your PIN again' : `press ${wordsOf(kind).button} again`);

/** It was not saved under its first number. Another tab may have said so already, and somebody entered it there. */
const unlessAgain = (kind: string) => `If you did not enter it again since, ${retry(kind)}.`;
/** Nobody knows whether Invex has `list`, the one on the screen. */
const noAnswer = (list: SentList) => Object.assign(new Error(
  `Invex did not answer, so this ${wordsOf(list.kind).list} may be saved already. Keep this page open and ${retry(list.kind)} when there is a connection: it is never counted twice.`), { list });

/** A message with what became of `list`, which is not on the screen any more as it was sent. */
export function tell(list: SentList, result: Result) {
  forget(list.id);
  if (!notesOf(list.owner).some((n) => n.list?.id === list.id)) addNote(outcomeNote(list, result, fmtDateTime(list.made_at), canAtSite(list.site)));
}

/**
 * Asks Invex what became of the lists that were sent without an answer, and of `onScreen`. From then on a request that is
 * still on its way comes too late. The list on the screen hears it through `sent` (useSaveList.ts), for any other there is a message.
 */
async function settleLists(onScreen?: SentList) {
  const lists = unansweredOf(ownerId());
  // Closed between the answer and taking the list off the device: nobody else asks about it.
  for (const [key, draft] of openDrafts()) {
    const { sent } = draft as { sent?: SentList };
    if (isNew(key) && sent?.id && !lists.some((l) => l.id === sent.id)) { keepList(sent); lists.push(sent); }
  }
  if (onScreen && !lists.some((l) => l.id === onScreen.id)) lists.push(onScreen);
  for (const list of lists.filter((l) => !state.sent[l.id])) { // else the page is about to say it
    const { record } = await apiJson<{ record: Result | null }>('/sync/settle', { method: 'POST', body: JSON.stringify({ id: list.id }), signal: AbortSignal.timeout(LIVE_MS) });
    if (isLeaving()) return; // this page closes: the next one asks again, and knows whether the list is back
    const result: Result = record ?? { id: list.id, status: 'refused', code: 'NOT_SAVED', message: '' };
    if (answeredUnseen(list, result.status !== 'refused') && result.status === 'refused') { forget(list.id); tellListsBack(); continue; }
    const shown = openDrafts().some(([, draft]) => (draft as { sent?: SentList }).sent?.id === list.id);
    if (!shown && isKept(list.id)) tell(list, result); // else another tab did
    set({ sent: { ...state.sent, [list.id]: result } });
  }
}

/**
 * Before the list on the screen is saved: finds out what became of the ones before it, and of this one if it was `sent`
 * without an answer. 'known': then Invex has it. A message: a list of this person is saved, and may be the same one.
 * Throws when Invex cannot be asked: nothing may be saved then.
 */
export async function beforeSaving(kind: string, site: number, who?: number, sent?: SentList, about?: number): Promise<'known' | Note | null> {
  const elsewhere = sent && !state.sent[sent.id] && !isKept(sent.id); // another tab asked, and said it there
  await settleLists(sent).catch(() => {
    if (sent) throw noAnswer(sent);
    throw new Error(`Not saved. Invex did not answer the last time, and has to say first whether that was saved. Keep this page open and ${retry(kind)} when there is a connection.`);
  });
  if (sent && state.sent[sent.id]?.status !== 'refused') return 'known';
  if (elsewhere) throw new Error(`This ${wordsOf(kind).list} was not saved. ${unlessAgain(kind)}`);
  return maybeSame(notesOf(ownerId()), kind, site, who, about);
}

/** In Invex now, or an error that says what to do. `beforeSaving` comes first. */
async function saveOnline(record: Pick<OfflineRecord, 'kind' | 'location_id' | 'data' | 'again'>, label: Entry['label'], left: AbortSignal, pin?: Pin, listKey?: string): Promise<Saved> {
  const id = newSubmitKey();
  const made_at = new Date().toISOString();
  const name = state.snapshot?.people?.find((p) => p.id === pin?.user_id)?.full_name ?? '';
  const list: SentList = { id, owner: ownerId(), kind: record.kind, site: record.location_id, who: pin ? { id: pin.user_id, name } : null, made_at, ...label, about: aboutOf(record.kind, record.data) };
  /** It is known what became of it: the page says it, or a message when they left the page. */
  const known = (result: Result) => {
    if (left.aborted && isKept(id)) tell(list, result);
    forget(id);
  };
  keepList(list);
  sending = id;
  try {
    await keepSent(listKey, { ...list, data: JSON.stringify(record.data) });
    let who: OfflineRecord['who'];
    try {
      await apiJson('/health', { signal: AbortSignal.timeout(LIVE_MS) }).catch(() => {
        throw new Error(`Not saved: in this browser Invex saves only with a connection, and there is none. Open Invex from the Home Screen and enter it there, or ${retry(record.kind)} when the connection is back.`);
      });
      who = pin && await sealPin(state.snapshot?.pin_key, pin, id, [record.kind, record.location_id, made_at, record.data]);
    } catch (e) {
      known({ id, status: 'refused', code: 'NOT_SENT', message: '' });
      throw e;
    }
    const { results } = await post('/sync', { waiting: state.waiting.length, records: [{ ...record, id, made_at, v: 1, who, live: true }] })
      .catch((e) => {
        if (!(e instanceof ApiError && e.status >= 400 && e.status < 500)) throw noAnswer(list);
        known({ id, status: 'refused', code: e.code ?? '', message: e.message }); // that is an answer: nothing was saved
        throw e;
      });
    const result = results.find((r) => r.id === id);
    if (!result) throw noAnswer(list);
    if (result.status === 'refused' && result.code === 'ID_TAKEN') result.message = `Another tab of Invex asked about this ${wordsOf(record.kind).list} before it arrived. ${unlessAgain(record.kind)}`;
    known(result);
    return result;
  } finally {
    if (sending === id) sending = '';
    void syncNow();
  }
}

/**
 * Saves one daily action. Resolves with the server's answer when it comes within a few seconds, else with `waiting`: it
 * is on the device and is sent by itself. `refused` was saved nowhere. Throws StorageError when the device could not
 * keep it; then nothing was saved either. `left`: the person went to another page, so nobody would see a refusal; the
 * record then stays and is sent like one made earlier. `pin`: on a shared device, who made it. `listKey`: its list, which
 * leaves the device in the same step. `again`: see OfflineRecord.
 */
export async function saveRecord(kind: string, location_id: number, data: object, label: Entry['label'], left: AbortSignal, pin?: Pin, listKey?: string, again: string[] = []): Promise<Saved> {
  if (needsHomeScreen()) return saveOnline({ kind, location_id, data, again }, label, left, pin, listKey);
  const id = newSubmitKey();
  const made_at = new Date().toISOString();
  const who = pin && await sealPin(state.snapshot?.pin_key, pin, id, [kind, location_id, made_at, data]); // good for exactly this
  const online = isOnline();
  const changes = left.aborted ? null : listChanges(listKey); // left: it is thrown away already
  const me = getUser();
  const picked = pin && state.snapshot?.people?.find((p) => p.id === pin.user_id)?.full_name;
  const made_as = [picked, me?.device?.name ?? (me?.full_name || me?.username)].filter(Boolean).join(' on ');
  const seq = await addEntry({
    user_id: ownerId(), record: { id, kind, location_id, made_at, v: 1, data, who, made_as, again }, label,
    tries: 0, message: null, live_until: online ? Date.now() + LIVE_MS : 0,
  }, changes?.rest);
  await deviceChanged();
  if (!online || left.aborted) { void syncNow(); return { status: 'waiting', id }; }

  return new Promise((resolve) => {
    const stop = new AbortController();
    let open = true;
    const claim = () => { const was = open; open = false; return was; };
    const giveUp = () => { if (claim()) resolve({ status: 'waiting', id }); };
    const timer = setTimeout(() => { giveUp(); stop.abort(); }, LIVE_MS);
    left.addEventListener('abort', giveUp);
    const live: Live = { seq, list: changes?.list, signal: stop.signal, isOpen: () => open, claim, tell: (saved) => { clearTimeout(timer); resolve(saved); } };
    inTurn(() => run(live), stop.signal).catch(() => {}).then(async () => {
      clearTimeout(timer);
      giveUp();
      if (!state.waiting.some((e) => e.seq === seq)) return;
      await settle([], [{ seq, live_until: 0 }]).catch(() => {}); // nobody waits for it now: any tab may send it
      void syncNow();
    });
  });
}

/**
 * Undo for a record made on this device. Null: it was never sent, and is off the device now. `later`: Invex may have it,
 * so it is undone there as soon as Invex answers for it, and a message says how that went. Else what to undo in Invex.
 */
export async function takeBack(id: string): Promise<Undo | 'later' | null> {
  const waiting = () => state.waiting.find((e) => e.record.id === id);
  const entry = waiting();
  // In turn: a sending that is under way finishes first.
  if (entry && await inTurn(() => removeUnsent(entry.seq, ownerId()))) { await deviceChanged(); return null; }
  if (entry) await syncNow();
  if (waiting()) {
    await inTurn(() => settle([], [{ seq: entry!.seq, undo: true, retry_at: 0 }]));
    await deviceChanged();
    if (waiting()) return 'later';
  }
  const result = state.sent[id];
  if (result && 'record' in result && result.record.undo) return result.record.undo;
  if (result && 'record' in result) throw new Error('Invex has this record, so it cannot be undone here. Look for it in Records.');
  throw new Error(result?.status === 'held' ? 'An admin will look at this record. It cannot be undone here.' : 'Invex has this record. Undo it in Records.');
}

/** `pin`: on a shared device, who undoes it. Gives the record as it is now, if this undid it. */
export async function undoRecord({ kind, id }: Undo, { reason, pin }: { reason?: string; pin?: Pin }) {
  const who = pin && await sealPin(state.snapshot?.pin_key, pin, `undo:${kind}:${id}`, [reason]);
  const answer = await apiJson<{ data: { saved_later: SavedLater[]; back?: string[]; counts?: CountAfter[] } }>(`/records/${kind}/${id}/undo`, { method: 'POST', body: JSON.stringify({ reason, who }) })
    .catch((e) => { if (e.code !== 'ALREADY_UNDONE') throw e; }); // the answer to an earlier try got lost, or somebody was first
  window.dispatchEvent(new Event(REVIEWS_EVENT)); // what waited of it, or a count made since
  void syncNow();
  return answer?.data;
}

/** An admin picks the site this device works for. The old one stays until the new one's stock is here. */
export const chooseSite = (siteId: number) => inTurn(async () => {
  const fresh = await fetchStock(siteId, null);
  if (fresh) await keepStock(fresh);
  await markSynced();
  void fetchPhotos();
});

// ---- Opening, session end and sign-out ----

const tooLong = () => lastContact !== null && Math.abs(Date.now() - lastContact) > OFFLINE_LIMIT_MS;
/** Nothing but the waiting records is left on the device until the server is reached again. */
async function lock() {
  await lockDevice(ownerId()).catch(() => {}); // tried again with the next tick
  await deviceChanged();
  set({ phase: 'locked' });
}

/** So that the browser does not clear records to free space. */
const askToKeep = async () => { if (!await navigator.storage?.persisted?.()) await navigator.storage?.persist?.(); };

/** Opens the app: signed in by the server, or without a connection as the person this device knows. */
export async function openDevice() {
  const kept = await readAgain();
  const before = getUser();
  const whose = kept?.user ? ownerId(kept.user) : kept?.endedUserId ?? 0;
  if (whose) await openLists(whose, isOver); // before the server says that somebody else is here: then they are gone
  const refresh = refreshSession();
  // On a network that swallows requests, someone known here does not wait for the time-out.
  const outcome = await (kept?.user ? Promise.race([refresh, new Promise<'unavailable'>((r) => { setTimeout(r, OPEN_MS, 'unavailable'); })]) : refresh);
  if (outcome === 'ok') {
    if (kept?.user && ownerId() === whose && kept.user.location_id !== getUser()!.location_id) { tellListsGone(true); emptyAll(); }
    else if (ownerId() === whose) keepAll(); // the device forgets everything when somebody gets another role
    await readAgain(); // another person or site: what was kept for the old one is gone
    // The server knows this device, but the device knows nobody: the browser threw its storage away.
    if (kept && !kept.user && !kept.endedUserId && lastSyncAt && !needsHomeScreen() && !notesOf(ownerId()).length) addNote({
      owner: ownerId(), title: 'This device lost what Invex kept on it', lines: [], text: 'Records that were not sent before are gone. Check the last ones in Records, and enter what is missing.',
    });
  } else if (outcome === 'unavailable') {
    if (!kept?.user) return set({ phase: tooLong() ? 'locked' : 'unreachable', error: refusal?.message ?? '' });
    if (!getUser()) setSession(null, kept.user);
    if (tooLong()) return lock();
  } else if (getUser() === before) await closeDevice(outcome === 'ended'); // else someone signed in meanwhile
  set({ phase: 'ready' });
  if (getUser()) tellListsBack();
  if (outcome === 'ok') renewPush().catch(() => {}); // tried again at the next start
  if (getUser()) askToKeep().catch(() => {});
  void syncNow();
}

/** Someone signed in on the sign-in page. */
export async function signedIn(token: string, user: InvexUser) {
  setSession(token, user);
  await keepUser(user).catch(() => {}); // without storage the app still works online
  await openLists(ownerId(), isOver);
  await deviceChanged();
  setNotice('');
  renewPush().catch(() => {});
  askToKeep().catch(() => {});
  void syncAll(); // what failed before may need just this person
}

/** The server says nobody is signed in here any more. `ended`: by someone else, so what waits goes to an admin. */
const closeDevice = (ended: boolean) => inTurn(async () => {
  const kept = await readAgain();
  if (!kept) return;
  if (kept.user || getUser()) signOutAllTabs();
  const userId = kept.user ? ownerId(kept.user) : kept.endedUserId;
  if (userId) tellListsGone(false, userId);
  const theirs = () => (ended ? state.waiting.filter((e) => e.user_id === userId) : []);
  const before = theirs().length;
  let over = false; // Invex takes no more of them this way
  try {
    if (ended && !before) await handOver([], { more: false }); // the last answer ends the cookie
    else if (ended) await handOverAll((e) => e.user_id === userId, (_, more) => ({ more }));
  } catch (e) { over = e instanceof ApiError && e.status === 401; } // the rest stays and is tried again (tick)
  const left = theirs().length;
  const sent = before - left;
  await clearDevice([], left ? userId : null).catch(() => {});
  await dropPush().catch(() => {});
  await deviceChanged();
  const notice = (ended ? [
    (kept.user || !state.notice) && (userId !== null && userId < 0 ? 'This is no longer a shared device. Sign in with your own account.' : 'You were signed out on this device.'),
    sent > 0 && `${count(sent, 'waiting record')} ${sent === 1 ? 'was' : 'were'} sent to an admin.`,
    left > 0 && `${count(left)} ${left === 1 ? 'is' : 'are'} still on this device${over ? `. Sign in on this device to send ${left === 1 ? 'it' : 'them'}.` : ' and will be sent to an admin when there is a connection.'}`,
    notesOf(userId ?? 0).length + unansweredOf(userId ?? 0).length > 0 && (userId! < 0 ? 'Some records of this iPad may be missing. Check its last ones in Records.' : 'There is a message about your records. Sign in on this device to read it.'),
  ] : [
    kept.user && 'Your session ended. Please sign in again.',
    kept.entries.length > 0 && `${count(kept.entries.length)} ${kept.entries.length === 1 ? 'is' : 'are'} safe on this device. Sign in to send ${kept.entries.length === 1 ? 'it' : 'them'}.`,
  ]).filter(Boolean).join(' ');
  if (notice) setNotice(notice); // a reload asks the server again, and has nothing to add
});

/** Signs out and clears the device. `deleting`: waiting records the person chose to delete; any other one stays. */
export async function signOut(deleting: Entry[] = []) {
  const chosen = () => state.waiting.filter((e) => deleting.some((d) => d.seq === e.seq));
  if (deleting.length) {
    await apiJson('/health'); // without a connection nobody is signed out, so nothing is deleted either
    await inTurn(async () => { for (const { seq } of deleting) await removeUnsent(seq, ownerId()); });
    await deviceChanged();
    holdBack([]);
  }
  const maybeSent = chosen(); // sent at least once: only Invex knows whether it has them, so they are sorted out first
  if (maybeSent.length) {
    await inTurn(() => settle([], maybeSent.map(({ seq }) => ({ seq, undo: true, retry_at: 0 }))));
    await deviceChanged();
    await syncNow();
    const left = chosen().filter((e) => e.undo).length;
    if (left && maybeSent.some((e) => !e.undo)) throw new Error(`${count(left)} may already be in Invex, and that could not be sorted out now. Press again to sign out: ${left === 1 ? 'it stays' : 'they stay'} on this device until the next person signs in here.`);
  }
  await settleLists().catch(() => {}); // else the next time this person signs in here
  // Without a site no page is open, so the message waits for the next time as well.
  if (notesOf(ownerId()).length && !needsLocation(getUser())) throw new Error('There is a message for you at the top of the page. Read it and press OK, then log out.');
  await inTurn(async () => {
    await apiJson('/auth/logout', { method: 'POST' });
    await clearDevice(chosen().map((e) => e.seq)).catch(() => {}); // opening the sign-in page tries it again
    await dropPush().catch(() => {});
    signOutAllTabs();
    window.location.replace('/login');
  });
}

const LISTS: Record<string, string> = { stock_in: 'stock in list', stock_out: 'stock out list', transfer_send: 'list to send', transfer_receive: 'count of a transfer', transfer_request: 'request for stock', count: 'count' };
/** A request for stock that was sent, and no answer came (TransferRequestPage.tsx). */
type Asked = { asked?: object };
/** Somebody else counted this transfer while the app was closed. */
const isOver = (key: string, draft: { sent?: Sent }) => key.startsWith('transfer_receive ') && !draft.sent && !!state.snapshot
  && !state.snapshot.transfers.some((t) => t.id === Number(key.split(' ')[2]));
/** Says once that there are lists from before the app was closed. */
function tellListsBack() {
  const lists = openDrafts().filter(([key, draft]) => isNew(key) && !(draft as { sent?: Sent }).sent);
  if (!lists.length) return;
  const [[key, draft]] = lists;
  const [kind] = key.split(' ');
  toast(lists.length > 1 ? `${lists.length} lists from before are still here. Look at them and save them.`
    : `A ${LISTS[kind]} from before is still here. ${(draft as Asked).asked ? 'It may be sent already.' : `It is not ${kind === 'transfer_request' ? 'sent' : 'saved'} yet.`}`, 'error');
}

/** The lists on the screen are gone when the app starts again. `moved`: they are for the site this person belonged to until now. */
function tellListsGone(moved: boolean, owner = ownerId()) {
  const { site, products } = state.snapshot ?? {};
  for (const [key, draft] of openDrafts(owner)) {
    const { sent } = draft as { sent?: Sent };
    const [kind] = key.split(' ');
    const list = LISTS[kind];
    const lost = linesOf(key, sent ? { ...draft as object, rows: [] } : draft); // one that was sent: Invex says what became of it (settleLists)
    if (!list || !site || !lost.length) continue;
    const asks = kind === 'transfer_request';
    const maybe = !!(draft as Asked).asked;
    const title = maybe ? `Your ${list} may be sent or not` : `Your ${list} was not ${asks ? 'sent' : 'saved'}`;
    const lines = lost.map((r) => `${products!.find((p) => p.id === r.product_id)?.name ?? 'A product'}: ${r.quantity || 'no amount'}`);
    putDraft(key, () => ({}));
    if (notesOf(owner).some((n) => n.title === title && String(n.lines) === String(lines))) continue; // said before the app started again
    addNote({
      owner, title, lines,
      text: asks ? `It was for ${site.name}. ${maybe ? 'Look in Transfers first. ' : ''}If that site still needs it, ${moved ? 'someone there has to ask' : 'ask again'}.`
        : kind === 'count' ? (moved ? `You belong to another site now, and this count was for ${site.name}. Somebody there has to count it.` : `You were signed out before this count for ${site.name} was saved. Count it again.`)
        : moved ? `You belong to another site now, and this list was for ${site.name}. If these pieces really moved there, ask an admin to record it.`
        : `You were signed out before this list for ${site.name} was saved. Enter it again, or ask an admin to record it.`,
    });
  }
}
window.addEventListener(LEAVING_EVENT, (e) => tellListsGone((e as CustomEvent<boolean>).detail));

function tick() {
  if (state.phase === 'opening') return;
  if (state.phase !== 'ready' || (!getUser() && endedUserId !== null)) void openDevice();
  else void syncNow().then(() => { if (getUser() && !isOnline() && tooLong()) void lock(); });
}
export const tryAgain = () => { set({ phase: 'opening' }); void openDevice(); };

/** Called once, when the app starts. */
export function startOffline() {
  void openDevice();
  window.addEventListener('online', tick);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') tick(); });
  setInterval(tick, EVERY_MS);
}
