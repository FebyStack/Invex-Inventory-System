import { useLocation } from 'react-router-dom';
import { needsHomeScreen } from '@/lib/homeScreen';
import { useOnline } from '@/lib/online';

/** On every page in a browser on an iPhone or iPad: what does not work there, and how to add Invex to the Home Screen. */
export default function HomeScreenNotice() {
  const online = useOnline();
  const scanning = useLocation().pathname.startsWith('/scan/'); // there the camera comes first
  if (!needsHomeScreen()) return null;
  return (
    <div className="home-screen-notice" role="note">
      <p role="status"><b>{online ? 'Add Invex to the Home Screen.' : 'No internet, so nothing can be saved here.'}</b> {online
        ? 'In this browser it saves only with the internet. From the Home Screen it works without the internet too.'
        : 'Open Invex from the Home Screen: there it works without the internet. If it is not on it yet, wait for the connection.'}</p>
      <details key={String(scanning)} open={!scanning}>
        <summary>How to add it</summary>
        <ol>
          <li>Press Share <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 15V3M8 7l4-4 4 4M8 11H6v10h12V11h-2" /></svg>. If you do not see it, press ••• first.</li>
          <li>Choose "Add to Home Screen". If it asks, leave "Open as Web App" on.</li>
          <li>From now on open Invex from the Home Screen. Sign in there once.</li>
        </ol>
      </details>
    </div>
  );
}
