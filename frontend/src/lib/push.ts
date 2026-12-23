import { apiJson } from './api';
import { can, isShared } from './session';

// Notifications of the restock list, also with Invex closed. The browser keeps one subscription for this app; the server
// knows whose it is. The service worker (vite.config.ts) shows them.

/** "Turn off" on this device. The permission of the browser stays, so without this the next start would turn it on again. */
const OFF = 'invex_push_off';

/** An iPad says it is a Mac, but a Mac has no touch screen. */
export const onApple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const inHomeScreen = matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
export const needsHomeScreen = onApple && !inHomeScreen;
const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

const serverKey = () => apiJson<{ key: string | null }>('/push/key').then((r) => r.key);
const current = async () => (supported ? (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription() : null);

export type PushState = 'server_off' | 'home_screen' | 'unsupported' | 'blocked' | 'off' | 'on';
export async function pushState(): Promise<PushState> {
  if (!await serverKey()) return 'server_off';
  if (needsHomeScreen) return 'home_screen';
  if (!supported) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  return Notification.permission === 'granted' && !localStorage.getItem(OFF) && await current() ? 'on' : 'off';
}

async function subscribe() {
  const { pushManager } = await Promise.race([navigator.serviceWorker.ready, new Promise<never>((_, reject) => {
    setTimeout(reject, 10_000, new Error('Invex is not ready for this yet. Close it, open it again, then try once more.'));
  })]);
  const options = { userVisibleOnly: true, applicationServerKey: await serverKey() };
  const subscription = await pushManager.subscribe(options).catch(async (e) => {
    if (e.name !== 'InvalidStateError') throw e;
    await (await pushManager.getSubscription())?.unsubscribe(); // made with an older key of the server
    return pushManager.subscribe(options);
  }).catch(() => { throw new Error('This device could not turn on notifications. Check the internet, then try once more.'); });
  await apiJson('/push/subscribe', { method: 'POST', body: JSON.stringify(subscription) });
}

/** Asks for the permission, so only after a tap. */
export async function turnOn() {
  if (await Notification.requestPermission() !== 'granted') return;
  await subscribe();
  localStorage.removeItem(OFF);
}

export async function turnOff() {
  const subscription = await current();
  if (subscription) await apiJson('/push/subscribe', { method: 'DELETE', body: JSON.stringify({ endpoint: subscription.endpoint }) });
  localStorage.setItem(OFF, '1');
  await subscription?.unsubscribe();
}

/** To every device of this person. */
export async function sendTest() {
  await subscribe(); // so that this device is certainly one of them
  const { sent } = await apiJson<{ sent: number; failed: number }>('/push/test', { method: 'POST' });
  if (!sent) throw new Error('The test could not be sent. Turn notifications off and on again, then try once more.');
}

/** At every start and sign-in: the browser may have made a new subscription, or somebody else was signed in before. */
export async function renewPush() {
  if (!supported || Notification.permission !== 'granted' || localStorage.getItem(OFF) || !can('restock.alerts') || isShared()) return;
  if (await serverKey()) await subscribe();
}

/** Nobody is signed in here any more, so nothing may be shown. The server forgets it by itself. */
export const dropPush = async () => { await (await current())?.unsubscribe(); };
