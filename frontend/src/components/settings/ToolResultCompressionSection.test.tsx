// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import '@/test/settingsTestSetup';
import { settingsMocks, toastMocks, setupTauriEnv, emptyTKeys } from '@/test/settingsTestSetup';

import ToolResultCompressionSection from './ToolResultCompressionSection';

const baseConfig = {
  enabled: true,
  minTokens: 2000,
  maxOutputTokens: 1200,
  strategy: 'auto' as const,
  binaryPayloadMaxTokens: 25000,
  excludedServers: [] as string[],
};

const renderSection = (props: Partial<Parameters<typeof ToolResultCompressionSection>[0]> = {}) =>
  render(
    <ToolResultCompressionSection
      expanded
      onToggle={() => {}}
      loading={false}
      config={baseConfig}
      updateConfig={settingsMocks.updateToolResultCompressionConfig}
      updateConfigBatch={settingsMocks.updateToolResultCompressionConfigBatch}
      {...props}
    />,
  );

afterEach(cleanup);

describe('ToolResultCompressionSection', () => {
  it('isTauri 时同样渲染设置项（桌面端已启用该分区）', () => {
    setupTauriEnv();
    const { container } = renderSection();
    expect(container.innerHTML).not.toBe('');
    expect(screen.getByText('settings.toolResultCompressionTitle')).toBeTruthy();
  });

  it('折叠时不渲染表单，点击头部触发 onToggle', () => {
    const onToggle = vi.fn();
    renderSection({ expanded: false, onToggle });
    expect(screen.queryByRole('button')).toBeNull();
    fireEvent.click(screen.getByText('settings.toolResultCompressionTitle'));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('展开时渲染开关、策略下拉与两个数字输入', () => {
    renderSection();
    expect(screen.getByRole('switch')).toBeTruthy();
    expect(screen.getByRole('combobox')).toBeTruthy();
    const numbers = screen.getAllByRole('spinbutton') as HTMLInputElement[];
    expect(numbers.map((n) => n.value)).toEqual(['2000', '1200', '25000']);
  });

  it('enabled 状态影响状态点文案', () => {
    const { rerender } = renderSection();
    expect(screen.getByText('common.active')).toBeTruthy();
    rerender(
      <ToolResultCompressionSection
        expanded
        onToggle={() => {}}
        loading={false}
        config={{ ...baseConfig, enabled: false }}
        updateConfig={settingsMocks.updateToolResultCompressionConfig}
        updateConfigBatch={settingsMocks.updateToolResultCompressionConfigBatch}
      />,
    );
    expect(screen.getByText('common.inactive')).toBeTruthy();
  });

  it('切换开关调用 updateConfig("enabled", ...)', async () => {
    const user = userEvent.setup();
    renderSection();
    await user.click(screen.getByRole('switch'));
    expect(settingsMocks.updateToolResultCompressionConfig).toHaveBeenCalledWith('enabled', false);
  });

  it('修改策略下拉更新草稿', () => {
    renderSection();
    const combobox = screen.getByRole('combobox');
    fireEvent.click(combobox);
    fireEvent.click(screen.getByRole('option', { name: 'settings.toolResultCompressionAuto' }));
    expect(combobox.textContent).toContain('settings.toolResultCompressionAuto');
  });

  it('保存成功：批量提交变更并 commit 草稿', async () => {
    const user = userEvent.setup();
    settingsMocks.updateToolResultCompressionConfigBatch.mockResolvedValue(true);
    renderSection();
    const [minInput, maxInput] = screen.getAllByRole('spinbutton') as HTMLInputElement[];
    fireEvent.change(minInput, { target: { value: '3000' } });
    fireEvent.change(maxInput, { target: { value: '1500' } });
    const combobox = screen.getByRole('combobox');
    fireEvent.click(combobox);
    fireEvent.click(screen.getByRole('option', { name: 'settings.toolResultCompressionDiff' }));
    await user.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(settingsMocks.updateToolResultCompressionConfigBatch).toHaveBeenCalledWith({
        minTokens: 3000,
        maxOutputTokens: 1500,
        strategy: 'diff',
      });
    });
    expect(toastMocks.showToast).not.toHaveBeenCalled();
  });

  it('保存失败（返回 false）：草稿保留', async () => {
    const user = userEvent.setup();
    settingsMocks.updateToolResultCompressionConfigBatch.mockResolvedValue(false);
    renderSection();
    const [minInput] = screen.getAllByRole('spinbutton') as HTMLInputElement[];
    fireEvent.change(minInput, { target: { value: '3000' } });
    await user.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(settingsMocks.updateToolResultCompressionConfigBatch).toHaveBeenCalled();
    });
    expect(minInput.value).toBe('3000');
  });

  it('minTokens 非法（<=0）：toast 报错且不提交', async () => {
    const user = userEvent.setup();
    renderSection();
    const [minInput] = screen.getAllByRole('spinbutton') as HTMLInputElement[];
    fireEvent.change(minInput, { target: { value: '0' } });
    await user.click(screen.getByRole('button', { name: 'common.save' }));
    expect(toastMocks.showToast).toHaveBeenCalledWith(
      'settings.mustBePositiveNumber',
      'error',
    );
    expect(settingsMocks.updateToolResultCompressionConfigBatch).not.toHaveBeenCalled();
  });

  it('minTokens 非数字：toast 报错且不提交', async () => {
    const user = userEvent.setup();
    renderSection();
    const [minInput] = screen.getAllByRole('spinbutton') as HTMLInputElement[];
    fireEvent.change(minInput, { target: { value: 'abc' } });
    await user.click(screen.getByRole('button', { name: 'common.save' }));
    expect(toastMocks.showToast).toHaveBeenCalledWith(
      'settings.mustBePositiveNumber',
      'error',
    );
    expect(settingsMocks.updateToolResultCompressionConfigBatch).not.toHaveBeenCalled();
  });

  it('maxOutputTokens 非法：toast 报错且不提交', async () => {
    const user = userEvent.setup();
    renderSection();
    const [, maxInput] = screen.getAllByRole('spinbutton') as HTMLInputElement[];
    fireEvent.change(maxInput, { target: { value: '-5' } });
    await user.click(screen.getByRole('button', { name: 'common.save' }));
    expect(toastMocks.showToast).toHaveBeenCalledWith(
      'settings.mustBePositiveNumber',
      'error',
    );
    expect(settingsMocks.updateToolResultCompressionConfigBatch).not.toHaveBeenCalled();
  });

  it('无变更时保存：toast 提示 no changes 且不提交', async () => {
    const user = userEvent.setup();
    renderSection();
    await user.click(screen.getByRole('button', { name: 'common.save' }));
    expect(toastMocks.showToast).toHaveBeenCalledWith('settings.noChanges', 'info');
    expect(settingsMocks.updateToolResultCompressionConfigBatch).not.toHaveBeenCalled();
  });

  it('小数输入会被向下取整后提交', async () => {
    const user = userEvent.setup();
    settingsMocks.updateToolResultCompressionConfigBatch.mockResolvedValue(true);
    renderSection();
    const [minInput] = screen.getAllByRole('spinbutton') as HTMLInputElement[];
    fireEvent.change(minInput, { target: { value: '2500.9' } });
    await user.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(settingsMocks.updateToolResultCompressionConfigBatch).toHaveBeenCalledWith({
        minTokens: 2500,
      });
    });
  });

  it('loading 时控件禁用', () => {
    renderSection({ loading: true });
    expect((screen.getByRole('switch') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('combobox') as HTMLInputElement).disabled).toBe(true);
    for (const input of screen.getAllByRole('spinbutton')) {
      expect((input as HTMLInputElement).disabled).toBe(true);
    }
    expect((screen.getByRole('button', { name: 'common.save' }) as HTMLInputElement).disabled).toBe(true);
  });
});

describe('ToolResultCompressionSection 补充分支', () => {
  const emptyKeys = [
    'settings.toolResultCompressionTitle',
    'settings.toolResultCompressionEnable',
    'settings.toolResultCompressionDescription',
    'settings.toolResultCompressionStrategy',
    'settings.toolResultCompressionStrategyDescription',
    'settings.toolResultCompressionMinTokens',
    'settings.toolResultCompressionMinTokensDescription',
    'settings.toolResultCompressionMaxOutputTokens',
    'settings.toolResultCompressionMaxOutputTokensDescription',
    'settings.noChanges',
  ];

  it('config 字段为 0/undefined 时回退默认草稿值', () => {
    renderSection({
      config: { enabled: true, minTokens: 0, maxOutputTokens: 0, strategy: undefined as never, binaryPayloadMaxTokens: 0, excludedServers: [] },
    });
    const numbers = screen.getAllByRole('spinbutton') as HTMLInputElement[];
    expect(numbers.map((n) => n.value)).toEqual(['2000', '1200', '25000']);
    expect(screen.getByRole('combobox').textContent).toContain(
      'settings.toolResultCompressionAuto',
    );
  });

  it('翻译缺失时渲染回退文案（渲染期 t() || fallback 分支）', () => {
    emptyKeys.forEach((k) => emptyTKeys.add(k));
    const { container } = renderSection();
    expect(container.textContent).toContain('Tool Result Compression');
    expect(container.textContent).toContain('Minimum tokens');
    expect(container.textContent).toContain('Output token budget');
  });

  it('翻译缺失时保存无变更 → noChanges 回退文案', async () => {
    const user = userEvent.setup();
    emptyKeys.forEach((k) => emptyTKeys.add(k));
    renderSection();
    await user.click(screen.getAllByRole('button')[0]);
    await waitFor(() => {
      expect(toastMocks.showToast).toHaveBeenCalledWith('No changes to save', 'info');
    });
  });

  it('翻译缺失时非法输入 → 校验 toast 使用回退标签', async () => {
    const user = userEvent.setup();
    emptyKeys.forEach((k) => emptyTKeys.add(k));
    renderSection();
    const numbers = screen.getAllByRole('spinbutton') as HTMLInputElement[];
    fireEvent.change(numbers[0], { target: { value: '0' } });
    await user.click(screen.getAllByRole('button')[0]);
    await waitFor(() => {
      expect(toastMocks.showToast).toHaveBeenCalledWith('settings.mustBePositiveNumber', 'error');
    });
    fireEvent.change(numbers[0], { target: { value: '3000' } });
    fireEvent.change(numbers[1], { target: { value: '-1' } });
    await user.click(screen.getAllByRole('button')[0]);
    await waitFor(() => {
      expect(toastMocks.showToast).toHaveBeenLastCalledWith('settings.mustBePositiveNumber', 'error');
    });
  });
});
