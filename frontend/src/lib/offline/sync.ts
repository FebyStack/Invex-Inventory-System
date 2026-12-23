import { useSyncExternalStore } from 'react';
import { toast } from '@/components/Toast';
import { ApiError, apiFetch, apiJson, friendlyError, MOVED_EVENT, newSubmitKey, refreshSession } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { needsHomeScreen } from '@/lib/homeScreen';
import { isOnline } from '@/lib/online';
import { sealPin, type Pin } from '@/lib/pin';
import { dropPush, renewPush } from '@/lib/push';
import { notSaved, undoneText, type SavedLater } from '@/lib/records';
import { can, getToken, getUser, isShared, ownerId, setSession, signOutAllTabs, type InvexUser } from '@/lib/session';
import {
  addEntry, clearDevice, keepSnapshot, keepSynced, keepUser, lockDevice, readDevice, removeUnsent, settle, StorageError, takeBatch,
  type Entry, type Kept, type OfflineRecord, type OpenTransfer, type Snapshot,
} from './db';
import { fetchPhotos } from './photos';
import { applyRecords } from './stock';
import { openDrafts } from './drafts';
import { answered, isUnanswered, sameRecord } from './unanswered';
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
let state: SyncState = { phase: 'opening', waiting: [], snapshot: null, siteId: null, syncedAt: null, syncing: false, error: '', blocked: '', notice: '', sent: {} };
let lastContact: number | null = null;
let endedUserId: number | null = null;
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
  const kept = await readDevice().catch((e) => { set({ blocked: storageTrouble(e) }); return null; });
  if (kept) {
    ({ lastContact, endedUserId } = kept);
    compareWaiting(kept.mark, kept.entries, fmtDateTime);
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
  product_id: number; name: string; quantity: number; short: number; on_hand: number; lots: Lots;
  /** Only of a received transfer, and only now that it was counted. `extra` is not in the stock. */
  sent?: number; received?: number; missing?: number; extra?: number;
};
/** What POST /records/:kind/:id/undo needs. */
export type Undo = { kind: string; id: string | number };
type Result =
  | { id: string; status: 'saved' | 'review'; record: { id: string | number; items: SavedItem[]; undo: Undo | null }; reviews: string[]; left_out?: { item: number }[]; /** Products that are back because pieces of them came. */ back?: string[] }
  | { id: string; status: 'held'; message: string }
  | { id: string; status: 'refused'; code: string; message: string; item?: number; /** TRANSFER_ON_WAY */ transfers?: Pick<OpenTransfer, 'id' | 'from' | 'sent_at'>[] };
export type Saved = Result | { id: string; status: 'waiting' };

/** Someone at the screen waiting for the answer to one record. `claim` is true once: whoever gets it says the outcome. */
type Live = { seq: number; signal: AbortSignal; isOpen: () => boolean; claim: () => boolean; tell: (saved: Saved) => void };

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

/** Sends everything `userId` has waiting, in order. Throws when it had to stop. */
async function drain(userId: number, live?: Live) {
  const asked = new Set<number>();
  let limit = BATCH;
  for (;;) {
    const batch = await takeBatch(userId, limit, asked, live?.seq);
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
    try {
      await settle(done, notes, (stock) => ({ ...applyRecords(stock, applied.filter((r) => r.location_id === stock.site.id), approves), etag: null }))
        .catch(() => settle(done, notes)); // full: taking records off still works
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
  const { site, products, restock_orders, labels, transfers, sites, people, pin_key } = data;
  return { site, products, restock_orders, labels, transfers, sites, people, pin_key, etag: res.headers.get('ETag') };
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
    // Only once the server is known to answer: a record that was sent without an answer can no longer be taken back.
    if (!isOnline() || !getToken()) await apiFetch('/health', { signal: live?.signal ?? AbortSignal.timeout(SEND_MS) });
    let trouble: unknown;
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

const listOf = (kind: string, siteId: number) => `${ownerId()} ${kind} ${siteId}`;
/** This list, or the one before it, was sent to Invex without an answer (unanswered.ts). */
export const mayBeSaved = (kind: string, siteId: number) => isUnanswered(listOf(kind, siteId));

/** Where nothing may wait on the device (lib/homeScreen.ts): in Invex now, or an error that says what to do. */
async function saveOnline(record: Pick<OfflineRecord, 'kind' | 'location_id' | 'data'>, pin?: Pin): Promise<Saved> {
  const key = listOf(record.kind, record.location_id);
  const again = isUnanswered(key);
  const retry = pin ? 'enter your PIN again' : 'press Done again';
  const noAnswer = `Invex did not answer, so this list may be saved already. Keep this page open and ${retry} when there is a connection: it is never counted twice.`;
  await apiJson('/health', { signal: AbortSignal.timeout(LIVE_MS) }).catch(() => {
    throw new Error(again ? noAnswer : `Not saved: in this browser Invex saves only with a connection, and there is none. Open Invex from the Home Screen and enter it there, or ${retry} when the connection is back.`);
  });
  const { id, made_at } = sameRecord(key, record.data, newSubmitKey);
  const who = pin && await sealPin(state.snapshot?.pin_key, pin, id, [record.kind, record.location_id, made_at, record.data]);
  const { results } = await post('/sync', { waiting: state.waiting.length, records: [{ ...record, id, made_at, v: 1, who, live: true }] })
    .catch((e) => { throw e.status >= 400 && e.status < 500 ? e : new Error(noAnswer); });
  const result = results.find((r) => r.id === id);
  if (!result) throw new Error(noAnswer);
  const taken = result.status === 'refused' && /^(ALREADY_SAVED|ID_TAKEN)$/.test(result.code);
  if (!again || taken || result.status !== 'refused') answered(key); // a wrong PIN says nothing about the try before
  void syncNow();
  if (again && result.status !== 'refused') toast('Counted once, with the try before. The same again since then? Enter it again.');
  return taken ? { ...result, message: 'Invex already has this list as it was before you changed it. Look in Records, then enter only what is missing.' } : result;
}

/**
 * Saves one daily action. Resolves with the server's answer when it comes within a few seconds, else with `waiting`: it
 * is on the device and is sent by itself. `refused` was saved nowhere. Throws StorageError when the device could not
 * keep it; then nothing was saved either. `left`: the person went to another page, so nobody would see a refusal; the
 * record then stays and is sent like one made earlier. `pin`: on a shared device, who made it.
 */
export async function saveRecord(kind: string, location_id: number, data: object, label: Entry['label'], left: AbortSignal, pin?: Pin): Promise<Saved> {
  if (needsHomeScreen()) return saveOnline({ kind, location_id, data }, pin);
  const id = newSubmitKey();
  const made_at = new Date().toISOString();
  const who = pin && await sealPin(state.snapshot?.pin_key, pin, id, [kind, location_id, made_at, data]); // good for exactly this
  const online = isOnline();
  const seq = await addEntry({
    user_id: ownerId(), record: { id, kind, location_id, made_at, v: 1, data, who }, label,
    tries: 0, message: null, live_until: online ? Date.now() + LIVE_MS : 0,
  });
  await deviceChanged();
  if (!online || left.aborted) { void syncNow(); return { status: 'waiting', id }; }

  return new Promise((resolve) => {
    const stop = new AbortController();
    let open = true;
    const claim = () => { const was = open; open = false; return was; };
    const giveUp = () => { if (claim()) resolve({ status: 'waiting', id }); };
    const timer = setTimeout(() => { giveUp(); stop.abort(); }, LIVE_MS);
    left.addEventListener('abort', giveUp);
    const live: Live = { seq, signal: stop.signal, isOpen: () => open, claim, tell: (saved) => { clearTimeout(timer); resolve(saved); } };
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
  const answer = await apiJson<{ data: { saved_later: SavedLater[]; back?: string[] } }>(`/records/${kind}/${id}/undo`, { method: 'POST', body: JSON.stringify({ reason, who }) })
    .catch((e) => { if (e.code !== 'ALREADY_UNDONE') throw e; }); // the answer to an earlier try got lost, or somebody was first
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

/** The server knows this device, but the device knows nobody. If it synced before, the browser threw its storage away. */
async function tellIfCleared() {
  const { data } = await apiJson<{ data: { current: boolean; last_sync_at: string | null }[] }>('/auth/sessions');
  if (data.some((d) => d.current && d.last_sync_at)) addNote({
    owner: ownerId(), title: 'This device lost what Invex kept on it', lines: [], text: 'Records that were not sent before are gone. Check your last ones in Records, and enter what is missing.',
  });
}

/** Opens the app: signed in by the server, or without a connection as the person this device knows. */
export async function openDevice() {
  const kept = await readAgain();
  const before = getUser();
  const refresh = refreshSession();
  // On a network that swallows requests, someone known here does not wait for the time-out.
  const outcome = await (kept?.user ? Promise.race([refresh, new Promise<'unavailable'>((r) => { setTimeout(r, OPEN_MS, 'unavailable'); })]) : refresh);
  if (outcome === 'ok') {
    await readAgain(); // another person or site: what was kept for the old one is gone
    if (kept && !kept.user && !kept.endedUserId && !isShared() && !needsHomeScreen() && !notesOf(ownerId()).length) await tellIfCleared().catch(() => {});
  } else if (outcome === 'unavailable') {
    if (!kept?.user) return set({ phase: tooLong() ? 'locked' : 'unreachable' });
    if (!getUser()) setSession(null, kept.user);
    if (tooLong()) return lock();
  } else if (getUser() === before) await closeDevice(outcome === 'ended'); // else someone signed in meanwhile
  set({ phase: 'ready' });
  if (outcome === 'ok') renewPush().catch(() => {}); // tried again at the next start
  if (getUser()) askToKeep().catch(() => {});
  void syncNow();
}

/** Someone signed in on the sign-in page. */
export async function signedIn(token: string, user: InvexUser) {
  setSession(token, user);
  await keepUser(user).catch(() => {}); // without storage the app still works online
  await deviceChanged();
  set({ notice: '' });
  renewPush().catch(() => {});
  askToKeep().catch(() => {});
  void syncNow();
}

/** The server says nobody is signed in here any more. `ended`: by someone else, so what waits goes to an admin. */
const closeDevice = (ended: boolean) => inTurn(async () => {
  const kept = await readAgain();
  if (!kept) return;
  if (kept.user || getUser()) signOutAllTabs();
  const userId = kept.user ? ownerId(kept.user) : kept.endedUserId;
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
  if (ended) set({ notice: [userId !== null && userId < 0 ? 'This is no longer a shared device. Sign in with your own account.' : 'You were signed out on this device.',
    sent > 0 && `${count(sent, 'waiting record')} ${sent === 1 ? 'was' : 'were'} sent to an admin.`,
    left > 0 && `${count(left)} ${left === 1 ? 'is' : 'are'} still on this device${over ? `. Sign in on this device to send ${left === 1 ? 'it' : 'them'}.` : ' and will be sent to an admin when there is a connection.'}`,
    notesOf(userId ?? 0).length > 0 && (userId! < 0 ? 'Some records of this iPad may be missing. Check its last ones in Records.' : 'There is a message about your records. Sign in on this device to read it.'),
  ].filter(Boolean).join(' ') });
  else set({ notice: [kept.user && 'Your session ended. Please sign in again.',
    kept.entries.length > 0 && `${count(kept.entries.length)} ${kept.entries.length === 1 ? 'is' : 'are'} safe on this device. Sign in to send ${kept.entries.length === 1 ? 'it' : 'them'}.`,
  ].filter(Boolean).join(' ') });
});

/** Signs out and clears the device. `deleting`: waiting records the person chose to delete; any other one stays. */
export async function signOut(deleting: Entry[] = []) {
  const chosen = () => state.waiting.filter((e) => deleting.some((d) => d.seq === e.seq));
  const maybeSent = chosen().filter((e) => e.tries);
  if (maybeSent.length) { // only Invex knows whether it has them, so they are sorted out first
    await inTurn(() => settle([], maybeSent.map(({ seq }) => ({ seq, undo: true, retry_at: 0 }))));
    await deviceChanged();
    await syncNow();
    const left = chosen().filter((e) => e.undo).length;
    if (left && maybeSent.some((e) => !e.undo)) throw new Error(`${count(left)} may already be in Invex, and that could not be sorted out now. Press again to sign out: ${left === 1 ? 'it stays' : 'they stay'} on this device until the next person signs in here.`);
  }
  if (notesOf(ownerId()).length) throw new Error('There is a message for you at the top of the page. Read it and press OK, then log out.');
  await inTurn(async () => {
    await apiJson('/auth/logout', { method: 'POST' });
    await clearDevice(chosen().map((e) => e.seq)).catch(() => {}); // opening the sign-in page tries it again
    await dropPush().catch(() => {});
    signOutAllTabs();
    window.location.replace('/login');
  });
}

/** The lists on the screen are for the site this person belonged to until now, and are gone when the app starts again. */
const LISTS: Record<string, string> = { stock_in: 'stock in', stock_out: 'stock out', transfer_send: 'send', transfer_receive: 'receive' };
function tellListsGone() {
  const { site, products } = state.snapshot ?? {};
  for (const [key, draft] of openDrafts()) {
    const { rows = [], expired = [] } = draft as { rows?: { product_id: number; quantity: string }[]; expired?: { product_id: number; quantity: string }[] };
    const list = LISTS[key.split(' ')[0]];
    if (!list || !site || !rows.length && !expired.length) continue;
    addNote({
      owner: ownerId(),
      title: `Your ${list} list was not saved`,
      lines: [...rows, ...expired].map((r) => `${products!.find((p) => p.id === r.product_id)?.name ?? 'A product'}: ${r.quantity}`),
      text: `You belong to another site now, and this list was for ${site.name}. If these pieces really moved there, ask an admin to record it.`,
    });
  }
}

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
  window.addEventListener(MOVED_EVENT, tellListsGone);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') tick(); });
  setInterval(tick, EVERY_MS);
}
