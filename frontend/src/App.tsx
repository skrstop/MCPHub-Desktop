import React, { Suspense, lazy } from 'react';
import { BrowserRouter as Router, Route, Routes, Navigate, useParams } from 'react-router-dom';
import i18n from './i18n';
import { AuthProvider } from './contexts/AuthContext';
import { ToastProvider } from './contexts/ToastContext';
import { ThemeProvider } from './contexts/ThemeContext';
import { ServerProvider } from './contexts/ServerContext';
import { GroupProvider } from './contexts/GroupContext';
import { ServerInstallProgressProvider } from './contexts/ServerInstallProgressContext';
import { SettingsProvider } from './contexts/SettingsContext';
import { BuiltinDataProvider } from './contexts/BuiltinDataContext';
import { RagDataProvider } from './hooks/useRagData';
import { SkillDataProvider } from './hooks/useSkillData';
import MainLayout from './layouts/MainLayout';
import ProtectedRoute from './components/ProtectedRoute';
import { getFrontendExtensionRoutes } from './extensions/registry';
import AppLoading from './components/ui/AppLoading';
import { HttpServerStatusProvider } from './components/HttpServerStatusListener';
import { UpdateCheckProvider } from './contexts/UpdateCheckContext';
import {
  canManageSkills,
  canManageUsers,
  canViewActivity,
  canViewSystemLogs,
} from './utils/navigationPermissions';

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; error: unknown }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null };
  }
  static getDerivedStateFromError(error: unknown) {
    return { hasError: true, error };
  }
  componentDidCatch(error: unknown, info: React.ErrorInfo) {
    console.error('[AppErrorBoundary] Caught render error:', error, info);
  }
  render() {
    if (this.state.hasError) {
      return (
        <div style={{ padding: 32, color: '#fff', background: '#111827', minHeight: '100vh' }}>
          <h2>{i18n.t('common.somethingWentWrong')}</h2>
          <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, opacity: 0.7 }}>
            {String(this.state.error)}
          </pre>
        </div>
      );
    }
    return this.props.children;
  }
}
import EmbeddingSyncAlertListener from './components/EmbeddingSyncAlertListener';
import NativeMenuNavListener from './contexts/NativeMenuNavListener';
import { getBasePath } from './utils/runtime';

const LoginPage = lazy(() => import('./pages/LoginPage'));
const DashboardPage = lazy(() => import('./pages/Dashboard'));
const ServersPage = lazy(() => import('./pages/ServersPage'));
const GroupsPage = lazy(() => import('./pages/GroupsPage'));
const UsersPage = lazy(() => import('./pages/UsersPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const MarketPage = lazy(() => import('./pages/MarketPage'));
const LogsPage = lazy(() => import('./pages/LogsPage'));
const ActivityPage = lazy(() => import('./pages/ActivityPage'));
const PromptsPage = lazy(() => import('./pages/PromptsPage'));
const ResourcesPage = lazy(() => import('./pages/ResourcesPage'));
const SkillsPage = lazy(() => import('./pages/SkillsPage'));
const RagPage = lazy(() => import('./pages/RagPage'));
const DecisionPage = lazy(() => import('./pages/DecisionPage'));

// Helper component to redirect legacy cloud server routes to the local market page
const CloudRedirect: React.FC = () => {
  const { serverName } = useParams<{ serverName: string }>();
  return <Navigate to={`/market/${serverName}`} replace />;
};

const RouteFallback: React.FC = () => <AppLoading fullScreen />;

function App() {
  const basename = getBasePath();
  const extensionRoutes = getFrontendExtensionRoutes();
  return (
    <AppErrorBoundary>
    <ThemeProvider>
      <AuthProvider>
        <UpdateCheckProvider>
        <ServerProvider>
          <GroupProvider>
          <ServerInstallProgressProvider>
          <ToastProvider>
            <HttpServerStatusProvider>
            <SettingsProvider>
            <BuiltinDataProvider>
              <SkillDataProvider>
              <RagDataProvider>
              <Router basename={basename}>
                <EmbeddingSyncAlertListener />
                <NativeMenuNavListener />
                <Routes>
                  {/* 公共路由 */}
                  <Route
                    path="/login"
                    element={
                      <Suspense fallback={<RouteFallback />}>
                        <LoginPage />
                      </Suspense>
                    }
                  />

                  {/* 受保护的路由，使用 MainLayout 作为布局容器 */}
                  <Route element={<ProtectedRoute />}>
                    <Route element={<MainLayout />}>
                      <Route path="/" element={<DashboardPage />} />
                      <Route path="/servers" element={<ServersPage />} />
                      <Route path="/groups" element={<GroupsPage />} />
                      <Route path="/prompts" element={<PromptsPage />} />
                      <Route path="/resources" element={<ResourcesPage />} />
                      <Route path="/market" element={<MarketPage />} />
                      <Route path="/market/:serverName" element={<MarketPage />} />
                      {/* Legacy cloud routes redirect to the local market page */}
                      <Route path="/cloud" element={<Navigate to="/market" replace />} />
                      <Route path="/cloud/:serverName" element={<CloudRedirect />} />
                      <Route path="/settings" element={<SettingsPage />} />

                      {/* Routes registered by optional frontend extensions (origin #1658) */}
                      {extensionRoutes.map((route) => (
                        <Route
                          key={`extension:${route.path}`}
                          element={<ProtectedRoute canAccess={route.canAccess} />}
                        >
                          <Route path={route.path} element={<route.component />} />
                        </Route>
                      ))}

                      {/* Admin / permission-gated routes */}
                      <Route element={<ProtectedRoute canAccess={canManageSkills} />}>
                        <Route path="/skills" element={<SkillsPage />} />
                      </Route>
                      <Route element={<ProtectedRoute canAccess={canManageUsers} />}>
                        <Route path="/users" element={<UsersPage />} />
                      </Route>
                      <Route element={<ProtectedRoute canAccess={canViewSystemLogs} />}>
                        <Route path="/logs" element={<LogsPage />} />
                      </Route>
                      <Route element={<ProtectedRoute canAccess={canViewActivity} />}>
                        <Route path="/activity" element={<ActivityPage />} />
                      </Route>
                      <Route path="/rag" element={<RagPage />} />
                      <Route path="/decision" element={<DecisionPage />} />
                    </Route>
                  </Route>

                  {/* 未匹配的路由重定向到首页 */}
                  <Route path="*" element={<Navigate to="/" />} />
                </Routes>
              </Router>
              </RagDataProvider>
              </SkillDataProvider>
            </BuiltinDataProvider>
            </SettingsProvider>
            </HttpServerStatusProvider>
          </ToastProvider>
          </ServerInstallProgressProvider>
          </GroupProvider>
        </ServerProvider>
        </UpdateCheckProvider>
      </AuthProvider>
    </ThemeProvider>
    </AppErrorBoundary>
  );
}

export default App;
