import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { fieldError } from '@/lib/formErrors';
import type { Snapshot, StockProduct } from '@/lib/offline/db';
import { useDraft } from '@/lib/offline/drafts';
import { useSync } from '@/lib/offline/sync';
import type { Pin } from '@/lib/pin';
import { boxOf, readOf } from '@/lib/scan';
import { can, isShared } from '@/lib/session';
import { useTransferStep } from '@/lib/useTransferStep';
import { ErrorText } from '@/components/Modal';
import WhoAreYou from '@/components/scan/WhoAreYou';
import Select from '@/components/Select';
import DoneBar from '@/components/stock/DoneBar';
import ItemList, { type ItemRow } from '@/components/stock/ItemList';
import ItemSearch from '@/components/stock/ItemSearch';
import SiteStock from '@/components/stock/SiteStock';
import { toast } from '@/components/Toast';

type Form = { rows: ItemRow[]; from: string; note: string };
const EMPTY: Form = { rows: [], from: '', note: '' };
const MAX_ITEMS = 100;

/** Asks another site for stock. That site sends it, or declines. */
export default function TransferRequestPage() {
  return (
    <>
      <header className="top-header">
        <div className="header-title"><h1>Ask for stock</h1><p>From another site</p></div>
        <div className="header-actions"><Link to="/transfers" className="btn btn-secondary">Close</Link></div>
      </header>
      <section className="page-shell page-pad stock-form">
        <SiteStock>{(stock) => <RequestForm key={stock.site.id} stock={stock} />}</SiteStock>
      </section>
    </>
  );
}

function RequestForm({ stock }: { stock: Snapshot }) {
  const navigate = useNavigate();
  const { snapshot } = useSync();
  const [{ rows, from: chosen, note }, change] = useDraft<Form>(`transfer_request ${stock.site.id}`, EMPTY);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const send = useTransferStep();
  const others = stock.sites.filter((s) => s.id !== stock.site.id);
  const from = chosen || (others.length === 1 ? String(others[0].id) : '');

  function add(product: StockProduct) {
    setError('');
    if (rows.length >= MAX_ITEMS) return setError(`One request holds up to ${MAX_ITEMS} items.`);
    if (!rows.some((r) => r.product_id === product.id)) change((f) => ({ ...f, rows: [{ key: product.id, product_id: product.id, quantity: '1' }, ...f.rows] }));
    setTimeout(() => document.getElementById(`quantity-${product.id}`)?.focus());
  }
  /** Gives back what is wrong with the PIN. */
  async function save(pin?: Pin): Promise<string | void> {
    setBusy(true); setError('');
    try {
      const data = await send.request({
        from_location_id: Number(from), to_location_id: can('sites.all') ? stock.site.id : undefined, note: note.trim() || undefined,
        items: rows.map((r) => ({ product_id: r.product_id, quantity: Number(r.quantity) })),
      }, pin);
      change(null);
      toast(`${others.find((s) => String(s.id) === from)?.name} is asked for it`);
      navigate(data ? `/transfers/${data.id}` : '/transfers');
    } catch (e: any) {
      if (pin && /^(PIN_|WHO_)/.test(e.code ?? '')) return e.message as string;
      setAsking(false); setError(e.message);
    } finally { setBusy(false); }
  }
  function done(e: FormEvent) {
    e.preventDefault();
    if (!from) return fieldError('request-from', 'Choose a site.');
    if (!rows.length) return fieldError('item-search', 'Add an item first.');
    if (isShared()) setAsking(true);
    else void save();
  }

  if (!others.length) return <div className="list-empty"><div className="title">No other site</div><div>Stock can be asked for once Invex has a second site.</div></div>;
  return (
    <form onSubmit={done} className="scan-form request-form">
      <fieldset disabled={busy}>
        <p className="request-to">For <b>{stock.site.name}</b></p>
        <div className="form-group">
          <label htmlFor="request-from">Ask</label>
          <Select id="request-from" value={from} placeholder="Choose a site" onChange={(v) => change((f) => ({ ...f, from: v }))} options={others.map((s) => ({ value: String(s.id), label: s.name }))} />
        </div>
        <ItemSearch products={stock.products} onPick={add} onCode={(raw) => {
          const read = readOf(raw);
          const box = read && boxOf(stock, read);
          if (box) add(box.product); else setError('Invex does not know this code. Search for the product by name.');
        }} />
        <ErrorText message={error} />
        <ItemList rows={rows} products={stock.products} detail={(_, p) => p.on_hand !== null && <span className="unit">{p.on_hand} here now</span>}
          onChange={(key, next) => change((f) => ({ ...f, rows: f.rows.map((r) => (r.key === key ? { ...r, ...next } : r)) }))}
          onRemove={(key) => change((f) => ({ ...f, rows: f.rows.filter((r) => r.key !== key) }))} />
        <div className="form-group">
          <label htmlFor="request-note">Note (optional)</label>
          <textarea id="request-note" className="form-control" rows={2} maxLength={500} aria-describedby="request-note-hint" value={note} onChange={(e) => change((f) => ({ ...f, note: e.target.value }))} />
          <p className="field-hint" id="request-note-hint">Do not enter patient details.</p>
        </div>
      </fieldset>
      <DoneBar items={rows.length} busy={busy} />
      {asking && <WhoAreYou people={snapshot?.people ?? []} onPin={save} onClose={() => setAsking(false)} />}
    </form>
  );
}
