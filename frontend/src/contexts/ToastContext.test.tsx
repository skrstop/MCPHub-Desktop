// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, render, screen, cleanup } from '@testing-library/react';
import React from 'react';
import { ToastProvider, useToast } from './ToastContext';

vi.mock('@/components/ui/Toast', () => ({
  default: ({ toasts }: { toasts: Array<{ id: number; message: string; type: string }> }) => (
    <div data-testid="toast-stack">
      {toasts.map((t) => (
        <div key={t.id} data-testid="toast-item" data-type={t.type}>
          {t.message}
        </div>
      ))}
    </div>
  ),
}));

const ShortProbe: React.FC = () => {
  const { showToast } = useToast();
  return (
    <button onClick={() => showToast('hello', 'info', 10)} data-testid="show-short">
      show
    </button>
  );
};

const Probe: React.FC = () => {
  const { showToast } = useToast();
  return (
    <button onClick={() => showToast('hello')} data-testid="show">
      show
    </button>
  );
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('ToastContext', () => {
  it('useToast 在 Provider 外抛错', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderHook(() => useToast())).toThrow(
      'useToast must be used within a ToastProvider',
    );
    spy.mockRestore();
  });

  it('showToast 默认 info 4s 后自动移除', () => {
    render(
      <ToastProvider>
        <Probe />
      </ToastProvider>,
    );
    act(() => screen.getByTestId('show').click());
    expect(screen.getAllByTestId('toast-item')).toHaveLength(1);
    expect(screen.getByText('hello')).toBeTruthy();
    act(() => vi.advanceTimersByTime(4000));
    expect(screen.queryByTestId('toast-item')).toBeNull();
  });

  it('error/warning 使用 8s，显式 duration 优先', () => {
    const Harness: React.FC = () => {
      const { showToast } = useToast();
      return (
        <>
          <button onClick={() => showToast('e', 'error')} data-testid="err" />
          <button onClick={() => showToast('w', 'warning')} data-testid="warn" />
          <button onClick={() => showToast('s', 'success', 100)} data-testid="short" />
        </>
      );
    };
    render(
      <ToastProvider>
        <Harness />
      </ToastProvider>,
    );
    act(() => {
      screen.getByTestId('err').click();
      screen.getByTestId('warn').click();
      screen.getByTestId('short').click();
    });
    expect(screen.getAllByTestId('toast-item')).toHaveLength(3);
    act(() => vi.advanceTimersByTime(100));
    expect(screen.getAllByTestId('toast-item')).toHaveLength(2);
    act(() => vi.advanceTimersByTime(7900));
    expect(screen.queryByTestId('toast-item')).toBeNull();
  });

  it('超过 MAX_TOASTS=6 时丢弃最旧的', () => {
    const Harness: React.FC = () => {
      const { showToast } = useToast();
      return (
        <button
          onClick={() => {
            for (let i = 0; i < 8; i++) showToast(`m${i}`, 'info', 60000);
          }}
          data-testid="flood"
        />
      );
    };
    render(
      <ToastProvider>
        <Harness />
      </ToastProvider>,
    );
    act(() => screen.getByTestId('flood').click());
    const items = screen.getAllByTestId('toast-item');
    expect(items).toHaveLength(6);
    expect(items[0].textContent).toBe('m2');
    expect(items[5].textContent).toBe('m7');
  });

  it('removeToast 在 timer 缺失时安全跳过清理分支', async () => {
    // 让 setTimeout 返回 falsy 句柄 0，使 removeToast 走到 timer 不存在的分支
    vi.useRealTimers();
    const orig = window.setTimeout;
    const spy = vi
      .spyOn(window, 'setTimeout')
      .mockImplementation(((fn: () => void, ms?: number) => {
        orig(fn, ms);
        return 0;
      }) as unknown as typeof window.setTimeout);
    try {
      render(
        <ToastProvider>
          <ShortProbe />
        </ToastProvider>,
      );
      act(() => screen.getByTestId('show-short').click());
      expect(screen.getByTestId('toast-item')).toBeTruthy();
      await act(async () => {
        await new Promise((r) => orig(r as () => void, 50));
      });
      expect(screen.queryByTestId('toast-item')).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it('卸载时清理所有 pending timers', () => {
    const { unmount } = render(
      <ToastProvider>
        <Probe />
      </ToastProvider>,
    );
    act(() => screen.getByTestId('show').click());
    unmount();
    expect(() => vi.advanceTimersByTime(10000)).not.toThrow();
  });
});
