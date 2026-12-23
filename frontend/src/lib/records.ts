import { fmtDateTime } from './format.ts';
// About records that are not saved, or only partly: the same rules and words on To review, on Records and after a sync.

/** What waits for an admin, by kind: on To review and on System. */
export const REVIEW_KIND: Record<string, string> = { short: 'Not enough', expired_lot: 'Expired lot', lot_changed: 'Lot changed', clock: 'Date to check', write_off: 'Write-off', held: 'Not applied', person: 'Person not confirmed', no_barcode: 'No barcode', other_product: 'Barcode of another product', pack_size: 'How many inside', label_used: 'Label used before',
  transfer_difference: 'More than was sent', separate_delivery: 'Separate delivery', count_difference: 'Count is off', count_changed: 'Count changed', counted_twice: 'Counted twice' };

/** An item that is not saved, as `details.items` of a held review and `not_saved` of a record give it. */
export type HeldItem = { name: string | null; quantity: number | null; /** Of a count: 0 is a number too. */ counted?: number; lot?: string | null; label_code?: string | null; code?: string; message?: string };
type LeftOut = { item: number; code?: string };

/** A labelled box that comes in has no number: it is the whole box. */
export const amountOf = ({ quantity, counted, label_code }: HeldItem) => counted ?? (quantity || (label_code ? '1 box' : quantity ?? '?'));
export const itemText = (i: HeldItem) => `${amountOf(i)} × ${i.name ?? 'Unknown product'}${i.lot ? `, lot ${i.lot}` : ''}${i.label_code ? `, label ${i.label_code}` : ''}`;

/** Reasons that stay the same however often it is tried. */
const FOR_GOOD = new Set(['LABEL_UNKNOWN', 'LABEL_PRODUCT', 'INVALID_RECORD', 'NOTE_REQUIRED', 'INVALID_SITE', 'CATEGORY_DELETED']);
const COUNTED = new Set(['ALREADY_RECEIVED', 'ALREADY_REVERSED', 'received', 'short', 'reversed']); // what the server answers, or the status
/** Can something of this held record still be saved? `failed`: what the last try answered. */
export function canApply({ reason, details, transfer_status }: { reason: string | null; /** Of the transfer it is about, now. */ transfer_status?: string | null; details: { kind?: string; partly?: boolean; items?: HeldItem[] } | null }, failed?: { code?: string; left_out?: LeftOut[] } | null) {
  // A transfer is counted once: what was left out of that count is missing, and is found on the transfer itself.
  if (details?.kind === 'transfer_receive' && (details.partly || COUNTED.has(transfer_status ?? '') || COUNTED.has(failed?.code ?? reason?.toUpperCase() ?? ''))) return false;
  const items = (details?.items ?? []).map((i, item) => ({ ...i, ...failed?.left_out?.find((l) => l.item === item) }));
  if (!failed?.left_out && FOR_GOOD.has(failed?.code ?? '')) return false;
  if (!items.some((i) => i.code)) return !FOR_GOOD.has(reason?.toUpperCase() ?? '');
  return items.some((i) => !FOR_GOOD.has(i.code ?? '') && !(i.code === 'PRODUCT_NOT_FOUND' && !i.name)); // a deleted product has a name
}

/** Who made a record, as far as Invex knows. */
export const maker = ({ made_by, device, details }: { made_by: string | null; device: string | null; details: { picked_name?: string | null } | null }) =>
  made_by ?? `${details?.picked_name ? `${details.picked_name} (not confirmed)` : 'Someone'}${device ? ` on ${device}` : ''}`;

/** The items of a sent record that an admin has to look at first. `lines`: all its items in words, in the order sent. */
export const notSaved = (result: { status: string; left_out?: LeftOut[] }, lines: string[]) =>
  (result.status === 'held' ? lines : lines.filter((_, item) => result.left_out?.some((l) => l.item === item)));

/** Deleted products that are in Products again. */
export const backText = (names: string[]) => `${names.join(' and ')} ${names.length === 1 ? 'was deleted. It is' : 'were deleted. They are'} back in Products, because there are pieces of ${names.length === 1 ? 'it' : 'them'}. Barcodes have to be added again.`;
/** What was done, and the deleted products that this brought back, if any. */
export const doneText = (text: string, back?: string[]) => (back ? `${text.replace(/\.$/, '')}. ${backText(back)}` : text);

/** What an admin saved later of a record: it stays when the record is undone. Empty when they could not save any of it. */
export type SavedLater = { reference_no: string | null; items: { name: string; quantity: number }[] };
export function staysText(saved: SavedLater[]) {
  const later = saved.filter((l) => l.items.length);
  return later.length ? `What an admin saved of it later stays: ${later.flatMap((l) => l.items).map(itemText).join('; ')}. To undo that too, look for ${later.map((l) => l.reference_no).join(' and ')} in Records.` : '';
}
/** A count that says something else once a record from before it was refused or undone. The numbers are null for who still has to count. */
export type CountAfter = { name: string; status: 'waiting' | 'corrected' | 'approved' | 'matched'; counted: number | null; difference: number | null;
  /** What it had corrected, if it waits now: that is not so until an admin decides. */ taken_back: number | null };
const some = (n: number) => `${Math.abs(n)} piece${Math.abs(n) === 1 ? '' : 's'}`;
const off = (n: number) => `${Math.abs(n)} ${n < 0 ? 'fewer' : 'more'}`;
/** The stock while a count waits that had corrected it before by `n` pieces. */
const untilThen = (n: number) => `Until then the ${some(n)} it ${n < 0 ? 'took off' : 'added'} before ${Math.abs(n) === 1 ? 'is' : 'are'} ${n < 0 ? 'in stock again' : 'not in stock'}.`;
export const countsText = (counts: CountAfter[]) => counts.map(({ name, status, counted, difference, taken_back }) => {
  const found = counted === null || difference === null ? `A count of ${name} was compared again`
    : `A count of ${name} found ${counted}, ${difference ? `${off(difference)} than` : 'as many as'} Invex expects now`;
  return `${found}. ${status === 'waiting' ? `That count now waits in To review for an admin.${taken_back ? ` ${untilThen(taken_back)}` : ''}` : 'The stock is corrected to that count.'}`;
}).join(' ');

/** Counts of one product that somebody took back again, for an admin. */
const twiceText = (twice?: { counted: number; expected: number; counted_by: string | null; device: string | null; made_at: string; taken_back_at: string }[]) => twice?.map((t) =>
  `${t.counted_by ?? `Someone on ${t.device}`} counted ${t.counted} on ${fmtDateTime(t.made_at)}, when Invex expected ${t.expected}, and took it back on ${fmtDateTime(t.taken_back_at)}.`).join(' ');
/** The review of a product that `who` counted after a count was taken back, or that nobody counted again. */
export const countedTwiceText = (who: string, { counted, expected, twice }: any) => `${twiceText(twice)} ${counted === undefined ? 'Nobody counted it again by the end of the next day. Count this item.'
  : `Then ${who} counted ${counted}, and Invex expected ${expected}. The stock says ${counted} for that moment. Look at the shelf if you are not sure.`}`;

/** Transfers whose pieces a count may have found on the shelf before anybody pressed their step, for an admin. */
export const openText = (transfers?: { id: number; from: { name: string }; to: { name: string }; pieces: number }[]) => (transfers ?? []).map((t) =>
  `${some(t.pieces)} of transfer ${t.id} from ${t.from.name} to ${t.to.name} ${t.pieces === 1 ? 'was' : 'were'} not in any stock then.`).join(' ');

/** The review of a count that waits, or waited, by `who`. The numbers are null for who still has to count. */
export function countOffText(who: string, { quantity, status, details: d }: { quantity: number | null; status: string; details: any }) {
  if (d.counted === null || quantity === null) return `${who} counted this product, and the number was far from what Invex expected.`;
  const then = d.was && d.was.expected !== d.expected && `${d.was.expected} then${d.was.approved ? `, and an admin approved ${off(d.was.difference)}` : ''}. A record from before the count was added, refused or undone later, so it is ${d.expected} now`;
  const verb = quantity === 1 ? 'is' : 'are';
  return [twiceText(d.twice), `${d.twice ? `Then ${who}` : who} counted ${d.counted}. Invex expected ${then || d.expected}${d.reported ? `, without ${d.reported} that ${d.reported === 1 ? 'waits' : 'wait'} to be written off` : ''}: ${off(d.difference)}.`,
    d.week && `With the counts of the last 7 days: ${off(d.week)}.`,
    openText(d.transfers),
    status === 'waiting' && (d.transfers?.length ? 'If the extra pieces are those, the transfer puts them in the stock, now or already: choose "Those of the transfer", and they are not added twice. If they are really extra, add them.' : `If you approve it, ${some(quantity)} ${verb} ${d.difference < 0 ? `taken off${d.as_used ? ' and recorded as used' : ''}` : 'added'}.`),
    status === 'waiting' && d.transfers?.length > 0 && d.transfers.reduce((sum: number, t: { pieces: number }) => sum + t.pieces, 0) !== quantity && 'The two numbers are not the same, so count this item again once the transfer is done.',
    status === 'waiting' && (d.was?.difference ? untilThen(d.was.difference) : 'Until then the stock stays as it is.')].filter(Boolean).join(' ');
}
/** What refusing it does. */
export const refuseCountText = ({ was }: any) => `${was?.difference < 0 ? `The ${some(was.difference)} it took off before ${was.difference === -1 ? 'stays' : 'stay'} in stock` : 'This count then changes nothing'}, and the product can be counted again.`;

/** What an undo does with the pieces of this kind of record. */
export const undoWhat = (kind: string) => (kind === 'stock_in' ? 'These pieces leave the stock again.' : kind === 'count' ? 'This count then changes nothing, and the product can be counted again.' : kind === 'correction' ? 'What it changed in the stock is taken back.' : 'The pieces go back to where they were.');
/** After an undo. `record` is the answer, if there was one. */
export function undoneText(record?: { saved_later: SavedLater[]; back?: string[]; counts?: CountAfter[] }) {
  const stays = staysText(record?.saved_later ?? []);
  const counts = record?.counts ?? [];
  return [stays ? `This part is as it was before. ${stays}` : counts.every((c) => c.status === 'waiting' && c.taken_back === 0) && 'The stock is as it was before.', countsText(counts), record?.back && backText(record.back)].filter(Boolean).join(' ');
}
