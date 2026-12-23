// About records that are not saved, or only partly: the same rules and words on To review, on Records and after a sync.

/** What waits for an admin, by kind: on To review and on System. */
export const REVIEW_KIND: Record<string, string> = { short: 'Not enough', expired_lot: 'Expired lot', lot_changed: 'Lot changed', clock: 'Date to check', write_off: 'Write-off', held: 'Not applied', person: 'Person not confirmed', no_barcode: 'No barcode', other_product: 'Barcode of another product', pack_size: 'How many inside', label_used: 'Label used before',
  transfer_difference: 'More than was sent', separate_delivery: 'Separate delivery', count_difference: 'Count is off', count_changed: 'Count changed' };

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
export type CountAfter = { name: string; status: 'waiting' | 'corrected' | 'approved' | 'matched'; counted: number | null; difference: number | null };
export const countsText = (counts: CountAfter[]) => counts.map(({ name, status, counted, difference }) => {
  const found = counted === null || difference === null ? `A count of ${name} was compared again`
    : `A count of ${name} found ${counted}, ${difference ? `${Math.abs(difference)} ${difference < 0 ? 'fewer' : 'more'} than` : 'as many as'} Invex expects now`;
  return `${found}. ${status === 'waiting' ? 'That count now waits in To review for an admin.' : 'The stock is corrected to that count.'}`;
}).join(' ');
/** After an undo. `record` is the answer, if there was one. */
export function undoneText(record?: { saved_later: SavedLater[]; back?: string[]; counts?: CountAfter[] }) {
  const stays = staysText(record?.saved_later ?? []);
  const counts = record?.counts ?? [];
  return [stays ? `This part is as it was before. ${stays}` : counts.every((c) => c.status === 'waiting') && 'The stock is as it was before.', countsText(counts), record?.back && backText(record.back)].filter(Boolean).join(' ');
}
