import { useAuth } from '@/contexts/AuthContext';

/**
 * 权限点树（多用户体系）：父节点 = 菜单，子节点 = 功能点，可多层。
 * 勾选父节点 = 授予整棵子树（写入父 key）；勾选子节点 = 仅该功能点。
 * 后端 require_access 规则：持有 point 或任意 point.* 子 key 即放行。
 */

export interface PermNode {
  key: string;
  labelKey: string;
  children?: PermNode[];
}

/** 权限点树（labelKey 见 locales users.perm.tree.*）。 */
export const PERMISSION_TREE: PermNode[] = [
  { key: 'dashboard', labelKey: 'users.perm.tree.dashboard' },
  {
    key: 'servers',
    labelKey: 'users.perm.tree.servers',
    children: [
      { key: 'servers.view', labelKey: 'users.perm.tree.serversView' },
      { key: 'servers.manage', labelKey: 'users.perm.tree.serversManage' },
      { key: 'servers.tools', labelKey: 'users.perm.tree.serversTools' },
      { key: 'servers.call', labelKey: 'users.perm.tree.serversCall' },
    ],
  },
  {
    key: 'groups',
    labelKey: 'users.perm.tree.groups',
    children: [
      { key: 'groups.view', labelKey: 'users.perm.tree.groupsView' },
      { key: 'groups.manage', labelKey: 'users.perm.tree.groupsManage' },
    ],
  },
  { key: 'prompts', labelKey: 'users.perm.tree.prompts', children: [{ key: 'prompts.manage', labelKey: 'users.perm.tree.promptsManage' }] },
  { key: 'resources', labelKey: 'users.perm.tree.resources', children: [{ key: 'resources.manage', labelKey: 'users.perm.tree.resourcesManage' }] },
  {
    key: 'skills',
    labelKey: 'users.perm.tree.skills',
    children: [
      { key: 'skills.view', labelKey: 'users.perm.tree.skillsView' },
      { key: 'skills.manage', labelKey: 'users.perm.tree.skillsManage' },
    ],
  },
  {
    key: 'rag',
    labelKey: 'users.perm.tree.rag',
    children: [
      { key: 'rag.view', labelKey: 'users.perm.tree.ragView' },
      { key: 'rag.manage', labelKey: 'users.perm.tree.ragManage' },
    ],
  },
  {
    key: 'decision',
    labelKey: 'users.perm.tree.decision',
    children: [
      { key: 'decision.view', labelKey: 'users.perm.tree.decisionView' },
      { key: 'decision.manage', labelKey: 'users.perm.tree.decisionManage' },
    ],
  },
  {
    key: 'market',
    labelKey: 'users.perm.tree.market',
    children: [
      { key: 'market.view', labelKey: 'users.perm.tree.marketView' },
      { key: 'market.cloud', labelKey: 'users.perm.tree.marketCloud' },
    ],
  },
  {
    key: 'logs',
    labelKey: 'users.perm.tree.logs',
    children: [
      { key: 'logs.view', labelKey: 'users.perm.tree.logsView' },
      { key: 'logs.manage', labelKey: 'users.perm.tree.logsManage' },
    ],
  },
  {
    key: 'activity',
    labelKey: 'users.perm.tree.activity',
    children: [
      { key: 'activity.view', labelKey: 'users.perm.tree.activityView' },
      { key: 'activity.manage', labelKey: 'users.perm.tree.activityManage' },
    ],
  },
  {
    key: 'settings',
    labelKey: 'users.perm.tree.settings',
    children: [
      { key: 'settings.toolPolicies', labelKey: 'settings.toolPolicies.title' },
      { key: 'settings.bearerKeys', labelKey: 'settings.bearerKeysSectionTitle' },
      { key: 'settings.smartRouting', labelKey: 'pages.settings.smartRouting' },
      { key: 'settings.oauth', labelKey: 'pages.settings.oauthServer' },
      { key: 'settings.nameSeparator', labelKey: 'settings.systemSettings' },
      { key: 'settings.models', labelKey: 'settings.mvTitle' },
      { key: 'settings.routing', labelKey: 'pages.settings.routeConfig' },
      { key: 'settings.install', labelKey: 'settings.installConfig' },
      { key: 'settings.export', labelKey: 'settings.exportMcpSettings' },
      { key: 'settings.dataCleanup', labelKey: 'settings.dataCleanup.title' },
      { key: 'settings.skillConfig', labelKey: 'settings.skillConfig.title' },
    ],
  },
];

/** 收集节点及其全部后代 key。 */
export const collectKeys = (node: PermNode): string[] => [
  node.key,
  ...(node.children ?? []).flatMap(collectKeys),
];

/** 「基础用户」预设。 */
export const PRESET_BASIC: string[] = [
  'dashboard',
  'servers', 'servers.view', 'servers.call', 'servers.manage', 'servers.tools',
  'groups', 'groups.view', 'groups.manage',
  'prompts', 'prompts.manage',
  'resources', 'resources.manage',
  'settings.bearerKeys',
];

/** 「标准用户」预设（新建非 admin 用户默认，与后端 DEFAULT_USER_PRESET 一致）。 */
export const PRESET_STANDARD: string[] = [
  ...PRESET_BASIC,
  'skills', 'skills.view', 'skills.manage',
  'market', 'market.view', 'market.cloud',
  'activity.view',
  'settings.oauth',
];

/** 「高级用户」预设。 */
export const PRESET_ADVANCED: string[] = [
  ...PRESET_STANDARD,
  'rag', 'rag.view', 'rag.manage',
  'decision', 'decision.view', 'decision.manage',
  'settings.routing',
  'settings.smartRouting',
  'settings.toolPolicies',
  'settings.models',
];

/** 预设方案（权限弹框一键按钮）。 */
export const PERMISSION_PRESETS: { key: string; labelKey: string; points: string[] }[] = [
  { key: 'basic', labelKey: 'users.perm.presetBasic', points: PRESET_BASIC },
  { key: 'standard', labelKey: 'users.perm.presetStandard', points: PRESET_STANDARD },
  { key: 'advanced', labelKey: 'users.perm.presetAdvanced', points: PRESET_ADVANCED },
  {
    key: 'all',
    labelKey: 'users.perm.presetAll',
    points: PERMISSION_TREE.flatMap(collectKeys),
  },
  { key: 'none', labelKey: 'users.perm.presetNone', points: ['dashboard'] },
];

export type UserLike = {
  isAdmin?: boolean;
  domainPermissions?: string[];
} | null | undefined;

/** 判定当前用户是否拥有某权限点（持有 point 或任意 point.* 子 key）。 */
export const hasPermissionPoint = (user: UserLike, skipAuth: boolean | undefined, key: string): boolean => {
  if (skipAuth) return true;
  // 用户档案未加载（启动瞬间 / 测试环境）：视觉层放行——后端 require_access
  // 才是最终防线，这里 fail-open 只影响显隐不影响真实权限。
  if (!user) return true;
  if (user.isAdmin) return true;
  const list = user.domainPermissions;
  if (!list) return false;
  return list.some((k) => k === key || k.startsWith(`${key}.`));
};

export const usePermissionPoint = (key: string) => {
  const { auth } = useAuth();
  return hasPermissionPoint(auth.user, auth.skipAuth, key);
};

/** 兼容旧调用（勾选即全权）。 */
export const useDomainAccess = (key: string) => {
  const has = usePermissionPoint(key);
  return { access: has ? ('rw' as const) : ('none' as const), canRead: has, canWrite: has };
};
