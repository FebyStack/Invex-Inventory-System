import { useState, type CSSProperties } from 'react';
import Select from '@/components/Select';
import { useLocation, useNavigate } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import { useLoad } from '@/lib/useLoad';
import { downloadFile } from '@/lib/download';
import { fmtDate, fmtDateTime } from '@/lib/format';
import { ErrorText } from '@/components/Modal';
import { TableSkeletonRows } from '@/components/Skeleton';
import Pager from '@/components/Pager';
import StatusBadge from '../components/StatusBadge';
import ExportButton from '@/components/ExportButton';

type LowStock = { product_id: number; sku: string; product_name: string; location_name: string | null; current_stock: number; low_level: number; fill_level: number };
type Expiring = { batch_no: string | null; sku: string; product_name: string; location_name: string; quantity: number; expiry_date: string; days_until_expiry: number };
type Summary = { location_id: number; location_name: string; total_unique_products: string; total_items: string; total_value: string };
type Movement = { movement_id: number; movement_date: string; sku: string; product_name: string; quantity_change: number; location_name: string; performed_by: string | null; source_type: string | null; notes: string | null };
type Query = { data: unknown[] | null; error: string; loading: boolean; reload: () => void };

const TABS = [['low-stock', 'Low Stock'], ['expiring', 'Expiring Soon'], ['stock-summary', 'Stock Summary'], ['movement-log', 'Movement Log']] as const;
type Tab = (typeof TABS)[number][0];
const tabFromHash = (hash: string) => TABS.find(([id]) => `#${id}` === hash)?.[0];

const mono = "'IBM Plex Mono', ui-monospace, monospace";
const nameStyle: CSSProperties = { fontWeight: 500, color: 'var(--fg-1)' };
const skuStyle: CSSProperties = { fontSize: 12, color: 'var(--fg-4)', fontFamily: mono };
const num: CSSProperties = { textAlign: 'right', fontFamily: mono };
const right: CSSProperties = { textAlign: 'right' };
const peso = (n: number) => `₱${n.toLocaleString('en', { minimumFractionDigits: 2 })}`;

function expiryBadge(daysLeft: number) {
  if (daysLeft < 0) return <StatusBadge tone="danger">Expired</StatusBadge>;
  if (daysLeft <= 7) return <StatusBadge tone="danger">Critical</StatusBadge>;
  if (daysLeft <= 30) return <StatusBadge tone="warn">Expiring soon</StatusBadge>;
  return <StatusBadge tone="ok">OK</StatusBadge>;
}

/** The loading / error / empty line under a report table. */
function Status({ q, empty, cols = 6 }: { q: Query; empty: string; cols?: number }) {
  if (q.error) return <div style={{ padding: '16px' }}><ErrorText message={q.error} onRetry={q.reload} /></div>;
  if (q.loading && !q.data) return <table aria-hidden="true" style={{ width: '100%' }}><tbody><TableSkeletonRows rows={5} cols={Array.from({length: cols}).map((_,i)=>({ w: i===0 ? '65%' : '55%' }))} /></tbody></table>;
  if (q.data?.length === 0) return <div className="empty-state">{empty}</div>;
  return null;
}

export default function ReportsPage() {
  // The tab lives in the URL hash, so notification deep links (/reports#expiring) open straight to it.
  const { hash } = useLocation();
  const navigate = useNavigate();
  const tab: Tab = tabFromHash(hash) ?? 'low-stock';
  const setTab = (id: Tab) => navigate({ hash: id }, { replace: true });
  const [locationId, setLocationId] = useState('');
  const [days, setDays] = useState('7');
  const [movePage, setMovePage] = useState(0);
  const [exportError, setExportError] = useState('');

  const loc = locationId ? `location_id=${locationId}` : '';
  const locations = useLoad(() => apiJson<any>('/locations').then((r) => (r.data ?? []) as { id: number; name: string }[]), []);
  const lowStock = useLoad(() => apiJson<any>(`/reports/low-stock${loc && `?${loc}`}`).then((r) => r.data as LowStock[]), [loc]);
  const expiring = useLoad(() => apiJson<any>(`/reports/expiring?days=${days}${loc && `&${loc}`}`).then((r) => r.data as Expiring[]), [days, loc]);
  const summary = useLoad(() => apiJson<any>('/reports/stock-summary').then((r) => r.data as Summary[]), []);
  const movements = useLoad(() => apiJson<any>(`/reports/movement-log?limit=200${loc && `&${loc}`}`).then((r) => r.data as Movement[]), [loc]);

  function exportReport(type: string, format: 'csv' | 'xlsx', locId = locationId) {
    setExportError('');
    downloadFile(`/export/${type}?format=${format}${locId ? `&location_id=${locId}` : ''}`, `${type}.${format}`)
      .catch((e) => setExportError(e.message || 'Export failed — the server returned an error.'));
  }

  const exportButtons = (type: string) => (
    <div className="report-actions">
      <ExportButton format="csv" onClick={() => exportReport(type, 'csv')} />
      <ExportButton format="xlsx" onClick={() => exportReport(type, 'xlsx')} />
    </div>
  );
  const panel = (id: Tab) => `tab-panel ${tab === id ? 'active' : ''}`;
  const summaryRows = summary.data ?? [];
  const totalItems = summaryRows.reduce((s, r) => s + (parseInt(r.total_items, 10) || 0), 0);
  const totalValue = summaryRows.reduce((s, r) => s + (parseFloat(r.total_value) || 0), 0);

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <div className="header-eyebrow"><span>Analytics &middot; Stock posture</span></div>
          <h1>Reports</h1>
          <p>Live cuts of value, throughput, and exception lists</p>
        </div>
        <div className="header-actions">
          <Select
            style={{ width: 200 }}
            ariaLabel="Site"
            value={locationId}
            onChange={(v) => { setLocationId(v); setMovePage(0); }}
            options={[{ value: '', label: 'All sites' }, ...(locations.data?.map((l) => ({ value: String(l.id), label: l.name })) || [])]}
          />
          <button className="btn btn-primary" onClick={() => exportReport('stock-report', 'xlsx')}>
            <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" />
            </svg>
            Export
          </button>
        </div>
      </header>
      <section className="reports-page page-pad">
        <ErrorText message={exportError} />
        <div className="tabs" role="tablist">
          {TABS.map(([id, label]) => (
            <button key={id} role="tab" aria-selected={tab === id} className={`tab-btn ${tab === id ? 'active' : ''}`} onClick={() => setTab(id)}>{label}</button>
          ))}
        </div>

        <div className={panel('low-stock')}>
          {exportButtons('stock-report')}
          <div className="table-container">
          <table className="stack-table">
            <thead><tr><th>Product</th><th style={right}>Can be used</th><th style={right}>Low</th><th style={right}>Fill up to</th><th>Status</th></tr></thead>
            <tbody>
              {!lowStock.error && lowStock.data?.map((i) => {
                const out = Number(i.current_stock) === 0;
                return (
                  <tr key={`${i.product_id}-${i.location_name}`}>
                    <td><div>
                      <div style={nameStyle}>{i.product_name}</div>
                      <div style={skuStyle}>{i.sku}</div>
                      {i.location_name && <div style={{ fontSize: 12, color: 'var(--fg-3)', marginTop: 2 }}>{i.location_name}</div>}
                    </div></td>
                    <td data-label="Can be used" style={{ ...num, color: out ? 'var(--danger)' : 'var(--warning)' }}>{Number(i.current_stock) || 0}</td>
                    <td data-label="Low" style={{ ...num, color: 'var(--fg-3)' }}>{i.low_level}</td>
                    <td data-label="Fill up to" style={{ ...num, color: 'var(--fg-3)' }}>{i.fill_level}</td>
                    <td data-label="Status"><StatusBadge tone={out ? 'danger' : 'warn'}>{out ? 'Out' : 'Low'}</StatusBadge></td>
                  </tr>
                );
              })}
              {lowStock.loading && !lowStock.data && <TableSkeletonRows rows={6} cols={[{w:'65%',lines:2},{w:50,right:true},{w:50,right:true},{w:50,right:true},{w:90,pill:90}]} />}
            </tbody>
          </table>
          </div>
          {!lowStock.loading && <Status q={lowStock} empty="All products well-stocked." cols={6} />}
          {lowStock.loading && lowStock.error && <Status q={lowStock} empty="All products well-stocked." cols={6} />}
        </div>

        <div className={panel('expiring')}>
          <div className="report-actions">
            <Select
              style={{ maxWidth: 150 }}
              ariaLabel="Expiry window"
              value={days}
              onChange={setDays}
              options={['7', '30', '60', '90'].map((d) => ({ value: d, label: `Next ${d} days` }))}
            />
          </div>
          <div className="table-container">
          <table className="stack-table">
            <thead><tr><th>Product</th><th>Batch #</th><th>Site</th><th style={right}>Qty</th><th>Expiry</th><th>Status</th></tr></thead>
            <tbody>
              {!expiring.error && expiring.data?.map((i, idx) => (
                <tr key={`${i.sku}-${i.batch_no}-${idx}`}>
                  <td><div><div style={nameStyle}>{i.product_name}</div><div style={skuStyle}>{i.sku}</div></div></td>
                  <td data-label="Batch" style={{ fontFamily: mono, color: 'var(--fg-2)' }}>{i.batch_no || '-'}</td>
                  <td data-label="Site" style={{ color: 'var(--fg-2)' }}>{i.location_name}</td>
                  <td data-label="Qty" style={num}>{Number(i.quantity) || 0}</td>
                  <td data-label="Expiry" style={{ color: 'var(--fg-2)' }}>{fmtDate(i.expiry_date)}</td>
                  <td data-label="Status">{expiryBadge(i.days_until_expiry)}</td>
                </tr>
              ))}
              {expiring.loading && !expiring.data && <TableSkeletonRows rows={6} cols={[{w:'65%',lines:2},{w:'45%'},{w:'45%'},{w:40,right:true},{w:'55%'},{w:90,pill:90}]} />}
            </tbody>
          </table>
          </div>
          {!expiring.loading && <Status q={expiring} empty="No batches expiring." cols={6} />}
          {expiring.loading && expiring.error && <Status q={expiring} empty="No batches expiring." cols={6} />}
        </div>

        <div className={panel('stock-summary')}>
          {exportButtons('stock-report')}
          {summaryRows.length > 0 && (
            <div className="stat-row">
              <div className="stat-card"><div className="label">Sites</div><div className="value">{summaryRows.length}</div></div>
              <div className="stat-card"><div className="label">Total Items</div><div className="value">{totalItems.toLocaleString()}</div></div>
              <div className="stat-card"><div className="label">Total Value</div><div className="value">{peso(totalValue)}</div></div>
            </div>
          )}
          <div className="table-container">
          <table className="stack-table">
            <thead><tr><th>Site</th><th style={right}>Products</th><th style={right}>Items</th><th style={right}>Value</th><th style={right}>Action</th></tr></thead>
            <tbody>
              {!summary.error && summaryRows.map((l) => (
                <tr key={l.location_id}>
                  <td style={nameStyle}>{l.location_name}</td>
                  <td data-label="Products" style={num}>{Number(l.total_unique_products) || 0}</td>
                  <td data-label="Items" style={num}>{(parseInt(l.total_items, 10) || 0).toLocaleString()}</td>
                  <td data-label="Value" style={num}>{peso(parseFloat(l.total_value) || 0)}</td>
                  <td style={right} data-label="Action">
                    <ExportButton format="xlsx" label={`Export ${l.location_name} as Excel`} onClick={() => exportReport('stock-report', 'xlsx', String(l.location_id))} />
                  </td>
                </tr>
              ))}
              {summary.loading && !summary.data && <TableSkeletonRows rows={5} cols={[{w:'55%'},{w:40,right:true},{w:50,right:true},{w:90,right:true},{w:60,right:true}]} />}
            </tbody>
          </table>
          </div>
          {!summary.loading && <Status q={summary} empty="No sites yet." cols={4} />}
          {summary.loading && summary.error && <Status q={summary} empty="No sites yet." cols={4} />}
        </div>

        <div className={panel('movement-log')}>
          {exportButtons('movement-log')}
          <div className="table-container">
          <table className="stack-table">
            <thead><tr><th>Date</th><th>Product</th><th>Site</th><th style={right}>Qty</th><th>Type</th><th>By</th><th>Notes</th></tr></thead>
            <tbody>
              {!movements.error && movements.data?.slice(movePage * 50, (movePage + 1) * 50).map((m, idx) => {
                const date = new Date(m.movement_date);
                const positive = m.quantity_change > 0;
                return (
                  <tr key={`${m.source_type}-${m.movement_id}-${idx}`}>{/* ids repeat across orders, adjustments and transfers */}
                    <td style={{ color: 'var(--fg-3)', whiteSpace: 'nowrap' }}>
                      {fmtDateTime(date)}
                    </td>
                    <td data-label="Product"><div><div style={nameStyle}>{m.product_name}</div><div style={skuStyle}>{m.sku}</div></div></td>
                    <td data-label="Site" style={{ color: 'var(--fg-2)' }}>{m.location_name}</td>
                    <td data-label="Qty" style={{ ...num, color: positive ? 'var(--success)' : 'var(--danger)' }}>{positive ? '+' : ''}{Number(m.quantity_change) || 0}</td>
                    <td data-label="Type"><StatusBadge tone={positive ? 'ok' : 'danger'}>{m.source_type || '-'}</StatusBadge></td>
                    <td data-label="By" style={{ color: 'var(--fg-3)' }}>{m.performed_by || '-'}</td>
                    <td data-label="Notes" style={{ color: 'var(--fg-3)', fontSize: 12 }}>{m.notes || '-'}</td>
                  </tr>
                );
              })}
              {movements.loading && !movements.data && <TableSkeletonRows rows={7} cols={[{w:'70%'},{w:'55%',lines:2},{w:'45%'},{w:60,right:true},{w:'60%'},{w:'50%'},{w:'55%'}]} />}
            </tbody>
          </table>
          </div>
          {!movements.error && <Pager page={movePage} total={movements.data?.length ?? 0} size={50} onPage={setMovePage} />}
          {!movements.loading && <Status q={movements} empty="No movements yet." cols={7} />}
          {movements.loading && movements.error && <Status q={movements} empty="No movements yet." cols={7} />}
        </div>
      </section>
    </>
  );
}
