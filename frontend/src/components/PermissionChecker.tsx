import React from 'react';
import { useAuth } from '../contexts/AuthContext';
import { PERMISSIONS } from '../constants/permissions';

/** 旧式权限 key → 桌面树形权限点（domainPermissions）映射。 */
const LEGACY_KEY_TO_POINT: Record<string, string> = {
  'settings:smart_routing': 'settings.smartRouting',
  'settings:route_config': 'settings.routing',
  'settings:install_config': 'settings.install',
  'settings:system_config': 'settings.nameSeparator',
  'settings:oauth_server': 'settings.oauth',
  'settings:export_config': 'settings.export',
};

/** 桌面多用户体系：旧式 key 映射到权限点后按前缀规则判定 domainPermissions。 */
const hasDomainPermission = (
  user: { domainPermissions?: string[] } | null | undefined,
  legacyKey: string,
): boolean => {
  const point = LEGACY_KEY_TO_POINT[legacyKey];
  if (!point) return false;
  const list = user?.domainPermissions;
  if (!Array.isArray(list)) return false;
  return list.some((k) => k === point || k.startsWith(`${point}.`));
};

interface PermissionCheckerProps {
  permissions: string | string[];
  fallback?: React.ReactNode;
  children: React.ReactNode;
}

/**
 * Permission checker component for conditional rendering
 * @param permissions Required permissions, supports single permission string or permission array
 * @param fallback Content to show when permission is denied, defaults to null
 * @param children Content to show when permission is granted
 */
export const PermissionChecker: React.FC<PermissionCheckerProps> = ({
  permissions,
  fallback = null,
  children,
}) => {
  const hasPermission = usePermissionCheck(permissions);

  return hasPermission ? <>{children}</> : <>{fallback}</>;
};

/**
 * Permission check hook
 * @param requiredPermissions Permissions to check
 * @returns Whether user has permission
 */
export const usePermissionCheck = (requiredPermissions: string | string[]): boolean => {
  const { auth } = useAuth();

  if (!auth.isAuthenticated || !auth.user) {
    return false;
  }

  const userPermissions = Array.isArray(auth.user.permissions) ? auth.user.permissions : [];

  // If user has '*' permission, they have all permissions
  if (userPermissions.includes('*')) {
    return true;
  }

  // If user is admin, they have all permissions by default.
  // MUST run before the USERS_MANAGE special-case: the desktop backend never
  // issues a `permissions` array (no per-user permission system), so requiring
  // the literal 'x' grant would hide user management from every admin.
  if (auth.user.isAdmin) {
    return true;
  }

  if (
    requiredPermissions === PERMISSIONS.USERS_MANAGE &&
    !userPermissions.includes(PERMISSIONS.USERS_MANAGE)
  ) {
    return false;
  }

  // 桌面多用户体系：后端签发的是树形权限点（domainPermissions），旧式
  // 'settings:xxx' key 需映射到对应权限点后用前缀规则判定，否则非 admin
  // 在分区组件内层的 PermissionChecker 处恒被拒（页面级 showSec* 已放行，
  // 分区却渲染成 null——菜单与权限配置不一致的根因）。
  const hasDomain = (legacyKey: string) => hasDomainPermission(auth.user, legacyKey);

  // Normalize required permissions to array
  const permissionsToCheck = Array.isArray(requiredPermissions)
    ? requiredPermissions
    : [requiredPermissions];

  // Check if user has any of the required permissions
  return permissionsToCheck.some(permission =>
    userPermissions.includes(permission) || hasDomain(permission)
  );
};

/**
 * Permission check hook - requires all permissions
 * @param requiredPermissions Array of permissions to check
 * @returns Whether user has all permissions
 */
export const usePermissionCheckAll = (requiredPermissions: string[]): boolean => {
  const { auth } = useAuth();

  if (!auth.isAuthenticated || !auth.user) {
    return false;
  }

  const userPermissions = Array.isArray(auth.user.permissions) ? auth.user.permissions : [];

  // If user has '*' permission, they have all permissions
  if (userPermissions.includes('*')) {
    return true;
  }

  // If user is admin, they have all permissions by default
  if (auth.user.isAdmin) {
    return true;
  }

  // Check if user has all required permissions
  return requiredPermissions.every(permission =>
    userPermissions.includes(permission) || hasDomainPermission(auth.user, permission)
  );
};

export default PermissionChecker;
