import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink } from 'react-router';
import {
  LayoutGrid,
  Server as ServerIcon,
  Users as UsersIcon,
  Store,
  Route as RouteIcon,
  Settings as SettingsIcon,
  FileText,
  MessageSquare,
  Activity,
  ScrollText,
  Wrench,
  Library,
  BrainCircuit,
  Puzzle,
  Gauge,
  X,
} from 'lucide-react';
import SystemResourceDialog from '@/components/ui/SystemResourceDialog';
import { useAuth } from '@/contexts/AuthContext';
import { useSettingsData } from '@/hooks/useSettingsData';
import { useBranding } from '@/contexts/BrandingContext';
import { useServerContext } from '@/contexts/ServerContext';
import { useBuiltinData } from '@/contexts/BuiltinDataContext';
import { useGroupData } from '@/hooks/useGroupData';
import { useSkillData } from '@/hooks/useSkillData';
import { useRagData } from '@/hooks/useRagData';
import { isTauri } from '@/utils/tauriClient';
import { canViewActivity } from '@/utils/navigationPermissions';
import { useDomainAccess } from '@/utils/domainAccess';
import { usePermissionCheck } from '../PermissionChecker';
import { PERMISSIONS } from '@/constants/permissions';
import UserProfileMenu from '@/components/ui/UserProfileMenu';
import BrandLogo from '@/components/ui/BrandLogo';
import { checkActivityAvailable } from '@/services/activityService';
import {
  getFrontendExtensionNavItems,
  type FrontendExtensionIconProps,
} from '@/extensions/registry';

interface SidebarProps {
  collapsed: boolean;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
}

interface MenuItem {
  path: string;
  label: string;
  icon: React.ReactNode;
  badge?: string | number;
  beta?: boolean;
  end?: boolean;
  /** 弹框类菜单项（无路由）：提供 onClick 时渲染 button 而非 NavLink。 */
  onClick?: () => void;
}

/** 上游 #1658：扩展注册的侧栏项（labelKey 翻译 + 可选自定义图标/可见性检查）。 */
const extensionMenuItems = (t: (key: string) => string): MenuItem[] =>
  getFrontendExtensionNavItems()
    .filter((item) => {
      // Built-in collision guard: an extension can never shadow a core page.
      const corePaths = new Set([
        '/', '/servers', '/groups', '/prompts', '/resources', '/skills', '/rag',
        '/decision', '/market', '/users', '/activity', '/logs', '/settings',
      ]);
      return !corePaths.has(item.path);
    })
    .map((item) => {
      const IconComponent: React.ComponentType<FrontendExtensionIconProps> | undefined = item.icon;
      return {
        path: item.path,
        label: t(item.labelKey),
        icon: IconComponent ? (
          <IconComponent className="h-4 w-4" aria-hidden="true" />
        ) : (
          <Puzzle className="h-4 w-4" />
        ),
        end: item.end,
      };
    });

const Sidebar: React.FC<SidebarProps> = ({ collapsed, mobileOpen = false, onCloseMobile }) => {
  const { t } = useTranslation();
  const [showResource, setShowResource] = useState(false);
  const { dashboardTitle } = useBranding();
  const { auth } = useAuth();
  const { allServers } = useServerContext();
  const { groups } = useGroupData();
  const { skills } = useSkillData();
  const { ragDocs } = useRagData();
  const { prompts, resources } = useBuiltinData();
  const [activityAvailable, setActivityAvailable] = useState(false);

  const appVersion = import.meta.env.PACKAGE_VERSION as string;
  const userCanViewActivity = canViewActivity(auth.user);

  useEffect(() => {
    if (!userCanViewActivity) {
      setActivityAvailable(false);
      return;
    }

    let active = true;
    checkActivityAvailable()
      .then((available) => {
        if (active) {
          setActivityAvailable(available);
        }
      })
      .catch(() => {
        if (active) {
          setActivityAvailable(false);
        }
      });

    return () => {
      active = false;
    };
  }, [userCanViewActivity]);

  // Hook must be called UNCONDITIONALLY: short-circuiting it behind
  // auth.user?.isAdmin changes hook call order between renders (auth.user is
  // null on first render, flips to a value after the auth request resolves)
  // → React throws "Rendered more hooks than during the previous render".
  const hasManageUsersPermission = usePermissionCheck(PERMISSIONS.USERS_MANAGE);
  // 多用户体系关闭（含免登录模式的同步关闭）时不提供用户管理入口。
  const { routingConfig } = useSettingsData();
  const multiUserActive = !!routingConfig?.multiUser && !routingConfig?.skipAuth;
  const userCanManageUsers =
    !!auth.user?.isAdmin && hasManageUsersPermission && multiUserActive;

  // 多用户体系：按功能域权限显隐菜单（admin/免登录恒为 rw）。
  // Hooks must be called UNCONDITIONALLY (see comment above).
  const serversAccess = useDomainAccess('servers');
  const groupsAccess = useDomainAccess('groups');
  const promptsAccess = useDomainAccess('prompts');
  const resourcesAccess = useDomainAccess('resources');
  const skillsAccess = useDomainAccess('skills');
  const ragAccess = useDomainAccess('rag');
  const decisionAccess = useDomainAccess('decision');
  const logsAccess = useDomainAccess('logs');
  const activityAccess = useDomainAccess('activity');
  const settingsAccess = useDomainAccess('settings');
  const marketAccess = useDomainAccess('market');

  const workspaceItems: MenuItem[] = [
    { path: '/', label: t('nav.dashboard'), icon: <LayoutGrid className="h-4 w-4" />, end: true },
    ...(serversAccess.canRead
      ? [{
          path: '/servers',
          label: t('nav.servers'),
          icon: <ServerIcon className="h-4 w-4" />,
          badge: allServers.length || undefined,
        }]
      : []),
    ...(groupsAccess.canRead
      ? [{
          path: '/groups',
          label: t('nav.groups'),
          icon: <RouteIcon className="h-4 w-4" />,
          badge: groups.length || undefined,
        }]
      : []),
    ...(promptsAccess.canRead
      ? [{ path: '/prompts', label: t('nav.prompts'), icon: <MessageSquare className="h-4 w-4" />, badge: prompts.length || undefined }]
      : []),
    ...(resourcesAccess.canRead
      ? [{ path: '/resources', label: t('nav.resources'), icon: <FileText className="h-4 w-4" />, badge: resources.length || undefined }]
      : []),
    ...(skillsAccess.canRead
      ? [{ path: '/skills', label: t('nav.skills'), icon: <Wrench className="h-4 w-4" />, badge: skills.length || undefined }]
      : []),
    ...(ragAccess.canRead
      ? [{ path: '/rag', label: t('nav.rag'), icon: <Library className="h-4 w-4" />, badge: ragDocs.length || undefined, beta: true }]
      : []),
    ...(isTauri() && decisionAccess.canRead
      ? [{ path: '/decision', label: t('nav.decision'), icon: <BrainCircuit className="h-4 w-4" />, beta: true }]
      : []),
    ...(marketAccess.canRead
      ? [{ path: '/market', label: t('nav.market'), icon: <Store className="h-4 w-4" /> }]
      : []),
    // 上游 #1658：扩展注册的侧栏项（canAccess 在路由层由 ProtectedRoute 把关，
    // 这里仅做内置路径冲突过滤）。
    ...extensionMenuItems(t),
  ];

  const systemItems: MenuItem[] = [
    ...(userCanManageUsers
      ? [{ path: '/users', label: t('nav.users'), icon: <UsersIcon className="h-4 w-4" /> }]
      : []),
    ...(activityAvailable && activityAccess.canRead
      ? [{ path: '/activity', label: t('nav.activity'), icon: <Activity className="h-4 w-4" /> }]
      : []),
    ...(logsAccess.canRead
      ? [{ path: '/logs', label: t('nav.logs'), icon: <ScrollText className="h-4 w-4" /> }]
      : []),
    // 系统资源占用（弹框，位于设置菜单上面）。
    {
      path: '__system_resource__',
      label: t('nav.systemResource'),
      icon: <Gauge className="h-4 w-4" />,
      onClick: () => setShowResource(true),
    },
    ...(settingsAccess.canRead
      ? [{ path: '/settings', label: t('nav.settings'), icon: <SettingsIcon className="h-4 w-4" /> }]
      : []),
  ];

  // Mobile drawer is always rendered in expanded mode so labels remain readable.
  const isCompact = collapsed && !mobileOpen;

  const renderItem = (item: MenuItem) => {
    const label = item.label;
    const badge = item.badge;
    const tooltip = badge != null ? `${label} (${badge})` : label;

    // 弹框类菜单项（如系统资源占用）：button 代替 NavLink，样式与导航项一致。
    if (item.onClick) {
      return (
        <button
          key={item.path}
          type="button"
          onClick={() => {
            item.onClick?.();
            onCloseMobile?.();
          }}
          title={isCompact ? tooltip : undefined}
          aria-label={isCompact ? tooltip : undefined}
          className={
            'group flex items-center gap-2.5 rounded-md text-[13.5px] transition-colors text-[var(--hub-ink-2)] hover:bg-[var(--hub-surface-hover)] hover:text-[var(--hub-ink)] ' +
            (isCompact ? 'justify-center px-2 py-2' : 'px-2.5 py-1.5')
          }
        >
          <span className="text-[var(--hub-ink-3)] group-hover:text-[var(--hub-ink-2)] flex-shrink-0">
            {item.icon}
          </span>
          {!isCompact && <span className="truncate">{label}</span>}
        </button>
      );
    }

    return (
      <NavLink
        key={item.path}
        to={item.path}
        end={item.end}
        onClick={onCloseMobile}
        title={isCompact ? tooltip : undefined}
        aria-label={isCompact ? tooltip : undefined}
        className={({ isActive }) =>
          [
            'group flex items-center gap-2.5 rounded-md text-[13.5px] transition-colors',
            isCompact ? 'justify-center px-2 py-2' : 'px-2.5 py-1.5',
            isActive
              ? 'bg-[var(--hub-surface)] font-medium text-[var(--hub-ink)] ring-1 ring-inset ring-[var(--hub-line)]'
              : 'text-[var(--hub-ink-2)] hover:bg-[var(--hub-surface-hover)] hover:text-[var(--hub-ink)]',
          ].join(' ')
        }
      >
        {({ isActive }) => (
          <>
            <span
              className={
                isActive
                  ? 'text-[var(--hub-ink)] flex-shrink-0'
                  : 'text-[var(--hub-ink-3)] group-hover:text-[var(--hub-ink-2)] flex-shrink-0'
              }
            >
              {item.icon}
            </span>
            {!isCompact && (
              <>
                <span className="truncate">{label}</span>
                {item.beta && (
                  <span className="ml-1 inline-flex flex-shrink-0 items-center rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-700 dark:border-amber-700/60 dark:bg-amber-900/20 dark:text-amber-300">
                    {t('nav.beta')}
                  </span>
                )}
                {badge != null && (
                  <span className="ml-auto hub-mono hub-num text-[11px] text-[var(--hub-ink-3)]">
                    {badge}
                  </span>
                )}
              </>
            )}
          </>
        )}
      </NavLink>
    );
  };

  return (
    <>
      {mobileOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/35 backdrop-blur-[1px] md:hidden"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}

      <aside
        aria-label={t('nav.workspace')}
        className={[
          'flex flex-col h-full shrink-0 transition-[width,translate] duration-200 ease-out',
          'bg-[var(--hub-bg-2)] border-e border-[var(--hub-line)]',
          'fixed inset-y-0 start-0 z-40 w-[248px] shadow-xl md:static md:z-auto md:shadow-none',
          mobileOpen
            ? 'max-md:translate-x-0'
            : 'max-md:-translate-x-full rtl:max-md:translate-x-full',
          collapsed ? 'md:w-14' : 'md:w-[232px]',
        ].join(' ')}
      >
        {/* Brand */}
        <div
          className={
            'flex items-center gap-2 ' +
            (isCompact ? 'px-2 py-3 justify-center' : 'px-3.5 py-3 justify-between')
          }
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <BrandLogo
              kind="logo"
              className="relative grid shrink-0 h-7 w-7 rounded-md"
            />
            {!isCompact && (
              <div className="flex flex-wrap items-baseline gap-x-1.5 min-w-0">
                <span className="font-semibold tracking-tight text-[var(--hub-ink)] break-words min-w-0 max-w-full">
                  {dashboardTitle}
                </span>
              </div>
            )}
          </div>

          {mobileOpen && (
            <button
              type="button"
              onClick={onCloseMobile}
              className="hub-icon-btn sm md:hidden shrink-0"
              aria-label={t('app.closeButton')}
            >
              <X size={15} aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="flex-1 overflow-y-auto pb-2">
          {!isCompact && <div className="hub-sect px-3 pt-2 pb-1.5">{t('nav.workspace')}</div>}
          <nav aria-label={t('nav.workspace')} className={'flex flex-col gap-px ' + (isCompact ? 'px-1.5' : 'px-2')}>
            {workspaceItems.map(renderItem)}
          </nav>

          {!isCompact && <div className="hub-sect px-3 pt-3 pb-1.5">{t('nav.system')}</div>}
          <nav aria-label={t('nav.system')} className={'flex flex-col gap-px ' + (isCompact ? 'px-1.5 mt-1' : 'px-2')}>
            {systemItems.map(renderItem)}
          </nav>
        </div>

        {showResource && <SystemResourceDialog onClose={() => setShowResource(false)} />}

        <div className="p-2.5 border-t border-[var(--hub-line)]">
          <UserProfileMenu collapsed={isCompact} version={appVersion} onNavigate={onCloseMobile} />
        </div>
      </aside>
    </>
  );
};

export default Sidebar;
