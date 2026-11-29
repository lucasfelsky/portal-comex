import { Suspense, lazy } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import AppLayout from './components/AppLayout'
import ProtectedRoute from './components/ProtectedRoute'
import { NotificationsProvider } from './contexts/NotificationsContext'
import { UnsavedChangesProvider } from './contexts/UnsavedChangesContext'
function lazyWithRetry(importPage, pageKey) {
  return lazy(async () => {
    try {
      const page = await importPage()

      if (typeof window !== 'undefined') {
        window.sessionStorage.removeItem(`sq-comex-lazy-retry:${pageKey}`)
      }

      return page
    } catch (error) {
      if (typeof window === 'undefined') {
        throw error
      }

      const retryStorageKey = `sq-comex-lazy-retry:${pageKey}`
      const hasRetried = window.sessionStorage.getItem(retryStorageKey) === 'true'

      if (hasRetried) {
        window.sessionStorage.removeItem(retryStorageKey)
        throw error
      }

      window.sessionStorage.setItem(retryStorageKey, 'true')
      window.location.reload()

      return new Promise(() => {})
    }
  })
}

const AdminPage = lazyWithRetry(() => import('./pages/AdminLayout'), 'admin-page')
const AdminForecastPage = lazyWithRetry(() => import('./pages/AdminForecastPage'), 'admin-forecast-page')
const AdminUsersPanel = lazyWithRetry(() => import('./features/admin/AdminUsersPanel'), 'admin-users-panel')
const AdminAnnouncementsPanel = lazyWithRetry(() => import('./features/admin/AdminAnnouncementsPanel'), 'admin-announcements-panel')
const AdminBarStatusPanel = lazyWithRetry(() => import('./features/admin/AdminBarStatusPanel'), 'admin-bar-panel')
const AdminSupportPanel = lazyWithRetry(() => import('./features/admin/AdminSupportPanel'), 'admin-support-panel')
const AdminLeadTimePanel = lazyWithRetry(() => import('./features/admin/AdminLeadTimePanel'), 'admin-lead-time-panel')
const AdminCargoReportRecipientsPanel = lazyWithRetry(
  () => import('./features/admin/AdminCargoReportRecipientsPanel'),
  'admin-cargo-report-panel'
)
const ControlListPage = lazyWithRetry(() => import('./features/controle/ControlListPage'), 'control-list-page')
const ControlDetailPage = lazyWithRetry(() => import('./features/controle/ControlDetailPage'), 'control-detail-page')
const ControlImportPage = lazyWithRetry(() => import('./features/controle/ControlImportPage'), 'control-import-page')
const ControlWashesPage = lazyWithRetry(() => import('./features/controle/ControlWashesPage'), 'control-washes-page')
const ControlPrazosPage = lazyWithRetry(() => import('./features/controle/ControlPrazosPage'), 'control-prazos-page')
const ControlAnalisesPage = lazyWithRetry(() => import('./features/controle/ControlAnalisesPage'), 'control-analises-page')
const AdminControlParametersPanel = lazyWithRetry(
  () => import('./features/admin/AdminControlParametersPanel'),
  'admin-control-parameters-panel'
)
const DashboardPage = lazyWithRetry(() => import('./pages/DashboardPage'), 'dashboard-page')
const LoginPage = lazyWithRetry(() => import('./pages/LoginPage'), 'login-page')
const NewsPage = lazyWithRetry(() => import('./pages/NewsPage'), 'news-page')
const NotificationsPage = lazyWithRetry(() => import('./pages/NotificationsPage'), 'notifications-page')
const PendingApprovalPage = lazyWithRetry(
  () => import('./pages/PendingApprovalPage'),
  'pending-approval-page'
)
const ProcessesPage = lazyWithRetry(() => import('./pages/ProcessesPage'), 'processes-page')
const MenuPage = lazyWithRetry(() => import('./pages/MenuPage'), 'menu-page')
const ConferencePage = lazyWithRetry(() => import('./pages/ConferencePage'), 'conference-page')
const VerifyEmailPage = lazyWithRetry(() => import('./pages/VerifyEmailPage'), 'verify-email-page')
const NotFoundPage = lazyWithRetry(() => import('./pages/NotFoundPage'), 'not-found-page')
const DebugClaimsPage = lazyWithRetry(() => import('./pages/DebugClaimsPage'), 'debug-claims-page')

function PageLoader() {
  return (
    <div className="auth-screen">
      <div className="auth-card">
        <strong>Carregando tela</strong>
        <p>Montando os módulos necessários para a rota atual.</p>
      </div>
    </div>
  )
}

export default function App() {
  return (
    <Suspense fallback={<PageLoader />}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/verificar-email" element={<VerifyEmailPage />} />
        <Route path="/aguardando-aprovacao" element={<PendingApprovalPage />} />
        <Route path="/debug/claims" element={<DebugClaimsPage />} />
        <Route
          element={
            <ProtectedRoute>
              <UnsavedChangesProvider>
                <NotificationsProvider>
                  <AppLayout />
                </NotificationsProvider>
              </UnsavedChangesProvider>
            </ProtectedRoute>
          }
        >
          <Route index element={<DashboardPage />} />
          <Route path="/news" element={<NewsPage />} />
          <Route path="/processos" element={<ProcessesPage />} />
          <Route path="/notifications" element={<NotificationsPage />} />
          <Route path="/menu" element={<MenuPage />} />
          <Route path="/conferencia" element={<ConferencePage />} />
          <Route
            path="/controle"
            element={
              <ProtectedRoute requireRole="admin">
                <ControlListPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/controle/importar"
            element={
              <ProtectedRoute requireRole="admin">
                <ControlImportPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/prazos"
            element={
              <ProtectedRoute requireRole="admin">
                <ControlPrazosPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/analises"
            element={
              <ProtectedRoute requireRole="admin">
                <ControlAnalisesPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/lavacoes"
            element={
              <ProtectedRoute requireRole="admin">
                <ControlWashesPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/controle/:controlId"
            element={
              <ProtectedRoute requireRole="admin">
                <ControlDetailPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin"
            element={
              <ProtectedRoute requireRole="admin">
                <AdminPage />
              </ProtectedRoute>
            }
          >
            <Route index element={<Navigate to="/admin/usuarios" replace />} />
            <Route path="usuarios" element={<AdminUsersPanel />} />
            <Route path="comunicados" element={<AdminAnnouncementsPanel />} />
            <Route path="barra" element={<AdminBarStatusPanel />} />
            <Route path="previsoes" element={<AdminForecastPage />} />
            <Route path="lead-time" element={<AdminLeadTimePanel />} />
            <Route path="suporte" element={<AdminSupportPanel />} />
            <Route path="relatorio-carga" element={<AdminCargoReportRecipientsPanel />} />
            <Route path="controle-parametros" element={<AdminControlParametersPanel />} />
          </Route>
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </Suspense>
  )
}
