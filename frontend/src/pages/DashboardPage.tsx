import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import { fmtDate, timeAgo } from '@/lib/format';

export default function DashboardPage() {
  const [dash, setDash] = useState<any>(null);
  const [low, setLow] = useState<any[]>([]);
  const [days, setDays] = useState(30);
  const nav = useNavigate();

  useEffect(() => { load(days); }, [days]);
  async function load(d:number) {
    try {
      const [dres, lres] = await Promise.all([apiJson<any>(`/reports/dashboard?days=${d}`), apiJson<any>('/reports/low-stock')]);
      setDash(dres.data || dres); setLow(lres.data || []);
    } catch {}
  }

  const s = dash?.summary || {};
  const movement = dash?.charts?.stockMovementSeries || [];
  const cats = dash?.charts?.stockByCategory || [];
  const activity = dash?.recentActivity || [];
  const maxMove = Math.max(1, ...movement.map((m:any)=>Math.max(m.stock_in||0, m.stock_out||0)));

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
        <div className="dash-stats">
          {[['SKU registry', s.totalProducts ?? '—', 'items on file','amber'],['Below reorder', s.lowStockCount ?? '—', 'flagged for replenishment','warn'],[`Orders · ${days}d`, s.recentOrderCount ?? s.totalOrders ?? '—','throughput','steel'],['Active sites', s.locationCount ?? '—','tracked locations','sage']].map(([label,val,hint,tag])=> (
            <div className="stat" data-tag={tag as string} key={String(label)}>
              <div className="stat-label">{label}</div><div className="stat-value-row"><div className="stat-value">{String(val)}</div></div><div className="stat-hint">{hint}</div>
            </div>
          ))}
        </div>

        <div className="dash-grid">
          <div>
            <div className="section-head"><div><div className="section-title">Stock movement</div><div className="section-sub">Units in / out · last {days} days</div></div>
              <div className="legend-group"><span className="legend-dot in">In</span><span className="legend-dot out">Out</span><div style={{width:1,height:12,background:'var(--border)'}}/><div className="range-toggle">{[7,30,90].map(d=><button key={d} className={days===d?'active':''} onClick={()=>setDays(d)}>{d}d</button>)}</div></div>
            </div>
            <div className="chart-card">
              <svg id="area-chart" width="100%" height="200" viewBox="0 0 800 200" preserveAspectRatio="none">
                {movement.map((m:any,i:number)=>{ const x= (i/(Math.max(1,movement.length-1)))*780+10; const inH=((m.stock_in||0)/maxMove)*150; const outH=((m.stock_out||0)/maxMove)*150; return <g key={i}><rect x={x-6} y={190-inH} width="5" height={inH} fill="var(--success)" opacity=".7"/><rect x={x+1} y={190-outH} width="5" height={outH} fill="var(--warning)" opacity=".7"/></g>; })}
              </svg>
            </div>
          </div>
          <div>
            <div className="section-head"><div><div className="section-title">Needs attention</div><div className="section-sub">Low stock items</div></div></div>
            <div className="needs-list">
              {low.slice(0,8).map((item:any,i:number)=>(
                <div className="need-row" key={i} onClick={()=>nav('/products')} style={{cursor:'pointer'}}>
                  <div><div className="need-name">{item.product_name || item.name}</div><div className="need-sku">{item.sku || item.location_sku || '—'}</div></div>
                  <div className="need-qty">{item.quantity ?? item.current_stock} / {item.reorder_level}</div>
                  <span className={`status-badge ${(item.quantity??0)<=0?'danger':'warning'}`}>{(item.quantity??0)<=0?'Out':'Low'}</span>
                </div>
              ))}
              {low.length===0 && <div className="need-row"><div className="need-name">Stock levels look healthy.</div></div>}
            </div>
          </div>
        </div>

        <div className="dash-grid" style={{marginTop:24}}>
          <div>
            <div className="section-head"><div><div className="section-title">Recent activity</div><div className="section-sub">Latest movements</div></div></div>
            <div className="activity-list">{activity.slice(0,8).map((a:any,i:number)=>(<div className="activity-row" key={i}><span className={`dot ${(a.movement_type||a.type||'').toLowerCase().includes('out')?'out':'in'}`} /><div className="activity-main"><div className="activity-title">{a.product_name || a.description || a.action}</div><div className="activity-meta">{fmtDate(a.created_at || a.date)} · {a.location_name || a.reference_no || ''}</div></div><div className="activity-time">{timeAgo(a.created_at || a.date)}</div></div>))}{activity.length===0 && <div className="activity-row"><div className="activity-title">No recent activity.</div></div>}</div>
          </div>
          <div>
            <div className="section-head"><div><div className="section-title">Stock by category</div><div className="section-sub">Distribution</div></div></div>
            <div className="chart-card">{cats.slice(0,6).map((c:any,i:number)=><div key={i} style={{display:'flex',justifyContent:'space-between',padding:'8px 0',borderBottom:'1px solid var(--border)'}}><span>{c.category_name || c.name}</span><span className="qty-display">{c.total_quantity ?? c.quantity ?? 0}</span></div>)}{cats.length===0 && <div style={{color:'var(--fg-4)'}}>No category data.</div>}</div>
          </div>
        </div>
      </section>
    </>
  );
}
