import { API_BASE } from './env';
import { keepUser } from './offline/db';
import { setOnline } from './online';
import { getToken, getUser, ownerId, setSession, startsAgain } from './session';

/** Fired when the server says the signed-in user has no site yet; AppLayout shows the blocking pop-up. */
export const NO_LOCATION_EVENT = 'invex:no-location';
/** Fired after a review was decided; AppLayout counts the waiting ones again. */
export const REVIEWS_EVENT = 'invex:reviews';

export class ApiError extends Error {
  status: number;
  code?: string;
  data?: any;
  constructor(message: string, status: number, code?: string, data?: any) {
    super(message); this.status = status; this.code = code; this.data = data;
  }
}

/** Plain-language text for a failure the server didn't explain (status 0 = the request never got an answer). */
export function friendlyError(status: number): string {
  if (status === 0) return "Can't reach the server. Check your connection, then try again.";
  if (status >= 502 && status <= 504) return "The server isn't responding right now. Try again in a moment.";
  if (status === 404) return "We couldn't find that. It may have been removed.";
  if (status === 413) return 'That file is too large.';
  if (status === 429) return 'Too many requests. Wait a moment, then try again.';
  if (status >= 500) return 'Something went wrong on the server. Try again.';
  return `Something went wrong (error ${status}). Try again.`;
}

const apiUrl = (path: string) => (path.startsWith('http') ? path : `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`);

/** Starts the app again: opening it hands over or keeps the waiting records and says why (openDevice in lib/offline). */
function endSession(): never {
  startsAgain(false);
  window.location.replace('/login');
  throw new ApiError('Your session ended. Please sign in again.', 401);
}

/** Every request goes through here, so the app knows whether the server answers. Replies are never kept by the browser. */
async function request(path: string, init: RequestInit): Promise<Response> {
  try {
    const res = await fetch(apiUrl(path), { cache: 'no-store', ...init });
    // A gateway answering for a server that is down is not an answer; the app's own 503 replies are JSON.
    const type = res.headers.get('Content-Type') ?? '';
    if (res.ok && type.includes('text/html')) throw new Error('A web page, not Invex: Wi-Fi that wants a sign-in first.');
    setOnline(!(res.status >= 502 && res.status <= 504) || type.includes('json'));
    return res;
  } catch {
    setOnline(false);
    throw new ApiError(friendlyError(0), 0);
  }
}

// Access tokens last 15 minutes; the session cookie gets a new one. One refresh at a time.
// 'ended': someone signed this device out or disabled the account. 'expired': there is no session any more.
// 'unavailable': the server could not answer: keep the session and let the caller show the error.
export type RefreshOutcome = 'ok' | 'ended' | 'expired' | 'unavailable';
let refreshing: Promise<RefreshOutcome> | null = null;
/** Why the server does not let this device go on for now, although nothing ended: a shared iPad after a restore. */
export let refusal: ApiError | null = null;
/** When this browser synced last, by the server: it remembers that also when the browser cleared its storage. */
export let lastSyncAt: string | null = null;
async function doRefresh(): Promise<RefreshOutcome> {
  try {
    const res = await request('/auth/refresh', { method: 'POST', signal: AbortSignal.timeout(15_000) });
    const data = await res.json().catch(() => null);
    refusal = res.status === 403 && data?.message ? new ApiError(data.message, 403, data.code) : null;
    if (res.status === 401 && data?.code) return data.code === 'SESSION_ENDED' ? 'ended' : 'expired';
    if (!res.ok || !data?.token) return 'unavailable';
    const current = getUser();
    // Someone else signed in from another tab, or this person's role or site changed: start over, so nothing is saved
    // under the wrong name or site.
    if (current && (ownerId(current) !== ownerId(data.user) || current.role !== data.user.role || current.location_id !== data.user.location_id)) {
      startsAgain(ownerId(current) === ownerId(data.user) && current.location_id !== data.user.location_id);
      window.location.reload();
      return 'unavailable';
    }
    lastSyncAt = data.last_sync_at ?? null;
    setSession(data.token, data.user);
    await keepUser(data.user).catch(() => {}); // without storage the app still works online
    return 'ok';
  } catch { refusal = null; return 'unavailable'; }
}
export function refreshSession(): Promise<RefreshOutcome> {
  refreshing ||= doRefresh().finally(() => { refreshing = null; });
  return refreshing;
}

export async function apiFetch(path: string, init: RequestInit = {}, retried = false): Promise<Response> {
  let token = getToken();
  if (!token && getUser()) { // opened without a connection: the session starts with the first request that gets through
    const outcome = await refreshSession();
    if (outcome === 'ended' || outcome === 'expired') endSession();
    token = getToken();
    if (!token) throw refusal ?? new ApiError(friendlyError(0), 0);
  }
  const headers = new Headers(init.headers || {});
  if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const res = await request(path, { ...init, headers });

  // Only a request that carried a token can end the session (a failed sign-in must not look like an expiry).
  if (token && (res.status === 401 || res.status === 403)) {
    const code: string = (await res.clone().json().catch(() => null))?.code || '';
    if (!retried && /^(TOKEN_|AUTH_FAILED)/.test(code)) {
      const outcome = await refreshSession();
      if (outcome === 'ok') return apiFetch(path, init, true);
      if (outcome !== 'unavailable') endSession();
      if (refusal) throw refusal;
    }
    if (code === 'NO_LOCATION_ASSIGNMENT') { startsAgain(true); window.dispatchEvent(new Event(NO_LOCATION_EVENT)); } // it closes every page
  }
  return res;
}

/**
 * One key per opened form, sent as the `Idempotency-Key` header: a double tap or a retry after a dropped connection
 * is saved once. (Not crypto.randomUUID: that needs https, and dev servers are opened over plain http on phones.)
 */
export const newSubmitKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

export async function apiJson<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await apiFetch(path, init);
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.success === false) throw new ApiError(data?.message || friendlyError(res.status), res.status, data?.code, data);
  return data as T;
}
