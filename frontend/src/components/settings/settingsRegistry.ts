/**
 * 设置分区注册表（桌面自有设计，采纳 origin #1521 的想法、未镜像实现）。
 * 驱动设置页的分区渲染顺序与站内搜索；keywords 供搜索匹配（中英文）。
 */

export type SettingsSectionId =
  | 'modelVector'
  | 'toolPolicies'
  | 'bearerKeys'
  | 'smartRoutingConfig'
  | 'oauthServerConfig'
  | 'routingConfig'
  | 'installConfig'
  | 'nameSeparator'
  | 'password'
  | 'exportConfig'
  | 'mcpRouterConfig'
  | 'toolResultCompressionConfig'
  | 'dataCleanup';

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
    id: 'modelVector',
    titleKey: 'settings.mvTitle',
    fallbackTitle: 'Local Models',
    icon: 'Boxes',
    keywords: [
      'local models', 'model', 'vector', 'embedding', 'decision', 'device',
      '本地模型', '模型', '向量', '决策', '决策支持', '嵌入', '设备', '工具语言',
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
    id: 'mcpRouterConfig',
    titleKey: 'settings.mcpRouterConfig',
    fallbackTitle: 'MCPRouter',
    icon: 'Cloud',
    keywords: ['mcprouter', 'api key', 'base url', '路由', '密钥'],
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
];

/** 桌面端（Tauri）永不渲染的 web 专属分区：搜索不应命中，避免静默空结果。 */
export const WEB_ONLY_SECTIONS: ReadonlySet<SettingsSectionId> = new Set([
  'mcpRouterConfig',
  'toolResultCompressionConfig',
]);

/** web 端永不渲染的桌面专属分区：搜索不应命中（与 WEB_ONLY 对偶）。 */
export const DESKTOP_ONLY_SECTIONS: ReadonlySet<SettingsSectionId> = new Set([
  'modelVector',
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
