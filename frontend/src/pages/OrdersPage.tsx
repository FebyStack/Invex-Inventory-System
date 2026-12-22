import { useState, type CSSProperties, type FormEvent } from 'react';
import { apiJson, newSubmitKey } from '@/lib/api';
import { useLoad } from '@/lib/useLoad';
import { getUser, isSuperAdmin } from '@/lib/session';
import { fmtDate } from '@/lib/format';
import { ErrorText, Modal } from '@/components/Modal';
import { toast } from '@/components/Toast';
import Select from '@/components/Select';
import { TableSkeletonRows } from '@/components/Skeleton';
import Pager from '@/components/Pager';
import StatusBadge from '../components/StatusBadge';
import { fieldError } from '@/lib/formErrors';

// Field names follow GET /api/orders and /api/products (same as frontend-legacy/js/orders.js).
type OrderType = 'IN' | 'OUT' | 'TRANSFER';
type Order = {
  id: number; order_type: OrderType; reference_no: string | null; order_date: string | null; created_at?: string;
  source_location_name: string | null; destination_location_name: string | null; supplier_name: string | null;
  item_count: number | null; total_quantity: number | null;
};
type Product = { id: number; name: string; sku: string | null; unit_price: string | number | null; location_sku?: string | null; location_stock?: number | null };
type Named = { id: number; name: string };
type Item = { key: number; product_id: string; quantity: string };

const TABS = [['all', 'All orders'], ['IN', 'Stock in'], ['OUT', 'Sales orders'], ['TRANSFER', 'Transfers']] as const;
const PILL: Record<OrderType, [string, string]> = { IN: ['IN', 'success'], OUT: ['OUT', 'info'], TRANSFER: ['XFER', 'warning'] };
const grid2: CSSProperties = { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 };
const legendPill: CSSProperties = { marginRight: 8, width: 45, display: 'inline-block', textAlign: 'center' };
const legendHeading: CSSProperties = { fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--fg-4)', marginBottom: 8 };

const plus = (size: number) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
);

function route(o: Order) {
  if (o.order_type === 'IN') return `From: ${o.supplier_name || '—'}  ${o.destination_location_name || '—'}`;
  if (o.order_type === 'OUT') return `${o.source_location_name || '—'} `;
  return `${o.source_location_name || '—'}  ${o.destination_location_name || '—'}`;
}

const PAGE = 50;
let itemKey = 0;
const newItem = (): Item => ({ key: ++itemKey, product_id: '', quantity: '' });

export default function OrdersPage() {
  const [tab, setTab] = useState<'all' | OrderType>('all');
  const [page, setPage] = useState(0);
  const [creating, setCreating] = useState(false);
  const orders = useLoad(() => apiJson<{ data: Order[] }>('/orders').then((r) => r.data || []), []);
  const lookups = useLoad(() => Promise.all([
    apiJson<{ data: Product[] }>('/products'),
    apiJson<{ data: Named[] }>('/locations'),
    apiJson<{ data: Named[] }>('/suppliers').catch(() => ({ data: [] as Named[] })), // the form works without suppliers
  ]).then(([p, l, s]) => ({ products: p.data || [], locations: l.data || [], suppliers: s.data || [] })), []);

  const list = orders.data;
  const counts: Record<string, number> = { all: list?.length ?? 0, IN: 0, OUT: 0, TRANSFER: 0 };
  list?.forEach((o) => { counts[o.order_type] = (counts[o.order_type] || 0) + 1; });
  const shown = !list ? [] : tab === 'all' ? list : list.filter((o) => o.order_type === tab);

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <div className="header-eyebrow"><span>Movement &middot; Manifests</span></div>
          <h1>Orders</h1>
          <p>Inbound receipts, outbound dispatches, and internal transfers</p>
        </div>
        <div className="header-actions">
          <button className="btn btn-accent" onClick={() => setCreating(true)}>{plus(13)}New order</button>
        </div>
      </header>

      <section className="page-shell orders-page">
        {!list && !orders.error ? (
          <>
            <div className="tab-bar" id="order-tabs" aria-hidden="true" style={{ paddingLeft: 0, paddingRight: 0 }}>
              {['All orders','Stock in','Sales orders','Transfers'].map((label)=>(
                <button key={label} className={label==='All orders'?'active':''} type="button" tabIndex={-1}>{label} <span className="count-pill"><span className="skel" style={{display:'inline-block',width:10,height:10,borderRadius:3,verticalAlign:'middle'}} /></span></button>
              ))}
            </div>
            <div className="list-wrap" style={{ padding: 0 }}><table className="list-table"><thead><tr><th>Order</th><th>Type</th><th>Reference</th><th>Source / Destination</th><th className="num">Items</th><th>Date</th><th>Status</th></tr></thead><tbody><TableSkeletonRows rows={7} cols={[{w:90},{w:56,pill:56},{w:'70%'},{w:'75%'},{w:36,right:true},{w:'60%'},{w:86,pill:86}]} /></tbody></table></div>
          </>
        ) : (
          <>
            <details className="order-legend" style={{ margin: '0 0 16px', padding: '10px 16px', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8 }}>
              <summary style={{ cursor: 'pointer', fontSize: 13, color: 'var(--fg-2)', fontWeight: 500 }}>How order types and references work</summary>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16, marginTop: 12 }}>
              <div>
                <h3 style={legendHeading}>Understanding Order Types</h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, color: 'var(--fg-2)' }}>
                  <div><span className="pill success" style={legendPill}>IN</span> <strong>Stock In:</strong> Products arriving from suppliers into a destination location.</div>
                  <div><span className="pill info" style={legendPill}>OUT</span> <strong>Sales Order:</strong> Products being dispatched from a source location to customers.</div>
                  <div><span className="pill warning" style={legendPill}>XFER</span> <strong>Internal Transfer:</strong> Moving products between your own locations.</div>
                </div>
              </div>
              <div>
                <h3 style={legendHeading}>Reference System &amp; SKUs</h3>
                <p style={{ fontSize: 12, color: 'var(--fg-3)', lineHeight: 1.5, margin: 0 }}>
                  The <strong>Reference</strong> field uses a smart auto-naming system: <code>TYPE-SKU-ID</code>.{' '}
                  Note that <strong>SKUs are location-specific</strong>; the system automatically tracks the unique SKU assigned to a product at its source or destination to ensure physical accuracy.
                </p>
              </div>
              </div>
            </details>

            <div className="tab-bar" id="order-tabs" style={{ paddingLeft: 0, paddingRight: 0 }}>
              {TABS.map(([value, label]) => (
                <button key={value} className={tab === value ? 'active' : ''} onClick={() => { setTab(value); setPage(0); }}>
                  {label} <span className="count-pill">{counts[value] ?? 0}</span>
                </button>
              ))}
            </div>

            <div className="list-wrap" style={{ padding: 0 }}>
              <ErrorText message={(list && orders.error) || lookups.error} />
              <table className="list-table stack-table">
                <thead>
                  <tr><th>Order</th><th>Type</th><th>Reference</th><th>Source / Destination</th><th className="num">Items</th><th>Date</th><th>Status</th></tr>
                </thead>
                <tbody>
                  {!list && orders.error && <tr><td colSpan={7}><ErrorText message={orders.error} onRetry={orders.reload} /></td></tr>}
                  {list && list.length > 0 && shown.length === 0 && <tr><td colSpan={7} className="list-loading">No orders match this tab.</td></tr>}
                  {shown.slice(page * PAGE, (page + 1) * PAGE).map((o) => {
                    const [label, klass] = PILL[o.order_type] ?? PILL.TRANSFER;
                    return (
                      <tr key={o.id}>
                        <td data-label="Order" className="mono" style={{ fontSize: 12, color: 'var(--fg-1)', fontWeight: 500 }}>ORD-{String(o.id).padStart(5, '0')}</td>
                        <td data-label="Type"><span className={`pill ${klass}`}>{label}</span></td>
                        <td data-label="Reference" className="mono" style={{ fontSize: 12, color: 'var(--fg-3)' }}>{o.reference_no || '—'}</td>
                        <td data-label="Route" style={{ color: 'var(--fg-1)' }}>{route(o)}</td>
                        <td data-label="Items" className="num" style={{ fontWeight: 500, color: 'var(--fg-1)' }}>{o.total_quantity ?? o.item_count ?? 0}</td>
                        <td data-label="Date" className="muted">{fmtDate(o.order_date || o.created_at)}</td>
                        <td data-label="Status"><StatusBadge tone="ok">Completed</StatusBadge></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {list?.length === 0 && (
                <div className="list-empty">
                  <div className="title">No orders yet</div>
                  <div>Create your first purchase, sales, or transfer order.</div>
                </div>
              )}
            </div>
            <Pager page={page} total={shown.length} size={PAGE} onPage={setPage} />
          </>
        )}

        {/* Inside the section so the orders-page scoped dialog width applies. */}
        {creating && (
          <OrderDialog
            products={lookups.data?.products ?? []} locations={lookups.data?.locations ?? []} suppliers={lookups.data?.suppliers ?? []}
            onClose={() => { setCreating(false); orders.reload(); }} onSaved={() => { setCreating(false); orders.reload(); }}
          />
        )}
      </section>
    </>
  );
}

const productLabel = (p: Product) =>
  `${p.name} (${p.location_sku || p.sku || 'SKU pending'})${p.location_stock != null ? ` · ${p.location_stock} on hand` : ''}`;

function OrderDialog({ products, locations, suppliers, onClose, onSaved }: {
  products: Product[]; locations: Named[]; suppliers: Named[]; onClose: () => void; onSaved: () => void;
}) {
  const [type, setType] = useState<OrderType>('IN');
  const [reference, setReference] = useState('');
  const [source, setSource] = useState('');
  const [dest, setDest] = useState('');
  const [supplier, setSupplier] = useState('');
  const [notes, setNotes] = useState('');
  const [items, setItems] = useState<Item[]>(() => [newItem()]);
  const [error, setError] = useState('');
  const [submitKey] = useState(newSubmitKey);
  const [saving, setSaving] = useState(false);

  const showSource = type !== 'IN';
  const showDest = type !== 'OUT';
  const src = showSource ? source : '';
  const dst = showDest ? dest : '';
  // SKUs are location-specific: list products as the order's location holds them (the destination for stock in).
  const skuLocation = type === 'IN' ? dst : src || dst;
  // Only super admins may read another location's products; for anyone else that list stays the full one (as before).
  const user = getUser();
  const canScope = !!skuLocation && (isSuperAdmin(user) || skuLocation === String(user?.location_id));
  const scoped = useLoad(() => canScope
    ? apiJson<{ data: Product[] }>(`/products?location_id=${encodeURIComponent(skuLocation)}`).then((r) => r.data || [])
    : Promise.resolve(null), [skuLocation, canScope]);
  // Outbound and transfers can only move what the location has on hand.
  const options = scoped.error || !scoped.data ? products
    : type === 'IN' ? scoped.data : scoped.data.filter((p) => Number(p.location_stock || 0) > 0);

  const first = options.find((p) => String(p.id) === items[0]?.product_id);
  const firstSku = first?.location_sku || first?.sku;
  const referenceHint = firstSku ? `Auto: ${type === 'TRANSFER' ? 'TRF' : type}-${firstSku}-00001` : 'Auto-generated from location SKU';

  const setItem = (key: number, patch: Partial<Item>) => setItems((list) => list.map((it) => (it.key === key ? { ...it, ...patch } : it)));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!items.length) return fieldError('items-list', 'Add at least one item.');
    if (showSource && showDest && source === dest) return fieldError('destination_location_id', 'Pick a different location than the source.');
    setSaving(true); setError('');
    try {
      await apiJson('/orders', {
        method: 'POST',
        headers: { 'Idempotency-Key': submitKey },
        body: JSON.stringify({
          order_type: type,
          reference_no: reference || null,
          source_location_id: Number(src) || null,
          destination_location_id: Number(dst) || null,
          supplier_id: type === 'IN' ? Number(supplier) || null : null,
          notes: notes || null,
          items: items.map((it) => ({
            product_id: Number(it.product_id),
            quantity: Number(it.quantity),
            unit_price: Number(options.find((p) => String(p.id) === it.product_id)?.unit_price ?? 0),
          })),
        }),
      });
      toast('Order created');
      onSaved();
    } catch (err: any) { setError(err.message || 'Failed to create order.'); setSaving(false); }
  }

  return (
    <Modal scope="orders-page" title="New order" onClose={onClose}>
      <form onSubmit={submit}>
        <div className="modal-body">
          <ErrorText message={error || scoped.error} />
          <div style={grid2}>
            <div className="form-group">
              <label htmlFor="order_type">Order type</label>
              <Select id="order_type" required value={type} onChange={(v) => setType(v as OrderType)}
                options={[{ value: 'IN', label: 'Stock in (Inbound)' }, { value: 'OUT', label: 'Stock out (Outbound)' }, { value: 'TRANSFER', label: 'Internal transfer' }]} />
            </div>
            <div className="form-group">
              <label htmlFor="reference_no">Reference</label>
              <input type="text" id="reference_no" className="form-control" placeholder={referenceHint} value={reference} onChange={(e) => setReference(e.target.value)} />
            </div>
          </div>

          <div style={grid2}>
            {showSource && (
              <div className="form-group">
                <label htmlFor="source_location_id">Source</label>
                <Select id="source_location_id" required value={source} onChange={setSource}
                  options={[{ value: '', label: 'Select source…' }, ...locations.map((l) => ({ value: String(l.id), label: l.name }))]} />
              </div>
            )}
            {showDest && (
              <div className="form-group">
                <label htmlFor="destination_location_id">Destination</label>
                <Select id="destination_location_id" required value={dest} onChange={setDest}
                  options={[{ value: '', label: 'Select destination…' }, ...locations.map((l) => ({ value: String(l.id), label: l.name }))]} />
              </div>
            )}
            {type === 'IN' && (
              <div className="form-group">
                <label htmlFor="supplier_id">Supplier</label>
                <Select id="supplier_id" value={supplier} onChange={setSupplier}
                  options={[{ value: '', label: 'Select supplier…' }, ...suppliers.map((s) => ({ value: String(s.id), label: s.name }))]} />
              </div>
            )}
          </div>

          <div id="items-container">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <h3>Order items</h3>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setItems((list) => [...list, newItem()])}>{plus(11)}Add item</button>
            </div>
            <div id="items-list">
              {items.map((it) => (
                <div className="item-row" key={it.key}>
                  <div className="form-group">
                    <label htmlFor={`item-product-${it.key}`}>Product</label>
                    <Select id={`item-product-${it.key}`} required value={it.product_id} onChange={(v) => setItem(it.key, { product_id: v })}
                      options={[{ value: '', label: 'Select…' }, ...options.map((p) => ({ value: String(p.id), label: productLabel(p) }))]} />
                  </div>
                  <div className="form-group">
                    <label htmlFor={`item-qty-${it.key}`}>Qty</label>
                    <input id={`item-qty-${it.key}`} type="number" className="form-control qty-input" required min={1} value={it.quantity} onChange={(e) => setItem(it.key, { quantity: e.target.value })} />
                  </div>
                  <div className="form-group">
                    <span className="form-label-spacer" aria-hidden="true">&nbsp;</span>
                    <button type="button" className="btn btn-ghost btn-sm remove-btn" aria-label="Remove item" onClick={() => setItems((list) => list.filter((x) => x.key !== it.key))}>X</button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="form-group" style={{ marginTop: 18 }}>
            <label htmlFor="notes">Internal notes</label>
            <textarea id="notes" className="form-control" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Submitting…' : 'Submit order'}</button>
        </div>
      </form>
    </Modal>
  );
}
