import { Navigate, Outlet } from 'react-router-dom';
import { getToken, getUser } from '@/lib/session';

export default function ProtectedRoute({ adminOnly = false }: { adminOnly?: boolean }) {
  const token = getToken();
  const user = getUser();
  if (!token) return <Navigate to="/login" replace />;
  if (adminOnly && user?.role !== 'super_admin') return <Navigate to="/dashboard" replace />;
  return <Outlet />;
}
