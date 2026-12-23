import { hasPermissionPoint, type UserLike } from './domainAccess';

export type NavigationUser = UserLike;

/**
 * 路由守卫与侧边栏菜单必须同源：菜单按树形权限点显隐（domainAccess），
 * 守卫若只认 isAdmin，非 admin 点菜单会被重定向回仪表盘（菜单与页面不一致）。
 * 持有父节点（如 'logs'）或叶子（'logs.view'）任一即放行。
 * 7 目录路由守卫与 Sidebar 菜单同源（#1678 摘取）。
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

// #1678：7 个目录路由守卫（与 Sidebar 菜单同源）。守卫面 fail-closed：
// user == null → false（hasAnyPoint 前置 !!user 短路）；档案存在但
// domainPermissions 缺失/空 → false（hasPermissionPoint 的 `if (!list) return false`）。
// domainAccess 里 `if (!user) return true` 的 fail-open 只对视觉层成立，经
// hasAnyPoint 不可达。prompts/resources 权限树只有 *.manage 叶子，故点名 manage 叶。
export const canViewServers = (user: NavigationUser): boolean => hasAnyPoint(user, 'servers', 'servers.view');
export const canViewGroups = (user: NavigationUser): boolean => hasAnyPoint(user, 'groups', 'groups.view');
export const canViewPrompts = (user: NavigationUser): boolean => hasAnyPoint(user, 'prompts', 'prompts.manage');
export const canViewResources = (user: NavigationUser): boolean => hasAnyPoint(user, 'resources', 'resources.manage');
export const canViewMarket = (user: NavigationUser): boolean => hasAnyPoint(user, 'market', 'market.view');
export const canViewRag = (user: NavigationUser): boolean => hasAnyPoint(user, 'rag', 'rag.view');
export const canViewDecision = (user: NavigationUser): boolean => hasAnyPoint(user, 'decision', 'decision.view');
