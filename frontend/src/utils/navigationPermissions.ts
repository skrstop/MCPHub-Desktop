import { hasPermissionPoint, type UserLike } from './domainAccess';

export type NavigationUser = UserLike;

/**
 * 路由守卫与侧边栏菜单必须同源：菜单按树形权限点显隐（domainAccess），
 * 守卫若只认 isAdmin，非 admin 点菜单会被重定向回仪表盘（菜单与页面不一致）。
 * 持有父节点（如 'logs'）或叶子（'logs.view'）任一即放行。
 */
const hasAnyPoint = (user: NavigationUser, ...keys: string[]): boolean =>
  !!user && keys.some((k) => hasPermissionPoint(user, undefined, k));

export const canViewSystemLogs = (user: NavigationUser): boolean =>
  hasAnyPoint(user, 'logs', 'logs.view');

export const canViewActivity = (user: NavigationUser): boolean =>
  hasAnyPoint(user, 'activity', 'activity.view');

export const canManageSkills = (user: NavigationUser): boolean =>
  hasAnyPoint(user, 'skills', 'skills.view');

export const canManageUsers = (user: NavigationUser): boolean =>
  // Desktop backend never issues a `permissions` array — admin alone is
  // sufficient (parity with usePermissionCheck's admin fallback).
  Boolean(user?.isAdmin);
