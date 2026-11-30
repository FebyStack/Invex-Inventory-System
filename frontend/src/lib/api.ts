import { API_BASE } from './env';
import { clearSession, getToken } from './session';

export class ApiError extends Error {
  status: number;
  code?: string;
  data?: any;
  constructor(message: string, status: number, code?: string, data?: any) {
    super(message); this.status = status; this.code = code; this.data = data;
  }
}

export async function apiFetch(path: string, init: RequestInit = {}) {
  const token = getToken();
  const headers = new Headers(init.headers || {});
  if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const url = path.startsWith('http') ? path : `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`;
  const res = await fetch(url, { ...init, headers });
  if (res.status === 401) {
    const data = await res.clone().json().catch(() => null);
    if (data && /^(TOKEN_|AUTH_FAILED)/.test(data.code || '')) {
      clearSession();
      window.location.href = '/login?reason=expired';
      throw new ApiError('Session expired', 401, data.code, data);
    }
  }
  return res;
}

export async function apiJson<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await apiFetch(path, init);
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.success === false) throw new ApiError(data?.message || `Request failed (${res.status})`, res.status, data?.code, data);
  return data as T;
}
