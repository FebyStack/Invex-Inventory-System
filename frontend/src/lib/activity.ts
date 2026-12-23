import { fmtDateTime, fmtDay, humanize, roleLabel } from './format.ts';

// What Activity and Data changes say about a line. The name of an action comes with it from the server (action_label).
// No screen in here.

type Details = Record<string, any>;
/** What was kept with an action, as an object. Older lines have only a text. */
export function detailsOf(raw: unknown): Details {
  if (typeof raw === 'string') {
    try { return detailsOf(JSON.parse(raw)); } catch { return { note: raw }; }
  }
  return raw && typeof raw === 'object' ? raw as Details : {};
}

const THING: Record<string, string> = {
  products: 'Product', product_batches: 'Lot', users: 'Person', orders: 'Stock in or out', stock_adjustments: 'Correction', stock_reviews: 'Review', transfers: 'Transfer',
  locations: 'Site', devices: 'Shared iPad', categories: 'Category', suppliers: 'Supplier', restock_orders: 'Ordered product', backup_runs: 'Backup', ask: 'Ask Invex', forecast: 'Forecast', counts: 'Count',
};
export const thingOf = (type: string) => THING[type] ?? humanize(type);
/** What an action was about: its name when that was kept, else its number. */
export function aboutOf({ entity_type, entity_id, details }: { entity_type: string | null; entity_id: number | string | null; details: unknown }) {
  const d = detailsOf(details);
  const name = d.product_name ?? d.full_name ?? d.name ?? d.username ?? d.reference_no;
  const thing = entity_type ? thingOf(entity_type) : '';
  return [name ? `${name}` : thing, name ? thing : entity_id && `no. ${entity_id}`].filter(Boolean) as string[];
}

const pieces = (n: unknown) => `${n} ${Number(n) === 1 ? 'piece' : 'pieces'}`;
const day = (d: unknown) => (d ? fmtDay(String(d)) : 'no date');
/** The rest of what was kept, in words. Empty when there is nothing to add. */
export function detailsText(action: string, raw: unknown): string {
  const d = detailsOf(raw);
  const n = d.quantity_change ?? d.quantity ?? d.initial_quantity;
  return [
    d.question && `“${d.question}”`,
    action === 'ASK' && `${String(d.outcome ?? 'no answer').replace(/_/g, ' ')}${d.rows ? `, ${d.rows} ${d.rows === 1 ? 'row' : 'rows'}` : ''}`,
    d.itemCount && `${d.itemCount} ${d.itemCount === 1 ? 'item' : 'items'}`,
    d.total_units ? pieces(d.total_units) : d.refused || d.count ? `${d.refused ?? d.count} ${{ REFUSE_HELD: 'records', CREATE_LABELS: 'labels', IMPORT_PRODUCTS: 'products' }[action] ?? ''}`.trim() : '',
    n ? pieces(n) : d.pieces && `${pieces(d.pieces)} in each`,
    d.pack_size && `${d.pack_size} inside`,
    (d.lot ?? d.batch_no) && `lot ${d.lot ?? d.batch_no}`,
    d.expiry && `expires ${day(d.expiry)}`,
    d.new_date && `${day(d.old_date)} → ${day(d.new_date)}`,
    d.expected_date && `expected ${day(d.expected_date)}`,
    d.low_level !== undefined && `low ${d.low_level ?? 'not set'}, full ${d.fill_level ?? 'not set'}`,
    d.label && `label ${d.label}`,
    d.device && `on ${d.device}`,
    d.role && roleLabel(d.role),
    d.removed && 'removed',
    d.all && 'on every device',
    d.disabled !== undefined && (d.disabled ? 'disabled' : 'enabled'),
    Array.isArray(d.updatedFields) && d.updatedFields.map((f) => humanize(String(f)).toLowerCase()).join(', '),
    action === 'SECURITY_VIOLATION' && d.message,
    d.reason,
    d.note,
  ].filter(Boolean).join(' · ');
}

/** Rows of Data changes that differ: [column, before, after]. A new or deleted row shows what it holds. */
export function changesOf(before: Record<string, unknown> | null, after: Record<string, unknown> | null) {
  const text = (value: unknown) => {
    if (value === null || value === undefined || value === '') return '—';
    if (typeof value === 'boolean') return value ? 'yes' : 'no';
    if (typeof value === 'object') return JSON.stringify(value);
    const date = /^\d{4}-\d\d-\d\d(T[\d:.]+\S*)?$/.exec(String(value));
    return date ? (date[1] ? fmtDateTime : fmtDay)(String(value)) : String(value);
  };
  return [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])]
    .map((key) => [humanize(key), text(before?.[key]), text(after?.[key])] as const)
    .filter(([, old, now]) => old !== now);
}
