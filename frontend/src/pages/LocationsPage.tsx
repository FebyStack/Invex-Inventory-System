import { useState, type CSSProperties, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { apiJson, newSubmitKey } from '@/lib/api';
import { useLoad } from '@/lib/useLoad';
import { isSuperAdmin } from '@/lib/session';
import { ConfirmDialog, ErrorText, Modal } from '@/components/Modal';
import { toast } from '@/components/Toast';
import Select from '@/components/Select';

/** A table row that acts like a button: click, Enter or Space runs `fn`; Tab reaches it. */
const rowAction = (fn: () => void, label: string) => ({
  onClick: fn,
  onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); } },
  tabIndex: 0,
  'aria-label': label,
  className: 'row-action',
});
import ColorPicker from '@/components/ColorPicker';
import { Skeleton, SkeletonCards, TableSkeletonRows } from '@/components/Skeleton';
import StatusBadge, { stockTone } from '../components/StatusBadge';

// Shapes of GET /api/locations/summary and /api/locations/inventory-matrix. In the summary, `city` holds the
// address line and `region` the province (backend locationModel.getLocationSummary).
type LocStat = { id: number | 'all'; name: string; code: string; color: string | null; city: string | null; region: string | null; units: number; skus: number; low: number; out: number; value: number | string };
type Loc = LocStat & { id: number };
type Summary = { global: LocStat; locations: Loc[] };
type MatrixRow = {
  id: number; name: string; sku: string; current_sku: string | null; category_name: string | null; reorder_level: number | null;
  unit_price: number | string; total: number | string; by_location: Record<string, number>; by_location_sku?: Record<string, string>;
};
type Product = { id: number; name: string; sku: string };
type Status = { type: string; label: string; tone: string };

const SWATCHES = ['#7C7CFF', '#5EEAD4', '#D4D4D8', '#F472B6', '#A78BFA', '#F87171', '#4ADE80', '#60A5FA'];
const FALLBACK_DOTS = ['#7C7CFF', '#F472B6', '#D4D4D8', '#A78BFA', '#F87171', '#5EEAD4', '#4ADE80', '#60A5FA'];
const isHex = (c: unknown): c is string => typeof c === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c);
const dotFor = (loc: { color: string | null }, idx: number) => (isHex(loc.color) ? loc.color : FALLBACK_DOTS[idx % FALLBACK_DOTS.length]);
const fmt = (n: unknown) => Number(n).toLocaleString();
const fmtMoney = (n: unknown) => '₱' + fmt(Math.round(Number(n) || 0));

/** Suggested code from the name ("Main Warehouse"  "MW-01"), numbered after existing codes with the same base. */
function locationCode(name: string, codes: string[]) {
  const words = name.trim().toUpperCase().match(/[A-Z0-9]+/g) || [];
  const base = (words.length > 1 ? words.map((w) => w[0]).join('') : words[0] || '').slice(0, 6);
  if (!base) return '';
  const used = codes.map((c) => new RegExp(`^${base}-(\\d+)$`).exec(c || '')).filter((m) => m !== null).map((m) => Number(m[1]));
  return `${base}-${String(used.length ? Math.max(...used) + 1 : 1).padStart(2, '0')}`;
}

const PlusIcon = ({ size = 13 }: { size?: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
);
const ArrowIcon = ({ size }: { size: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><line x1="5" y1="12" x2="19" y2="12" /><polyline points="12 5 19 12 12 19" /></svg>
);
const CheckBlock = ({ title, sub }: { title: string; sub: string }) => (
  <div className="modal-success">
    <div className="check"><svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg></div>
    <div className="title">{title}</div>
    <div className="sub">{sub}</div>
  </div>
);
const subtitleStyle: CSSProperties = { fontSize: 12, color: 'var(--fg-4)', margin: '0 0 16px' };
const labelStyle: CSSProperties = { display: 'block', marginBottom: 8, fontSize: 12, fontWeight: 500, color: 'var(--fg-3)', textTransform: 'uppercase', letterSpacing: '0.02em' };
const rowStyle: CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'center' };

export default function LocationsPage() {
  const nav = useNavigate();
  const superAdmin = isSuperAdmin(); // the server allows create, delete and stock import for super admins only
  // The open location lives in the URL (`?location_id=`), so a notification link works even while this page is
  // open, and Back/Forward step between locations. An unknown id falls back to all locations.
  const [params, setParams] = useSearchParams();
  const active: number | 'all' = Number(params.get('location_id')) || 'all';
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [deleting, setDeleting] = useState<Loc | null>(null);
  const [notice, setNotice] = useState('');
  const { data, error, reload } = useLoad(() => Promise.all([
    apiJson<any>('/locations/summary'), apiJson<any>('/locations/inventory-matrix'), apiJson<any>('/products'),
  ]).then(([s, m, p]) => ({ summary: s.data as Summary, matrix: (m.data || []) as MatrixRow[], products: (p.data || []) as Product[] })), []);

  const summary = data?.summary;
  const idx = summary ? summary.locations.findIndex((l) => l.id === active) : -1;
  const isAll = idx < 0;
  const loc: LocStat | undefined = isAll ? summary?.global : summary?.locations[idx];

  const select = (id: number | 'all') => { setParams(id === 'all' ? {} : { location_id: String(id) }); setSearch(''); };
  const openImport = () => {
    if (!data?.products.length) return setNotice('Add a product before importing stock.');
    setNotice(''); setImporting(true);
  };

  const q = search.trim().toLowerCase();
  const matches = (...texts: string[]) => !q || texts.some((t) => t.toLowerCase().includes(q));
  const searchBar = (
    <div className="loc-search-bar">
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>
      <input type="text" className="form-control" placeholder="Search products by name, SKU, or category…" aria-label="Search products"
        style={{ maxWidth: 360, height: 34, fontSize: 12 }} value={search} onChange={(e) => setSearch(e.target.value)} />
    </div>
  );
  const goToProduct = (id: number) => nav(`/products?focus=${id}`);

  function allView(s: Summary, matrix: MatrixRow[]) {
    const rows = matrix
      .map((p) => {
        const total = Number(p.total || 0);
        const reorder = p.reorder_level || 0;
        const status = total === 0 ? ['out-of-stock', 'OUT'] : total <= reorder ? ['low-stock', 'LOW'] : ['in-stock', 'IN'];
        return { p, total, reorder, status, sku: p.current_sku || p.sku, cat: p.category_name || '—' };
      })
      .filter((r) => matches(r.p.name, r.sku, r.cat));
    return (
      <>
        <div className="loc-section-head">
          <div><div className="loc-section-title">Stock by location</div><div className="loc-section-sub">Click any location to view its detail</div></div>
        </div>
        <div className="table-container">
          <table>
            <thead>
              <tr>
                <th>Location</th><th>Code</th><th style={{ textAlign: 'right' }}>Units</th>
                <th style={{ textAlign: 'right' }}>Low</th><th style={{ textAlign: 'right' }}>Out</th>
                <th style={{ textAlign: 'right' }}>Value</th><th></th>
              </tr>
            </thead>
            <tbody>
              {s.locations.map((l, i) => {
                const d = dotFor(l, i + 1);
                return (
                  <tr key={l.id} {...rowAction(() => select(l.id), `Show ${l.name}`)}>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <span style={{ width: 8, height: 8, borderRadius: 2, background: d, display: 'inline-block', flex: '0 0 auto' }} />
                        <div>
                          <div style={{ color: 'var(--fg-1)', fontWeight: 500 }}>{l.name}</div>
                          <div style={{ color: 'var(--fg-4)', fontSize: 12, marginTop: 2 }}>{l.city || '—'}</div>
                        </div>
                      </div>
                    </td>
                    <td style={{ fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", color: 'var(--fg-3)', fontSize: 12 }}>{l.code}</td>
                    <td style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace" }}>{fmt(l.units)}</td>
                    <td style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", color: Number(l.low) > 0 ? 'var(--warning)' : 'var(--fg-3)' }}>{fmt(l.low)}</td>
                    <td style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", color: Number(l.out) > 0 ? 'var(--danger)' : 'var(--fg-3)' }}>{fmt(l.out)}</td>
                    <td style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace" }}>{fmtMoney(l.value)}</td>
                    <td style={{ textAlign: 'right', color: 'var(--fg-4)' }}><ArrowIcon size={13} /></td>
                  </tr>
                );
              })}
              {s.locations.length === 0 && <tr><td colSpan={7} style={{ padding: 24, textAlign: 'center', color: 'var(--fg-4)' }}>No locations yet.{superAdmin && ' Use “New location” above to add one.'}</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="loc-section-head">
          <div><div className="loc-section-title">Inventory · global</div><div className="loc-section-sub">Stock summed across all locations</div></div>
        </div>
        {searchBar}
        <div className="table-container">
          <table>
            <thead>
              <tr>
                <th>Product</th><th>SKU</th><th>Category</th>
                {s.locations.map((l) => <th key={l.id} style={{ textAlign: 'right' }}>{(l.code || '').split('-')[0]}</th>)}
                <th style={{ textAlign: 'right' }}>Total</th><th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ p, total, reorder, status, sku, cat }) => (
                <tr key={p.id} {...rowAction(() => goToProduct(p.id), `Open ${p.name}`)}>
                  <td style={{ color: 'var(--fg-1)', fontWeight: 500 }}>{p.name}</td>
                  <td style={{ fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", color: 'var(--fg-3)', fontSize: 12 }}>{sku}</td>
                  <td style={{ color: 'var(--fg-3)' }}>{cat}</td>
                  {s.locations.map((l) => {
                    const n = Number(p.by_location[l.id] || 0);
                    return <td key={l.id} style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", color: n === 0 ? 'var(--fg-4)' : n <= reorder / 2 ? 'var(--warning)' : 'var(--fg-2)' }}>{n}</td>;
                  })}
                  <td style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", color: 'var(--fg-1)' }}>{fmt(total)}</td>
                  <td><StatusBadge tone={stockTone(total, reorder)}>{status[1]}</StatusBadge></td>
                </tr>
              ))}
              {matrix.length === 0 ? <tr><td colSpan={5 + s.locations.length} style={{ padding: 24, textAlign: 'center', color: 'var(--fg-4)' }}>No products to show.</td></tr>
                : rows.length === 0 && <tr><td colSpan={5 + s.locations.length} style={{ padding: 24, textAlign: 'center', color: 'var(--fg-4)' }}>No products matching "{search.trim()}"</td></tr>}
            </tbody>
          </table>
        </div>
      </>
    );
  }

  function singleView(l: Loc, matrix: MatrixRow[]) {
    // "What stock is here right now": rows drained to 0 by a transfer are left out unless the product has a SKU at
    // this location. Out-of-stock items still count in the headline KPI.
    const items = matrix
      .map((p) => {
        const qty = Number(p.by_location[l.id] || 0);
        const locationSku = p.by_location_sku?.[l.id] || '';
        const status: Status = qty === 0 ? { type: 'out-of-stock', label: 'OUT', tone: 'danger' }
          : qty <= (p.reorder_level || 0) ? { type: 'low-stock', label: 'LOW', tone: 'warn' }
          : { type: 'in-stock', label: 'IN', tone: '' };
        return { p, qty, status, sku: locationSku || p.sku, cat: p.category_name || '—', keep: qty > 0 || !!locationSku };
      })
      .filter((r) => r.keep);
    const rows = items.filter((r) => matches(r.p.name, r.sku, r.cat));
    const qtyColor = (tone: string) => (tone === 'danger' ? 'var(--danger)' : tone === 'warn' ? 'var(--warning)' : 'var(--fg-1)');
    return (
      <>
        <div className="loc-section-head">
          <div><div className="loc-section-title">Inventory · {l.name}</div><div className="loc-section-sub">Stock physically held at this location</div></div>
          <span className="loc-link" role="button" tabIndex={0} onClick={() => select('all')} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select('all'); } }}>
            See all locations <ArrowIcon size={12} />
          </span>
        </div>
        {searchBar}
        <div className="table-container">
          <table>
            <thead>
              <tr>
                <th>Product</th><th>SKU</th><th>Category</th><th style={{ textAlign: 'right' }}>Qty</th><th style={{ textAlign: 'right' }}>Min</th>
                <th style={{ textAlign: 'right' }}>Price</th><th style={{ textAlign: 'right' }}>Total</th><th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ p, qty, status, sku, cat }) => (
                <tr key={p.id} {...rowAction(() => goToProduct(p.id), `Open ${p.name}`)}>
                  <td style={{ color: 'var(--fg-1)', fontWeight: 500 }}>{p.name}</td>
                  <td style={{ fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", color: 'var(--fg-3)', fontSize: 12 }}>{sku}</td>
                  <td style={{ color: 'var(--fg-3)' }}>{cat}</td>
                  <td style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", fontWeight: 500, color: qtyColor(status.tone) }}>{fmt(qty)}</td>
                  <td style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", color: 'var(--fg-4)' }}>{fmt(p.reorder_level || 0)}</td>
                  <td style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace" }}>₱{Number(p.unit_price).toFixed(2)}</td>
                  <td style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace" }}>{fmtMoney(qty * Number(p.unit_price || 0))}</td>
                  <td><StatusBadge tone={stockTone(qty, p.reorder_level || 0)}>{status.label}</StatusBadge></td>
                </tr>
              ))}
              {items.length === 0 ? <tr><td colSpan={8} style={{ padding: 24, textAlign: 'center', color: 'var(--fg-4)' }}>No inventory at this location yet.</td></tr>
                : rows.length === 0 && <tr><td colSpan={8} style={{ padding: 24, textAlign: 'center', color: 'var(--fg-4)' }}>No products matching "{search.trim()}"</td></tr>}
            </tbody>
          </table>
        </div>
      </>
    );
  }

  const chip = (l: LocStat, i: number, on: boolean, onClick: () => void) => (
    <button key={l.id} type="button" className={`loc-chip${on ? ' active' : ''}`} onClick={onClick}>
      <span className="dot" style={{ background: dotFor(l, i) }} />
      {l.name}
      <span className="code">{l.code}</span>
    </button>
  );

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <div className="header-eyebrow"><span>Sites &middot; Bins</span></div>
          <h1>Locations</h1>
          <p>{!loc ? 'Warehouses, stores, and stocking points' : isAll ? 'At a glance — your inventory across every location' : `Stock physically held at ${loc.name}`}</p>
        </div>
        <div className="header-actions">
          <button className="btn" title="Export inventory" onClick={() => nav('/import-export')}>
            <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></svg>
            Export
          </button>
          {superAdmin && (
            <button className="btn btn-accent" onClick={openImport} disabled={!data}>
              <PlusIcon />
              <span>{isAll ? 'Import stock' : 'Receive stock'}</span>
            </button>
          )}
        </div>
      </header>

      <section className="loc-shell locations-page">
        <ErrorText message={notice || (summary ? error : '')} />
        <div className="loc-selector">
          {!summary ? (
            error ? <div style={{ padding: '16px 0' }}><ErrorText message={`Couldn't load locations. ${error}`} onRetry={reload} /></div>
            : <div style={{ display:'flex', gap:8, flexWrap:'wrap' }}>{Array.from({length:4}).map((_,i)=><Skeleton key={i} width={120} height={36} radius={7} />)}</div>
          ) : (
            <>
              {chip(summary.global, 0, isAll, () => select('all'))}
              {summary.locations.map((l, i) => chip(l, i + 1, l.id === active, () => select(l.id)))}
              {superAdmin && <button type="button" className="loc-chip add" onClick={() => setAdding(true)}><PlusIcon size={12} />New location</button>}
            </>
          )}
        </div>

        {!summary && !error ? (
          <>
            <div className="loc-headline">
              <div>
                <Skeleton width={180} height={10} style={{ marginBottom: 12 }} />
                <Skeleton width={260} height={34} style={{ marginBottom: 10 }} />
                <Skeleton width={180} height={12} />
              </div>
            </div>
            <div className="loc-stats"><SkeletonCards count={5} minHeight={110} /></div>
            <div className="loc-section-head"><div><div className="loc-section-title">Stock by location</div><div className="loc-section-sub">Click any location to view its detail</div></div></div>
            <div className="table-container"><table><thead><tr><th>Location</th><th>Code</th><th style={{ textAlign: 'right' }}>Units</th><th style={{ textAlign: 'right' }}>Low</th><th style={{ textAlign: 'right' }}>Out</th><th style={{ textAlign: 'right' }}>Value</th><th></th></tr></thead><tbody><TableSkeletonRows rows={6} cols={[{w:'60%',lines:2},{w:70},{w:50,right:true},{w:40,right:true},{w:40,right:true},{w:80,right:true},{w:20,right:true}]} /></tbody></table></div>
            <div className="loc-section-head" style={{ marginTop: 48 }}><div><div className="loc-section-title">Inventory · global</div><div className="loc-section-sub">Stock summed across all locations</div></div></div>
            <div className="table-container"><table><thead><tr><th>Product</th><th>SKU</th><th>Category</th><th style={{ textAlign: 'right' }}>Total</th><th>Status</th></tr></thead><tbody><TableSkeletonRows rows={6} cols={[{w:'65%'},{w:90},{w:'50%'},{w:50,right:true},{w:72,pill:72}]} /></tbody></table></div>
          </>
        ) : data && summary && loc && (
          <>
            <div className="loc-headline">
              <div>
                <div className="loc-eyebrow">{isAll ? 'Aggregate · all locations' : `Single location · ${loc.code}`}</div>
                <div className="loc-title"><span className="dot" style={{ background: dotFor(loc, idx + 1) }} /><span>{loc.name}</span></div>
                <div className="loc-meta">{loc.city || '—'} · {loc.region || '—'}</div>
              </div>
              {!isAll && superAdmin && (
                <button type="button" className="btn btn-sm" style={{ color: 'var(--danger)', borderColor: 'var(--danger)' }} onClick={() => setDeleting(summary.locations[idx])}>
                  <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6M14 11v6" /><path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2" /></svg>
                  Delete location
                </button>
              )}
            </div>
            <div className="loc-stats">
              {[
                ['Total units', fmt(loc.units), ''],
                ['SKUs', fmt(loc.skus), ''],
                ['Low stock', fmt(loc.low), Number(loc.low) > 0 ? 'warn' : ''],
                ['Out of stock', fmt(loc.out), Number(loc.out) > 0 ? 'danger' : ''],
                ['Stock value', fmtMoney(loc.value), ''],
              ].map(([label, value, tone]) => (
                <div key={label} className={`loc-stat ${tone}`.trim()}><div className="loc-stat-label">{label}</div><div className="loc-stat-value">{value}</div></div>
              ))}
            </div>
            <div>{isAll ? allView(summary, data.matrix) : singleView(summary.locations[idx], data.matrix)}</div>
          </>
        )}

        {adding && summary && (
          <AddLocationDialog codes={summary.locations.map((l) => l.code)} onClose={() => { setAdding(false); reload(); }} onSaved={() => { setAdding(false); reload(); }} />
        )}
        {importing && data && (
          <ImportStockDialog products={data.products} locations={data.summary.locations} active={isAll ? 'all' : active}
            onClose={() => { setImporting(false); reload(); }} onDone={() => { setImporting(false); reload(); }} />
        )}
        {deleting && (
          <ConfirmDialog title="Delete location?" danger confirmLabel="Delete"
            text={<>Are you sure you want to delete <strong>"{deleting.name}"</strong>?</>}
            onConfirm={async () => { await apiJson(`/locations/${deleting.id}`, { method: 'DELETE' }); toast(`Location “${deleting.name}” deleted`); select('all'); reload(); }}
            onClose={() => setDeleting(null)} />
        )}
      </section>
    </>
  );
}

const emptyLocation = { name: '', type: 'warehouse', address_line: '', barangay: '', city: '', province: '', postal_code: '' };

function AddLocationDialog({ codes, onClose, onSaved }: { codes: string[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState(emptyLocation);
  const [color, setColor] = useState(SWATCHES[0]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [created, setCreated] = useState('');
  const set = (k: keyof typeof emptyLocation) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: e.target.value }));
  const code = locationCode(f.name, codes);
  const opt = (v: string) => v.trim() || null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    const name = f.name.trim();
    if (!name) return;
    setSaving(true); setError('');
    try {
      const r = await apiJson<any>('/locations', {
        method: 'POST',
        body: JSON.stringify({
          name, code, type: f.type, address_line: opt(f.address_line), barangay: opt(f.barangay), city: opt(f.city),
          province: opt(f.province), postal_code: opt(f.postal_code), color,
        }),
      });
      setCreated(`${r.data.name} · ${r.data.code}`);
      toast(`Location “${r.data.name}” added`);
      setTimeout(onSaved, 700);
    } catch (err: any) { setError(err.message || 'Failed to create location.'); setSaving(false); }
  }

  return (
    <Modal scope="locations-page" title="New location" onClose={onClose} width={480}>
      {created ? <CheckBlock title="Location created" sub={created} /> : (
        <form onSubmit={submit}>
          <p style={subtitleStyle}>Add a warehouse, store, or storeroom</p>
          <ErrorText message={error} />
          <div className="form-grid">
            <div className="form-group span-2"><label htmlFor="al-name">Location name</label>
              <input type="text" id="al-name" className="form-control" placeholder="Main Warehouse" required autoFocus value={f.name} onChange={set('name')} /></div>
            <div className="form-group"><label htmlFor="al-code">Code</label>
              <input type="text" id="al-code" className="form-control" placeholder="MW-01" readOnly value={code} /></div>
            <div className="form-group"><label htmlFor="al-type">Type</label>
              <Select id="al-type" value={f.type} onChange={(v) => setF((s) => ({ ...s, type: v as 'warehouse' | 'store' | 'storeroom' }))}
                options={[{ value: 'warehouse', label: 'Warehouse' }, { value: 'store', label: 'Retail store' }, { value: 'storeroom', label: 'Storeroom' }]} /></div>
            <div className="form-group span-2"><label htmlFor="al-address">Address line</label>
              <input type="text" id="al-address" className="form-control" placeholder="123 Main Street" value={f.address_line} onChange={set('address_line')} /></div>
            <div className="form-group"><label htmlFor="al-barangay">Barangay</label>
              <input type="text" id="al-barangay" className="form-control" placeholder="San Jose" value={f.barangay} onChange={set('barangay')} /></div>
            <div className="form-group"><label htmlFor="al-city">City</label>
              <input type="text" id="al-city" className="form-control" placeholder="Zamboanga City" value={f.city} onChange={set('city')} /></div>
            <div className="form-group"><label htmlFor="al-province">Province</label>
              <input type="text" id="al-province" className="form-control" placeholder="Zamboanga del Sur" value={f.province} onChange={set('province')} /></div>
            <div className="form-group"><label htmlFor="al-postal">Postal code</label>
              <input type="text" id="al-postal" className="form-control" placeholder="7000" maxLength={10} value={f.postal_code} onChange={set('postal_code')} /></div>
            <div className="form-group span-2"><ColorPicker id="al-color" label="Color" colors={SWATCHES} value={color} onChange={setColor} /></div>
          </div>
          <div className="modal-footer">
            <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Creating…' : 'Create location'}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function ImportStockDialog({ products, locations, active, onClose, onDone }: {
  products: Product[]; locations: Loc[]; active: number | 'all'; onClose: () => void; onDone: () => void;
}) {
  const [productId, setProductId] = useState(products[0].id);
  const [mode, setMode] = useState<'single' | 'multi'>('single');
  const [locId, setLocId] = useState(String(active === 'all' ? locations[0]?.id ?? '' : active));
  const [qty, setQty] = useState('');
  const [multi, setMulti] = useState<Record<number, string>>({}); // a key per ticked location
  const [error, setError] = useState('');
  const [submitKey] = useState(newSubmitKey);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState<{ title: string; sub: string } | null>(null);
  const { data: current } = useLoad(() => apiJson<any>(`/products/${productId}/stock`)
    .then((r) => (r.data || []).reduce((sum: number, s: { quantity: unknown }) => sum + (Number(s.quantity) || 0), 0) as number)
    .catch(() => 0), [productId]);

  const positive = (v: string) => Math.max(0, Number(v) || 0);
  const add = mode === 'single' ? positive(qty) : Object.values(multi).reduce((s, v) => s + positive(v), 0);
  const stock = current ?? 0;

  async function submit(e: FormEvent) {
    e.preventDefault();
    const allocations = mode === 'single'
      ? (Number(qty) > 0 ? [{ location_id: Number(locId), quantity: Number(qty) }] : [])
      : Object.entries(multi).map(([id, v]) => ({ location_id: Number(id), quantity: Number(v) || 0 })).filter((a) => a.quantity > 0);
    if (allocations.length === 0) return;
    setSaving(true); setError('');
    try {
      await apiJson('/locations/import-stock', { method: 'POST', headers: { 'Idempotency-Key': submitKey }, body: JSON.stringify({ product_id: productId, allocations }) });
      const product = products.find((p) => p.id === productId);
      setDone({
        title: `Imported ${fmt(add)} units`,
        sub: `${product ? product.name : ''} · ${allocations.length} location${allocations.length === 1 ? '' : 's'}`,
      });
      toast(`Imported ${fmt(add)} units${product ? ` of “${product.name}”` : ''}`);
      setTimeout(onDone, 800);
    } catch (err: any) { setError(err.message || 'Failed to import stock.'); setSaving(false); }
  }

  return (
    <Modal scope="locations-page" title={active === 'all' ? 'Import stock' : 'Receive stock'} onClose={onClose} width={560}>
      {done ? <CheckBlock title={done.title} sub={done.sub} /> : (
        <form onSubmit={submit}>
          <p style={subtitleStyle}>Receive units into one or many locations</p>
          <ErrorText message={error} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            <div className="form-group" style={{ margin: 0 }}>
              <label htmlFor="im-product">Product</label>
              <Select id="im-product" required value={String(productId)} onChange={(v) => setProductId(Number(v))}
                options={products.map((p) => ({ value: String(p.id), label: `${p.name} · ${p.sku}` }))} />
            </div>

            <div>
              <span style={labelStyle}>Distribute to</span>
              <div className="toggle-bar">
                {([['single', 'Single location'], ['multi', 'Multiple locations']] as const).map(([m, label]) => (
                  <button key={m} type="button" className={mode === m ? 'active' : ''} onClick={() => setMode(m)}>{label}</button>
                ))}
              </div>
            </div>

            {mode === 'single' ? (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 140px', gap: 16 }}>
                <div className="form-group" style={{ margin: 0 }}>
                  <label htmlFor="im-loc">Location</label>
                  <Select id="im-loc" value={locId} onChange={setLocId}
                    options={locations.map((l) => ({ value: String(l.id), label: `${l.name} (${l.code})` }))} />
                </div>
                <div className="form-group" style={{ margin: 0 }}>
                  <label htmlFor="im-qty">Quantity</label>
                  <input type="number" id="im-qty" className="form-control" min="0" placeholder="0" value={qty} onChange={(e) => setQty(e.target.value)} />
                </div>
              </div>
            ) : (
              <div>
                <span style={labelStyle}>Locations &amp; quantities</span>
                <div className="multi-loc-list">
                  {locations.map((l, i) => {
                    const on = multi[l.id] !== undefined;
                    return (
                      <div key={l.id} className={`multi-loc-row${on ? ' enabled' : ''}`}>
                        <input type="checkbox" checked={on} aria-label={`Include ${l.name}`} onChange={(e) => {
                          const checked = e.target.checked;
                          setMulti((m) => {
                            const next = { ...m };
                            if (checked) next[l.id] = ''; else delete next[l.id];
                            return next;
                          });
                          if (checked) e.currentTarget.closest('.multi-loc-row')?.querySelector<HTMLInputElement>('input[type="number"]')?.focus();
                        }} />
                        <div className="name">
                          <span className="dot" style={{ background: dotFor(l, i + 1) }} />
                          <span>{l.name}</span>
                          <span className="code">{l.code}</span>
                        </div>
                        {/* Focusing or typing a quantity ticks the row. */}
                        <input type="number" min="0" placeholder="0" aria-label={`Quantity for ${l.name}`} value={multi[l.id] ?? ''}
                          onFocus={() => setMulti((m) => (m[l.id] !== undefined ? m : { ...m, [l.id]: '' }))}
                          onChange={(e) => { const v = e.target.value; setMulti((m) => ({ ...m, [l.id]: v })); }} />
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="total-preview" style={{ flexDirection: 'column', gap: 6 }}>
              <div style={rowStyle}>
                <span className="label">Current stock</span>
                <span className="value" style={{ fontSize: 13, color: 'var(--fg-3)' }}>{fmt(stock)}</span>
              </div>
              <div style={rowStyle}>
                <span className="label">Quantity to add</span>
                <span className="value" style={{ fontSize: 13, color: 'var(--success)' }}>{add > 0 ? `+${fmt(add)}` : '+0'}</span>
              </div>
              <div style={{ ...rowStyle, borderTop: '1px solid var(--border)', paddingTop: 6 }}>
                <span className="label" style={{ fontWeight: 600, color: 'var(--fg-2)' }}>New total</span>
                <span className="value" style={{ fontWeight: 600, color: 'var(--fg-1)' }}>{fmt(stock + add)}</span>
              </div>
            </div>
          </div>
          <div className="modal-footer">
            <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={add <= 0 || saving}>Import {fmt(add)} units</button>
          </div>
        </form>
      )}
    </Modal>
  );
}
