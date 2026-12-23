/** Mirrors backend/src/utils/capabilities.js. The server decides what each role can do and sends the list with the user. */
export type Capability = 'stock.move' | 'records.view' | 'records.undo' | 'products.edit' | 'users.staff' | 'users.admins'
  | 'settings.manage' | 'sites.all' | 'analytics.view' | 'logs.view' | 'reviews.decide';
export type InvexUser = {
  id: number; username: string; full_name: string | null; email: string | null; role: string;
  location_id: number | null; location_name: string | null; capabilities: Capability[];
};

// Memory only: a reload or a new tab gets both back from the HttpOnly session cookie (refreshSession in api.ts).
let token: string | null = null;
let user: InvexUser | null = null;

export const getToken = () => token;
export const getUser = () => user;
/** Whose records are made here. 0 is nobody. */
export const ownerId = () => user?.id ?? 0;
/** Without a token the app was opened offline: the person is known from the device and the server has not confirmed it yet. */
export const setSession = (newToken: string | null, newUser: InvexUser) => { token = newToken; user = newUser; leaving = false; };

/** The app is about to start again: this person's role or site changed, or they are signed out. */
let leaving = false;
export const isLeaving = () => leaving;
export const startsAgain = () => { leaving = true; };

export const clearSession = () => {
  token = null;
  user = null;
  window.dispatchEvent(new Event('invex:session-cleared'));
};

// All tabs share one session, so signing out in one signs out the others.
const tabs = new BroadcastChannel('invex_session');
tabs.onmessage = () => {
  if (!user) return;
  startsAgain();
  clearSession();
  window.location.replace('/login');
};
export const signOutAllTabs = () => { clearSession(); tabs.postMessage('signed-out'); };

export const can = (capability: Capability) => !!user?.capabilities.includes(capability);
/** Whether the signed-in user may work with stock at this site. */
export const canAtSite = (siteId: number | null) => can('sites.all') || (siteId != null && siteId === user?.location_id);

/** Someone who works at one site can use the inventory only once an admin gives them that site. */
export const needsLocation = (u: InvexUser | null) => !!u && !u.capabilities.includes('sites.all') && u.location_id == null;
