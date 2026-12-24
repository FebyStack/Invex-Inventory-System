import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { friendlyError } from '@/lib/api';
import { count, tryAgain, useSync } from '@/lib/offline/sync';
import { isOnline } from '@/lib/online';
import { usePhone } from '@/lib/phone';
import { can } from '@/lib/session';
import { Toaster } from '@/components/Toast';
import ProtectedRoute from '@/components/ProtectedRoute';
import AppLayout from '@/components/AppLayout';
import FileReady from '@/components/FileReady';
import OnlinePage from '@/components/OnlinePage';
import LoginPage from '@/pages/LoginPage';
import StockPage from '@/pages/StockPage';
import RestockPage from '@/pages/RestockPage';
import ScanPage from '@/pages/ScanPage';
import CountPage from '@/pages/CountPage';
import CountsPage from '@/pages/CountsPage';
import ReviewsPage from '@/pages/ReviewsPage';
import DashboardPage from '@/pages/DashboardPage';
import UsersPage from '@/pages/UsersPage';
import ProductsPage from '@/pages/ProductsPage';
import ProductPage from '@/pages/ProductPage';
import ProductFormPage from '@/pages/ProductFormPage';
import LotsPage from '@/pages/LotsPage';
import StockHistoryPage from '@/pages/StockHistoryPage';
import RecordsPage from '@/pages/RecordsPage';
import TransfersPage from '@/pages/TransfersPage';
import TransferPage from '@/pages/TransferPage';
import TransferRequestPage from '@/pages/TransferRequestPage';
import SendPage from '@/pages/SendPage';
import ReceivePage from '@/pages/ReceivePage';
import DevicesPage from '@/pages/DevicesPage';
import LocationsPage from '@/pages/LocationsPage';
import CategoriesPage from '@/pages/CategoriesPage';
import SuppliersPage from '@/pages/SuppliersPage';
import ReportsPage from '@/pages/ReportsPage';
import ForecastPage from '@/pages/ForecastPage';
import ImportExportPage from '@/pages/ImportExportPage';
import LogsPage from '@/pages/LogsPage';
import ProfilePage from '@/pages/ProfilePage';
import SystemPage from '@/pages/SystemPage';
import TodayPage from '@/pages/TodayPage';
import CabinetLinksPage from '@/pages/CabinetLinksPage';

export default function App() {
  const { search } = useLocation();
  const { phase, waiting, error } = useSync(); // lib/offline/sync.ts opens the app: with the server, or from the device
  const phone = usePhone();
  if (phase === 'opening') return <div className="boot-screen" role="status"><img src="/icons/icon-192.png" alt="" width="40" height="40" /><span className="sr-only">Loading Invex…</span></div>;
  if (phase !== 'ready') return (
    <div className="boot-screen" role="alert">
      <p>
        {error || (phase === 'locked' ? 'Connect to the internet to keep using Invex.' : friendlyError(0))}
        {waiting.length > 0 && ` ${count(waiting.length)} ${waiting.length === 1 ? 'is' : 'are'} safe on this device.`}
      </p>
      <button type="button" className="btn btn-primary" onClick={tryAgain}>Try again</button>
    </div>
  );
  return (
    <>
    <Toaster />
    <FileReady />
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<ProtectedRoute />}>
        <Route element={<AppLayout />}>
          <Route index element={<Navigate to={phone && can('stock.move') ? '/today' : can('sites.all') && isOnline() ? '/dashboard' : '/stock'} replace />} />
          <Route path="stock" element={<StockPage />} />
          <Route path="restock" element={<RestockPage />} />
          <Route element={<ProtectedRoute capability="stock.move" />}>
            <Route path="today" element={<TodayPage />} />
            <Route path="scan/out" element={<ScanPage key="stock_out" kind="stock_out" />} />
            <Route path="scan/in" element={<ScanPage key="stock_in" kind="stock_in" />} />
          </Route>
          <Route element={<ProtectedRoute capability="transfers.move" />}>
            <Route path="scan/send/:request?" element={<SendPage />} />
            <Route path="scan/receive/:id?" element={<ReceivePage />} />
          </Route>
          <Route path="counts" element={<CountsPage />} />
          <Route element={<ProtectedRoute capability="stock.count" />}><Route path="scan/count/:product?" element={<CountPage />} /></Route>
          <Route path="stock/out" element={<Navigate to="/scan/out" replace />} />
          <Route path="stock/in" element={<Navigate to="/scan/in" replace />} />
          <Route path="adjustments/*" element={<Navigate to="/counts" replace />} />
          <Route path="reason-codes/*" element={<Navigate to="/counts" replace />} />
          <Route path="batches" element={<Navigate to={{ pathname: '/lots', search }} replace />} />
          <Route path="orders" element={<Navigate to="/records" replace />} />
          <Route path="products/:id" element={<ProductPage />} />
          <Route element={<OnlinePage />}>
            <Route path="records" element={<RecordsPage />} />
            <Route path="transfers" element={<TransfersPage />} />
            <Route path="transfers/:id" element={<TransferPage />} />
            <Route element={<ProtectedRoute capability="transfers.move" />}><Route path="transfers/new" element={<TransferRequestPage />} /></Route>
            <Route element={<ProtectedRoute personal />}>
              <Route path="dashboard" element={<DashboardPage />} />
              <Route path="products" element={<ProductsPage />} />
              <Route element={<ProtectedRoute capability="products.edit" />}>
                <Route path="products/new" element={<ProductFormPage key="new" />} />
                <Route path="products/:id/edit" element={<ProductFormPage />} />
                <Route path="cabinet-links" element={<CabinetLinksPage />} />
              </Route>
              <Route path="categories" element={<CategoriesPage />} />
              <Route path="suppliers" element={<SuppliersPage />} />
              <Route path="lots" element={<LotsPage />} />
              <Route path="import-export" element={<ImportExportPage />} />
              <Route path="profile" element={<ProfilePage />} />
              <Route path="stock-history" element={<StockHistoryPage />} />
              <Route element={<ProtectedRoute capability="sites.all" />}>
                <Route path="reviews" element={<ReviewsPage />} />
                <Route path="locations" element={<LocationsPage />} />
              </Route>
              <Route element={<ProtectedRoute capability="analytics.view" />}>
                <Route path="reports" element={<ReportsPage />} />
                <Route path="forecast" element={<ForecastPage />} />
              </Route>
              <Route element={<ProtectedRoute capability="users.staff" />}>
                <Route path="users" element={<UsersPage />} />
              </Route>
              <Route element={<ProtectedRoute capability="devices.manage" />}>
                <Route path="devices" element={<DevicesPage />} />
              </Route>
              <Route element={<ProtectedRoute capability="system.view" />}><Route path="system" element={<SystemPage />} /></Route>
              <Route element={<ProtectedRoute capability="logs.view" />}>
                <Route path="logs" element={<LogsPage />} />
                <Route path="activity-log" element={<Navigate to="/logs" replace />} />
                <Route path="audit-logs" element={<Navigate to="/logs?tab=audit" replace />} />
              </Route>
            </Route>
          </Route>
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </>
  );
}
