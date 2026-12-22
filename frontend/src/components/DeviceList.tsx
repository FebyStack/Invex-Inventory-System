import { useState } from 'react';
import { apiJson } from '@/lib/api';
import { fmtDate, timeAgo } from '@/lib/format';
import { useLoad } from '@/lib/useLoad';
import { ErrorText } from '@/components/Modal';
import SignOutDialog from '@/components/SignOutDialog';
import { Skeleton } from '@/components/Skeleton';
import { toast } from '@/components/Toast';

type Device = { id: number; device: string; created_at: string; last_used_at: string; current: boolean };

/** Where an account is signed in, with a way to end each one. `path` is `/auth/sessions` (your own) or `/users/:id/sessions`. */
export default function DeviceList({ path, everywhere }: { path: string; everywhere?: boolean }) {
  const { data, error, reload } = useLoad(() => apiJson<{ data: Device[] }>(path).then((r) => r.data), [path]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  const [leaving, setLeaving] = useState(false);

  /** Signs out one device, or all of them when none is given. */
  async function signOut(d?: Device) {
    if (d?.current) return setLeaving(true); // this device may hold records that were not sent yet
    setBusy(true); setFailed('');
    try {
      await apiJson(d ? `${path}/${d.id}` : path, { method: 'DELETE' });
      toast(d ? `${d.device} is signed out` : 'Signed out everywhere');
    } catch (e: any) { setFailed(e.message || 'Could not sign out that device. Try again.'); }
    setBusy(false);
    reload(); // after a failure too: the device may already be signed out
  }

  if (!data) return error ? <ErrorText message={error} onRetry={reload} /> : <Skeleton height={56} radius={8} />;
  return (
    <>
      <ErrorText message={failed} />
      {data.length === 0 && <p className="field-hint">Not signed in on any device.</p>}
      <ul className="device-list">
        {data.map((d) => (
          <li key={d.id}>
            <div>
              <div className="name">{d.device}</div>
              <div className="sub">{d.current ? 'This device' : `Last used ${timeAgo(d.last_used_at)}`} · signed in {fmtDate(d.created_at)}</div>
            </div>
            <button type="button" className="btn btn-sm btn-ghost" aria-label={`Sign out ${d.device}`} disabled={busy} onClick={() => signOut(d)}>Sign out</button>
          </li>
        ))}
      </ul>
      {leaving && <SignOutDialog onClose={() => setLeaving(false)} />}
      {everywhere && data.length > 0 && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => signOut()}>Sign out everywhere</button>}
    </>
  );
}
