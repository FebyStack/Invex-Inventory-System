import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import { useLoad } from '@/lib/useLoad';
import { ErrorText } from '@/components/Modal';

// React port of frontend-legacy/public/dashboard.html + js/dashboard.js (same markup, classes and maths).
// Data: GET /api/reports/dashboard?days= and GET /api/reports/low-stock.
type Summary = { totalProducts: number; lowStock: number; outOfStock: number; ordersThisWeek: number; ordersLastWeek: number; activeLocations: number; productsAdded7d: number };
type Point = { date: string; in: number; out: number };
type Activity = { movement_date: string; product_name: string; quantity_change: number; source_type: string };
type Category = { category_name: string; total_quantity: number | string };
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
      {ticks.map((v, i) => {
        const y = pad.t + (i / (ticks.length - 1)) * ch;
        return (
          <g key={i}>
            <line x1={pad.l} y1={y} x2={w - pad.r} y2={y} style={{ stroke: i === ticks.length - 1 ? 'var(--border-strong)' : 'var(--border)' }} strokeWidth="1" />
            <text x={pad.l - 8} y={y + 3} textAnchor="end" fontSize="11" style={{ fill: 'var(--fg-3)' }}>{v}</text>
          </g>
        );
      })}
      {dayIdx.map((idx, i) => (
        <text key={i} x={xAt(idx)} y={h - 6} textAnchor="middle" fontSize="11" style={{ fill: 'var(--fg-3)' }}>d{idx + 1}</text>
      ))}
      <path d={area} style={{ fill: 'var(--accent-soft)' }} />
      <path d={toPath(inPts)} fill="none" style={{ stroke: 'var(--accent)' }} strokeWidth="2" />
      <path d={toPath(outPts)} fill="none" style={{ stroke: 'var(--accent-cool)' }} strokeWidth="2" strokeDasharray="4,4" />
    </svg>
  );
}

// Apple system colours (theme tokens), one per category slice.
const PALETTE = ['var(--accent)', 'var(--tag-amber)', 'var(--tag-sage)', 'var(--tag-rose)', 'var(--tag-violet)', 'var(--tag-steel)', 'var(--tag-clay)', 'var(--fg-4)'];

function CategoryDonut({ categories }: { categories: Category[] }) {
  const data = categories.map((c) => ({ name: c.category_name, value: Number(c.total_quantity || 0) })).filter((c) => c.value > 0);
  if (data.length === 0) {
    return <svg id="pie-chart" width="280" height="280" viewBox="0 0 280 280" style={{ maxWidth: '100%' }}><text x="140" y="140" textAnchor="middle" fontSize="14" style={{ fill: 'var(--fg-3)' }}>No stock data</text></svg>;
  }
  const total = data.reduce((s, d) => s + d.value, 0);
  const cx = 140, cy = 140, r = 100, ir = 64;
  // Each slice starts where the previous ones end, beginning at 12 o'clock.
  const starts = data.map((_, i) => -Math.PI / 2 + (data.slice(0, i).reduce((sum, d) => sum + d.value, 0) / total) * Math.PI * 2);
  const slices = data.map((d, i) => {
    const slice = (d.value / total) * Math.PI * 2;
    const a0 = starts[i], a1 = a0 + slice;
    const large = slice > Math.PI ? 1 : 0;
    // A single category is a full ring: stop just short of 2π so the arc still draws.
    const b1 = data.length === 1 ? a1 - 0.0001 : a1;
    const p = (rad: number, a: number) => `${cx + rad * Math.cos(a)},${cy + rad * Math.sin(a)}`;
    const dPath = `M${p(r, a0)} A${r},${r} 0 ${large} 1 ${p(r, b1)} L${p(ir, b1)} A${ir},${ir} 0 ${large} 0 ${p(ir, a0)} Z`;
    return <path key={d.name} d={dPath} style={{ fill: PALETTE[i % PALETTE.length] }}><title>{`${d.name}: ${fmtNum(d.value)}`}</title></path>;
  });
  return (
    <>
      <svg id="pie-chart" width="280" height="280" viewBox="0 0 280 280" style={{ maxWidth: '100%' }} role="img" aria-label={`Stock by category, ${fmtNum(total)} units`}>
        {slices}
        <text x={cx} y={cy + 4} textAnchor="middle" fontSize="28" fontWeight="700" style={{ fill: 'var(--fg-1)', letterSpacing: '-0.02em' }}>{fmtNum(total)}</text>
        <text x={cx} y={cy + 24} textAnchor="middle" fontSize="13" fontWeight="600" style={{ fill: 'var(--fg-3)' }}>units</text>
      </svg>
      <div id="pie-legend" className="dash-legend">
        {data.map((d, i) => (
          <div key={d.name} className="dash-legend-row">
            <span className="dash-legend-swatch" style={{ background: PALETTE[i % PALETTE.length] }} />
            <span className="dash-legend-name">{d.name}</span>
            <span className="dash-legend-val">{fmtNum(d.value)}</span>
            <span className="dash-legend-pct">{((d.value / total) * 100).toFixed(1)}%</span>
          </div>
        ))}
      </div>
    </>
  );
}

const tail = <T,>(arr: T[], n: number) => arr.slice(Math.max(arr.length - n, 0));
const note = (text: string, padding = '24px') => <div style={{ padding, textAlign: 'center', color: 'var(--fg-3)', fontSize: 14 }}>{text}</div>;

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
      delta: delta(s && (s.ordersLastWeek > 0 || s.ordersThisWeek > 0) ? s.ordersThisWeek - s.ordersLastWeek : null), spark: inSeries, color: 'var(--accent-cool)',
    },
    {
      tag: 'sage', label: 'Active sites', value: s?.activeLocations, hint: s?.activeLocations === 1 ? 'tracked location' : 'tracked locations',
      delta: delta(null), spark: s ? Array(8).fill(s.activeLocations || 0) : [], color: 'var(--success)',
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
          <div className="header-eyebrow"><span className="he-num">00</span><span>Inventory &middot; Live</span><span className="he-pulse" /></div>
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

      <section className="dash-page">
        {dash.error && <div style={{ marginBottom: 16 }}><ErrorText message={dash.error} /></div>}

        <div className="dash-stats">
          {stats.map((st) => (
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
                <div style={{ width: 1, height: 16, background: 'var(--border)' }} />
                <div className="range-toggle" role="group" aria-label="Chart range">
                  {[7, 30, 90].map((d) => (
                    <button key={d} className={days === d ? 'active' : ''} aria-pressed={days === d} onClick={() => setDays(d)}>{d}d</button>
                  ))}
                </div>
              </div>
            </div>

            <div className="chart-card"><AreaChart series={series} days={days} /></div>

            <div style={{ marginTop: 32 }}>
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
                          <span className={`status-badge ${isOut ? 'status-out-of-stock' : 'status-low-stock'}`}>{isOut ? 'Out' : 'Low'}</span>
                        </div>
                      </div>
                    );
                  })}
              </div>
            </div>
          </div>

          <div>
            <div className="section-head">
              <div>
                <div className="section-title">Activity</div>
                <div className="section-sub">Recent changes</div>
              </div>
            </div>
            <div className="activity-list" id="movements-list">
              {!dash.data ? <div style={{ padding: '24px 16px', textAlign: 'center', color: 'var(--fg-3)', fontSize: 14 }}>{dash.error ? 'Could not load activity.' : 'Loading…'}</div>
                : dash.data.recentActivity.length === 0 ? <div style={{ padding: '24px 16px', textAlign: 'center', color: 'var(--fg-3)', fontSize: 14 }}>No recent activity</div>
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

        <div style={{ marginTop: 32 }}>
          <div className="section-head">
            <div>
              <div className="section-title">Stock by category</div>
              <div className="section-sub">Product distribution across categories</div>
            </div>
          </div>
          <div className="chart-card dash-cat-card">
            <CategoryDonut categories={dash.data?.charts.stockByCategory ?? []} />
          </div>
        </div>
      </section>
    </>
  );
}
