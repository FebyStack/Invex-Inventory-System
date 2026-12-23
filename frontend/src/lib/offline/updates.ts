import { useSyncExternalStore } from 'react';

// The service worker (dist/sw.js, written by vite.config.ts) keeps the app itself on the device, so Invex opens without
// a connection. A new version is downloaded in the background and used from the next opening on, or after Update. The
// open page has all it needs in memory and is never reloaded by itself.

let ready = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useUpdateReady = () => useSyncExternalStore(subscribe, () => ready);

export async function startUpdates() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  const sw = navigator.serviceWorker;
  let controlled = !!sw.controller; // on the first visit there is nothing to replace
  sw.addEventListener('controllerchange', () => {
    if (controlled) { ready = true; listeners.forEach((l) => l()); }
    controlled = true;
  });
  const registration = await sw.register('/sw.js');
  const look = () => { registration.update().catch(() => {}); };
  setInterval(look, 60 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') look(); }); // a sleeping device has no timers
}

/** Android and computers offer to install the app; on an iPhone or iPad see HomeScreenNotice. */
type InstallOffer = Event & { prompt: () => Promise<unknown> };
let offer: InstallOffer | null = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); offer = e as InstallOffer; });
export const canInstall = () => offer !== null;
export const install = () => { offer?.prompt().catch(() => {}); offer = null; }; // an offer works once
