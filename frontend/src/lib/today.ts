import { fmtDay, fmtRecent, fullName } from './format.ts';
import { tasksOf } from './counts.ts';
import type { ExpiredLot } from './expired';
import type { Entry, Snapshot } from './offline/db';
import { isExpired, manilaDay, restockList, type RestockRow } from './offline/stock.ts';
import type { Capability } from './session';
import { amountOf, incomingOf, isSender, isToDo, requestsOf, type Transfer } from './transfers.ts';

// Today, the first page on a phone: one card per task. No screen in here.

export type Kind = 'records' | 'transfer' | 'count' | 'review' | 'low' | 'expired' | 'soon';
export type Card = {
  key: string; kind: Kind; title: string; text: string; /** What is in a transfer, one line each. */ items?: string[]; /** The words on its one button. */ button: string; product?: RestockRow['product'];
  /** Where the button leads. Without it, and without a `lot`, it shows what waits on this device. */ to?: string;
  /** That page needs the stock of this site on the device. */ site?: number;
  /** The button puts all of this lot on a stock out. */ lot?: ExpiredLot;
};

/** Of one kind; the rest is behind one more card. */
const MOST = 10;
const SOON_DAYS = 30;
const DAY_MS = 86_400_000;

function limited(cards: Card[], more: (n: number) => Omit<Card, 'key' | 'kind'>): Card[] {
  const left = cards.length - MOST;
  return left > 0 ? [...cards.slice(0, MOST), { key: `more ${cards[0].kind}`, kind: cards[0].kind, ...more(left) }] : cards;
}
const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

type Sources = {
  can: (capability: Capability) => boolean; shared: boolean; /** ownerId() */ me: number;
  /** This device's stock, with the waiting records counted. */ stock: Snapshot | null; waiting: Entry[];
  /** From the server; null while it did not answer. Then the device's own stock says what it can. */
  transfers: Transfer[] | null; expired: ExpiredLot[] | null; /** How many wait. */ reviews: number | null;
};

/**
 * What this person has to do, the most urgent first. A product that is still to be counted today has one card, and it says only
 * that: every other card about it would tell how many there should be, by its text, its place, or by being there at all. The
 * device does not know those numbers (null), so nothing here has to look at them.
 */
export function todayCards({ can, shared, me, stock, waiting, transfers, reviews, expired }: Sources): Card[] {
  const moves = can('stock.move');
  const known = stock?.products.filter((p) => p.on_hand !== null) ?? [];
  const at = can('sites.all') && stock ? ` at ${stock.site.name}` : '';

  const trouble = waiting.filter((e) => e.user_id === me && e.message);
  const records: Card[] = trouble.length ? [{
    key: 'records', kind: 'records', title: `${n(trouble.length, 'record needs', 'records need')} you`, button: 'Look at it',
    text: shared ? 'Invex did not take it yet. Press Sync now, and tell an admin when it stays.' : trouble.length === 1 ? `${trouble[0].label.title}: ${trouble[0].message}` : 'Invex did not take them yet. See why.',
  }] : [];

  const lotsOf = (wanted: (expiry: string) => boolean) => known.flatMap((product) => product.lots
    .filter((l) => l.expiry && l.quantity && wanted(l.expiry)).map((lot) => ({ product, lot, expiry: lot.expiry! })))
    .sort((a, b) => a.expiry.localeCompare(b.expiry) || a.product.name.localeCompare(b.product.name));

  const low = !stock || !moves ? [] : restockList(stock).filter((r) => r.state !== 'ordered').map((r): Card => ({
    key: `low ${r.product.id}`, kind: 'low', product: r.product, title: `${fullName(r.product)} is ${r.on_hand ? 'running low' : 'out of stock'}`,
    text: [r.on_hand ? `${r.on_hand} left${at}${r.expired ? `, ${r.expired} of them expired` : ''}.` : `Nothing is left${at}.`,
      r.state === 'late' && `What was ordered for ${fmtDay(r.expected_date)} is not here yet.`,
      r.transfers.length > 0 && `Some is on its way from ${r.transfers[0].from.name}.`].filter(Boolean).join(' '),
    ...(can('restock.order') && !shared ? { button: 'Order it', to: `/restock?order=${r.product.id}` } : { button: 'See the restock list', to: '/restock' }),
  }));

  // Recorded on this device, not sent yet: the pieces are here until an admin agrees, but the task is done.
  const reported = waiting.filter(({ record: r }) => r.kind === 'stock_out' && r.data?.reason === 'expired' && r.location_id === stock?.site.id)
    .flatMap(({ record: r }) => r.data.items.map((i: { product_id: number }) => i.product_id));
  const past: ExpiredLot[] = expired ?? lotsOf((expiry) => isExpired({ expiry })).map(({ product, lot, expiry }) => ({
    id: lot.id!, product_id: product.id, location_id: stock!.site.id, batch_no: lot.lot, expiry, quantity: lot.quantity, reported: 0, left: lot.quantity, product_name: fullName(product), location_name: stock!.site.name,
  }));
  const limit = manilaDay(new Date(Date.now() + SOON_DAYS * DAY_MS).toISOString());
  const lots = shared ? '/stock' : '/lots';

  return [
    ...records,
    ...(can('transfers.move') ? limited(transfers ? transfers.filter(isToDo).map((t) => fromServer(t, stock?.site.id)).sort((a, b) => STEPS.indexOf(a.button) - STEPS.indexOf(b.button)) : fromDevice(stock, waiting, shared ? null : me, can('transfers.manage')),
      (left) => ({ title: n(left, 'more transfer', 'more transfers'), text: 'They wait for you too.', button: 'See all transfers', to: '/transfers' })) : []),
    ...(can('stock.count') && stock ? limited((tasksOf(stock) ?? []).filter((t) => !t.done).map(({ product }) => (
      { key: `count ${product.id}`, kind: 'count', product, title: `Count ${fullName(product)}`, text: `Count every piece${at}.`, button: 'Count it', to: `/scan/count/${product.id}` })),
    (left) => ({ title: `${left} more to count`, text: 'They are on the list for today.', button: 'See the whole list', to: '/counts' })) : []),
    ...(can('reviews.decide') && !shared && reviews ? [
      { key: 'review', kind: 'review' as const, title: `${n(reviews, 'record waits', 'records wait')} for a decision`, text: 'Look at what happened, then agree or refuse.', button: 'Review', to: '/reviews' }] : []),
    ...limited(low, (left) => ({ title: `${n(left, 'more is', 'more are')} running low`, text: 'They are on the restock list.', button: 'See the whole list', to: '/restock' })),
    ...(moves ? limited(past.flatMap((lot): Card[] => {
      const product = known.find((p) => p.id === lot.product_id);
      return !product || !lot.left || reported.includes(product.id) ? [] : [{
        key: `expired ${product.id} ${lot.batch_no}`, kind: 'expired', product, lot, title: `${fullName(product)} has expired`,
        text: `Lot ${lot.batch_no}, ${lot.left} left${at}, expired ${fmtDay(lot.expiry)}. Take it off the shelf.`, button: 'Record as expired',
      }];
    }), (left) => ({ title: `${n(left, 'more lot has', 'more lots have')} expired`, text: 'Take them off the shelf too.', button: 'See the whole list', to: lots })) : []),
    ...(moves ? limited(lotsOf((expiry) => !isExpired({ expiry }) && expiry <= limit).map(({ product, lot, expiry }) => ({
      key: `soon ${product.id} ${lot.lot}`, kind: 'soon', product, title: `${fullName(product)} expires soon`, text: `Lot ${lot.lot}, ${lot.quantity} left${at}, expires ${fmtDay(expiry)}. Use it first.`, button: 'See the product', to: `/products/${product.id}`,
    })), (left) => ({ title: `${n(left, 'more lot expires', 'more lots expire')} soon`, text: 'Use them first.', button: 'See the whole list', to: lots })) : []),
  ];
}

/** "12 × Gloves", one line each; without a number that this person may not know. */
const itemsOf = (lines: string[]) => (lines.length > 5 ? [...lines.slice(0, 4), `and ${lines.length - 4} more`] : lines);
const sentLine = (at: string | null, by?: string | null) => `${at ? `Sent ${fmtRecent(Date.parse(at))}${by ? ` by ${by}` : ''}. ` : ''}Count what came.`;
const askedLine = (note: string | null) => (note ? `They wrote: “${note}”` : 'Look if you can spare it.');

/** The transfers in this order, as fromDevice() has them. */
const STEPS = ['Receive', 'Send it', 'Open the transfer'];
/** `here`: the site of this device. An admin has the transfers of all of them. */
function fromServer(t: Transfer, here?: number): Card {
  const card = { key: `transfer ${t.id}`, kind: 'transfer' as const, items: itemsOf(t.items.map(amountOf)) };
  if (t.actions.includes('receive') || t.actions.includes('override')) return { ...card, title: `Receive from ${t.from.name}`, text: `${t.to.id === here ? '' : `For ${t.to.name}. `}${sentLine(t.sent_at, t.sent_by)}`, button: 'Receive', to: `/scan/receive/${t.id}`, site: t.to.id };
  if (t.actions.includes('send')) return { ...card, title: `${t.to.name} asks for stock`, text: `${t.from.id === here ? '' : `For ${t.from.name} to send. `}${askedLine(t.note)}`, button: 'Send it', to: `/scan/send/${t.id}`, site: t.from.id };
  const back = t.status === 'cancelling';
  // An admin decides about these, and nobody has decided yet. Without a number: to be counted first.
  const missing = t.items.filter((i) => !i.outcome && (i.missing || i.sent === null)).map((i) => (i.missing ? `${i.missing} × ${i.product_name}` : i.product_name));
  return { ...card, ...(!back && { items: itemsOf(missing) }), title: back ? `Is it back at ${t.from.name}?` : 'Pieces are missing', button: 'Open the transfer', to: `/transfers/${t.id}`,
    text: back ? `The transfer to ${t.to.name} was cancelled on its way.` : `From ${t.from.name} to ${t.to.name}. Say what became of them.` };
}

/** Nobody sends what they asked for, and only an admin (`manages`) counts what they sent. `who`: null on a shared device, where it is known after the name. */
function fromDevice(stock: Snapshot | null, waiting: Entry[], who: number | null, manages: boolean): Card[] {
  if (!stock) return [];
  const names = (ids: number[]) => itemsOf(ids.map((id) => { const p = stock.products.find((x) => x.id === id); return p ? fullName(p) : 'A product'; }));
  return [
    ...incomingOf(stock, waiting).filter((t) => manages || who === null || !isSender(t, who)).map((t): Card => (
      { key: `transfer ${t.key}`, kind: 'transfer', title: `Receive from ${t.from}`, text: sentLine(t.sent_at), items: names(t.product_ids), button: 'Receive', to: `/scan/receive/${t.key}` })),
    ...requestsOf(stock.transfers).filter((t) => who === null || t.requested_by_id !== who).map((t): Card => (
      { key: `transfer ${t.id}`, kind: 'transfer', title: `${t.to.name} asks for stock`, text: askedLine(t.note), items: names(t.items.map((i) => i.product_id)), button: 'Send it', to: `/scan/send/${t.id}` })),
  ];
}
