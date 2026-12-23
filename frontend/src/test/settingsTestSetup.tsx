// @vitest-environment jsdom
import { vi, beforeEach } from 'vitest';
import React from 'react';

/**
 * 共享测试基建：为 settings 分区组件测试提供统一的 context/mock 装配。
 * 各组件测试文件 import 这里的工厂函数，避免重复样板。
 */

export const mockT = (key: string, opts?: Record<string, unknown>) => {
  const fallback =
    opts && typeof opts === 'object' && 'defaultValue' in opts
      ? (opts.defaultValue as string)
      : undefined;
  // Fallback-branch tests register keys here to simulate a missing translation
  // (t returns '' so `t('x') || 'fallback'` takes the literal branch).
  if (emptyTKeys.has(key)) return '';
  return fallback ?? key;
};

/** Keys that mockT renders as '' (empty translation) for fallback-branch tests. */
export const emptyTKeys = new Set<string>();

/** Identity HOC for withTranslation (defined outside the factory so v8
 *  coverage attributes its calls to this module). */
export const withTranslationMock = () => (Comp: React.FC<unknown>) => Comp;

/* v8 ignore next 4 — vi.mock factories are evaluated in a separate module
 * context, so this line never records coverage even though the mock runs */
vi.mock('react-i18next', () => ({
  /* v8 ignore next 2 — mock factories run in a separate module context */
  useTranslation: () => ({
    t: (k: string, o?: Record<string, unknown>) => mockT(k, o),
    // AppearanceSection 读取 i18n.resolvedLanguage（T0.2 注册表式语言发现）
    i18n: { resolvedLanguage: 'en', language: 'en', changeLanguage: async () => {} },
  }),
  withTranslation: withTranslationMock,
  // AppearanceSection 经 '@/i18n' 加载 i18n.ts，模块顶层 .use(initReactI18next) 需要此导出
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

// web 环境（非 Tauri）：window 无 __TAURI_INTERNALS__
export function setupWebEnv() {
  // jsdom 默认无 __TAURI_INTERNALS__，isTauri() 返回 false
}

// 桌面环境：注入 __TAURI_INTERNALS__ 并 mock invoke/emit/listen
export function setupTauriEnv() {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
}

export function clearTauriEnv() {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
}

const tauriMocks = {
  invokeMock: vi.fn((..._a: unknown[]) => Promise.resolve()),
  emitMock: vi.fn((..._a: unknown[]) => {}),
  listenMock: vi.fn((..._a: unknown[]) => Promise.resolve(() => {})),
};
export const invokeMock = tauriMocks.invokeMock;
export const emitMock = tauriMocks.emitMock;
export const listenMock = tauriMocks.listenMock;

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => invokeMock(cmd, args),
}));
vi.mock('@tauri-apps/api/event', () => ({
  emit: (event: string, payload?: unknown) => emitMock(event, payload),
  listen: (event: string, cb: (...a: unknown[]) => void) => listenMock(event, cb),
}));

// AuthContext mock
export const authState = {
  auth: {
    isAuthenticated: true,
    user: {
      id: 1,
      username: 'admin',
      isAdmin: true,
      permissions: ['*'],
      domainPermissions: [] as string[],
    },
    skipAuth: false,
  },
  reloadAuth: vi.fn(),
  exitGuestMode: vi.fn(),
} as any;

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => authState,
}));

// SettingsContext mock：各测试文件按需覆写返回值
export const settingsMocks = {
  updateSystemConfig: vi.fn(() => Promise.resolve(true)),
  updateRoutingConfig: vi.fn(() => Promise.resolve(true)),
  updateInstallConfig: vi.fn(() => Promise.resolve(true)),
  updateToolResultCompressionConfig: vi.fn(() => Promise.resolve(true)),
  updateToolResultCompressionConfigBatch: vi.fn(() => Promise.resolve(true)),
  updateOAuthServerConfig: vi.fn(() => Promise.resolve(true)),
  updateSmartRoutingConfig: vi.fn(() => Promise.resolve(true)),
  updateSmartRoutingConfigBatch: vi.fn(() => Promise.resolve(true)),
  updateNameSeparator: vi.fn(() => Promise.resolve(true)),
  updateToolPolicies: vi.fn(() => Promise.resolve(true)),
  updateDashboardName: vi.fn(() => Promise.resolve(true)),
  createBearerKey: vi.fn(() => Promise.resolve(null)),
  updateBearerKey: vi.fn(() => Promise.resolve(null)),
  deleteBearerKey: vi.fn(() => Promise.resolve(true)),
  refreshBearerKeys: vi.fn(() => Promise.resolve()),
  fetchSettings: vi.fn(() => Promise.resolve()),
  loadOauthClients: vi.fn(() => Promise.resolve()),
};

export const settingsState = {
  loading: false,
  settingsLoaded: true,
  settingsError: null as string | null,
  routingConfig: {
    exposeHttp: false,
    httpPort: 9527,
    skipAuth: false,
    mcpStrictValidation: false,
    allowedCidrs: [] as string[],
    bearerAuthHeaderName: 'Authorization',
    jsonBodyLimit: '1m',
  },
  smartRoutingConfig: { enabled: false },
  oauthServerConfig: {
    enabled: false,
    accessTokenLifetime: 3600,
    refreshTokenLifetime: 1209600,
    authorizationCodeLifetime: 60,
    allowedScopes: '',
    dynamicRegistration: { enabled: false, clientTtl: 0, allowedGrantTypes: [], requiresAuthentication: false },
  },
  toolResultCompressionConfig: { enabled: false, maxTokens: 2000, threshold: 500, strategy: 'truncate' },
  installConfig: { baseUrl: '', pythonIndexUrl: '', npmRegistry: '' },
  nameSeparator: '::',
  dashboardName: 'MCPHub',
  toolPolicies: [] as unknown[],
  bearerKeys: [] as unknown[],
  users: [] as unknown[],
  servers: [] as unknown[],
  groups: [] as unknown[],
  ...settingsMocks,
};

vi.mock('@/contexts/SettingsContext', () => ({
  useSettings: () => settingsState,
}));

// api 层 mock（组件内直接调用的 apiPut/apiPost/apiGet/apiDelete）
export const apiMocks = {
  apiGet: vi.fn((..._a: unknown[]) => Promise.resolve({})),
  apiPut: vi.fn((..._a: unknown[]) => Promise.resolve({ success: true })),
  apiPost: vi.fn((..._a: unknown[]) => Promise.resolve({ success: true })),
  apiDelete: vi.fn((..._a: unknown[]) => Promise.resolve({ success: true })),
};

vi.mock('@/utils/api', () => ({
  apiGet: (url: string, body?: unknown) => apiMocks.apiGet(url, body),
  apiPut: (url: string, body?: unknown) => apiMocks.apiPut(url, body),
  apiPost: (url: string, body?: unknown) => apiMocks.apiPost(url, body),
  apiDelete: (url: string, body?: unknown) => apiMocks.apiDelete(url, body),
}));

// ToastContext mock
export const toastMocks = { showToast: vi.fn() };
vi.mock('@/contexts/ToastContext', () => ({
  useToast: () => toastMocks,
  ToastProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// PermissionChecker：测试中默认放行（权限逻辑由 registry/page 层测试覆盖）
vi.mock('@/components/PermissionChecker', () => ({
  PermissionChecker: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  usePermissionCheck: () => true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

beforeEach(() => {
  vi.clearAllMocks();
  clearTauriEnv();
  emptyTKeys.clear();
  // jsdom 未实现 scrollIntoView（Select/MultiSelect 键盘导航滚动用）
  Element.prototype.scrollIntoView = vi.fn();
});
