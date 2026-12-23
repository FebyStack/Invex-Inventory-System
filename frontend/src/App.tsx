import { useEffect, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { refreshSession, friendlyError, type RefreshOutcome } from '@/lib/api';
import { Toaster } from '@/components/Toast';
import ProtectedRoute from '@/components/ProtectedRoute';
import AppLayout from '@/components/AppLayout';
import LoginPage from '@/pages/LoginPage';
import DashboardPage from '@/pages/DashboardPage';
import UsersPage from '@/pages/UsersPage';
import ProductsPage from '@/pages/ProductsPage';
import BatchesPage from '@/pages/BatchesPage';
import StockHistoryPage from '@/pages/StockHistoryPage';
import OrdersPage from '@/pages/OrdersPage';
import AdjustmentsPage from '@/pages/AdjustmentsPage';
import ReasonCodesPage from '@/pages/ReasonCodesPage';
import LocationsPage from '@/pages/LocationsPage';
import CategoriesPage from '@/pages/CategoriesPage';
import SuppliersPage from '@/pages/SuppliersPage';
import ReportsPage from '@/pages/ReportsPage';
import ForecastPage from '@/pages/ForecastPage';
import ImportExportPage from '@/pages/ImportExportPage';
import LogsPage from '@/pages/LogsPage';
import ProfilePage from '@/pages/ProfilePage';

export default function App() {
  // The session cookie signs the user back in on every load, before anything else renders.
  const [boot, setBoot] = useState<RefreshOutcome | null>(null);
  useEffect(() => { refreshSession().then(setBoot); }, []);
  const retry = () => { setBoot(null); refreshSession().then(setBoot); };

  if (boot === null) return <div className="boot-screen" role="status"><img src="/assets/logo.png" alt="" width="40" height="40" /><span className="sr-only">Loading Invex…</span></div>;
  if (boot === 'unavailable') return (
    <div className="boot-screen" role="alert">
      <p>{friendlyError(0)}</p>
      <button type="button" className="btn btn-primary" onClick={retry}>Try again</button>
    </div>
  );
  return (
    <>
    <Toaster />
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<ProtectedRoute />}>
        <Route element={<AppLayout />}>
          <Route index element={<Navigate to="/dashboard" replace />} />
          <Route path="dashboard" element={<DashboardPage />} />
          <Route path="products" element={<ProductsPage />} />
          <Route path="categories" element={<CategoriesPage />} />
          <Route path="suppliers" element={<SuppliersPage />} />
          <Route path="batches" element={<BatchesPage />} />
          <Route path="orders" element={<OrdersPage />} />
          <Route path="adjustments" element={<AdjustmentsPage />} />
          <Route path="import-export" element={<ImportExportPage />} />
          <Route path="profile" element={<ProfilePage />} />
          <Route path="stock-history" element={<StockHistoryPage />} />
          <Route element={<ProtectedRoute capability="sites.all" />}>
            <Route path="locations" element={<LocationsPage />} />
          </Route>
          <Route element={<ProtectedRoute capability="analytics.view" />}>
            <Route path="reports" element={<ReportsPage />} />
            <Route path="forecast" element={<ForecastPage />} />
          </Route>
          <Route element={<ProtectedRoute capability="users.staff" />}>
            <Route path="users" element={<UsersPage />} />
          </Route>
          <Route element={<ProtectedRoute capability="logs.view" />}>
            <Route path="logs" element={<LogsPage />} />
            <Route path="activity-log" element={<Navigate to="/logs" replace />} />
            <Route path="audit-logs" element={<Navigate to="/logs?tab=audit" replace />} />
          </Route>
          <Route element={<ProtectedRoute capability="settings.manage" />}>
            <Route path="reason-codes" element={<ReasonCodesPage />} />
          </Route>
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/dashboard" replace />} />
    </Routes>
    </>
  );
}
