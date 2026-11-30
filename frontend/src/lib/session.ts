export type InvexUser = { id?: number; username?: string; full_name?: string; email?: string; role?: string; location_id?: number | null };
const TOKEN_KEY = 'token';
const USER_KEY = 'user';

export const getToken = () => sessionStorage.getItem(TOKEN_KEY);
export const getUser = (): InvexUser | null => {
  try { return JSON.parse(sessionStorage.getItem(USER_KEY) || 'null'); } catch { return null; }
};
export const setSession = (token: string, user: InvexUser) => {
  sessionStorage.setItem(TOKEN_KEY, token);
  sessionStorage.setItem(USER_KEY, JSON.stringify(user));
};
export const clearSession = () => { sessionStorage.removeItem(TOKEN_KEY); sessionStorage.removeItem(USER_KEY); };
