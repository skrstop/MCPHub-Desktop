// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';
import { toastMocks, invokeMock, emitMock, setupTauriEnv } from '@/test/settingsTestSetup';
import ExportConfigSection from './ExportConfigSection';
import '@/test/expectMatchers';

const exportMCPSettings = vi.fn((): Promise<{ data: unknown }> => Promise.resolve({ data: { a: 1 } }));

const renderSection = (expanded = false) =>
  render(<ExportConfigSection expanded={expanded} onToggle={() => {}} exportMCPSettings={exportMCPSettings} />);

const openExpanded = async (data: unknown = { a: 1 }) => {
  exportMCPSettings.mockResolvedValue({ data });
  renderSection(true);
  await waitFor(() => expect(exportMCPSettings).toHaveBeenCalled());
  await waitFor(() => expect(screen.getByRole('button', { name: /settings.copyToClipboard/ })).toBeEnabled());
};

beforeEach(() => {
  exportMCPSettings.mockResolvedValue({ data: { a: 1 } });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  // restoreAllMocks resets hoisted mock implementations; re-prime the ones used here
  invokeMock.mockImplementation(() => Promise.resolve());
  emitMock.mockImplementation(() => {});
  delete (navigator as unknown as Record<string, unknown>).clipboard;
});

describe('ExportConfigSection', () => {
  it('does not fetch when collapsed', () => {
    renderSection(false);
    expect(exportMCPSettings).not.toHaveBeenCalled();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('fetches and renders pretty-printed object JSON when expanded', async () => {
    await openExpanded({ b: 2 });
    expect(exportMCPSettings).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(
        screen.getByText(
          (_, el) => el?.tagName === 'PRE' && el.textContent === JSON.stringify({ b: 2 }, null, 2),
        ),
      ).toBeInTheDocument(),
    );
  });

  it('uses string data as-is', async () => {
    await openExpanded('{"raw":true}');
    expect(screen.getByText('{"raw":true}')).toBeInTheDocument();
  });

  it('shows error toast when fetch fails', async () => {
    exportMCPSettings.mockRejectedValue(new Error('boom'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    renderSection(true);
    await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('settings.exportError', 'error'));
    expect(errSpy).toHaveBeenCalled();
  });

  it('refetches when expanded toggles', async () => {
    const { rerender } = render(<ExportConfigSection expanded={false} onToggle={() => {}} exportMCPSettings={exportMCPSettings} />);
    rerender(<ExportConfigSection expanded={true} onToggle={() => {}} exportMCPSettings={exportMCPSettings} />);
    await waitFor(() => expect(exportMCPSettings).toHaveBeenCalledTimes(1));
  });

  describe('handleCopyConfig', () => {
    it('returns early when no json (buttons disabled)', () => {
      exportMCPSettings.mockResolvedValue({ data: '' });
      renderSection(true);
      const copyBtn = screen.getByRole('button', { name: /settings.copyToClipboard/ });
      expect(copyBtn).toBeDisabled();
      expect(screen.getByRole('button', { name: /settings.downloadJson/ })).toBeDisabled();
    });

    it('copies via navigator.clipboard in secure context', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
      await openExpanded();
      fireEvent.click(screen.getByRole('button', { name: /settings.copyToClipboard/ }));
      await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('common.copySuccess', 'success'));
      expect(writeText).toHaveBeenCalledWith(JSON.stringify({ a: 1 }, null, 2));
      expect(screen.getByText('common.copied')).toBeInTheDocument();
    });

    it('shows copy failed toast when clipboard write rejects', async () => {
      const writeText = vi.fn().mockRejectedValue(new Error('denied'));
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      await openExpanded();
      fireEvent.click(screen.getByRole('button', { name: /settings.copyToClipboard/ }));
      await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('common.copyFailed', 'error'));
      expect(errSpy).toHaveBeenCalled();
    });

    it('falls back to execCommand when clipboard unavailable', async () => {
      Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
      const execCommand = vi.fn(() => true);
      document.execCommand = execCommand as unknown as typeof document.execCommand;
      await openExpanded();
      fireEvent.click(screen.getByRole('button', { name: /settings.copyToClipboard/ }));
      await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('common.copySuccess', 'success'));
      expect(execCommand).toHaveBeenCalledWith('copy');
      expect(document.querySelector('textarea')).toBeNull();
    });

    it('shows copy failed toast when execCommand throws', async () => {
      Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
      document.execCommand = vi.fn(() => {
        throw new Error('nope');
      }) as unknown as typeof document.execCommand;
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      await openExpanded();
      fireEvent.click(screen.getByRole('button', { name: /settings.copyToClipboard/ }));
      await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('common.copyFailed', 'error'));
      expect(errSpy).toHaveBeenCalled();
      expect(document.querySelector('textarea')).toBeNull();
    });
  });

  describe('handleDownloadConfig', () => {
    it('downloads via Blob URL on web', async () => {
      const revokeObjectURL = vi.fn();
      const createObjectURL = vi.fn(() => 'blob:mock');
      URL.createObjectURL = createObjectURL as typeof URL.createObjectURL;
      URL.revokeObjectURL = revokeObjectURL as typeof URL.revokeObjectURL;
      const clickSpy = vi.fn();
      const origCreate = document.createElement.bind(document);
      vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
        const el = origCreate(tag);
        if (tag === 'a') (el as HTMLAnchorElement).click = clickSpy;
        return el;
      });
      await openExpanded();
      fireEvent.click(screen.getByRole('button', { name: /settings.downloadJson/ }));
      await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('settings.exportSuccess', 'success'));
      expect(createObjectURL).toHaveBeenCalled();
      expect(clickSpy).toHaveBeenCalled();
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock');
      expect(invokeMock).not.toHaveBeenCalled();
    });

    it('saves via Tauri invoke on desktop', async () => {
      setupTauriEnv();
      (invokeMock as unknown as import('vitest').Mock).mockResolvedValue('saved');
      await openExpanded();
      fireEvent.click(screen.getByRole('button', { name: /settings.downloadJson/ }));
      await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('settings.exportSuccess', 'success'));
      expect(invokeMock).toHaveBeenCalledWith('save_settings_json', {
        content: JSON.stringify({ a: 1 }, null, 2),
        fileName: 'mcp_settings.json',
      });
    });

    it('silently ignores cancelled save dialog', async () => {
      setupTauriEnv();
      invokeMock.mockRejectedValue('cancelled');
      await openExpanded();
      fireEvent.click(screen.getByRole('button', { name: /settings.downloadJson/ }));
      await waitFor(() => expect(invokeMock).toHaveBeenCalled());
      expect(toastMocks.showToast).not.toHaveBeenCalled();
    });

    it('shows error toast on non-cancelled invoke failure', async () => {
      setupTauriEnv();
      invokeMock.mockRejectedValue(new Error('disk full'));
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      await openExpanded();
      fireEvent.click(screen.getByRole('button', { name: /settings.downloadJson/ }));
      await waitFor(() => expect(toastMocks.showToast).toHaveBeenCalledWith('settings.exportError', 'error'));
      expect(errSpy).toHaveBeenCalled();
    });
  });
});
