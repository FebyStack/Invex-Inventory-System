import type { Lot, OfflineRecord, OpenTransfer, Pieces, RestockOrder, Snapshot, StockLabel, StockProduct } from './db';

// The stock rules the device needs to show the right numbers before a record is sent. The server has the last word.

export type Reason = 'used' | 'damaged' | 'expired' | 'other';

/** Today as YYYY-MM-DD on this device, to compare with expiry dates. */
export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
/** The day in Manila, by which the server chooses what is counted. */
export const manilaDay = (at?: string) => (at ? new Date(at) : new Date()).toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
export const isExpired = (lot: Pick<Lot, 'expiry'>) => !!lot.expiry && lot.expiry < today();
/** The server names a lot without a number after its date. */
export const lotName = (lot: string | undefined, expiry: string) => lot?.trim() || `EXP ${expiry}`;
/** Tells the lots of one product apart, also those made on this device that have no id yet. */
export const lotKey = (lot: Lot) => String(lot.id ?? `new ${lot.lot}`);

/** The products matching every word of `query` in name, strength or code; the ones that start with it come first. */
export function findProducts(products: StockProduct[], query: string) {
  const q = query.trim().toLowerCase();
  const words = q.split(/\s+/);
  return products
    .filter((p) => words.every((w) => `${p.name} ${p.strength ?? ''}`.toLowerCase().includes(w) || p.sku.toLowerCase().includes(w)))
    .sort((a, b) => Number(b.sku.toLowerCase() === q) - Number(a.sku.toLowerCase() === q)
      || Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q)));
}

const sameName = (a: string, b: string) => a.toLowerCase() === String(b).toLowerCase();
const byExpiry = (a: Lot, b: Lot) => (a.expiry ?? '9999').localeCompare(b.expiry ?? '9999');

/** The lots `quantity` pieces come from when nobody picked one, in the server's order: the first to expire first. Without numbers, only that one. */
export function pickLots(product: StockProduct, quantity: number, reason: Reason): { lot: Lot; quantity: number }[] {
  const all = product.lots.filter((lot) => lot.quantity !== 0).sort(byExpiry);
  const past = all.filter(isExpired);
  const good = all.filter((lot) => !isExpired(lot));
  // Where expiry is not tracked, a lot past its date is only the last choice.
  const usable = reason === 'expired' ? past : reason === 'damaged' ? all : product.track_expiry ? good : [...good, ...past];
  const picked: { lot: Lot; quantity: number }[] = [];
  let left = quantity;
  for (const lot of usable) {
    if (left <= 0) break;
    const take = Math.min(left, lot.quantity ?? left);
    picked.push({ lot, quantity: take });
    left -= take;
  }
  return picked;
}

type Stock = Pick<Snapshot, 'products' | 'restock_orders' | 'labels' | 'transfers' | 'counts'>;
/** What nobody may know stays unknown, whatever comes to it. */
const plus = (has: Pieces, more: number) => (has === null ? null : has + more);

/**
 * `stock` after `records`, in order. Records of a kind or shape this version does not know change nothing.
 * `approves`: this person's own write-offs move stock at once; anyone else's wait for an admin.
 */
export function applyRecords<T extends Stock>(stock: T, records: OfflineRecord[], approves: boolean): T {
  const products = new Map<number, StockProduct>();
  const labels = new Map<string, StockLabel>();
  const gone = new Set<string>(); // labels of boxes that were sent to another site
  let orders: RestockOrder[] | null = null;
  let transfers: OpenTransfer[] | null = null;
  const counted = new Set<number>(); // tasks of today
  const productOf = (id: unknown) => {
    const found = products.get(id as number) ?? stock.products.find((p) => p.id === id);
    if (!found) return null;
    const copy = products.get(found.id) ?? { ...found, lots: found.lots.map((lot) => ({ ...lot })) };
    products.set(found.id, copy);
    return copy;
  };
  const labelOf = (code: string) => {
    const found = labels.get(code) ?? stock.labels.find((l) => l.code === code);
    if (!found) return null;
    const copy = labels.get(code) ?? { ...found };
    labels.set(code, copy);
    return copy;
  };
  /** What arrives fills the oldest orders first, not one that was placed later. */
  const arrive = (productId: number, quantity: number, madeAt: string) => {
    let left = quantity;
    orders = (orders ?? stock.restock_orders).map((o) => {
      const take = o.product_id === productId && isOpen(o) && Date.parse(o.ordered_at) <= Date.parse(madeAt) ? Math.min(left, o.quantity - o.received) : 0;
      left -= take;
      return take > 0 ? { ...o, received: o.received + take } : o;
    });
  };

  /** Takes a transfer off the list; false when it is not on it. */
  const close = (id: number) => {
    const open = transfers ?? stock.transfers;
    if (!open.some((t) => t.id === id)) return false;
    transfers = open.filter((t) => t.id !== id);
    return true;
  };

  for (const { kind, data, made_at } of records) {
    if (!Array.isArray(data?.items)) continue;
    const received = kind === 'transfer_receive';
    if (received && data.transfer_id && !close(data.transfer_id)) continue; // somebody else received it meanwhile
    if (kind === 'transfer_send' && data.request_id) close(data.request_id);
    for (const item of data.items) {
      if (kind === 'count') {
        const product = productOf(item?.product_id);
        if (!product) continue;
        if (manilaDay(made_at) === stock.counts.day) counted.add(product.id);
        // Invex sends the new numbers with its answer. Until then the old one would say how many it expected.
        product.on_hand = null;
        for (const lot of product.lots) lot.quantity = null;
        for (const { code, product_id, status } of stock.labels) if (product_id === product.id && status === 'in_stock') Object.assign(labelOf(code)!, { pieces: null, pieces_left: null });
        continue;
      }
      const label = item?.label_code ? labelOf(item.label_code) : null;
      if (item?.label_code && (!label || label.product_id !== item.product_id)) continue; // an admin looks at it
      if (kind === 'stock_in' || received) {
        const quantity = label && !received ? label.status === 'printed' && label.pieces : Number(item?.quantity); // a box counts once
        const product = quantity && quantity > 0 && productOf(item.product_id);
        if (!product) continue;
        product.on_hand = plus(product.on_hand, quantity);
        if (!received) arrive(product.id, quantity, made_at);
        // The server knows the lots of a transfer; until it answers, only those of labelled boxes are known here.
        const expiry = label?.expiry ?? item.expiry;
        let name = expiry ? lotName(label?.lot ?? item.lot, expiry) : null;
        const known = product.on_hand === null ? null : quantity;
        if (name) {
          const same = product.lots.filter((l) => sameName(l.lot, name!));
          const dated = `${name} (${expiry})`; // what it is called when its name is taken by one with another date
          const lot = [...same, ...product.lots.filter((l) => sameName(l.lot, dated))].find((l) => l.expiry === expiry)
            ?? same.find((l) => l.quantity === 0); // an empty lot takes the date
          if (lot) name = lot.lot;
          else if (same.length) name = dated;
          if (lot) Object.assign(lot, { expiry, quantity: plus(lot.quantity, quantity) });
          else product.lots.push({ id: null, lot: name, expiry, quantity: known });
        }
        if (label) Object.assign(label, { status: 'in_stock', pieces: known, pieces_left: known, lot: name ?? label.lot, expiry: expiry ?? null });
      } else if (kind === 'transfer_send' || (kind === 'stock_out' && (approves || data.reason === 'used' || data.reason === 'other'))) {
        const quantity = label ? Math.min(Number(item.quantity), label.status === 'in_stock' ? label.pieces_left ?? Infinity : 0) : Number(item?.quantity);
        const product = quantity > 0 && productOf(item.product_id);
        if (!product || product.on_hand === null) continue;
        const has = product.lots as (Lot & { quantity: number })[]; // known together with on_hand
        product.on_hand = Math.max(0, product.on_hand - quantity);
        const from = label ? label.lot : item.lot;
        const named = has.find((l) => (item.batch_id ? l.id === item.batch_id : !!from && sameName(l.lot, from)));
        const first = named ? Math.min(named.quantity, quantity) : 0;
        if (named) named.quantity -= first;
        for (const { lot, quantity: take } of pickLots(product, quantity - first, data.reason ?? 'used')) lot.quantity! -= take;
        // More than that was taken: pieces in no lot, then whatever lots are left.
        let over = has.reduce((sum, l) => sum + l.quantity, 0) - product.on_hand;
        for (const lot of [...has].sort(byExpiry)) {
          const take = Math.max(0, Math.min(over, lot.quantity));
          lot.quantity -= take;
          over -= take;
        }
        if (label && !(label.pieces_left! -= quantity)) {
          label.status = 'empty';
          if (kind === 'transfer_send') gone.add(label.code); // the whole box travels, and its label with it
        }
      }
    }
  }
  if (!products.size && !transfers) return stock;
  return {
    ...stock,
    products: stock.products.map((p) => { const c = products.get(p.id); return c ? { ...c, lots: c.lots.filter((lot) => lot.quantity !== 0) } : p; }),
    labels: stock.labels.filter((l) => !gone.has(l.code)).map((l) => labels.get(l.code) ?? l),
    restock_orders: orders ?? stock.restock_orders,
    transfers: transfers ?? stock.transfers,
    ...(counted.size && { counts: { ...stock.counts, items: stock.counts.items.map((i) => ({ ...i, done: i.done || counted.has(i.product_id) })) } }),
  };
}

/** The transfers on their way here with one of these products. */
export const onItsWay = (transfers: OpenTransfer[], product_ids: number[]) =>
  transfers.filter((t) => t.status === 'in_transit' && t.items.some((i) => product_ids.includes(i.product_id)));

// ---- The restock list, as the server makes it (GET /api/restock) ----

export type Levels = { low_level: number; fill_level: number };
export type RestockRow = Levels & {
  product: Pick<StockProduct, 'id' | 'name' | 'strength' | 'sku' | 'unit_of_measure' | 'photo_version'>; location_id: number; location_name: string;
  /** `on_hand` counts the `expired` pieces too; they do not count for the list. */
  on_hand: Pieces; expired: Pieces; on_order: number; amount: Pieces;
  /** `late`: it was ordered, the expected day passed, and it is still low. */
  state: 'late' | 'to_order' | 'ordered';
  /** The open order that is expected last: `received` of the `ordered` pieces are here. */
  order_id: number | null; ordered: number | null; received: number | null; expected_date: string | null; ordered_by: string | null;
  /** On their way here from another site; nobody here knows how much of it. */
  transfers: Pick<OpenTransfer, 'id' | 'from' | 'sent_at'>[];
};

/** An order that is still to come, whether its item is on the list or not. */
export type OpenOrder = Pick<RestockRow, 'product' | 'location_id' | 'location_name'> & Pick<RestockOrder, 'id' | 'quantity' | 'received' | 'expected_date'>;

/** Still to come, as invex.open_restock_orders says it: 14 days after the expected day nobody waits for it any more. */
const isOpen = (o: RestockOrder) => o.received < o.quantity && Date.parse(o.expected_date) > Date.parse(today()) - 14 * 864e5;
export const openOrders = ({ products, restock_orders, site }: Pick<Snapshot, 'products' | 'restock_orders' | 'site'>): OpenOrder[] =>
  restock_orders.filter(isOpen).sort((a, b) => a.expected_date.localeCompare(b.expected_date)).flatMap((o) => {
    const product = products.find((p) => p.id === o.product_id);
    return product ? [{ ...o, product, location_id: site.id, location_name: site.name }] : [];
  });

/** `usable`: pieces that have not expired. */
export const isLow = ({ low_level, fill_level }: Levels, usable: number) => Number(fill_level) > 0 && usable <= Number(low_level);
export const expiredOf = (product: StockProduct) => product.lots.filter(isExpired).reduce((sum, l) => sum + (l.quantity ?? 0), 0);
/** Nobody can say whether these are low before they are counted. */
export const toCount = ({ products, counts }: Pick<Snapshot, 'products' | 'counts'>) => products.filter((p) => p.on_hand === null && p.fill_level > 0 && !isCounted(counts, p.id));
/** Counted today: when its number is null, that count still waits on this device. */
export const isCounted = (counts: Snapshot['counts'], id: number) => counts.items.some((i) => i.product_id === id && i.done);

export function restockList({ products, restock_orders, transfers, site }: Pick<Snapshot, 'products' | 'restock_orders' | 'transfers' | 'site'>): RestockRow[] {
  const order: RestockRow['state'][] = ['late', 'to_order', 'ordered'];
  return products.flatMap((product): RestockRow[] => {
    if (product.on_hand === null) return []; // toCount
    const expired = expiredOf(product);
    const usable = product.on_hand - expired;
    if (!isLow(product, usable)) return [];
    const open = restock_orders.filter((o) => o.product_id === product.id && isOpen(o)).sort((a, b) => a.expected_date.localeCompare(b.expected_date));
    const last = open.at(-1);
    const on_order = open.reduce((sum, o) => sum + o.quantity - o.received, 0);
    return [{
      product, location_id: site.id, location_name: site.name, low_level: product.low_level, fill_level: product.fill_level,
      on_hand: product.on_hand, expired, on_order, amount: Math.max(0, product.fill_level - usable - on_order),
      state: !last ? 'to_order' : last.expected_date >= today() ? 'ordered' : 'late',
      order_id: last?.id ?? null, ordered: last?.quantity ?? null, received: last?.received ?? null, expected_date: last?.expected_date ?? null, ordered_by: null,
      transfers: onItsWay(transfers, [product.id]).map(({ id, from, sent_at }) => ({ id, from, sent_at })),
    }];
  }).sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || a.product.name.localeCompare(b.product.name));
}

/** The stock that an older Invex (`version` of its database, see db.ts) kept on this device, until the next sync replaces it. */
export function fromOlder(stock: any, version: number): Snapshot {
  const now = { ...stock, counts: { day: '', items: [] }, etag: null };
  if (version >= 4) return now;
  now.transfers = [];
  if (version >= 3) return now;
  // Before labels and levels.
  return { ...now, restock_orders: [], labels: [], products: stock.products.map(({ low, ...p }: any) => ({ ...p, low_level: low ?? 0, fill_level: 2 * (low ?? 0) })) };
}
