import type { Entry, Snapshot, StockProduct } from './db';

// Is something entered twice, as two records? The device looks at what it knows: what waits here, and what the site recorded lately, also of
// others. So it can ask without a connection. The server looks again at what everybody sent (backend/services/entered.js): keep the two the same.

type Item = { product_id: number; name?: string; quantity?: number | null; label_code?: string | string[] | null; expiry?: string | string[] | null };
/** A record that is known already. `by`: null when nobody knows. `to`: the site it was sent to. */
export type Recent = { id: string; kind: string; made_at: string; by: string | null; to: number | null; items: Item[] };
/** `lines` of the list on the screen say the same as this record. `here`: it waits on this device. */
export type Twice = Recent & { lines: number[]; here?: boolean };

const HOUR = 3_600_000;
/** One product with the same number, this close together, may be the same. A whole list of two or more products: half a day. */
const NEAR = HOUR;
const LIST = 12 * HOUR;
const KINDS = new Set(['stock_in', 'stock_out', 'transfer_send']);

type Sum = { quantity: number; lines: number[]; label_code: Set<string>; expiry: Set<string> };
/** Each product of these items: how many together, on which lines, and what is known about the boxes. */
function sumUp(items: (Item | null)[]) {
  const products = new Map<number, Sum>();
  items.forEach((item, at) => {
    if (!item?.product_id) return;
    const sum = products.get(item.product_id) ?? { quantity: 0, lines: [], label_code: new Set(), expiry: new Set() };
    sum.quantity += Number(item.quantity) || 0;
    sum.lines.push(at);
    for (const field of ['label_code', 'expiry'] as const) for (const value of [item[field] ?? []].flat()) if (value) sum[field].add(value);
    products.set(item.product_id, sum);
  });
  return products;
}
/** A box with a label comes in once by its label, so it is not looked at, on either side. */
const loose = (kind: string, items: (Item | null)[]) => items.map((item) => (kind === 'stock_in' && [item?.label_code ?? []].flat().some(Boolean) ? null : item));
/** Both say it, and never the same: two different boxes. */
const apart = (a: Set<string>, b: Set<string>) => a.size > 0 && b.size > 0 && ![...a].some((value) => b.has(value));

/** The records of `others` that may be the same as this one. */
export function sameAs<R extends Recent>({ kind, to, made_at, items }: Pick<Recent, 'kind' | 'made_at' | 'items'> & { to?: number | null }, others: R[]): (R & { lines: number[] })[] {
  const mine = sumUp(loose(kind, items));
  return others.flatMap((other) => {
    const between = Math.abs(Date.parse(other.made_at) - Date.parse(made_at));
    if (other.kind !== kind || between > LIST || (kind === 'transfer_send' && other.to !== to)) return [];
    const theirs = sumUp(loose(kind, other.items));
    const same = [...mine].filter(([id, a]) => {
      const b = theirs.get(id);
      return b && a.quantity === b.quantity && a.quantity > 0 && !apart(a.label_code, b.label_code) && !(kind === 'stock_in' && apart(a.expiry, b.expiry));
    });
    if (!same.length || (between > NEAR && (same.length < 2 || same.length < mine.size))) return [];
    return [{ ...other, lines: same.flatMap(([, a]) => a.lines).sort((a, b) => a - b) }];
  });
}

const nameOf = ({ name, strength }: StockProduct) => [name, strength].filter(Boolean).join(' ');
/** Records of this device as others see them. */
const asRecent = (entries: Entry[], products: StockProduct[]) => entries.map(({ record }) => ({
  id: record.id, kind: record.kind, made_at: record.made_at, by: record.made_as ?? null, to: record.data?.to_location_id ?? null,
  items: (Array.isArray(record.data?.items) ? record.data.items as Item[] : []).map((item) => ({ ...item, name: products.filter((p) => p.id === item?.product_id).map(nameOf)[0] })),
}));

/** What this list may be the same as, the newest first. `told`: the ids of what somebody saw already, and said that this is something else. */
export function enteredBefore({ snapshot, waiting }: { snapshot: Snapshot | null; waiting: Entry[] }, kind: string, site: number, data: { to_location_id?: number; items?: Item[] }, told: string[]): Twice[] {
  if (!KINDS.has(kind) || !data.items) return [];
  const here = asRecent(waiting.filter((e) => !e.undo && e.record.location_id === site), snapshot?.products ?? []).map((r) => ({ ...r, here: true }));
  const known: Omit<Twice, 'lines'>[] = [...here, ...(snapshot?.site.id === site ? snapshot.recent ?? [] : [])];
  return sameAs({ kind, to: data.to_location_id ?? null, made_at: new Date().toISOString(), items: data.items }, known.filter((r) => !told.includes(r.id)))
    .sort((a, b) => Date.parse(b.made_at) - Date.parse(a.made_at));
}

/** The stock kept here also knows what was sent just now, until the next one of Invex replaces it. */
export const remember = (stock: Snapshot, sent: Entry[]): Snapshot => ({ ...stock, recent: [...asRecent(sent.filter((e) => e.record.location_id === stock.site.id), stock.products), ...stock.recent ?? []] });
