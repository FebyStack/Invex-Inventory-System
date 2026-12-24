/** Said by the app itself, before a row is sent. */
export const PICK = 'Choose a site and a category';

type Fields = { [field: string]: unknown };

/** What is still wrong with the rows (by position) after they were changed. A message names its column, first or last. */
export function stillWrong(errors: Record<number, string[]>, before: Fields[], after: Fields[]): Record<number, string[]> {
  return Object.fromEntries(Object.entries(errors).flatMap(([i, messages]) => {
    const [was, is] = [before[Number(i)], after[Number(i)]];
    const changed = Object.keys(is).filter((field) => is[field] !== was[field]);
    const left = messages.filter((x) => (x === PICK ? !(is.location_id && is.category_id) : !changed.some((field) => x.startsWith(field) || x.endsWith(field))));
    return left.length ? [[i, left]] : [];
  }));
}

/** The product a row is for, when Invex has it: what is there per site, null while whoever imports still has to count it. */
export type Known = { id: number; stock: Record<string, number | null>; unit_price: number; unit_of_measure: string; track_expiry: boolean; /** Low and fill up to, at each site. */ levels: Record<'low' | 'fill', Record<string, number>> };
type Target = { name: unknown; strength?: unknown; initial_quantity: unknown; location_id: string; product: Known | null };
type Details = Target & { unit_price: unknown; unit_of_measure: string; low_level: unknown; fill_level: unknown; expiry_date: string | null };

/** The name was changed since Invex compared the row with its products. */
const isRenamed = (r: Target, read: Target) => r.name !== read.name || (r.strength ?? '') !== (read.strength ?? '');

/** What importing does with each row (by position). Rows for the same product at the same site come on top of each other. `read`: the rows as Invex compared them with its products. */
export function whatHappens(rows: Target[], read: Target[]): string[] {
  const added = new Map<string, number>();
  return rows.map((r, i) => {
    if (isRenamed(r, read[i])) return 'If Invex has a product with this name, the pieces are added to it.';
    if (!r.product) return 'New product.';
    const n = Number(r.initial_quantity);
    if (!(n > 0)) return 'In Products already: no pieces are added.';
    const key = `${r.product.id} ${r.location_id}`;
    const before = added.get(key) ?? 0;
    added.set(key, before + n);
    const stock = r.product.stock[r.location_id];
    const there = !r.location_id ? 'it' : stock === null ? 'what is there' : (stock ?? 0) + before;
    return `In Products already: ${n === 1 ? '1 piece is' : `${n} pieces are`} added to ${there}.`;
  });
}

/** Importing only adds pieces to a product that Invex has: the other values of the row that differ from it, and are not used. Else ''. */
export function whatStays(r: Details, read: Details): string {
  if (!r.product || isRenamed(r, read)) return '';
  const { unit_price, unit_of_measure, track_expiry, levels } = r.product;
  const price = (v: unknown) => (Number.isNaN(Number(v)) ? String(v) : Number(v).toFixed(2));
  const other = ([
    ['price', price(unit_price), r.unit_price, price(r.unit_price)], ['unit', unit_of_measure, r.unit_of_measure, r.unit_of_measure],
    ['low level', levels.low[r.location_id] ?? 0, r.location_id && r.low_level, r.low_level], ['fill up to', levels.fill[r.location_id] ?? 0, r.location_id && r.fill_level, r.fill_level], // those of a site
  ] as const).filter(([, is, typed, file]) => (typed ?? '') !== '' && String(is).toLowerCase() !== String(file).toLowerCase())
    .map(([what, is, , file]) => `${what} ${is} (file: ${file})`);
  return [other.length > 0 && `Stays as it is in Products: ${other.join(', ')}.`, r.expiry_date && !track_expiry && 'Invex keeps no expiry dates of this product, so the date is not saved.'].filter(Boolean).join(' ');
}
