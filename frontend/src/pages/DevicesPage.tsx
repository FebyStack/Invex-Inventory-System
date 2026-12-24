import { useState, type FormEvent } from 'react';
import { apiJson } from '@/lib/api';
import { fmtDate, timeAgo } from '@/lib/format';
import { needsHomeScreen } from '@/lib/homeScreen';
import { count, getSync, signedIn, syncNow } from '@/lib/offline/sync';
import { ownerId } from '@/lib/session';
import { useLoad } from '@/lib/useLoad';
import { ConfirmDialog, ErrorText, Modal } from '@/components/Modal';
import Select from '@/components/Select';
import { TableSkeletonRows } from '@/components/Skeleton';
import { toast } from '@/components/Toast';

// Field names follow GET /api/devices.
type Device = { id: number; name: string; location_name: string; created_by: string | null; created_at: string; last_seen_at: string | null; waiting: number | null; /** After a restore. */ unconfirmed: boolean };

/** Devices that several people use: they belong to a site, and every record on them asks for a name and a PIN. */
export default function DevicesPage() {
  const { data, error, reload } = useLoad(() => apiJson<{ data: Device[] }>('/devices').then((r) => r.data), []);
  const [sharing, setSharing] = useState(false);
  const [removing, setRemoving] = useState<Device | null>(null);
  const [confirming, setConfirming] = useState<Device | null>(null);
  return (
    <>
      <header className="top-header">
        <div className="header-title"><h1>Shared iPads</h1><p>Devices that belong to a site. Everyone there uses them with their own PIN.</p></div>
        <div className="header-actions"><button type="button" className="btn btn-primary" onClick={() => setSharing(true)}>Share this device</button></div>
      </header>
      <section className="page-shell page-pad">
        <ErrorText message={error} onRetry={reload} />
        {data?.some((d) => d.unconfirmed) && <p className="field-hint warn" style={{ marginBottom: 16 }}>Invex was put back from a backup. Until you confirm an iPad here, it reads and sends nothing, and keeps what waits on it. Confirm those that are still in use, and remove the others.</p>}
        {data?.length === 0 ? (
          <div className="list-empty"><div className="title">No shared devices yet</div><div>Open Invex on the iPad, sign in there as an admin, and press Share this device.</div></div>
        ) : (data || !error) && (
          <table className="list-table stack-table">
            <thead><tr><th>Name</th><th>Site</th><th>Last seen</th><th>Shared by</th><th className="right">Actions</th></tr></thead>
            <tbody>
              {!data && <TableSkeletonRows rows={3} cols={[{ w: '60%' }, { w: '60%' }, { w: '50%' }, { w: '60%' }, { w: 70, right: true }]} />}
              {data?.map((d) => (
                <tr key={d.id}>
                  <td className="name">{d.name}{d.unconfirmed && <div className="field-hint warn">Not confirmed</div>}</td>
                  <td data-label="Site">{d.location_name}</td>
                  <td data-label="Last seen"><div><div>{d.last_seen_at ? timeAgo(d.last_seen_at) : 'Not yet'}</div>{!!d.waiting && <div className="sub">{count(d.waiting)} waiting on it</div>}</div></td>
                  <td data-label="Shared by"><div><div>{d.created_by ?? '—'}</div><div className="sub">{fmtDate(d.created_at)}</div></div></td>
                  <td className="right" data-label="Actions">{d.unconfirmed && <button type="button" className="btn btn-sm btn-ghost" aria-label={`Confirm ${d.name}`} onClick={() => setConfirming(d)}>Confirm</button>}<button type="button" className="btn btn-sm btn-ghost" aria-label={`Remove ${d.name}`} onClick={() => setRemoving(d)}>Remove</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {sharing && <ShareDialog onClose={() => setSharing(false)} />}
      {confirming && (
        <ConfirmDialog title={`Is ${confirming.name} still in use?`} confirmLabel="Confirm"
          text={`It goes on as a shared device of ${confirming.location_name} and sends what waits on it. Remove it instead if it is lost, or was removed after the backup.`}
          onConfirm={async () => { await apiJson(`/devices/${confirming.id}/confirm`, { method: 'POST' }); toast(`${confirming.name} is confirmed`); reload(); }} onClose={() => setConfirming(null)} />
      )}
      {removing && (
        <ConfirmDialog title={`Remove ${removing.name}?`} danger confirmLabel="Remove"
          text="It stops being a shared device and shows the sign-in page. Records still waiting on it go to an admin."
          onConfirm={async () => { await apiJson(`/devices/${removing.id}`, { method: 'DELETE' }); toast(`${removing.name} is no longer shared`); reload(); }} onClose={() => setRemoving(null)} />
      )}
    </>
  );
}

function ShareDialog({ onClose }: { onClose: () => void }) {
  const sites = useLoad(() => apiJson<{ data: { id: number; name: string }[] }>('/locations').then((r) => r.data), []);
  const [name, setName] = useState('');
  const [site, setSite] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      await syncNow(); // afterwards nobody is signed in here who could send them
      const mine = getSync().waiting.filter((entry) => entry.user_id === ownerId()).length;
      if (mine) throw new Error(`${count(mine)} of yours ${mine === 1 ? 'is' : 'are'} still waiting on this device. Send or remove ${mine === 1 ? 'it' : 'them'} first.`);
      const { token, user } = await apiJson('/devices', { method: 'POST', body: JSON.stringify({ name: name.trim(), location_id: Number(site) }) });
      await signedIn(token, user);
      window.location.replace('/stock'); // from the start, so that nothing of the admin stays in memory
    } catch (err: any) { setError(err.message); setBusy(false); }
  }
  return (
    <Modal title="Share this device" onClose={onClose} width={440}>
      <form onSubmit={submit}>
        <ErrorText message={error || sites.error} />
        <p style={{ marginBottom: 16 }}>You are signed out here, and this device shows only the stock of the site you choose. Everyone there who has a PIN can use it, until an admin removes it on this page.</p>
        {needsHomeScreen() && <p className="field-hint warn" style={{ marginBottom: 16 }}>Share it from the Home Screen instead: what you share in this browser stays in this browser, and Invex on the Home Screen has to be shared again.</p>}
        <div className="form-group"><label htmlFor="device-name">Name</label>
          <input id="device-name" className="form-control" required maxLength={60} autoComplete="off" autoFocus placeholder="iPad at the front desk" value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div className="form-group"><label htmlFor="device-site">Site</label>
          <Select id="device-site" required value={site} onChange={setSite} placeholder="Choose a site" options={(sites.data ?? []).map((s) => ({ value: String(s.id), label: s.name }))} /></div>
        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Sharing…' : 'Share this device'}</button>
        </div>
      </form>
    </Modal>
  );
}
