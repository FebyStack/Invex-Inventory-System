import { useState, type FormEvent } from 'react';
import { apiJson } from '@/lib/api';
import { useLoad } from '@/lib/useLoad';
import { fmtDate } from '@/lib/format';
import { ConfirmDialog, ErrorText, Modal } from '@/components/Modal';
import { toast } from '@/components/Toast';
import Select from '@/components/Select';
import { TableSkeletonRows } from '@/components/Skeleton';

// Field names follow GET /api/reason-codes (same as frontend-legacy/js/reason-codes.js).
// Super admins only: the route is wrapped in ProtectedRoute adminOnly, and the API allows create/delete to super_admin.
type Allows = 'INCREASE' | 'DECREASE' | 'BOTH';
type ReasonCode = { id: number; code: string; description: string; adjustment_type: Allows; created_at: string | null };

const ALLOWS: Record<Allows, [string, string]> = {
  INCREASE: ['Increase', 'tone-ok'],
  DECREASE: ['Decrease', 'tone-danger'],
  BOTH: ['Both', 'tone-warn'],
};

export default function ReasonCodesPage() {
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<ReasonCode | null>(null);
  const { data, error, reload } = useLoad(() => apiJson<{ data: ReasonCode[] }>('/reason-codes').then((r) => r.data || []), []);

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <div className="header-eyebrow"><span>Movement &middot; Codes</span></div>
          <h1>Reason codes</h1>
          <p>Standard tags applied to manual stock changes</p>
        </div>
        <div className="header-actions">
          <button className="btn btn-accent" onClick={() => setCreating(true)}>
            <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
            New reason
          </button>
        </div>
      </header>

      <section className="reason-codes-page" style={{ padding: '0 32px' }}>
        {data && <ErrorText message={error} />}
        <div className="table-container">
        <table>
          <thead>
            <tr><th>Code</th><th>Description</th><th>Allows</th><th>Created</th><th style={{ textAlign: 'right' }}>Actions</th></tr>
          </thead>
          <tbody>
            {data?.map((item) => {
              const [label, klass] = ALLOWS[item.adjustment_type] ?? ALLOWS.BOTH;
              return (
                <tr key={item.id}>
                  <td><span className="code-mono">{item.code}</span></td>
                  <td style={{ color: 'var(--fg-1)' }}>{item.description}</td>
                  <td><span className={`status-badge ${klass}`}>{label}</span></td>
                  <td style={{ color: 'var(--fg-3)' }}>{fmtDate(item.created_at)}</td>
                  <td style={{ textAlign: 'right' }}>
                    <button className="action-btn delete-btn" title="Delete" aria-label={`Delete ${item.code}`} onClick={() => setDeleting(item)}>
                      <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6M14 11v6" /></svg>
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
        {!data && !error && <div className="table-container"><table><thead><tr><th>Code</th><th>Description</th><th>Allows</th><th>Created</th><th style={{ textAlign: 'right' }}>Action</th></tr></thead><tbody><TableSkeletonRows rows={5} cols={[{w:90},{w:'70%'},{w:84,pill:84},{w:'55%'},{w:40,right:true}]} /></tbody></table></div>}
        {!data && error && <ErrorText message={error} onRetry={reload} />}
        {data?.length === 0 && <div className="empty-state">No reason codes yet.</div>}
      </section>

      {creating && <CodeDialog onClose={() => setCreating(false)} onSaved={() => { setCreating(false); reload(); }} />}
      {deleting && (
        <ConfirmDialog
          title="Delete reason code" danger confirmLabel="Delete"
          text={`Delete ${deleting.code}? This might fail if the code is in use.`}
          onConfirm={async () => { await apiJson(`/reason-codes/${deleting.id}`, { method: 'DELETE' }); toast(`Reason code ${deleting.code} deleted`); reload(); }}
          onClose={() => setDeleting(null)}
        />
      )}
    </>
  );
}

function CodeDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [code, setCode] = useState('');
  const [description, setDescription] = useState('');
  const [allows, setAllows] = useState<Allows>('BOTH');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaving(true); setError('');
    try {
      await apiJson('/reason-codes', {
        method: 'POST',
        body: JSON.stringify({ code: code.toUpperCase(), description, adjustment_type: allows }),
      });
      toast(`Reason code ${code.toUpperCase()} added`);
      onSaved();
    } catch (err: any) { setError(err.message || 'Could not create the reason code.'); setSaving(false); }
  }

  return (
    <Modal title="New reason code" onClose={onClose}>
      <form onSubmit={submit}>
        <ErrorText message={error} />
        <div className="form-group">
          <label htmlFor="code">Code</label>
          <input type="text" id="code" className="form-control" required placeholder="DAMAGED" autoFocus
            style={{ textTransform: 'uppercase', fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace" }} value={code} onChange={(e) => setCode(e.target.value)} />
        </div>
        <div className="form-group">
          <label htmlFor="description">Description</label>
          <input type="text" id="description" className="form-control" required placeholder="Product arrived damaged" value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div className="form-group">
          <label htmlFor="adjustment_type">Allowed adjustment type</label>
          <Select id="adjustment_type" required value={allows} onChange={(v) => setAllows(v as Allows)}
            options={[
              { value: 'BOTH', label: 'Both (+/−)' },
              { value: 'INCREASE', label: 'Increase only (+)' },
              { value: 'DECREASE', label: 'Decrease only (−)' },
            ]} />
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Creating…' : 'Create reason'}</button>
        </div>
      </form>
    </Modal>
  );
}
