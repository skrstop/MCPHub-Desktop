// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor, cleanup, renderHook } from '@testing-library/react';
import React from 'react';

// ---- mocks ----
const apiMocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPut: vi.fn(),
  apiPost: vi.fn(),
  apiDelete: vi.fn(),
}));
vi.mock('@/utils/fetchInterceptor', () => ({
  apiGet: (...a: unknown[]) => apiMocks.apiGet(...a),
  apiPut: (...a: unknown[]) => apiMocks.apiPut(...a),
  apiPost: (...a: unknown[]) => apiMocks.apiPost(...a),
  apiDelete: (...a: unknown[]) => apiMocks.apiDelete(...a),
}));

const validateToolPolicies = vi.hoisted(() => vi.fn());
vi.mock('@/utils/toolPolicy', () => ({ validateToolPolicies: (...a: unknown[]) => validateToolPolicies(...a) }));

const toastMocks = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('@/contexts/ToastContext', () => ({
  useToast: () => toastMocks,
  ToastProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const authState = vi.hoisted(() => ({
  auth: { isAuthenticated: true, user: { id: 1, username: 'admin', isAdmin: true, permissions: ['*'] }, skipAuth: false },
  reloadAuth: vi.fn(),
  exitGuestMode: vi.fn(),
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => authState }));

vi.mock('react-i18next', () => {
  const t = (k: string, o?: Record<string, unknown>) =>
    o && typeof o === 'object' && 'defaultValue' in o ? (o.defaultValue as string) : k;
  return { useTranslation: () => ({ t }) };
});

import { SettingsProvider, useSettings } from './SettingsContext';

const Probe: React.FC = () => {
  const s = useSettings();
  capturedCtx = s;
  return (
    <div>
      <span data-testid="loading">{String(s.loading)}</span>
      <span data-testid="loaded">{String(s.settingsLoaded)}</span>
      <span data-testid="error">{s.error ?? ''}</span>
      <span data-testid="routing">{JSON.stringify(s.routingConfig)}</span>
      <span data-testid="install">{JSON.stringify(s.installConfig)}</span>
      <span data-testid="smart">{JSON.stringify(s.smartRoutingConfig)}</span>
      <span data-testid="compression">{JSON.stringify(s.toolResultCompressionConfig)}</span>
      <span data-testid="router">{JSON.stringify(s.mcpRouterConfig)}</span>
      <span data-testid="oauth">{JSON.stringify(s.oauthServerConfig)}</span>
      <span data-testid="sep">{s.nameSeparator}</span>
      <span data-testid="rebuild">{String(s.enableSessionRebuild)}</span>
      <span data-testid="cidrs">{JSON.stringify(s.allowedCidrs)}</span>
      <span data-testid="policies">{JSON.stringify(s.toolPolicies)}</span>
      <span data-testid="payload">{String(s.storeToolPayload)}</span>
      <span data-testid="keys">{JSON.stringify(s.bearerKeys)}</span>
      <span data-testid="temp">{JSON.stringify(s.tempRoutingConfig)}</span>
    </div>
  );
};

let capturedCtx: ReturnType<typeof useSettings> | null = null;

const renderSettings = () =>
  render(
    <SettingsProvider>
      <Probe />
    </SettingsProvider>,
  );

const useHook = () => {
  const rendered = render(
    <SettingsProvider>
      <HookProbe />
    </SettingsProvider>,
  );
  return rendered;
};

const HookProbe: React.FC = () => {
  const s = useSettings();
  capturedCtx = s;
  return (
    <div>
      <span data-testid="loading">{String(s.loading)}</span>
      <span data-testid="loaded">{String(s.settingsLoaded)}</span>
      <span data-testid="error">{s.error ?? ''}</span>
    </div>
  );
};

const getCtx = () => {
  expect(capturedCtx).toBeTruthy();
  return capturedCtx!;
};

const ok = <T,>(data: T) => ({ success: true, data });

const fullSettings = {
  systemConfig: {
    toolPolicies: [{ id: 'r1' }],
    routing: {
      enableGlobalRoute: false,
      enableGroupNameRoute: false,
      enableBearerAuth: true,
      bearerAuthKey: 'k',
      bearerAuthHeaderName: 'X-Auth',
      jsonBodyLimit: '2mb',
      skipAuth: false,
    },
    httpPort: 1234,
    exposeHttp: false,
    mcp: { strictValidation: true },
    install: { pythonIndexUrl: 'p', npmRegistry: 'n', baseUrl: 'b' },
    network: { allowedCidrs: ['10.0.0.0/8'] },
    smartRouting: {
      enabled: true,
      dbUrl: 'db',
      basePacingDelayMs: 5,
      embeddingProvider: 'azure_openai',
      embeddingEncodingFormat: 'base64',
      embeddingDimensions: 7,
      embeddingDimensionsApiPassthrough: true,
      llmProviderBaseUrl: 'l',
      llmProviderApiKey: 'lk',
      embeddingModel: 'em',
      azureOpenaiEndpoint: 'az',
      azureOpenaiApiKey: 'azk',
      azureOpenaiApiVersion: 'v',
      azureOpenaiEmbeddingDeployment: 'dep',
      azureOpenaiEmbeddingModel: 'azm',
      progressiveDisclosure: true,
      embeddingMaxTokens: 9,
      embeddingQueryPrefix: 'q',
      embeddingDocumentPrefix: 'd',
      similarityThreshold: 0.8,
      fullSchemaTopN: 3,
      toolDefinitionFields: ['title'],
      serverDescriptionMode: 'full',
      vectorWeight: 0.7,
      keywordWeight: 0.3,
      maxResults: 11,
      scoreThreshold: 0.6,
      envOverriddenFields: [{ field: 'f', envVar: 'E' }],
    },
    toolResultCompression: { enabled: true, minTokens: 100, maxOutputTokens: 200, strategy: 'json' },
    mcpRouter: { apiKey: 'ak', referer: 'r', title: 't', baseUrl: 'u' },
    oauthServer: {
      enabled: true,
      accessTokenLifetime: 1,
      refreshTokenLifetime: 2,
      authorizationCodeLifetime: 3,
      requireClientSecret: true,
      requireState: true,
      allowedScopes: ['s'],
      dynamicRegistration: { enabled: false, allowedGrantTypes: ['g'], requiresAuthentication: true, clientTtl: 9 },
    },
    nameSeparator: '::',
    enableSessionRebuild: true,
    activityLog: { storeToolPayload: false },
  },
  bearerKeys: [{ id: 'k1', name: 'key1', token: 'tk' }],
};

afterEach(() => cleanup());

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.apiGet.mockResolvedValue({ success: false });
  apiMocks.apiPut.mockResolvedValue({ success: true, data: {} });
  validateToolPolicies.mockImplementation(() => {});
});

describe('SettingsContext', () => {
  it('useSettings 在 Provider 外抛错', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderHook(() => useSettings())).toThrow(
      'useSettings must be used within a SettingsProvider',
    );
    spy.mockRestore();
  });

  it('fetchSettings 全量成功：各分区状态正确落位', async () => {
    apiMocks.apiGet.mockResolvedValue(ok(fullSettings));
    renderSettings();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    expect(JSON.parse(screen.getByTestId('routing').textContent!)).toMatchObject({
      enableGlobalRoute: false,
      enableBearerAuth: true,
      bearerAuthKey: 'k',
      bearerAuthHeaderName: 'X-Auth',
      jsonBodyLimit: '2mb',
      skipAuth: false,
      httpPort: 1234,
      exposeHttp: false,
      mcpStrictValidation: true,
    });
    expect(JSON.parse(screen.getByTestId('install').textContent!)).toEqual({
      pythonIndexUrl: 'p',
      npmRegistry: 'n',
      baseUrl: 'b',
    });
    const smart = JSON.parse(screen.getByTestId('smart').textContent!);
    expect(smart).toMatchObject({
      enabled: true,
      embeddingProvider: 'azure_openai',
      embeddingEncodingFormat: 'base64',
      serverDescriptionMode: 'full',
      vectorWeight: 0.7,
      envOverriddenFields: [{ field: 'f', envVar: 'E' }],
    });
    expect(JSON.parse(screen.getByTestId('compression').textContent!)).toEqual({
      enabled: true,
      minTokens: 100,
      maxOutputTokens: 200,
      strategy: 'json',
    });
    expect(JSON.parse(screen.getByTestId('router').textContent!)).toMatchObject({ apiKey: 'ak' });
    const oauth = JSON.parse(screen.getByTestId('oauth').textContent!);
    expect(oauth.enabled).toBe(true);
    expect(oauth.allowedScopes).toEqual(['s']);
    expect(oauth.dynamicRegistration).toEqual({
      enabled: false,
      allowedGrantTypes: ['g'],
      requiresAuthentication: true,
      clientTtl: 9,
    });
    expect(screen.getByTestId('sep').textContent).toBe('::');
    expect(screen.getByTestId('rebuild').textContent).toBe('true');
    expect(JSON.parse(screen.getByTestId('cidrs').textContent!)).toEqual(['10.0.0.0/8']);
    expect(JSON.parse(screen.getByTestId('policies').textContent!)).toEqual([{ id: 'r1' }]);
    expect(screen.getByTestId('payload').textContent).toBe('false');
    expect(JSON.parse(screen.getByTestId('keys').textContent!)).toEqual([{ id: 'k1', name: 'key1', token: 'tk' }]);
    await waitFor(() =>
      expect(JSON.parse(screen.getByTestId('temp').textContent!)).toEqual({
        bearerAuthKey: 'k',
        bearerAuthHeaderName: 'X-Auth',
        jsonBodyLimit: '2mb',
      }),
    );
  });

  it('fetchSettings：smartRouting 缺省字段回退默认值', async () => {
    apiMocks.apiGet.mockResolvedValue(
      ok({ systemConfig: { smartRouting: { enabled: true, embeddingEncodingFormat: 'float' } } }),
    );
    renderSettings();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    const smart = JSON.parse(screen.getByTestId('smart').textContent!);
    expect(smart.embeddingProvider).toBe('openai');
    expect(smart.embeddingEncodingFormat).toBe('float');
    expect(smart.serverDescriptionMode).toBe('names');
    expect(smart.vectorWeight).toBe(0.5);
    expect(smart.maxResults).toBe(20);
    expect(smart.scoreThreshold).toBe(0.5);
    expect(smart.keywordWeight).toBe(0.5);
    expect(smart.envOverriddenFields).toEqual([]);
  });

  it('fetchSettings：oauthServer 缺省时使用默认配置（含数组拷贝）', async () => {
    apiMocks.apiGet.mockResolvedValue(
      ok({ systemConfig: { oauthServer: { enabled: true } } }),
    );
    renderSettings();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    const oauth = JSON.parse(screen.getByTestId('oauth').textContent!);
    expect(oauth.enabled).toBe(true);
    expect(oauth.accessTokenLifetime).toBe(3600);
    expect(oauth.allowedScopes).toEqual([]);
    expect(oauth.dynamicRegistration.allowedGrantTypes).toEqual(['authorization_code', 'refresh_token']);
    expect(oauth.dynamicRegistration.clientTtl).toBe(0);
  });

  it('fetchSettings：toolPolicies 非法时不中断整个拉取', async () => {
    validateToolPolicies.mockImplementation(() => {
      throw new Error('bad rule');
    });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    apiMocks.apiGet.mockResolvedValue(ok({ systemConfig: { toolPolicies: [{ bad: true }], nameSeparator: '##' } }));
    renderSettings();
    await waitFor(() => expect(screen.getByTestId('sep').textContent).toBe('##'));
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it('fetchSettings：接口失败 → 设置 error 并 toast', async () => {
    apiMocks.apiGet.mockRejectedValue(new Error('net down'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    renderSettings();
    await waitFor(() => expect(screen.getByTestId('error').textContent).toBe('net down'));
    expect(toastMocks.showToast).toHaveBeenCalledWith('errors.failedToFetchSettings');
    errSpy.mockRestore();
  });

  it('fetchSettings：非 Error 抛出 → 默认错误文案', async () => {
    apiMocks.apiGet.mockRejectedValue('str');
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    renderSettings();
    await waitFor(() => expect(screen.getByTestId('error').textContent).toBe('Failed to fetch settings'));
    errSpy.mockRestore();
  });

  it('settingsLoaded：首次拉取成功后置 true，失败保持 false', async () => {
    apiMocks.apiGet.mockResolvedValue({ success: false });
    renderSettings();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    expect(screen.getByTestId('loaded').textContent).toBe('false');
    apiMocks.apiGet.mockResolvedValue(ok(fullSettings));
    await act(async () => {
      capturedCtx!.fetchSettings();
    });
    await waitFor(() => expect(screen.getByTestId('loaded').textContent).toBe('true'));
  });

  it('settingsLoaded：登出后重置为 false', async () => {
    apiMocks.apiGet.mockResolvedValue(ok(fullSettings));
    const { rerender } = renderSettings();
    await waitFor(() => expect(screen.getByTestId('loaded').textContent).toBe('true'));
    authState.auth.isAuthenticated = false;
    rerender(
      <SettingsProvider>
        <Probe />
      </SettingsProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('loaded').textContent).toBe('false'));
    authState.auth.isAuthenticated = true;
  });

  it('认证后触发一次刷新', async () => {    apiMocks.apiGet.mockResolvedValue(ok(fullSettings));
    renderSettings();
      await waitFor(() =>
        expect(apiMocks.apiGet.mock.calls.filter((c) => c[0] === '/settings').length).toBeGreaterThanOrEqual(2),
      );
  });

  // ---- update* 系列：成功 / 业务失败 / 抛 Error / 抛非 Error ----
  const updateCases: Array<[string, (ctx: ReturnType<typeof useSettings>) => Promise<unknown>, Record<string, unknown>]> = [
    ['updateRoutingConfig', (c) => c.updateRoutingConfig('httpPort', 1), { routing: { httpPort: 1 } }],
    ['updateRoutingConfigBatch', (c) => c.updateRoutingConfigBatch({ skipAuth: false }), { routing: { skipAuth: false } }],
    ['updateInstallConfig', (c) => c.updateInstallConfig('baseUrl', 'x'), { install: { baseUrl: 'x' } }],
    ['updateSmartRoutingConfig', (c) => c.updateSmartRoutingConfig('dbUrl', 'd'), { smartRouting: { dbUrl: 'd' } }],
    ['updateSmartRoutingConfigBatch', (c) => c.updateSmartRoutingConfigBatch({ enabled: true }), { smartRouting: { enabled: true } }],
    ['updateToolResultCompressionConfig', (c) => c.updateToolResultCompressionConfig('enabled', true), { toolResultCompression: { enabled: true } }],
    ['updateToolResultCompressionConfigBatch', (c) => c.updateToolResultCompressionConfigBatch({ enabled: true }), { toolResultCompression: { enabled: true } }],
    ['updateMCPRouterConfig', (c) => c.updateMCPRouterConfig('apiKey', 'a'), { mcpRouter: { apiKey: 'a' } }],
    ['updateMCPRouterConfigBatch', (c) => c.updateMCPRouterConfigBatch({ apiKey: 'a' }), { mcpRouter: { apiKey: 'a' } }],
    ['updateOAuthServerConfig', (c) => c.updateOAuthServerConfig('enabled', true), { oauthServer: { enabled: true } }],
    ['updateOAuthServerConfigBatch', (c) => c.updateOAuthServerConfigBatch({ enabled: true }), { oauthServer: { enabled: true } }],
    ['updateNameSeparator', (c) => c.updateNameSeparator('::'), { nameSeparator: '::' }],
    ['updateSessionRebuild', (c) => c.updateSessionRebuild(true), { enableSessionRebuild: true }],
    ['updateStoreToolPayload', (c) => c.updateStoreToolPayload(false), { activityLog: { storeToolPayload: false } }],
  ];

  it.each(updateCases)('%s 成功路径', async (_n, call, body) => {
    apiMocks.apiPut.mockResolvedValue({ success: true, data: {} });
    useHook();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    const ctx = getCtx();
    await act(async () => {
      await expect(call(ctx)).resolves.toBe(true);
    });
    expect(apiMocks.apiPut).toHaveBeenCalledWith('/system-config', body);
    expect(toastMocks.showToast).toHaveBeenCalledWith('settings.systemConfigUpdated');
    expect(screen.getByTestId('error').textContent).toBe('');
  });

  it.each(updateCases)('%s 业务失败路径', async (_n, call) => {
    apiMocks.apiPut.mockResolvedValue({ success: false, error: 'nope' });
    useHook();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    const ctx = getCtx();
    await act(async () => {
      await expect(call(ctx)).resolves.toBe(false);
    });
    expect(screen.getByTestId('error').textContent).toBe('nope');
    expect(toastMocks.showToast).toHaveBeenCalledWith('nope');
  });

  it.each(updateCases)('%s 抛 Error 路径', async (_n, call) => {
    apiMocks.apiPut.mockRejectedValue(new Error('boom'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    useHook();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    const ctx = getCtx();
    await act(async () => {
      await expect(call(ctx)).resolves.toBe(false);
    });
    expect(screen.getByTestId('error').textContent).toBe('boom');
    errSpy.mockRestore();
  });

  it.each(updateCases)('%s 抛非 Error 路径', async (_n, call) => {
    apiMocks.apiPut.mockRejectedValue(42);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    useHook();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    const ctx = getCtx();
    await act(async () => {
      await expect(call(ctx)).resolves.toBe(false);
    });
    expect(screen.getByTestId('error').textContent).not.toBe('');
    errSpy.mockRestore();
  });

  it('updateSystemConfig 成功：exposeHttp/httpPort/mcpStrictValidation 同步本地状态', async () => {
    apiMocks.apiPut.mockResolvedValue({ success: true, data: {} });
    renderSettings();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    const ctx = getCtx();
    await act(async () => {
      await expect(
        ctx.updateSystemConfig({ exposeHttp: false, httpPort: 9999, mcpStrictValidation: true }),
      ).resolves.toBe(true);
    });
    const routing = JSON.parse(screen.getByTestId('routing').textContent!);
    expect(routing.exposeHttp).toBe(false);
    expect(routing.httpPort).toBe(9999);
    expect(routing.mcpStrictValidation).toBe(true);
  });

  it('updateSystemConfig 业务失败 / 抛错路径', async () => {
    apiMocks.apiPut.mockResolvedValue({ success: false, error: 'e1' });
    useHook();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    let ctx = getCtx();
    await act(async () => {
      await expect(ctx.updateSystemConfig({})).resolves.toBe(false);
    });
    expect(screen.getByTestId('error').textContent).toBe('e1');
    cleanup();
    apiMocks.apiPut.mockRejectedValue(new Error('x'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    useHook();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    ctx = getCtx();
    await act(async () => {
      await expect(ctx.updateSystemConfig({})).resolves.toBe(false);
    });
    expect(screen.getByTestId('error').textContent).toBe('x');
    errSpy.mockRestore();
  });

  it('updateOAuthServerConfigBatch 深合并 dynamicRegistration', async () => {
    apiMocks.apiGet.mockResolvedValue(ok(fullSettings));
    apiMocks.apiPut.mockResolvedValue({ success: true, data: {} });
    renderSettings();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    const ctx = getCtx();
    await act(async () => {
      // 刻意只传部分字段以验证深合并；源码签名的嵌套字段是完整类型，故断言收窄
      await ctx.updateOAuthServerConfigBatch({ dynamicRegistration: { clientTtl: 5 } } as Parameters<typeof ctx.updateOAuthServerConfigBatch>[0]);
    });
    const oauth = JSON.parse(screen.getByTestId('oauth').textContent!);
    expect(oauth.dynamicRegistration.clientTtl).toBe(5);
    expect(oauth.dynamicRegistration.allowedGrantTypes).toEqual(['g']); // 兄弟键保留
    expect(oauth.enabled).toBe(true);
  });

  it('updateToolPolicies：成功 / 失败 / 抛错', async () => {
    renderSettings();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    let ctx = getCtx();
    apiMocks.apiPut.mockResolvedValue({ success: true, data: {} });
    await act(async () => {
      await expect(ctx.updateToolPolicies([{ id: 'a' }] as never)).resolves.toBe(true);
    });
    expect(JSON.parse(screen.getByTestId('policies').textContent!)).toEqual([{ id: 'a' }]);
    apiMocks.apiPut.mockResolvedValue({ success: false, message: 'm1' });
    await act(async () => {
      await expect(ctx.updateToolPolicies([] as never)).resolves.toBe(false);
    });
    expect(toastMocks.showToast).toHaveBeenCalledWith('m1', 'error');
    apiMocks.apiPut.mockRejectedValue(new Error('tp'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await act(async () => {
      await expect(ctx.updateToolPolicies([] as never)).resolves.toBe(false);
    });
    expect(screen.getByTestId('error').textContent).toBe('tp');
    errSpy.mockRestore();
  });

  it('updateAllowedCidrs：成功（服务端回传）/ 成功（无回传）/ 失败 / 抛错', async () => {
    renderSettings();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    let ctx = getCtx();
    apiMocks.apiPut.mockResolvedValue({ success: true, data: { network: { allowedCidrs: ['1.1.1.1/32'] } } });
    await act(async () => {
      await expect(ctx.updateAllowedCidrs(['0.0.0.0/0'])).resolves.toBe(true);
    });
    expect(JSON.parse(screen.getByTestId('cidrs').textContent!)).toEqual(['1.1.1.1/32']);
    apiMocks.apiPut.mockResolvedValue({ success: true, data: {} });
    await act(async () => {
      await expect(ctx.updateAllowedCidrs(['2.2.2.2/32'])).resolves.toBe(true);
    });
    expect(JSON.parse(screen.getByTestId('cidrs').textContent!)).toEqual(['2.2.2.2/32']);
    apiMocks.apiPut.mockResolvedValue({ success: false, error: 'cidr-err' });
    await act(async () => {
      await expect(ctx.updateAllowedCidrs([])).resolves.toBe(false);
    });
    expect(screen.getByTestId('error').textContent).toBe('cidr-err');
    apiMocks.apiPut.mockRejectedValue(new Error('c'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await act(async () => {
      await expect(ctx.updateAllowedCidrs([])).resolves.toBe(false);
    });
    expect(screen.getByTestId('error').textContent).toBe('c');
    errSpy.mockRestore();
  });

  it('exportMCPSettings：带 serverName / 不带 / 抛错', async () => {
    renderSettings();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    let ctx = getCtx();
    apiMocks.apiGet.mockResolvedValue({ success: true, data: { foo: 1 } });
    await act(async () => {
      await expect(ctx.exportMCPSettings('my server')).resolves.toEqual({ success: true, data: { foo: 1 } });
    });
    expect(apiMocks.apiGet).toHaveBeenCalledWith('/mcp-settings/export?serverName=my%20server');
    await act(async () => {
      await expect(ctx.exportMCPSettings()).resolves.toBeTruthy();
    });
    expect(apiMocks.apiGet).toHaveBeenLastCalledWith('/mcp-settings/export?serverName=');
    apiMocks.apiGet.mockRejectedValue(new Error('exp'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await act(async () => {
      await expect(ctx.exportMCPSettings()).resolves.toBeUndefined();
    });
    expect(screen.getByTestId('error').textContent).toBe('exp');
    errSpy.mockRestore();
  });

  it('refreshBearerKeys：成功 / 非数组 / 抛错', async () => {
    renderSettings();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    let ctx = getCtx();
    apiMocks.apiGet.mockResolvedValue(ok([{ id: 'a' }]));
    await act(async () => {
      await ctx.refreshBearerKeys();
    });
    expect(JSON.parse(screen.getByTestId('keys').textContent!)).toEqual([{ id: 'a' }]);
    apiMocks.apiGet.mockResolvedValue(ok('not-array'));
    await act(async () => {
      await ctx.refreshBearerKeys();
    });
    apiMocks.apiGet.mockRejectedValue(new Error('rk'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await act(async () => {
      await ctx.refreshBearerKeys();
    });
    expect(toastMocks.showToast).toHaveBeenCalledWith('errors.failedToFetchSettings');
    errSpy.mockRestore();
  });

  it('createBearerKey：成功 / 失败 / 抛错', async () => {
    renderSettings();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    let ctx = getCtx();
    apiMocks.apiPost.mockResolvedValue(ok({ id: 'n1', name: 'n' }));
    apiMocks.apiGet.mockResolvedValue(ok([{ id: 'n1' }]));
    await act(async () => {
      const k = await ctx.createBearerKey({ name: 'n' });
      expect(k).toEqual({ id: 'n1', name: 'n' });
    });
    expect(toastMocks.showToast).toHaveBeenCalledWith('settings.systemConfigUpdated');
    apiMocks.apiPost.mockResolvedValue({ success: false, message: 'cm' });
    await act(async () => {
      await expect(ctx.createBearerKey({ name: 'n' })).resolves.toBeNull();
    });
    expect(toastMocks.showToast).toHaveBeenCalledWith('cm');
    apiMocks.apiPost.mockRejectedValue(new Error('ck'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await act(async () => {
      await expect(ctx.createBearerKey({ name: 'n' })).resolves.toBeNull();
    });
    errSpy.mockRestore();
  });

  it('updateBearerKey：成功 / 失败 / 抛错', async () => {
    renderSettings();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    let ctx = getCtx();
    apiMocks.apiPut.mockResolvedValue(ok({ id: 'u1' }));
    await act(async () => {
      await expect(ctx.updateBearerKey('u1', { name: 'x' })).resolves.toEqual({ id: 'u1' });
    });
    expect(apiMocks.apiPut).toHaveBeenCalledWith('/auth/keys/u1', { name: 'x' });
    apiMocks.apiPut.mockResolvedValue({ success: false });
    await act(async () => {
      await expect(ctx.updateBearerKey('u1', {})).resolves.toBeNull();
    });
    apiMocks.apiPut.mockRejectedValue(new Error('uk'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await act(async () => {
      await expect(ctx.updateBearerKey('u1', {})).resolves.toBeNull();
    });
    errSpy.mockRestore();
  });

  it('deleteBearerKey：成功 / 失败 / 抛错', async () => {
    renderSettings();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    let ctx = getCtx();
    apiMocks.apiDelete.mockResolvedValue({ success: true, data: null });
    await act(async () => {
      await expect(ctx.deleteBearerKey('d1')).resolves.toBe(true);
    });
    expect(apiMocks.apiDelete).toHaveBeenCalledWith('/auth/keys/d1');
    apiMocks.apiDelete.mockResolvedValue({ success: false, message: 'dm' });
    await act(async () => {
      await expect(ctx.deleteBearerKey('d1')).resolves.toBe(false);
    });
    apiMocks.apiDelete.mockRejectedValue(new Error('dk'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await act(async () => {
      await expect(ctx.deleteBearerKey('d1')).resolves.toBe(false);
    });
    errSpy.mockRestore();
  });

  it.each(updateCases)('%s 业务失败且无 error 字段 → 使用默认文案', async (_n, call) => {
    apiMocks.apiPut.mockResolvedValue({ success: false });
    useHook();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    const ctx = getCtx();
    await act(async () => {
      await expect(call(ctx)).resolves.toBe(false);
    });
    expect(screen.getByTestId('error').textContent).not.toBe('');
    expect(toastMocks.showToast).toHaveBeenCalled();
  });

  it('updateSystemConfig 成功但 updates 为空对象 → 不触碰 routing 状态', async () => {
    apiMocks.apiPut.mockResolvedValue({ success: true, data: {} });
    useHook();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    const ctx = getCtx();
    await act(async () => {
      await expect(ctx.updateSystemConfig({})).resolves.toBe(true);
    });
    expect(toastMocks.showToast).toHaveBeenCalledWith('settings.systemConfigUpdated');
  });

  it('updateSystemConfig 抛非 Error → 默认文案', async () => {
    apiMocks.apiPut.mockRejectedValue('str');
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    useHook();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    const ctx = getCtx();
    await act(async () => {
      await expect(ctx.updateSystemConfig({})).resolves.toBe(false);
    });
    expect(screen.getByTestId('error').textContent).toBe('Failed to update system config');
    errSpy.mockRestore();
  });

  it('updateToolPolicies 失败且无 message/error → 默认文案', async () => {
    useHook();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    const ctx = getCtx();
    apiMocks.apiPut.mockResolvedValue({ success: false });
    await act(async () => {
      await expect(ctx.updateToolPolicies([] as never)).resolves.toBe(false);
    });
    expect(toastMocks.showToast).toHaveBeenCalledWith('settings.toolPolicies.saveFailed', 'error');
  });

  it('updateAllowedCidrs 抛非 Error → 默认文案', async () => {
    useHook();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    const ctx = getCtx();
    apiMocks.apiPut.mockRejectedValue('str');
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await act(async () => {
      await expect(ctx.updateAllowedCidrs([])).resolves.toBe(false);
    });
    expect(screen.getByTestId('error').textContent).toBe('settings.allowedCidrsUpdateFailed');
    errSpy.mockRestore();
  });

  it('updateStoreToolPayload 抛非 Error → 默认文案', async () => {
    useHook();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    const ctx = getCtx();
    apiMocks.apiPut.mockRejectedValue('str');
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await act(async () => {
      await expect(ctx.updateStoreToolPayload(true)).resolves.toBe(false);
    });
    expect(screen.getByTestId('error').textContent).toBe('Failed to update activity log setting');
    errSpy.mockRestore();
  });

  it('exportMCPSettings 抛非 Error → 默认文案', async () => {
    useHook();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    const ctx = getCtx();
    apiMocks.apiGet.mockRejectedValue('str');
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await act(async () => {
      await expect(ctx.exportMCPSettings()).resolves.toBeUndefined();
    });
    expect(screen.getByTestId('error').textContent).toBe('Failed to export MCP settings');
    errSpy.mockRestore();
  });

  it('createBearerKey 失败且无 message → 默认文案', async () => {
    useHook();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    const ctx = getCtx();
    apiMocks.apiPost.mockResolvedValue({ success: false });
    await act(async () => {
      await expect(ctx.createBearerKey({ name: 'n' })).resolves.toBeNull();
    });
    expect(toastMocks.showToast).toHaveBeenCalledWith('errors.failedToUpdateRoutingConfig');
  });

  it('updateBearerKey 失败且无 message → 默认文案', async () => {
    useHook();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    const ctx = getCtx();
    apiMocks.apiPut.mockResolvedValue({ success: false });
    await act(async () => {
      await expect(ctx.updateBearerKey('u1', {})).resolves.toBeNull();
    });
    expect(toastMocks.showToast).toHaveBeenCalledWith('errors.failedToUpdateRoutingConfig');
  });

  it('deleteBearerKey 失败且无 message → 默认文案', async () => {
    useHook();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    const ctx = getCtx();
    apiMocks.apiDelete.mockResolvedValue({ success: false });
    await act(async () => {
      await expect(ctx.deleteBearerKey('d1')).resolves.toBe(false);
    });
    expect(toastMocks.showToast).toHaveBeenCalledWith('errors.failedToUpdateRoutingConfig');
  });

  it('未认证时不触发刷新', async () => {
    const prev = authState.auth.isAuthenticated;
    authState.auth.isAuthenticated = false;
    try {
      renderSettings();
      await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
      expect(apiMocks.apiGet.mock.calls.filter((c) => c[0] === '/settings').length).toBe(1);
    } finally {
      authState.auth.isAuthenticated = prev;
    }
  });

  it('fetchSettings：各分区空字段回退默认值', async () => {
    apiMocks.apiGet.mockResolvedValue(
      ok({
        systemConfig: {
          install: {},
          smartRouting: {},
          toolResultCompression: { minTokens: 0, maxOutputTokens: 0, strategy: 'bogus' },
          mcpRouter: {},
          oauthServer: {},
        },
      }),
    );
    renderSettings();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    expect(JSON.parse(screen.getByTestId('install').textContent!)).toEqual({
      pythonIndexUrl: '',
      npmRegistry: '',
      baseUrl: 'http://localhost:23333',
    });
    const smart = JSON.parse(screen.getByTestId('smart').textContent!);
    expect(smart.enabled).toBe(false);
    expect(smart.dbUrl).toBe('');
    expect(smart.embeddingEncodingFormat).toBe('auto');
    const comp = JSON.parse(screen.getByTestId('compression').textContent!);
    expect(comp.enabled).toBe(false);
    expect(comp.minTokens).toBe(2000);
    expect(JSON.parse(screen.getByTestId('router').textContent!)).toEqual({
      apiKey: '',
      referer: 'https://www.mcphub.app',
      title: 'MCPHub',
      baseUrl: 'https://api.mcprouter.to/v1',
    });
    expect(JSON.parse(screen.getByTestId('oauth').textContent!).enabled).toBe(false);
  });

  it('updateSystemConfig 业务失败且无 error 字段 → 默认文案', async () => {
    apiMocks.apiPut.mockResolvedValue({ success: false });
    useHook();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    const ctx = getCtx();
    await act(async () => {
      await expect(ctx.updateSystemConfig({})).resolves.toBe(false);
    });
    expect(screen.getByTestId('error').textContent).toBe('Failed to update system config');
  });

  it('updateToolPolicies 抛非 Error → 默认文案', async () => {
    useHook();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    const ctx = getCtx();
    apiMocks.apiPut.mockRejectedValue('str');
    await act(async () => {
      await expect(ctx.updateToolPolicies([] as never)).resolves.toBe(false);
    });
    expect(screen.getByTestId('error').textContent).toBe('settings.toolPolicies.saveFailed');
  });

  it('updateAllowedCidrs 业务失败且无 error 字段 → 默认文案', async () => {
    useHook();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    const ctx = getCtx();
    apiMocks.apiPut.mockResolvedValue({ success: false });
    await act(async () => {
      await expect(ctx.updateAllowedCidrs([])).resolves.toBe(false);
    });
    expect(screen.getByTestId('error').textContent).toBe('Failed to update CIDR ranges');
  });

  it('triggerRefresh 触发重新拉取 settings', async () => {
    renderSettings();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    const before = apiMocks.apiGet.mock.calls.filter((c) => c[0] === '/settings').length;
    const ctx = getCtx();
    act(() => ctx.triggerRefresh());
    await waitFor(() =>
      expect(apiMocks.apiGet.mock.calls.filter((c) => c[0] === '/settings').length).toBeGreaterThan(before),
    );
  });

  it('setError 可直接写入错误状态', async () => {
    renderSettings();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    const ctx = getCtx();
    act(() => ctx.setError('manual'));
    expect(screen.getByTestId('error').textContent).toBe('manual');
  });
});
