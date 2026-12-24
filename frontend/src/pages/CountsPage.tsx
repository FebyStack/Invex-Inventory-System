import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import { tasksOf, type Counted, type CountStatus } from '@/lib/counts';
import { fmtDateTime, fullName } from '@/lib/format';
import type { Snapshot } from '@/lib/offline/db';
import { syncNow, useSync, type Undo } from '@/lib/offline/sync';
import { useOnline } from '@/lib/online';
import { can } from '@/lib/session';
import { useLoad } from '@/lib/useLoad';
import { ErrorText } from '@/components/Modal';
import Pager from '@/components/Pager';
import ProductPhoto from '@/components/ProductPhoto';
import Select from '@/components/Select';
import { Skeleton, TableSkeletonRows } from '@/components/Skeleton';
import StatusBadge, { type Tone } from '@/components/StatusBadge';
import CountLink from '@/components/stock/CountLink';
import SiteStock from '@/components/stock/SiteStock';
import UndoDialog from '@/components/UndoDialog';

type CountRow = Counted & {
  id: number; product_id: number; product_name: string; sku: string; location_id: number; location_name: string;
  made_at: string; counted_by: string | null; device: string | null; undo: Undo | null;
};
type Option = { id: number; name: string };
const STATUS: Record<CountStatus, [string, Tone]> = {
  matched: ['As expected', 'ok'], corrected: ['Corrected', 'ok'], waiting: ['Waiting for an admin', 'warn'], approved: ['Approved', 'ok'], refused: ['Refused', 'neutral'], closed: ['Closed', 'neutral'], undone: ['Undone', 'neutral'],
};
/** Such a count changed nothing, so the product can be counted again. */
const isOpen = ({ status }: CountRow) => status === 'refused' || status === 'undone';
const PAGE = 50;

/** What this site counts today, from the device, and what was counted before. */
export default function CountsPage() {
  const [params, setParams] = useSearchParams();
  const counts = can('stock.count');
  const history = !counts || params.get('tab') === 'history';
  return (
    <>
      <header className="top-header">
        <div className="header-title"><h1>Counts</h1><p>What is on the shelf, compared with Invex</p></div>
        {counts && <div className="header-actions"><Link to="/scan/count" className="btn btn-primary">Count a product</Link></div>}
      </header>
      <section className="page-shell page-pad">
        {counts && (
          <div className="tab-bar" role="group" aria-label="Which counts">
            <button type="button" className={history ? '' : 'active'} aria-pressed={!history} onClick={() => setParams({}, { replace: true })}>Today</button>
            <button type="button" className={history ? 'active' : ''} aria-pressed={history} onClick={() => setParams({ tab: 'history' }, { replace: true })}>History</button>
          </div>
        )}
        {history ? <History /> : <SiteStock>{(stock) => <Today stock={stock} />}</SiteStock>}
      </section>
    </>
  );
}

function Today({ stock }: { stock: Snapshot }) {
  const { syncing } = useSync();
  const tasks = tasksOf(stock);
  useEffect(() => { void syncNow(); }, []); // somebody else can have counted since
  if (!tasks) return syncing ? <div role="status"><span className="sr-only">Loading today's list…</span><Skeleton height={220} radius={8} /></div> : (
    <div className="list-empty">
      <div className="title">Today's list is not on this device yet</div>
      <div>It comes with the next sync. You can count any product now with "Count a product".</div>
    </div>
  );
  if (!tasks.length) return (
    <div className="list-empty">
      <div className="title">Nothing to count today at {stock.site.name}</div>
      <div>You can still count any product with "Count a product".</div>
    </div>
  );
  const done = tasks.filter((t) => t.done).length;
  return (
    <>
      <h2 className="counts-today" role="status">Today: {done} of {tasks.length} done</h2>
      <p className="field-hint">{done === tasks.length ? 'Everything is counted for today. Tomorrow there is a new list.' : 'Count what is on the shelf. Invex then says whether it is right.'}</p>
      <ul className="choice-list count-tasks">
        {tasks.map(({ product, done }) => {
          const about = (
            <>
              <ProductPhoto product={product} />
              <span>
                <span className="name">{fullName(product)}</span><span className="sub">{product.sku}</span>
                {done && <StatusBadge tone="ok">{product.on_hand === null ? 'Done, not synced yet' : 'Done'}</StatusBadge>}
              </span>
            </>
          );
          return (
            <li key={product.id}>
              {done ? <div aria-disabled>{about}</div>
                : <Link to={`/scan/count/${product.id}`}>{about}<b>Count</b></Link>}
            </li>
          );
        })}
      </ul>
    </>
  );
}

function History() {
  const online = useOnline();
  const { snapshot } = useSync();
  const [filters, setFilters] = useState({ location_id: '', status: '' });
  const [page, setPage] = useState(0);
  const [undoing, setUndoing] = useState<CountRow | null>(null);
  const sites = useLoad(() => (can('sites.all') && online ? apiJson<{ data: Option[] }>('/locations').then((r) => r.data) : Promise.resolve(null)), [online]);
  const query = new URLSearchParams(Object.entries({ ...filters, page: String(page + 1), limit: String(PAGE) }).filter(([, value]) => value)).toString();
  const { data, error, reload } = useLoad(() => (online ? apiJson<{ total: number; data: CountRow[] }>(`/counts?${query}`) : Promise.resolve(null)), [query, online, snapshot]); // also after a count of this device
  const filter = (next: Partial<typeof filters>) => { setFilters({ ...filters, ...next }); setPage(0); };
  const filtered = !!(filters.location_id || filters.status);
  if (!online && !data) return <p className="list-empty">The history of counts needs the internet.</p>;
  return (
    <>
      <div className="record-filters">
        {sites.data && <Select ariaLabel="Site" value={filters.location_id} onChange={(location_id) => filter({ location_id })}
          options={[{ value: '', label: 'All sites' }, ...sites.data.map((s) => ({ value: String(s.id), label: s.name }))]} />}
        <Select ariaLabel="Result" value={filters.status} onChange={(status) => filter({ status })}
          options={[{ value: '', label: 'All results' }, ...Object.entries(STATUS).map(([value, [label]]) => ({ value, label }))]} />
      </div>
      <ErrorText message={error} onRetry={reload} />
      {(data || !error) && !(data && !data.data.length) && (
        <table className="list-table stack-table">
          <thead><tr><th>Product</th><th>Counted</th><th>By</th><th>Result</th></tr></thead>
          <tbody>
            {!data && <TableSkeletonRows rows={7} cols={[{ w: '70%', lines: 2 }, { w: '50%' }, { w: '70%', lines: 2 }, { w: 72, pill: 72 }]} />}
            {data?.data.map((c, i) => (
              <tr key={c.id}>
                <td><div><Link to={`/products/${c.product_id}`} className="name">{c.product_name}</Link><div className="sub">{c.sku}</div></div></td>
                <td data-label="Counted"><Numbers count={c} /></td>
                <td data-label="By">
                  <div>
                    <div>{c.counted_by ?? 'Person not confirmed'}{c.device && ` on ${c.device}`}</div>
                    <div className="sub">{c.location_name} · {fmtDateTime(c.made_at)}</div>
                  </div>
                </td>
                <td data-label="Result">
                  <div className="record-status">
                    <StatusBadge tone={STATUS[c.status][1]}>{STATUS[c.status][0]}</StatusBadge>
                    {isOpen(c) && !data.data.slice(0, i).some((newer) => newer.product_id === c.product_id && newer.location_id === c.location_id && !isOpen(newer))
                      && <CountLink product={c.product_id} site={c.location_id} label={`${c.product_name} at ${c.location_name}`}>Count again</CountLink>}
                    {c.undo && <button type="button" className="btn btn-sm btn-secondary" aria-label={`Undo the count of ${c.product_name}, ${fmtDateTime(c.made_at)}`} onClick={() => setUndoing(c)}>Undo</button>}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data?.data.length === 0 && (
        <div className="list-empty">
          <div className="title">{filtered ? 'Nothing matches these filters' : 'No counts yet'}</div>
          {!filtered && <div>Every count is kept here, with what Invex expected.</div>}
        </div>
      )}
      <Pager page={page} total={data?.total ?? 0} size={PAGE} onPage={setPage} />
      {undoing?.undo && (
        <UndoDialog record={undoing.undo} what="count" onClose={() => setUndoing(null)} onDone={() => { setUndoing(null); reload(); }}>
          <p><b>{undoing.product_name}</b></p><Numbers count={undoing} />
        </UndoDialog>
      )}
    </>
  );
}

function Numbers({ count: { counted, expected, difference, reported, as_used, status } }: { count: CountRow }) {
  if (counted === null) return <div className="sub">Shown once it is counted again</div>;
  return (
    <div>
      <div><b>{counted}</b>{status !== 'matched' && <>, expected {expected}</>}</div>
      {!!reported && <div className="sub">{reported} more waited to be written off</div>}
      {as_used && difference! < 0 && (status === 'corrected' || status === 'approved') && <div className="sub">{-difference!} recorded as used</div>}
    </div>
  );
}
