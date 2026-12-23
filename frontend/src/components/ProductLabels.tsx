import { useState, type FormEvent } from 'react';
import { apiJson, newSubmitKey } from '@/lib/api';
import { labelsPdf, PER_PDF } from '@/lib/download';
import { fmtDate, fmtDay } from '@/lib/format';
import type { StockLabel } from '@/lib/offline/db';
import { today } from '@/lib/offline/stock';
import { syncNow } from '@/lib/offline/sync';
import { useOnline } from '@/lib/online';
import { useLoad } from '@/lib/useLoad';
import { ConfirmDialog, ErrorText, Modal } from '@/components/Modal';
import Select from '@/components/Select';
import { Skeleton } from '@/components/Skeleton';
import StatusBadge, { type Tone } from '@/components/StatusBadge';
import { toast } from '@/components/Toast';
import type { ProductDetails } from '@/pages/ProductPage';

/** GET /api/labels */
type Label = StockLabel & { id: number; location_name: string | null; going_to: string | null };
type Product = Pick<ProductDetails, 'id' | 'track_expiry' | 'barcodes'> & Partial<Pick<ProductDetails, 'levels'>>;
/** GET /api/batches */
type Lot = { id: number; product_id: number; batch_no: string; quantity: number; expiry_date: string | null };

const SHOWN = 10;
const STATE: Record<Label['status'], [string, Tone]> = { printed: ['Not received yet', 'neutral'], in_stock: ['In stock', 'ok'], in_transit: ['On its way', 'neutral'], empty: ['Empty', 'neutral'], void: ['Cancelled', 'neutral'] };

/** The QR labels for the boxes of one product: print them, see where each box is, and cancel one. */
export default function ProductLabels({ product }: { product: Product }) {
  const online = useOnline();
  const { data, error, reload } = useLoad(() => apiJson<{ data: Label[] }>(`/labels?product_id=${product.id}`).then((r) => r.data), [product.id, online]);
  const [printing, setPrinting] = useState(false);
  const [voiding, setVoiding] = useState<Label | null>(null);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pdfError, setPdfError] = useState('');
  const changed = () => { reload(); void syncNow(); }; // this device knows them too, for scanning without a connection
  const unused = data?.filter((l) => l.status === 'printed').slice(0, PER_PDF) ?? [];

  async function printAgain(labels: Label[]) {
    setBusy(true); setPdfError('');
    try { await labelsPdf(labels.map((l) => l.id)); } catch (e: any) { setPdfError(e.message); }
    setBusy(false);
  }
  return (
    <section className="product-labels">
      <h2>Labels</h2>
      <p className="field-hint">A sticker with a QR code for one box. A scan of it fills in the lot, the expiry date and the pieces, and Invex knows what is left in that box.</p>
      <div className="label-actions">
        <button type="button" className="btn btn-secondary" disabled={!online} onClick={() => setPrinting(true)}>Print labels</button>
        {unused.length > 0 && <button type="button" className="btn btn-ghost" disabled={!online || busy} onClick={() => printAgain(unused)}>{busy ? 'Making the PDF…' : `Print again: ${unused.length} not received yet`}</button>}
      </div>
      {!online && <p className="field-hint" role="status">Labels need the internet. Scanning them does not.</p>}
      <ErrorText message={pdfError} />
      {online && <ErrorText message={error} onRetry={reload} />}
      {!data && !error && <Skeleton height={48} radius={8} />}
      {data?.length === 0 && <p>None yet.</p>}
      <ul className="label-list">
        {data?.slice(0, all ? undefined : SHOWN).map((l) => (
          <li key={l.id}>
            <div>
              <span className="mono">{l.code}</span>
              <div className="sub">{[l.status !== 'printed' && l.status !== 'void' ? `${l.pieces_left} of ${l.pieces} left` : `${l.pieces} pieces`, l.going_to ? `${l.location_name} → ${l.going_to}` : l.location_name, l.lot && `lot ${l.lot}`, l.expiry && `expires ${fmtDay(l.expiry)}`].filter(Boolean).join(' · ')}</div>
            </div>
            <StatusBadge tone={STATE[l.status][1]}>{STATE[l.status][0]}</StatusBadge>
            {l.status === 'in_stock' && <button type="button" className="btn btn-ghost" disabled={!online || busy} aria-label={`Print label ${l.code} again`} onClick={() => printAgain([l])}>Print</button>}
            {(l.status === 'printed' || l.status === 'in_stock') && <button type="button" className="btn btn-ghost" disabled={!online} aria-label={`Void label ${l.code}`} onClick={() => setVoiding(l)}>Void</button>}
          </li>
        ))}
      </ul>
      {!all && !!data && data.length > SHOWN && <button type="button" className="btn btn-ghost" onClick={() => setAll(true)}>Show all {data.length}</button>}
      {printing && <PrintDialog product={product} onMade={changed} onClose={() => setPrinting(false)} />}
      {voiding && (
        <ConfirmDialog title="Void this label?" confirmLabel="Void label" danger onClose={() => setVoiding(null)}
          text={<>Invex will not accept <span className="mono">{voiding.code}</span> any more. {voiding.status === 'in_stock' ? `The ${voiding.pieces_left} pieces stay in stock.` : 'Throw the sticker away.'} This cannot be undone.</>}
          onConfirm={async () => {
            try { await apiJson(`/labels/${voiding.id}/void`, { method: 'POST', headers: { 'Idempotency-Key': newSubmitKey() } }); } finally { changed(); }
            toast('Label cancelled');
          }} />
      )}
    </section>
  );
}

function PrintDialog({ product, onMade, onClose }: { product: Product; onMade: () => void; onClose: () => void }) {
  const [f, setF] = useState({ count: '1', pieces: String(product.barcodes.find((b) => b.pack_size)?.pack_size ?? ''), lot: '', expiry: '', here: '', site: product.levels?.length === 1 ? String(product.levels[0].location_id) : '', batch: '' });
  const [sent, setSent] = useState({ body: '', key: '' });
  const [made, setMade] = useState<number[] | null>(null); // the labels exist; only their PDF is missing
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lots = useLoad(() => (f.site ? apiJson<{ data: Lot[] }>(`/batches?location_id=${f.site}`).then((r) => ({ site: f.site, list: r.data.filter((l) => l.product_id === product.id && l.quantity > 0) })) : Promise.resolve(null)), [f.site]);
  const there = lots.data?.site === f.site ? lots.data.list : null; // the lots of this product at the chosen site
  const field = (key: keyof typeof f) => ({ id: `label-${key}`, className: 'form-control', value: f[key], onChange: (e: { target: { value: string } }) => setF({ ...f, [key]: e.target.value }) });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    let ids = made;
    try {
      if (!ids) {
        const body = JSON.stringify({ product_id: product.id, count: Number(f.count), pieces: Number(f.pieces),
          ...(f.here ? { in_stock: { location_id: Number(f.site), batch_id: Number(f.batch) || null } } : { lot: f.lot.trim() || null, expiry: f.expiry || null }) });
        const key = sent.body === body ? sent.key : newSubmitKey(); // the same again after a lost answer makes no second set
        setSent({ body, key });
        const { data } = await apiJson<{ data?: { id: number }[] }>('/labels', { method: 'POST', headers: { 'Idempotency-Key': key }, body });
        onMade();
        if (!data) { toast('The labels were made already. Print them from the list.'); return onClose(); }
        ids = data.map((l) => l.id);
        setMade(ids);
      }
      await labelsPdf(ids);
      toast(`${ids.length} label${ids.length === 1 ? '' : 's'} ready to print`);
      onClose();
    } catch (err: any) { setError(ids ? `The labels are made, but not the PDF. ${err.message}` : err.message); setBusy(false); }
  }
  return (
    <Modal title="Print labels" onClose={onClose} width={440}>
      <form onSubmit={submit}>
        <div className="modal-body">
          <ErrorText message={error} />
          <fieldset disabled={!!made} style={{ border: 0, minWidth: 0 }}>
            <fieldset className="reasons" style={{ border: 0, padding: 0 }}>
              <legend>These boxes are</legend>
              {[['', 'Still to arrive'], ['yes', 'Already in stock']].map(([value, label]) => (
                <label key={value}><input type="radio" name="label-here" value={value} checked={f.here === value} onChange={() => setF({ ...f, here: value })} /><span>{label}</span></label>
              ))}
            </fieldset>
            <div className="form-row">
              <div className="form-group"><label htmlFor="label-count">How many labels</label><input autoFocus type="number" inputMode="numeric" required min={1} max={PER_PDF} step={1} {...field('count')} /></div>
              <div className="form-group"><label htmlFor="label-pieces">Pieces in each box</label><input type="number" inputMode="numeric" required min={1} max={100000} step={1} {...field('pieces')} /></div>
            </div>
            {f.here && (
              <div className="form-row">
                <div className="form-group"><label htmlFor="label-site">Site</label>
                  <Select id="label-site" required value={f.site} placeholder="Choose a site" disabled={!!made} onChange={(site) => setF({ ...f, site, batch: '' })}
                    options={(product.levels ?? []).map((l) => ({ value: String(l.location_id), label: l.location_name }))} /></div>
                {f.site && (product.track_expiry || !!there?.length) && (
                  <div className="form-group"><label htmlFor="label-batch">Lot</label>
                    <Select id="label-batch" required={product.track_expiry} value={f.batch} placeholder={there ? 'Choose a lot' : 'Loading…'} disabled={!!made || !there} onChange={(batch) => setF({ ...f, batch })}
                      options={[...(product.track_expiry ? [] : [{ value: '', label: 'No lot' }]),
                        ...(there ?? []).map((l) => ({ value: String(l.id), label: [l.batch_no, l.expiry_date && fmtDate(l.expiry_date), `${l.quantity} pieces`].filter(Boolean).join(' · ') }))]} />
                    {product.track_expiry && there?.length === 0 && <p className="field-hint warn">No pieces of this product at this site. Record them as stock in first.</p>}</div>
                )}
              </div>
            )}
            {f.here && <ErrorText message={lots.error} onRetry={lots.reload} />}
            {product.track_expiry && !f.here && (
              <div className="form-row">
                <div className="form-group"><label htmlFor="label-lot">Lot (optional)</label><input type="text" maxLength={50} autoComplete="off" {...field('lot')} /></div>
                <div className="form-group"><label htmlFor="label-expiry">Expiry date (optional)</label><input type="date" min={today()} {...field('expiry')} /></div>
              </div>
            )}
          </fieldset>
          <p className="field-hint">{f.here ? 'The stock stays as it is. For an open box, enter the pieces that are still in it. ' : product.track_expiry && 'All these labels get the same lot and date. Without a date, stock in asks for it. '}The PDF has 24 stickers of 70 × 37 mm on an A4 page. Print it at 100%.</p>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>{made ? 'Close' : 'Cancel'}</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Making the PDF…' : made ? 'Try the PDF again' : 'Make the PDF'}</button>
        </div>
      </form>
    </Modal>
  );
}
