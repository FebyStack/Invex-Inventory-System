import { useState } from 'react';
import { useUpdateReady } from '@/lib/offline/updates';
import { ConfirmDialog } from '@/components/Modal';

/** A new version of the app is on this device; the open page keeps the old one until someone is ready for it. Not shown beside a Done bar (stock.css). */
export default function UpdateBar() {
  const [asking, setAsking] = useState(false);
  if (!useUpdateReady()) return null;
  return (
    <>
      <div className="update-bar" role="status">
        <span>A new version is ready</span>
        <button type="button" className="btn btn-sm" onClick={() => setAsking(true)}>Update</button>
      </div>
      {asking && <ConfirmDialog title="Update Invex?" confirmLabel="Update" text="This page opens again. Save first what you typed on it: anything not saved is lost. Records waiting on this device are safe."
        onConfirm={() => window.location.reload()} onClose={() => setAsking(false)} />}
    </>
  );
}
