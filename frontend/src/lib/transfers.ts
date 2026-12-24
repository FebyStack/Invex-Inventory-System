import type { Entry, OpenTransfer, Site, Snapshot } from './offline/db';
import type { Row } from './scan';

// Transfers between two sites: what the app shows and sends. No screen in here. Field names follow GET /api/transfers.

export type Action = 'send' | 'decline' | 'withdraw' | 'receive' | 'override' | 'cancel' | 'confirm_back' | 'resolve' | 'reverse';
export type Outcome = 'found' | 'returned' | 'lost';
export type TransferStatus = 'requested' | 'declined' | 'in_transit' | 'received' | 'short' | 'cancelling' | 'cancelled' | 'reversed';
/** Every number is null while this person may not know it, or while there is none. */
export type TransferItem = {
  product_id: number; product_name: string; sku: string; unit_of_measure: string | null; photo_version: string | null;
  requested: number | null; sent: number | null; received: number | null; missing: number | null; outcome: Outcome | null;
  /** Only while the numbers are not told: more was sent than there was. */ too_many?: boolean;
};
export type Transfer = {
  id: number; status: TransferStatus; from: Site; to: Site; note: string | null;
  requested_by: string | null; requested_by_id: number | null; requested_at: string | null;
  sent_by: string | null; sent_by_id: number | null; /** Who handed the record over for them. */ sending_handed_by: string | null; sent_at: string | null;
  received_by: string | null; received_by_id: number | null; receipt_handed_by: string | null; received_at: string | null;
  reversal_of: number | null; reversed_by: number | null; /** On its way for more than a day. */ late: boolean;
  on_the_way: number | null; items: TransferItem[]; /** What this person may do now; every button follows it. */ actions: Action[];
};
export type TimelineStep = {
  what: 'requested' | 'sent' | 'declined' | 'withdrawn' | 'cancelled' | 'confirmed_back' | 'received' | Outcome | 'reversed';
  by: string | null; at: string; device: string | null; reason: string | null; product_name: string | null; handed_by: string | null;
};
export type TransferDetails = Transfer & { timeline: TimelineStep[] };

/** The server says so when somebody else was faster: the transfer is not as it is on the screen any more. */
const LATE = ['ALREADY_SENT', 'ALREADY_RECEIVED', 'ALREADY_RESOLVED', 'ALREADY_REVERSED', 'TRANSFER_DECLINED', 'TRANSFER_CANCELLED'];
export const cameLate = (error: { code?: string }) => LATE.includes(error.code ?? '');

/** Fired after a step: the page and the badge load again. */
export const TRANSFERS_EVENT = 'invex:transfers';

/** What somebody has to do, as opposed to what they may do. */
const TO_DO: Action[] = ['send', 'receive', 'override', 'confirm_back', 'resolve'];
export const isToDo = (t: Pick<Transfer, 'actions'>) => t.actions.some((a) => TO_DO.includes(a));

type Tone = 'ok' | 'warn' | 'danger' | 'neutral';
const STATE: Record<TransferStatus, [string, Tone]> = {
  requested: ['Asked for', 'neutral'], declined: ['Declined', 'neutral'], in_transit: ['On its way', 'neutral'], received: ['Received', 'ok'],
  short: ['Something is missing', 'danger'], cancelling: ['Has to come back', 'warn'], cancelled: ['Cancelled', 'neutral'], reversed: ['Reversed', 'neutral'],
};
/** On its way for more than a day is worth a look. */
export const stateOf = (t: Pick<Transfer, 'status' | 'late'>): [string, Tone] => (t.late ? ['Late', 'warn'] : STATE[t.status]);

/** "12 × Gloves"; only the name while this person may not know how many. */
export const amountOf = ({ sent, requested, product_name }: Pick<TransferItem, 'sent' | 'requested' | 'product_name'>) =>
  (sent === null && requested === null ? product_name : `${sent ?? requested} × ${product_name}`);

// ---- Receiving ----

/**
 * A transfer that can be counted at this site. There is never a number in it: nobody who counts is told how much was sent, an
 * admin neither, nor somebody who looks at what the device keeps.
 */
export type Incoming = {
  /** As in the address /scan/receive/<key>. */
  key: string; transfer_id?: number; /** The record of the sending, when that waits on this device too. */ send_id?: string;
  from: string; sent_at: string | null; sent_by_id: number | null; also_sent?: (number | null)[]; product_ids: number[];
};

const unique = (items: { product_id: number }[]) => [...new Set(items.map((i) => i.product_id))];

/** What can be received here. `waiting`: every record that was not sent yet. */
export function incomingOf({ site, sites, transfers }: Pick<Snapshot, 'site' | 'sites' | 'transfers'>, waiting: Pick<Entry, 'user_id' | 'record'>[]): Incoming[] {
  const counted = waiting.filter((e) => e.record.kind === 'transfer_receive').map((e) => e.record.data?.send_id);
  return [
    ...transfers.filter((t) => t.status === 'in_transit').map((t) => (
      { key: String(t.id), transfer_id: t.id, from: t.from.name, sent_at: t.sent_at, sent_by_id: t.sent_by_id, also_sent: t.also_sent, product_ids: unique(t.items) })),
    ...waiting.filter(({ record: r }) => r.kind === 'transfer_send' && r.data?.to_location_id === site.id && !counted.includes(r.id)).map(({ user_id, record: r }) => (
      { key: r.id, send_id: r.id, from: sites.find((s) => s.id === r.location_id)?.name ?? 'another site', sent_at: r.made_at, sent_by_id: r.who?.user_id ?? (user_id > 0 ? user_id : null), product_ids: unique(r.data.items) })),
  ];
}

type Senders = Pick<Incoming, 'sent_by_id' | 'also_sent'>;
export const isUnknown = ({ sent_by_id, also_sent = [] }: Senders) => [sent_by_id, ...also_sent].includes(null);
/** One person may not have a part in sending and in receiving: only an admin can, with a reason. Also when Invex does not know who sent it. */
export const isSender = (t: Senders, id: number | null | undefined) => isUnknown(t) || t.sent_by_id === id || !!t.also_sent?.some((one) => one === id);

/** What is on its way here with one of these products in it: a stock in of them can be that transfer. */
export const comingWith = (stock: Parameters<typeof incomingOf>[0], waiting: Parameters<typeof incomingOf>[1], product_ids: number[]) =>
  incomingOf(stock, waiting).filter((t) => t.product_ids.some((id) => product_ids.includes(id)));

/** The products of the transfer without a number yet: "Nothing of these?" */
export const notCounted = (t: Incoming, rows: Pick<Row, 'product_id' | 'quantity'>[]) =>
  t.product_ids.filter((id) => !rows.some((r) => r.product_id === id && Number(r.quantity) > 0));

const itemOf = (r: Row) => ({ product_id: r.product_id, quantity: Number(r.quantity), code: r.raw ?? undefined, pack_size: r.pack_size ?? undefined, label_code: r.label?.code, chosen: r.chosen });
/** The record of a count (services/records/transferReceive). `reason`: why one person sends and receives. */
export const receiveData = ({ transfer_id, send_id }: Incoming, rows: Row[], reason: string) => ({
  ...(transfer_id ? { transfer_id } : { send_id }), items: rows.map((r) => ({ ...itemOf(r), lot: r.lotNo || undefined })), override_reason: reason.trim() || undefined,
});

// ---- Sending ----

/** What another site asked this one for. */
export const requestsOf = (transfers: OpenTransfer[]) => transfers.filter((t) => t.status === 'requested');
/** The record of a sending (services/records/transferSend). */
export const sendData = (to_location_id: number, request_id: number | null, rows: Row[]) => ({
  to_location_id, request_id: request_id ?? undefined, items: rows.map((r) => ({ ...itemOf(r), ...(r.lot && { batch_id: r.lot.id ?? undefined, lot: r.lot.lot }) })),
});

// ---- The PIN on a shared device: what it is given for, and what was on the screen then ----

export type Request = { from_location_id: number; to_location_id?: number; note?: string; items: { product_id: number; quantity: number }[] };
export const requestPin = (key: string, deviceId: number, { from_location_id, items, note }: Request): [string, unknown[]] => [`transfer:request:${key}`, [deviceId, from_location_id, items, note]];
export type StepBody = { reason?: string; items?: { product_id: number; outcome: Outcome }[] };
/** `step` as in the address. */
export const stepPin = (id: number, step: string, { reason, items }: StepBody): [string, unknown[]] => [`transfer:${id}:${step}`, [reason, items]];
