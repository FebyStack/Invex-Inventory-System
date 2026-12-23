import { Fragment, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiJson, newSubmitKey } from '@/lib/api';
import { downloadFile } from '@/lib/download';
import { fmtDay, fullName } from '@/lib/format';
import type { Site } from '@/lib/offline/db';
import { toCount, today, type OpenOrder, type RestockRow } from '@/lib/offline/stock';
import { syncNow, useSync } from '@/lib/offline/sync';
import { useStock } from '@/lib/offline/useStock';
import { useOnline } from '@/lib/online';
import { RESTOCK_EVENT, useRestock } from '@/lib/restock';
import { can, isShared } from '@/lib/session';
import { useLoad } from '@/lib/useLoad';
import { ConfirmDialog, ErrorText, Modal } from '@/components/Modal';
import Notifications from '@/components/Notifications';
import ProductPhoto from '@/components/ProductPhoto';
import Select from '@/components/Select';
import { Skeleton } from '@/components/Skeleton';
import StatusBadge, { type Tone } from '@/components/StatusBadge';
import CountFirst from '@/components/stock/CountFirst';
import { AsOf } from '@/components/stock/SiteStock';
import { toast } from '@/components/Toast';

const STATE: Record<RestockRow['state'], [string, Tone]> = { late: ['Late', 'danger'], to_order: ['To order', 'warn'], ordered: ['Ordered', 'ok'] };
/** Everything that shows the list or keeps it: the badge, this page, and the device for when the connection drops. */
const changed = () => { window.dispatchEvent(new Event(RESTOCK_EVENT)); void syncNow(); };

/** What is low, how much to order, and what is on its way. Works from the device without a connection. */
export default function RestockPage() {
  const online = useOnline();
  const shared = isShared();
  const { snapshot, error: syncError } = useSync();
  const stock = useStock();
  const { rows, orders, fromDevice, error, reload } = useRestock();
  const allSites = can('sites.all');
  const [site, setSite] = useState('');
  const sites = useLoad(() => (allSites && online ? apiJson<{ data: Site[] }>('/locations').then((r) => r.data) : Promise.resolve(null)), [online]);
  const [ordering, setOrdering] = useState<RestockRow | null>(null);
  const [closing, setClosing] = useState<OpenOrder | null>(null);
  const [printing, setPrinting] = useState(false);
  const [pdfError, setPdfError] = useState('');
  // The button that was pressed goes when the new list comes, so the keyboard goes on from its row.
  const lastRow = useRef<HTMLTableRowElement>(null);
  useEffect(() => {
    if (document.activeElement !== document.body || !lastRow.current) return;
    lastRow.current.focus({ preventScroll: true });
    lastRow.current = null;
  }, [rows]);

  // From Today: "Order it" opens the question for that product at the site of this device.
  const [params, setParams] = useSearchParams();
  const asked = Number(params.get('order'));
  useEffect(() => {
    if (!asked || !rows || !online) return;
    setOrdering(rows.find((r) => r.product.id === asked && r.location_id === snapshot?.site.id && r.state !== 'ordered') ?? null);
    setParams({}, { replace: true });
  }, [asked, rows, online, snapshot, setParams]);

  const at = fromDevice ? '' : site; // the device keeps one site
  const shown = rows?.filter((r) => !at || r.location_id === Number(at));
  const otherOrders = orders.filter((o) => (!at || o.location_id === Number(at)) && !rows?.some((r) => r.order_id === o.id));
  const uncounted = fromDevice && stock ? toCount(stock) : [];
  const actions = can('restock.order') && !shared;
  const severalSites = !fromDevice && allSites && !at;

  const closeButton = (o: OpenOrder) => (
    <button type="button" className="btn btn-ghost" disabled={!online} aria-label={`${o.received ? 'The rest will not come' : 'Cancel the order'}: ${fullName(o.product)}${severalSites ? ` at ${o.location_name}` : ''}`}
      onClick={() => setClosing(o)}>{o.received ? 'The rest will not come' : 'Cancel order'}</button>
  );

  async function print() {
    setPrinting(true); setPdfError('');
    try { await downloadFile(`/restock.pdf${at && `?location_id=${at}`}`, 'restock.pdf'); } catch (e: any) { setPdfError(e.message); }
    setPrinting(false);
  }

  return (
    <>
      <header className="top-header">
        <div className="header-title"><h1>Restock</h1><p>{fromDevice ? <>{snapshot && `${snapshot.site.name}. `}<AsOf /></> : 'What is low, and how much to order'}</p></div>
        {!shared && <div className="header-actions"><button type="button" className="btn btn-secondary" disabled={!online || printing} onClick={print}>{printing ? 'Making the PDF…' : 'PDF'}</button></div>}
      </header>
      <section className="page-shell page-pad restock-page">
        {!online && !shared && <p className="offline-note" role="status">{snapshot && 'This is the list on this device. '}{actions ? 'Marking as ordered, the PDF and suggestions need' : 'The PDF needs'} the internet.</p>}
        <ErrorText message={pdfError} />
        <ErrorText message={error} onRetry={reload} />
        {can('restock.alerts') && !shared && <section className="notification-card"><h2>Notifications</h2><Notifications /></section>}
        {!fromDevice && sites.data && sites.data.length > 1 && (
          <div className="site-picker form-group">
            <label htmlFor="restock-site">Site</label>
            <Select id="restock-site" value={site} onChange={setSite} options={[{ value: '', label: 'All sites' }, ...sites.data.map((s) => ({ value: String(s.id), label: s.name }))]} />
          </div>
        )}
        {!!uncounted.length && <p className="field-hint">Count first: {uncounted.map((p, i) => <Fragment key={p.id}>{i > 0 && ', '}{can('stock.count') ? <Link to={`/scan/count/${p.id}`} className="link">{fullName(p)}</Link> : fullName(p)}</Fragment>)}. What is low after that comes on this list.</p>}
        {!shown ? (
          fromDevice && !online ? <p className="list-empty">This device has no stock list yet. Connect to the internet once{allSites && ' and choose a site on the Stock page'} to get it.</p>
            : fromDevice && !error && syncError ? <ErrorText message={syncError} onRetry={() => { void syncNow(); }} />
            : !error && <div role="status"><span className="sr-only">Loading the list…</span>{[0, 1, 2].map((i) => <Skeleton key={i} height={72} radius={8} style={{ marginBottom: 12 }} />)}</div>
        ) : !shown.length ? (
          <div className="list-empty">
            <div className="title">Nothing to order</div>
            <div>A product comes here when it is down to its "Low" level.{can('products.edit') && <> You set the levels on the product. <Link to="/products">Go to Products</Link></>}</div>
          </div>
        ) : (
          <table className="list-table stack-table">
            <thead><tr><th>Product</th><th className="num">On hand</th><th className="num">Low / fill up to</th><th className="num">To order</th><th>State</th>{actions && <th><span className="sr-only">Actions</span></th>}</tr></thead>
            <tbody>
              {shown.map((r) => {
                const name = fullName(r.product);
                const which = severalSites ? `${name} at ${r.location_name}` : name;
                return (
                  <tr key={`${r.location_id} ${r.product.id}`} tabIndex={-1}>
                    <td><div className="with-photo"><ProductPhoto product={r.product} /><div>
                      <Link to={`/products/${r.product.id}`} className="name">{name}</Link>
                      <div className="sub">{[r.product.sku, severalSites && r.location_name].filter(Boolean).join(' · ')}</div>
                    </div></div></td>
                    <td data-label="On hand" className="num"><div>{r.on_hand === null ? <CountFirst id={r.product.id} /> : <>{r.on_hand}{r.product.unit_of_measure && <span className="unit"> {r.product.unit_of_measure}</span>}</>}{!!r.expired && <div className="sub">{r.expired} expired</div>}</div></td>
                    <td data-label="Low / fill up to" className="num">{r.low_level} / {r.fill_level}</td>
                    <td data-label="To order" className="num"><div><b>{r.amount ?? '—'}</b>{r.on_order > 0 && <div className="sub">{r.on_order} on the way</div>}</div></td>
                    <td data-label="State"><div className="restock-state">
                      <StatusBadge tone={STATE[r.state][1]}>{STATE[r.state][0]}</StatusBadge>
                      {r.expected_date && <div className="sub">Expected {fmtDay(r.expected_date)}{r.state === 'late' && ', not here yet'}{r.ordered_by && `. Ordered by ${r.ordered_by}`}</div>}
                      {!!r.received && <div className="sub">{r.received} of {r.ordered} arrived</div>}
                      {r.transfers.map((t) => <div className="sub" key={t.id}>{online ? <Link to={`/transfers/${t.id}`} className="link">On its way from {t.from.name}</Link> : `On its way from ${t.from.name}`}</div>)}
                    </div></td>
                    {actions && (
                      <td className="restock-actions" onClick={(e) => { lastRow.current = e.currentTarget.closest('tr'); }}>
                        {r.order_id !== null && closeButton({ ...r, id: r.order_id, quantity: r.ordered!, received: r.received!, expected_date: r.expected_date! })}
                        {r.state !== 'ordered' && <button type="button" className="btn btn-primary" disabled={!online} aria-label={`Mark ${which} as ordered`} onClick={() => setOrdering(r)}>Mark as ordered</button>}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {otherOrders.length > 0 && (
          <section className="suggestions">
            <h2>{shown?.length ? 'Also on the way' : 'On the way'}</h2>
            <ul>
              {otherOrders.map((o) => (
                <li key={o.id}>
                  <div>
                    <Link to={`/products/${o.product.id}`} className="name">{fullName(o.product)}</Link>
                    <div>{o.received ? `${o.received} of ${o.quantity} arrived` : `${o.quantity} ordered`}</div>
                    <div className="sub">{severalSites && `${o.location_name} · `}Expected {fmtDay(o.expected_date)}{o.expected_date < today() && ', not here yet'}</div>
                  </div>
                  {actions && closeButton(o)}
                </li>
              ))}
            </ul>
          </section>
        )}
        {can('products.edit') && !shared && online && <Suggestions site={at} severalSites={severalSites} />}
      </section>
      {ordering && <OrderedDialog row={ordering} onClose={() => setOrdering(null)} />}
      {closing && (
        <ConfirmDialog title={closing.received ? 'Will the rest not come?' : 'Cancel this order?'} confirmLabel={closing.received ? 'Yes, close the order' : 'Yes, cancel the order'} closeLabel="Keep the order" danger onClose={() => setClosing(null)}
          text={<>{fullName(closing.product)} for {closing.location_name}, expected {fmtDay(closing.expected_date)}. {closing.received > 0 && `${closing.received} of ${closing.quantity} arrived; the other ${closing.quantity - closing.received} are not waited for any more. `}This changes the list in Invex only: tell the supplier yourself.</>}
          onConfirm={async () => {
            try { await apiJson(`/restock/orders/${closing.id}/cancel`, { method: 'POST', headers: { 'Idempotency-Key': newSubmitKey() } }); } finally { changed(); }
            toast(closing.received ? 'Order closed. The rest is not waited for any more.' : 'Order cancelled.');
          }} />
      )}
    </>
  );
}

function OrderedDialog({ row, onClose }: { row: RestockRow; onClose: () => void }) {
  const [quantity, setQuantity] = useState(String(row.amount || ''));
  const [date, setDate] = useState('');
  const [submitKey] = useState(newSubmitKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      await apiJson('/restock/ordered', {
        method: 'POST', headers: { 'Idempotency-Key': submitKey },
        body: JSON.stringify({ product_id: row.product.id, location_id: row.location_id, quantity: Number(quantity), expected_date: date }),
      });
      toast(`${fullName(row.product)} marked as ordered`);
      changed();
      onClose();
    } catch (err: any) {
      setError(err.message); setBusy(false);
      if (err.status === 409) changed(); // somebody was first: the list behind this shows it
    }
  }
  return (
    <Modal title="Mark as ordered" onClose={onClose} width={440}>
      <form onSubmit={submit}>
        <div className="modal-body">
          <ErrorText message={error} />
          <p style={{ marginBottom: 12 }}><b>{fullName(row.product)}</b> for {row.location_name}. The item stays quiet until the day you expect it.
            What has not come 14 days after that day is not waited for any more.
            {row.state === 'late' && ` The order expected on ${fmtDay(row.expected_date)} stays open too: cancel it if it will not come.`}</p>
          <div className="form-group">
            <label htmlFor="order-quantity">How many{row.product.unit_of_measure && ` (${row.product.unit_of_measure})`}</label>
            <input id="order-quantity" autoFocus type="number" inputMode="numeric" className="form-control" required min={1} step={1} value={quantity} onChange={(e) => setQuantity(e.target.value)} />
          </div>
          <div className="form-group">
            <label htmlFor="order-date">Expected date</label>
            <input id="order-date" type="date" className="form-control" required min={today()} value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Mark as ordered'}</button>
        </div>
      </form>
    </Modal>
  );
}

type Suggestion = Pick<RestockRow, 'product' | 'location_id' | 'location_name' | 'low_level' | 'fill_level'> & { suggested_low: number; suggested_fill: number; used: number };
/** In use at that site for less than two weeks: the suggestion comes on `ready_on`. */
type Early = Pick<RestockRow, 'product' | 'location_id' | 'location_name'> & { ready_on: string };

/** Levels that fit what was really used. Nothing changes until someone accepts one. */
function Suggestions({ site, severalSites }: { site: string; severalSites: boolean }) {
  const { data, setData, error, reload } = useLoad(() => apiJson<{ days: number; data: Suggestion[]; waiting: Early[] }>(`/restock/suggestions${site && `?location_id=${site}`}`), [site]);
  const [busy, setBusy] = useState<Suggestion | null>(null);
  const [failed, setFailed] = useState('');
  async function accept(s: Suggestion) {
    setBusy(s); setFailed('');
    try {
      await apiJson('/restock/levels', {
        method: 'POST', headers: { 'Idempotency-Key': newSubmitKey() },
        body: JSON.stringify({ product_id: s.product.id, location_id: s.location_id, low_level: s.suggested_low, fill_level: s.suggested_fill }),
      });
      toast(`New levels for ${fullName(s.product)} saved`);
      setData((d) => d && { ...d, data: d.data.filter((x) => x !== s) });
      changed();
    } catch (e: any) { setFailed(e.message); }
    setBusy(null);
  }
  return (
    <section className="suggestions">
      <h2>Suggested from the last {data?.days ?? 28} days</h2>
      <p className="field-hint">Low is enough for a week of use, "Fill up to" for three weeks.</p>
      <ErrorText message={error} onRetry={reload} />
      <ErrorText message={failed} />
      {!data && !error && <Skeleton height={72} radius={8} />}
      {data?.data.length === 0 && <p>No suggestions now. They come when a product is in use at a site for two weeks and the use does not fit the levels.</p>}
      <ul>
        {data?.data.map((s) => (
          <li key={`${s.location_id} ${s.product.id}`}>
            <div>
              <Link to={`/products/${s.product.id}`} className="name">{fullName(s.product)}</Link>
              <div>Low {s.low_level} → <b>{s.suggested_low}</b>, fill up to {s.fill_level} → <b>{s.suggested_fill}</b></div>
              <div className="sub">{severalSites && `${s.location_name} · `}{s.used} used</div>
            </div>
            <button type="button" className="btn btn-secondary" disabled={!!busy} aria-label={`Accept the levels for ${fullName(s.product)} at ${s.location_name}`} onClick={() => accept(s)}>{busy === s ? 'Saving…' : 'Accept'}</button>
          </li>
        ))}
      </ul>
      {!!data?.waiting.length && (
        <details>
          <summary>Too new for a suggestion ({data.waiting.length})</summary>
          <ul>
            {data.waiting.map((w) => (
              <li key={`${w.location_id} ${w.product.id}`}>
                <div>
                  <Link to={`/products/${w.product.id}`} className="name">{fullName(w.product)}</Link>
                  <div>The suggestion comes on {fmtDay(w.ready_on)}, after two weeks of use.</div>
                  {severalSites && <div className="sub">{w.location_name}</div>}
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
