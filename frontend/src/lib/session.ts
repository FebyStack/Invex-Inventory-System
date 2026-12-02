export type InvexUser = { id?: number; username?: string; full_name?: string; email?: string; role?: string; location_id?: number | null };
const TOKEN_KEY = 'token';
const REFRESH_KEY = 'refresh_token';
const USER_KEY = 'user';

export const getToken = () => sessionStorage.getItem(TOKEN_KEY);
export const getRefreshToken = () => sessionStorage.getItem(REFRESH_KEY);
export const getUser = (): InvexUser | null => {
  try { return JSON.parse(sessionStorage.getItem(USER_KEY) || 'null'); } catch { return null; }
};
export const setUser = (user: InvexUser) => sessionStorage.setItem(USER_KEY, JSON.stringify(user));
/** Stores new tokens; a refresh token is only issued in Supabase sign-in mode. */
export const setTokens = (token: string, refreshToken?: string) => {
  sessionStorage.setItem(TOKEN_KEY, token);
  if (refreshToken) sessionStorage.setItem(REFRESH_KEY, refreshToken);
};
export const setSession = (token: string, user: InvexUser, refreshToken?: string) => {
  setTokens(token, refreshToken);
  setUser(user);
};
export const clearSession = () => [TOKEN_KEY, REFRESH_KEY, USER_KEY].forEach((k) => sessionStorage.removeItem(k));

/** Roles (same rules as backend/middleware/roleMiddleware.js): super_admin sees every location; sub_admin and staff
 *  are scoped to their own location. "Admin tier" = super_admin or sub_admin. */
export const isSuperAdmin = (user: InvexUser | null = getUser()) => user?.role === 'super_admin';
export const isAdminTier = (user: InvexUser | null = getUser()) => user?.role === 'super_admin' || user?.role === 'sub_admin';

/** Staff and sub-admins can use the inventory only once a super admin assigns them a location. */
export const needsLocation = (user: InvexUser | null) => !!user && user.role !== 'super_admin' && user.location_id == null;
