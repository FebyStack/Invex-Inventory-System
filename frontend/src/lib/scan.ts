import { parseCode, type Parsed } from './barcode.ts';
import type { Barcode, Lot, OfflineRecord, Snapshot, StockLabel, StockProduct } from './offline/db';
import { today } from './offline/stock.ts';

// What a scanned box does to the list of a record being made. No screen and no camera in here.

/** A box somebody showed to Invex. `raw` is the code as scanned; null when it was known by its photo or its name. */
export type Box = Pick<Parsed, 'lot' | 'expiry' | 'count'> & { product: StockProduct; raw: string | null; barcode: Barcode | null; /** Its Invex label. */ label?: StockLabel;
  /** Several products have this barcode: the box as each of them. `chosen`: somebody said that it is this one. */
  choices?: Box[]; chosen?: boolean;
  /** Its lot and date were read from a photo. */
  photo?: boolean };
export type Read = Parsed & { raw: string; code: string };
export const readOf = (raw: string): Read | null => { const read = parseCode(raw); return read.code ? { ...read, raw, code: read.code } : null; };
/** `again`: the box that was counted a moment ago, now with its lot or expiry date readable too. */
type Sighting = Read & { again: boolean };

const AWAY_MS = 800;
/** A box known by its photo or its Invex label often shows its barcode on the way back to the shelf: still the same box. */
export const SAME_BOX_MS = 4_000;

/** The code of an Invex label, however it was typed or scanned; null for any other code. */
export const labelCode = (raw: string) => /^\s*(?:\][A-Za-z]\d)?(IVX-[A-Z2-7]{16})\s*$/i.exec(raw)?.[1].toUpperCase() ?? null;

/** Could these be two codes of one box? Not when both say a lot or a date, and not the same. */
const alike = (a: Pick<Read, 'code' | 'lot' | 'expiry'>, b: Pick<Read, 'code' | 'lot' | 'expiry'>) => a.code === b.code
  && (!a.lot || !b.lot || a.lot === b.lot) && (!a.expiry || !b.expiry || a.expiry === b.expiry);
const says = (read: Pick<Read, 'lot' | 'expiry'>) => Number(!!read.lot) + Number(!!read.expiry);

/**
 * Tells which boxes of a camera picture are new. A box counts again only after it was gone for 0.8 seconds and two
 * pictures: a slow phone takes longer than that for one. Another lot of the same product is another box at once. Call it
 * for every picture, also one without codes.
 */
export function makeSightings() {
  let inView: { box: Read; at: number; missed: number }[] = [];
  return (raws: string[], now: number): Sighting[] => {
    // A box often has two codes for the same product; the one with the lot says more.
    const seen: Read[] = [];
    for (const raw of raws) {
      const box = readOf(raw);
      if (!box) continue;
      const at = seen.findIndex((other) => alike(other, box));
      if (at < 0) seen.push(box);
      else if (says(box) > says(seen[at])) seen[at] = box;
    }
    inView = inView.filter((view) => seen.some((box) => alike(box, view.box)) || ++view.missed < 2 || now - view.at < AWAY_MS);
    return seen.flatMap((box) => {
      const views = inView.filter((view) => alike(view.box, box));
      for (const view of views) { view.at = now; view.missed = 0; }
      if (views.some((view) => says(view.box) >= says(box))) return [];
      if (views.length) views[0].box = box;
      else inView.push({ box, at: now, missed: 0 });
      return [{ ...box, again: views.length > 0 }];
    });
  };
}

type Stock = Pick<Snapshot, 'products' | 'labels'>;
/** The product a code belongs to, from the stock on this device; with `choices` when there are several. */
export function boxOf({ products, labels }: Stock, { raw, code, lot, expiry, count }: Read): Box | null {
  const label = labels.find((l) => l.code === labelCode(raw));
  const labelled = label && products.find((p) => p.id === label.product_id);
  if (labelled) return { product: labelled, barcode: null, raw, lot: label.lot, expiry: label.expiry, count: null, label };
  const boxes = products.flatMap((product): Box[] => {
    const barcode = product.barcodes.find((b) => b.code === code);
    return barcode ? [{ product, barcode, raw, lot, expiry, count }] : [];
  });
  return boxes.length > 1 ? { ...boxes[0], choices: boxes } : boxes[0] ?? null;
}
const productsOf = (box: Box) => (box.choices ?? [box]).map((b) => b.product.id);

export type Seen = { read: Read; box: Box | null; again: boolean };
/**
 * makeSightings, with the boxes the codes belong to. A labelled box has the maker's barcode too: its label counts and
 * the barcode does not, whichever of them is readable first (`again` then says that it is the box counted before).
 */
export function makeLook() {
  const look = makeSightings();
  const labelled = new Map<number, number>(); // product → when a label of it was last in view
  const counted = new Map<number, number>(); // product → when a barcode that counted was last in view
  let strange = -Infinity; // when a label that is not on this device was last in view: its product is not known yet
  const since = (then: number | undefined, now: number) => now - (then ?? -Infinity);
  return (stock: Stock, raws: string[], now: number): Seen[] => {
    const seen = look(raws, now).map(({ again, ...read }): Seen => ({ read, again, box: boxOf(stock, read) }));
    for (const raw of raws) {
      const read = readOf(raw);
      const box = read && boxOf(stock, read);
      if (!box) { if (labelCode(raw)) strange = now; }
      else if (box.label) labelled.set(box.product.id, now);
      else for (const id of productsOf(box)) if (since(counted.get(id), now) < AWAY_MS) counted.set(id, now);
    }
    return seen.flatMap((s) => {
      if (!s.box) return [s];
      const ids = productsOf(s.box);
      if (s.box.label) return [{ ...s, again: since(counted.get(ids[0]), now) < AWAY_MS }];
      if (since(strange, now) < AWAY_MS || ids.some((id) => since(labelled.get(id), now) < SAME_BOX_MS)) return [];
      for (const id of ids) counted.set(id, now);
      return [s];
    });
  };
}

/** Why this labelled box cannot be used, in words; empty when it can. */
export function labelTrouble({ status, pieces_left }: Pick<StockLabel, 'status' | 'pieces_left'>, out: boolean): string {
  if (status === 'void') return 'This label was cancelled. Print a new one for this box, or search for the product by name.';
  if (status === 'in_transit') return 'This box comes with a transfer. Press Close, then + and Receive, and count it there.';
  if (!out) return status === 'printed' ? '' : 'This box was already received. If it is another box, it needs its own label.';
  if (status === 'printed') return 'This box was not received yet. Record it as stock in first. If it was here already, ask an admin to print a label for it with “Already in stock”.';
  return status !== 'empty' && pieces_left !== 0 ? '' : 'Invex has nothing left in this box. If there is more in it, search for the product by name.';
}

/** The same for the count of a transfer: only a box that is on its way here belongs in it. */
export const receiveTrouble = ({ status }: Pick<StockLabel, 'status'>): string => (status === 'in_transit' ? ''
  : status === 'void' ? 'This label was cancelled. Search for the product by name and count what is inside.'
  : status === 'printed' ? 'This box does not come with a transfer. If it is a delivery, record it with Stock in.'
  : 'This box is in the stock here already. Count only what came with the transfer.');

/** And for a count of what is here: a box that is not in the stock yet does not belong in it. */
export const countTrouble = ({ status }: Pick<StockLabel, 'status'>): string => (status === 'in_transit' ? 'This box comes with a transfer. Receive it first, then count.'
  : status === 'printed' ? 'This box was not received yet. Record it as stock in first, then count.'
  : '');

/** Invex refused a label: what to do now. A box on its way is never entered by its name, that would count it twice. */
export function refusedLabel({ code, message, location_name }: { code?: string; message: string; location_name?: string }, here: string): string {
  if (code === 'LABEL_IN_TRANSIT') return location_name === here ? labelTrouble({ status: 'in_transit' }, false) : `${message} If it is still here, tell an admin.`;
  return `${code === 'UNKNOWN_CODE' ? 'Invex does not know this label.' : message} Search for the product by name if this box belongs here.`;
}

/** `raw`: how it was scanned. `pack_size`: an answer to "How many inside?" that Invex does not have yet. */
export type Row = {
  key: number; product_id: number; quantity: string; error?: string; raw: string | null; pack_size: number | null;
  /** Stock out: the lot somebody chose, and what is printed on the box last shown. */
  lot: Lot | null; box: Pick<Box, 'lot' | 'expiry'> | null;
  /** Stock in: what is written on the box. `photo`: as read from a photo, and not looked at since. */
  lotNo: string; expiry: string; photo?: boolean;
  /** Somebody chose this product among those with its barcode. */
  chosen?: boolean;
  /** This line is this one box: all of it comes in, and no more than `pieces_left` goes out. */
  label?: StockLabel;
};
let lastKey = Date.now(); // not from 0: a list from before the app was closed has keys too
const sameName = (a: string | null, b: string | null) => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

/** How many pieces one scan of this barcode stands for; null when nobody has said so yet, here or in a waiting record. */
export function packOf({ product, barcode }: Pick<Box, 'product' | 'barcode'>, rows: Row[], waiting: OfflineRecord[]): number | null {
  const answers = [...rows, ...waiting.flatMap((r) => (Array.isArray(r.data?.items) ? r.data.items.map((i: any) => ({ product_id: i?.product_id, raw: i?.code, pack_size: i?.pack_size })) : []))];
  return barcode!.pack_size ?? answers.find((a) => a.pack_size && a.raw && a.product_id === product.id && parseCode(a.raw).code === barcode!.code)?.pack_size ?? null;
}

const linesOf = (rows: Row[], product: StockProduct) => rows.filter((r) => r.product_id === product.id && !r.label);
/** Stock in: the line whose date this box probably has too, when its own code has none. */
export function datedLine(rows: Row[], { product, raw, lot, expiry, label }: Box): Row | null {
  if (!product.track_expiry || !raw || expiry || label) return null;
  const mine = linesOf(rows, product);
  const line = mine.find((r) => lot && sameName(r.lotNo, lot)) ?? mine[0];
  return line?.expiry ? line : null;
}
/** The box with the date of that line. */
export const withDate = (box: Box, line: Pick<Row, 'expiry' | 'lotNo' | 'photo'>): Box => ({ ...box, expiry: line.expiry, lot: box.lot ?? (line.lotNo.trim() || null), photo: line.photo });

/**
 * The list with this box on it: one more (or one pack more) of an item that is there, else a new line on top. What comes
 * in with another expiry date is another line. `asked`: somebody just said how many are inside. `apart`: somebody said that
 * its date is not the one on the list. `counting`: a transfer is received. A line per lot that a code names, no dates to enter, and a
 * labelled box starts without a number: nobody may know yet how many should be in it. `whole`: a labelled box is sent, not used from.
 * `pieces`: how many it is, when that is not what the box holds (piecesApart); 0 leaves the number empty.
 */
export function addBox(rows: Row[], box: Box, { out, pack = 1, asked = false, apart = false, counting = false, whole = false, pieces = box.raw ? pack * (box.count || 1) : 1 }: {
  out: boolean; pack?: number; asked?: boolean; apart?: boolean; counting?: boolean; whole?: boolean; pieces?: number;
}): Row[] {
  const { product, raw, lot, expiry, label } = box;
  const mine = label || apart ? [] : linesOf(rows, product);
  const same = counting ? mine.find((r) => sameName(r.lotNo, lot))
    : out ? mine.find((r) => r.lot && lot && sameName(r.lot.lot, lot)) ?? mine.find((r) => !r.lot) ?? (lot ? undefined : mine[0])
    : !product.track_expiry ? mine[0]
    : expiry ? mine.find((r) => r.expiry === expiry && sameName(r.lotNo, lot))
    : raw ? mine[0] : undefined; // picked by name: the date can differ
  const onBox = out && (lot || expiry) ? { lot, expiry } : null;
  if (!same && counting) {
    const { pieces: _pieces, pieces_left: _left, ...blind } = label ?? {} as StockLabel;
    return [{
      key: ++lastKey, product_id: product.id, quantity: label ? '' : String(pieces), raw, label: label && blind, pack_size: asked ? pack : null, lot: null, box: null,
      lotNo: lot ?? '', expiry: expiry ?? '', chosen: box.chosen,
    }, ...rows];
  }
  if (!same) {
    const dated = !out && product.track_expiry;
    return [{
      key: ++lastKey, product_id: product.id, quantity: String((!label ? pieces || null : !out ? label.pieces : whole ? label.pieces_left : pieces) ?? ''), raw, label, pack_size: asked ? pack : null, lot: null, box: label ? null : onBox,
      lotNo: (dated && lot) || '', expiry: (dated && expiry) || '', photo: dated && (box.photo ?? (!raw && !!(lot || expiry))), chosen: box.chosen,
    }, ...rows];
  }
  return rows.map((r) => (r !== same ? r : {
    ...r, quantity: String((Math.floor(Number(r.quantity)) || 0) + pieces), error: undefined, box: onBox ?? r.box, chosen: r.chosen || box.chosen,
    ...(asked ? { raw, pack_size: pack } : { raw: r.raw ?? raw }),
  }));
}

/** How many go to a line of their own with a box of so many pieces: fewer when somebody typed that this line has fewer, 0 when it has no number. */
export const piecesApart = (rows: Row[], key: number, pieces: number) => Math.min(Math.floor(Number(rows.find((r) => r.key === key)?.quantity ?? pieces)) || 0, pieces);

/** The list with this many pieces less on that line; without any left, without the line. */
export const takeOff = (rows: Row[], key: number, pieces: number): Row[] => rows.flatMap((r) => {
  const left = (Math.floor(Number(r.quantity)) || 0) - pieces;
  return r.key !== key ? r : left > 0 ? { ...r, quantity: String(left), error: undefined } : [];
});

/** The lot printed on the box, when Invex has pieces of it here. */
export const lotOf = ({ product, lot }: Pick<Box, 'product' | 'lot'>) => product.lots.find((l) => !!lot && sameName(l.lot, lot)) ?? null;

/** Past its date, by what is printed on the box or by what Invex knows about its lot. */
export function isPast(box: Box) {
  const expiry = box.expiry ?? lotOf(box)?.expiry;
  return box.product.track_expiry && !!expiry && expiry < today();
}
