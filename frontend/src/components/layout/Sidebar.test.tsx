// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import React from 'react';
import { MemoryRouter } from 'react-router-dom';

const authState = vi.hoisted(() => ({
  auth: {
    isAuthenticated: true,
    user: { id: 1, username: 'admin', isAdmin: true, permissions: ['*'] } as
      | { id: number; username: string; isAdmin: boolean; permissions: string[]; domainPermissions?: string[] }
      | null,
    skipAuth: false,
  },
  reloadAuth: vi.fn(),
  exitGuestMode: vi.fn(),
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => authState }));

vi.mock('@/contexts/BrandingContext', () => ({
  useBranding: () => ({ dashboardTitle: 'MCPHub' }),
}));
const serverState = vi.hoisted(() => ({ allServers: [{ name: 'a' }, { name: 'b' }] }));
vi.mock('@/contexts/ServerContext', () => ({
  useServerContext: () => ({ allServers: serverState.allServers }),
}));
const listState = vi.hoisted(() => ({
  groups: [{ name: 'g' }] as unknown[],
  skills: [{ name: 's' }] as unknown[],
  ragDocs: [{ name: 'r' }] as unknown[],
  prompts: [{ name: 'p' }] as unknown[],
  resources: [] as unknown[],
}));
vi.mock('@/contexts/BuiltinDataContext', () => ({
  useBuiltinData: () => ({ prompts: listState.prompts, resources: listState.resources }),
}));
vi.mock('@/hooks/useGroupData', () => ({ useGroupData: () => ({ groups: listState.groups }) }));
vi.mock('@/hooks/useSkillData', () => ({ useSkillData: () => ({ skills: listState.skills }) }));
vi.mock('@/hooks/useRagData', () => ({ useRagData: () => ({ ragDocs: listState.ragDocs }) }));
const settingsState = vi.hoisted(() => ({
  routingConfig: { multiUser: true, skipAuth: false },
}));
vi.mock('@/hooks/useSettingsData', () => ({ useSettingsData: () => settingsState }));
vi.mock('@/components/PermissionChecker', () => ({
  PermissionChecker: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  usePermissionCheck: () => true,
}));

const activityMocks = vi.hoisted(() => ({
  impl: (() => Promise.resolve(true)) as () => Promise<boolean>,
}));
vi.mock('@/services/activityService', () => ({
  checkActivityAvailable: () => activityMocks.impl(),
}));

const tauriState = vi.hoisted(() => ({ tauri: false }));
vi.mock('@/utils/tauriClient', () => ({ isTauri: () => tauriState.tauri }));
vi.mock('@/components/ui/UserProfileMenu', () => ({ default: () => <div data-testid="upm" /> }));

import Sidebar from './Sidebar';
import '@/test/expectMatchers';

const renderSidebar = (props?: { collapsed?: boolean; mobileOpen?: boolean; onCloseMobile?: () => void }) =>
  render(
    <MemoryRouter>
      <Sidebar collapsed={props?.collapsed ?? false} mobileOpen={props?.mobileOpen} onCloseMobile={props?.onCloseMobile} />
    </MemoryRouter>,
  );

const adminUser = { id: 1, username: 'admin', isAdmin: true, permissions: ['*'] };

beforeEach(() => {
  authState.auth.user = adminUser;
  settingsState.routingConfig = { multiUser: true, skipAuth: false };
  serverState.allServers = [{ name: 'a' }, { name: 'b' }];
  tauriState.tauri = false;
  activityMocks.impl = () => Promise.resolve(true);
});

afterEach(() => cleanup());

describe('Sidebar /users gating（多用户体系）', () => {
  it('多用户开启：admin 渲染用户菜单', () => {
    renderSidebar();
    expect(screen.getByRole('link', { name: /nav\.users/ })).toBeInTheDocument();
  });

  it('多用户关闭：不渲染用户菜单', () => {
    settingsState.routingConfig = { multiUser: false, skipAuth: false };
    renderSidebar();
    expect(screen.queryByRole('link', { name: /nav\.users/ })).not.toBeInTheDocument();
  });

  it('免登录（skipAuth）同步关闭多用户：不渲染用户菜单', () => {
    settingsState.routingConfig = { multiUser: true, skipAuth: true };
    renderSidebar();
    expect(screen.queryByRole('link', { name: /nav\.users/ })).not.toBeInTheDocument();
  });
});

describe('Sidebar /skills gating', () => {
  it('admin 渲染 skills 项', () => {
    renderSidebar();
    expect(screen.getByRole('link', { name: /nav\.skills/ })).toBeInTheDocument();
  });

  it('非 admin 不渲染 skills 项', () => {
    authState.auth.user = { id: 2, username: 'u', isAdmin: false, permissions: [], domainPermissions: [] };
    renderSidebar();
    expect(screen.queryByRole('link', { name: /nav\.skills/ })).not.toBeInTheDocument();
  });

  it('未登录（user 为 null）视觉层放行（后端 require_access 为最终防线）', () => {
    authState.auth.user = null;
    renderSidebar();
    expect(screen.getByRole('link', { name: /nav\.skills/ })).toBeInTheDocument();
  });

  it('非管理员无 skills 域授权时不渲染 skills 项', () => {
    authState.auth.user = { id: 3, username: 'u', isAdmin: false, permissions: [], domainPermissions: [] };
    renderSidebar();
    expect(screen.queryByRole('link', { name: /nav\.skills/ })).not.toBeInTheDocument();
  });
});

describe('Sidebar rendering', () => {
  it('admin 且 activity 可用时渲染 activity 项与徽标', async () => {
    renderSidebar();
    await screen.findByRole('link', { name: /nav\.activity/ });
    expect(screen.getByText('2')).toBeInTheDocument();
  });

  it('activity 检查失败时不渲染 activity 项', async () => {
    activityMocks.impl = () => Promise.reject(new Error('down'));
    renderSidebar();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole('link', { name: /nav\.activity/ })).not.toBeInTheDocument();
  });

  it('非 admin 不发起 activity 检查且不渲染 activity 项', async () => {
    authState.auth.user = { id: 2, username: 'u', isAdmin: false, permissions: [], domainPermissions: [] };
    const spy = vi.fn(() => Promise.resolve(true));
    activityMocks.impl = spy;
    renderSidebar();
    await act(async () => {
      await Promise.resolve();
    });
    expect(spy).not.toHaveBeenCalled();
    expect(screen.queryByRole('link', { name: /nav\.activity/ })).not.toBeInTheDocument();
  });

  it('卸载后 activity 结果不再写入状态', async () => {
    let resolve!: (v: boolean) => void;
    activityMocks.impl = () => new Promise<boolean>((res) => { resolve = res; });
    const { unmount } = renderSidebar();
    unmount();
    await act(async () => {
      resolve(true);
    });
  });

  it('卸载后 activity 失败不再写入状态', async () => {
    let reject!: (e: Error) => void;
    activityMocks.impl = () => new Promise<boolean>((_, rej) => { reject = rej; });
    const { unmount } = renderSidebar();
    unmount();
    await act(async () => {
      reject(new Error('down'));
    });
  });

  it('Tauri 环境渲染 decision 项', () => {
    tauriState.tauri = true;
    renderSidebar();
    expect(screen.getByRole('link', { name: /nav\.decision/ })).toBeInTheDocument();
  });

  it('列表为空时徽标为 undefined（无数字徽标）', () => {
    serverState.allServers = [];
    renderSidebar();
    const serversLink = screen.getByRole('link', { name: 'nav.servers' });
    expect(serversLink.getAttribute('title')).toBeNull();
  });

  it('所有列表为空时各徽标均为 undefined', () => {
    serverState.allServers = [];
    listState.groups = [];
    listState.skills = [];
    listState.ragDocs = [];
    listState.prompts = [];
    renderSidebar();
    for (const name of ['nav.servers', 'nav.groups', 'nav.prompts', 'nav.skills']) {
      expect(screen.getByRole('link', { name }).getAttribute('title')).toBeNull();
    }
    expect(screen.getByRole('link', { name: /nav\.rag/ }).getAttribute('title')).toBeNull();
  });

  it('折叠模式：紧凑渲染 + tooltip', () => {
    renderSidebar({ collapsed: true });
    const serversLink = screen.getByRole('link', { name: 'nav.servers (2)' });
    expect(serversLink.getAttribute('title')).toBe('nav.servers (2)');
    expect(serversLink.getAttribute('aria-label')).toBe('nav.servers (2)');
    const marketLink = screen.getByRole('link', { name: 'nav.market' });
    expect(marketLink.getAttribute('title')).toBe('nav.market');
  });

  it('移动抽屉打开：渲染关闭按钮，点击回调 onCloseMobile', () => {
    const onCloseMobile = vi.fn();
    renderSidebar({ mobileOpen: true, onCloseMobile });
    fireEvent.click(screen.getByRole('button', { name: 'app.closeButton' }));
    expect(onCloseMobile).toHaveBeenCalledTimes(1);
  });

  it('移动抽屉关闭：不渲染关闭按钮', () => {
    renderSidebar();
    expect(screen.queryByRole('button', { name: 'app.closeButton' })).not.toBeInTheDocument();
  });
});
