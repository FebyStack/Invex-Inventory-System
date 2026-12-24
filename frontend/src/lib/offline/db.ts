import type { Who } from '@/lib/pin';
import { ownerId, type InvexUser } from '@/lib/session';
import type { Recent } from './entered';
import { fromOlder } from './stock';
import { isResting } from './waiting';

// Everything Invex keeps on the device (IndexedDB `invex`), and nothing else: the signed-in person, the last contact
// with the server, the chosen site with that one site's stock and small photos of its products, the records still
// waiting to be sent, and the lists that are not saved yet.

export type Site = { id: number; name: string };
/** How many there are. Null: nobody may know before somebody counted them; then it is null for the product, its lots and its boxes. */
export type Pieces = number | null;
/** `id` is null for a lot made on this device by a stock in that has not been sent yet. `expiry` is YYYY-MM-DD. */
export type Lot = { id: number | null; lot: string; expiry: string | null; quantity: Pieces };
export type Barcode = { id: number; code: string; pack_size: number | null };
export type StockProduct = {
  id: number; name: string; strength: string | null; form: string | null; maker: string | null; sku: string;
  unit_of_measure: string | null; track_expiry: boolean; is_controlled: boolean; photo_version: string | null;
  barcodes: Barcode[]; on_hand: Pieces; lots: Lot[];
  /** On the restock list at `low_level` or less, to be filled up to `fill_level`. Both 0: never on it. */
  low_level: number; fill_level: number;
};
/** Something of the restock list that somebody ordered and that is still to come. Dates are YYYY-MM-DD. */
export type RestockOrder = { id: number; product_id: number; quantity: number; received: number; expected_date: string; ordered_at: string };
/** The Invex label on one box: not received yet (`printed`), in stock at this site, or on its way here: then nobody here knows how many are in it. */
export type StockLabel = {
  code: string; product_id: number; pieces?: Pieces; pieces_left?: Pieces; lot: string | null; expiry: string | null;
  status: 'printed' | 'in_stock' | 'in_transit' | 'empty' | 'void';
};
/** On its way to this site (`in_transit`): what comes, never how much. Or `requested`: another site asked this one for it. */
export type OpenTransfer = {
  id: number; status: 'in_transit' | 'requested'; from: Site; to: Site; note: string | null;
  requested_by_id: number | null; requested_at: string | null; sent_by_id: number | null; sent_at: string | null;
  /** Who else had a part in sending it, null for somebody nobody knows. An older Invex did not keep it. */ also_sent?: (number | null)[];
  items: { product_id: number; requested?: number }[];
};
/** What the site counts on that day (YYYY-MM-DD, Manila). */
export type DayCounts = { day: string; items: { product_id: number; done: boolean }[] };
/** `people`: who can enter a PIN here, and `pin_key`: what it is encrypted with (lib/pin.ts). Both only on a shared device. */
export type Snapshot = {
  site: Site; products: StockProduct[]; restock_orders: RestockOrder[]; labels: StockLabel[]; transfers: OpenTransfer[]; counts: DayCounts; sites: Site[];
  /** What the site recorded in the last half day. An older Invex did not keep it. */ recent?: Recent[];
  people?: Person[]; pin_key?: string; etag: string | null;
};
/** `username` only when somebody else on the list has the same name. */
export type Person = { id: number; full_name: string; username?: string };

export type OfflineRecord = { id: string; kind: string; location_id: number; made_at: string; v: number; data: any; who?: Who; /** Whose it is, for when Invex does not know the account any more. */ made_as?: string;
  /** The records somebody saw that may be the same, and said that this is something else (entered.ts). */ again?: string[] };
export type Entry = {
  seq: number;
  /** Whose it is: see ownerId in lib/session.ts. */
  user_id: number;
  /** Sent exactly as it was saved, whatever version of the app made it. */
  record: OfflineRecord;
  /** Words for the waiting list, so it can be shown without knowing the kind. */
  label: { title: string; lines: string[] };
  /** Times it was sent without an answer. Above 0 the server may already have it. */
  tries: number;
  message: string | null;
  /** Until then the tab that made it is asking the server while the person looks; other senders leave it alone. */
  live_until: number;
  /** Times it failed alone, and when it is tried again (waiting.ts). */
  fails?: number;
  retry_at?: number;
  /** Taken back when Invex may have had it already: undone there as soon as Invex answers for it (sync.ts). */
  undo?: boolean;
};
/** A list on a page that is not a record yet. `draft`: as the page has it, without what may not stay here (drafts.ts). `at`: when somebody last worked on it. */
export type KeptList = { owner: number; at: number; draft: unknown };
export type Kept = {
  user: InvexUser | null; lastContact: number | null; syncedAt: number | null; siteId: number | null;
  /** The person of an ended session whose records could not be handed over yet. */
  endedUserId: number | null;
  /** Tells this database from a new one that the browser makes after it threw this one away (waiting.ts). */
  mark: number | null;
  snapshot: Snapshot | null; entries: Entry[];
};

/** The device refused to keep something: storage full, blocked or broken. */
export class StorageError extends Error {
  /** A newer Invex was here: this one cannot open what it keeps. */
  updated: boolean;
  constructor(cause?: unknown) {
    const updated = (cause as Error)?.name === 'VersionError';
    super(updated ? 'Invex was updated. Reload this page and enter it again.' : 'This device could not save it. Free some space and try again.');
    this.updated = updated;
  }
}

type StoreName = 'meta' | 'snapshot' | 'outbox' | 'photos';
const STORES: StoreName[] = ['meta', 'snapshot', 'outbox', 'photos'];
let opening: Promise<IDBDatabase> | null = null;

const open = () => (opening ||= new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open('invex', 5);
  request.onupgradeneeded = ({ oldVersion }) => {
    const db = request.result;
    if (oldVersion < 1) {
      db.createObjectStore('meta');
      db.createObjectStore('snapshot');
      db.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true });
    }
    if (oldVersion < 2) db.createObjectStore('photos'); // key: PhotoKey
    request.transaction!.objectStore('snapshot').openCursor().onsuccess = (e) => {
      const cursor = (e.target as IDBRequest<IDBCursorWithValue | null>).result;
      if (cursor) { cursor.update(fromOlder(cursor.value, oldVersion)); cursor.continue(); }
    };
  };
  request.onsuccess = () => {
    const db = request.result;
    db.onclose = () => { opening = null; };
    db.onversionchange = () => { db.close(); opening = null; };
    resolve(db);
  };
  request.onerror = () => reject(request.error);
}).catch((e) => { opening = null; throw e; }));

const ask = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function begin(mode: IDBTransactionMode) {
  // `strict`: written to the disk before the transaction counts as done, so a dead battery loses nothing.
  const start = async () => (await open()).transaction(STORES, mode, { durability: 'strict' });
  // iOS can drop the connection while the app is in the background: open it once more.
  return start().catch(() => { opening = null; return start(); });
}

/** Runs `work` in one transaction and resolves only when the device has kept all of it. */
async function tx<T>(mode: IDBTransactionMode, work: (store: (name: StoreName) => IDBObjectStore) => Promise<T>): Promise<T> {
  const t = await begin(mode);
  const finished = new Promise<void>((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onabort = () => reject(t.error ?? new Error('Not saved'));
  });
  finished.catch(() => {}); // when `work` fails first, its error is the one to report
  try {
    const result = await work((name) => t.objectStore(name));
    await finished;
    return result;
  } catch (e) {
    try { t.abort(); } catch { /* already over */ }
    throw e;
  }
}

export const readDevice = (): Promise<Kept> => tx('readonly', async (store) => {
  const meta = (key: string) => ask(store('meta').get(key)).then((value) => value ?? null);
  const [user, lastContact, syncedAt, siteId, endedUserId, mark, snapshots, entries] = await Promise.all([
    meta('user'), meta('last_contact'), meta('synced_at'), meta('site'), meta('ended_user'), meta('mark'),
    ask<Snapshot[]>(store('snapshot').getAll()), ask<Entry[]>(store('outbox').getAll()),
  ]);
  return { user, lastContact, syncedAt, siteId, endedUserId, mark, snapshot: snapshots[0] ?? null, entries };
}).catch((e) => { throw new StorageError(e); });

/** The mark alone: whether this is still the same database. */
export const readMark = () => tx('readonly', (store) => ask<number | undefined>(store('meta').get('mark')));

/** Empties `meta` but for the mark. */
async function clearMeta(meta: IDBObjectStore) {
  const mark = await ask(meta.get('mark'));
  meta.clear();
  if (mark) meta.put(mark, 'mark');
}
const keepMark = async (meta: IDBObjectStore) => { if (!await ask(meta.get('mark'))) meta.put(Date.now(), 'mark'); };

/** The server confirmed who is signed in here. Another person, role or site: the stock kept for the old one goes. */
export const keepUser = (user: InvexUser) => tx('readwrite', async (store) => {
  const before: InvexUser | undefined = await ask(store('meta').get('user'));
  if (before && (ownerId(before) !== ownerId(user) || before.role !== user.role || before.location_id !== user.location_id)) {
    await clearMeta(store('meta'));
    store('snapshot').clear();
    store('photos').clear();
  }
  await keepMark(store('meta'));
  store('meta').put(user, 'user');
  store('meta').delete('ended_user');
  await ask(store('meta').put(Date.now(), 'last_contact'));
});

export const keepSynced = (at: number) => tx('readwrite', async (store) => {
  store('meta').put(at, 'last_contact');
  await ask(store('meta').put(at, 'synced_at'));
});

/** The device keeps one site: its stock replaces whatever was here. */
export const keepSnapshot = (snapshot: Snapshot) => tx('readwrite', async (store) => {
  store('snapshot').clear();
  store('meta').put(snapshot.site.id, 'site');
  await ask(store('snapshot').put(snapshot, snapshot.site.id));
});

const LIST = 'list ';
type ListChange = { key: string; list: KeptList | null };
const putList = (meta: IDBObjectStore, { key, list }: ListChange) => (list ? meta.put(list, LIST + key) : meta.delete(LIST + key));
export const keepList = (change: ListChange) => tx('readwrite', (store) => ask(putList(store('meta'), change) as IDBRequest<unknown>));
export const readLists = () => tx('readonly', async (store) => {
  const keys = (await ask(store('meta').getAllKeys()) as string[]).filter((key) => key.startsWith(LIST));
  return Promise.all(keys.map(async (key): Promise<[string, KeptList]> => [key.slice(LIST.length), await ask(store('meta').get(key))]));
});

/** Resolves once the record is on the device's disk. In the same step its list leaves the device (`rest`). Throws StorageError when it could not be kept. */
export const addEntry = (entry: Omit<Entry, 'seq'>, rest?: ListChange): Promise<number> =>
  tx('readwrite', async (store) => {
    await keepMark(store('meta'));
    if (rest) putList(store('meta'), rest);
    return ask(store('outbox').add(entry)) as Promise<number>;
  }).catch((e) => { throw new StorageError(e); });

/**
 * The next records of `userId` to send, in the order they were made, marked as sent once more. One that failed alone is
 * passed over while it rests. Stops before a record that another tab is asking about at this moment, so that nothing
 * overtakes it.
 */
export function takeBatch(userId: number, limit: number, skip: Set<number>, liveSeq?: number): Promise<Entry[]> {
  const take = () => tx('readwrite', async (store) => {
    const now = Date.now();
    const batch: Entry[] = [];
    for (const entry of await ask<Entry[]>(store('outbox').getAll())) {
      if (entry.user_id !== userId || skip.has(entry.seq) || isResting(entry, now)) continue;
      // The upper bound is for a clock that was set back meanwhile.
      if (entry.seq !== liveSeq && entry.live_until > now && entry.live_until < now + 60_000) break;
      batch.push({ ...entry, tries: entry.tries + 1 });
      if (batch.length === limit) break;
    }
    for (const entry of batch) await ask(store('outbox').put(entry));
    return batch;
  });
  // Without its mark a record is not sent: nobody could tell afterwards that Invex may have it. On a full device the
  // photos make room for it, and are fetched again later.
  return take().catch(() => tx('readwrite', (store) => ask(store('photos').clear())).then(take)).catch((e) => { throw new StorageError(e); });
}

/** The server answered: `done` leaves the device, `notes` stay, with what changed about them, `change` updates the stock kept here. `back`: the list of a record that was refused. */
export const settle = (done: number[], notes: (Pick<Entry, 'seq'> & Partial<Entry>)[] = [], change?: (stock: Snapshot) => Snapshot, back?: ListChange) => tx('readwrite', async (store) => {
  if (back) putList(store('meta'), back);
  for (const seq of done) await ask(store('outbox').delete(seq));
  for (const note of notes) {
    const entry = await ask<Entry | undefined>(store('outbox').get(note.seq));
    if (entry) await ask(store('outbox').put({ ...entry, ...note }));
  }
  const [stock] = change ? await ask<Snapshot[]>(store('snapshot').getAll()) : [];
  if (stock) await ask(store('snapshot').put(change!(stock), stock.site.id));
});

/** Takes a record off the device, only while it was never sent. False: it is (or was) on its way to the server. */
export const removeUnsent = (seq: number, userId: number) => tx('readwrite', async (store) => {
  const entry = await ask<Entry | undefined>(store('outbox').get(seq));
  if (!entry || entry.tries > 0 || entry.user_id !== userId) return false;
  await ask(store('outbox').delete(seq));
  return true;
});

/**
 * Signed out: the person and the stock leave the device. Waiting records stay unless they are listed and were never
 * sent, so one made in another tab a moment ago is never thrown away with the rest.
 */
export const clearDevice = (deleting: number[] = [], endedUserId: number | null = null) => tx('readwrite', async (store) => {
  await clearMeta(store('meta'));
  store('snapshot').clear();
  store('photos').clear();
  if (endedUserId !== null) store('meta').put(endedUserId, 'ended_user');
  for (const seq of deleting) if (!(await ask<Entry | undefined>(store('outbox').get(seq)))?.tries) store('outbox').delete(seq);
  await ask(store('outbox').count());
});

/** Too long without contact: the stock and the names leave the device. What waits stays, under the number of whoever made it. */
export const lockDevice = (userId: number) => tx('readwrite', async (store) => {
  store('snapshot').clear();
  store('photos').clear();
  store('meta').delete('user');
  await ask(store('meta').put(userId, 'ended_user'));
});

// ---- Photos: one small front photo per product, for the products of the snapshot only ----

type PhotoKey = [productId: number, version: string];
const wantedPhotos = async (store: (name: StoreName) => IDBObjectStore) => new Map((await ask<Snapshot[]>(store('snapshot').getAll()))
  .flatMap((s) => s.products).filter((p) => p.photo_version).map((p): [string, PhotoKey] => [`${p.id},${p.photo_version}`, [p.id, p.photo_version!]]));

/** Drops the photos that are no longer of use and lists the ones to get. */
export const missingPhotos = () => tx('readwrite', async (store) => {
  const wanted = await wantedPhotos(store);
  for (const key of await ask(store('photos').getAllKeys())) if (!wanted.delete(String(key))) await ask(store('photos').delete(key));
  return [...wanted.values()];
});

/** Kept only while the product is still in the snapshot: a photo that arrives after a sign-out must not stay here. */
export const keepPhoto = (key: PhotoKey, photo: Blob) => tx('readwrite', async (store) => {
  if ((await wantedPhotos(store)).has(String(key))) await ask(store('photos').put(photo, key));
}).catch(() => { throw new StorageError(); });

export const readPhoto = (...key: PhotoKey) =>
  tx('readonly', (store) => ask<Blob | undefined>(store('photos').get(key))).catch(() => undefined);
