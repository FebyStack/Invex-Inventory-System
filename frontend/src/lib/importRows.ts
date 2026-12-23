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
export type Known = { id: number; stock: Record<string, number | null> };
type Target = { name: unknown; strength?: unknown; initial_quantity: unknown; location_id: string; product: Known | null };

/** What importing does with each row (by position). Rows for the same product at the same site come on top of each other. `read`: the rows as Invex compared them with its products. */
export function whatHappens(rows: Target[], read: Target[]): string[] {
  const added = new Map<string, number>();
  return rows.map((r, i) => {
    if (r.name !== read[i].name || (r.strength ?? '') !== (read[i].strength ?? '')) return 'If Invex has a product with this name, the pieces are added to it.';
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
