import { useState, type FormEvent } from 'react';
import { apiJson } from '@/lib/api';
import { changed } from '@/lib/changed';
import { useLoad } from '@/lib/useLoad';
import { can } from '@/lib/session';
import { ConfirmDialog, ErrorText, Modal } from '@/components/Modal';
import { toast } from '@/components/Toast';
import { Skeleton, TableSkeletonRows } from '@/components/Skeleton';

// Row shape of GET /api/suppliers ({ success, count, suppliers }) and GET /api/suppliers/:id ({ success, supplier }).
type Supplier = {
  id: number; name: string; contact_person: string | null; phone: string | null; email: string | null;
  address_line: string | null; barangay: string | null; city: string | null; province: string | null; postal_code: string | null;
};
const FIELDS = ['name', 'contact_person', 'phone', 'email', 'address_line', 'barangay', 'city', 'province', 'postal_code'] as const;
type Form = Record<(typeof FIELDS)[number], string>;

const initialsOf = (name: string) => String(name || '?').trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
const optional = <span style={{ color: 'var(--fg-4)', fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>(optional)</span>;

export default function SuppliersPage() {
  const canEdit = can('products.edit');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Supplier | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Supplier | null>(null);
  const [notice, setNotice] = useState('');
  const { data: suppliers, error, reload } = useLoad(() => apiJson<any>('/suppliers').then((r) => (r.suppliers || r.data || []) as Supplier[]), []);

  const q = search.toLowerCase().trim();
  const filtered = (suppliers || []).filter((s) => !q || [s.name, s.contact_person, s.email, s.city].some((v) => (v || '').toLowerCase().includes(q)));

  // Edit opens with the latest record from the server.
  async function edit(id: number) {
    setNotice('');
    try {
      const r = await apiJson<any>(`/suppliers/${id}`);
      setEditing(r.supplier || r.data);
    } catch (err: any) { setNotice(err.message || 'Could not load supplier.'); }
  }

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <div className="header-eyebrow"><span>Catalog &middot; Vendors</span></div>
          <h1>Suppliers</h1>
          <p>Who you buy from, and how to reach them</p>
        </div>
        <div className="header-actions">
          {canEdit && (
            <button className="btn btn-accent" onClick={() => setEditing('new')}>
              <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
              New supplier
            </button>
          )}
        </div>
      </header>

      <section className="page-shell">
        {!suppliers && !error ? (
          <div className="list-toolbar" aria-hidden="true">
            <Skeleton width={320} height={36} radius={6} />
            <div className="spacer" />
            <Skeleton width={72} height={12} />
          </div>
        ) : (
          <div className="list-toolbar">
            <div className="search">
              <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>
              <input type="text" placeholder="Search suppliers…" aria-label="Search suppliers" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <div className="spacer" />
            <span className="count"><strong>{filtered.length}</strong> of <span>{suppliers?.length ?? 0}</span></span>
          </div>
        )}

        <ErrorText message={notice || (suppliers ? error : '')} />
        <div className="list-wrap">
          <table className="list-table stack-table">
            <thead><tr><th>Supplier</th><th>Contact</th><th>City</th><th>Phone</th>{canEdit && <th className="right" aria-label="Actions" />}</tr></thead>
            <tbody>
              {!suppliers && !error && <TableSkeletonRows rows={6} cols={[{w:'72%',lines:2,circle:30},{w:'65%',lines:2},{w:'55%'},{w:'45%'},{w:64,right:true}]} />}
              {!suppliers && error && (
                <tr><td colSpan={5}><ErrorText message={error} onRetry={reload} /></td></tr>
              )}
              {suppliers && filtered.map((s) => (
                <tr key={s.id}>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                      <div className="avatar-circle">{initialsOf(s.name)}</div>
                      <div><div className="name">{s.name}</div><div className="sub">SUP-{String(s.id).padStart(3, '0')}</div></div>
                    </div>
                  </td>
                  <td data-label="Contact">
                    <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                      <div style={{ color: 'var(--fg-1)', fontSize: 13 }}>{s.contact_person || '—'}</div>
                      <div style={{ color: 'var(--fg-4)', fontSize: 12 }}>{s.email || ''}</div>
                    </div>
                  </td>
                  <td className="muted" data-label="City">{[s.city, s.province].filter(Boolean).join(', ') || '—'}</td>
                  <td className="mono" data-label="Phone" style={{ fontSize: 12, color: 'var(--fg-3)' }}>{s.phone || '—'}</td>
                  {canEdit && <td className="right" data-label="Actions">
                      <div className="row-actions">
                        <button type="button" className="action-btn edit-btn" title="Edit supplier" aria-label={`Edit ${s.name}`} onClick={() => edit(s.id)}>
                          <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" /><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" /></svg>
                        </button>
                        <button type="button" className="action-btn delete-btn" title="Delete supplier" aria-label={`Delete ${s.name}`} onClick={() => setDeleting(s)}>
                          <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></svg>
                        </button>
                      </div>
                  </td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {suppliers?.length === 0 && (
          <div className="list-empty">
            <div className="title">No suppliers yet</div>
            <div>Add your first supplier to start receiving stock.</div>
          </div>
        )}

        {editing && <SupplierDialog supplier={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
        {deleting && (
          <ConfirmDialog title="Delete supplier" danger confirmLabel="Delete"
            text="Delete this supplier? Existing products won't be affected."
            onConfirm={async () => { await apiJson(`/suppliers/${deleting.id}`, { method: 'DELETE' }); toast(`Supplier “${deleting.name}” deleted`); reload(); }}
            onClose={() => setDeleting(null)} />
        )}
      </section>
    </>
  );
}

function SupplierDialog({ supplier, onClose, onSaved }: { supplier: Supplier | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<Form>(() => Object.fromEntries(FIELDS.map((k) => [k, supplier?.[k] ?? ''])) as Form);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const input = (k: keyof Form, id: string, placeholder: string, type = 'text') => (
    <input type={type} id={id} className="form-control" placeholder={placeholder} value={f[k]} onChange={(e) => setF((s) => ({ ...s, [k]: e.target.value }))} />
  );

  async function submit(e: FormEvent) {
    e.preventDefault();
    const payload = Object.fromEntries(FIELDS.map((k) => [k, f[k].trim() || null]));
    if (!payload.name) return;
    const body = changed(payload, supplier && Object.fromEntries(FIELDS.map((k) => [k, supplier[k] || null])));
    if (!Object.keys(body).length) return onClose();
    setSaving(true); setError('');
    try {
      await apiJson(supplier ? `/suppliers/${supplier.id}` : '/suppliers', { method: supplier ? 'PUT' : 'POST', body: JSON.stringify(body) });
      toast(`Supplier “${payload.name}” ${supplier ? 'updated' : 'added'}`);
      onSaved();
    } catch (err: any) { setError(err.message || 'Could not save supplier.'); setSaving(false); }
  }

  return (
    <Modal title={supplier ? 'Edit supplier' : 'New supplier'} onClose={onClose} width={620}>
      <form onSubmit={submit}>
        <div className="modal-body">
          <ErrorText message={error} />
          <div className="form-group">
            <label htmlFor="sup-name">Company name</label>
            <input type="text" id="sup-name" className="form-control" required autoFocus placeholder="Company name" value={f.name} onChange={(e) => setF((s) => ({ ...s, name: e.target.value }))} />
          </div>
          <div className="form-row">
            <div className="form-group"><label htmlFor="sup-contact">Contact person {optional}</label>{input('contact_person', 'sup-contact', 'Full name')}</div>
            <div className="form-group"><label htmlFor="sup-phone">Phone {optional}</label>{input('phone', 'sup-phone', '+63 912 345 6789')}</div>
          </div>
          <div className="form-group"><label htmlFor="sup-email">Email {optional}</label>{input('email', 'sup-email', 'contact@supplier.com', 'email')}</div>

          <details className="address-disclosure" style={{ marginTop: 8 }}>
            <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--fg-3)', textTransform: 'uppercase', letterSpacing: '0.06em', padding: '8px 0', userSelect: 'none' }}>
              Add address details (optional)
            </summary>
            <div style={{ marginTop: 12 }}>
              <div className="form-group"><label htmlFor="sup-address">Street address</label>{input('address_line', 'sup-address', 'Building, street, unit')}</div>
              <div className="form-row">
                <div className="form-group"><label htmlFor="sup-barangay">Barangay</label>{input('barangay', 'sup-barangay', 'Barangay')}</div>
                <div className="form-group"><label htmlFor="sup-city">City / Municipality</label>{input('city', 'sup-city', 'City')}</div>
              </div>
              <div className="form-row">
                <div className="form-group"><label htmlFor="sup-province">Province</label>{input('province', 'sup-province', 'Province')}</div>
                <div className="form-group"><label htmlFor="sup-postal">Postal code</label>{input('postal_code', 'sup-postal', 'e.g. 6000')}</div>
              </div>
            </div>
          </details>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}
