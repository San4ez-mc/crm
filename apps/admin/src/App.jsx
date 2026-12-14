import { useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { useAuthStore } from './stores/authStore';
import Layout from './components/layout/Layout';
import Login from './pages/Login';
import NoAccess from './pages/NoAccess';
import ProductsPage from './pages/ProductsPage';
import SetsPage from './pages/SetsPage';
import CategoriesPage from './pages/CategoriesPage';
import SuppliersPage from './pages/SuppliersPage';
import AutomationsPage from './pages/AutomationsPage';
import PipelinesPage from './pages/PipelinesPage';
import OrdersPage from './pages/OrdersPage';
import BuyersPage from './pages/BuyersPage';
import ReturnsPage from './pages/ReturnsPage';
import AnalyticsPage from './pages/AnalyticsPage';
import FunnelAnalyticsPage from './pages/FunnelAnalyticsPage';
import DailyAnalyticsPage from './pages/DailyAnalyticsPage';
import AdSpendPage from './pages/AdSpendPage';
import AdSpendDetailPage from './pages/AdSpendDetailPage';
import AdsPage from './pages/AdsPage';
import ShowcasePage from './pages/ShowcasePage';
import PaymentsPage from './pages/PaymentsPage';
import ProductExpensesPage from './pages/ProductExpensesPage';
import SettingsGeneralPage from './pages/SettingsGeneralPage';
import KnowledgeBasePage from './pages/KnowledgeBasePage';
import BillingPage from './pages/BillingPage';
import { Toaster } from './components/common/Toast';
import { TourHost } from './components/common/Tour';

function ProtectedShell({ children }) {
  const { isLoading, isAuthenticated, tenants } = useAuthStore();
  if (isLoading) return null;
  if (!isAuthenticated) return <Login />;
  if (tenants.length === 0) return <NoAccess />;
  return children;
}

export default function App() {
  const fetchMe = useAuthStore((s) => s.fetchMe);
  useEffect(() => { fetchMe(); }, [fetchMe]);

  return (
    <BrowserRouter>
      <ProtectedShell>
        <Routes>
          <Route element={<Layout />}>
            <Route path="/" element={<Navigate to="/orders" replace />} />
            <Route path="/products" element={<ProductsPage />} />
            <Route path="/sets" element={<SetsPage />} />
            <Route path="/categories" element={<CategoriesPage />} />
            <Route path="/suppliers" element={<SuppliersPage />} />
            <Route path="/automations" element={<AutomationsPage />} />
            <Route path="/pipelines" element={<PipelinesPage />} />
            <Route path="/orders" element={<OrdersPage />} />
            <Route path="/buyers" element={<BuyersPage />} />
            <Route path="/returns" element={<ReturnsPage />} />
            <Route path="/analytics" element={<AnalyticsPage />} />
            <Route path="/funnel-analytics" element={<FunnelAnalyticsPage />} />
            <Route path="/daily-analytics" element={<DailyAnalyticsPage />} />
            <Route path="/ads" element={<AdsPage />} />
            <Route path="/showcase" element={<ShowcasePage />} />
            <Route path="/ad-spend" element={<AdSpendPage />} />
            <Route path="/ad-spend/:id" element={<AdSpendDetailPage />} />
            <Route path="/payments" element={<PaymentsPage />} />
            <Route path="/product-expenses" element={<ProductExpensesPage />} />
            <Route path="/settings/general" element={<SettingsGeneralPage />} />
            <Route path="/knowledge" element={<KnowledgeBasePage />} />
            <Route path="/billing" element={<BillingPage />} />
            <Route path="*" element={<Navigate to="/orders" replace />} />
          </Route>
        </Routes>
        <TourHost />
      </ProtectedShell>
      <Toaster />
    </BrowserRouter>
  );
}
