import { useEffect, useState, type FormEvent } from 'react';
import { apiJson } from '@/lib/api';
import { getUser } from '@/lib/session';

type User = { id: number; username: string; full_name: string; email: string | null; role: string; location_id: number | null; location_name?: string | null };
type Location = { id: number; name: string };
type Form = { username: string; full_name: string; email: string; password: string; role: string; location_id: string };

const ROLES = [['staff', 'Staff'], ['sub_admin', 'Sub admin'], ['super_admin', 'Super admin']] as const;
const roleLabel = (role: string) => ROLES.find(([v]) => v === role)?.[1] ?? role;
const needsLocation = (u: User) => u.role !== 'super_admin' && u.location_id == null;
const emptyForm: Form = { username: '', full_name: '', email: '', password: '', role: 'staff', location_id: '' };

/** Super admins create every account here, and assign each staff member or sub-admin a location. */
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
          <h1>Users</h1>
          <p>Create accounts and assign each person a location. People without one can sign in but can't use the inventory.</p>
        </div>
        <div className="header-actions">
          <button className="btn btn-accent" onClick={() => setEditing('new')}>New user</button>
        </div>
      </header>
      <section>
        {error && <div role="alert" style={{ margin: '0 32px 16px', color: 'var(--danger)' }}>{error}</div>}
        {waiting > 0 && (
          <div role="status" style={{ margin: '0 32px 16px', color: 'var(--warning)' }}>
            {waiting === 1 ? '1 person is' : `${waiting} people are`} waiting for a location.
          </div>
        )}
        <div className="list-wrap">
          {!users ? <div className="list-loading">Loading users…</div> : (
            <table className="list-table">
              <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Location</th><th aria-label="Actions" /></tr></thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td><div className="name">{u.full_name}</div><div className="sub">{u.username}</div></td>
                    <td className="muted">{u.email || '—'}</td>
                    <td>{roleLabel(u.role)}</td>
                    <td>{u.role === 'super_admin' ? <span className="muted">All locations</span>
                      : needsLocation(u) ? <span className="status-badge warning">No location</span>
                      : u.location_name}</td>
                    <td className="right">
                      <span className="row-actions">
                        <button className="btn btn-sm btn-ghost" onClick={() => setEditing(u)}>{needsLocation(u) ? 'Assign' : 'Edit'}</button>
                        {u.id !== me?.id && <button className="btn btn-sm btn-ghost" onClick={() => setDeleting(u)}>Delete</button>}
                      </span>
                    </td>
                  </tr>
                ))}
                {users.length === 0 && <tr><td colSpan={5}><div className="list-empty"><div className="title">No users yet</div></div></td></tr>}
              </tbody>
            </table>
          )}
        </div>
      </section>
      {editing && <UserDialog user={editing === 'new' ? null : editing} locations={locations} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {deleting && <DeleteDialog user={deleting} onClose={() => setDeleting(null)} onDeleted={() => { setDeleting(null); reload(); }} />}
    </>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal" style={{ display: 'flex' }} role="dialog" aria-modal="true" aria-label={title} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal-content">
        <div className="modal-header"><h2>{title}</h2></div>
        {children}
      </div>
    </div>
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
            <select id="u-role" className="form-control" value={f.role} onChange={set('role')}>
              {ROLES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
          </div>
          <div className="form-group"><label htmlFor="u-location">Location</label>
            <select id="u-location" className="form-control" value={isSuper ? '' : f.location_id} onChange={set('location_id')} required={!isSuper} disabled={isSuper} autoFocus={assigning}>
              <option value="">{isSuper ? 'All locations' : 'Choose a location'}</option>
              {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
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
    try { await apiJson(`/users/${user.id}`, { method: 'DELETE' }); onDeleted(); }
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
