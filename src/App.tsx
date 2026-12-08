/**
 * BookIt! Application Router
 * --------------------------
 * Combines all Base44 public/customer/provider routes with TimeTrack's
 * auth guards, forced password change modal, Master Console, Simulator, and Audit Log.
 */

import { useEffect, lazy, Suspense, type ReactNode } from 'react';
import {
  BrowserRouter,
  Routes,
  Route,
  Navigate,
  useLocation,
} from 'react-router-dom';
import { Toaster } from 'sonner';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import AppLayout from './components/layout/AppLayout';
import ErrorBoundary from './components/layout/ErrorBoundary';
import ChangePasswordModal from './components/auth/ChangePasswordModal';

// WS4 performance: route-level code-splitting keeps the initial bundle small
// (critical for mid-range Android over patchy data). Each page loads on demand.
const Browse = lazy(() => import('./pages/Browse'));
const ProviderDetail = lazy(() => import('./pages/ProviderDetail'));
const BookAppointment = lazy(() => import('./pages/BookAppointment'));
const MyBookings = lazy(() => import('./pages/MyBookings'));
const DashboardOverview = lazy(() => import('./pages/dashboard/DashboardOverview'));
const DashboardBookings = lazy(() => import('./pages/dashboard/DashboardBookings'));
const DashboardAvailability = lazy(() => import('./pages/dashboard/DashboardAvailability'));
const DashboardServices = lazy(() => import('./pages/dashboard/DashboardServices'));
const DashboardTeam = lazy(() => import('./pages/dashboard/DashboardTeam'));
const DashboardProfile = lazy(() => import('./pages/dashboard/DashboardProfile'));
const DashboardCalendar = lazy(() => import('./pages/dashboard/DashboardCalendar'));
const DashboardReports = lazy(() => import('./pages/dashboard/DashboardReports'));
const Login = lazy(() => import('./pages/Login'));
const Register = lazy(() => import('./pages/Register'));
const ForgotPassword = lazy(() => import('./pages/ForgotPassword'));
const Reschedule = lazy(() => import('./pages/Reschedule'));
const Profile = lazy(() => import('./pages/Profile'));
const AuditLog = lazy(() => import('./pages/AuditLog'));
const MasterConsole = lazy(() => import('./pages/MasterConsole'));
const Demo = lazy(() => import('./pages/Demo'));
const Privacy = lazy(() => import('./pages/Privacy'));
const Terms = lazy(() => import('./pages/Terms'));
const Support = lazy(() => import('./pages/Support'));
const NotFound = lazy(() => import('./pages/NotFound'));

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
  }, [pathname]);
  return null;
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, isAuthenticated, loading, refresh } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="fixed inset-0 flex items-center justify-center bg-background">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-secondary border-t-primary" />
      </div>
    );
  }

  if (!isAuthenticated || !user) {
    const returnTo = location.pathname + location.search;
    const query = returnTo && returnTo !== '/' ? `?returnTo=${encodeURIComponent(returnTo)}` : '';
    return <Navigate to={`/login${query}`} replace />;
  }

  return (
    <>
      {children}
      {user.mustChangePassword && (
        <ChangePasswordModal
          allowKeep={!user.usingDefaultPassword}
          onSuccess={() => void refresh()}
        />
      )}
    </>
  );
}

function RequireRole({ roles, children }: { roles: string[]; children: ReactNode }) {
  const { user } = useAuth();
  if (!user || (!roles.includes(user.role) && !(roles.includes('master') && user.originalRole === 'master'))) {
    return <Navigate to="/" replace />;
  }
  return <>{children}</>;
}

export default function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <AuthProvider>
          <BrowserRouter>
          <ScrollToTop />
          <Toaster position="top-right" richColors closeButton />
          <Suspense
            fallback={
              <div className="flex min-h-[60vh] items-center justify-center">
                <div className="h-8 w-8 animate-spin rounded-full border-4 border-secondary border-t-primary" />
              </div>
            }
          >
          <Routes>
            {/* Standalone Auth Pages */}
            <Route path="/login" element={<Login />} />
            <Route path="/register" element={<Register />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/reset-password" element={<ForgotPassword />} />

            {/* Public & Customer Browsing inside AppLayout */}
            <Route element={<AppLayout />}>
              <Route path="/" element={<Browse />} />
              <Route path="/providers/:id" element={<ProviderDetail />} />
              <Route path="/providers/:id/book" element={<BookAppointment />} />
              {/* P4′: public signed manage-link (token is the authentication) */}
              <Route path="/r/:token" element={<Reschedule />} />
              <Route path="/privacy" element={<Privacy />} />
              <Route path="/terms" element={<Terms />} />
              <Route path="/support" element={<Support />} />

              {/* Authenticated Customer, Business Provider & Governance Routes */}
              <Route
                path="/my-bookings"
                element={
                  <RequireAuth>
                    <MyBookings />
                  </RequireAuth>
                }
              />
              <Route
                path="/booking/:id/reschedule"
                element={
                  <RequireAuth>
                    <Reschedule />
                  </RequireAuth>
                }
              />
              <Route
                path="/dashboard"
                element={
                  <RequireAuth>
                    <DashboardOverview />
                  </RequireAuth>
                }
              />
              <Route
                path="/dashboard/bookings"
                element={
                  <RequireAuth>
                    <DashboardBookings />
                  </RequireAuth>
                }
              />
              <Route
                path="/dashboard/calendar"
                element={
                  <RequireAuth>
                    <DashboardCalendar />
                  </RequireAuth>
                }
              />
              <Route
                path="/dashboard/reports"
                element={
                  <RequireAuth>
                    <DashboardReports />
                  </RequireAuth>
                }
              />
              <Route
                path="/dashboard/availability"
                element={
                  <RequireAuth>
                    <DashboardAvailability />
                  </RequireAuth>
                }
              />
              <Route
                path="/dashboard/services"
                element={
                  <RequireAuth>
                    <DashboardServices />
                  </RequireAuth>
                }
              />
              <Route
                path="/dashboard/team"
                element={
                  <RequireAuth>
                    <DashboardTeam />
                  </RequireAuth>
                }
              />
              <Route
                path="/dashboard/profile"
                element={
                  <RequireAuth>
                    <DashboardProfile />
                  </RequireAuth>
                }
              />
              <Route
                path="/profile"
                element={
                  <RequireAuth>
                    <Profile />
                  </RequireAuth>
                }
              />
              <Route
                path="/audit"
                element={
                  <RequireAuth>
                    <RequireRole roles={['master', 'admin', 'manager']}>
                      <AuditLog />
                    </RequireRole>
                  </RequireAuth>
                }
              />
              <Route
                path="/master"
                element={
                  <RequireAuth>
                    <RequireRole roles={['master']}>
                      <MasterConsole />
                    </RequireRole>
                  </RequireAuth>
                }
              />
              <Route
                path="/demo"
                element={
                  <RequireAuth>
                    <RequireRole roles={['master']}>
                      <Demo />
                    </RequireRole>
                  </RequireAuth>
                }
              />
            </Route>

            <Route path="*" element={<NotFound />} />
          </Routes>
          </Suspense>
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
    </ErrorBoundary>
  );
}
