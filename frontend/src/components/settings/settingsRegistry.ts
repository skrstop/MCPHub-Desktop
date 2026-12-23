/**
 * 设置分区注册表（桌面自有设计，采纳 origin #1521 的想法、未镜像实现）。
 * 驱动设置页的分区渲染顺序与站内搜索；keywords 供搜索匹配（中英文）。
 */

export type SettingsSectionId =
  | 'localModelSettings'
  | 'vectorModel'
  | 'decisionModel'
  | 'toolPolicies'
  | 'bearerKeys'
  | 'adminMcpConfig'
  | 'smartRoutingConfig'
  | 'oauthServerConfig'
  | 'routingConfig'
  | 'installConfig'
  | 'nameSeparator'
  | 'password'
  | 'exportConfig'
  | 'toolResultCompressionConfig'
  | 'dataCleanup'
  | 'skillConfig'
  | 'appearance';

export interface SettingsSectionMeta {
  id: SettingsSectionId;
  /** i18n key for the section title. */
  titleKey: string;
  /** Fallback title when the key is missing. */
  fallbackTitle: string;
  /** lucide icon name (resolved in SettingsPage to keep this file JSX-free). */
  icon: string;
  /** Search keywords (zh + en). */
  keywords: string[];
}

export const SETTINGS_SECTIONS: SettingsSectionMeta[] = [
  {
    id: 'appearance',
    titleKey: 'pages.settings.appearance',
    fallbackTitle: 'Appearance',
    icon: 'Palette',
    keywords: [
      'appearance', 'theme', 'dark', 'light', 'language', 'locale',
      '外观', '主题', '语言', '浅色', '深色', '跟随系统',
    ],
  },
  {
    id: 'localModelSettings',
    titleKey: 'settings.localModelSettings',
    fallbackTitle: 'Local Model Settings',
    icon: 'Boxes',
    keywords: [
      'local models', 'tool language', 'mcp tool language', 'consumers',
      '本地模型', '本地模型设置', '工具语言', '消费方',
    ],
  },
  {
    id: 'vectorModel',
    titleKey: 'settings.vectorModelTitle',
    fallbackTitle: 'Vector Model',
    icon: 'Database',
    keywords: [
      'vector', 'embedding', 'model', 'device', 'cache', 'reindex', 'reload',
      '向量', '向量模型', '嵌入', '模型', '设备', '缓存', '重建索引', '重载',
    ],
  },
  {
    id: 'decisionModel',
    titleKey: 'settings.decisionTitle',
    fallbackTitle: 'Decision Model',
    icon: 'BrainCircuit',
    keywords: [
      'decision', 'model', 'device',
      '决策', '决策模型', '决策支持', '模型', '设备',
    ],
  },
  {
    id: 'toolPolicies',
    titleKey: 'settings.toolPolicies.title',
    fallbackTitle: 'Tool Policies',
    icon: 'Wrench',
    keywords: ['tool policy', 'rules', '工具策略', '规则', '策略'],
  },
  {
    id: 'adminMcpConfig',
    titleKey: 'settings.adminMcp.title',
    fallbackTitle: 'Admin MCP endpoint',
    icon: 'ShieldCheck',
    keywords: ['admin mcp', 'mcp-admin', 'admin endpoint', '管理', '管理端点', '管理工具'],
  },
  {
    id: 'bearerKeys',
    titleKey: 'settings.bearerKeysSectionTitle',
    fallbackTitle: 'Bearer Keys',
    icon: 'Key',
    keywords: ['bearer', 'key', 'token', '密钥', '令牌', '鉴权', '访问控制'],
  },
  {
    id: 'smartRoutingConfig',
    titleKey: 'pages.settings.smartRouting',
    fallbackTitle: 'Smart Routing',
    icon: 'Sparkles',
    keywords: [
      'smart routing', 'embedding', 'vector', 'llm', 'openai', 'azure',
      '智能路由', '嵌入', '向量', '检索', '模型',
    ],
  },
  {
    id: 'oauthServerConfig',
    titleKey: 'pages.settings.oauthServer',
    fallbackTitle: 'OAuth Server',
    icon: 'Lock',
    keywords: ['oauth', 'provider', 'client', 'consent', 'dynamic registration', '授权', '动态注册'],
  },
  {
    id: 'routingConfig',
    titleKey: 'pages.settings.routeConfig',
    fallbackTitle: 'Route Config',
    icon: 'ShieldCheck',
    keywords: [
      'route', 'global', 'group', 'skip auth', 'http port', 'cidr', 'strict validation',
      '路由', '端口', '免登录', '白名单', '严格校验',
    ],
  },
  {
    id: 'installConfig',
    titleKey: 'settings.installConfig',
    fallbackTitle: 'Install Config',
    icon: 'Package',
    keywords: [
      'npm', 'python', 'registry', 'mirror', 'node', 'runtime', 'cache',
      '镜像源', '运行时', '缓存', '安装',
    ],
  },
  {
    id: 'nameSeparator',
    titleKey: 'settings.systemSettings',
    fallbackTitle: 'System Settings',
    icon: 'SlidersHorizontal',
    keywords: [
      'dashboard name', 'name separator', 'session rebuild', 'tool payload',
      '控制台名称', '分隔符', '会话重建', '日志载荷', '系统',
    ],
  },
  {
    id: 'password',
    titleKey: 'auth.changePassword',
    fallbackTitle: 'Change Password',
    icon: 'KeyRound',
    keywords: ['password', '密码', '修改密码', '安全'],
  },
  {
    id: 'exportConfig',
    titleKey: 'settings.exportMcpSettings',
    fallbackTitle: 'Export Settings',
    icon: 'FileDown',
    keywords: ['export', 'json', 'backup', '导出', '备份', '配置'],
  },
  {
    id: 'toolResultCompressionConfig',
    titleKey: 'settings.toolResultCompressionTitle',
    fallbackTitle: 'Tool Result Compression',
    icon: 'FileText',
    keywords: ['compression', 'tokens', 'compress', '压缩', '工具结果', 'token'],
  },
  {
    id: 'dataCleanup',
    titleKey: 'settings.dataCleanup.title',
    fallbackTitle: 'Data Cleanup',
    icon: 'Trash2',
    keywords: [
      'cleanup', 'clean', 'retention', 'logs', 'history', 'vacuum',
      '清理', '数据清理', '保留天数', '日志清理', '历史清理',
    ],
  },
  {
    id: 'skillConfig',
    titleKey: 'settings.skillConfig.title',
    fallbackTitle: 'Skill Settings',
    icon: 'Puzzle',
    keywords: [
      'skill', 'skills', 'revision', 'history', 'retention', 'version',
      '技能', '技能设置', '历史', '版本', '留存',
    ],
  },
];

/** 桌面端（Tauri）永不渲染的 web 专属分区：搜索不应命中，避免静默空结果。 */
export const WEB_ONLY_SECTIONS: ReadonlySet<SettingsSectionId> = new Set([
  'toolResultCompressionConfig',
]);

/** web 端永不渲染的桌面专属分区：搜索不应命中（与 WEB_ONLY 对偶）。 */
export const DESKTOP_ONLY_SECTIONS: ReadonlySet<SettingsSectionId> = new Set([
  'localModelSettings',
  'vectorModel',
  'decisionModel',
]);

/** Match sections against a query (case-insensitive; matches id/title/keywords). */
export function searchSettingsSections(
  query: string,
  translate: (key: string, fallback?: string) => string,
): Set<SettingsSectionId> {
  const q = query.trim().toLowerCase();
  if (!q) return new Set(SETTINGS_SECTIONS.map((s) => s.id));
  // 多词查询按 AND 匹配（采纳 origin #1521 想法）：每个 token 都需命中，
  // 使 "port http"、"bearer token" 等乱序/跨字段查询也能命中。
  const tokens = q.split(/\s+/);
  const hits = new Set<SettingsSectionId>();
  for (const section of SETTINGS_SECTIONS) {
    const haystack = [
      section.id,
      translate(section.titleKey, section.fallbackTitle),
      ...section.keywords,
    ]
      .join(' ')
      .toLowerCase();
    if (tokens.every((t) => haystack.includes(t))) hits.add(section.id);
  }
  return hits;
}

// ─────────────────────────── 菜单分组 ───────────────────────────

export type SettingsGroupId =
  | 'general'
  | 'models'
  | 'access'
  | 'routing'
  | 'maintenance'
  | 'account';

export interface SettingsGroupMeta {
  id: SettingsGroupId;
  titleKey: string;
  fallbackTitle: string;
  /** 分组内分区 id（导航显示顺序）。'credentials' 仅存在于导航。 */
  sectionIds: string[];
}

/** 设置页左侧导航分组（与用户确认的口径一致）。 */
export const SETTINGS_GROUPS: SettingsGroupMeta[] = [
  {
    id: 'general',
    titleKey: 'settings.groupGeneral',
    fallbackTitle: 'General & Appearance',
    sectionIds: ['appearance', 'routingConfig', 'toolResultCompressionConfig', 'nameSeparator'],
  },
  {
    id: 'models',
    titleKey: 'settings.groupModels',
    fallbackTitle: 'Local Models',
    sectionIds: ['localModelSettings', 'vectorModel', 'decisionModel'],
  },
  {
    id: 'access',
    titleKey: 'settings.groupAccess',
    fallbackTitle: 'Access & Security',
    sectionIds: ['bearerKeys', 'adminMcpConfig', 'oauthServerConfig', 'toolPolicies'],
  },
  {
    id: 'routing',
    titleKey: 'settings.groupRouting',
    fallbackTitle: 'Smart Routing',
    sectionIds: ['smartRoutingConfig'],
  },
  {
    id: 'maintenance',
    titleKey: 'settings.groupMaintenance',
    fallbackTitle: 'Environment & Maintenance',
    sectionIds: ['installConfig', 'exportConfig', 'dataCleanup', 'skillConfig'],
  },
  {
    id: 'account',
    titleKey: 'settings.groupAccount',
    fallbackTitle: 'Account & Security',
    sectionIds: ['password', 'credentials'],
  },
];
