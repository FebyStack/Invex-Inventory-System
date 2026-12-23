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
