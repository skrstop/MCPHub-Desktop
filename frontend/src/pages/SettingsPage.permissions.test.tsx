// @vitest-environment jsdom
import '@/test/settingsTestSetup';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/react';
import React from 'react';

import SettingsPage from './SettingsPage';
import { ThemeProvider } from '@/contexts/ThemeContext';

// jsdom lacks matchMedia（ThemeProvider 的系统主题监听需要）
window.matchMedia =
  window.matchMedia ||
  ((query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList);

import { usePermissionCheck } from '@/components/PermissionChecker';
import { PERMISSIONS } from '@/constants/permissions';
import { authState, setupTauriEnv } from '@/test/settingsTestSetup';

const h = vi.hoisted(() => {
  const calls: Record<string, number> = {};
  const stub = (name: string) => (..._a: unknown[]) => { calls[name] = (calls[name] || 0) + 1; return null; };
  return {
    calls,
    stub,
    fetchApiGetMock: vi.fn((..._a: unknown[]) => Promise.resolve({ success: true, data: [] })),
    searchGroupsMock: vi.fn((..._a: unknown[]) => Promise.resolve({ items: [], total: 0 })),
    serversHolder: { value: [] },
    groupsHolder: { value: [] },
    settingsData: {
      routingConfig: { exposeHttp: false, httpPort: 9527, skipAuth: false, mcpStrictValidation: false, allowedCidrs: [], bearerAuthHeaderName: 'Authorization', jsonBodyLimit: '1m' },
      tempRoutingConfig: { bearerAuthHeaderName: 'Authorization', jsonBodyLimit: '1m' },
      setTempRoutingConfig: vi.fn(),
      installConfig: { baseUrl: 'http://localhost:23333', pythonIndexUrl: '', npmRegistry: '' },
      smartRoutingConfig: { enabled: false },
      toolResultCompressionConfig: { enabled: false, maxTokens: 2000, threshold: 500, strategy: 'truncate' },
      mcpRouterConfig: { apiKey: '', baseUrl: '' },
      oauthServerConfig: { enabled: false },
      nameSeparator: '::',
      enableSessionRebuild: false,
      allowedCidrs: [],
      updateAllowedCidrs: vi.fn(),
      toolPolicies: [],
      updateToolPolicies: vi.fn(),
      error: null,
      fetchSettings: vi.fn(),
      storeToolPayload: false,
      loading: false,
      bearerKeys: [],
      updateRoutingConfig: vi.fn(() => Promise.resolve(true)),
      updateSystemConfig: vi.fn(() => Promise.resolve(true)),
      updateInstallConfig: vi.fn(() => Promise.resolve(true)),
      updateSmartRoutingConfig: vi.fn(),
      updateSmartRoutingConfigBatch: vi.fn(),
      updateToolResultCompressionConfig: vi.fn(),
      updateToolResultCompressionConfigBatch: vi.fn(),
      updateMCPRouterConfig: vi.fn(),
      updateOAuthServerConfig: vi.fn(),
      updateNameSeparator: vi.fn(),
      updateSessionRebuild: vi.fn(),
      updateStoreToolPayload: vi.fn(),
      exportMCPSettings: vi.fn(),
      createBearerKey: vi.fn(),
      updateBearerKey: vi.fn(),
      deleteBearerKey: vi.fn(),
      refreshBearerKeys: vi.fn(),
    },
  };
});

vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/hooks/useSettingsData', () => ({ useSettingsData: () => h.settingsData }));
vi.mock('@/hooks/useRagData', () => ({ useRagData: () => ({}) }));
vi.mock('@/services/groupService', () => ({ searchGroups: (...a: unknown[]) => h.searchGroupsMock(...a) }));
vi.mock('@/contexts/ServerContext', () => ({ useServerContext: () => ({ allServers: h.serversHolder.value, refreshIfNeeded: () => undefined }) }));
vi.mock('@/hooks/useGroupData', () => ({ useGroupData: () => ({ groups: h.groupsHolder.value }) }));
vi.mock('@/utils/fetchInterceptor', () => ({ apiGet: (...a: unknown[]) => h.fetchApiGetMock(...a) }));
vi.mock('@/components/ToolPolicyPanel', () => ({ default: (p: unknown) => h.stub('toolPolicies')(p) }));
vi.mock('@/components/ModelVectorSettings', () => ({
  LocalModelSettingsSection: (p: unknown) => h.stub('models')(p),
  VectorModelSection: (p: unknown) => h.stub('models')(p),
  DecisionModelSection: (p: unknown) => h.stub('models')(p),
}));
vi.mock('@/components/settings/BearerKeysSection', () => ({ default: (p: unknown) => h.stub('bearerKeys')(p) }));
vi.mock('@/components/settings/SmartRoutingSection', () => ({ default: (p: unknown) => h.stub('smartRouting')(p) }));
vi.mock('@/components/settings/ToolResultCompressionSection', () => ({ default: (p: unknown) => h.stub('toolCompression')(p) }));
vi.mock('@/components/settings/OAuthServerSection', () => ({ default: (p: unknown) => h.stub('oauth')(p) }));
vi.mock('@/components/settings/McpRouterSection', () => ({ default: (p: unknown) => h.stub('mcpRouter')(p) }));
vi.mock('@/components/settings/SystemSettingsSection', () => ({ default: (p: unknown) => h.stub('nameSeparator')(p) }));
vi.mock('@/components/settings/RouteConfigSection', () => ({ default: (p: unknown) => h.stub('routing')(p) }));
vi.mock('@/components/settings/InstallConfigSection', () => ({ default: (p: unknown) => h.stub('install')(p) }));
vi.mock('@/components/settings/PasswordSection', () => ({ default: (p: unknown) => h.stub('password')(p) }));
vi.mock('@/components/settings/ExportConfigSection', () => ({ default: (p: unknown) => h.stub('export')(p) }));
vi.mock('@/components/settings/DataCleanupSection', () => ({ default: (p: unknown) => h.stub('dataCleanup')(p) }));

// test 账号 DB 中的真实权限（高级用户预设）
const TEST_PERMS = ["dashboard","servers","servers.view","servers.call","servers.manage","servers.tools","groups","groups.view","groups.manage","prompts","prompts.manage","resources","resources.manage","settings.bearerKeys","skills","skills.view","skills.manage","market","market.view","market.cloud","activity.view","settings.oauth","rag","rag.view","rag.manage","decision","decision.view","decision.manage","settings.routing","settings.smartRouting","settings.toolPolicies","settings.models"];

describe('SettingsPage 非admin权限显隐复现', () => {
  beforeEach(() => {
    setupTauriEnv();
    (authState.auth as any).user = {
      id: 2, username: 'test', isAdmin: false, domainPermissions: TEST_PERMS,
    };
    (authState.auth as any).skipAuth = false;
  });

  it('高级用户预设应显示 6 个设置分区（含 toolPolicies，非 admin 亦然）', () => {
    render(
      <ThemeProvider>
        <SettingsPage />
      </ThemeProvider>,
    );
    // 右侧只渲染当前选中分组的分区：逐组展开以收集全部渲染计数
    fireEvent.click(screen.getByText('settings.groupAccess'));
    fireEvent.click(screen.getByText('settings.groupModels'));
    fireEvent.click(screen.getByText('settings.groupRouting'));
    console.log('rendered sections:', JSON.stringify(h.calls));
    cleanup();
    const expected = ['bearerKeys', 'oauth', 'routing', 'smartRouting', 'models', 'toolPolicies'];
    for (const s of expected) {
      expect(h.calls[s]).toBeGreaterThan(0);
    }
  });

  it('usePermissionCheck 旧式 key 应映射到 domainPermissions 权限点', () => {
    let result: boolean | null = null;
    const Probe = () => {
      result = usePermissionCheck(PERMISSIONS.SETTINGS_ROUTE_CONFIG);
      return null;
    };
    render(<Probe />);
    cleanup();
    expect(result).toBe(true);
  });
});
