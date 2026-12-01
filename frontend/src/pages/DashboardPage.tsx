import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import { useLoad } from '@/lib/useLoad';
import { ErrorText } from '@/components/Modal';
import { fmtDate, timeAgo } from '@/lib/format';

// Field names follow GET /api/reports/dashboard and /api/reports/low-stock (same as frontend-legacy/js/dashboard.js).
type Summary = { totalProducts: number; lowStock: number; outOfStock: number; ordersThisWeek: number; ordersLastWeek: number; activeLocations: number; productsAdded7d: number };
type Movement = { date: string; in: number; out: number };
type Activity = { movement_date: string; product_name: string; sku: string; quantity_change: number; source_type: string; location_name: string; performed_by: string };
type LowStock = { product_id: number; product_name: string; sku: string; current_stock: number; reorder_level: number; location_name: string };

const activityLabel = (a: Activity) => {
  const isIn = Number(a.quantity_change) > 0;
  if (a.source_type === 'TRANSFER_IN') return 'Transfer received';
  if (a.source_type === 'TRANSFER_OUT') return 'Transfer sent';
  if (a.source_type === 'ADJUSTMENT') return isIn ? 'Adjustment +' : 'Adjustment −';
  if (a.source_type === 'ORDER') return isIn ? 'Order received' : 'Order shipped';
  return isIn ? 'Stock in' : 'Stock out';
};

export default function DashboardPage() {
  const [days, setDays] = useState(30);
  const nav = useNavigate();
  const { data, error } = useLoad(() => Promise.all([
    apiJson<any>(`/reports/dashboard?days=${days}`),
    apiJson<any>('/reports/low-stock'),
  ]).then(([d, l]) => ({ dash: d.data, low: (l.data || []) as LowStock[] })), [days]);

  const s: Partial<Summary> = data?.dash?.summary || {};
  const movement: Movement[] = data?.dash?.charts?.stockMovementSeries || [];
  const cats: { category_name: string; total_quantity: string | number }[] = data?.dash?.charts?.stockByCategory || [];
  const activity: Activity[] = data?.dash?.recentActivity || [];
  const low = data?.low || [];
  const maxMove = Math.max(1, ...movement.map((m) => Math.max(m.in || 0, m.out || 0)));
  const num = (v: number | undefined) => (v == null ? '—' : String(v));

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <div className="header-eyebrow"><span className="he-num">00</span><span>Inventory &middot; Live</span><span className="he-pulse" /></div>
          <h1>Operations overview</h1>
          <p id="header-sub">Real-time stock posture across every site</p>
        </div>
        <div className="header-actions">
          <button className="btn btn-accent" onClick={()=>nav('/orders')}>New order</button>
        </div>
      </header>
      <section>
        <div style={{ margin: '0 32px' }}><ErrorText message={error} /></div>
        <div className="dash-stats">
          {[['SKU registry', num(s.totalProducts), s.productsAdded7d ? `${s.productsAdded7d} added this week` : 'items on file','amber'],
            ['Below reorder', num(s.lowStock), s.outOfStock ? `${s.outOfStock} out of stock` : 'flagged for replenishment','warn'],
            ['Orders · this week', num(s.ordersThisWeek), s.ordersLastWeek != null ? `${s.ordersLastWeek} last week` : 'throughput','steel'],
            ['Active sites', num(s.activeLocations), s.activeLocations === 1 ? 'tracked location' : 'tracked locations','sage']].map(([label,val,hint,tag])=> (
            <div className="stat" data-tag={tag} key={label}>
              <div className="stat-label">{label}</div><div className="stat-value-row"><div className="stat-value">{val}</div></div><div className="stat-hint">{hint}</div>
            </div>
          ))}
        </div>

        <div className="dash-grid">
          <div>
            <div className="section-head"><div><div className="section-title">Stock movement</div><div className="section-sub">Units in / out · last {days} days</div></div>
              <div className="legend-group"><span className="legend-dot in">In</span><span className="legend-dot out">Out</span><div style={{width:1,height:12,background:'var(--border)'}}/><div className="range-toggle">{[7,30,90].map(d=><button key={d} className={days===d?'active':''} onClick={()=>setDays(d)}>{d}d</button>)}</div></div>
            </div>
            <div className="chart-card">
              <svg id="area-chart" width="100%" height="200" viewBox="0 0 800 200" preserveAspectRatio="none" role="img" aria-label={`Units in and out per day, last ${days} days`}>
                {movement.map((m,i)=>{ const x= (i/(Math.max(1,movement.length-1)))*780+10; const inH=((m.in||0)/maxMove)*150; const outH=((m.out||0)/maxMove)*150; return <g key={m.date}><title>{`${fmtDate(m.date)}: ${m.in} in, ${m.out} out`}</title><rect x={x-6} y={190-inH} width="5" height={inH} fill="var(--success)" opacity=".7"/><rect x={x+1} y={190-outH} width="5" height={outH} fill="var(--warning)" opacity=".7"/></g>; })}
              </svg>
            </div>
          </div>
          <div>
            <div className="section-head"><div><div className="section-title">Needs attention</div><div className="section-sub">Low stock items</div></div></div>
            <div className="needs-list">
              {low.slice(0,8).map((item)=>(
                <div className="need-row" key={`${item.product_id}-${item.location_name}`} onClick={()=>nav('/products')} style={{cursor:'pointer'}}>
                  <div><div className="need-name">{item.product_name}</div><div className="need-sku">{item.sku || '—'} · {item.location_name}</div></div>
                  <div className="need-qty">{item.current_stock} / {item.reorder_level}</div>
                  <span className={`status-badge ${Number(item.current_stock)<=0?'danger':'warning'}`}>{Number(item.current_stock)<=0?'Out':'Low'}</span>
                </div>
              ))}
              {data && low.length===0 && <div className="need-row"><div className="need-name">Stock levels look healthy.</div></div>}
            </div>
          </div>
        </div>

        <div className="dash-grid" style={{marginTop:24}}>
          <div>
            <div className="section-head"><div><div className="section-title">Recent activity</div><div className="section-sub">Latest movements</div></div></div>
            <div className="activity-list">{activity.slice(0,8).map((a,i)=>(<div className="activity-row" key={i}><span className={`dot ${Number(a.quantity_change)<0?'out':'in'}`} /><div className="activity-main"><div className="activity-title">{activityLabel(a)} · {a.product_name} ({Number(a.quantity_change)>0?'+':''}{a.quantity_change})</div><div className="activity-meta">{fmtDate(a.movement_date)} · {a.location_name}{a.performed_by ? ` · ${a.performed_by}` : ''}</div></div><div className="activity-time">{timeAgo(a.movement_date)}</div></div>))}{data && activity.length===0 && <div className="activity-row"><div className="activity-title">No recent activity.</div></div>}</div>
          </div>
          <div>
            <div className="section-head"><div><div className="section-title">Stock by category</div><div className="section-sub">Distribution</div></div></div>
            <div className="chart-card">{cats.slice(0,6).map((c)=><div key={c.category_name} style={{display:'flex',justifyContent:'space-between',padding:'8px 0',borderBottom:'1px solid var(--border)'}}><span>{c.category_name}</span><span className="qty-display">{c.total_quantity ?? 0}</span></div>)}{data && cats.length===0 && <div style={{color:'var(--fg-4)'}}>No category data.</div>}</div>
          </div>
        </div>
      </section>
    </>
  );
}
