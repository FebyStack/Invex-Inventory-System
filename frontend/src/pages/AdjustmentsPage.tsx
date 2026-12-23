import { useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { apiJson, newSubmitKey } from '@/lib/api';
import { useLoad } from '@/lib/useLoad';
import { getSync } from '@/lib/offline/sync';
import { can, canAtSite } from '@/lib/session';
import { ErrorText, Modal } from '@/components/Modal';
import { toast } from '@/components/Toast';
import Select from '@/components/Select';
import { Skeleton, SkeletonCards } from '@/components/Skeleton';
import { fmtDate, fmtDateTime } from '@/lib/format';
import { fieldError } from '@/lib/formErrors';

// Field names follow GET /api/adjustments, /api/locations/inventory-matrix and /api/reason-codes
// (same as frontend-legacy/js/adjustments.js).
type AdjType = 'INCREASE' | 'DECREASE' | 'TRANSFER';
type Adjustment = {
  id: number; adjustment_type: AdjType; quantity_change: number | null; adjustment_date: string | null;
  product_name: string | null; sku: string | null; location_name: string | null;
  reason_code: string | null; reason_description: string | null; adjusted_by: string | null;
};
// by_location: stock per site id.
type CatalogItem = { id: number; name: string; sku: string; track_expiry: boolean; by_location: Record<string, number> };
type Lot = { id: number; product_id: number; batch_no: string; expiry_date: string | null; quantity: number };
const NEW_LOT = 'new';
type Location = { id: number; name: string };
type ReasonCode = { id: number; code: string; description: string };

const MAX_OPTIONS = 50;

const initials = (name: string | null) => String(name || '?').trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
function fmtWhen(d: string | null) {
  if (!d) return '—';
  return fmtDateTime(d);
}

// Decrease and transfer need stock at the chosen site; increase can add stock anywhere.
const eligible = (catalog: CatalogItem[], type: AdjType, loc: string) =>
  type !== 'INCREASE' && loc ? catalog.filter((p) => Number(p.by_location[loc] || 0) > 0) : catalog;

function score(p: CatalogItem, q: string) {
  if (!q) return 1;
  const name = p.name.toLowerCase();
  const sku = p.sku.toLowerCase();
  if (name.startsWith(q)) return 100;
  if (name.split(/\s+/).some((w) => w.startsWith(q))) return 80;
  if (sku.startsWith(q)) return 70;
  if (name.includes(q)) return 50;
  if (sku.includes(q)) return 30;
  return 0;
}

function highlight(text: string, q: string): ReactNode {
  const i = q ? text.toLowerCase().indexOf(q) : -1;
  if (i < 0) return text;
  return <>{text.slice(0, i)}<mark>{text.slice(i, i + q.length)}</mark>{text.slice(i + q.length)}</>;
}

function summarize(rows: Adjustment[]) {
  const now = new Date();
  const month = rows.filter((a) => {
    const d = new Date(a.adjustment_date || '');
    return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
  }).length;
  const net = rows.reduce((sum, a) => sum + (a.adjustment_type === 'DECREASE' ? -1 : 1) * Number(a.quantity_change || 0), 0);
  const products = new Set(rows.map((a) => a.sku).filter(Boolean)).size;
  let largest: Adjustment | null = null;
  let size = 0;
  for (const a of rows) {
    const v = Math.abs(Number(a.quantity_change || 0));
    if (v > size) { size = v; largest = a; }
  }
  return { month, net, products, largest, size };
}

export default function AdjustmentsPage() {
  const [creating, setCreating] = useState(false);
  const list = useLoad(() => apiJson<{ data: Adjustment[] }>('/adjustments').then((r) => r.data || []), []);
  const lookups = useLoad(() => Promise.all([
    apiJson<{ data: CatalogItem[] }>('/locations/inventory-matrix'),
    apiJson<{ data: Location[] }>('/locations'),
  ]).then(([m, l]) => ({
    catalog: m.data || [],
    locations: l.data || [],
  })), []);

  const rows = list.data;
  const s = rows && summarize(rows);
  const largest = s?.largest;

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <div className="header-eyebrow"><span>Movement &middot; Corrections</span></div>
          <h1>Adjustments</h1>
          <p>Manual count corrections, transfers, and write-offs</p>
        </div>
        <div className="header-actions">
          {can('stock.move') && <button className="btn btn-accent" onClick={() => setCreating(true)} disabled={!lookups.data}>
            <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
            {can('stock.correct') ? 'New adjustment' : 'New transfer'}
          </button>}
        </div>
      </header>

      <section className="page-shell adjustments-page">
        <div className="adjustments-pad"><ErrorText message={(rows && list.error) || lookups.error} onRetry={() => { list.reload(); lookups.reload(); }} /></div>

        <div className="stats-strip cols-3 adjustments-stats">
          {!rows && list.loading ? <SkeletonCards count={3} minHeight={118} /> : (
            <>
              <div className="stat" data-tag="amber">
                <div className="stat-label">Adjustments this month</div>
                <div className="stat-value">{s ? s.month : '—'}</div>
                <div className="stat-hint">{rows ? `${rows.length} all time` : 'all time'}</div>
              </div>
              <div className="stat" data-tag="steel">
                <div className="stat-label">Net unit change</div>
                <div className={`stat-value${s && s.net > 0 ? ' success' : s && s.net < 0 ? ' danger' : ''}`}>{s ? `${s.net > 0 ? '+' : ''}${s.net}` : '—'}</div>
                <div className="stat-hint">{s ? `across ${s.products} products` : 'across products'}</div>
              </div>
              <div className="stat" data-tag="rose">
                <div className="stat-label">Largest adjustment</div>
                <div className="stat-value">{largest ? `${largest.adjustment_type === 'DECREASE' ? '-' : '+'}${s?.size}` : '—'}</div>
                <div className="stat-hint">
                  {!s ? 'single change' : largest
                    ? `${largest.product_name || ''} · ${(largest.reason_description || largest.reason_code || '').toLowerCase()}`.trim()
                    : 'no adjustments yet'}
                </div>
              </div>
            </>
          )}
        </div>

        <div className="section-head adjustments-section-head">
          <div>
            <div className="title">Recent adjustments</div>
            <div className="sub">Manual changes to stock levels — every adjustment is logged</div>
          </div>
        </div>

        <div className="bordered-list adjustments-list" id="adjustments-list">
          {!rows && list.loading && <div aria-hidden="true">{Array.from({length:5}).map((_,i)=><div key={i} className="row" style={{gridTemplateColumns:'60px 1fr 1fr 140px 120px'}}><Skeleton width={40} height={36} radius={8} /><div><Skeleton width="60%" height={12} style={{marginBottom:8}} /><Skeleton width="35%" height={10} /></div><Skeleton width="50%" height={12} /><Skeleton width="70%" height={12} /><Skeleton width="80%" height={12} /></div>)}</div>}
          {!rows && !list.loading && list.error && <ErrorText message={list.error} onRetry={list.reload} />}
          {rows?.length === 0 && (
            <div className="list-empty">
              <div className="title">No adjustments yet</div>
              {can('stock.correct') && <div>Select New adjustment to record the first one.</div>}
            </div>
          )}
          {rows?.map((a) => {
            const sign = a.adjustment_type === 'DECREASE' ? '-' : a.adjustment_type === 'TRANSFER' ? '' : '+';
            const color = a.adjustment_type === 'INCREASE' ? 'var(--success)' : a.adjustment_type === 'DECREASE' ? 'var(--danger)' : 'var(--warning)';
            return (
              <div key={a.id} className="row adj-row" style={{ gridTemplateColumns: '120px 1fr 80px 1fr 140px 110px' }}>
                <div className="mono" style={{ color: 'var(--fg-4)', fontSize: 12 }}>{fmtWhen(a.adjustment_date)}</div>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--fg-1)' }}>{a.product_name || 'Unknown'}</div>
                  <div className="sub">{a.sku || ''}</div>
                </div>
                <div className="mono" style={{ color, fontWeight: 500, fontSize: 14 }}>{sign}{a.quantity_change ?? 0}</div>
                <div style={{ color: 'var(--fg-2)', fontSize: 12 }}>{a.reason_description || a.reason_code || '—'}</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div className="avatar-circle sm">{initials(a.adjusted_by)}</div>
                  <span style={{ color: 'var(--fg-3)', fontSize: 12 }}>{a.adjusted_by || 'System'}</span>
                </div>
                <div className="adj-site" title={a.location_name || undefined}>{a.location_name || '—'}</div>
              </div>
            );
          })}
        </div>

        {/* Inside the section so the adjustments-page scoped combobox styles apply. */}
        {creating && lookups.data && (
          <AdjustmentDialog
            {...lookups.data}
            onClose={() => { setCreating(false); list.reload(); lookups.reload(); }}
            onSaved={() => { setCreating(false); list.reload(); lookups.reload(); }}
          />
        )}
      </section>
    </>
  );
}

function AdjustmentDialog({ catalog, locations, onClose, onSaved }: {
  catalog: CatalogItem[]; locations: Location[]; onClose: () => void; onSaved: () => void;
}) {
  const [productId, setProductId] = useState('');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const corrects = can('stock.correct'); // others only send stock from their own site to another one
  const mySites = locations.filter((l) => canAtSite(l.id));
  // The only site, or the one this device works for.
  const [location, setLocation] = useState(() => String((mySites.length === 1 ? mySites[0] : mySites.find((l) => l.id === getSync().siteId))?.id ?? ''));
  const [type, setType] = useState<AdjType>(corrects ? 'INCREASE' : 'TRANSFER');
  const [toLocation, setToLocation] = useState('');
  const [quantity, setQuantity] = useState('');
  const [reasonId, setReasonId] = useState('');
  const [notes, setNotes] = useState('');
  const [picked, setPicked] = useState(''); // the lot that added pieces go to, or that pieces are taken from
  const [expiry, setExpiry] = useState('');
  const [lotNo, setLotNo] = useState('');
  const [error, setError] = useState('');
  const [submitKey] = useState(newSubmitKey);
  const [saving, setSaving] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // The server returns the codes allowed for this type (plus those allowing both).
  const reasons = useLoad(() => apiJson<{ data: ReasonCode[] }>(`/reason-codes?type=${type}`).then((r) => r.data || []), [type]);

  const isTransfer = type === 'TRANSFER';
  const pool = eligible(catalog, type, location);
  const q = query.trim().toLowerCase();
  const shown = pool
    .map((p) => ({ p, s: score(p, q) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.p.name.localeCompare(b.p.name))
    .slice(0, MAX_OPTIONS)
    .map((x) => x.p);
  const product = catalog.find((p) => String(p.id) === productId);

  // Pieces of a product that tracks lots are in a lot. Added ones go to one that is there (with pieces first) or to a new one;
  // the others are taken from one that has pieces.
  const adds = type === 'INCREASE';
  const needsLot = !isTransfer && !!product?.track_expiry && !!location;
  const lots = useLoad(() => (needsLot ? apiJson<{ data: Lot[] }>(`/batches?location_id=${location}`).then((r) => r.data || []) : Promise.resolve([])), [needsLot, location]);
  const here = (needsLot && lots.data || []).filter((l) => String(l.product_id) === productId && (adds || l.quantity > 0))
    .sort((a, b) => Number(b.quantity > 0) - Number(a.quantity > 0) || (a.expiry_date ?? '9').localeCompare(b.expiry_date ?? '9'));
  const lot = (adds && picked === NEW_LOT) || here.some((l) => String(l.id) === picked) ? picked : !adds && here.length === 1 ? String(here[0].id) : '';

  // Says what the picker is filtered by, so a missing product is never a mystery.
  const locName = locations.find((l) => String(l.id) === location)?.name || '';
  const hint = type === 'INCREASE' ? null
    : !location ? { warn: true, text: 'Pick a site below to see its products.' }
    : { warn: false, text: `Showing products in stock at ${locName}.` };

  const reason = reasons.data?.find((r) => String(r.id) === reasonId);
  const needsNotes = !!reason && `${reason.code} — ${reason.description}`.includes('OTHER');

  function pick(p: CatalogItem) {
    setProductId(String(p.id));
    setQuery(`${p.name} (${p.sku})`);
    setOpen(false);
  }
  function openList() { setOpen(true); setActive(0); }
  // After the type or site changes, keep the picked product only if it is still eligible.
  function recheckProduct(nextType: AdjType, nextLoc: string) {
    if (!product) return;
    if (eligible(catalog, nextType, nextLoc).includes(product)) {
      setQuery(`${product.name} (${product.sku})`);
    } else {
      setProductId(''); setQuery(''); setOpen(false);
    }
  }

  function changeType(next: AdjType) {
    setType(next);
    setReasonId('');
    recheckProduct(next, location);
  }
  function changeLocation(next: string) {
    setLocation(next);
    if (toLocation === next) setToLocation(''); // source and destination must differ
    recheckProduct(type, next);
  }

  function onSearchKey(e: KeyboardEvent<HTMLInputElement>) {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); openList(); }
      return;
    }
    if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); return; } // close the list, not the dialog
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = e.key === 'ArrowDown' ? Math.min(active + 1, shown.length - 1) : Math.max(active - 1, 0);
      setActive(next);
      panelRef.current?.children[next]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && shown[active]) {
      e.preventDefault();
      pick(shown[active]);
    } else if (e.key === 'Escape') {
      e.stopPropagation(); // close the list, not the dialog
      setOpen(false);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!productId) return fieldError('product_search', 'Pick a product from the search list.');
    setSaving(true); setError('');
    try {
      await apiJson(corrects ? '/adjustments' : '/transfers', {
        method: 'POST',
        headers: { 'Idempotency-Key': submitKey },
        body: JSON.stringify(!corrects ? {
          product_id: Number(productId), from_location_id: Number(location), to_location_id: Number(toLocation), quantity: Number(quantity),
        } : {
          product_id: Number(productId),
          location_id: Number(location),
          to_location_id: isTransfer ? Number(toLocation) : null,
          adjustment_type: type,
          quantity_change: Number(quantity),
          reason_code_id: Number(reasonId),
          notes: needsNotes ? notes : null,
          ...(needsLot && (lot === NEW_LOT ? { lot: lotNo, expiry_date: expiry } : { batch_id: Number(lot) })),
        }),
      });
      toast(corrects ? 'Adjustment recorded' : 'Transfer recorded. It is in Records.');
      onSaved();
    } catch (err: any) { setError(err.message || 'Could not save the adjustment. Try again.'); setSaving(false); lots.reload(); }
  }

  return (
    <Modal scope="adjustments-page" title={corrects ? 'New adjustment' : 'New transfer'} onClose={onClose}>
      <form onSubmit={submit}>
        <div className="modal-body">
          <ErrorText message={error || reasons.error} />
          <div className="form-group">
            <label htmlFor="product_search">Product</label>
            <div className="combobox" id="product-combobox">
              <input
                ref={searchRef} type="text" id="product_search" className="form-control" required
                placeholder="Search by name or code…" autoComplete="off" spellCheck={false}
                role="combobox" aria-expanded={open} aria-controls="product-suggestions" aria-autocomplete="list"
                value={query}
                onChange={(e) => { setQuery(e.target.value); setProductId(''); openList(); }}
                onFocus={openList} onBlur={() => setOpen(false)} onKeyDown={onSearchKey}
              />
              {open && (
                // preventDefault keeps focus in the input, so picking an option doesn't blur-close the list first.
                <div className="combobox-panel" id="product-suggestions" role="listbox" ref={panelRef} onMouseDown={(e) => e.preventDefault()}>
                  {shown.length === 0 ? (
                    <div className="combobox-empty">{pool.length === 0 ? 'No products in stock at this site.' : 'No matches.'}</div>
                  ) : shown.map((p, i) => {
                    const top = i === 0 && q.length > 0;
                    return (
                      <div key={p.id} role="option" aria-selected={i === active}
                        className={`combobox-option${i === active ? ' active' : ''}${top ? ' recommended' : ''}`}
                        onMouseDown={() => pick(p)}>
                        <div className="opt-main">
                          <span className="opt-name">{top && <span className="opt-tag">Top match</span>}{highlight(p.name, q)}</span>
                          <span className="opt-sku">
                            {highlight(p.sku, q)}{' '}
                            {location && <span className="opt-tag" style={{ background: 'var(--bg-3)', color: 'var(--fg-2)' }}>{Number(p.by_location[location] || 0)} on hand</span>}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              {open && hint && <div className={`combobox-hint${hint.warn ? ' warn' : ''}`}>{hint.text}</div>}
            </div>
          </div>

          <div className="form-row">
            <div className="form-group">
              <label htmlFor="location_id">{isTransfer ? 'From site' : 'Site'}</label>
              <Select id="location_id" required value={location} onChange={(v) => changeLocation(v)}
                placeholder="Choose a site" options={mySites.map((l) => ({ value: String(l.id), label: l.name }))} />
            </div>
            {corrects && <div className="form-group">
              <label htmlFor="adjustment_type">Type</label>
              <Select id="adjustment_type" required value={type} onChange={(v) => changeType(v as AdjType)}
                options={[{ value: 'INCREASE', label: 'Increase (+)' }, { value: 'DECREASE', label: 'Decrease (−)' }, { value: 'TRANSFER', label: 'Transfer (↔)' }]} />
            </div>}
          </div>

          {isTransfer && (
            <div className="form-group" id="to-location-group">
              <label htmlFor="to_location_id">To site</label>
              <Select id="to_location_id" required value={toLocation} onChange={setToLocation}
                placeholder="Choose a site" options={locations.filter((l) => String(l.id) !== location).map((l) => ({ value: String(l.id), label: l.name }))} />
            </div>
          )}

          {needsLot && (
            <>
              <ErrorText message={lots.error} onRetry={lots.reload} />
              <div className="form-group">
                <label htmlFor="lot_id">Lot</label>
                <Select id="lot_id" required value={lot} onChange={setPicked} placeholder={lots.loading ? 'Loading…' : adds ? 'Choose the lot these pieces go to' : 'Choose the lot these pieces come from'}
                  options={[...here.map((l) => ({ value: String(l.id), label: `${l.batch_no}, ${l.expiry_date ? `expires ${fmtDate(l.expiry_date)}` : 'no date'}, ${l.quantity} here` })), ...(adds ? [{ value: NEW_LOT, label: 'A new lot' }] : [])]} />
              </div>
              {lot === NEW_LOT && (
                <div className="form-row">
                  <div className="form-group">
                    <label htmlFor="lot_expiry">Expiry date</label>
                    <input type="date" id="lot_expiry" className="form-control" required min="2000-01-01" max="2099-12-31" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
                  </div>
                  <div className="form-group">
                    <label htmlFor="lot_no">Lot number (optional)</label>
                    <input type="text" id="lot_no" className="form-control" maxLength={50} autoComplete="off" value={lotNo} onChange={(e) => setLotNo(e.target.value)} />
                  </div>
                </div>
              )}
            </>
          )}

          <div className="form-row">
            <div className="form-group">
              <label htmlFor="quantity_change">Quantity</label>
              <input type="number" id="quantity_change" className="form-control" min={1} required placeholder="10" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
            </div>
            {corrects && <div className="form-group">
              <label htmlFor="reason_code_id">Reason</label>
              <Select id="reason_code_id" required value={reasonId} onChange={setReasonId}
                options={[{ value: '', label: 'Select a reason…' }, ...(reasons.data || []).map((r) => ({ value: String(r.id), label: `${r.code} — ${r.description}` }))]} />
            </div>}
          </div>

          {needsNotes && (
            <div className="form-group" id="notes-group">
              <label htmlFor="notes">Notes</label>
              <textarea id="notes" className="form-control" rows={2} placeholder="Describe the reason..." required autoFocus value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : corrects ? 'Save adjustment' : 'Save transfer'}</button>
        </div>
      </form>
    </Modal>
  );
}
