import { API_BASE } from './env';
import { clearSession, getRefreshToken, getToken, setTokens } from './session';

/** Fired when the server says the signed-in user has no location yet; AppLayout shows the blocking pop-up. */
export const NO_LOCATION_EVENT = 'invex:no-location';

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

function endSession(): never {
  clearSession();
  window.location.href = '/login?reason=expired';
  throw new ApiError('Session expired', 401);
}

// Supabase access tokens last about an hour. One refresh at a time: refresh tokens are single-use.
// 'unavailable' means the sign-in service could not answer: keep the session and let the caller show the error.
type RefreshOutcome = 'ok' | 'expired' | 'unavailable';
let refreshing: Promise<RefreshOutcome> | null = null;
async function doRefresh(refresh_token: string): Promise<RefreshOutcome> {
  try {
    const res = await fetch(apiUrl('/auth/refresh'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token }),
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data?.token) {
      setTokens(data.token, data.refresh_token);
      return 'ok';
    }
    return res.status === 401 ? 'expired' : 'unavailable';
  } catch { return 'unavailable'; }
}
function refreshTokens(): Promise<RefreshOutcome> {
  const refreshToken = getRefreshToken();
  if (!refreshToken) return Promise.resolve('expired');
  refreshing ||= doRefresh(refreshToken).finally(() => { refreshing = null; });
  return refreshing;
}

export async function apiFetch(path: string, init: RequestInit = {}, retried = false): Promise<Response> {
  const token = getToken();
  const headers = new Headers(init.headers || {});
  if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const res = await fetch(apiUrl(path), { ...init, headers }).catch(() => { throw new ApiError(friendlyError(0), 0); });

  // Only a request that carried a token can end the session (a failed sign-in must not look like an expiry).
  if (token && (res.status === 401 || res.status === 403)) {
    const code: string = (await res.clone().json().catch(() => null))?.code || '';
    if (/^(TOKEN_|AUTH_FAILED)/.test(code)) {
      const outcome = retried ? 'expired' : await refreshTokens();
      if (outcome === 'ok') return apiFetch(path, init, true);
      if (outcome === 'expired') endSession();
    }
    if (code === 'NO_PROFILE') endSession();
    if (code === 'NO_LOCATION_ASSIGNMENT') window.dispatchEvent(new Event(NO_LOCATION_EVENT));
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
