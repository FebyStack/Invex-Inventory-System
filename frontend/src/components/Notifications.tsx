import { useState } from 'react';
import { isApple, needsHomeScreen } from '@/lib/homeScreen';
import { useOnline } from '@/lib/online';
import { pushState, sendTest, turnOff, turnOn } from '@/lib/push';
import { can } from '@/lib/session';
import { useLoad } from '@/lib/useLoad';
import { ErrorText } from '@/components/Modal';
import { Skeleton } from '@/components/Skeleton';

/** Whether this device shows a notification when something has to be ordered, or when a backup fails, and how to turn that on. */
export default function Notifications() {
  const restock = can('restock.alerts');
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
            {state === 'server_off' && <p>Notifications are not set up on the server of Invex yet. Ask the person who takes care of Invex. {restock ? 'The restock list works' : 'The bell at the top right works'} without them.</p>}
            {state === 'unsupported' && <p>This browser cannot show notifications. {isApple(navigator) ? 'Update this iPhone or iPad to the newest iOS, then open Invex again.' : 'Open Invex in the newest Chrome, Edge, Firefox or Safari.'}</p>}
            {state === 'blocked' && (
              <details>
                <summary>Notifications of Invex are blocked on this device. How to allow them</summary>
                <ol>
                  {isApple(navigator) ? <li>Open Settings, then Notifications, then Invex. Switch on "Allow Notifications".</li>
                    : <li>Press the icon to the left of the web address (on a phone: hold the Invex icon, then App info). Set Notifications to "Allow".</li>}
                  <li>Come back here and press "Check again".</li>
                </ol>
                <button type="button" className="btn btn-secondary" onClick={reload}>Check again</button>
              </details>
            )}
            {state === 'off' && (
              <>
                <p>{restock ? 'Get a notification every hour while your site is open and something has to be ordered. It shows how many items, never which.' : 'Get a notification when a backup fails.'}</p>
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run(turnOn)}>{busy ? 'Turning on…' : 'Turn on notifications'}</button>
              </>
            )}
            {state === 'on' && (
              <>
                <p>On for this device: {restock ? 'every hour while your site is open and something has to be ordered' : 'when a backup fails'}.</p>
                <div className="notification-actions">
                  <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => run(sendTest, 'Sent. It appears in a few seconds.')}>Send a test</button>
                  <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => run(turnOff)}>Turn off</button>
                </div>
              </>
            )}
          </>
        )}
      {needsHomeScreen() && <p>On an iPhone or iPad, only Invex on the Home Screen can show notifications. How to add it is at the top of this page.</p>}
      <p role="status">{note}</p>
      <ErrorText message={failed} />
    </div>
  );
}
