// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import '@/test/settingsTestSetup';
import { settingsMocks, setupTauriEnv } from '@/test/settingsTestSetup';

import McpRouterSection from './McpRouterSection';

const baseConfig = {
  apiKey: 'key-1',
  referer: 'https://www.mcphub.app',
  title: 'MCPHub',
  baseUrl: 'https://api.mcprouter.to/v1',
};

const renderSection = (props: Partial<Parameters<typeof McpRouterSection>[0]> = {}) =>
  render(
    <McpRouterSection
      expanded
      onToggle={() => {}}
      loading={false}
      mcpRouterConfig={baseConfig}
      updateMCPRouterConfig={settingsMocks.updateMCPRouterConfig}
      {...props}
    />,
  );

afterEach(cleanup);

describe('McpRouterSection', () => {
  it('isTauri 时不渲染任何内容', () => {
    setupTauriEnv();
    const { container } = renderSection();
    expect(container.innerHTML).toBe('');
  });

  it('折叠时不渲染表单，点击头部触发 onToggle', () => {
    const onToggle = vi.fn();
    renderSection({ expanded: false, onToggle });
    expect(screen.queryByRole('button')).toBeNull();
    fireEvent.click(screen.getByText('settings.mcpRouterConfig'));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('展开时渲染 apiKey/baseUrl 输入框与初始值', () => {
    renderSection();
    // apiKey 输入为 type=password（无 textbox role），用 display value 定位
    expect(screen.getByDisplayValue('key-1')).toBeTruthy();
    expect(screen.getByDisplayValue('https://api.mcprouter.to/v1')).toBeTruthy();
  });

  it('空配置时使用默认值渲染', () => {
    renderSection({
      mcpRouterConfig: { apiKey: '', referer: '', title: '', baseUrl: '' },
    });
    expect(screen.getByDisplayValue('')).toBeTruthy();
    expect(screen.getByDisplayValue('https://api.mcprouter.to/v1')).toBeTruthy();
  });

  it('编辑后保存成功：调用 updateMCPRouterConfig 并清空该字段草稿', async () => {
    const user = userEvent.setup();
    settingsMocks.updateMCPRouterConfig.mockResolvedValue(true);
    renderSection();
    const apiKeyInput = screen.getByDisplayValue('key-1') as HTMLInputElement;
    const [baseUrlInput] = screen.getAllByRole('textbox') as HTMLInputElement[];
    await user.type(apiKeyInput, '-edited');
    expect(apiKeyInput.value).toBe('key-1-edited');
    await user.click(screen.getAllByRole('button', { name: 'common.save' })[0]);
    await waitFor(() => {
      expect(settingsMocks.updateMCPRouterConfig).toHaveBeenCalledWith('apiKey', 'key-1-edited');
    });
    // commitFields 只清 apiKey：输入回到远端值
    await waitFor(() => {
      expect(apiKeyInput.value).toBe('key-1');
    });
  });

  it('保存失败（返回 false）：草稿保留，可重试', async () => {
    const user = userEvent.setup();
    settingsMocks.updateMCPRouterConfig.mockResolvedValue(false);
    renderSection();
    const apiKeyInput = screen.getByDisplayValue('key-1') as HTMLInputElement;
    await user.type(apiKeyInput, '-draft');
    await user.click(screen.getAllByRole('button', { name: 'common.save' })[0]);
    await waitFor(() => {
      expect(settingsMocks.updateMCPRouterConfig).toHaveBeenCalled();
    });
    expect(apiKeyInput.value).toBe('key-1-draft');
  });

  it('baseUrl 保存成功：只清 baseUrl 草稿，apiKey 草稿保留', async () => {
    const user = userEvent.setup();
    settingsMocks.updateMCPRouterConfig.mockResolvedValue(true);
    renderSection();
    const apiKeyInput = screen.getByDisplayValue('key-1') as HTMLInputElement;
    const [baseUrlInput] = screen.getAllByRole('textbox') as HTMLInputElement[];
    await user.type(apiKeyInput, '-draft');
    fireEvent.change(baseUrlInput, { target: { value: 'https://proxy.example.com/v1' } });
    await user.click(screen.getAllByRole('button', { name: 'common.save' })[1]);
    await waitFor(() => {
      expect(settingsMocks.updateMCPRouterConfig).toHaveBeenCalledWith(
        'baseUrl',
        'https://proxy.example.com/v1',
      );
    });
    await waitFor(() => {
      expect(baseUrlInput.value).toBe('https://api.mcprouter.to/v1');
    });
    expect(apiKeyInput.value).toBe('key-1-draft');
  });

  it('loading 时输入框与按钮禁用', () => {
    renderSection({ loading: true });
    for (const input of screen.getAllByRole('textbox')) {
      expect((input as HTMLInputElement).disabled).toBe(true);
    }
    for (const btn of screen.getAllByRole('button')) {
      expect((btn as HTMLInputElement).disabled).toBe(true);
    }
  });
});
