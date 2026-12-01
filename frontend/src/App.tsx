import { Navigate, Route, Routes } from 'react-router-dom';
import ProtectedRoute from '@/components/ProtectedRoute';
import AppLayout from '@/components/AppLayout';
import LoginPage from '@/pages/LoginPage';
import RegisterPage from '@/pages/RegisterPage';
import DashboardPage from '@/pages/DashboardPage';
import SimplePage from '@/pages/SimplePage';
import UsersPage from '@/pages/UsersPage';

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route element={<ProtectedRoute />}>
        <Route element={<AppLayout />}>
          <Route index element={<Navigate to="/dashboard" replace />} />
          <Route path="dashboard" element={<DashboardPage />} />
          <Route path="products" element={<SimplePage title="Products" endpoint="/products" />} />
          <Route path="categories" element={<SimplePage title="Categories" endpoint="/categories" />} />
          <Route path="suppliers" element={<SimplePage title="Suppliers" endpoint="/suppliers" />} />
          <Route path="locations" element={<SimplePage title="Locations" endpoint="/locations" />} />
          <Route path="batches" element={<SimplePage title="Batches" endpoint="/batches" />} />
          <Route path="orders" element={<SimplePage title="Orders" endpoint="/orders" />} />
          <Route path="adjustments" element={<SimplePage title="Adjustments" endpoint="/adjustments" />} />
          <Route path="reports" element={<SimplePage title="Reports" endpoint="/reports/dashboard" />} />
          <Route path="import-export" element={<SimplePage title="Import / Export" endpoint="/products" />} />
          <Route path="profile" element={<SimplePage title="Profile" endpoint="/auth/me" />} />
          <Route path="stock-history" element={<SimplePage title="Stock History" endpoint="/reports/movement-log" />} />
          <Route element={<ProtectedRoute adminOnly />}>
            <Route path="users" element={<UsersPage />} />
            <Route path="activity-log" element={<SimplePage title="Activity Log" endpoint="/activity-logs" />} />
            <Route path="reason-codes" element={<SimplePage title="Reason Codes" endpoint="/reason-codes" />} />
          </Route>
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/dashboard" replace />} />
    </Routes>
  );
}
