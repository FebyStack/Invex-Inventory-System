import { useState } from 'react';
import { useOnline } from '@/lib/online';
import { needsHomeScreen, onApple, pushState, sendTest, turnOff, turnOn } from '@/lib/push';
import { useLoad } from '@/lib/useLoad';
import { ErrorText } from '@/components/Modal';
import { Skeleton } from '@/components/Skeleton';

/** Whether this device shows a notification when something has to be ordered, and how to turn that on. */
export default function Notifications() {
  const online = useOnline();
  const { data: state, error, reload } = useLoad(pushState, [online]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [failed, setFailed] = useState('');

  async function run(work: () => Promise<void>, done = '') {
    setBusy(true); setNote(''); setFailed('');
    try { await work(); setNote(done); } catch (e: any) { setFailed(e.message); }
    reload();
    setBusy(false);
  }

  return (
    <div className="notifications">
      {!online ? <p>Changing notifications needs the internet.</p>
        : error ? <ErrorText message={error} onRetry={reload} />
        : !state ? <Skeleton height={44} radius={8} />
        : (
          <>
            {state === 'server_off' && <p>Notifications are not set up on the server of Invex yet. Ask the person who takes care of Invex. The restock list works without them.</p>}
            {state === 'unsupported' && <p>This browser cannot show notifications. {onApple ? 'Update this iPhone or iPad to the newest iOS, then open Invex again.' : 'Open Invex in the newest Chrome, Edge, Firefox or Safari.'}</p>}
            {state === 'blocked' && (
              <details>
                <summary>Notifications of Invex are blocked on this device. How to allow them</summary>
                <ol>
                  {onApple ? <li>Open Settings, then Notifications, then Invex. Switch on "Allow Notifications".</li>
                    : <li>Press the icon to the left of the web address (on a phone: hold the Invex icon, then App info). Set Notifications to "Allow".</li>}
                  <li>Come back here and press "Check again".</li>
                </ol>
                <button type="button" className="btn btn-secondary" onClick={reload}>Check again</button>
              </details>
            )}
            {state === 'off' && (
              <>
                <p>Get a notification every hour while your site is open and something has to be ordered. It shows how many items, never which.</p>
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run(turnOn)}>{busy ? 'Turning on…' : 'Turn on notifications'}</button>
              </>
            )}
            {state === 'on' && (
              <>
                <p>On for this device: every hour while your site is open and something has to be ordered.</p>
                <div className="notification-actions">
                  <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => run(sendTest, 'Sent. It appears in a few seconds.')}>Send a test</button>
                  <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => run(turnOff)}>Turn off</button>
                </div>
              </>
            )}
          </>
        )}
      {needsHomeScreen && (
        <>
          <p>On an iPhone or iPad, Invex has to be on the Home Screen: for notifications, and to keep working without the internet.</p>
          <ol>
            <li>Press Share <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 15V3M8 7l4-4 4 4M8 11H6v10h12V11h-2" /></svg> in Safari.</li>
            <li>Choose "Add to Home Screen".</li>
            <li>Open Invex from the Home Screen, and come back to this page.</li>
          </ol>
        </>
      )}
      <p role="status">{note}</p>
      <ErrorText message={failed} />
    </div>
  );
}
