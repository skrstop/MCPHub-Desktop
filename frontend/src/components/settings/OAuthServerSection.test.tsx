// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { render, fireEvent, waitFor, screen, act, cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import '@/test/settingsTestSetup';
import { settingsMocks, toastMocks, setupTauriEnv, emptyTKeys } from '@/test/settingsTestSetup';
import OAuthServerSection from './OAuthServerSection';

const fetchMocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiDelete: vi.fn(),
}));

vi.mock('@/utils/fetchInterceptor', () => ({
  apiGet: (...a: unknown[]) => fetchMocks.apiGet(...a),
  apiDelete: (...a: unknown[]) => fetchMocks.apiDelete(...a),
}));

const baseConfig = {
  enabled: true,
  requireClientSecret: true,
  requireState: false,
  accessTokenLifetime: 3600,
  refreshTokenLifetime: 1209600,
  authorizationCodeLifetime: 60,
  allowedScopes: ['mcp:read', 'mcp:write'],
  dynamicRegistration: {
    enabled: true,
    requiresAuthentication: false,
    clientTtl: 0,
    allowedGrantTypes: ['authorization_code'],
  },
};

type Props = React.ComponentProps<typeof OAuthServerSection>;

const renderSection = (overrides: Partial<Props> = {}) => {
  const onToggle = vi.fn();
  const utils = render(
    <OAuthServerSection
      loading={false}
      expanded
      onToggle={onToggle}
      oauthServerConfig={baseConfig}
      exposeHttp
      updateOAuthServerConfig={settingsMocks.updateOAuthServerConfig}
      updateSystemConfig={settingsMocks.updateSystemConfig}
      {...overrides}
    />,
  );
  return { onToggle, ...utils };
};

// inputs order: accessToken, refreshToken, authorizationCode, allowedScopes, grantTypes, clientTtl
const inputs = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('input')) as HTMLInputElement[];
// save buttons order matches inputs order
const saveButtons = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('button.hub-btn.primary')) as HTMLButtonElement[];

const fireEscape = () =>
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

afterEach(cleanup);

const clientRow = (id: string, extra: Record<string, unknown> = {}) => ({
  clientId: id,
  name: `client-${id}`,
  redirectUris: [`http://cb/${id}`],
  scopes: ['mcp:all'],
  createdAt: 1700000000,
  revoked: false,
  ...extra,
});

describe('OAuthServerSection', () => {
  it('折叠时只渲染头部，点击头部触发 onToggle', () => {
    const { onToggle, container } = renderSection({ expanded: false });
    expect(container.querySelectorAll('input').length).toBe(0);
    fireEvent.click(screen.getByText('pages.settings.oauthServer'));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('展开时 temp 草稿从 config 初始化（数字/逗号 join）', () => {
    const { container } = renderSection();
    const ins = inputs(container);
    expect(ins[0].value).toBe('3600');
    expect(ins[1].value).toBe('1209600');
    expect(ins[2].value).toBe('60');
    expect(ins[3].value).toBe('mcp:read, mcp:write');
    expect(ins[4].value).toBe('authorization_code');
    expect(ins[5].value).toBe('0');
  });

  it('config 中缺失的可选字段初始化为空串', () => {
    const { container } = renderSection({
      oauthServerConfig: {
        enabled: true,
        requireClientSecret: false,
        requireState: false,
        dynamicRegistration: { enabled: false, requiresAuthentication: false },
      },
    });
    const ins = inputs(container);
    expect(ins[0].value).toBe('');
    expect(ins[3].value).toBe('');
    expect(ins[4].value).toBe('');
    expect(ins[5].value).toBe('');
  });

  it('dirty 后 config 更新不冲掉未保存草稿', () => {
    const { container, rerender } = renderSection();
    const ins = inputs(container);
    fireEvent.change(ins[0], { target: { value: '9999' } });
    rerender(
      <OAuthServerSection
        loading={false}
        expanded
        onToggle={vi.fn()}
        oauthServerConfig={{ ...baseConfig, accessTokenLifetime: 1234 }}
        exposeHttp
        updateOAuthServerConfig={settingsMocks.updateOAuthServerConfig}
        updateSystemConfig={settingsMocks.updateSystemConfig}
      />,
    );
    expect(inputs(container)[0].value).toBe('9999');
  });

  it('isTauri 时渲染桌面提示与 clients 入口', () => {
    setupTauriEnv();
    fetchMocks.apiGet.mockResolvedValue({ success: true, data: [] });
    const { container } = renderSection();
    expect(screen.getByText('settings.oauthServerDesktopHint')).toBeTruthy();
    expect(screen.getByText('settings.oauthClients')).toBeTruthy();
    expect(fetchMocks.apiGet).toHaveBeenCalledWith('/oauth-clients');
    const viewBtn = screen.getByText('settings.oauthClientsViewList') as HTMLButtonElement;
    expect(viewBtn.disabled).toBe(true);
    expect(screen.getByText('settings.oauthClientsEmpty')).toBeTruthy();
  });

  it('非 Tauri 时不拉取 clients、不渲染 clients 入口', () => {
    renderSection();
    expect(fetchMocks.apiGet).not.toHaveBeenCalled();
    expect(screen.queryByText('settings.oauthClients')).toBeNull();
  });

  it('clients 拉取失败时 toast 提示', async () => {
    setupTauriEnv();
    fetchMocks.apiGet.mockRejectedValue(new Error('boom'));
    renderSection();
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('settings.oauthClientsLoadFailed'));
  });

  it('clients 拉取成功后入口显示数量并可打开列表', async () => {
    setupTauriEnv();
    fetchMocks.apiGet.mockResolvedValue({ success: true, data: [clientRow('c1')] });
    const { container } = renderSection();
    await waitFor(() => {
      const viewBtn = screen.getByText(/settings.oauthClientsViewList/) as HTMLButtonElement;
      expect(viewBtn.disabled).toBe(false);
    });
    expect(screen.getByText(/settings.oauthClientsViewList \(1\)/)).toBeTruthy();
    fireEvent.click(screen.getByText(/settings.oauthClientsViewList/));
    expect(screen.getByRole('dialog', { name: 'settings.oauthClients' })).toBeTruthy();
    expect(container).toBeTruthy();
  });

  it('Escape 关闭 clients 列表弹框', async () => {
    setupTauriEnv();
    fetchMocks.apiGet.mockResolvedValue({ success: true, data: [clientRow('c1')] });
    renderSection();
    await waitFor(() => expect(fetchMocks.apiGet).toHaveBeenCalled());
    fireEvent.click(
      await screen.findByText(/settings.oauthClientsViewList \(\d+\)/, {}, { timeout: 3000 }),
    );
    expect(screen.getByRole('dialog', { name: 'settings.oauthClients' })).toBeTruthy();
    act(() => fireEscape());
    expect(screen.queryByRole('dialog', { name: 'settings.oauthClients' })).toBeNull();
  });

  it('吊销确认框打开时 Escape 不关闭列表弹框', async () => {
    setupTauriEnv();
    fetchMocks.apiGet.mockResolvedValue({ success: true, data: [clientRow('c1')] });
    renderSection();
    await waitFor(() => expect(fetchMocks.apiGet).toHaveBeenCalled());
    fireEvent.click(
      await screen.findByText(/settings.oauthClientsViewList \(\d+\)/, {}, { timeout: 3000 }),
    );
    fireEvent.click(screen.getByText('settings.oauthClientRevoke'));
    expect(screen.getByText('settings.oauthClientRevokeConfirm')).toBeTruthy();
    act(() => fireEscape());
    expect(screen.getByRole('dialog', { name: 'settings.oauthClients' })).toBeTruthy();
  });

  it('点击遮罩或关闭按钮关闭 clients 列表', async () => {
    setupTauriEnv();
    fetchMocks.apiGet.mockResolvedValue({ success: true, data: [clientRow('c1')] });
    renderSection();
    await waitFor(() => expect(fetchMocks.apiGet).toHaveBeenCalled());
    fireEvent.click(
      await screen.findByText(/settings.oauthClientsViewList \(\d+\)/, {}, { timeout: 3000 }),
    );
    const dialog = screen.getByRole('dialog', { name: 'settings.oauthClients' });
    fireEvent.click(dialog.parentElement!); // overlay
    expect(screen.queryByRole('dialog', { name: 'settings.oauthClients' })).toBeNull();
    fireEvent.click(screen.getByText(/settings.oauthClientsViewList/));
    fireEvent.click(screen.getByLabelText('common.close'));
    expect(screen.queryByRole('dialog', { name: 'settings.oauthClients' })).toBeNull();
  });

  describe('数字字段保存全路径', () => {
    it.each([
      ['accessTokenLifetime', 0],
      ['refreshTokenLifetime', 1],
      ['authorizationCodeLifetime', 2],
    ] as const)('%s：空串/NaN/0/负数/小数/超上限/Infinity 均拒绝', async (key, idx) => {
      const { container } = renderSection();
      const input = inputs(container)[idx];
      const btn = saveButtons(container)[idx];
      for (const bad of ['', ' ', 'abc', '0', '-5', '1.5', '1e30', 'Infinity']) {
        fireEvent.change(input, { target: { value: bad } });
        fireEvent.click(btn);
        await waitFor(() =>
          expect(toastMocks.showToast).toHaveBeenCalledWith('settings.invalidNumberInput', 'error'),
        );
        expect(settingsMocks.updateOAuthServerConfig).not.toHaveBeenCalledWith(key, expect.anything());
        toastMocks.showToast.mockClear();
      }
    });

    it.each([
      ['accessTokenLifetime', 0],
      ['refreshTokenLifetime', 1],
      ['authorizationCodeLifetime', 2],
    ] as const)('%s：合法整数保存成功并回写 temp', async (key, idx) => {
      const { container } = renderSection();
      const input = inputs(container)[idx];
      fireEvent.change(input, { target: { value: '7200' } });
      fireEvent.click(saveButtons(container)[idx]);
      await waitFor(() =>
        expect(settingsMocks.updateOAuthServerConfig).toHaveBeenCalledWith(key, 7200),
      );
      await waitFor(() => expect(inputs(container)[idx].value).toBe('7200'));
    });

    it('保存返回 falsy 时不回写 temp', async () => {
      settingsMocks.updateOAuthServerConfig.mockResolvedValueOnce(false);
      const { container } = renderSection();
      fireEvent.change(inputs(container)[0], { target: { value: '7200' } });
      fireEvent.click(saveButtons(container)[0]);
      await waitFor(() =>
        expect(settingsMocks.updateOAuthServerConfig).toHaveBeenCalledWith('accessTokenLifetime', 7200),
      );
      expect(inputs(container)[0].value).toBe('7200');
    });
  });

  describe('dynamicRegistration clientTtl 保存', () => {
    it('空串/NaN/负数/Infinity/超上限拒绝', async () => {
      const { container } = renderSection();
      const input = inputs(container)[5];
      const btn = saveButtons(container)[5];
      for (const bad of ['', 'abc', '-1', 'Infinity', '1e30']) {
        fireEvent.change(input, { target: { value: bad } });
        fireEvent.click(btn);
        await waitFor(() =>
          expect(toastMocks.showToast).toHaveBeenCalledWith('settings.invalidNumberInput', 'error'),
        );
        expect(settingsMocks.updateOAuthServerConfig).not.toHaveBeenCalled();
        toastMocks.showToast.mockClear();
      }
    });

    it('允许 0，小数向下取整，成功后回写 temp', async () => {
      const { container } = renderSection();
      fireEvent.change(inputs(container)[5], { target: { value: '2.7' } });
      fireEvent.click(saveButtons(container)[5]);
      await waitFor(() =>
        expect(settingsMocks.updateOAuthServerConfig).toHaveBeenCalledWith('dynamicRegistration', {
          ...baseConfig.dynamicRegistration,
          clientTtl: 2,
        }),
      );
      await waitFor(() => expect(inputs(container)[5].value).toBe('2'));
    });

    it('保存返回 falsy 时不回写 temp', async () => {
      settingsMocks.updateOAuthServerConfig.mockResolvedValueOnce(false);
      const { container } = renderSection();
      fireEvent.change(inputs(container)[5], { target: { value: '5' } });
      fireEvent.click(saveButtons(container)[5]);
      await waitFor(() =>
        expect(settingsMocks.updateOAuthServerConfig).toHaveBeenCalledWith('dynamicRegistration', {
          ...baseConfig.dynamicRegistration,
          clientTtl: 5,
        }),
      );
      expect(inputs(container)[5].value).toBe('5');
    });
  });

  it('allowedScopes 保存：逗号拆分 + trim + 过滤空项', async () => {
    const { container } = renderSection();
    fireEvent.change(inputs(container)[3], { target: { value: ' a , , b ,,' } });
    fireEvent.click(saveButtons(container)[3]);
    await waitFor(() =>
      expect(settingsMocks.updateOAuthServerConfig).toHaveBeenCalledWith('allowedScopes', ['a', 'b']),
    );
  });

  it('grantTypes 保存：逗号拆分 + trim + 过滤空项，合并进 dynamicRegistration', async () => {
    const { container } = renderSection();
    fireEvent.change(inputs(container)[4], { target: { value: ' authorization_code , refresh_token , ' } });
    fireEvent.click(saveButtons(container)[4]);
    await waitFor(() =>
      expect(settingsMocks.updateOAuthServerConfig).toHaveBeenCalledWith('dynamicRegistration', {
        ...baseConfig.dynamicRegistration,
        allowedGrantTypes: ['authorization_code', 'refresh_token'],
      }),
    );
  });

  describe('enabled ↔ exposeHttp 联动', () => {
    it('exposeHttp 已开启时直接保存 enabled', async () => {
      const { container } = renderSection();
      const switches = container.querySelectorAll('button[role="switch"]');
      fireEvent.click(switches[0]); // enabled: true -> false
      await waitFor(() =>
        expect(settingsMocks.updateOAuthServerConfig).toHaveBeenCalledWith('enabled', false),
      );
      expect(settingsMocks.updateSystemConfig).not.toHaveBeenCalled();
    });

    it('exposeHttp 关闭时先联动开启 HTTP 服务', async () => {
      settingsMocks.updateSystemConfig.mockResolvedValue(true);
      const { container } = renderSection({ exposeHttp: false, oauthServerConfig: { ...baseConfig, enabled: false } });
      fireEvent.click(container.querySelectorAll('button[role="switch"]')[0]);
      await waitFor(() =>
        expect(settingsMocks.updateSystemConfig).toHaveBeenCalledWith({ exposeHttp: true }),
      );
      await waitFor(() =>
        expect(settingsMocks.updateOAuthServerConfig).toHaveBeenCalledWith('enabled', true),
      );
    });

    it('联动失败时中止 enabled 保存', async () => {
      settingsMocks.updateSystemConfig.mockResolvedValue(false);
      const { container } = renderSection({ exposeHttp: false, oauthServerConfig: { ...baseConfig, enabled: false } });
      fireEvent.click(container.querySelectorAll('button[role="switch"]')[0]);
      await waitFor(() =>
        expect(settingsMocks.updateSystemConfig).toHaveBeenCalledWith({ exposeHttp: true }),
      );
      expect(settingsMocks.updateOAuthServerConfig).not.toHaveBeenCalled();
    });
  });

  it('requireClientSecret / requireState 开关保存', async () => {
    const { container } = renderSection();
    const switches = container.querySelectorAll('button[role="switch"]');
    fireEvent.click(switches[1]);
    fireEvent.click(switches[2]);
    await waitFor(() =>
      expect(settingsMocks.updateOAuthServerConfig).toHaveBeenCalledWith('requireClientSecret', false),
    );
    await waitFor(() =>
      expect(settingsMocks.updateOAuthServerConfig).toHaveBeenCalledWith('requireState', true),
    );
  });

  it('dynamicRegistration enabled / requiresAuthentication 开关全量展开保存', async () => {
    const { container } = renderSection();
    const switches = container.querySelectorAll('button[role="switch"]');
    fireEvent.click(switches[3]); // dynamicRegistration.enabled -> false
    fireEvent.click(switches[4]); // requiresAuthentication -> true
    await waitFor(() =>
      expect(settingsMocks.updateOAuthServerConfig).toHaveBeenCalledWith('dynamicRegistration', {
        ...baseConfig.dynamicRegistration,
        enabled: false,
      }),
    );
    await waitFor(() =>
      expect(settingsMocks.updateOAuthServerConfig).toHaveBeenCalledWith('dynamicRegistration', {
        ...baseConfig.dynamicRegistration,
        requiresAuthentication: true,
      }),
    );
  });

  describe('吊销流程', () => {
    const revokeButtonFor = (id: string) => {
      const nameEl = screen.getByText(`client-${id}`);
      return nameEl.closest('li')!.querySelector('button.hub-btn.danger') as HTMLButtonElement;
    };
    const confirmRevoke = () => {
      const confirmBtn = screen
        .getAllByText('settings.oauthClientRevoke')
        .find(
          (b) =>
            (b as HTMLButtonElement).tagName === 'BUTTON' &&
            (b as HTMLButtonElement).className.includes('danger') &&
            !b.closest('li'),
        ) as HTMLButtonElement;
      fireEvent.click(confirmBtn);
    };

    const setupWithClients = async (twoClients = true) => {
      setupTauriEnv();
      const data = twoClients ? [clientRow('c1'), clientRow('c2')] : [clientRow('c1')];
      fetchMocks.apiGet.mockResolvedValue({ success: true, data });
      const utils = renderSection();
      await waitFor(() => expect(fetchMocks.apiGet).toHaveBeenCalled());
      fireEvent.click(
        await screen.findByText(/settings.oauthClientsViewList \(\d+\)/, {}, { timeout: 3000 }),
      );
      return utils;
    };

    it('confirm → apiDelete → 成功 toast → 刷新列表 → revoking 复位', async () => {
      await setupWithClients();
      fetchMocks.apiDelete.mockResolvedValue({ success: true, data: true });
      fireEvent.click(revokeButtonFor('c1'));
      expect(screen.getByText('settings.oauthClientRevokeConfirm')).toBeTruthy();
      confirmRevoke();
      await waitFor(() =>
        expect(fetchMocks.apiDelete).toHaveBeenCalledWith('/oauth-clients/c1'),
      );
      await waitFor(() =>
        expect(toastMocks.showToast).toHaveBeenCalledWith('settings.oauthClientRevokeSuccess'),
      );
      await waitFor(() => expect(fetchMocks.apiGet).toHaveBeenCalledTimes(2));
      // dialog closed after confirm
      expect(screen.queryByText('settings.oauthClientRevokeConfirm')).toBeNull();
    });

    it('apiDelete 返回 data=false → 失败 toast，仍刷新并复位', async () => {
      await setupWithClients();
      fetchMocks.apiDelete.mockResolvedValue({ success: true, data: false });
      fireEvent.click(revokeButtonFor('c1'));
      confirmRevoke();
      await waitFor(() =>
        expect(toastMocks.showToast).toHaveBeenCalledWith('settings.oauthClientRevokeFailed'),
      );
      await waitFor(() => expect(fetchMocks.apiGet).toHaveBeenCalledTimes(2));
    });

    it('apiDelete 抛错 → 失败 toast，finally 复位 revoking 状态', async () => {
      await setupWithClients();
      fetchMocks.apiDelete.mockRejectedValue(new Error('boom'));
      fireEvent.click(revokeButtonFor('c1'));
      confirmRevoke();
      await waitFor(() =>
        expect(toastMocks.showToast).toHaveBeenCalledWith('settings.oauthClientRevokeFailed'),
      );
      // revoking 复位：再次吊销可正常发起
      fetchMocks.apiDelete.mockResolvedValue({ success: true, data: true });
      fireEvent.click(revokeButtonFor('c1'));
      confirmRevoke();
      await waitFor(() => expect(fetchMocks.apiDelete).toHaveBeenCalledTimes(2));
    });

    it('revoking 进行中重复点击被守卫拦截', async () => {
      await setupWithClients();
      let resolveDelete: (v: unknown) => void = () => {};
      fetchMocks.apiDelete.mockReturnValue(
        new Promise((res) => {
          resolveDelete = res;
        }),
      );
      fireEvent.click(revokeButtonFor('c1'));
      confirmRevoke();
      await waitFor(() => expect(fetchMocks.apiDelete).toHaveBeenCalledTimes(1));
      // c2 的吊销按钮未被禁用，但守卫应直接 return
      const c2Revoke = revokeButtonFor('c2');
      expect(c2Revoke.disabled).toBe(false);
      fireEvent.click(c2Revoke);
      confirmRevoke();
      expect(fetchMocks.apiDelete).toHaveBeenCalledTimes(1);
      resolveDelete({ success: true, data: true });
      await waitFor(() =>
        expect(toastMocks.showToast).toHaveBeenCalledWith('settings.oauthClientRevokeSuccess'),
      );
    });

    it('取消确认框不发起吊销', async () => {
      await setupWithClients();
      fireEvent.click(revokeButtonFor('c1'));
      fireEvent.click(screen.getByText('common.cancel'));
      expect(screen.queryByText('settings.oauthClientRevokeConfirm')).toBeNull();
      expect(fetchMocks.apiDelete).not.toHaveBeenCalled();
    });

    it('已吊销 client 不显示吊销按钮，列表中显示 revoked 标记', async () => {
      setupTauriEnv();
      fetchMocks.apiGet.mockResolvedValue({
        success: true,
        data: [clientRow('cx', { revoked: true })],
      });
      renderSection();
      await waitFor(() => expect(fetchMocks.apiGet).toHaveBeenCalled());
      fireEvent.click(
        await screen.findByText(/settings.oauthClientsViewList \(\d+\)/, {}, { timeout: 3000 }),
      );
      expect(screen.getAllByText('settings.oauthClientRevoked').length).toBeGreaterThan(0);
      expect(screen.queryByText('settings.oauthClientRevoke')).toBeNull();
    });

    it('redirectUris 缺失时兜底为空数组', async () => {
      setupTauriEnv();
      fetchMocks.apiGet.mockResolvedValue({
        success: true,
        data: [{ ...clientRow('c1'), redirectUris: undefined }],
      });
      renderSection();
      await waitFor(() => expect(fetchMocks.apiGet).toHaveBeenCalled());
      fireEvent.click(
        await screen.findByText(/settings.oauthClientsViewList \(\d+\)/, {}, { timeout: 3000 }),
      );
      expect(screen.getByText('c1')).toBeTruthy();
    });
  });

  it('loading 时开关与输入均禁用', () => {
    const { container } = renderSection({ loading: true });
    container.querySelectorAll('button[role="switch"]').forEach((s) => {
      expect((s as HTMLButtonElement).disabled).toBe(true);
    });
    inputs(container).forEach((i) => expect(i.disabled).toBe(true));
  });
});

describe('OAuthServerSection 补充分支', () => {
  it('clients 接口无 data 字段时回退空列表', async () => {
    setupTauriEnv();
    fetchMocks.apiGet.mockResolvedValue({ success: true });
    renderSection();
    await waitFor(() => expect(fetchMocks.apiGet).toHaveBeenCalled());
    expect(screen.getByText(/settings.oauthClientsEmpty/)).toBeTruthy();
  });

  it('clients 缺少 redirectUris 时回退空数组', async () => {
    setupTauriEnv();
    fetchMocks.apiGet.mockResolvedValue({
      success: true,
      data: [clientRow('c1', { redirectUris: undefined })],
    });
    renderSection();
    await waitFor(() => expect(fetchMocks.apiGet).toHaveBeenCalled());
    fireEvent.click(
      await screen.findByText(/settings.oauthClientsViewList \(\d+\)/, {}, { timeout: 3000 }),
    );
    await waitFor(
      () => {
        expect(screen.getByText('client-c1')).toBeTruthy();
      },
      { timeout: 3000 },
    );
  });

  it('翻译缺失时非法数字提示使用回退文案', async () => {
    emptyTKeys.add('settings.invalidNumberInput');
    const { container } = renderSection();
    const inputAt = (idx: number) => inputs(container)[idx];
    const saveBtn = (idx: number) => saveButtons(container)[idx];
    // 数字字段：空串与非法值
    fireEvent.change(inputAt(0), { target: { value: '' } });
    fireEvent.click(saveBtn(0));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenLastCalledWith('Please enter a valid number', 'error'),
    );
    const callsBefore = toastMocks.showToast.mock.calls.length;
    fireEvent.change(inputAt(1), { target: { value: '1.5' } });
    fireEvent.click(saveBtn(1));
    await waitFor(() =>
      expect(toastMocks.showToast.mock.calls.length).toBeGreaterThan(callsBefore),
    );
    expect(toastMocks.showToast).toHaveBeenLastCalledWith('Please enter a valid number', 'error');
    // clientTtl：空串与非法值
    fireEvent.change(inputAt(5), { target: { value: '' } });
    fireEvent.click(saveBtn(5));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenLastCalledWith('Please enter a valid number', 'error'),
    );
    fireEvent.change(inputAt(5), { target: { value: '-1' } });
    fireEvent.click(saveBtn(5));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenLastCalledWith('Please enter a valid number', 'error'),
    );
  });
});
