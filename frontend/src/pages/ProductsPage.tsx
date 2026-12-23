import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import { useLoad } from '@/lib/useLoad';
import { can } from '@/lib/session';
import { ConfirmDialog, ErrorText } from '@/components/Modal';
import ProductPhoto from '@/components/ProductPhoto';
import CountFirst from '@/components/stock/CountFirst';
import { toast } from '@/components/Toast';
import Select from '@/components/Select';
import { Skeleton, TableSkeletonRows } from '@/components/Skeleton';
import StatusBadge, { stockTone } from '../components/StatusBadge';
import { fmtDate, fullName } from '@/lib/format';

// Field names follow GET /api/products.
type Product = {
  id: number; name: string; strength: string | null; sku: string; unit_price: string; low_level: number; fill_level: number;
  category_name?: string | null; total_stock?: string | number | null; location_stock?: string | number | null;
  earliest_expiry?: string | null; has_photos: boolean; photo_version: string | null;
};
type Option = { id: number; name: string };
type Refs = { categories: Option[]; suppliers: Option[] };

const NO_REFS: Refs = { categories: [], suppliers: [] };

const ic = { 'aria-hidden': true, width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
const stateText = { textAlign: 'center', padding: 40, color: 'var(--fg-4)', fontSize: 13 } as const;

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
  if (p.total_stock === null || p.location_stock === null) return <CountFirst id={p.id} />;
  // The list already carries the total: every site for admins, their own site for staff.
  const total = Number(p.total_stock ?? p.location_stock ?? 0);
  return <StatusBadge tone={stockTone(total, p)}>{total} in stock</StatusBadge>;
}

export default function ProductsPage() {
  const canEdit = can('products.edit');
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [deleting, setDeleting] = useState<Product | null>(null);

  const products = useLoad(() => {
    const q = new URLSearchParams();
    if (search) q.set('search', search);
    if (categoryId) q.set('category_id', categoryId);
    if (supplierId) q.set('supplier_id', supplierId);
    return apiJson<any>(`/products?${q}`).then((r) => (r.data ?? []) as Product[]);
  }, [search, categoryId, supplierId]);
  const refs = useLoad(() => Promise.all([apiJson<any>('/categories'), apiJson<any>('/suppliers')])
    .then(([c, s]): Refs => ({ categories: c.data ?? [], suppliers: s.data ?? [] })), []);
  const { categories, suppliers } = refs.data ?? NO_REFS;
  const error = products.error || refs.error;

  // `?focus=<id>` (from Sites) scrolls to that product and highlights its row.
  const focusId = Number(useSearchParams()[0].get('focus')) || null;
  const focusRow = useRef<HTMLTableRowElement>(null);
  useEffect(() => { focusRow.current?.scrollIntoView({ block: 'center' }); }, [products.data]);

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <h1>Products</h1>
          <p>Every item on file, with its code, stock and expiry</p>
        </div>
        <div className="header-actions">
          {canEdit && (
            <Link to="/products/new" className="btn btn-accent">
              <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
              New product
            </Link>
          )}
        </div>
      </header>

      <section className="products-page page-pad">
        {!products.data && !products.error ? (
          <div className="search-bar" aria-hidden="true">
            <Skeleton width={280} height={38} radius={6} />
            <Skeleton width={180} height={38} radius={6} />
            <Skeleton width={180} height={38} radius={6} />
          </div>
        ) : (
          <div className="search-bar">
            <input type="text" className="form-control" style={{ maxWidth: 280 }} placeholder="Search by name or code…" aria-label="Search products"
              value={search} onChange={(e) => setSearch(e.target.value)} />
            <Select style={{ maxWidth: 180 }} ariaLabel="Category" value={categoryId} onChange={setCategoryId}
              options={[{ value: '', label: 'All categories' }, ...categories.map((c) => ({ value: String(c.id), label: c.name }))]} />
            <Select style={{ maxWidth: 180 }} ariaLabel="Supplier" value={supplierId} onChange={setSupplierId}
              options={[{ value: '', label: 'All suppliers' }, ...suppliers.map((s) => ({ value: String(s.id), label: s.name }))]} />
          </div>
        )}
        {error && <div style={{ marginTop: 12 }}><ErrorText message={error} onRetry={() => { products.reload(); refs.reload(); }} /></div>}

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
                    <ProductPhoto product={p} />
                    <div className="product-info">
                      <Link to={`/products/${p.id}`} className="product-name">{fullName(p)}</Link>
                      <span className="product-sku">{p.sku}</span>
                      {!p.has_photos && <StatusBadge tone="neutral">Needs photos</StatusBadge>}
                    </div>
                  </div>
                </td>
                <td data-label="Category" style={{ color: 'var(--fg-3)' }}>{p.category_name || '—'}</td>
                <td data-label="Price" className="num" style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", color: 'var(--fg-2)' }}>₱{Number.parseFloat(p.unit_price).toFixed(2)}</td>
                <td data-label="Stock">{stockBadge(p)}</td>
                <td data-label="Expiry">{expiry(p.earliest_expiry)}</td>
                <td data-label="Actions" style={{ textAlign: 'right' }}>
                  <button className="action-btn" title="View History" aria-label={`Stock history for ${fullName(p)}`} onClick={() => navigate(`/stock-history?product_id=${p.id}`)}>
                    <svg {...ic}><circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" /></svg>
                  </button>
                  {canEdit && <>
                    <button className="action-btn edit-btn" title="Edit" aria-label={`Edit ${fullName(p)}`} onClick={() => navigate(`/products/${p.id}/edit`)}>
                      <svg {...ic}><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" /><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" /></svg>
                    </button>
                    <button className="action-btn delete-btn" title="Delete" aria-label={`Delete ${fullName(p)}`} onClick={() => setDeleting(p)}>
                      <svg {...ic}><polyline points="3 6 5 6 21 6" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></svg>
                    </button>
                  </>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
        {products.data?.length === 0 && <div style={stateText}>{search || categoryId || supplierId ? 'No product matches. Change the search, the category or the supplier.' : canEdit ? 'No products yet. Press New product to add the first one.' : 'No products yet. An admin adds them.'}</div>}

        {deleting && <ConfirmDialog title="Delete product" text={`Are you sure you want to delete ${fullName(deleting)}?`} confirmLabel="Delete" danger
          onConfirm={() => apiJson(`/products/${deleting.id}`, { method: 'DELETE' }).then(() => { toast(`Product “${fullName(deleting)}” deleted`); products.reload(); })} onClose={() => setDeleting(null)} />}
      </section>
    </>
  );
}
