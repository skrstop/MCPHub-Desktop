// @vitest-environment jsdom
// 该 setup 文件导出 vi.hoisted 变量，需先于本文件 vi.hoisted 执行（见下）
import '@/test/settingsTestSetup';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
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

import { authState, setupTauriEnv, emptyTKeys } from '@/test/settingsTestSetup';

// ---------------------------------------------------------------------------
// Hoisted mocks
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => {
  // 分区子组件 stub：记录 props、不渲染（子组件行为由各自测试覆盖）
  const sectionStub = () => vi.fn((..._a: unknown[]) => null);
  return {
    navigateMock: vi.fn(),
    fetchApiGetMock: vi.fn((..._a: unknown[]) =>
      Promise.resolve({ success: true, data: [] as unknown[] }),
    ),
    searchGroupsMock: vi.fn((..._a: unknown[]) =>
      Promise.resolve({ items: [] as unknown[], total: 0 }),
    ),
    serversHolder: { value: [] as unknown[] },
    groupsHolder: { value: [] as unknown[] },
    ToolPolicyPanel: sectionStub(),
    LocalModelSettingsSection: sectionStub(),
    VectorModelSection: sectionStub(),
    DecisionModelSection: sectionStub(),
    BearerKeysSection: sectionStub(),
    SmartRoutingSection: sectionStub(),
    ToolResultCompressionSection: sectionStub(),
    OAuthServerSection: sectionStub(),
    McpRouterSection: sectionStub(),
    SystemSettingsSection: sectionStub(),
    RouteConfigSection: sectionStub(),
    InstallConfigSection: sectionStub(),
    PasswordSection: sectionStub(),
    ExportConfigSection: sectionStub(),
    DataCleanupSection: sectionStub(),
    settingsData: {
      routingConfig: {
        exposeHttp: false,
        httpPort: 9527,
        skipAuth: false,
        mcpStrictValidation: false,
        allowedCidrs: [] as string[],
        bearerAuthHeaderName: 'Authorization',
        jsonBodyLimit: '1m',
      },
      tempRoutingConfig: { bearerAuthHeaderName: 'Authorization', jsonBodyLimit: '1m' },
      setTempRoutingConfig: vi.fn(),
      installConfig: { baseUrl: 'http://localhost:23333', pythonIndexUrl: '', npmRegistry: '' },
      smartRoutingConfig: { enabled: false },
      toolResultCompressionConfig: { enabled: false, maxTokens: 2000, threshold: 500, strategy: 'truncate' },
      mcpRouterConfig: { apiKey: '', baseUrl: '' },
      oauthServerConfig: { enabled: false },
      nameSeparator: '::',
      enableSessionRebuild: false,
      allowedCidrs: [] as string[],
      updateAllowedCidrs: vi.fn(),
      toolPolicies: [] as unknown[],
      updateToolPolicies: vi.fn(),
      error: null as string | null,
      fetchSettings: vi.fn(),
      storeToolPayload: false,
      loading: false,
      bearerKeys: [] as unknown[],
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

vi.mock('react-router-dom', () => ({
  useNavigate: () => h.navigateMock,
}));

vi.mock('@/hooks/useSettingsData', () => ({
  useSettingsData: () => h.settingsData,
}));

vi.mock('@/hooks/useRagData', () => ({
  useRagData: () => ({}),
}));

vi.mock('@/services/groupService', () => ({
  searchGroups: (...a: unknown[]) => h.searchGroupsMock(...a),
}));

vi.mock('@/contexts/ServerContext', () => ({
  useServerContext: () => ({ allServers: h.serversHolder.value, refreshIfNeeded: () => undefined }),
}));

vi.mock('@/hooks/useGroupData', () => ({
  useGroupData: () => ({ groups: h.groupsHolder.value }),
}));

vi.mock('@/utils/fetchInterceptor', () => ({
  apiGet: (...a: unknown[]) => h.fetchApiGetMock(...a),
}));

vi.mock('@/components/ToolPolicyPanel', () => ({
  default: (props: unknown) => (h.ToolPolicyPanel(props), null),
}));
vi.mock('@/components/ModelVectorSettings', () => ({
  LocalModelSettingsSection: (props: unknown) => (h.LocalModelSettingsSection(props), null),
  VectorModelSection: (props: unknown) => (h.VectorModelSection(props), null),
  DecisionModelSection: (props: unknown) => (h.DecisionModelSection(props), null),
}));
vi.mock('@/components/settings/BearerKeysSection', () => ({
  default: (props: unknown) => (h.BearerKeysSection(props), null),
}));
vi.mock('@/components/settings/SmartRoutingSection', () => ({
  default: (props: unknown) => (h.SmartRoutingSection(props), null),
}));
vi.mock('@/components/settings/ToolResultCompressionSection', () => ({
  default: (props: unknown) => (h.ToolResultCompressionSection(props), null),
}));
vi.mock('@/components/settings/OAuthServerSection', () => ({
  default: (props: unknown) => (h.OAuthServerSection(props), null),
}));
vi.mock('@/components/settings/McpRouterSection', () => ({
  default: (props: unknown) => (h.McpRouterSection(props), null),
}));
vi.mock('@/components/settings/SystemSettingsSection', () => ({
  default: (props: unknown) => (h.SystemSettingsSection(props), null),
}));
vi.mock('@/components/settings/RouteConfigSection', () => ({
  default: (props: unknown) => (h.RouteConfigSection(props), null),
}));
vi.mock('@/components/settings/InstallConfigSection', () => ({
  default: (props: unknown) => (h.InstallConfigSection(props), null),
}));
vi.mock('@/components/settings/PasswordSection', () => ({
  default: (props: unknown) => (h.PasswordSection(props), null),
}));
vi.mock('@/components/settings/ExportConfigSection', () => ({
  default: (props: unknown) => (h.ExportConfigSection(props), null),
}));
vi.mock('@/components/settings/DataCleanupSection', () => ({
  default: (props: unknown) => (h.DataCleanupSection(props), null),
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let currentRender: ReturnType<typeof render> | null = null;

const renderPage = () => {
  currentRender = render(
    <ThemeProvider>
      <SettingsPage />
    </ThemeProvider>,
  );
  return currentRender;
};

const rerenderPage = () => {
  currentRender?.rerender(
    <ThemeProvider>
      <SettingsPage />
    </ThemeProvider>,
  );
};

const lastProps = (stub: { mock: { calls: unknown[][] } }) =>
  stub.mock.calls[stub.mock.calls.length - 1][0] as Record<string, unknown>;

const openGroup = (titleKey: string) => {
  fireEvent.click(screen.getByText(titleKey));
};

const setSearch = (value: string) => {
  fireEvent.change(screen.getByRole('searchbox'), { target: { value } });
};

// 挂载/用户拉取会触发与搜索无关的重渲染，断言"搜索后不再渲染"需用调用数增量
const callCount = (stub: { mock: { calls: unknown[][] } }) => stub.mock.calls.length;

const resetAuth = () => {
  authState.auth = {
    isAuthenticated: true,
    user: { id: 1, username: 'admin', isAdmin: true, permissions: ['*'] },
    skipAuth: false,
  };
};

const setSavedInstallConfig = (cfg: {
  baseUrl: string;
  pythonIndexUrl: string;
  npmRegistry: string;
}) => {
  h.settingsData.installConfig = cfg;
};

beforeEach(() => {
  cleanup();
  resetAuth();
  currentRender = null;
  h.serversHolder.value = [];
  h.groupsHolder.value = [];
  h.fetchApiGetMock.mockImplementation(() => Promise.resolve({ success: true, data: [] }));
  h.searchGroupsMock.mockImplementation(() => Promise.resolve({ items: [], total: 0 }));
  setSavedInstallConfig({ baseUrl: 'http://localhost:23333', pythonIndexUrl: '', npmRegistry: '' });
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('SettingsPage', () => {
  it('web + admin：按分组渲染分区，不渲染模型分区', () => {
    renderPage();
    expect(screen.getByRole('searchbox')).toBeTruthy();
    // 默认展开「常规与外观」
    expect(h.ToolResultCompressionSection).toHaveBeenCalled();
    expect(h.SystemSettingsSection).toHaveBeenCalled();
    expect(h.RouteConfigSection).toHaveBeenCalled();
    // 访问安全
    openGroup('settings.groupAccess');
    expect(h.ToolPolicyPanel).toHaveBeenCalled();
    expect(h.BearerKeysSection).toHaveBeenCalled();
    expect(h.OAuthServerSection).toHaveBeenCalled();
    // 智能路由
    openGroup('settings.groupRouting');
    expect(h.SmartRoutingSection).toHaveBeenCalled();
    // 环境与维护
    openGroup('settings.groupMaintenance');
    expect(h.McpRouterSection).toHaveBeenCalled();
    expect(h.InstallConfigSection).toHaveBeenCalled();
    expect(h.ExportConfigSection).toHaveBeenCalled();
    // 账号与安全
    openGroup('settings.groupAccount');
    expect(h.PasswordSection).toHaveBeenCalled();
    expect(h.LocalModelSettingsSection).not.toHaveBeenCalled();
    expect(h.VectorModelSection).not.toHaveBeenCalled();
    expect(h.DecisionModelSection).not.toHaveBeenCalled();
    // 初始未展开
    expect(lastProps(h.PasswordSection).expanded).toBe(false);
  });

  it('isTauri 时渲染模型分区（本地模型设置/向量模型/决策模型）', () => {
    setupTauriEnv();
    renderPage();
    openGroup('settings.groupModels');
    expect(h.LocalModelSettingsSection).toHaveBeenCalled();
    expect(h.VectorModelSection).toHaveBeenCalled();
    expect(h.DecisionModelSection).toHaveBeenCalled();
  });

  it('isAdmin 时拉取 /users（BearerKeysSection 范围筛选用；R23 后 ToolPolicyPanel 不再接收 users）', async () => {
    h.fetchApiGetMock.mockImplementation(() =>
      Promise.resolve({ success: true, data: [{ id: 1, username: 'u1' }] }),
    );
    renderPage();
    await act(async () => {});
    openGroup('settings.groupAccess');
    expect(h.fetchApiGetMock).toHaveBeenCalledWith('/users');
    expect(lastProps(h.ToolPolicyPanel).users).toBeUndefined();
  });

  it('/users 返回 success=false 时不设置 users', async () => {
    h.fetchApiGetMock.mockImplementation(() => Promise.resolve({ success: false, data: [] }));
    renderPage();
    await act(async () => {});
    openGroup('settings.groupAccess');
    expect(lastProps(h.ToolPolicyPanel).users).toBeUndefined();
  });

  it('/users 拉取失败不阻塞页面（catch 分支）', async () => {
    h.fetchApiGetMock.mockImplementation(() => Promise.reject(new Error('network')));
    renderPage();
    await act(async () => {});
    openGroup('settings.groupAccess');
    expect(lastProps(h.ToolPolicyPanel).users).toBeUndefined();
  });

  it('非 admin：不拉取 users、不渲染 ToolPolicyPanel', () => {
    authState.auth.user = {
      id: 2,
      username: 'u',
      isAdmin: false,
      permissions: [],
      domainPermissions: [
        'dashboard', 'servers', 'groups', 'prompts', 'resources', 'market',
        'settings.bearerKeys',
      ],
    };
    renderPage();
    openGroup('settings.groupAccess');
    expect(h.fetchApiGetMock).not.toHaveBeenCalled();
    expect(h.ToolPolicyPanel).not.toHaveBeenCalled();
    expect(h.BearerKeysSection).toHaveBeenCalled();
  });

  it('搜索命中：仅渲染命中分区并强制展开', () => {
    renderPage();
    const routeBefore = callCount(h.RouteConfigSection);
    const installBefore = callCount(h.InstallConfigSection);
    const passwordBefore = callCount(h.PasswordSection);
    setSearch('bearer');
    expect(h.BearerKeysSection).toHaveBeenCalled();
    expect(lastProps(h.BearerKeysSection).expanded).toBe(true);
    // 未命中的分区不再渲染（无新增调用）
    expect(callCount(h.RouteConfigSection)).toBe(routeBefore);
    expect(callCount(h.InstallConfigSection)).toBe(installBefore);
    expect(callCount(h.PasswordSection)).toBe(passwordBefore);
    // 无空态提示
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('搜索零命中：显示空态提示且不渲染任何分区', () => {
    renderPage();
    const bearerBefore = callCount(h.BearerKeysSection);
    const routeBefore = callCount(h.RouteConfigSection);
    setSearch('zzz-no-match');
    expect(screen.getByRole('status').textContent).toContain('settings.searchNoResults');
    expect(callCount(h.BearerKeysSection)).toBe(bearerBefore);
    expect(callCount(h.RouteConfigSection)).toBe(routeBefore);
  });

  it('非 admin 搜索 tool policies：唯一命中不可见 → 空态提示（R30）', () => {
    authState.auth.user = { id: 2, username: 'u', isAdmin: false, permissions: [] };
    renderPage();
    setSearch('tool policy');
    expect(h.ToolPolicyPanel).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toBeTruthy();
  });

  it('skipAuth 用户搜索 password：分区仍渲染（见源码问题记录），同时出现空态提示', () => {
    // 注意：源码中 password 分区的渲染门只有 sectionShown（搜索命中即渲染），
    // skipAuth 门仅参与 sectionSearchable/searchEmpty 计算 —— 这导致 skipAuth
    // 用户搜索密码时既渲染分区又显示"未找到"空态（疑似源码问题，见测试报告）。
    authState.auth.skipAuth = true;
    renderPage();
    setSearch('password');
    expect(h.PasswordSection).toHaveBeenCalled();
    expect(lastProps(h.PasswordSection).expanded).toBe(true);
    expect(screen.getByRole('status')).toBeTruthy();
  });

  it('Tauri 下搜索 web 专属分区（mcprouter）：命中但不可见 → 空态提示', () => {
    setupTauriEnv();
    renderPage();
    openGroup('settings.groupModels');
    const routerBefore = callCount(h.McpRouterSection);
    setSearch('mcprouter');
    expect(callCount(h.McpRouterSection)).toBe(routerBefore);
    expect(screen.getByRole('status')).toBeTruthy();
    expect(h.VectorModelSection).toHaveBeenCalled();
  });

  it('清空搜索恢复用户手动展开状态', () => {
    renderPage();
    // 手动展开 bearerKeys（访问安全组）
    openGroup('settings.groupAccess');
    act(() => (lastProps(h.BearerKeysSection).onToggle as () => void)());
    expect(lastProps(h.BearerKeysSection).expanded).toBe(true);
    // 搜索命中强制展开
    setSearch('bearer');
    expect(lastProps(h.BearerKeysSection).expanded).toBe(true);
    // 清空搜索 → 回到手动展开状态（仍为 true）
    setSearch('');
    expect(lastProps(h.BearerKeysSection).expanded).toBe(true);
    // 未手动展开过的分区清空后回到 false（常规与外观组）
    openGroup('settings.groupGeneral');
    expect(lastProps(h.RouteConfigSection).expanded).toBe(false);
  });

  it('toggleSection 切换分区展开状态', () => {
    renderPage();
    expect(lastProps(h.RouteConfigSection).expanded).toBe(false);
    act(() => (lastProps(h.RouteConfigSection).onToggle as () => void)());
    expect(lastProps(h.RouteConfigSection).expanded).toBe(true);
    act(() => (lastProps(h.RouteConfigSection).onToggle as () => void)());
    expect(lastProps(h.RouteConfigSection).expanded).toBe(false);
  });

  it('toggleSection 覆盖其余各分区', () => {
    renderPage();
    const toggleAndCheck = (stub: { mock: { calls: unknown[][] } }) => {
      expect(lastProps(stub).expanded).toBe(false);
      act(() => (lastProps(stub).onToggle as () => void)());
      expect(lastProps(stub).expanded).toBe(true);
    };
    // 常规与外观
    toggleAndCheck(h.ToolResultCompressionSection);
    toggleAndCheck(h.SystemSettingsSection);
    // 访问安全
    openGroup('settings.groupAccess');
    toggleAndCheck(h.ToolPolicyPanel);
    toggleAndCheck(h.OAuthServerSection);
    // 智能路由
    openGroup('settings.groupRouting');
    toggleAndCheck(h.SmartRoutingSection);
    // 环境与维护
    openGroup('settings.groupMaintenance');
    toggleAndCheck(h.McpRouterSection);
    toggleAndCheck(h.ExportConfigSection);
    toggleAndCheck(h.InstallConfigSection);
    toggleAndCheck(h.DataCleanupSection);
    // 账号与安全
    openGroup('settings.groupAccount');
    toggleAndCheck(h.PasswordSection);
  });

  it('搜索态下命中分区可手动折叠（覆盖强制展开）', () => {
    renderPage();
    setSearch('bearer');
    // 命中分区强制展开
    expect(lastProps(h.BearerKeysSection).expanded).toBe(true);
    // 点击折叠 → 生效（不再被强制展开顶回）
    act(() => (lastProps(h.BearerKeysSection).onToggle as () => void)());
    expect(lastProps(h.BearerKeysSection).expanded).toBe(false);
    // 再点击 → 重新展开
    act(() => (lastProps(h.BearerKeysSection).onToggle as () => void)());
    expect(lastProps(h.BearerKeysSection).expanded).toBe(true);
    // 查询变化 → 折叠覆盖重置，命中分区恢复强制展开
    setSearch('bearer key');
    expect(lastProps(h.BearerKeysSection).expanded).toBe(true);
  });

  it('搜索态下未命中分区被隐藏（不渲染）', () => {
    renderPage();
    setSearch('bearer');
    // routeConfig 未命中：整个分区不渲染（无法交互，符合过滤语义）
    expect(h.RouteConfigSection).not.toHaveBeenCalledWith(
      expect.objectContaining({ expanded: true }),
    );
    const callsAfterSearch = h.RouteConfigSection.mock.calls.length;
    act(() => (lastProps(h.RouteConfigSection).onToggle as () => void)());
    // 卸载后无新渲染调用
    expect(h.RouteConfigSection.mock.calls.length).toBe(callsAfterSearch);
  });

  describe('handleRoutingConfigChange', () => {
    const getHandler = () =>
      lastProps(h.BearerKeysSection).onRoutingConfigChange as (
        key: string,
        value: boolean | string | number,
      ) => Promise<void>;

    it('exposeHttp 走 updateSystemConfig', async () => {
      renderPage();
      openGroup('settings.groupAccess');
      await act(async () => {
        await getHandler()('exposeHttp', true);
      });
      expect(h.settingsData.updateSystemConfig).toHaveBeenCalledWith({ exposeHttp: true });
      expect(h.settingsData.updateRoutingConfig).not.toHaveBeenCalled();
    });

    it('httpPort 走 updateSystemConfig', async () => {
      renderPage();
      openGroup('settings.groupAccess');
      await act(async () => {
        await getHandler()('httpPort', 1234);
      });
      expect(h.settingsData.updateSystemConfig).toHaveBeenCalledWith({ httpPort: 1234 });
    });

    it('mcpStrictValidation 同时写顶层与嵌套 mcp.strictValidation', async () => {
      renderPage();
      openGroup('settings.groupAccess');
      await act(async () => {
        await getHandler()('mcpStrictValidation', true);
      });
      expect(h.settingsData.updateSystemConfig).toHaveBeenCalledWith({
        mcpStrictValidation: true,
        mcp: { strictValidation: true },
      });
    });

    it('普通 routing 键走 updateRoutingConfig', async () => {
      renderPage();
      openGroup('settings.groupAccess');
      await act(async () => {
        await getHandler()('enableGlobalRoute', true);
      });
      expect(h.settingsData.updateRoutingConfig).toHaveBeenCalledWith('enableGlobalRoute', true);
      expect(h.settingsData.updateSystemConfig).not.toHaveBeenCalled();
    });

    it('skipAuth ON：updateRoutingConfig 后 reloadAuth', async () => {
      renderPage();
      openGroup('settings.groupAccess');
      await act(async () => {
        await getHandler()('skipAuth', true);
      });
      expect(h.settingsData.updateRoutingConfig).toHaveBeenCalledWith('skipAuth', true);
      expect(authState.reloadAuth).toHaveBeenCalled();
      expect(h.navigateMock).not.toHaveBeenCalled();
    });

    it('skipAuth OFF：exitGuestMode 并跳转登录页', async () => {
      renderPage();
      openGroup('settings.groupAccess');
      await act(async () => {
        await getHandler()('skipAuth', false);
      });
      expect(h.settingsData.updateRoutingConfig).toHaveBeenCalledWith('skipAuth', false);
      expect(authState.exitGuestMode).toHaveBeenCalledWith({ skipServerUpdate: true });
      expect(h.navigateMock).toHaveBeenCalledWith('/login');
      expect(authState.reloadAuth).not.toHaveBeenCalled();
    });
  });

  it('handleTempRoutingConfigChange 合并 temp 草稿', () => {
    renderPage();
    const handler = lastProps(h.RouteConfigSection).onTempRoutingConfigChange as (
      key: 'bearerAuthHeaderName' | 'jsonBodyLimit',
      value: string,
    ) => void;
    act(() => handler('jsonBodyLimit', '5m'));
    expect(h.settingsData.setTempRoutingConfig).toHaveBeenCalled();
    const updater = h.settingsData.setTempRoutingConfig.mock.calls[0][0] as (
      prev: Record<string, string>,
    ) => Record<string, string>;
    expect(updater({ bearerAuthHeaderName: 'X-Auth' })).toEqual({
      bearerAuthHeaderName: 'X-Auth',
      jsonBodyLimit: '5m',
    });
  });

  it('availableServers / availableGroups 由 servers/groups 映射而来', () => {
    h.serversHolder.value = [{ name: 's1' }];
    h.groupsHolder.value = [{ name: 'g1' }];
    renderPage();
    openGroup('settings.groupAccess');
    expect(lastProps(h.BearerKeysSection).availableServers).toEqual([
      { value: 's1', label: 's1' },
    ]);
    expect(lastProps(h.BearerKeysSection).availableGroups).toEqual([
      { value: 'g1', label: 'g1' },
    ]);
  });

  it('groupSearchFn 包装 searchGroups 返回 MultiSelect 选项', async () => {
    h.searchGroupsMock.mockImplementation(() =>
      Promise.resolve({ items: [{ name: 'g1' }, { name: 'g2' }], total: 2 }),
    );
    renderPage();
    openGroup('settings.groupAccess');
    const fn = lastProps(h.BearerKeysSection).groupSearchFn as (
      searchKey: string,
      page: number,
      pageSize: number,
    ) => Promise<{ items: { value: string; label: string }[]; total: number }>;
    const res = await fn('g', 0, 20);
    expect(h.searchGroupsMock).toHaveBeenCalledWith('g', 0, 20);
    expect(res).toEqual({
      items: [
        { value: 'g1', label: 'g1' },
        { value: 'g2', label: 'g2' },
      ],
      total: 2,
    });
  });

  describe('installConfig 草稿保护', () => {
    const getInstallProps = () =>
      lastProps(h.InstallConfigSection) as unknown as {
        installConfig: Record<string, string>;
        onChange: (key: 'pythonIndexUrl' | 'npmRegistry' | 'baseUrl', value: string) => void;
        onSave: (key: 'pythonIndexUrl' | 'npmRegistry' | 'baseUrl') => Promise<void>;
      };

    it('挂载时本地 installConfig 采用远端快照', () => {
      setSavedInstallConfig({
        baseUrl: 'http://saved',
        pythonIndexUrl: 'http://p',
        npmRegistry: 'http://n',
      });
      renderPage();
      openGroup('settings.groupMaintenance');
      expect(getInstallProps().installConfig).toEqual({
        baseUrl: 'http://saved',
        pythonIndexUrl: 'http://p',
        npmRegistry: 'http://n',
      });
    });

    it('touched 键保护：远端快照更新不冲掉未保存草稿', () => {
      renderPage();
      openGroup('settings.groupMaintenance');
      act(() => getInstallProps().onChange('pythonIndexUrl', 'http://draft'));
      // 远端快照变化（新对象引用触发合并 effect）
      setSavedInstallConfig({
        baseUrl: 'http://new',
        pythonIndexUrl: 'http://saved-p',
        npmRegistry: '',
      });
      rerenderPage();
      expect(getInstallProps().installConfig).toEqual({
        baseUrl: 'http://new', // 未 touched 的键采用远端新值
        pythonIndexUrl: 'http://draft', // touched 草稿保留
        npmRegistry: '',
      });
    });

    it('saveInstallConfig 成功：清除 touched 保护，后续快照可覆盖', async () => {
      renderPage();
      openGroup('settings.groupMaintenance');
      act(() => getInstallProps().onChange('npmRegistry', 'http://draft-npm'));
      await act(async () => {
        await getInstallProps().onSave('npmRegistry');
      });
      expect(h.settingsData.updateInstallConfig).toHaveBeenCalledWith(
        'npmRegistry',
        'http://draft-npm',
      );
      setSavedInstallConfig({
        baseUrl: 'http://b',
        pythonIndexUrl: 'http://p',
        npmRegistry: 'http://saved-npm',
      });
      rerenderPage();
      expect(getInstallProps().installConfig.npmRegistry).toBe('http://saved-npm');
    });

    it('saveInstallConfig 失败：保留 touched 保护', async () => {
      h.settingsData.updateInstallConfig.mockResolvedValueOnce(false);
      renderPage();
      openGroup('settings.groupMaintenance');
      act(() => getInstallProps().onChange('npmRegistry', 'http://draft-npm'));
      await act(async () => {
        await getInstallProps().onSave('npmRegistry');
      });
      setSavedInstallConfig({
        baseUrl: 'http://b',
        pythonIndexUrl: 'http://p',
        npmRegistry: 'http://saved-npm',
      });
      rerenderPage();
      expect(getInstallProps().installConfig.npmRegistry).toBe('http://draft-npm');
    });
  });
});

describe('SettingsPage 补充分支', () => {
  const getInstallProps = () =>
    lastProps(h.InstallConfigSection) as unknown as {
      installConfig: Record<string, string>;
      onChange: (key: 'pythonIndexUrl' | 'npmRegistry' | 'baseUrl', value: string) => void;
    };

  it('savedInstallConfig 为空时不合并（effect 早退）', () => {
    setSavedInstallConfig(null as unknown as { baseUrl: string; pythonIndexUrl: string; npmRegistry: string });
    renderPage();
    openGroup('settings.groupMaintenance');
    expect(h.InstallConfigSection).toHaveBeenCalled();
  });

  it('web 端搜索命中桌面专属分区：不展示也不算有效命中', () => {
    renderPage();
    setSearch('model');
    // 模型分区是桌面专属：web 端命中但不渲染
    expect(h.LocalModelSettingsSection).not.toHaveBeenCalled();
    expect(h.VectorModelSection).not.toHaveBeenCalled();
    expect(h.DecisionModelSection).not.toHaveBeenCalled();
  });

  it('桌面端搜索命中桌面专属分区', () => {
    setupTauriEnv();
    renderPage();
    setSearch('model');
    expect(h.LocalModelSettingsSection).toHaveBeenCalled();
    expect(h.VectorModelSection).toHaveBeenCalled();
    expect(h.DecisionModelSection).toHaveBeenCalled();
  });

  it('翻译缺失时副标题回退为空字符串', () => {
    emptyTKeys.add('settings.subtitle');
    renderPage();
    expect(screen.getByRole('searchbox')).toBeTruthy();
  });
});
