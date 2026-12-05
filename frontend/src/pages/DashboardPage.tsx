import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import { useLoad } from '@/lib/useLoad';
import { ErrorText } from '@/components/Modal';
import { Skeleton, SkeletonCards } from '@/components/Skeleton';

// React port of frontend-legacy/public/dashboard.html + js/dashboard.js (same markup, classes and maths).
// Data: GET /api/reports/dashboard?days= and GET /api/reports/low-stock.
type Summary = { totalProducts: number; lowStock: number; outOfStock: number; ordersThisWeek: number; ordersLastWeek: number; activeLocations: number; productsAdded7d: number };
type Point = { date: string; in: number; out: number };
type Activity = { movement_date: string; product_name: string; quantity_change: number; source_type: string };
type Category = { category_name: string; category_color?: string | null; total_quantity: number | string };
type Dashboard = { summary: Summary; recentActivity: Activity[]; charts: { stockMovementSeries: Point[]; stockByCategory: Category[] } };
type LowStock = { product_id: number; product_name: string; sku: string; current_stock: number | string; reorder_level: number };

const fmtNum = (n: unknown) => Number(n || 0).toLocaleString();

// Same wording as the old dashboard ("7s ago", "3 min ago", "2 hr ago", "197d ago").
function timeAgo(date: string) {
  const s = Math.max(0, Math.floor((Date.now() - new Date(date).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} hr ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/** Delta chip text and colour class; `invert` when going up is bad. */
function delta(value: number | null, invert = false): { text: string; cls: string } {
  if (value == null || Number.isNaN(value)) return { text: '—', cls: 'neutral' };
  if (value === 0) return { text: '0', cls: 'neutral' };
  const good = invert ? value < 0 : value > 0;
  return { text: `${value > 0 ? '+' : ''}${value}`, cls: good ? 'up' : 'down' };
}

function activityTitle(m: Activity) {
  const isIn = Number(m.quantity_change || 0) > 0;
  switch (m.source_type) {
    case 'TRANSFER_IN': return 'Transfer received';
    case 'TRANSFER_OUT': return 'Transfer sent';
    case 'ADJUSTMENT': return isIn ? 'Adjustment +' : 'Adjustment −';
    case 'ORDER': return isIn ? 'Order received' : 'Order shipped';
    default: return isIn ? 'Stock added' : 'Stock removed';
  }
}

function Sparkline({ points, color }: { points: number[]; color: string }) {
  if (points.length === 0) return <svg className="sparkline" aria-hidden="true" />;
  const w = 100, h = 22;
  const max = Math.max(...points), min = Math.min(...points), range = (max - min) || 1;
  const pts = points.map((v, i) => `${points.length === 1 ? w / 2 : (i / (points.length - 1)) * w},${h - ((v - min) / range) * h}`).join(' ');
  return (
    <svg className="sparkline" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function AreaChart({ series, days }: { series: Point[]; days: number }) {
  const w = 800, h = 200, n = series.length;
  const label = `Units in and out per day, last ${days} days`;
  if (n === 0) return <svg id="area-chart" width="100%" height="200" viewBox="0 0 800 200" preserveAspectRatio="none" role="img" aria-label={label} />;
  const inData = series.map((p) => p.in), outData = series.map((p) => p.out);
  const max = Math.max(...inData, ...outData, 1);
  const pad = { t: 12, r: 8, b: 24, l: 32 };
  const cw = w - pad.l - pad.r, ch = h - pad.t - pad.b;
  const xAt = (i: number) => pad.l + (n === 1 ? cw / 2 : (i / (n - 1)) * cw);
  const xy = (arr: number[]) => arr.map((v, i) => [xAt(i), pad.t + ch - (v / max) * ch]);
  const toPath = (pts: number[][]) => pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0]},${p[1]}`).join(' ');
  const inPts = xy(inData), outPts = xy(outData);
  const area = `${toPath(inPts)} L${inPts[n - 1][0]},${pad.t + ch} L${inPts[0][0]},${pad.t + ch} Z`;
  const ticks = [max, Math.round(max * 0.66), Math.round(max * 0.33), 0];
  const labelCount = Math.min(5, n);
  const dayIdx = Array.from({ length: labelCount }, (_, i) => Math.round((i / Math.max(labelCount - 1, 1)) * (n - 1)));
  return (
    <svg id="area-chart" width="100%" height="200" viewBox="0 0 800 200" preserveAspectRatio="none" role="img" aria-label={label}>
      <defs>
        <linearGradient id="inGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.25" />
          <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
        </linearGradient>
      </defs>
      {ticks.map((v, i) => {
        const y = pad.t + (i / (ticks.length - 1)) * ch;
        return (
          <g key={i}>
            <line x1={pad.l} y1={y} x2={w - pad.r} y2={y} stroke="var(--border)" strokeWidth="1" strokeDasharray={i === ticks.length - 1 ? undefined : '2,3'} />
            <text x={pad.l - 8} y={y + 3} textAnchor="end" fontSize="9" fill="var(--fg-4)" fontFamily="DM Mono, monospace">{v}</text>
          </g>
        );
      })}
      {dayIdx.map((idx, i) => (
        <text key={i} x={xAt(idx)} y={h - 8} textAnchor="middle" fontSize="9" fill="var(--fg-4)" fontFamily="DM Mono, monospace">d{idx + 1}</text>
      ))}
      <path d={area} fill="url(#inGrad)" />
      <path d={toPath(inPts)} fill="none" stroke="var(--accent)" strokeWidth="1.5" />
      <path d={toPath(outPts)} fill="none" stroke="var(--accent-cool)" strokeWidth="1.3" strokeDasharray="3,3" />
    </svg>
  );
}

// Fallback only when a category has no saved color.
const PALETTE = ['#7892A3', '#88A37C', '#C97879', '#9088B0', '#B68563', '#6F7E8A', '#A7A7A2', '#5F6368'];

function CategoryDonut({ categories }: { categories: Category[] }) {
  const data = categories.map((c, i) => ({
    name: c.category_name,
    value: Number(c.total_quantity || 0),
    color: c.category_color || PALETTE[i % PALETTE.length],
  }));
  if (data.length === 0) {
    return <svg id="pie-chart" width="280" height="280" viewBox="0 0 280 280" style={{ maxWidth: '100%' }}><text x="140" y="140" textAnchor="middle" fill="var(--fg-4)" fontSize="12">No categories</text></svg>;
  }
  const total = data.reduce((s, d) => s + d.value, 0);
  const cx = 140, cy = 140, r = 100, ir = 64;
  // Each slice starts where the previous ones end, beginning at 12 o'clock.
  const starts = data.map((_, i) => -Math.PI / 2 + (data.slice(0, i).reduce((sum, d) => sum + d.value, 0) / (total || 1)) * Math.PI * 2);
  const slices = data.map((d, i) => {
    if (total === 0) {
      const slice = (Math.PI * 2) / data.length;
      const a0 = -Math.PI / 2 + i * slice;
      const a1 = a0 + slice - 0.0001;
      const p = (rad: number, a: number) => `${cx + rad * Math.cos(a)},${cy + rad * Math.sin(a)}`;
      const dPath = `M${p(r, a0)} A${r},${r} 0 ${slice > Math.PI ? 1 : 0} 1 ${p(r, a1)} L${p(ir, a1)} A${ir},${ir} 0 ${slice > Math.PI ? 1 : 0} 0 ${p(ir, a0)} Z`;
      return <path key={d.name} d={dPath} fill={d.color} opacity="0.92"><title>{`${d.name}: ${fmtNum(d.value)}`}</title></path>;
    }
    const slice = (d.value / total) * Math.PI * 2;
    if (slice <= 0) return null;
    const a0 = starts[i], a1 = a0 + slice;
    const large = slice > Math.PI ? 1 : 0;
    // A single category is a full ring: stop just short of 2π so the arc still draws.
    const b1 = data.length === 1 ? a1 - 0.0001 : a1;
    const p = (rad: number, a: number) => `${cx + rad * Math.cos(a)},${cy + rad * Math.sin(a)}`;
    const dPath = `M${p(r, a0)} A${r},${r} 0 ${large} 1 ${p(r, b1)} L${p(ir, b1)} A${ir},${ir} 0 ${large} 0 ${p(ir, a0)} Z`;
    return <path key={d.name} d={dPath} fill={d.color} opacity="0.92"><title>{`${d.name}: ${fmtNum(d.value)}`}</title></path>;
  });
  return (
    <>
      <svg id="pie-chart" width="280" height="280" viewBox="0 0 280 280" style={{ maxWidth: '100%' }} role="img" aria-label={`Stock by category, ${fmtNum(total)} units`}>
        {slices}
        <text x={cx} y={cy - 4} textAnchor="middle" fill="var(--fg-1)" fontSize="22" fontWeight="500" fontFamily="DM Sans, sans-serif">{fmtNum(total)}</text>
        <text x={cx} y={cy + 16} textAnchor="middle" fill="var(--fg-4)" fontSize="11" fontFamily="DM Mono, monospace" letterSpacing="0.5">UNITS</text>
      </svg>
      <div id="pie-legend" style={{ flex: 1, paddingLeft: 32, maxHeight: 280, overflowY: 'auto' }}>
        {data.map((d) => (
          <div key={d.name} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderBottom: '1px solid var(--border)', fontSize: 13 }}>
            <span style={{ width: 10, height: 10, borderRadius: 2, background: d.color, flexShrink: 0 }} />
            <span style={{ flex: 1, color: 'var(--fg-1)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.name}</span>
            <span style={{ fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", fontSize: 12, color: 'var(--fg-3)' }}>{fmtNum(d.value)}</span>
            <span style={{ fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", fontSize: 11, color: 'var(--fg-4)', minWidth: 42, textAlign: 'right' }}>{total > 0 ? ((d.value / total) * 100).toFixed(1) : '0.0'}%</span>
          </div>
        ))}
      </div>
    </>
  );
}

const tail = <T,>(arr: T[], n: number) => arr.slice(Math.max(arr.length - n, 0));
const note = (text: string, padding = '24px') => <div style={{ padding, textAlign: 'center', color: 'var(--fg-4)', fontSize: 13 }}>{text}</div>;

export default function DashboardPage() {
  const nav = useNavigate();
  const [days, setDays] = useState(30);
  const dash = useLoad(() => apiJson<{ data: Dashboard }>(`/reports/dashboard?days=${days}`).then((r) => r.data), [days]);
  const low = useLoad(() => apiJson<{ data: LowStock[] }>('/reports/low-stock').then((r) => r.data || []), []);

  const s = dash.data?.summary;
  const series = dash.data?.charts.stockMovementSeries ?? [];
  // Sparklines: the last 16 days, so the line has shape.
  const inSeries = tail(series.map((p) => p.in), 16);
  const outSeries = tail(series.map((p) => p.out), 16);
  const netSeries = inSeries.map((v, i) => v - outSeries[i]);

  const stats = [
    {
      tag: 'amber', label: 'SKU registry', value: s?.totalProducts, hint: 'items on file',
      delta: delta(s && s.productsAdded7d > 0 ? s.productsAdded7d : null), spark: netSeries, color: 'var(--accent)',
    },
    {
      tag: 'warn', label: 'Below reorder', value: s?.lowStock, hint: 'flagged for replenishment',
      // No historical baseline: the chip repeats the count, red while anything is low.
      delta: s ? { text: String(s.lowStock || 0), cls: s.lowStock > 0 ? 'down' : 'neutral' } : delta(null), spark: outSeries, color: 'var(--warning)',
    },
    {
      tag: 'steel', label: 'Orders · 7d', value: s?.ordersThisWeek, hint: 'throughput · last week',
      delta: delta(s && (s.ordersLastWeek > 0 || s.ordersThisWeek > 0) ? s.ordersThisWeek - s.ordersLastWeek : null), spark: inSeries, color: 'var(--accent)',
    },
    {
      tag: 'sage', label: 'Active sites', value: s?.activeLocations, hint: s?.activeLocations === 1 ? 'tracked location' : 'tracked locations',
      delta: delta(null), spark: s ? Array(8).fill(s.activeLocations || 0) : [], color: 'var(--fg-4)',
    },
  ];

  const items = low.data ?? [];
  const alertsSub = low.error ? 'Items below minimum stock level'
    : !low.data ? 'Items below minimum stock level'
    : items.length === 0 ? 'No items below minimum'
    : `${items.length} item${items.length === 1 ? '' : 's'} below minimum stock level`;

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <div className="header-eyebrow"><span>Inventory &middot; Live</span></div>
          <h1>Operations overview</h1>
          <p id="header-sub">Real-time stock posture across every site</p>
        </div>
        <div className="header-actions">
          <button className="btn btn-accent" onClick={() => nav('/orders')}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
            New order
          </button>
        </div>
      </header>

      <section>
        {dash.error && <div style={{ marginBottom: 16 }}><ErrorText message={dash.error} /></div>}

        <div className="dash-stats">
          {!dash.data && dash.loading ? <SkeletonCards count={4} minHeight={132} /> : stats.map((st) => (
            <div className="stat" data-tag={st.tag} key={st.label}>
              <div className="stat-label">{st.label}</div>
              <div className="stat-value-row">
                <div className="stat-value">{st.value == null ? '—' : fmtNum(st.value)}</div>
                <div className={`stat-delta ${st.delta.cls}`}>{st.delta.text}</div>
              </div>
              <div className="stat-hint">{st.hint}</div>
              <Sparkline points={st.spark} color={st.color} />
            </div>
          ))}
        </div>

        <div className="dash-grid">
          <div>
            <div className="section-head">
              <div>
                <div className="section-title">Stock movement</div>
                <div className="section-sub">Units in / out · last {days} days</div>
              </div>
              <div className="legend-group">
                <span className="legend-dot in">In</span>
                <span className="legend-dot out">Out</span>
                <div style={{ width: 1, height: 12, background: 'var(--border)' }} />
                <div className="range-toggle" role="group" aria-label="Chart range">
                  {[7, 30, 90].map((d) => (
                    <button key={d} className={days === d ? 'active' : ''} aria-pressed={days === d} onClick={() => setDays(d)}>{d}d</button>
                  ))}
                </div>
              </div>
            </div>

            <div className="chart-card">{!dash.data && dash.loading ? <div style={{padding:'8px 0'}}><Skeleton height={220} radius={8} /></div> : <AreaChart series={series} days={days} />}</div>

            <div style={{ marginTop: 40 }}>
              <div className="section-head">
                <div>
                  <div className="section-title">Needs attention</div>
                  <div className="section-sub" id="alerts-sub">{alertsSub}</div>
                </div>
                <span className="view-all" role="link" tabIndex={0} onClick={() => nav('/products')} onKeyDown={(e) => { if (e.key === 'Enter') nav('/products'); }}>
                  View all
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><line x1="5" y1="12" x2="19" y2="12" /><polyline points="12 5 19 12 12 19" /></svg>
                </span>
              </div>
              <div className="needs-list" id="alerts-container">
                {low.error ? note('Could not load alerts.')
                  : !low.data ? note('Scanning for alerts…')
                  : items.length === 0 ? note('All stock levels healthy', '32px')
                  : items.slice(0, 6).map((p) => {
                    const stock = Number(p.current_stock || 0);
                    const isOut = stock === 0;
                    return (
                      <div className={`needs-row${isOut ? ' critical' : ''}`} key={`${p.product_id}-${p.sku}`}>
                        <div className="needs-name">{p.product_name}</div>
                        <div className="needs-sku">{p.sku}</div>
                        <div className="needs-qty" style={{ color: isOut ? 'var(--danger)' : 'var(--warning)' }}>
                          {stock}<span className="max">{p.reorder_level}</span>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                          <span className={`status-badge ${isOut ? 'status-out-of-stock' : 'status-low-stock'}`}>{isOut ? 'OUT' : 'LOW'}</span>
                        </div>
                      </div>
                    );
                  })}
              </div>
            </div>
          </div>

          <div className="chart-card">
            <div className="section-head" style={{ marginBottom: 14 }}>
              <div>
                <div className="section-title">Activity</div>
                <div className="section-sub">Recent changes</div>
              </div>
            </div>
            <div className="activity-list" id="movements-list">
              {!dash.data && dash.loading ? <div style={{ padding: '8px 0' }}>{Array.from({length:5}).map((_,i)=><div key={i} style={{padding:'14px 0', borderBottom:'1px solid var(--border)'}}><Skeleton width="40%" height={10} style={{marginBottom:10}} /><Skeleton width="75%" height={12} style={{marginBottom:8}} /><Skeleton width="30%" height={10} /></div>)}</div>
                : !dash.data ? <div style={{ padding: '14px 0', color: 'var(--fg-4)', fontSize: 12 }}>{dash.error ? 'Could not load activity.' : 'No data'}</div>
                : dash.data.recentActivity.length === 0 ? <div style={{ padding: '14px 0', color: 'var(--fg-4)', fontSize: 12 }}>No recent activity</div>
                : dash.data.recentActivity.map((m, i) => {
                  const qty = Number(m.quantity_change || 0);
                  const isIn = qty > 0;
                  return (
                    <div className="activity-item" key={i}>
                      <div className={`activity-dot ${isIn ? 'in' : 'out'}`} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="activity-title">{activityTitle(m)}</div>
                        <div className="activity-item-name">{m.product_name || '—'}</div>
                        <div className="activity-meta">{`${isIn ? '+' : ''}${qty}`} · {timeAgo(m.movement_date)}</div>
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>
        </div>

        <div style={{ marginTop: 40 }}>
          <div className="section-head">
            <div>
              <div className="section-title">Stock by category</div>
              <div className="section-sub">Product distribution across categories</div>
            </div>
          </div>
          <div className="chart-card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', gap: 16 }}>
            <CategoryDonut categories={dash.data?.charts.stockByCategory ?? []} />
          </div>
        </div>
      </section>
    </>
  );
}
