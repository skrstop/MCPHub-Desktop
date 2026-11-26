// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import '@/test/settingsTestSetup';
import { settingsMocks, toastMocks } from '@/test/settingsTestSetup';

import SystemSettingsSection from './SystemSettingsSection';

const brandingState = vi.hoisted(() => ({
  dashboardName: 'MCPHub',
  setDashboardName: vi.fn(),
}));

vi.mock('@/contexts/BrandingContext', () => ({
  useBranding: () => brandingState,
}));

const apiPutMock = vi.hoisted(() => vi.fn((): Promise<{ success: boolean; message?: string }> => Promise.resolve({ success: true })));

vi.mock('@/utils/fetchInterceptor', () => ({
  apiPut: (...args: unknown[]) => apiPutMock(...(args as [])),
}));

const renderSection = (props: Partial<Parameters<typeof SystemSettingsSection>[0]> = {}) =>
  render(
    <SystemSettingsSection
      loading={false}
      expanded
      onToggle={() => {}}
      enableSessionRebuild={false}
      onUpdateSessionRebuild={settingsMocks.updateSystemConfig}
      storeToolPayload={false}
      onUpdateStoreToolPayload={settingsMocks.updateSystemConfig}
      nameSeparator="::"
      onUpdateNameSeparator={settingsMocks.updateNameSeparator}
      {...props}
    />,
  );

afterEach(cleanup);

describe('SystemSettingsSection', () => {
  it('渲染头部与展开内容', () => {
    renderSection();
    expect(screen.getByText('settings.systemSettings')).toBeTruthy();
    expect(screen.getByLabelText('settings.dashboardName')).toBeTruthy();
    expect(screen.getAllByRole('switch')).toHaveLength(2);
  });

  it('折叠时不渲染表单，点击头部触发 onToggle', () => {
    const onToggle = vi.fn();
    renderSection({ expanded: false, onToggle });
    expect(screen.queryByRole('button')).toBeNull();
    fireEvent.click(screen.getByText('settings.systemSettings'));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('dashboardName 变化时同步输入框（useEffect）', () => {
    brandingState.dashboardName = 'Old';
    const { rerender } = renderSection();
    const input = screen.getByLabelText('settings.dashboardName') as HTMLInputElement;
    expect(input.value).toBe('Old');
    brandingState.dashboardName = 'New';
    rerender(
      <SystemSettingsSection
        loading={false}
        expanded
        onToggle={() => {}}
        enableSessionRebuild={false}
        onUpdateSessionRebuild={settingsMocks.updateSystemConfig}
        storeToolPayload={false}
        onUpdateStoreToolPayload={settingsMocks.updateSystemConfig}
        nameSeparator="::"
        onUpdateNameSeparator={settingsMocks.updateNameSeparator}
      />,
    );
    expect(input.value).toBe('New');
    brandingState.dashboardName = 'MCPHub';
  });

  it('保存控制台名称成功：apiPut → setDashboardName → 成功 toast', async () => {
    const user = userEvent.setup();
    apiPutMock.mockResolvedValue({ success: true });
    renderSection();
    const input = screen.getByLabelText('settings.dashboardName') as HTMLInputElement;
    await user.type(input, 'X');
    await user.click(screen.getAllByRole('button', { name: 'common.save' })[0]);
    await waitFor(() => {
      expect(apiPutMock).toHaveBeenCalledWith('/system-config', { dashboardName: 'MCPHubX' });
    });
    await waitFor(() => {
      expect(brandingState.setDashboardName).toHaveBeenCalledWith('MCPHubX');
    });
    expect(toastMocks.showToast).toHaveBeenCalledWith('settings.systemConfigUpdated');
    // 保存成功后输入框同步为已保存名称
    await waitFor(() => {
      expect(input.value).toBe('MCPHubX');
    });
  });

  it('保存控制台名称失败（success:false）：错误 toast，名称不同步', async () => {
    const user = userEvent.setup();
    apiPutMock.mockResolvedValue({ success: false, message: 'boom' });
    renderSection();
    const input = screen.getByLabelText('settings.dashboardName') as HTMLInputElement;
    await user.type(input, 'X');
    await user.click(screen.getAllByRole('button', { name: 'common.save' })[0]);
    await waitFor(() => {
      expect(toastMocks.showToast).toHaveBeenCalledWith(
        'settings.dashboardNameSaveFailed',
        'error',
      );
    });
    expect(brandingState.setDashboardName).not.toHaveBeenCalled();
    expect(input.value).toBe('MCPHubX');
  });

  it('保存控制台名称抛异常：错误 toast', async () => {
    const user = userEvent.setup();
    apiPutMock.mockRejectedValue(new Error('network'));
    renderSection();
    await user.click(screen.getAllByRole('button', { name: 'common.save' })[0]);
    await waitFor(() => {
      expect(toastMocks.showToast).toHaveBeenCalledWith(
        'settings.dashboardNameSaveFailed',
        'error',
      );
    });
  });

  it('保存名称期间按钮与输入禁用，结束后恢复', async () => {
    let resolveApi: (v: { success: boolean }) => void = () => {};
    apiPutMock.mockImplementation(() => new Promise<{ success: boolean }>((res) => (resolveApi = res)));
    renderSection();
    const input = screen.getByLabelText('settings.dashboardName');
    const saveBtn = screen.getAllByRole('button', { name: 'common.save' })[0];
    fireEvent.click(saveBtn);
    await waitFor(() => {
      expect((input as HTMLInputElement).disabled).toBe(true);
      expect((saveBtn as HTMLInputElement).disabled).toBe(true);
    });
    resolveApi({ success: true });
    await waitFor(() => {
      expect((input as HTMLInputElement).disabled).toBe(false);
      expect((saveBtn as HTMLInputElement).disabled).toBe(false);
    });
  });

  it('保存分隔符成功：调用 onUpdateNameSeparator 并 commit 草稿', async () => {
    const user = userEvent.setup();
    settingsMocks.updateNameSeparator.mockResolvedValue(true);
    renderSection();
    const sepInput = screen.getByPlaceholderText('-') as HTMLInputElement;
    await user.type(sepInput, '#');
    await user.click(screen.getAllByRole('button', { name: 'common.save' })[1]);
    await waitFor(() => {
      expect(settingsMocks.updateNameSeparator).toHaveBeenCalledWith('::#');
    });
    // commit 后草稿清空，输入回到远端值
    await waitFor(() => {
      expect(sepInput.value).toBe('::');
    });
  });

  it('保存分隔符失败（返回 false）：草稿保留', async () => {
    const user = userEvent.setup();
    settingsMocks.updateNameSeparator.mockResolvedValue(false);
    renderSection();
    const sepInput = screen.getByPlaceholderText('-') as HTMLInputElement;
    await user.type(sepInput, '#');
    await user.click(screen.getAllByRole('button', { name: 'common.save' })[1]);
    await waitFor(() => {
      expect(settingsMocks.updateNameSeparator).toHaveBeenCalled();
    });
    expect(sepInput.value).toBe('::#');
  });

  it('会话重建开关触发 onUpdateSessionRebuild', async () => {
    const onUpdateSessionRebuild = vi.fn();
    renderSection({ onUpdateSessionRebuild });
    const [sessionSwitch] = screen.getAllByRole('switch');
    fireEvent.click(sessionSwitch);
    expect(onUpdateSessionRebuild).toHaveBeenCalledWith(true);
  });

  it('活动日志载荷开关触发 onUpdateStoreToolPayload', async () => {
    const onUpdateStoreToolPayload = vi.fn();
    renderSection({ onUpdateStoreToolPayload });
    const switches = screen.getAllByRole('switch');
    fireEvent.click(switches[1]);
    expect(onUpdateStoreToolPayload).toHaveBeenCalledWith(true);
  });

  it('loading 时分隔符输入、保存按钮与开关禁用（名称输入不受影响）', () => {
    renderSection({ loading: true });
    expect((screen.getByPlaceholderText('-') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getAllByRole('button', { name: 'common.save' })[1] as HTMLInputElement).disabled).toBe(true);
    for (const sw of screen.getAllByRole('switch')) {
      expect((sw as HTMLInputElement).disabled).toBe(true);
    }
    expect((screen.getByLabelText('settings.dashboardName') as HTMLInputElement).disabled).toBe(false);
  });
});

describe('SystemSettingsSection 补充分支', () => {
  it('保存失败且无 message 时回退使用 error 字段', async () => {
    const user = userEvent.setup();
    apiPutMock.mockResolvedValue({ success: false, error: 'err-field' } as never);
    renderSection();
    const input = screen.getByLabelText('settings.dashboardName') as HTMLInputElement;
    await user.type(input, 'X');
    await user.click(screen.getAllByRole('button', { name: 'common.save' })[0]);
    await waitFor(() => {
      expect(toastMocks.showToast).toHaveBeenCalledWith('settings.dashboardNameSaveFailed', 'error');
    });
    expect(brandingState.setDashboardName).not.toHaveBeenCalled();
  });
});
