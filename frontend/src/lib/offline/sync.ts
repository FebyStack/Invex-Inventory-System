import { useSyncExternalStore } from 'react';
import { toast } from '@/components/Toast';
import { ApiError, apiFetch, apiJson, friendlyError, newSubmitKey, refreshSession } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { needsHomeScreen } from '@/lib/homeScreen';
import { isOnline } from '@/lib/online';
import { sealPin, type Pin } from '@/lib/pin';
import { dropPush, renewPush } from '@/lib/push';
import { can, canAtSite, getToken, getUser, isShared, LEAVING_EVENT, needsLocation, ownerId, setSession, signOutAllTabs, type InvexUser } from '@/lib/session';
import {
  addEntry, clearDevice, keepSnapshot, keepSynced, keepUser, readDevice, removeUnsent, settle, takeBatch,
  type Entry, type Kept, type OfflineRecord, type Snapshot,
} from './db';
import { openDrafts } from './drafts';
import { fetchPhotos } from './photos';
import { applyRecords } from './stock';
import { forget, isKept, keepList, maybeSame, outcomeNote, unansweredOf, type Sent, type SentList } from './unanswered';
import { addNote, notesOf, type Note } from './waiting';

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
  /** For the sign-in page: why this device is signed out. */
  notice: string;
  /** What became of the records sent since the app was opened, by id. */
  sent: Record<string, Result | undefined>;
};
let state: SyncState = { phase: 'opening', waiting: [], snapshot: null, siteId: null, syncedAt: null, syncing: false, error: '', notice: '', sent: {} };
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

/** Shows what is on the device now. Null when the device does not let the app read it. */
async function readAgain(): Promise<Kept | null> {
  const kept = await readDevice().catch(() => null);
  if (kept) {
    ({ lastContact, endedUserId } = kept);
    set({ waiting: kept.entries, snapshot: kept.snapshot, siteId: kept.siteId, syncedAt: kept.syncedAt });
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
export type SavedItem = { product_id: number; name: string; quantity: number; short: number; on_hand: number; lots: Lots };
/** What POST /records/:kind/:id/undo needs. */
export type Undo = { kind: string; id: string | number };
type Result =
  | { id: string; status: 'saved' | 'review'; record: { items: SavedItem[]; undo: Undo | null }; reviews: string[] }
  | { id: string; status: 'held'; message: string }
  | Refused;
export type Refused = { id: string; status: 'refused'; code: string; message: string; item?: number };
export type Saved = Result | { id: string; status: 'waiting' };

/** Someone at the screen waiting for the answer to one record. `claim` is true once: whoever gets it says the outcome. */
type Live = { seq: number; signal: AbortSignal; isOpen: () => boolean; claim: () => boolean; tell: (saved: Saved) => void };

async function post(path: string, body: object, signal = AbortSignal.timeout(SEND_MS)): Promise<{ results: Result[] }> {
  const data = await apiJson(path, { method: 'POST', body: JSON.stringify({ device_time: new Date().toISOString(), ...body }), signal });
  if (!Array.isArray(data?.results)) throw new ApiError(friendlyError(502), 502); // half an answer: it may be saved
  return data;
}

/** Gives records to an admin to look at. They leave the device once the server has them. */
async function handOver(entries: Entry[], whose: { from_user_id: number } | { from_device_id: number } | { more: boolean }) {
  const { results } = await post('/sync/handover', { ...whose, records: entries.map((e) => e.record) });
  const kept = entries.filter((e) => results.some((r: Result) => r.id === e.record.id && r.status !== 'refused'));
  await settle(kept.map((e) => e.seq));
  await deviceChanged();
  if (kept.length < entries.length) throw new ApiError('Invex could not take over every record. They stay on this device.', 400);
}

/** Records another person left on this device, never sent under the name of whoever is signed in now. */
async function handOverOthers() {
  for (;;) {
    const others = (await readDevice()).entries.filter((e) => e.user_id !== ownerId());
    if (!others.length) return;
    const from = others[0].user_id;
    const batch = others.filter((e) => e.user_id === from).slice(0, BATCH);
    await handOver(batch, from < 0 ? { from_device_id: -from } : { from_user_id: from });
    toast(`${count(batch.length)} left here by someone else ${batch.length === 1 ? 'was' : 'were'} sent to an admin`);
  }
}

/** Sends everything `userId` has waiting, in order. Throws when it had to stop. */
async function drain(userId: number, live?: Live) {
  const asked = new Set<number>();
  let limit = BATCH;
  let failures = 0;
  for (;;) {
    const batch = await takeBatch(userId, limit, asked, live?.seq);
    if (!batch.length) return;
    const isLive = (e: Entry) => e.seq === live?.seq && live.isOpen();
    let results: Result[];
    try {
      ({ results } = await post('/sync', {
        waiting: Math.max(0, state.waiting.length - batch.length),
        records: batch.map((e) => ({ ...e.record, live: isLive(e) })),
      }, live?.isOpen() ? live.signal : undefined));
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0;
      await deviceChanged(); // they now count as sent
      if ([0, 401, 403, 429].includes(status)) throw e; // not about the records
      if (batch.length > 1) { limit = 1; continue; } // one of them may be the trouble: ask one at a time
      asked.add(batch[0].seq);
      // 4xx: certainly not saved. 5xx: it may be, so it still counts as sent.
      await settle([], [{ seq: batch[0].seq, message: (e as Error).message, tries: status < 500 ? 0 : batch[0].tries }]);
      await deviceChanged();
      if (status >= 500 && ++failures > 1) throw e; // the server is in trouble, not one record
      continue;
    }

    const done: number[] = [];
    const applied: OfflineRecord[] = [];
    const notes: Parameters<typeof settle>[1] = [];
    const sent: SyncState['sent'] = {};
    let answer: Saved | null = null;
    for (const entry of batch) {
      asked.add(entry.seq);
      const { id } = entry.record;
      const result = results.find((r) => r.id === id);
      if (!result) { notes.push({ seq: entry.seq, message: 'Invex gave no answer for this record. It will be sent again.', tries: entry.tries }); continue; }
      const mine = isLive(entry) && live!.claim();
      // Refused, but nobody is looking any more: it stays and is sent as a record made earlier.
      if (result.status === 'refused' && !mine && result.code !== 'ALREADY_SAVED') { notes.push({ seq: entry.seq, message: null, tries: 0 }); continue; }
      done.push(entry.seq);
      if (result.status === 'saved' || result.status === 'review') applied.push(entry.record);
      if (mine) answer = result;
      else sent[id] = result;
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
  }
}

/** The stock of the site this device works for. Null when it is already here. */
async function fetchStock(siteId: number, etag: string | null): Promise<Snapshot | null> {
  const res = await apiFetch(`/sync/snapshot?location_id=${siteId}&waiting=${state.waiting.length}`, {
    headers: etag ? { 'If-None-Match': etag } : {}, signal: AbortSignal.timeout(SEND_MS),
  });
  if (res.status === 304) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.site) throw new ApiError(data?.message || friendlyError(res.status), res.status, data?.code);
  const { site, products, restock_orders, labels, sites, people, pin_key } = data;
  return { site, products, restock_orders, labels, sites, people, pin_key, etag: res.headers.get('ETag') };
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
    if (!sending) await settleLists().catch((e) => { trouble = e; });
    if (!live) await handOverOthers().catch((e) => { trouble = e; });
    await drain(ownerId(me), live);
    const siteId = can('sites.all') ? state.siteId : me.location_id;
    if (siteId) {
      const fresh = await fetchStock(siteId, state.snapshot?.site.id === siteId ? state.snapshot.etag : null);
      if (fresh) await keepStock(fresh);
    }
    if (trouble) throw trouble;
    await markSynced();
    void fetchPhotos();
  } catch (e) {
    // Moved to another site while this device was away: the new site comes with a new sign-in token (refreshSession
    // starts the app again when the site changed).
    if (e instanceof ApiError && /^(LOCATION_FORBIDDEN|NO_LOCATION_ASSIGNMENT)$/.test(e.code ?? '')) await refreshSession();
    set({ error: e instanceof ApiError ? (e.status ? e.message : '') : 'This device does not let Invex save on it. Free some space, or leave private browsing, then try again.' });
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

// ---- Where nothing may wait on the device (lib/homeScreen.ts) ----

/** The id of the list that is on its way to Invex. */
let sending = '';
const retry = () => (isShared() ? 'enter your PIN again' : 'press Done again');

/** It was not saved under its first number. Another tab may have said so already, and somebody entered it there. */
const unlessAgain = () => `If you did not enter it again since, ${retry()}.`;
/** Nobody knows whether Invex has `list`, the one on the screen. */
const noAnswer = (list: SentList) => Object.assign(new Error(
  `Invex did not answer, so this list may be saved already. Keep this page open and ${retry()} when there is a connection: it is never counted twice.`), { list });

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
  if (onScreen && !lists.some((l) => l.id === onScreen.id)) lists.push(onScreen);
  for (const list of lists.filter((l) => !state.sent[l.id])) { // else the page is about to say it
    const { record } = await apiJson<{ record: Result | null }>('/sync/settle', { method: 'POST', body: JSON.stringify({ id: list.id }), signal: AbortSignal.timeout(LIVE_MS) });
    const result: Result = record ?? { id: list.id, status: 'refused', code: 'NOT_SAVED', message: '' };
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
export async function beforeSaving(kind: string, site: number, who?: number, sent?: SentList): Promise<'known' | Note | null> {
  const elsewhere = sent && !state.sent[sent.id] && !isKept(sent.id); // another tab asked, and said it there
  await settleLists(sent).catch(() => {
    if (sent) throw noAnswer(sent);
    throw new Error(`Not saved. Invex did not answer for the list before this one, and has to say first whether it is saved. Keep this page open and ${retry()} when there is a connection.`);
  });
  if (sent && state.sent[sent.id]?.status !== 'refused') return 'known';
  if (elsewhere) throw new Error(`This list was not saved. ${unlessAgain()}`);
  return maybeSame(notesOf(ownerId()), kind, site, who);
}

/** In Invex now, or an error that says what to do. `beforeSaving` comes first. */
async function saveOnline(record: Pick<OfflineRecord, 'kind' | 'location_id' | 'data'>, label: Entry['label'], left: AbortSignal, pin?: Pin): Promise<Saved> {
  const id = newSubmitKey();
  const made_at = new Date().toISOString();
  const name = state.snapshot?.people?.find((p) => p.id === pin?.user_id)?.full_name ?? '';
  const list: SentList = { id, owner: ownerId(), kind: record.kind, site: record.location_id, who: pin ? { id: pin.user_id, name } : null, made_at, ...label };
  /** It is known what became of it: the page says it, or a message when they left the page. */
  const known = (result: Result) => {
    if (left.aborted && isKept(id)) tell(list, result);
    forget(id);
  };
  keepList(list);
  sending = id;
  try {
    let who: OfflineRecord['who'];
    try {
      await apiJson('/health', { signal: AbortSignal.timeout(LIVE_MS) }).catch(() => {
        throw new Error(`Not saved: in this browser Invex saves only with a connection, and there is none. Open Invex from the Home Screen and enter it there, or ${retry()} when the connection is back.`);
      });
      who = pin && await sealPin(state.snapshot?.pin_key, pin, id);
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
    if (result.status === 'refused' && result.code === 'ID_TAKEN') result.message = `Another tab of Invex asked about this list before it arrived. ${unlessAgain()}`;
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
 * record then stays and is sent like one made earlier. `pin`: on a shared device, who made it.
 */
export async function saveRecord(kind: string, location_id: number, data: object, label: Entry['label'], left: AbortSignal, pin?: Pin): Promise<Saved> {
  if (needsHomeScreen()) return saveOnline({ kind, location_id, data }, label, left, pin);
  void navigator.storage?.persist?.(); // so the browser does not clear records to free space
  const id = newSubmitKey();
  const who = pin && await sealPin(state.snapshot?.pin_key, pin, id);
  const online = isOnline();
  const seq = await addEntry({
    user_id: ownerId(), record: { id, kind, location_id, made_at: new Date().toISOString(), v: 1, data, who }, label,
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
 * Undo for a record made on this device a moment ago. Null: it was never sent, and is off the device now. Else what to
 * undo in Invex, as soon as the server answered for it.
 */
export async function takeBack(id: string): Promise<Undo | null> {
  const waiting = () => state.waiting.find((e) => e.record.id === id);
  const entry = waiting();
  // In turn: a sending that is under way finishes first.
  if (entry && await inTurn(() => removeUnsent(entry.seq, ownerId()))) { await deviceChanged(); return null; }
  if (waiting()) await syncNow();
  const result = state.sent[id];
  if (result && 'record' in result && result.record.undo) return result.record.undo;
  throw new Error(waiting() ? 'Invex may have this record already. Undo it when there is a connection.' : 'An admin will look at this record. It cannot be undone here.');
}

/** `pin`: on a shared device, who undoes it. */
export async function undoRecord({ kind, id }: Undo, { reason, pin }: { reason?: string; pin?: Pin }) {
  const who = pin && await sealPin(state.snapshot?.pin_key, pin, `undo:${kind}:${id}`);
  await apiJson(`/records/${kind}/${id}/undo`, { method: 'POST', body: JSON.stringify({ reason, who }) })
    .catch((e) => { if (e.code !== 'ALREADY_UNDONE') throw e; }); // the answer to an earlier try got lost, or somebody was first
  void syncNow();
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

/** Opens the app: signed in by the server, or without a connection as the person this device knows. */
export async function openDevice() {
  const kept = await readAgain();
  const before = getUser();
  const refresh = refreshSession();
  // On a network that swallows requests, someone known here does not wait for the time-out.
  const outcome = await (kept?.user ? Promise.race([refresh, new Promise<'unavailable'>((r) => { setTimeout(r, OPEN_MS, 'unavailable'); })]) : refresh);
  if (outcome === 'ok') await readAgain(); // another person or site: what was kept for the old one is gone
  else if (outcome === 'unavailable') {
    if (!kept?.user) return set({ phase: 'unreachable' });
    if (tooLong()) return set({ phase: 'locked' });
    if (!getUser()) setSession(null, kept.user);
  } else if (getUser() === before) await closeDevice(outcome === 'ended'); // else someone signed in meanwhile
  set({ phase: 'ready' });
  if (outcome === 'ok') renewPush().catch(() => {}); // tried again at the next start
  void syncNow();
}

/** Someone signed in on the sign-in page. */
export async function signedIn(token: string, user: InvexUser) {
  setSession(token, user);
  await keepUser(user).catch(() => {}); // without storage the app still works online
  await deviceChanged();
  set({ notice: '' });
  renewPush().catch(() => {});
  void syncNow();
}

/** The server says nobody is signed in here any more. `ended`: by someone else, so what waits goes to an admin. */
const closeDevice = (ended: boolean) => inTurn(async () => {
  const kept = await readAgain();
  if (!kept) return;
  if (kept.user) signOutAllTabs();
  const userId = kept.user ? ownerId(kept.user) : kept.endedUserId;
  const theirs = () => (ended ? state.waiting.filter((e) => e.user_id === userId) : []);
  const before = theirs().length;
  try {
    if (ended) {
      do { // also with nothing waiting: the last answer ends the cookie
        await handOver(theirs().slice(0, BATCH), { more: theirs().length > BATCH });
      } while (theirs().length);
    }
  } catch { /* the rest stays and is tried again (tick) */ }
  const left = theirs().length;
  const sent = before - left;
  await clearDevice([], left ? userId : null).catch(() => {});
  await dropPush().catch(() => {});
  await deviceChanged();
  if (ended) set({ notice: [userId !== null && userId < 0 ? 'This is no longer a shared device. Sign in with your own account.' : 'You were signed out on this device.',
    sent > 0 && `${count(sent, 'waiting record')} ${sent === 1 ? 'was' : 'were'} sent to an admin.`,
    left > 0 && `${count(left)} ${left === 1 ? 'is' : 'are'} still on this device and will be sent to an admin when there is a connection.`,
    notesOf(userId ?? 0).length + unansweredOf(userId ?? 0).length > 0 && (userId! < 0 ? 'Some records of this iPad may be missing. Check its last ones in Records.' : 'There is a message about your records. Sign in on this device to read it.'),
  ].filter(Boolean).join(' ') });
  else set({ notice: [kept.user && 'Your session ended. Please sign in again.',
    kept.entries.length > 0 && `${count(kept.entries.length)} ${kept.entries.length === 1 ? 'is' : 'are'} safe on this device. Sign in to send ${kept.entries.length === 1 ? 'it' : 'them'}.`,
  ].filter(Boolean).join(' ') });
});

/** Signs out and clears the device. `deleting`: waiting records the person chose to delete; any other one stays. */
export async function signOut(deleting: Entry[] = []) {
  await settleLists().catch(() => {}); // else the next time this person signs in here
  // Without a site no page is open, so the message waits for the next time as well.
  if (notesOf(ownerId()).length && !needsLocation(getUser())) throw new Error('There is a message for you at the top of the page. Read it and press OK, then log out.');
  await inTurn(async () => {
    await apiJson('/auth/logout', { method: 'POST' });
    await clearDevice(deleting.map((e) => e.seq)).catch(() => {}); // opening the sign-in page tries it again
    await dropPush().catch(() => {});
    signOutAllTabs();
    window.location.replace('/login');
  });
}

/** The lists on the screen are gone when the app starts again. `moved`: they are for the site this person belonged to until now. */
function tellListsGone(moved: boolean) {
  const { site, products } = state.snapshot ?? {};
  for (const [key, draft] of openDrafts()) {
    const { rows = [], expired = [], sent } = draft as { rows?: { product_id: number; quantity: string }[]; expired?: { product_id: number; quantity: string }[]; sent?: Sent };
    const lost = [...(sent ? [] : rows), ...expired]; // one that was sent: Invex says what became of it (settleLists)
    if (!site || !lost.length) continue;
    addNote({
      owner: ownerId(),
      title: `Your ${key.startsWith('stock_in') ? 'stock in' : 'stock out'} list was not saved`,
      lines: lost.map((r) => `${products!.find((p) => p.id === r.product_id)?.name ?? 'A product'}: ${r.quantity || 'no amount'}`),
      text: moved ? `You belong to another site now, and this list was for ${site.name}. If these pieces really moved there, ask an admin to record it.`
        : `You were signed out before this list for ${site.name} was saved. Enter it again, or ask an admin to record it.`,
    });
  }
}
window.addEventListener(LEAVING_EVENT, (e) => tellListsGone((e as CustomEvent<boolean>).detail));

function tick() {
  if (state.phase === 'opening') return;
  if (state.phase !== 'ready' || (!getUser() && endedUserId !== null)) void openDevice();
  else void syncNow().then(() => { if (getUser() && !isOnline() && tooLong()) set({ phase: 'locked' }); });
}
export const tryAgain = () => { set({ phase: 'opening' }); void openDevice(); };

/** Called once, when the app starts. */
export function startOffline() {
  void openDevice();
  window.addEventListener('online', tick);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') tick(); });
  setInterval(tick, EVERY_MS);
}
