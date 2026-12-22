import { useState } from 'react';
import { Link } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import { useLoad } from '@/lib/useLoad';
import { can } from '@/lib/session';
import { fmtDateTime, fmtDay } from '@/lib/format';
import { ErrorText } from '@/components/Modal';
import { TableSkeletonRows } from '@/components/Skeleton';
import Pager from '@/components/Pager';
import StatusBadge from '@/components/StatusBadge';

// Field names follow GET /api/orders.
type OrderType = 'IN' | 'OUT' | 'TRANSFER';
type Order = {
  id: number; order_type: OrderType; made_at: string | null; created_at: string; reference_no: string | null;
  reason: 'used' | 'other' | null; notes: string | null; saved_offline: boolean; total_short: number | null;
  source_location_name: string | null; destination_location_name: string | null; created_by: string | null;
  items: { product_id: number; product_name: string; quantity: number; short: number; lot: string | null; expiry: string | null }[];
};

const TABS = [['all', 'All'], ['IN', 'Stock in'], ['OUT', 'Stock out'], ['TRANSFER', 'Transfers']] as const;
const PILL: Record<OrderType, [string, string]> = { IN: ['In', 'success'], OUT: ['Out', 'info'], TRANSFER: ['Transfer', 'warning'] };
const PAGE = 50;

export default function OrdersPage() {
  const [tab, setTab] = useState<'all' | OrderType>('all');
  const [page, setPage] = useState(0);
  const { data: list, error, reload } = useLoad(() => apiJson<{ data: Order[] }>('/orders').then((r) => r.data || []), []);
  const shown = (list ?? []).filter((o) => tab === 'all' || o.order_type === tab);

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <h1>Orders</h1>
          <p>Every stock in, stock out and transfer</p>
        </div>
        <div className="header-actions">
          {can('stock.move') && <><Link to="/stock/in" className="btn btn-secondary">Stock in</Link><Link to="/stock/out" className="btn btn-primary">Stock out</Link></>}
        </div>
      </header>

      <section className="page-shell page-pad">
        <div className="tab-bar">
          {TABS.map(([value, label]) => (
            <button key={value} type="button" className={tab === value ? 'active' : ''} aria-pressed={tab === value} onClick={() => { setTab(value); setPage(0); }}>
              {label} {list && <span className="count-pill">{value === 'all' ? list.length : list.filter((o) => o.order_type === value).length}</span>}
            </button>
          ))}
        </div>
        <ErrorText message={error} onRetry={reload} />
        {(list || !error) && (
          <table className="list-table stack-table">
            <thead><tr><th>Items</th><th>Type</th><th>Site</th><th>Made by</th><th>Made</th><th>Reference</th></tr></thead>
            <tbody>
              {!list && <TableSkeletonRows rows={7} cols={[{ w: '70%', lines: 2 }, { w: 56, pill: 56 }, { w: '60%' }, { w: '60%' }, { w: '70%' }, { w: '60%' }]} />}
              {shown.slice(page * PAGE, (page + 1) * PAGE).map((o) => {
                const [label, tone] = PILL[o.order_type];
                return (
                  <tr key={o.id}>
                    <td>
                      <ul className="lots">
                        {o.items.map((i, n) => (
                          <li key={n}>
                            <b>{i.quantity}</b> × {i.product_name}{i.lot && `, lot ${i.lot}`}{i.expiry && ` (${fmtDay(i.expiry)})`}
                            {i.short > 0 && <span className="warn"> · {i.short} more taken than Invex had</span>}
                          </li>
                        ))}
                      </ul>
                    </td>
                    <td data-label="Type"><span className={`pill ${tone}`}>{label}</span></td>
                    <td data-label="Site">{[o.source_location_name, o.destination_location_name].filter(Boolean).join(' → ') || '—'}</td>
                    <td data-label="Made by">{o.created_by ?? '—'}</td>
                    <td data-label="Made"><div><div>{fmtDateTime(o.made_at ?? o.created_at)}</div>{o.saved_offline && <StatusBadge tone="neutral">Saved offline</StatusBadge>}</div></td>
                    <td data-label="Reference"><div><div className="mono">{o.reference_no || '—'}</div>{o.reason === 'other' && o.notes && <div>{o.notes}</div>}</div></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {list && !shown.length && (
          <div className="list-empty">
            <div className="title">{list.length ? 'Nothing of this kind yet' : 'No records yet'}</div>
            {can('stock.move') && !list.length && <div>Use Stock in or Stock out to make the first one.</div>}
          </div>
        )}
        <Pager page={page} total={shown.length} size={PAGE} onPage={setPage} />
      </section>
    </>
  );
}
