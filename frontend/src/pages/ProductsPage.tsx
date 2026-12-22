import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { apiJson, newSubmitKey } from '@/lib/api';
import { useLoad } from '@/lib/useLoad';
import { getUser, isAdminTier, isSuperAdmin } from '@/lib/session';
import { ConfirmDialog, ErrorText, Modal } from '@/components/Modal';
import { toast } from '@/components/Toast';
import Select from '@/components/Select';
import { Skeleton, TableSkeletonRows } from '@/components/Skeleton';
import StatusBadge, { stockTone } from '../components/StatusBadge';
import { fmtDate } from '@/lib/format';
import { fieldError } from '@/lib/formErrors';

// Field names follow GET /api/products, /api/products/:id and /api/products/:id/stock.
type Product = {
  id: number; name: string; sku: string; current_sku?: string | null; unit_price: string; reorder_level: number;
  unit_of_measure: string; track_expiry: boolean; notes: string | null; category_id: number; category_name?: string | null;
  supplier_id: number | null; total_stock?: string | number; location_stock?: string | number;
  earliest_expiry?: string | null; initial_expiry_date?: string | null;
};
type Option = { id: number; name: string };
type Location = Option & { code: string; color?: string | null };
type Refs = { categories: Option[]; suppliers: Option[]; locations: Location[] };
type StockRow = { location_id: number; location_name: string; location_code: string; quantity: number | string };
type Row = { locationId: number; name: string; code: string; current: number };

const UNITS = [
  { v: 'pcs', l: 'Pieces (pcs)', c: 'Count' }, { v: 'units', l: 'Units', c: 'Count' }, { v: 'sets', l: 'Sets', c: 'Count' },
  { v: 'pairs', l: 'Pairs', c: 'Count' }, { v: 'dozen', l: 'Dozen', c: 'Count' }, { v: 'gross', l: 'Gross', c: 'Count' },
  { v: 'ream', l: 'Ream (Paper)', c: 'Count' }, { v: 'sheet', l: 'Sheet', c: 'Count' }, { v: 'pad', l: 'Pad', c: 'Count' },
  { v: 'box', l: 'Box / Case', c: 'Packaging' }, { v: 'pack', l: 'Pack / Sachet', c: 'Packaging' },
  { v: 'bundle', l: 'Bundle / Crate', c: 'Packaging' }, { v: 'roll', l: 'Roll / Spool', c: 'Packaging' },
  { v: 'bag', l: 'Bag / Pouch', c: 'Packaging' }, { v: 'carton', l: 'Carton', c: 'Packaging' },
  { v: 'pallet', l: 'Pallet', c: 'Packaging' }, { v: 'tray', l: 'Tray', c: 'Packaging' }, { v: 'tube', l: 'Tube', c: 'Packaging' },
  { v: 'bottle', l: 'Bottle / Vial', c: 'Packaging' }, { v: 'can', l: 'Can / Jar', c: 'Packaging' },
  { v: 'drum', l: 'Drum / Barrel', c: 'Packaging' }, { v: 'bin', l: 'Bin / Tank', c: 'Packaging' },
  { v: 'kg', l: 'Kilograms (kg)', c: 'Weight' }, { v: 'g', l: 'Grams (g)', c: 'Weight' }, { v: 'mg', l: 'Milligrams (mg)', c: 'Weight' },
  { v: 'ton', l: 'Metric Ton (t)', c: 'Weight' }, { v: 'lb', l: 'Pounds (lb)', c: 'Weight' }, { v: 'oz', l: 'Ounces (oz)', c: 'Weight' },
  { v: 'L', l: 'Liters (L)', c: 'Volume' }, { v: 'ml', l: 'Milliliters (ml)', c: 'Volume' }, { v: 'gal', l: 'Gallons (gal)', c: 'Volume' },
  { v: 'fl-oz', l: 'Fluid Ounces (fl oz)', c: 'Volume' }, { v: 'cup', l: 'Cup', c: 'Volume' }, { v: 'pint', l: 'Pint', c: 'Volume' },
  { v: 'qt', l: 'Quart', c: 'Volume' }, { v: 'm', l: 'Meters (m)', c: 'Length' }, { v: 'cm', l: 'Centimeters (cm)', c: 'Length' },
  { v: 'mm', l: 'Millimeters (mm)', c: 'Length' }, { v: 'km', l: 'Kilometers (km)', c: 'Length' }, { v: 'ft', l: 'Feet (ft)', c: 'Length' },
  { v: 'in', l: 'Inches (in)', c: 'Length' }, { v: 'yd', l: 'Yards (yd)', c: 'Length' },
  { v: 'sq-m', l: 'Square Meters (sq m)', c: 'Area' }, { v: 'sq-ft', l: 'Square Feet (sq ft)', c: 'Area' }, { v: 'acre', l: 'Acre', c: 'Area' },
];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const NO_REFS: Refs = { categories: [], suppliers: [], locations: [] };

const ic = { 'aria-hidden': true, width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
const BOX = 'M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z';
const hint = { color: 'var(--fg-4)', fontWeight: 400, textTransform: 'none', letterSpacing: 0 } as const;
const note = { marginTop: 4, fontSize: 12, color: 'var(--fg-4)' } as const;
const stateText = { textAlign: 'center', padding: 40, color: 'var(--fg-4)', fontSize: 13 } as const;
const stockGrid = { display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 80px', gap: 12 } as const;

function expiry(date?: string | null) {
  if (!date) return <span style={{ color: 'var(--fg-4)' }}>—</span>;
  const d = new Date(date); d.setHours(0, 0, 0, 0);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const days = Math.floor((d.getTime() - today.getTime()) / 86400000);
  const color = days < 0 ? 'var(--danger)' : days < 30 ? 'var(--warning)' : 'var(--success)';
  // Spelled out as well as coloured, so the state doesn't depend on colour alone.
  const label = days < 0 ? 'Expired' : days === 0 ? 'Expires today' : days < 30 ? `${days}d left` : '';
  return (
    <span className="mono" style={{ fontSize: 12, color }}>
      {fmtDate(d)}
      {label && <span style={{ display: 'block', fontWeight: 600 }}>{label}</span>}
    </span>
  );
}

function stockBadge(p: Product) {
  // The list already carries the total: every location for super admins, their own location for everyone else.
  const total = Number(p.total_stock ?? p.location_stock ?? 0);
  return <StatusBadge tone={stockTone(total, p.reorder_level)}>{total} in stock</StatusBadge>;
}

export default function ProductsPage() {
  const user = getUser();
  const superAdmin = isSuperAdmin(user); // the server lets only super admins edit or delete a product
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [editing, setEditing] = useState<Product | 'new' | null>(null);
  const [adjusting, setAdjusting] = useState<Product | null>(null);
  const [deleting, setDeleting] = useState<Product | null>(null);
  const [actionError, setActionError] = useState('');

  const products = useLoad(() => {
    const q = new URLSearchParams();
    if (search) q.set('search', search);
    if (categoryId) q.set('category_id', categoryId);
    if (supplierId) q.set('supplier_id', supplierId);
    return apiJson<any>(`/products?${q}`).then((r) => (r.data ?? []) as Product[]);
  }, [search, categoryId, supplierId]);
  const refs = useLoad(() => Promise.all([apiJson<any>('/categories'), apiJson<any>('/suppliers'), apiJson<any>('/locations')])
    .then(([c, s, l]): Refs => ({ categories: c.data ?? [], suppliers: s.data ?? [], locations: l.data ?? [] })), []);
  const { categories, suppliers } = refs.data ?? NO_REFS;
  const error = products.error || refs.error || actionError;

  // `?focus=<id>` (from Locations) scrolls to that product and highlights its row.
  const focusId = Number(useSearchParams()[0].get('focus')) || null;
  const focusRow = useRef<HTMLTableRowElement>(null);
  useEffect(() => { focusRow.current?.scrollIntoView({ block: 'center' }); }, [products.data]);

  // Edit needs the full record (initial expiry date), so fetch it before opening the dialog.
  async function openEdit(id: number) {
    setActionError('');
    try { setEditing((await apiJson<any>(`/products/${id}`)).data); }
    catch (e: any) { setActionError(e.message || 'Could not load the product.'); }
  }

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <div className="header-eyebrow"><span>Catalog &middot; SKU registry</span></div>
          <h1>Products</h1>
          <p>Every item on file &middot; SKU, stock posture, and movement</p>
        </div>
        <div className="header-actions">
          {isAdminTier(user) && (
            <button className="btn btn-accent" onClick={() => setEditing('new')}>
              <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
              New product
            </button>
          )}
        </div>
      </header>

      <section className="products-page" style={{ padding: '0 32px' }}>
        {!products.data && !products.error ? (
          <div className="search-bar" aria-hidden="true">
            <Skeleton width={280} height={38} radius={6} />
            <Skeleton width={180} height={38} radius={6} />
            <Skeleton width={180} height={38} radius={6} />
          </div>
        ) : (
          <div className="search-bar">
            <input type="text" className="form-control" style={{ maxWidth: 280 }} placeholder="Search by name or SKU…" aria-label="Search products"
              value={search} onChange={(e) => setSearch(e.target.value)} />
            <Select style={{ maxWidth: 180 }} ariaLabel="Category" value={categoryId} onChange={setCategoryId}
              options={[{ value: '', label: 'All categories' }, ...categories.map((c) => ({ value: String(c.id), label: c.name }))]} />
            <Select style={{ maxWidth: 180 }} ariaLabel="Supplier" value={supplierId} onChange={setSupplierId}
              options={[{ value: '', label: 'All suppliers' }, ...suppliers.map((s) => ({ value: String(s.id), label: s.name }))]} />
          </div>
        )}
        {error && <div style={{ marginTop: 12 }}><ErrorText message={error} /></div>}

        <div className="table-container">
        <table className="stack-table">
          <thead>
            <tr><th>Product</th><th>Category</th><th style={{ textAlign: 'right' }}>Price</th><th>Stock</th><th>Expiry</th><th style={{ textAlign: 'right' }}>Actions</th></tr>
          </thead>
          <tbody>
            {!products.data && products.loading && <TableSkeletonRows rows={8} cols={[{w:'75%',h:12,lines:2,circle:30},{w:'60%'},{w:'50%',right:true},{w:72,pill:72},{w:'55%'},{w:84,right:true}]} />}
            {products.data?.map((p) => (
              <tr key={p.id} ref={p.id === focusId ? focusRow : undefined} style={p.id === focusId ? { background: 'var(--hover)' } : undefined}>
                <td data-label="Product">
                  <div style={{ display: 'flex', alignItems: 'center' }}>
                    <span className="product-thumb"><svg {...ic}><path d={BOX} /><path d="M3.27 6.96L12 12.01l8.73-5.05" /><line x1="12" y1="22.08" x2="12" y2="12" /></svg></span>
                    <div className="product-info">
                      <span className="product-name">{p.name}</span>
                      <span className="product-sku">{p.current_sku || p.sku}</span>
                    </div>
                  </div>
                </td>
                <td data-label="Category" style={{ color: 'var(--fg-3)' }}>{p.category_name || '—'}</td>
                <td data-label="Price" style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", color: 'var(--fg-2)' }}>₱{Number.parseFloat(p.unit_price).toFixed(2)}</td>
                <td data-label="Stock">{stockBadge(p)}</td>
                <td data-label="Expiry">{expiry(p.earliest_expiry)}</td>
                <td data-label="Actions" style={{ textAlign: 'right' }}>
                  <button className="action-btn" title="View History" aria-label={`Stock history for ${p.name}`} onClick={() => navigate(`/stock-history?product_id=${p.id}`)}>
                    <svg {...ic}><circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" /></svg>
                  </button>
                  <button className="action-btn adjust-btn" title="Adjust stock" aria-label={`Adjust stock for ${p.name}`} onClick={() => setAdjusting(p)}>
                    <svg {...ic}><path d={BOX} /><line x1="12" y1="8" x2="12" y2="16" /><line x1="8" y1="12" x2="16" y2="12" /></svg>
                  </button>
                  {superAdmin && <>
                    <button className="action-btn edit-btn" title="Edit" aria-label={`Edit ${p.name}`} onClick={() => openEdit(p.id)}>
                      <svg {...ic}><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" /><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" /></svg>
                    </button>
                    <button className="action-btn delete-btn" title="Delete" aria-label={`Delete ${p.name}`} onClick={() => setDeleting(p)}>
                      <svg {...ic}><polyline points="3 6 5 6 21 6" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></svg>
                    </button>
                  </>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
        {products.data?.length === 0 && <div style={stateText}>No products found.</div>}

        {editing && <ProductDialog product={editing === 'new' ? null : editing} refs={refs.data ?? NO_REFS}
          onClose={() => { setEditing(null); products.reload(); }} onSaved={() => { setEditing(null); products.reload(); }} />}
        {adjusting && <StockDialog product={adjusting} locations={refs.data?.locations ?? []}
          onClose={() => { setAdjusting(null); products.reload(); }} onSaved={() => { setAdjusting(null); products.reload(); }} />}
        {deleting && <ConfirmDialog title="Delete product" text={`Are you sure you want to delete ${deleting.name}?`} confirmLabel="Delete" danger
          onConfirm={() => apiJson(`/products/${deleting.id}`, { method: 'DELETE' }).then(() => { toast(`Product “${deleting.name}” deleted`); products.reload(); })} onClose={() => setDeleting(null)} />}
      </section>
    </>
  );
}

/** New product (created at the first selected location, which sets the SKU) or edit of a product's details. Stock goes through StockDialog. */
function ProductDialog({ product, refs, onClose, onSaved }: { product: Product | null; refs: Refs; onClose: () => void; onSaved: () => void }) {
  const user = getUser();
  const superAdmin = isSuperAdmin(user);
  // Sub-admins create products at their own location only (the server enforces it too).
  const locations = superAdmin ? refs.locations : refs.locations.filter((l) => l.id === user?.location_id);
  const [selected, setSelected] = useState<number[]>(() => (!product && !superAdmin && user?.location_id != null ? [user.location_id] : []));
  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);

  const [y, m, d] = (product?.initial_expiry_date || '').split('T')[0].split('-');
  // A unit outside the list (CSV import allows free text) is kept as it is, never silently replaced.
  const unit0 = product ? (UNITS.find((u) => u.v === product.unit_of_measure)
    ?? (product.unit_of_measure ? { v: product.unit_of_measure, l: product.unit_of_measure } : UNITS[0])) : null;
  const [f, setF] = useState({
    name: product?.name ?? '', category_id: product ? String(product.category_id) : '', supplier_id: product?.supplier_id ? String(product.supplier_id) : '',
    unit_price: product?.unit_price ?? '', reorder_level: product ? String(product.reorder_level) : '', initial_quantity: '0',
    track_expiry: product?.track_expiry ?? false, exp_month: m ? String(Number(m) - 1) : '', exp_day: d ? String(Number(d)) : '', exp_year: y ?? '',
    notes: product?.notes ?? '',
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: e.target.value }));
  const [unit, setUnit] = useState(unit0?.v ?? '');
  const [unitText, setUnitText] = useState(unit0?.l ?? '');
  const [unitOpen, setUnitOpen] = useState(false);
  const [unitActive, setUnitActive] = useState(0);
  const [error, setError] = useState('');
  const [submitKey] = useState(newSubmitKey);
  const [saving, setSaving] = useState(false);

  const q = unitText.trim().toLowerCase();
  const unitMatches = UNITS.filter((u) => u.l.toLowerCase().includes(q) || u.v.toLowerCase().includes(q)).slice(0, 4);
  const [thisYear] = useState(() => new Date().getFullYear());

  const first = selected[0];
  const nextSku = useLoad(() => (product || first == null ? Promise.resolve(null)
    : apiJson<any>(`/products/next-sku?location_id=${first}`).then((r) => r.data.sku as string)), [first]);
  const skuText = product ? `Current SKU: ${product.current_sku || product.sku}`
    : first != null && nextSku.error ? 'SKU will be generated on save.'
    : first != null && nextSku.data ? `Generated SKU: ${nextSku.data}`
    : 'SKU will be generated from the first selected location.';

  const firstLoc = refs.locations.find((l) => l.id === first);
  const pickerLabel = selected.length === 0 ? 'Select locations'
    : selected.length > 1 ? `${selected.length} locations selected`
    : firstLoc ? `${firstLoc.name} (${firstLoc.code})` : '1 location';

  useEffect(() => {
    if (!pickerOpen) return;
    const close = (e: MouseEvent) => { if (!pickerRef.current?.contains(e.target as Node)) setPickerOpen(false); };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [pickerOpen]);

  function pickUnit(u: (typeof UNITS)[number]) { setUnit(u.v); setUnitText(u.l); setUnitOpen(false); }
  function openUnits() { setUnitOpen(true); setUnitActive(0); }
  function unitKey(e: KeyboardEvent) {
    if (e.key === 'Escape' && unitOpen) { e.stopPropagation(); setUnitOpen(false); return; } // close the list, not the dialog
    if (!unitOpen || unitMatches.length === 0) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setUnitActive((i) => (i + 1) % unitMatches.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setUnitActive((i) => (i - 1 + unitMatches.length) % unitMatches.length); }
    else if (e.key === 'Enter') { e.preventDefault(); pickUnit(unitMatches[Math.min(unitActive, unitMatches.length - 1)]); }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (!product && selected.length === 0) return fieldError('prod-locations', 'Choose at least one location.');
    if (!unit) return fieldError('unit_search', 'Pick a unit from the list.');
    const body: Record<string, unknown> = {
      name: f.name, category_id: parseInt(f.category_id, 10), supplier_id: f.supplier_id ? parseInt(f.supplier_id, 10) : null,
      unit_price: parseFloat(f.unit_price), reorder_level: f.reorder_level === '' ? 10 : parseInt(f.reorder_level, 10),
      unit_of_measure: unit, track_expiry: f.track_expiry, notes: f.notes.trim() || null,
    };
    const expParts = [f.exp_month, f.exp_day, f.exp_year].filter((v) => v !== '').length;
    if (f.track_expiry && expParts > 0 && expParts < 3) return fieldError('exp_month', 'Enter month, day and year, or leave all three empty.');
    if (f.track_expiry && expParts === 3) {
      const date = `${f.exp_year}-${String(Number(f.exp_month) + 1).padStart(2, '0')}-${String(parseInt(f.exp_day, 10)).padStart(2, '0')}`;
      if (Number(f.exp_year) < 2000 || Number(f.exp_year) > 9999) return fieldError('exp_month', 'Enter a 4-digit year.');
      if (date < new Date().toISOString().split('T')[0]) return fieldError('exp_month', 'Expiry date can’t be in the past.');
      body.expiry_date = date;
    }
    if (!product) Object.assign(body, { location_id: first, initial_quantity: parseInt(f.initial_quantity, 10) || 0 });
    setSaving(true);
    try {
      await apiJson(product ? `/products/${product.id}` : '/products', { method: product ? 'PUT' : 'POST', headers: { 'Idempotency-Key': submitKey }, body: JSON.stringify(body) });
      toast(`Product “${f.name}” ${product ? 'updated' : 'added'}`);
      onSaved();
    } catch (err: any) { setError(err.message || 'Could not save the product.'); setSaving(false); }
  }

  return (
    <Modal scope="products-page" title={product ? 'Edit product' : 'New product'} onClose={onClose}>
      <form onSubmit={submit}>
        <ErrorText message={error} />
        <div className="form-grid" style={{ gridTemplateColumns: '1fr' }}>
          <div className="form-group">
            <label htmlFor="name">Product name</label>
            <input type="text" id="name" className="form-control" required placeholder="Wireless Mouse M1" value={f.name} onChange={set('name')} autoFocus />
          </div>
        </div>

        <div className="form-grid">
          <div className="form-group">
            <label id="prod-locations-label">Locations</label>
            <div className="multi-select-wrap" ref={pickerRef}
              onKeyDown={(e) => { if (e.key === 'Escape' && pickerOpen) { e.stopPropagation(); setPickerOpen(false); pickerRef.current?.querySelector('button')?.focus(); } }}>
              {!product && <input tabIndex={-1} aria-hidden="true" required value={selected.length ? 'ok' : ''} onChange={() => {}} style={{ position: 'absolute', opacity: 0, width: 0, height: 0, pointerEvents: 'none' }} />}
              <button type="button" id="prod-locations" className="form-control multi-select-btn" aria-labelledby="prod-locations-label" aria-describedby="prod-locations-value" aria-expanded={pickerOpen} onClick={() => setPickerOpen((o) => !o)} disabled={!!product}>
                <span id="prod-locations-value">{pickerLabel}</span>
                <svg aria-hidden="true" width="10" height="6" viewBox="0 0 10 6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M1 1l4 4 4-4" /></svg>
              </button>
              {pickerOpen && (
                <div className="multi-select-dropdown"><div>
                  {locations.map((l) => (
                    <label className="multi-select-option" key={l.id}>
                      <input type="checkbox" checked={selected.includes(l.id)}
                        onChange={(e) => { const on = e.target.checked; setSelected((s) => (on ? [...s, l.id] : s.filter((id) => id !== l.id))); }} />
                      <span className="loc-dot" style={{ background: l.color || '#6c757d' }} />
                      <span className="loc-label">{l.name}</span>
                      <span className="loc-code">{l.code}</span>
                    </label>
                  ))}
                </div></div>
              )}
            </div>
            <div className="sku-preview">{skuText}</div>
          </div>
          <div className="form-group">
            <label htmlFor="category_id">Category</label>
            <Select id="category_id" required value={f.category_id} onChange={(v) => setF((s) => ({ ...s, category_id: v }))}
              options={[{ value: '', label: 'Select category' }, ...refs.categories.map((c) => ({ value: String(c.id), label: c.name }))]} />
          </div>
        </div>

        <div className="form-grid">
          <div className="form-group">
            <label htmlFor="supplier_id">Supplier <span style={hint}>(optional)</span></label>
            <Select id="supplier_id" value={f.supplier_id} onChange={(v) => setF((s) => ({ ...s, supplier_id: v }))}
              options={[{ value: '', label: 'None' }, ...refs.suppliers.map((s) => ({ value: String(s.id), label: s.name }))]} />
          </div>
          <div className="form-group">
            <label htmlFor="unit_search">Unit <span style={hint}>(standardized)</span></label>
            <div className="combobox">
              <input type="text" id="unit_search" className="form-control" placeholder="e.g. pcs, kg..." autoComplete="off" spellCheck={false} required
                role="combobox" aria-expanded={unitOpen} value={unitText}
                onChange={(e) => { setUnitText(e.target.value); setUnit(''); openUnits(); }}
                onFocus={openUnits} onBlur={() => setUnitOpen(false)} onKeyDown={unitKey} />
              {unitOpen && (
                // preventDefault keeps focus in the input, so picking an option isn't lost to the blur
                <div className="combobox-panel" role="listbox" onMouseDown={(e) => e.preventDefault()}>
                  {unitMatches.length === 0 ? <div className="combobox-empty">No matching units.</div> : unitMatches.map((u, i) => (
                    <div key={u.v} role="option" aria-selected={i === unitActive} className={`combobox-option ${i === unitActive ? 'active' : ''}`} onMouseDown={() => pickUnit(u)}>
                      <span className="opt-label">{u.l}</span>
                      <span className="opt-category">{u.c}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="form-grid">
          <div className="form-group">
            <label htmlFor="unit_price">Unit price (₱)</label>
            <input type="number" id="unit_price" className="form-control" required step="0.01" min="0" placeholder="0.00" value={f.unit_price} onChange={set('unit_price')} />
          </div>
          <div className="form-group">
            <label htmlFor="reorder_level">Reorder level <span style={hint}>(defaults to 10)</span></label>
            <input type="number" id="reorder_level" className="form-control" min="0" placeholder="10" value={f.reorder_level} onChange={set('reorder_level')} />
          </div>
        </div>

        {!product && (
          <div className="form-grid">
            <div className="form-group">
              <label htmlFor="initial_quantity">Initial quantity</label>
              <input type="number" id="initial_quantity" className="form-control" min="0" placeholder="0" value={f.initial_quantity} onChange={set('initial_quantity')} />
              <div style={note}>Stock to add at the selected location(s).</div>
            </div>
            <div className="form-group" style={{ display: 'flex', alignItems: 'flex-end', paddingBottom: 26 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, margin: 0, textTransform: 'none', letterSpacing: 0, fontSize: 13, color: 'var(--fg-2)', fontWeight: 400, cursor: 'pointer' }}>
                <input type="checkbox" checked={f.track_expiry} style={{ width: 'auto', height: 'auto', cursor: 'pointer' }}
                  onChange={(e) => { const on = e.target.checked; setF((s) => (on ? { ...s, track_expiry: true } : { ...s, track_expiry: false, exp_month: '', exp_day: '', exp_year: '' })); }} />
                Track expiry dates
              </label>
            </div>
          </div>
        )}

        {f.track_expiry && (
          <div className="form-group">
            <label htmlFor="exp_month">Expiry date <span style={hint}>(optional)</span></label>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <Select id="exp_month" style={{ flex: 2 }} value={f.exp_month} onChange={(v) => setF((s) => ({ ...s, exp_month: v }))}
                options={[{ value: '', label: 'Month' }, ...MONTHS.map((name, i) => ({ value: String(i), label: name }))]} />
              <input type="number" className="form-control" placeholder="DD" min="1" max="31" style={{ flex: 1, textAlign: 'center' }} aria-label="Day"
                value={f.exp_day} onChange={set('exp_day')} />
              <Select style={{ flex: 1.5 }} ariaLabel="Year" value={f.exp_year} onChange={(v) => setF((s) => ({ ...s, exp_year: v }))}
                options={[{ value: '', label: 'Year' }, ...Array.from({ length: 101 }, (_, i) => thisYear + i).map((yr) => ({ value: String(yr), label: String(yr) }))]} />
            </div>
            <div style={note}>Easily select the month and year of expiration.</div>
          </div>
        )}

        <div className="form-group">
          <label htmlFor="notes">Notes <span style={hint}>(optional)</span></label>
          <textarea id="notes" className="form-control" rows={3} maxLength={2000} value={f.notes} onChange={set('notes')}
            placeholder="Status, handling instructions, or anything worth noting about this product." />
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Per-location stock editor: type a new total per location, or add the product to another location. Saved in one request. */
function StockDialog({ product, locations, onClose, onSaved }: { product: Product; locations: Location[]; onClose: () => void; onSaved: () => void }) {
  const user = getUser();
  // Staff and sub-admins may only change their own location; the server rejects the whole save otherwise.
  const editable = (id: number) => isSuperAdmin(user) || id === user?.location_id;
  const stock = useLoad(() => apiJson<any>(`/products/${product.id}/stock`).then((r) => (r.data ?? []) as StockRow[]), [product.id]);
  const [added, setAdded] = useState<Row[]>([]);
  const [targets, setTargets] = useState<Record<number, string>>({});
  const [newLoc, setNewLoc] = useState('');
  const [newQty, setNewQty] = useState('');
  const [error, setError] = useState('');
  const [submitKey] = useState(newSubmitKey);
  const [saving, setSaving] = useState(false);

  // Only locations holding stock get a row; drained or never-stocked locations are offered under "Add to another location".
  const rows: Row[] = [
    ...(stock.data ?? []).filter((s) => Number(s.quantity) > 0)
      .map((s) => ({ locationId: s.location_id, name: s.location_name, code: s.location_code, current: Number(s.quantity) })),
    ...added,
  ];
  const target = (r: Row) => targets[r.locationId] ?? String(r.current);
  const addable = locations.filter((l) => editable(l.id) && !rows.some((r) => r.locationId === l.id));
  const message = error || stock.error;

  function addLocation() {
    setError('');
    const qty = parseInt(newQty, 10);
    const loc = locations.find((l) => String(l.id) === newLoc);
    if (!loc) return fieldError('stock-new-loc', 'Choose a location.');
    if (!Number.isInteger(qty) || qty <= 0) return fieldError('stock-new-qty', 'Enter a whole number of 1 or more.');
    setAdded((a) => [...a, { locationId: loc.id, name: loc.name, code: loc.code, current: 0 }]);
    setTargets((t) => ({ ...t, [loc.id]: String(qty) }));
    setNewLoc(''); setNewQty('');
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    const changes: { location_id: number; target_quantity: number }[] = [];
    for (const r of rows) {
      const t = Number(target(r));
      if (!Number.isInteger(t) || t < 0) return setError('Quantities must be non-negative whole numbers.');
      if (t !== r.current) changes.push({ location_id: r.locationId, target_quantity: t });
    }
    if (changes.length === 0) return onClose();
    setSaving(true);
    try {
      await apiJson(`/products/${product.id}/adjust-stock`, { method: 'POST', headers: { 'Idempotency-Key': submitKey }, body: JSON.stringify({ changes }) });
      toast(`Stock updated for “${product.name}”`);
      onSaved();
    } catch (err: any) { setError(err.message || 'Could not save changes.'); setSaving(false); }
  }

  return (
    <Modal scope="products-page" title="Adjust stock" onClose={onClose} width={680}>
      <form onSubmit={submit}>
        <div style={{ padding: '0 0 12px', color: 'var(--fg-3)', fontSize: 12 }}>
          <div style={{ color: 'var(--fg-1)', fontSize: 14, fontWeight: 500 }}>{product.name}</div>
          <div className="mono" style={{ marginTop: 2 }}>{product.current_sku || product.sku}</div>
        </div>

        <div className="form-grid" style={{ gridTemplateColumns: '1fr', gap: 4 }}>
          <div style={{ ...stockGrid, padding: '8px 4px', fontSize: 12, color: 'var(--fg-4)', textTransform: 'uppercase', letterSpacing: '0.06em', borderBottom: '1px solid var(--border)' }}>
            <div>Location</div><div style={{ textAlign: 'right' }}>Current</div><div style={{ textAlign: 'right' }}>New total</div><div style={{ textAlign: 'right' }}>Δ</div>
          </div>
          <div>
            {!stock.data && stock.loading && <div style={{ padding: '8px 0' }} aria-hidden="true">{Array.from({length:4}).map((_,i)=><div key={i} style={{display:'grid',gridTemplateColumns:'1.2fr .5fr .8fr .5fr',gap:12,padding:'12px 4px',borderBottom:'1px solid var(--border)'}}><div><div className="skel" style={{height:12,width:'70%',marginBottom:8}} /><div className="skel" style={{height:10,width:'40%'}} /></div><div className="skel" style={{height:12,width:'60%',marginLeft:'auto'}} /><div className="skel" style={{height:34,width:'100%'}} /><div className="skel" style={{height:12,width:'50%',marginLeft:'auto'}} /></div>)}</div>}
            {rows.map((r) => {
              const t = Number(target(r));
              const delta = t - r.current;
              const color = !Number.isFinite(t) || delta === 0 ? 'var(--fg-4)' : delta > 0 ? 'var(--success)' : 'var(--danger)';
              return (
                <div key={r.locationId} className="stock-row" style={{ ...stockGrid, padding: '10px 4px', alignItems: 'center', borderBottom: '1px solid var(--border)' }}>
                  <div>
                    <div style={{ color: 'var(--fg-1)', fontSize: 13 }}>{r.name || '—'}</div>
                    <div className="mono" style={{ color: 'var(--fg-4)', fontSize: 12 }}>{r.code}</div>
                  </div>
                  <div className="mono" style={{ textAlign: 'right', color: 'var(--fg-2)' }}>{r.current}</div>
                  <div>
                    <input type="number" min="0" required className="form-control" style={{ textAlign: 'right' }} aria-label={`New total at ${r.name}`}
                      value={target(r)} disabled={!editable(r.locationId)}
                      onChange={(e) => { const v = e.target.value; setTargets((s) => ({ ...s, [r.locationId]: v })); }} />
                  </div>
                  <div className="mono" style={{ textAlign: 'right', color }}>{!Number.isFinite(t) ? '—' : delta > 0 ? `+${delta}` : delta}</div>
                </div>
              );
            })}
          </div>
          {stock.data && rows.length === 0 && (
            <div style={{ padding: '24px 4px', textAlign: 'center', color: 'var(--fg-4)', fontSize: 13 }}>This product isn't at any location yet. Add it to one below.</div>
          )}
        </div>

        <details style={{ marginTop: 16 }}>
          <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--fg-3)', textTransform: 'uppercase', letterSpacing: '0.06em', padding: '8px 0', userSelect: 'none' }}>
            Add to another location
          </summary>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 12, marginTop: 12, alignItems: 'end' }}>
            <div className="form-group" style={{ margin: 0 }}>
              <label htmlFor="stock-new-loc">Location</label>
              <Select id="stock-new-loc" value={newLoc} onChange={setNewLoc}
                options={[{ value: '', label: 'Select location…' }, ...addable.map((l) => ({ value: String(l.id), label: `${l.name} (${l.code})` }))]} />
            </div>
            <div className="form-group" style={{ margin: 0 }}>
              <label htmlFor="stock-new-qty">Initial quantity</label>
              <input type="number" id="stock-new-qty" className="form-control" min="1" placeholder="0" value={newQty} onChange={(e) => setNewQty(e.target.value)} />
            </div>
            <button type="button" className="btn btn-ghost" onClick={addLocation}>Add</button>
          </div>
        </details>

        {message && <div style={{ marginTop: 12 }}><ErrorText message={message} /></div>}

        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={saving || !stock.data}>{saving ? 'Saving…' : 'Save changes'}</button>
        </div>
      </form>
    </Modal>
  );
}
