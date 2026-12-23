import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiJson } from '@/lib/api';
import { transfersFile } from '@/lib/exports';
import { fmtDateTime } from '@/lib/format';
import { can, isShared } from '@/lib/session';
import { amountOf, isToDo, stateOf, TRANSFERS_EVENT, type Action, type Transfer } from '@/lib/transfers';
import { useLoad } from '@/lib/useLoad';
import ExportButtons from '@/components/ExportButtons';
import { ErrorText } from '@/components/Modal';
import Pager from '@/components/Pager';
import Select from '@/components/Select';
import { TableSkeletonRows } from '@/components/Skeleton';
import StatusBadge from '@/components/StatusBadge';

type Option = { id: number; name: string };
const TABS = {
  todo: ['To do', 'requested,in_transit,cancelling,short'],
  way: ['On the way', 'in_transit,cancelling,short'],
  done: ['Done', 'received,declined,cancelled,reversed'],
} as const;
type Tab = keyof typeof TABS;
const PAGE = 50;
const NO_PERIOD = { from: '', to: '' };
/** Everything that is still open fits: the server gives no more at a time. */
const ALL = 200;
const NEXT: Partial<Record<Action, string>> = {
  send: 'Send it, or decline', receive: 'Count what came', override: 'Count what came', confirm_back: 'Say when it is back', resolve: 'Say what became of the missing pieces',
};
const whatNext = (t: Transfer) => t.actions.map((a) => NEXT[a]).find(Boolean);

/** Stock that goes from one site to another: what somebody has to do, what is on the way, and what is done. */
export default function TransfersPage() {
  const [params, setParams] = useSearchParams();
  const asked = params.get('tab');
  const tab: Tab = asked === 'way' || asked === 'done' ? asked : 'todo';
  const [site, setSite] = useState('');
  const [period, setPeriod] = useState(NO_PERIOD);
  const sites = useLoad(() => (can('sites.all') ? apiJson<{ data: Option[] }>('/locations').then((r) => r.data) : Promise.resolve(null)), []);
  return (
    <>
      <header className="top-header">
        <div className="header-title"><h1>Transfers</h1><p>Stock that goes from one site to another</p></div>
        {can('transfers.move') && (
          <div className="header-actions">
            <Link to="/transfers/new" className="btn btn-secondary">Ask for stock</Link>
            <Link to="/scan/send" className="btn btn-primary">Send stock</Link>
          </div>
        )}
      </header>
      <section className="page-shell page-pad">
        <div className="transfer-filters">
          <div className="tab-bar" role="group" aria-label="Which transfers">
            {(Object.keys(TABS) as Tab[]).map((key) => (
              <button key={key} type="button" className={key === tab ? 'active' : ''} aria-pressed={key === tab} onClick={() => setParams(key === 'todo' ? {} : { tab: key }, { replace: true })}>{TABS[key][0]}</button>
            ))}
          </div>
          {sites.data && <Select ariaLabel="Site" value={site} onChange={setSite}
            options={[{ value: '', label: 'All sites' }, ...sites.data.map((s) => ({ value: String(s.id), label: s.name }))]} />}
        </div>
        {tab === 'done' && (
          <div className="record-filters">
            <label>From <input type="date" className="form-control" max={period.to || undefined} value={period.from} onChange={(e) => setPeriod({ ...period, from: e.target.value })} /></label>
            <label>To <input type="date" className="form-control" min={period.from || undefined} value={period.to} onChange={(e) => setPeriod({ ...period, to: e.target.value })} /></label>
            {(period.from || period.to) && <button type="button" className="btn btn-ghost" onClick={() => setPeriod(NO_PERIOD)}>Clear</button>}
          </div>
        )}
        <List key={`${tab} ${site} ${tab === 'done' ? Object.values(period) : ''}`} tab={tab} site={site} period={tab === 'done' ? period : NO_PERIOD} />
      </section>
    </>
  );
}

function List({ tab, site, period }: { tab: Tab; site: string; period: typeof NO_PERIOD }) {
  const [page, setPage] = useState(0);
  const size = tab === 'todo' ? ALL : PAGE;
  const { data, error, reload } = useLoad(() => apiJson<{ total: number; data: Transfer[] }>(
    `/transfers?${new URLSearchParams({ status: TABS[tab][1], page: String(page + 1), limit: String(size), ...(site && { location_id: site }), ...(period.from && { from: period.from }), ...(period.to && { to: period.to }) })}`), [page]);
  useEffect(() => { window.addEventListener(TRANSFERS_EVENT, reload); return () => window.removeEventListener(TRANSFERS_EVENT, reload); }, [reload]);
  if (error && !data) return <ErrorText message={error} onRetry={reload} />;
  const rows = data && (tab === 'todo' ? data.data.filter(isToDo) : data.data);
  const others = tab === 'todo' ? data?.data.filter((t) => t.status === 'requested' && !isToDo(t)) ?? [] : [];
  return (
    <>
      {!isShared() && <ExportButtons path={transfersFile({ status: TABS[tab][1], location_id: site, ...period })} name="transfers" empty={data?.total === 0}>{tab === 'done' ? 'From and To are the day it was sent, or asked for when nothing was sent.' : 'The number sent is left out until the other site has counted.'}</ExportButtons>}
      <ErrorText message={error} onRetry={reload} />
      {rows?.length === 0 ? (
        <div className="list-empty">
          <div className="title">{tab === 'todo' ? 'Nothing to do' : tab === 'way' ? 'Nothing is on the way' : period.from || period.to ? 'No finished transfers in this period' : 'No finished transfers yet'}</div>
          {tab === 'todo' && <div>What another site asks for or sends appears here.</div>}
        </div>
      ) : <Table rows={rows} />}
      {others.length > 0 && <><h2 className="list-heading">Waiting for the other site</h2><Table rows={others} /></>}
      {tab !== 'todo' && <Pager page={page} total={data?.total ?? 0} size={size} onPage={setPage} />}
    </>
  );
}

const Table = ({ rows }: { rows: Transfer[] | null }) => (
  <table className="list-table stack-table record-list transfer-list">
    <thead><tr><th>Items</th><th>From and to</th><th>Last step</th><th>Status</th></tr></thead>
    <tbody>
      {!rows && <TableSkeletonRows rows={5} cols={[{ w: '70%', lines: 2 }, { w: '60%' }, { w: '70%', lines: 2 }, { w: 72, pill: 72 }]} />}
      {rows?.map((t) => (
        <tr key={t.id}>
          <td>
            <Link to={`/transfers/${t.id}`} className="name">{t.items.slice(0, 3).map(amountOf).join(', ')}{t.items.length > 3 && ` and ${t.items.length - 3} more`}</Link>
            {t.note && <div className="sub">“{t.note}”</div>}
          </td>
          <td data-label="From and to">{t.from.name} → {t.to.name}</td>
          <td data-label="Last step"><LastStep t={t} /></td>
          <td data-label="Status">
            <div className="record-status">
              <StatusBadge tone={stateOf(t)[1]}>{stateOf(t)[0]}</StatusBadge>
              {!!t.on_the_way && <div className="sub">{t.on_the_way} {t.status === 'short' ? 'missing' : 'on the way'}</div>}
              {isToDo(t) && <div className="sub">{whatNext(t)}</div>}
            </div>
          </td>
        </tr>
      ))}
    </tbody>
  </table>
);

function LastStep({ t }: { t: Transfer }) {
  const [what, by, at] = t.received_at ? ['Received', t.received_by, t.received_at] : t.sent_at ? ['Sent', t.sent_by, t.sent_at] : ['Asked', t.requested_by, t.requested_at];
  return <div><div>{what} by {by ?? 'somebody not confirmed'}</div><div className="sub">{fmtDateTime(at)}</div></div>;
}
