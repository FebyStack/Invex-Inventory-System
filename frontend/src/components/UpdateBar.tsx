import { useUpdateReady } from '@/lib/offline/updates';

/** A new version of the app is on this device; the open page keeps the old one until someone is ready for it. */
export default function UpdateBar() {
  if (!useUpdateReady()) return null;
  return (
    <div className="update-bar" role="status">
      <span>A new version is ready</span>
      <button type="button" className="btn btn-sm" onClick={() => window.location.reload()}>Update</button>
    </div>
  );
}
