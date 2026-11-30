// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import React from 'react';
import { MemoryRouter } from 'react-router-dom';

type ChangeHandler = (event: { matches: boolean }) => void;

const mediaMocks = vi.hoisted(() => ({
  listeners: [] as Array<(event: { matches: boolean }) => void>,
  matches: false,
}));

const routerMocks = vi.hoisted(() => ({ outlet: null as React.FC | null }));

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  const OriginalOutlet = actual.Outlet;
  const Outlet: React.FC = (props) =>
    routerMocks.outlet ? React.createElement(routerMocks.outlet, props) : <OriginalOutlet {...props} />;
  return { ...actual, Outlet };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

// Sidebar stub：暴露 mobileOpen 以断言抽屉状态；点击触发 onCloseMobile
vi.mock('@/components/layout/Sidebar', () => ({
  default: (props: Record<string, unknown>) => (
    <div data-testid="sidebar" data-mobile-open={String(props.mobileOpen)}>
      <button type="button" data-testid="sidebar-close" onClick={props.onCloseMobile as () => void}>
        close
      </button>
    </div>
  ),
}));
vi.mock('@/components/layout/Header', () => ({
  default: ({ onToggleSidebar }: { onToggleSidebar: () => void }) => (
    <button type="button" data-testid="toggle" onClick={onToggleSidebar}>
      toggle
    </button>
  ),
}));
vi.mock('@/components/layout/Content', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/contexts/EmbeddingSyncContext', () => ({
  EmbeddingSyncProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import MainLayout from './MainLayout';
import '@/test/expectMatchers';

const installMatchMedia = () => {
  window.matchMedia = vi.fn((query: string) => ({
    matches: mediaMocks.matches,
    media: query,
    addEventListener: (_: string, cb: ChangeHandler) => {
      mediaMocks.listeners.push(cb);
    },
    removeEventListener: (_: string, cb: ChangeHandler) => {
      mediaMocks.listeners = mediaMocks.listeners.filter((l) => l !== cb);
    },
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
};

const renderLayout = () =>
  render(
    <MemoryRouter initialEntries={['/']}>
      <MainLayout />
    </MemoryRouter>,
  );

beforeEach(() => {
  mediaMocks.listeners = [];
  mediaMocks.matches = false;
  window.localStorage.clear();
  window.localStorage.setItem('mcphub_sidebar_collapsed', 'false');
  installMatchMedia();
});

afterEach(() => {
  cleanup();
  window.innerWidth = 1024;
});

describe('MainLayout mobile drawer breakpoint', () => {
  it('移动抽屉打开后，视口进入桌面态自动关闭', () => {
    window.innerWidth = 500;
    renderLayout();
    expect(screen.getByTestId('sidebar').dataset.mobileOpen).toBe('false');

    // 视口 < 768px：toggle 打开移动抽屉
    fireEvent.click(screen.getByTestId('toggle'));
    expect(screen.getByTestId('sidebar').dataset.mobileOpen).toBe('true');

    // 视口拉宽到 ≥768px：matchMedia change → 抽屉关闭
    expect(mediaMocks.listeners).toHaveLength(1);
    act(() => {
      mediaMocks.listeners[0]({ matches: true });
    });
    expect(screen.getByTestId('sidebar').dataset.mobileOpen).toBe('false');
  });

  it('视口变窄（matches=false）不改变抽屉状态；卸载时移除监听', () => {
    window.innerWidth = 500;
    const { unmount } = renderLayout();
    fireEvent.click(screen.getByTestId('toggle'));
    expect(screen.getByTestId('sidebar').dataset.mobileOpen).toBe('true');

    act(() => {
      mediaMocks.listeners[0]({ matches: false });
    });
    expect(screen.getByTestId('sidebar').dataset.mobileOpen).toBe('true');

    const before = mediaMocks.listeners.length;
    unmount();
    expect(mediaMocks.listeners.length).toBe(before - 1);
  });

  it('Escape 关闭移动抽屉；其他按键不关闭', () => {
    window.innerWidth = 500;
    renderLayout();
    fireEvent.click(screen.getByTestId('toggle'));
    expect(screen.getByTestId('sidebar').dataset.mobileOpen).toBe('true');
    fireEvent.keyDown(window, { key: 'a' });
    expect(screen.getByTestId('sidebar').dataset.mobileOpen).toBe('true');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('sidebar').dataset.mobileOpen).toBe('false');
  });

  it('视口 ≥768px 时 toggle 切换折叠侧栏', () => {
    window.innerWidth = 1024;
    renderLayout();
    fireEvent.click(screen.getByTestId('toggle'));
    // 折叠状态写入 localStorage
    expect(window.localStorage.getItem('mcphub_sidebar_collapsed')).toBe('true');
  });

  it('无 matchMedia（旧环境）时不注册监听也不崩溃', () => {
    const original = window.matchMedia;
    delete (window as unknown as Record<string, unknown>).matchMedia;
    try {
      expect(() => renderLayout()).not.toThrow();
      expect(screen.getByTestId('sidebar').dataset.mobileOpen).toBe('false');
    } finally {
      window.matchMedia = original;
    }
  });

  it('点击侧栏关闭回调关闭抽屉', () => {
    window.innerWidth = 500;
    renderLayout();
    fireEvent.click(screen.getByTestId('toggle'));
    expect(screen.getByTestId('sidebar').dataset.mobileOpen).toBe('true');
    fireEvent.click(screen.getByTestId('sidebar-close'));
    expect(screen.getByTestId('sidebar').dataset.mobileOpen).toBe('false');
  });

  it('localStorage 抛错时折叠初始值为 false', () => {
    const desc = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('blocked');
      },
    });
    try {
      renderLayout();
      expect(screen.getByTestId('sidebar')).toBeInTheDocument();
    } finally {
      if (desc) Object.defineProperty(window, 'localStorage', desc);
    }
  });

  it('懒加载挂起时渲染 PageFallback', () => {
    let resolve!: () => void;
    routerMocks.outlet = () => {
      throw new Promise<void>((res) => { resolve = res; });
    };
    try {
      renderLayout();
      // AppLoading fallback: role="status" region; the i18n mock returns the
      // raw key, so assert on that.
      expect(screen.getByRole('status')).toBeInTheDocument();
      expect(screen.getByText('app.loading')).toBeInTheDocument();
    } finally {
      routerMocks.outlet = null;
      resolve();
    }
  });
});
