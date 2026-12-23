import { useState, type FormEvent } from 'react';
import { apiJson } from '@/lib/api';
import { changed } from '@/lib/changed';
import { can, getUser } from '@/lib/session';
import { useLoad } from '@/lib/useLoad';
import { fmtTime, roleLabel } from '@/lib/format';
import { fieldError } from '@/lib/formErrors';
import { isWeakPassword, PASSWORD_RULE } from '@/lib/password';
import DeviceList from '@/components/DeviceList';
import { ConfirmDialog, ErrorText, Modal } from '@/components/Modal';
import PasswordField from '@/components/PasswordField';
import PinForm from '@/components/PinForm';
import { toast } from '@/components/Toast';
import Select from '@/components/Select';
import StatusBadge from '@/components/StatusBadge';
import { TableSkeletonRows } from '@/components/Skeleton';

type User = {
  id: number; username: string; full_name: string; email: string | null; role: string;
  location_id: number | null; location_name: string | null; disabled_at: string | null;
  has_pin: boolean; pin_locked_until: string | null;
};
type Site = { id: number; name: string };

const worksAtOneSite = (role: string) => role === 'staff';
const needsSite = (u: User) => worksAtOneSite(u.role) && u.location_id == null;
/** Usernames are one short name without @, in one spelling (backend/src/utils/username.js). Older accounts may have another. */
const oddUsername = (u: User) => /@|\s{2}/.test(u.username) || u.username !== u.username.normalize('NFC').trim();
const siteCell = (u: User) => !worksAtOneSite(u.role) ? <span className="muted">All sites</span>
  : needsSite(u) ? <StatusBadge tone="warn">No site</StatusBadge>
  : u.location_name;

/** Admins manage staff accounts here; the super admin manages staff and admins. The server sends only the ones each may see. */
export default function UsersPage() {
  const me = getUser();
  const allAccounts = can('users.admins');
  const { data, error, reload } = useLoad(
    () => Promise.all([apiJson<{ data: User[] }>('/users'), apiJson<{ data: Site[] }>('/locations')]).then(([u, s]) => ({ users: u.data, sites: s.data })), []);
  const [editing, setEditing] = useState<User | 'new' | null>(null);
  const [toggling, setToggling] = useState<User | null>(null);
  const [devicesOf, setDevicesOf] = useState<User | null>(null);
  const [pinOf, setPinOf] = useState<User | null>(null);
  const users = data?.users;
  const waiting = users?.filter((u) => needsSite(u) && !u.disabled_at).length ?? 0;
  const odd = users?.filter(oddUsername).length ?? 0;

  async function toggle(u: User) {
    await apiJson(`/users/${u.id}`, { method: 'PUT', body: JSON.stringify({ disabled: !u.disabled_at }) });
    toast(`${u.full_name} ${u.disabled_at ? 'can sign in again' : 'is disabled'}`);
    reload();
  }

  return (
    <>
      <header className="top-header">
        <div className="header-title">
          <div className="header-eyebrow"><span>Team &middot; Access</span></div>
          <h1>{allAccounts ? 'Accounts' : 'Staff accounts'}</h1>
          <p>Create accounts and give each staff member a site. Without a site they can sign in but can't use the inventory.</p>
        </div>
        <div className="header-actions">
          <button className="btn btn-accent" onClick={() => setEditing('new')}><svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>New account</button>
        </div>
      </header>
      <section className="page-pad">
        <ErrorText message={error} onRetry={reload} />
        {waiting > 0 && (
          <div role="status" style={{ margin: '0 0 16px', color: 'var(--warning)' }}>
            {waiting === 1 ? '1 person is' : `${waiting} people are`} waiting for a site.
          </div>
        )}
        {odd > 0 && (
          <div role="status" style={{ margin: '0 0 16px', color: 'var(--warning)' }}>
            {odd === 1 ? '1 username is' : `${odd} usernames are`} written in an older way, with @ or odd spaces. {odd === 1 ? 'It still works' : 'They still work'}. Select Edit to choose a short one, like ana.cruz, and tell the person.
          </div>
        )}
        {(users || !error) && (
          <div className="table-container">
            <table className="list-table stack-table">
              <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Site</th><th style={{ textAlign: 'right' }}>Actions</th></tr></thead>
              <tbody>
                {!users && <TableSkeletonRows rows={6} cols={[{ w: '60%', lines: 2 }, { w: '70%' }, { w: '45%' }, { w: '55%' }, { w: 90, right: true }]} />}
                {users?.map((u) => (
                  <tr key={u.id}>
                    <td>
                      <div><div className="name">{u.full_name}</div><div className="sub">{u.username}</div></div>
                      {u.disabled_at && <StatusBadge tone="neutral">Disabled</StatusBadge>}
                      {u.pin_locked_until && <StatusBadge tone="warn">PIN locked</StatusBadge>}
                      {oddUsername(u) && <StatusBadge tone="warn">Change username</StatusBadge>}
                    </td>
                    <td className="muted" data-label="Email" style={{ overflowWrap: 'anywhere' }}>{u.email || '—'}</td>
                    <td data-label="Role">{roleLabel(u.role)}</td>
                    <td data-label="Site">{siteCell(u)}</td>
                    <td className="right" data-label="Actions">
                      <span className="row-actions">
                        <button type="button" className="btn btn-sm btn-ghost" aria-label={`Edit ${u.full_name}`} onClick={() => setEditing(u)}>{needsSite(u) ? 'Give a site' : 'Edit'}</button>
                        {u.id !== me?.id && <>
                          <button type="button" className="btn btn-sm btn-ghost" aria-label={`Devices of ${u.full_name}`} onClick={() => setDevicesOf(u)}>Devices</button>
                          {u.role !== 'super_admin' && <button type="button" className="btn btn-sm btn-ghost" aria-label={`PIN of ${u.full_name}`} onClick={() => setPinOf(u)}>PIN</button>}
                          <button type="button" className="btn btn-sm btn-ghost" aria-label={`${u.disabled_at ? 'Enable' : 'Disable'} ${u.full_name}`} onClick={() => setToggling(u)}>{u.disabled_at ? 'Enable' : 'Disable'}</button>
                        </>}
                      </span>
                    </td>
                  </tr>
                ))}
                {users?.length === 0 && <tr><td colSpan={5}><div className="list-empty"><div className="title">No staff accounts yet</div><p>Select New account to add the first one.</p></div></td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {editing && <UserDialog user={editing === 'new' ? null : editing} sites={data?.sites ?? []} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {devicesOf && (
        <Modal title={`Devices of ${devicesOf.full_name}`} onClose={() => setDevicesOf(null)} width={480}>
          <div className="modal-body"><DeviceList path={`/users/${devicesOf.id}/sessions`} everywhere /></div>
          <div className="modal-footer"><button type="button" className="btn btn-ghost" onClick={() => setDevicesOf(null)}>Close</button></div>
        </Modal>
      )}
      {pinOf && <PinDialog user={pinOf} onClose={() => setPinOf(null)} onSaved={(text) => { setPinOf(null); toast(text); reload(); }} />}
      {toggling && (
        <ConfirmDialog
          title={`${toggling.disabled_at ? 'Enable' : 'Disable'} ${toggling.full_name}`}
          text={toggling.disabled_at
            ? 'They can sign in again with their old password.'
            : 'They are signed out now and can’t sign in until you enable the account again. Their past records stay.'}
          confirmLabel={toggling.disabled_at ? 'Enable' : 'Disable'}
          danger={!toggling.disabled_at}
          onConfirm={() => toggle(toggling)}
          onClose={() => setToggling(null)}
        />
      )}
    </>
  );
}

/** The PIN this person uses on a shared iPad. Nobody can read it back: a forgotten one is replaced. */
function PinDialog({ user, onClose, onSaved }: { user: User; onClose: () => void; onSaved: (text: string) => void }) {
  const [error, setError] = useState('');
  const path = `/users/${user.id}/pin`;
  async function remove() {
    setError('');
    try { await apiJson(path, { method: 'PUT', body: JSON.stringify({ pin: null }) }); onSaved(`${user.full_name} has no PIN now`); }
    catch (e: any) { setError(e.message); }
  }
  async function unlock() {
    setError('');
    try { await apiJson(`${path}/unlock`, { method: 'POST' }); onSaved(`The PIN of ${user.full_name} is unlocked`); }
    catch (e: any) { setError(e.message); }
  }
  return (
    <Modal title={`PIN of ${user.full_name}`} onClose={onClose} width={420}>
      <div className="modal-body">
        <ErrorText message={error} />
        <p style={{ marginBottom: 16 }}>
          {user.pin_locked_until ? `Locked until ${fmtTime(user.pin_locked_until)} after too many wrong tries. Unlock it when they still know it, or give them a new one.`
            : user.has_pin ? 'They have a PIN. A new one replaces it.' : 'They have no PIN, so their name is not on the shared iPads.'}
        </p>
        <PinForm path={path} onSaved={() => onSaved(`PIN of ${user.full_name} saved`)} />
      </div>
      <div className="modal-footer">
        {user.has_pin && <button type="button" className="btn btn-danger" onClick={remove}>Remove PIN</button>}
        {user.pin_locked_until && <button type="button" className="btn btn-secondary" onClick={unlock}>Unlock</button>}
        <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
      </div>
    </Modal>
  );
}

/** What the server gets for an account, apart from the password. */
const fieldsOf = (f: { username: string; full_name: string; email: string; role: string; location_id: string }) => ({
  username: f.username.trim(), full_name: f.full_name.trim(), email: f.email.trim(), role: f.role,
  ...(worksAtOneSite(f.role) && { location_id: Number(f.location_id) }),
});

function UserDialog({ user, sites, onClose, onSaved }: { user: User | null; sites: Site[]; onClose: () => void; onSaved: () => void }) {
  const [start] = useState({
    username: user?.username ?? '', full_name: user?.full_name ?? '', email: user?.email ?? '', password: '',
    role: user?.role ?? 'staff', location_id: user?.location_id ? String(user.location_id) : '',
  });
  const [f, setF] = useState(start);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));
  const canSetRole = can('users.admins') && user?.id !== getUser()?.id; // nobody changes their own role
  const oneSite = worksAtOneSite(f.role);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (f.password && isWeakPassword(f.password)) return fieldError('u-password', PASSWORD_RULE);
    const body = {
      ...changed(fieldsOf(f), user && fieldsOf(start)),
      ...(f.password && { password: f.password }), // blank on edit keeps the current password
    };
    if (!Object.keys(body).length) return onClose();
    setSaving(true); setError('');
    try {
      await apiJson(user ? `/users/${user.id}` : '/users', { method: user ? 'PUT' : 'POST', body: JSON.stringify(body) });
      toast(!user ? `Account for ${f.full_name.trim()} created` : f.password ? `Password reset. ${f.full_name.trim()} is signed out everywhere` : `${f.full_name.trim()} saved`);
      onSaved();
    } catch (err: any) { setError(err.message || 'Could not save. Try again.'); }
    finally { setSaving(false); }
  }

  return (
    <Modal title={user ? `Edit ${user.full_name}` : 'New account'} onClose={onClose}>
      <form onSubmit={submit}>
        <ErrorText message={error} />
        <div className="form-row">
          <div className="form-group"><label htmlFor="u-name">Full name</label><input id="u-name" className="form-control" value={f.full_name} onChange={(e) => set('full_name')(e.target.value)} required autoFocus={!user} /></div>
          <div className="form-group"><label htmlFor="u-username">Username</label><input id="u-username" className="form-control" autoCapitalize="none" autoComplete="off" value={f.username} onChange={(e) => set('username')(e.target.value)} required aria-describedby="u-username-hint" /><p className="field-hint" id="u-username-hint">A short name without @, like ana.cruz.</p></div>
        </div>
        <div className="form-group"><label htmlFor="u-email">Email</label><input id="u-email" type="email" className="form-control" autoComplete="off" value={f.email} onChange={(e) => set('email')(e.target.value)} required /></div>
        <PasswordField id="u-password" label={user ? 'New password (leave blank to keep the current one)' : 'Password'} value={f.password} onChange={set('password')}
          autoComplete="new-password" required={!user} hint={user ? `${PASSWORD_RULE} Changing it signs them out everywhere.` : PASSWORD_RULE} />
        <div className="form-row">
          {canSetRole && (
            <div className="form-group"><label htmlFor="u-role">Role</label>
              <Select id="u-role" value={f.role} onChange={set('role')} options={['staff', 'admin'].map((r) => ({ value: r, label: roleLabel(r) }))} />
              {user && worksAtOneSite(user.role) && !oneSite && <p className="field-hint" role="status">They are signed out everywhere.{user.has_pin && ' Their PIN is removed, and they set a new one on their Profile page.'} If another admin chose their password, give them a new one here too.</p>}
            </div>
          )}
          {oneSite && (
            <div className="form-group"><label htmlFor="u-site">Site</label>
              <Select id="u-site" value={f.location_id} onChange={set('location_id')} required placeholder="Choose a site" options={sites.map((s) => ({ value: String(s.id), label: s.name }))} />
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}
