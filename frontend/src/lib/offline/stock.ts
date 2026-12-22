import type { Lot, OfflineRecord, StockProduct } from './db';

// The stock rules the device needs to show the right numbers before a record is sent. The server has the last word.

export type Reason = 'used' | 'damaged' | 'expired' | 'other';

/** Today as YYYY-MM-DD on this device, to compare with expiry dates. */
export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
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

/** The lots `quantity` pieces come from when nobody picked one, in the server's order: the first to expire first. */
export function pickLots(product: StockProduct, quantity: number, reason: Reason): { lot: Lot; quantity: number }[] {
  const all = product.lots.filter((lot) => lot.quantity > 0).sort(byExpiry);
  const past = all.filter(isExpired);
  const good = all.filter((lot) => !isExpired(lot));
  // Where expiry is not tracked, a lot past its date is only the last choice.
  const usable = reason === 'expired' ? past : reason === 'damaged' ? all : product.track_expiry ? good : [...good, ...past];
  const picked: { lot: Lot; quantity: number }[] = [];
  let left = quantity;
  for (const lot of usable) {
    if (left <= 0) break;
    const take = Math.min(left, lot.quantity);
    picked.push({ lot, quantity: take });
    left -= take;
  }
  return picked;
}

/**
 * `products` after `records`, in order. Records of a kind or shape this version does not know change nothing.
 * `approves`: this person's own write-offs move stock at once; anyone else's wait for an admin.
 */
export function applyRecords(products: StockProduct[], records: OfflineRecord[], approves: boolean): StockProduct[] {
  const changed = new Map<number, StockProduct>();
  const change = (id: unknown) => {
    const found = changed.get(id as number) ?? products.find((p) => p.id === id);
    if (!found) return null;
    const copy = changed.get(found.id) ?? { ...found, lots: found.lots.map((lot) => ({ ...lot })) };
    changed.set(found.id, copy);
    return copy;
  };

  for (const { kind, data } of records) {
    if (!Array.isArray(data?.items)) continue;
    for (const item of data.items) {
      const quantity = Number(item?.quantity);
      if (!(quantity > 0)) continue;
      if (kind === 'stock_in') {
        const product = change(item.product_id);
        if (!product) continue;
        product.on_hand += quantity;
        if (!item.expiry) continue;
        let name = lotName(item.lot, item.expiry);
        if (product.lots.some((l) => sameName(l.lot, name) && l.expiry !== item.expiry)) name = `${name} (${item.expiry})`;
        const lot = product.lots.find((l) => sameName(l.lot, name));
        if (lot) lot.quantity += quantity;
        else product.lots.push({ id: null, lot: name, expiry: item.expiry, quantity });
      } else if (kind === 'stock_out' && (approves || data.reason === 'used' || data.reason === 'other')) {
        const product = change(item.product_id);
        if (!product) continue;
        product.on_hand = Math.max(0, product.on_hand - quantity);
        const named = product.lots.find((l) => (item.batch_id ? l.id === item.batch_id : !!item.lot && sameName(l.lot, item.lot)));
        const first = named ? Math.min(named.quantity, quantity) : 0;
        if (named) named.quantity -= first;
        for (const { lot, quantity: take } of pickLots(product, quantity - first, data.reason)) lot.quantity -= take;
        // More than that was taken: pieces in no lot, then whatever lots are left.
        let over = product.lots.reduce((sum, l) => sum + l.quantity, 0) - product.on_hand;
        for (const lot of [...product.lots].sort(byExpiry)) {
          const take = Math.max(0, Math.min(over, lot.quantity));
          lot.quantity -= take;
          over -= take;
        }
      }
    }
  }
  if (!changed.size) return products;
  return products.map((p) => { const c = changed.get(p.id); return c ? { ...c, lots: c.lots.filter((lot) => lot.quantity > 0) } : p; });
}
