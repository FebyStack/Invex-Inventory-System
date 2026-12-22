import { useState } from 'react';
import { apiJson } from '@/lib/api';
import { needsLocation } from '@/lib/session';

/**
 * Blocking pop-up for staff with no site: they cannot use the inventory until an admin gives them one.
 * "Check again" re-reads the account; once a site is set the app reloads with full access.
 */
export default function NoLocationDialog({ onSignOut }: { onSignOut: () => Promise<void> }) {
  const [checking, setChecking] = useState(false);
  const [note, setNote] = useState('');

  async function checkAgain() {
    setChecking(true);
    setNote('');
    try {
      const data = await apiJson<any>('/auth/me');
      if (needsLocation(data.user)) setNote('You still have no site. Ask an admin, then check again.');
      else window.location.reload();
    } catch (e: any) {
      setNote(e.message || 'Could not reach the server. Try again.');
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="role-guard-overlay" role="alertdialog" aria-modal="true" aria-labelledby="no-location-title" aria-describedby="no-location-msg">
      <div className="role-guard-modal">
        <div className="role-guard-icon" aria-hidden="true">
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5c-1.38 0-2.5-1.12-2.5-2.5s1.12-2.5 2.5-2.5 2.5 1.12 2.5 2.5-1.12 2.5-2.5 2.5z" /></svg>
        </div>
        <h2 id="no-location-title" className="role-guard-title">No access yet</h2>
        <p id="no-location-msg" className="role-guard-message">
          Your account has no site yet, so there is no stock to show.
          Ask an admin to give you a site, then select Check again.
        </p>
        {note && <p className="role-guard-message" role="status">{note}</p>}
        <div className="role-guard-actions">
          <button type="button" className="btn btn-secondary" onClick={() => onSignOut().catch((e) => setNote(e.message))}>Sign out</button>
          <button type="button" className="btn btn-primary" onClick={checkAgain} disabled={checking} autoFocus>
            {checking ? 'Checking…' : 'Check again'}
          </button>
        </div>
      </div>
    </div>
  );
}
