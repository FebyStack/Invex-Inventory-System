import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { can, getUser, isShared, type Capability } from '@/lib/session';

/** Signed-in users only; with `capability`, only those who have it; with `personal`, not on a shared device. */
export default function ProtectedRoute({ capability, personal }: { capability?: Capability; personal?: boolean }) {
  const { pathname, search, hash } = useLocation();
  if (!getUser()) return <Navigate to="/login" replace state={{ asked: pathname + search + hash }} />;
  if ((capability && !can(capability)) || (personal && isShared())) return <Navigate to="/" replace />;
  return <Outlet />;
}
