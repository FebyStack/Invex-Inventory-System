import { parseCode, type Parsed } from './barcode.ts';
import type { Barcode, Lot, OfflineRecord, Snapshot, StockLabel, StockProduct } from './offline/db';
import { today } from './offline/stock.ts';

// What a scanned box does to the list of a record being made. No screen and no camera in here.

/** A box somebody showed to Invex. `raw` is the code as scanned; null when it was known by its photo or its name. */
export type Box = Pick<Parsed, 'lot' | 'expiry' | 'count'> & { product: StockProduct; raw: string | null; barcode: Barcode | null; /** Its Invex label. */ label?: StockLabel };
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
/** The product a code belongs to, from the stock on this device. */
export function boxOf({ products, labels }: Stock, { raw, code, lot, expiry, count }: Read): Box | null {
  const label = labels.find((l) => l.code === labelCode(raw));
  const labelled = label && products.find((p) => p.id === label.product_id);
  if (labelled) return { product: labelled, barcode: null, raw, lot: label.lot, expiry: label.expiry, count: null, label };
  for (const product of products) {
    const barcode = product.barcodes.find((b) => b.code === code);
    if (barcode) return { product, barcode, raw, lot, expiry, count };
  }
  return null;
}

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
      else if (since(counted.get(box.product.id), now) < AWAY_MS) counted.set(box.product.id, now);
    }
    return seen.flatMap((s) => {
      if (!s.box) return [s];
      const { id } = s.box.product;
      if (s.box.label) return [{ ...s, again: since(counted.get(id), now) < AWAY_MS }];
      if (since(strange, now) < AWAY_MS || since(labelled.get(id), now) < SAME_BOX_MS) return [];
      counted.set(id, now);
      return [s];
    });
  };
}

/** Why this labelled box cannot be used, in words; empty when it can. */
export function labelTrouble({ status, pieces_left }: Pick<StockLabel, 'status' | 'pieces_left'>, out: boolean): string {
  if (status === 'void') return 'This label was cancelled. Print a new one for this box, or search for the product by name.';
  if (!out) return status === 'printed' ? '' : 'This box was already received. If it is another box, it needs its own label.';
  if (status === 'printed') return 'This box was not received yet. Record it as stock in first. If it was here already, ask an admin to print a label for it with “Already in stock”.';
  return pieces_left > 0 ? '' : 'Invex has nothing left in this box. If there is more in it, search for the product by name.';
}

/** `raw`: how it was scanned. `pack_size`: an answer to "How many inside?" that Invex does not have yet. */
export type Row = {
  key: number; product_id: number; quantity: string; error?: string; raw: string | null; pack_size: number | null;
  /** Stock out: the lot somebody chose, and what is printed on the box last shown. */
  lot: Lot | null; box: Pick<Box, 'lot' | 'expiry'> | null;
  /** Stock in: what is written on the box. */
  lotNo: string; expiry: string;
  /** This line is this one box: all of it comes in, and no more than `pieces_left` goes out. */
  label?: StockLabel;
};
let lastKey = 0;
const sameName = (a: string | null, b: string | null) => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

/** How many pieces one scan of this barcode stands for; null when nobody has said so yet, here or in a waiting record. */
export function packOf(barcode: Barcode, rows: Row[], waiting: OfflineRecord[]): number | null {
  const answers = [...rows, ...waiting.flatMap((r) => (Array.isArray(r.data?.items) ? r.data.items.map((i: any) => ({ raw: i?.code, pack_size: i?.pack_size })) : []))];
  return barcode.pack_size ?? answers.find((a) => a.pack_size && a.raw && parseCode(a.raw).code === barcode.code)?.pack_size ?? null;
}

/**
 * The list with this box on it: one more (or one pack more) of an item that is there, else a new line on top. What comes
 * in with another expiry date is another line. `asked`: somebody just said how many are inside.
 */
export function addBox(rows: Row[], box: Box, { out, pack = 1, asked = false }: { out: boolean; pack?: number; asked?: boolean }): Row[] {
  const { product, raw, lot, expiry, label } = box;
  const pieces = raw ? pack * (box.count || 1) : 1;
  const mine = label ? [] : rows.filter((r) => r.product_id === product.id && !r.label);
  const same = out ? mine.find((r) => r.lot && lot && sameName(r.lot.lot, lot)) ?? mine.find((r) => !r.lot) ?? (lot ? undefined : mine[0])
    : !product.track_expiry ? mine[0]
    : expiry ? mine.find((r) => r.expiry === expiry && sameName(r.lotNo, lot))
    : raw ? mine[0] : undefined; // picked by name: the date can differ
  const onBox = out && (lot || expiry) ? { lot, expiry } : null;
  if (!same) {
    const dated = !out && product.track_expiry;
    return [{
      key: ++lastKey, product_id: product.id, quantity: String(label && !out ? label.pieces : pieces), raw, label, pack_size: asked ? pack : null, lot: null, box: label ? null : onBox,
      lotNo: (dated && lot) || '', expiry: (dated && expiry) || '',
    }, ...rows];
  }
  return rows.map((r) => (r !== same ? r : {
    ...r, quantity: String((Math.floor(Number(r.quantity)) || 0) + pieces), error: undefined, box: onBox ?? r.box,
    ...(asked ? { raw, pack_size: pack } : { raw: r.raw ?? raw }),
  }));
}

/** The lot printed on the box, when Invex has pieces of it here. */
export const lotOf = ({ product, lot }: Pick<Box, 'product' | 'lot'>) => product.lots.find((l) => !!lot && sameName(l.lot, lot)) ?? null;

/** Past its date, by what is printed on the box or by what Invex knows about its lot. */
export function isPast(box: Box) {
  const expiry = box.expiry ?? lotOf(box)?.expiry;
  return box.product.track_expiry && !!expiry && expiry < today();
}
