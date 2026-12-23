/** Mirrors backend/src/utils/capabilities.js. The server decides what each role can do and sends the list with the user. */
export type Capability = 'stock.move' | 'stock.count' | 'stock.correct' | 'records.view' | 'records.undo' | 'records.undo.own' | 'products.edit' | 'users.staff'
  | 'users.admins' | 'settings.manage' | 'sites.all' | 'analytics.view' | 'logs.view' | 'reviews.decide' | 'devices.manage'
  | 'restock.order' | 'restock.alerts' | 'transfers.move' | 'transfers.manage' | 'system.view';
/** On a shared device nobody is signed in, but the device itself: it has no id and no name, and `device` says which one it is. */
export type InvexUser = {
  id: number | null; username: string | null; full_name: string | null; email: string | null; role: string;
  location_id: number | null; location_name: string | null; capabilities: Capability[]; device?: { id: number; name: string }; has_pin?: boolean;
  /** Null until this person has seen or skipped the guide (lib/guide.ts). */ guide_seen_at?: string | null;
};

// Memory only: a reload or a new tab gets both back from the HttpOnly session cookie (refreshSession in api.ts).
let token: string | null = null;
let user: InvexUser | null = null;

export const getToken = () => token;
export const getUser = () => user;
/** Several people use this device; each record and undo asks for a name and a PIN. */
export const isShared = () => !!user?.device;
/** Whose records are made here: a person's id, or a shared device's with a minus. 0 is nobody. */
export const ownerId = (u: InvexUser | null = user) => (u?.device ? -u.device.id : u?.id ?? 0);
/** Without a token the app was opened offline: the person is known from the device and the server has not confirmed it yet. */
export const setSession = (newToken: string | null, newUser: InvexUser) => { token = newToken; user = newUser; leaving = false; };

/** Fired once before the app starts again: this person belongs to another site now (`detail`), or is signed out. */
export const LEAVING_EVENT = 'invex:leaving';
let leaving = false;
export const isLeaving = () => leaving;
export function startsAgain(moved: boolean) {
  if (!leaving) window.dispatchEvent(new CustomEvent(LEAVING_EVENT, { detail: moved }));
  leaving = true;
}

export const clearSession = () => {
  token = null;
  user = null;
  window.dispatchEvent(new Event('invex:session-cleared'));
};

// All tabs share one session, so signing out in one signs out the others.
const tabs = new BroadcastChannel('invex_session');
tabs.onmessage = () => {
  if (!user) return;
  startsAgain(false);
  clearSession();
  window.location.replace('/login');
};
export const signOutAllTabs = () => { clearSession(); tabs.postMessage('signed-out'); };

export const can = (capability: Capability) => !!user?.capabilities.includes(capability);
/** Whether the signed-in user may work with stock at this site. */
export const canAtSite = (siteId: number | null) => can('sites.all') || (siteId != null && siteId === user?.location_id);

/** Someone who works at one site can use the inventory only once an admin gives them that site. */
export const needsLocation = (u: InvexUser | null) => !!u && !u.capabilities.includes('sites.all') && u.location_id == null;
