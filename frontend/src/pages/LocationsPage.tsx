import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import { changed } from '@/lib/changed';
import { useLoad } from '@/lib/useLoad';
import { can } from '@/lib/session';
import { ConfirmDialog, ErrorText, Modal } from '@/components/Modal';
import { toast } from '@/components/Toast';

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
import StatusBadge, { stockTone, type Tone } from '../components/StatusBadge';
import { isLow, type Levels } from '@/lib/offline/stock';

// Shapes of GET /api/locations/summary and /api/locations/inventory-matrix. In the summary, `city` holds the
// address line and `region` the province (backend locationModel.getLocationSummary).
type LocStat = { id: number | 'all'; name: string; code: string; color: string | null; city: string | null; region: string | null; units: number; skus: number; low: number; out: number; value: number | string };
type Loc = LocStat & { id: number };
type Summary = { global: LocStat; locations: Loc[] };
type MatrixRow = {
  id: number; name: string; sku: string; category_name: string | null;
  unit_price: number | string; total: number | string; by_location: Record<string, number>; levels: Record<string, Levels>;
};

type Hours = { id: number; name: string; open_time: string; close_time: string; daily_counts: number };

const LABEL = { ok: 'IN', warn: 'LOW', danger: 'OUT', neutral: '' };
const NO_LEVELS: Levels = { low_level: 0, fill_level: 0 };

const SWATCHES = ['#7C7CFF', '#5EEAD4', '#D4D4D8', '#F472B6', '#A78BFA', '#F87171', '#4ADE80', '#60A5FA'];
const FALLBACK_DOTS = ['#7C7CFF', '#F472B6', '#D4D4D8', '#A78BFA', '#F87171', '#5EEAD4', '#4ADE80', '#60A5FA'];
const isHex = (c: unknown): c is string => typeof c === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c);
const dotFor = (loc: { color: string | null }, idx: number) => (isHex(loc.color) ? loc.color : FALLBACK_DOTS[idx % FALLBACK_DOTS.length]);
const fmt = (n: unknown) => Number(n).toLocaleString();
const fmtMoney = (n: unknown) => '₱' + fmt(Math.round(Number(n) || 0));

/** Suggested code from the name ("Main Clinic" → "MC-01"), numbered after existing codes with the same base. */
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

export default function LocationsPage() {
  const nav = useNavigate();
  const canManageSites = can('settings.manage');
  // The open site lives in the URL (`?location_id=`), so a notification link works even while this page is
  // open, and Back/Forward step between sites. An unknown id falls back to all sites.
  const [params, setParams] = useSearchParams();
  const active: number | 'all' = Number(params.get('location_id')) || 'all';
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState<Loc | null>(null);
  const [editing, setEditing] = useState<Hours | null>(null);
  const { data, error, reload } = useLoad(() => Promise.all([
    apiJson<any>('/locations/summary'), apiJson<any>('/locations/inventory-matrix'), apiJson<any>('/locations'),
  ]).then(([s, m, l]) => ({ summary: s.data as Summary, matrix: (m.data || []) as MatrixRow[], hours: l.data as Hours[] })), []);

  const summary = data?.summary;
  const idx = summary ? summary.locations.findIndex((l) => l.id === active) : -1;
  const isAll = idx < 0;
  const hours = data?.hours.find((h) => h.id === active);
  const loc: LocStat | undefined = isAll ? summary?.global : summary?.locations[idx];

  const select = (id: number | 'all') => { setParams(id === 'all' ? {} : { location_id: String(id) }); setSearch(''); };

  const q = search.trim().toLowerCase();
  const matches = (...texts: string[]) => !q || texts.some((t) => t.toLowerCase().includes(q));
  const searchBar = (
    <div className="loc-search-bar">
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>
      <input type="text" className="form-control" placeholder="Search products by name, code or category…" aria-label="Search products"
        style={{ maxWidth: 360, height: 34, fontSize: 12 }} value={search} onChange={(e) => setSearch(e.target.value)} />
    </div>
  );
  const goToProduct = (id: number) => nav(`/products?focus=${id}`);

  function allView(s: Summary, matrix: MatrixRow[]) {
    const rows = matrix
      .map((p) => {
        const total = Number(p.total || 0);
        const low = (id: number | string) => isLow(p.levels[id] ?? NO_LEVELS, Number(p.by_location[id] || 0));
        const tone: Tone = total === 0 ? 'danger' : Object.keys(p.levels).some(low) ? 'warn' : 'ok';
        return { p, total, low, tone, sku: p.sku, cat: p.category_name || '—' };
      })
      .filter((r) => matches(r.p.name, r.sku, r.cat));
    return (
      <>
        <div className="loc-section-head">
          <div><div className="loc-section-title">Stock by site</div><div className="loc-section-sub">Select a site to see its stock</div></div>
        </div>
        <div className="table-container">
          <table className="stack-table">
            <thead>
              <tr>
                <th>Site</th><th>Code</th><th style={{ textAlign: 'right' }}>Units</th>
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
                    <td data-label="Code" style={{ fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", color: 'var(--fg-3)', fontSize: 12 }}>{l.code}</td>
                    <td data-label="Units" style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace" }}>{fmt(l.units)}</td>
                    <td data-label="Low" style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", color: Number(l.low) > 0 ? 'var(--warning)' : 'var(--fg-3)' }}>{fmt(l.low)}</td>
                    <td data-label="Out" style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", color: Number(l.out) > 0 ? 'var(--danger)' : 'var(--fg-3)' }}>{fmt(l.out)}</td>
                    <td data-label="Value" style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace" }}>{fmtMoney(l.value)}</td>
                    <td className="col-wide" style={{ textAlign: 'right', color: 'var(--fg-4)' }}><ArrowIcon size={13} /></td>
                  </tr>
                );
              })}
              {s.locations.length === 0 && <tr><td colSpan={7} style={{ padding: 24, textAlign: 'center', color: 'var(--fg-4)' }}>No sites yet.{canManageSites && ' Use “New site” above to add one.'}</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="loc-section-head">
          <div><div className="loc-section-title">Inventory · all sites</div><div className="loc-section-sub">Stock added up across all sites</div></div>
        </div>
        {searchBar}
        <div className="table-container">
          <table className="stack-table">
            <thead>
              <tr>
                <th>Product</th><th>Code</th><th>Category</th>
                {s.locations.map((l) => <th key={l.id} style={{ textAlign: 'right' }}>{l.name}</th>)}
                <th style={{ textAlign: 'right' }}>Total</th><th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ p, total, low, tone, sku, cat }) => (
                <tr key={p.id} {...rowAction(() => goToProduct(p.id), `Open ${p.name}`)}>
                  <td style={{ color: 'var(--fg-1)', fontWeight: 500 }}>{p.name}</td>
                  <td data-label="Code" style={{ fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", color: 'var(--fg-3)', fontSize: 12 }}>{sku}</td>
                  <td data-label="Category" style={{ color: 'var(--fg-3)' }}>{cat}</td>
                  {s.locations.map((l) => {
                    const n = Number(p.by_location[l.id] || 0);
                    return <td key={l.id} data-label={l.name} style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", color: low(l.id) ? 'var(--warning)' : n === 0 ? 'var(--fg-4)' : 'var(--fg-2)' }}>{n}{low(l.id) && ' low'}</td>;
                  })}
                  <td data-label="Total" style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", color: 'var(--fg-1)' }}>{fmt(total)}</td>
                  <td data-label="Status"><StatusBadge tone={tone}>{LABEL[tone]}</StatusBadge></td>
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
    // Every product this site has ever held, so one that ran out still shows (as OUT).
    const items = matrix
      .map((p) => {
        const qty = Number(p.by_location[l.id] || 0);
        const levels = p.levels[l.id] ?? NO_LEVELS;
        return { p, qty, levels, tone: stockTone(qty, levels), sku: p.sku, cat: p.category_name || '—', keep: String(l.id) in p.by_location };
      })
      .filter((r) => r.keep);
    const rows = items.filter((r) => matches(r.p.name, r.sku, r.cat));
    const qtyColor = (tone: Tone) => (tone === 'danger' ? 'var(--danger)' : tone === 'warn' ? 'var(--warning)' : 'var(--fg-1)');
    return (
      <>
        <div className="loc-section-head">
          <div><div className="loc-section-title">Inventory · {l.name}</div><div className="loc-section-sub">Stock held at this site</div></div>
          <span className="loc-link" role="button" tabIndex={0} onClick={() => select('all')} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select('all'); } }}>
            See all sites <ArrowIcon size={12} />
          </span>
        </div>
        {searchBar}
        <div className="table-container">
          <table className="stack-table">
            <thead>
              <tr>
                <th>Product</th><th>Code</th><th>Category</th><th style={{ textAlign: 'right' }}>Qty</th><th style={{ textAlign: 'right' }}>Low</th><th style={{ textAlign: 'right' }}>Fill up to</th>
                <th style={{ textAlign: 'right' }}>Price</th><th style={{ textAlign: 'right' }}>Total</th><th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ p, qty, levels, tone, sku, cat }) => (
                <tr key={p.id} {...rowAction(() => goToProduct(p.id), `Open ${p.name}`)}>
                  <td style={{ color: 'var(--fg-1)', fontWeight: 500 }}>{p.name}</td>
                  <td data-label="Code" style={{ fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", color: 'var(--fg-3)', fontSize: 12 }}>{sku}</td>
                  <td data-label="Category" style={{ color: 'var(--fg-3)' }}>{cat}</td>
                  <td data-label="Qty" style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", fontWeight: 500, color: qtyColor(tone) }}>{fmt(qty)}</td>
                  <td data-label="Low" style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", color: 'var(--fg-3)' }}>{fmt(levels.low_level)}</td>
                  <td data-label="Fill up to" style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", color: 'var(--fg-3)' }}>{fmt(levels.fill_level)}</td>
                  <td data-label="Price" className="num" style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace" }}>₱{Number(p.unit_price).toFixed(2)}</td>
                  <td data-label="Total" style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace" }}>{fmtMoney(qty * Number(p.unit_price || 0))}</td>
                  <td data-label="Status"><StatusBadge tone={tone}>{LABEL[tone]}</StatusBadge></td>
                </tr>
              ))}
              {items.length === 0 ? <tr><td colSpan={9} style={{ padding: 24, textAlign: 'center', color: 'var(--fg-4)' }}>No stock at this site yet.</td></tr>
                : rows.length === 0 && <tr><td colSpan={9} style={{ padding: 24, textAlign: 'center', color: 'var(--fg-4)' }}>No products matching "{search.trim()}"</td></tr>}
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
      {l.id !== 'all' && <span className="code">{l.code}</span>}
    </button>
  );

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <div className="header-eyebrow"><span>Operations &middot; Sites</span></div>
          <h1>Sites</h1>
          <p>{!loc || isAll ? 'Stock at every site at a glance' : `Stock held at ${loc.name}`}</p>
        </div>
        <div className="header-actions">
          <button className="btn" title="Export inventory" onClick={() => nav('/import-export')}>
            <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></svg>
            Export
          </button>
        </div>
      </header>

      <section className="loc-shell locations-page">
        <ErrorText message={summary ? error : ''} />
        <div className="loc-selector">
          {!summary ? (
            error ? <div style={{ padding: '16px 0' }}><ErrorText message={`Couldn't load the sites. ${error}`} onRetry={reload} /></div>
            : <div style={{ display:'flex', gap:8, flexWrap:'wrap' }}>{Array.from({length:4}).map((_,i)=><Skeleton key={i} width={120} height={36} radius={7} />)}</div>
          ) : (
            <>
              {chip(summary.global, 0, isAll, () => select('all'))}
              {summary.locations.map((l, i) => chip(l, i + 1, l.id === active, () => select(l.id)))}
              {canManageSites && <button type="button" className="loc-chip add" onClick={() => setAdding(true)}><PlusIcon size={12} />New site</button>}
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
            <div className="loc-section-head"><div><div className="loc-section-title">Stock by site</div><div className="loc-section-sub">Select a site to see its stock</div></div></div>
            <div className="table-container"><table><thead><tr><th>Site</th><th>Code</th><th style={{ textAlign: 'right' }}>Units</th><th style={{ textAlign: 'right' }}>Low</th><th style={{ textAlign: 'right' }}>Out</th><th style={{ textAlign: 'right' }}>Value</th><th></th></tr></thead><tbody><TableSkeletonRows rows={6} cols={[{w:'60%',lines:2},{w:70},{w:50,right:true},{w:40,right:true},{w:40,right:true},{w:80,right:true},{w:20,right:true}]} /></tbody></table></div>
            <div className="loc-section-head" style={{ marginTop: 48 }}><div><div className="loc-section-title">Inventory · all sites</div><div className="loc-section-sub">Stock added up across all sites</div></div></div>
            <div className="table-container"><table><thead><tr><th>Product</th><th>Code</th><th>Category</th><th style={{ textAlign: 'right' }}>Total</th><th>Status</th></tr></thead><tbody><TableSkeletonRows rows={6} cols={[{w:'65%'},{w:90},{w:'50%'},{w:50,right:true},{w:72,pill:72}]} /></tbody></table></div>
          </>
        ) : data && summary && loc && (
          <>
            <div className="loc-headline">
              <div>
                <div className="loc-eyebrow">{isAll ? 'All sites together' : `Site · ${loc.code}`}</div>
                <div className="loc-title"><span className="dot" style={{ background: dotFor(loc, idx + 1) }} /><span>{loc.name}</span></div>
                <div className="loc-meta">{isAll ? `${summary.locations.length} sites` : [loc.city, loc.region, hours && `Open ${hours.open_time} to ${hours.close_time}`, hours && (hours.daily_counts ? `${hours.daily_counts} counts a day` : 'No daily counts')].filter(Boolean).join(' · ')}</div>
              </div>
              {!isAll && canManageSites && (
                <div className="loc-headline-actions">
                {hours && <button type="button" className="btn btn-sm btn-secondary" onClick={() => setEditing(hours)}>Opening hours and counts</button>}
                <button type="button" className="btn btn-sm" style={{ color: 'var(--danger)', borderColor: 'var(--danger)' }} onClick={() => setDeleting(summary.locations[idx])}>
                  <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6M14 11v6" /><path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2" /></svg>
                  Delete site
                </button>
                </div>
              )}
            </div>
            <div className="loc-stats">
              {[
                ['Total units', fmt(loc.units), ''],
                ['Products', fmt(loc.skus), ''],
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
        {editing && <HoursDialog site={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); toast('Site saved'); reload(); }} />}
        {deleting && (
          <ConfirmDialog title="Delete site?" danger confirmLabel="Delete"
            text={<>Delete <strong>{deleting.name}</strong>? This works only when nobody and nothing belongs to it any more: no accounts, shared iPads, stock, open orders, open transfers or records to review.</>}
            onConfirm={async () => { await apiJson(`/locations/${deleting.id}`, { method: 'DELETE' }); toast(`Site “${deleting.name}” deleted`); select('all'); reload(); }}
            onClose={() => setDeleting(null)} />
        )}
      </section>
    </>
  );
}

/** The hourly restock notifications go out from the one to the other. */
function HoursFields({ open, close, onOpen, onClose, autoFocus }: { autoFocus?: boolean; open: string; close: string; onOpen: (time: string) => void; onClose: (time: string) => void }) {
  return (
    <>
      <div className="form-group"><label htmlFor="site-open">Opens at</label>
        <input type="time" id="site-open" className="form-control" required autoFocus={autoFocus} value={open} onChange={(e) => onOpen(e.target.value)} /></div>
      <div className="form-group"><label htmlFor="site-close">Closes at</label>
        <input type="time" id="site-close" className="form-control" required aria-describedby="site-hours-hint" value={close} onChange={(e) => onClose(e.target.value)} /></div>
      <p className="field-hint span-2" id="site-hours-hint">Philippine time. Between these hours Invex tells people every hour what to order.</p>
    </>
  );
}

function DailyCounts({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className="form-group span-2"><label htmlFor="site-counts">Products to count each day</label>
      <input type="number" inputMode="numeric" id="site-counts" className="form-control" required min={0} max={50} step={1} aria-describedby="site-counts-hint" value={value} onChange={(e) => onChange(e.target.value)} />
      <span className="field-hint" id="site-counts-hint">0 to 50. With 0 there is no list. A change counts from tomorrow's list on.</span></div>
  );
}

function HoursDialog({ site, onClose, onSaved }: { site: Hours; onClose: () => void; onSaved: () => void }) {
  const [open, setOpen] = useState(site.open_time);
  const [close, setClose] = useState(site.close_time);
  const [counts, setCounts] = useState(String(site.daily_counts));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    const body = changed({ open_time: open, close_time: close, daily_counts: Number(counts) }, site);
    if (!Object.keys(body).length) return onClose();
    setSaving(true); setError('');
    try {
      await apiJson(`/locations/${site.id}`, { method: 'PUT', body: JSON.stringify(body) });
      onSaved();
    } catch (err: any) { setError(err.message); setSaving(false); }
  }
  return (
    <Modal scope="locations-page" title={`Opening hours and counts of ${site.name}`} onClose={onClose} width={420}>
      <form onSubmit={submit}>
        <ErrorText message={error} />
        <div className="form-grid"><HoursFields autoFocus open={open} close={close} onOpen={setOpen} onClose={setClose} /><DailyCounts value={counts} onChange={setCounts} /></div>
        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}

const emptyLocation = { name: '', address_line: '', barangay: '', city: '', province: '', postal_code: '', open_time: '09:00', close_time: '18:00', daily_counts: '5' };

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
          name, code, address_line: opt(f.address_line), barangay: opt(f.barangay), city: opt(f.city),
          province: opt(f.province), postal_code: opt(f.postal_code), color,
          open_time: f.open_time, close_time: f.close_time, daily_counts: Number(f.daily_counts),
        }),
      });
      setCreated(`${r.data.name} · ${r.data.code}`);
      toast(`Site “${r.data.name}” added`);
      setTimeout(onSaved, 700);
    } catch (err: any) { setError(err.message || 'Could not add the site. Try again.'); setSaving(false); }
  }

  return (
    <Modal scope="locations-page" title="New site" onClose={onClose} width={480}>
      {created ? <CheckBlock title="Site added" sub={created} /> : (
        <form onSubmit={submit}>
          <ErrorText message={error} />
          <div className="form-grid">
            <div className="form-group span-2"><label htmlFor="al-name">Site name</label>
              <input type="text" id="al-name" className="form-control" placeholder="e.g. Site A" required autoFocus value={f.name} onChange={set('name')} /></div>
            <div className="form-group span-2"><label htmlFor="al-code">Code</label>
              <input type="text" id="al-code" className="form-control" readOnly value={code} /></div>
            <div className="form-group span-2"><label htmlFor="al-address">Address line</label>
              <input type="text" id="al-address" className="form-control" value={f.address_line} onChange={set('address_line')} /></div>
            <div className="form-group"><label htmlFor="al-barangay">Barangay</label>
              <input type="text" id="al-barangay" className="form-control" value={f.barangay} onChange={set('barangay')} /></div>
            <div className="form-group"><label htmlFor="al-city">City</label>
              <input type="text" id="al-city" className="form-control" value={f.city} onChange={set('city')} /></div>
            <div className="form-group"><label htmlFor="al-province">Province</label>
              <input type="text" id="al-province" className="form-control" value={f.province} onChange={set('province')} /></div>
            <div className="form-group"><label htmlFor="al-postal">Postal code</label>
              <input type="text" id="al-postal" className="form-control" maxLength={10} value={f.postal_code} onChange={set('postal_code')} /></div>
            <HoursFields open={f.open_time} close={f.close_time} onOpen={(open_time) => setF((s) => ({ ...s, open_time }))} onClose={(close_time) => setF((s) => ({ ...s, close_time }))} />
            <DailyCounts value={f.daily_counts} onChange={(daily_counts) => setF((s) => ({ ...s, daily_counts }))} />
            <div className="form-group span-2"><ColorPicker id="al-color" label="Color" colors={SWATCHES} value={color} onChange={setColor} /></div>
          </div>
          <div className="modal-footer">
            <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Add site'}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}
