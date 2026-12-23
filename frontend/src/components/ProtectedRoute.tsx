import { Navigate, Outlet } from 'react-router-dom';
import { can, getUser, type Capability } from '@/lib/session';

/** Signed-in users only; with `capability`, only those who have it. */
export default function ProtectedRoute({ capability }: { capability?: Capability }) {
  if (!getUser()) return <Navigate to="/login" replace />;
  if (capability && !can(capability)) return <Navigate to="/dashboard" replace />;
  return <Outlet />;
}
