// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';
import { toastMocks, apiMocks, emitMock, setupTauriEnv, emptyTKeys } from '@/test/settingsTestSetup';
import InstallConfigSection from './InstallConfigSection';
import '@/test/expectMatchers';

vi.mock('@/utils/fetchInterceptor', () => ({
  apiPost: (url: string, body?: unknown) => apiMocks.apiPost(url, body),
}));

vi.mock('@/components/RuntimeVersionManager', () => ({
  default: ({ runtime }: { runtime: string }) => <div data-testid={`rvm-${runtime}`} />,
}));

const confirmMock = vi.hoisted(() => vi.fn());
vi.mock('@/components/ui/ConfirmDialog', () => ({
  default: ({ isOpen, onConfirm, onClose }: { isOpen: boolean; onConfirm: () => void; onClose: () => void }) =>
    isOpen ? (
      <div data-testid="confirm-dialog">
        <button data-testid="confirm-ok" onClick={onConfirm}>ok</button>
        <button data-testid="confirm-cancel" onClick={onClose}>cancel</button>
      </div>
    ) : null,
}));

const postMock = apiMocks.apiPost as unknown as import('vitest').Mock;

const draft = { pythonIndexUrl: 'https://pypi', npmRegistry: 'https://npm', baseUrl: 'http://x' };
const noop = () => {};

const renderSection = (props?: Partial<Parameters<typeof InstallConfigSection>[0]>) =>
  render(
    <InstallConfigSection
      expanded={true}
      onToggle={noop}
      loading={false}
      installConfig={draft}
      onChange={noop}
      onSave={noop}
      {...props}
    />,
  );

beforeEach(() => {
  postMock.mockResolvedValue({ success: true, results: {} });
});

afterEach(() => cleanup());

describe('InstallConfigSection', () => {
  it('renders nothing extra when collapsed', () => {
    renderSection({ expanded: false });
    expect(screen.queryByPlaceholderText('settings.pythonIndexUrlPlaceholder')).toBeNull();
  });

  it('renders inputs and runtime managers when expanded', () => {
    renderSection();
    expect(screen.getByDisplayValue('https://pypi')).toBeInTheDocument();
    expect(screen.getByDisplayValue('https://npm')).toBeInTheDocument();
    expect(screen.getByTestId('rvm-node')).toBeInTheDocument();
    expect(screen.getByTestId('rvm-python')).toBeInTheDocument();
  });

  it('calls onChange and onSave for each field', () => {
    const onChange = vi.fn();
    const onSave = vi.fn();
    renderSection({ onChange, onSave });
    fireEvent.change(screen.getByDisplayValue('https://pypi'), { target: { value: 'x' } });
    expect(onChange).toHaveBeenCalledWith('pythonIndexUrl', 'x');
    fireEvent.change(screen.getByDisplayValue('https://npm'), { target: { value: 'y' } });
    expect(onChange).toHaveBeenCalledWith('npmRegistry', 'y');
    const saveButtons = screen.getAllByRole('button', { name: 'common.save' });
    fireEvent.click(saveButtons[0]);
    expect(onSave).toHaveBeenCalledWith('pythonIndexUrl');
    fireEvent.click(saveButtons[1]);
    expect(onSave).toHaveBeenCalledWith('npmRegistry');
  });

  it('disables inputs and buttons while loading', () => {
    renderSection({ loading: true });
    expect(screen.getByDisplayValue('https://pypi')).toBeDisabled();
    expect(screen.getByDisplayValue('https://npm')).toBeDisabled();
    screen.getAllByRole('button', { name: 'common.save' }).forEach((b) => expect(b).toBeDisabled());
    expect(screen.getByRole('button', { name: /settings.clearCache/ })).toBeDisabled();
  });

  it('opens and closes the clear cache dialog', () => {
    renderSection();
    expect(screen.queryByTestId('confirm-dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /settings.clearCache/ }));
    expect(screen.getByTestId('confirm-dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('confirm-cancel'));
    expect(screen.queryByTestId('confirm-dialog')).toBeNull();
  });

  it('clears cache successfully with per-runner summary and emits event on Tauri', async () => {
    setupTauriEnv();
    postMock.mockResolvedValue({
      success: true,
      results: {
        npm: { status: 'cleared' },
        uv: { status: 'skipped' },
        pip: { status: 'failed', message: 'locked' },
      },
    });
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /settings.clearCache/ }));
    fireEvent.click(screen.getByTestId('confirm-ok'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('npm: ✓, uv: settings.clearCacheSkipped, pip: ✗ locked', 'success'),
    );
    expect(postMock).toHaveBeenCalledWith('/cache/clear', {});
    expect(emitMock).toHaveBeenCalledWith('cache://cleared', undefined);
    await waitFor(() => expect(screen.getByRole('button', { name: /settings.clearCache/ })).toBeEnabled());
  });

  it('shows generic success toast when no per-runner results', async () => {
    postMock.mockResolvedValue({ success: true });
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /settings.clearCache/ }));
    fireEvent.click(screen.getByTestId('confirm-ok'));
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('settings.clearCacheSuccess', 'success'));
    expect(emitMock).not.toHaveBeenCalled();
  });

  it('shows error toast with server message when result is unsuccessful', async () => {
    postMock.mockResolvedValue({ success: false, message: 'nope' });
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /settings.clearCache/ }));
    fireEvent.click(screen.getByTestId('confirm-ok'));
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('nope', 'error'));
  });

  it('shows fallback error toast when result is null', async () => {
    postMock.mockResolvedValue(null);
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /settings.clearCache/ }));
    fireEvent.click(screen.getByTestId('confirm-ok'));
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('settings.clearCacheError', 'error'));
  });

  it('shows error toast when apiPost throws', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    postMock.mockRejectedValue(new Error('network'));
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /settings.clearCache/ }));
    fireEvent.click(screen.getByTestId('confirm-ok'));
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('settings.clearCacheError', 'error'));
    expect(errSpy).toHaveBeenCalled();
  });

  it('shows clearing state while request is in flight', async () => {
    let resolvePost: (v: unknown) => void = () => {};
    postMock.mockImplementation(() => new Promise((res) => (resolvePost = res as (v: unknown) => void)));
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /settings.clearCache/ }));
    fireEvent.click(screen.getByTestId('confirm-ok'));
    expect(await screen.findByText('settings.clearingCache')).toBeInTheDocument();
    resolvePost({ success: true, results: {} });
    await waitFor(() => expect(screen.getByRole('button', { name: /settings.clearCache/ })).toBeEnabled());
  });
});

describe('InstallConfigSection 补充分支（翻译缺失回退）', () => {
  const emptyKeys = [
    'settings.clearCacheError',
    'settings.clearCacheSkipped',
    'settings.clearingCache',
    'settings.clearCacheConfirm',
  ];

  const openDialogAndEmptyT = async () => {
    fireEvent.click(screen.getByRole('button', { name: /settings.clearCache/ }));
    expect(screen.getByTestId('confirm-dialog')).toBeInTheDocument();
    emptyKeys.forEach((k) => emptyTKeys.add(k));
  };

  it('清缓存失败且无 message、翻译缺失 → 回退文案', async () => {
    postMock.mockResolvedValue({ success: false });
    const { rerender } = renderSection();
    await openDialogAndEmptyT();
    rerender(
      <InstallConfigSection
        expanded={true}
        onToggle={noop}
        loading={false}
        installConfig={draft}
        onChange={noop}
        onSave={noop}
      />,
    );
    fireEvent.click(screen.getByTestId('confirm-ok'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('Failed to clear cache', 'error'),
    );
  });

  it('skipped 与无 message 的 failed 结果使用回退文案', async () => {
    postMock.mockResolvedValue({
      success: true,
      results: {
        npm: { status: 'skipped' },
        pip: { status: 'failed' },
      },
    });
    renderSection();
    await openDialogAndEmptyT();
    fireEvent.click(screen.getByTestId('confirm-ok'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('npm: skipped, pip: ✗ ', 'success'),
    );
  });

  it('请求抛错且翻译缺失 → 回退错误文案', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    postMock.mockRejectedValue(new Error('network'));
    renderSection();
    await openDialogAndEmptyT();
    fireEvent.click(screen.getByTestId('confirm-ok'));
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('Failed to clear cache', 'error'),
    );
    errSpy.mockRestore();
  });

  it('清缓存进行中且翻译缺失 → 按钮显示 Clearing...', async () => {
    let resolvePost: (v: unknown) => void = () => {};
    postMock.mockImplementation(() => new Promise((res) => (resolvePost = res as (v: unknown) => void)));
    renderSection();
    await openDialogAndEmptyT();
    fireEvent.click(screen.getByTestId('confirm-ok'));
    expect(await screen.findByText('Clearing...')).toBeInTheDocument();
    resolvePost({ success: true, results: {} });
    await waitFor(() =>
      expect(toastMocks.showToast).toHaveBeenCalledWith('settings.clearCacheSuccess', 'success'),
    );
  });
});
