import { useSyncExternalStore } from 'react';

// Whether the server answers. The browser only knows whether there is a network, so the outcome of each request decides.
let online = navigator.onLine;
let answeredAt = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export const isOnline = () => online;
/** When the server last answered, on the `performance.now()` clock. */
export const lastAnswer = () => answeredAt;
export const useOnline = () => useSyncExternalStore(subscribe, isOnline);

export function setOnline(next: boolean) {
  if (next) answeredAt = performance.now();
  if (next === online) return;
  online = next;
  listeners.forEach((l) => l());
}

window.addEventListener('offline', () => setOnline(false));
