import { Navigate, Route, Routes } from 'react-router-dom';
import { Toaster } from '@/components/Toast';
import ProtectedRoute from '@/components/ProtectedRoute';
import AppLayout from '@/components/AppLayout';
import LoginPage from '@/pages/LoginPage';
import RegisterPage from '@/pages/RegisterPage';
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
  return (
    <>
    <Toaster />
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route element={<ProtectedRoute />}>
        <Route element={<AppLayout />}>
          <Route index element={<Navigate to="/dashboard" replace />} />
          <Route path="dashboard" element={<DashboardPage />} />
          <Route path="products" element={<ProductsPage />} />
          <Route path="categories" element={<CategoriesPage />} />
          <Route path="suppliers" element={<SuppliersPage />} />
          <Route path="locations" element={<LocationsPage />} />
          <Route path="batches" element={<BatchesPage />} />
          <Route path="orders" element={<OrdersPage />} />
          <Route path="adjustments" element={<AdjustmentsPage />} />
          <Route path="reports" element={<ReportsPage />} />
          <Route path="forecast" element={<ForecastPage />} />
          <Route path="import-export" element={<ImportExportPage />} />
          <Route path="profile" element={<ProfilePage />} />
          <Route path="stock-history" element={<StockHistoryPage />} />
          <Route element={<ProtectedRoute adminOnly />}>
            <Route path="users" element={<UsersPage />} />
            <Route path="logs" element={<LogsPage />} />
            <Route path="activity-log" element={<Navigate to="/logs" replace />} />
            <Route path="audit-logs" element={<Navigate to="/logs?tab=audit" replace />} />
            <Route path="reason-codes" element={<ReasonCodesPage />} />
          </Route>
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/dashboard" replace />} />
    </Routes>
    </>
  );
}
