// @vitest-environment jsdom
// Covers the i18n `||` fallback arms and the copied-state reset timers of
// ExportConfigSection with a t() that returns '' (i18next can return empty
// strings for missing keys).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import React from 'react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: () => '' }),
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...a: unknown[]) => invokeMock(...a),
}));
vi.mock('@/contexts/ToastContext', () => ({
  useToast: () => ({ showToast }),
}));
vi.mock('@/components/PermissionChecker', () => ({
  PermissionChecker: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const showToast = vi.fn();
const invokeMock = vi.fn<(...args: any[]) => any>(() => Promise.resolve());
const exportMCPSettings = vi.fn((): Promise<{ data: unknown }> => Promise.resolve({ data: { a: 1 } }));

import ExportConfigSection from './ExportConfigSection';

let buttons: HTMLButtonElement[] = [];

const openExpanded = async () => {
  const { container } = render(
    <ExportConfigSection expanded onToggle={() => {}} exportMCPSettings={exportMCPSettings} />,
  );
  await waitFor(() => expect(container.querySelectorAll('button').length).toBe(2));
  // 等待异步 mcpSettingsJson 加载完成（按钮从 disabled 变为可用），避免点击被空 JSON 早退；
  // 必须在 waitFor 内重新查询——重渲染会替换 DOM 节点，捕获的旧节点属性不再更新
  await waitFor(() =>
    expect((container.querySelectorAll('button')[0] as HTMLButtonElement).disabled).toBe(false),
  );
  buttons = Array.from(container.querySelectorAll('button')) as HTMLButtonElement[];
};

beforeEach(() => {
  vi.clearAllMocks();
  exportMCPSettings.mockResolvedValue({ data: { a: 1 } });
  delete (navigator as unknown as Record<string, unknown>).clipboard;
  document.execCommand = vi.fn(() => true) as unknown as typeof document.execCommand;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete (navigator as unknown as Record<string, unknown>).clipboard;
});

describe('ExportConfigSection (i18n fallbacks + copied reset)', () => {
  it('shows the fallback fetch-error toast', async () => {
    exportMCPSettings.mockRejectedValue(new Error('boom'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<ExportConfigSection expanded onToggle={() => {}} exportMCPSettings={exportMCPSettings} />);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Failed to fetch settings', 'error'));
    expect(errSpy).toHaveBeenCalled();
  });

  it('copies via the clipboard API, shows the fallback toast and resets after 2s', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    await openExpanded();
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(buttons[0]);
    });
    expect(showToast).toHaveBeenCalledWith('Copied to clipboard', 'success');
    const copiedHtml = buttons[0].innerHTML;
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    // the copied state reset restores the original button content
    expect(buttons[0].innerHTML).not.toBe(copiedHtml);
  });

  it('copies via execCommand, shows the fallback toast and resets after 2s', async () => {
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
    await openExpanded();
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(buttons[0]);
    });
    expect(showToast).toHaveBeenCalledWith('Copied to clipboard', 'success');
    const copiedHtml = buttons[0].innerHTML;
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(buttons[0].innerHTML).not.toBe(copiedHtml);
  });

  it('shows the fallback copy-failed toast when execCommand throws', async () => {
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
    document.execCommand = vi.fn(() => {
      throw new Error('nope');
    }) as unknown as typeof document.execCommand;
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await openExpanded();
    fireEvent.click(buttons[0]);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Copy failed', 'error'), { timeout: 5000 });
    expect(errSpy).toHaveBeenCalled();
  });

  it('shows the fallback copy-failed toast when the clipboard write rejects', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await openExpanded();
    fireEvent.click(buttons[0]);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Copy failed', 'error'), { timeout: 5000 });
    expect(errSpy).toHaveBeenCalled();
  });

  it('saves via Tauri with the fallback success toast', async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    invokeMock.mockResolvedValue('saved');
    await openExpanded();
    fireEvent.click(buttons[1]);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Settings exported successfully', 'success'));
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it('downloads on the web with the fallback success toast', async () => {
    const createObjectURL = vi.fn(() => 'blob:mock');
    URL.createObjectURL = createObjectURL as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn() as typeof URL.revokeObjectURL;
    await openExpanded();
    fireEvent.click(buttons[1]);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Settings exported successfully', 'success'));
  });

  it('shows the fallback export-error toast on desktop failures', async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    invokeMock.mockRejectedValue(new Error('disk full'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await openExpanded();
    fireEvent.click(buttons[1]);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Failed to export settings', 'error'));
    expect(errSpy).toHaveBeenCalled();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });
});
