import { useState, type FormEvent } from 'react';
import { apiJson } from '@/lib/api';
import { changed } from '@/lib/changed';
import { useLoad } from '@/lib/useLoad';
import { can } from '@/lib/session';
import { ConfirmDialog, ErrorText, Modal } from '@/components/Modal';
import { toast } from '@/components/Toast';
import ColorPicker from '@/components/ColorPicker';
import { TableSkeletonRows } from '@/components/Skeleton';
import { fieldError } from '@/lib/formErrors';

// GET /api/categories returns each category with product_count and total_value.
type Category = { id: number; name: string; description: string | null; color: string | null; product_count: number | string | null; total_value: number | string | null };

const PALETTE = ['#7C7CFF', '#5EEAD4', '#D4D4D8', '#F472B6', '#A78BFA', '#F87171', '#4ADE80', '#60A5FA'];
const isHex = (c: unknown): c is string => typeof c === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c);

/** The saved color, or a palette pick keyed off the name so rows without one still look right. */
function colorFor(cat: Category) {
  if (isHex(cat.color)) return cat.color;
  let h = 0;
  for (const ch of cat.name || '') h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}
const codeFor = (name: string) => 'CAT-' + (name.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2) || 'XX'); // "Consumables"  "CAT-CO"
function formatValue(v: unknown) {
  const n = Number(v) || 0;
  if (!n) return '₱0';
  return n >= 1000 ? '₱' + Math.round(n).toLocaleString() : '₱' + n.toFixed(0);
}
const PlusIcon = ({ size }: { size?: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
);

export default function CategoriesPage() {
  const canEdit = can('products.edit');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Category | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Category | null>(null);
  const { data: cats, error, reload } = useLoad(() => apiJson<any>('/categories').then((r) => (r.categories || r.data || []) as Category[]), []);

  const q = search.toLowerCase().trim();
  const filtered = (cats || []).filter((c) => !q || c.name.toLowerCase().includes(q) || (c.description || '').toLowerCase().includes(q));

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <h1>Categories</h1>
          <p>Group products so they are easier to find and report on</p>
        </div>
        <div className="header-actions">
          {canEdit && <button className="btn btn-accent" onClick={() => setEditing('new')}><PlusIcon size={13} />New category</button>}
        </div>
      </header>

      <section className="cat-shell categories-page">
        <div className="cat-toolbar">
          <div className="search">
            <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>
            <input type="text" placeholder="Search categories…" aria-label="Search categories" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div className="spacer" />
          <span className="count"><strong>{filtered.length}</strong> {filtered.length === 1 ? 'category' : 'categories'}</span>
        </div>

        {!cats && error ? (
          <ErrorText message={error} onRetry={reload} />
        ) : !cats ? (
          <div className="table-container" aria-hidden="true"><table><thead><tr><th>Category</th><th>Code</th><th>Description</th><th style={{textAlign:'right'}}>Items</th><th style={{textAlign:'right'}}>Value</th><th style={{textAlign:'right'}}>Actions</th></tr></thead><tbody><TableSkeletonRows rows={6} cols={[{w:'60%'},{w:70},{w:'75%'},{w:30,right:true},{w:70,right:true},{w:64,right:true}]} /></tbody></table></div>
        ) : (
          <>
            <ErrorText message={error} />
            {cats.length === 0 ? (
              <div className="cat-empty">
                <div className="title">No categories yet</div>
                <div>{canEdit ? 'Press New category to add the first one. Every product is in a category.' : 'An admin adds them.'}</div>
              </div>
            ) : (
              <div className="table-container">
                <table className="stack-table">
                  <thead>
                    <tr>
                      <th>Category</th>
                      <th>Code</th>
                      <th>Description</th>
                      <th style={{ textAlign: 'right' }}>Items</th>
                      <th style={{ textAlign: 'right' }}>Value</th>
                      {canEdit && <th style={{ textAlign: 'right' }}>Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((c) => {
                      const color = colorFor(c);
                      return (
                        <tr key={c.id}>
                          <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                              <span style={{ width: 10, height: 10, borderRadius: 2, background: color, display: 'inline-block', flex: '0 0 auto' }} />
                              <span style={{ color: 'var(--fg-1)', fontWeight: 500 }}>{c.name}</span>
                            </div>
                          </td>
                          <td data-label="Code" style={{ fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace", color: 'var(--fg-3)', fontSize: 12, whiteSpace: 'nowrap' }}>{codeFor(c.name)}</td>
                          <td data-label="Description" style={{ color: 'var(--fg-3)' }}>{c.description || '—'}</td>
                          <td style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace" }} data-label="Items">{Number(c.product_count ?? 0)}</td>
                          <td style={{ textAlign: 'right', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace" }} data-label="Value">{formatValue(c.total_value)}</td>
                          {canEdit && (
                            <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }} data-label="Actions">
                              <button type="button" className="action-btn edit-btn" title="Edit category" aria-label={`Edit ${c.name}`} onClick={() => setEditing(c)}>
                                <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" /><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" /></svg>
                              </button>
                              <button type="button" className="action-btn delete-btn" title="Delete category" aria-label={`Delete ${c.name}`} onClick={() => setDeleting(c)}>
                                <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></svg>
                              </button>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                    {filtered.length === 0 && <tr><td colSpan={canEdit ? 6 : 5} style={{ padding: 24, textAlign: 'center', color: 'var(--fg-4)' }}>No categories match your search.</td></tr>}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}

        {editing && <CategoryDialog cat={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
        {deleting && (
          <ConfirmDialog title="Delete Category" danger confirmLabel="Delete"
            text="Are you sure you want to delete this category? This action cannot be undone."
            onConfirm={async () => { await apiJson(`/categories/${deleting.id}`, { method: 'DELETE' }); toast(`Category “${deleting.name}” deleted`); reload(); }}
            onClose={() => setDeleting(null)} />
        )}
      </section>
    </>
  );
}

function CategoryDialog({ cat, onClose, onSaved }: { cat: Category | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(cat?.name ?? '');
  const [description, setDescription] = useState(cat?.description ?? '');
  const [startColor] = useState(() => (cat ? colorFor(cat) : PALETTE[Math.floor(Math.random() * PALETTE.length)]));
  const [color, setColor] = useState(startColor);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const payload = { name: name.trim(), description: description.trim() || null, color };
    if (!payload.name) return fieldError('cat-name', 'Enter a category name.');
    const body = changed(payload, cat && { name: cat.name, description: cat.description || null, color: startColor });
    if (!Object.keys(body).length) return onClose();
    setSaving(true); setError('');
    try {
      await apiJson(cat ? `/categories/${cat.id}` : '/categories', { method: cat ? 'PUT' : 'POST', body: JSON.stringify(body) });
      toast(`Category “${payload.name}” ${cat ? 'updated' : 'added'}`);
      onSaved();
    } catch (err: any) { setError(err.message || 'Could not save category.'); setSaving(false); }
  }

  return (
    <Modal scope="categories-page" title={cat ? 'Edit category' : 'New category'} onClose={onClose} width={460}>
      <form onSubmit={submit}>
        <div className="modal-body">
          <ErrorText message={error} />
          <div className="form-group">
            <label htmlFor="cat-name">Category name</label>
            <input type="text" id="cat-name" className="form-control" required maxLength={80} placeholder="e.g. Consumables" autoFocus value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="form-group">
            <label htmlFor="cat-description">Description <span style={{ color: 'var(--fg-4)', fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>(optional)</span></label>
            <textarea id="cat-description" className="form-control" rows={3} placeholder="What belongs in this category" value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <div className="form-group">
            <ColorPicker id="cat-color" label="Color" colors={PALETTE} value={color} onChange={setColor} />
          </div>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}
