import { useSyncExternalStore } from 'react';

// A phone has its own layout: the bar at the bottom, Today, and the camera over the whole screen (styles/phone.css has the same
// width). iPads and computers keep the sidebar.
const narrow = matchMedia('(max-width: 767px)');
const subscribe = (tell: () => void) => { narrow.addEventListener('change', tell); return () => narrow.removeEventListener('change', tell); };
export const usePhone = () => useSyncExternalStore(subscribe, () => narrow.matches);
/** Where a scan page leads when it is closed: Today on a phone, else `usual`. */
export const useWayBack = (usual: string) => (usePhone() ? '/today' : usual);

// The bar and the camera reach the edges of an iPhone, so they have to know where its home line is. The other layouts stay inside.
const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')!;
const inside = viewport.content;
const fit = () => { viewport.content = narrow.matches ? `${inside}, viewport-fit=cover` : inside; };
fit();
narrow.addEventListener('change', fit);
