import { useEffect, useState, type FormEvent } from 'react';
import { apiJson } from '@/lib/api';
import { getUser } from '@/lib/session';
import { ErrorText, Modal } from '@/components/Modal';
import { toast } from '@/components/Toast';
import Select from '@/components/Select';
import { TableSkeletonRows } from '@/components/Skeleton';

type User = { id: number; username: string; full_name: string; email: string | null; role: string; location_id: number | null; location_name?: string | null };
type Location = { id: number; name: string };
type Form = { username: string; full_name: string; email: string; password: string; role: string; location_id: string };

const ROLES = [['staff', 'Staff'], ['sub_admin', 'Sub admin'], ['super_admin', 'Super admin']] as const;
const roleLabel = (role: string) => ROLES.find(([v]) => v === role)?.[1] ?? role;
const needsLocation = (u: User) => u.role !== 'super_admin' && u.location_id == null;
const emptyForm: Form = { username: '', full_name: '', email: '', password: '', role: 'staff', location_id: '' };

/** Super admins create every account here, and assign each staff member or sub-admin a location. */
const locationCell = (u: User) => u.role === 'super_admin' ? <span className="muted">All locations</span>
  : needsLocation(u) ? <span className="status-badge tone-warn">No location</span>
  : u.location_name;

export default function UsersPage() {
  const me = getUser();
  const [users, setUsers] = useState<User[] | null>(null);
  const [locations, setLocations] = useState<Location[]>([]);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<User | 'new' | null>(null);
  const [deleting, setDeleting] = useState<User | null>(null);
  const [version, setVersion] = useState(0); // bump to reload
  const reload = () => setVersion((v) => v + 1);

  useEffect(() => {
    let current = true;
    Promise.all([apiJson<any>('/users'), apiJson<any>('/locations')])
      .then(([u, l]) => { if (current) { setUsers(u.data); setLocations(l.data ?? []); setError(''); } })
      .catch((e) => { if (current) setError(e.message || 'Could not load users.'); });
    return () => { current = false; };
  }, [version]);

  const waiting = users?.filter(needsLocation).length ?? 0;

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <div className="header-eyebrow"><span>Team &middot; Access</span></div>
          <h1>Users</h1>
          <p>Create accounts and assign each person a location. People without one can sign in but can't use the inventory.</p>
        </div>
        <div className="header-actions">
          <button className="btn btn-accent" onClick={() => setEditing('new')}><svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>New user</button>
        </div>
      </header>
      <section className="page-shell" style={{ paddingTop: 24 }}>
        <ErrorText message={error} onRetry={reload} />
        {waiting > 0 && (
          <div role="status" style={{ margin: '0 0 16px', color: 'var(--warning)' }}>
            {waiting === 1 ? '1 person is' : `${waiting} people are`} waiting for a location.
          </div>
        )}
        <div className="list-wrap" style={{ padding: 0 }}>
          <div className="table-container">
          {!users && !error ? <table className="list-table"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Location</th><th style={{ textAlign: 'right' }}>Actions</th></tr></thead><tbody><TableSkeletonRows rows={6} cols={[{w:'60%',lines:2},{w:'70%'},{w:'45%'},{w:'55%'},{w:90,right:true}]} /></tbody></table>
          : !users ? <div className="list-loading">{error || 'Could not load users.'}</div> : (
            <table className="list-table">
              <thead><tr><th>Name</th><th className="col-wide">Email</th><th className="col-wide">Role</th><th className="col-wide">Location</th><th style={{ textAlign: 'right' }}>Actions</th></tr></thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td><div className="name">{u.full_name}</div><div className="sub">{u.username}</div><div className="sub only-narrow">{roleLabel(u.role)}</div><div className="only-narrow" style={{ margin: '4px 0' }}>{locationCell(u)}</div>{u.email && <div className="sub only-narrow" title={u.email}>{u.email}</div>}</td>
                    <td className="muted col-wide">{u.email || '—'}</td>
                    <td className="col-wide">{roleLabel(u.role)}</td>
                    <td className="col-wide">{locationCell(u)}</td>
                    <td className="right">
                      <span className="row-actions">
                        {needsLocation(u)
                          ? <button type="button" className="btn btn-sm btn-ghost" onClick={() => setEditing(u)}>Assign</button>
                          : <button type="button" className="action-btn edit-btn" title="Edit user" aria-label={`Edit ${u.full_name || u.username}`} onClick={() => setEditing(u)}><svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" /><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" /></svg></button>}
                        {u.id !== me?.id && <button type="button" className="action-btn delete-btn" title="Delete user" aria-label={`Delete ${u.full_name || u.username}`} onClick={() => setDeleting(u)}><svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></svg></button>}
                      </span>
                    </td>
                  </tr>
                ))}
                {users.length === 0 && <tr><td colSpan={5}><div className="list-empty"><div className="title">No users yet</div></div></td></tr>}
              </tbody>
            </table>
          )}
          </div>
        </div>
      </section>
      {editing && <UserDialog user={editing === 'new' ? null : editing} locations={locations} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {deleting && <DeleteDialog user={deleting} onClose={() => setDeleting(null)} onDeleted={() => { setDeleting(null); reload(); }} />}
    </>
  );
}

function UserDialog({ user, locations, onClose, onSaved }: { user: User | null; locations: Location[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<Form>(user
    ? { username: user.username, full_name: user.full_name, email: user.email ?? '', password: '', role: user.role, location_id: user.location_id ? String(user.location_id) : '' }
    : emptyForm);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: e.target.value }));
  const isSuper = f.role === 'super_admin';

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaving(true); setError('');
    const body: Record<string, unknown> = {
      username: f.username.trim(), full_name: f.full_name.trim(), email: f.email.trim(), role: f.role,
      location_id: isSuper ? null : Number(f.location_id),
    };
    if (f.password) body.password = f.password; // blank on edit keeps the current password
    try {
      await apiJson(user ? `/users/${user.id}` : '/users', { method: user ? 'PUT' : 'POST', body: JSON.stringify(body) });
      toast(`User @${body.username} ${user ? 'updated' : 'added'}`);
      onSaved();
    } catch (err: any) { setError(err.message || 'Could not save.'); }
    finally { setSaving(false); }
  }

  const assigning = !!user && needsLocation(user); // opened from "Assign": start on the location

  return (
    <Modal title={user ? `Edit ${user.full_name}` : 'New user'} onClose={onClose}>
      <form onSubmit={submit}>
        {error && <div role="alert" style={{ marginBottom: 12, color: 'var(--danger)' }}>{error}</div>}
        <div className="form-row">
          <div className="form-group"><label htmlFor="u-username">Username</label><input id="u-username" className="form-control" value={f.username} onChange={set('username')} required autoFocus={!assigning} /></div>
          <div className="form-group"><label htmlFor="u-name">Full name</label><input id="u-name" className="form-control" value={f.full_name} onChange={set('full_name')} required /></div>
        </div>
        <div className="form-group"><label htmlFor="u-email">Email (used to sign in)</label><input id="u-email" type="email" className="form-control" value={f.email} onChange={set('email')} required /></div>
        <div className="form-group">
          <label htmlFor="u-password">{user ? 'New password (leave blank to keep)' : 'Password'}</label>
          <input id="u-password" type="password" className="form-control" value={f.password} onChange={set('password')} required={!user} autoComplete="new-password" />
        </div>
        <div className="form-row">
          <div className="form-group"><label htmlFor="u-role">Role</label>
            <Select id="u-role" value={f.role} onChange={(v) => setF((s) => ({ ...s, role: v }))} options={ROLES.map(([v, label]) => ({ value: v, label }))} />
          </div>
          <div className="form-group"><label htmlFor="u-location">Location</label>
            <Select id="u-location" value={isSuper ? '' : f.location_id} onChange={(v) => setF((s) => ({ ...s, location_id: v }))} required={!isSuper} disabled={isSuper}
              options={[{ value: '', label: isSuper ? 'All locations' : 'Choose a location' }, ...locations.map((l) => ({ value: String(l.id), label: l.name }))]} />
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

function DeleteDialog({ user, onClose, onDeleted }: { user: User; onClose: () => void; onDeleted: () => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function remove() {
    setBusy(true); setError('');
    try { await apiJson(`/users/${user.id}`, { method: 'DELETE' }); toast(`User @${user.username} deleted`); onDeleted(); }
    catch (err: any) { setError(err.message || 'Could not delete.'); setBusy(false); }
  }
  return (
    <Modal title="Delete user" onClose={onClose}>
      <div className="modal-body">
        {error && <div role="alert" style={{ marginBottom: 12, color: 'var(--danger)' }}>{error}</div>}
        <p>Delete {user.full_name} ({user.username})? They can no longer sign in. Their past orders and adjustments stay on record.</p>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn btn-ghost" onClick={onClose} autoFocus>Cancel</button>
        <button type="button" className="btn btn-danger" onClick={remove} disabled={busy}>{busy ? 'Deleting…' : 'Delete'}</button>
      </div>
    </Modal>
  );
}
