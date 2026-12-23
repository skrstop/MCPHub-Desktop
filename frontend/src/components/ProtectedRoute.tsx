import React from 'react';
import { Link, Navigate, Outlet } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import AppLoading from './ui/AppLoading';
import type { NavigationUser } from '../utils/navigationPermissions';

interface ProtectedRouteProps {
  redirectPath?: string;
  canAccess?: (user: NavigationUser) => boolean;
  unauthorizedRedirectPath?: string;
}

/** #1678：无权限落地提示页（不再静默跳转）。独立受控组件，自取 t。 */
const NoAccessNotice: React.FC = () => {
  const { t } = useTranslation();
  return (
    <div className="hub-card" style={{ maxWidth: 480, margin: '80px auto', textAlign: 'center' }}>
      <h2>{t('common.noAccess')}</h2>
      <p>{t('common.noAccessHint')}</p>
      <Link className="hub-btn" to="/">{t('common.backToDashboard')}</Link>
    </div>
  );
};

const ProtectedRoute: React.FC<ProtectedRouteProps> = ({
  redirectPath = '/login',
  canAccess,
  unauthorizedRedirectPath,
}) => {
  const { auth } = useAuth();

  if (auth.loading) {
    return <AppLoading fullScreen />;
  }

  if (!auth.isAuthenticated) {
    return <Navigate to={redirectPath} replace />;
  }

  if (canAccess && !canAccess(auth.user)) {
    // 显式传入 unauthorizedRedirectPath 时保持跳转语义（扩展路由），
    // 否则渲染落地提示页（#1678）。
    if (unauthorizedRedirectPath) {
      return <Navigate to={unauthorizedRedirectPath} replace />;
    }
    return <NoAccessNotice />;
  }

  return <Outlet />;
};

export default ProtectedRoute;
