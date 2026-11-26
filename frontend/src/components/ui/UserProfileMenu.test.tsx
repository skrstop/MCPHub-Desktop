// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react';
import React from 'react';
import { MemoryRouter } from 'react-router-dom';

const authState = vi.hoisted(() => ({
  auth: {
    isAuthenticated: true,
    user: { id: 1, username: 'admin', isAdmin: true, permissions: ['*'] } as
      | { id: number; username: string; isAdmin: boolean; permissions: string[] }
      | null,
    skipAuth: false,
  },
  logout: vi.fn(),
  exitGuestMode: vi.fn(() => Promise.resolve()),
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => authState }));

const updateMocks = vi.hoisted(() => ({
  showUpdateBadge: false,
  openAbout: vi.fn(),
}));
vi.mock('@/contexts/UpdateCheckContext', () => ({
  useUpdateCheck: () => updateMocks,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

import UserProfileMenu from './UserProfileMenu';
import '@/test/expectMatchers';

const renderMenu = (collapsed = false) =>
  render(
    <MemoryRouter initialEntries={[collapsed ? '/servers' : '/dashboard']}>
      <UserProfileMenu collapsed={collapsed} version="1.0.0" />
    </MemoryRouter>,
  );

const openMenu = () => {
  const trigger = screen.getByRole('button', { name: /admin|auth\.user/ });
  fireEvent.click(trigger);
  return screen.getByRole('menu');
};

beforeEach(() => {
  vi.clearAllMocks();
  authState.auth.user = { id: 1, username: 'admin', isAdmin: true, permissions: ['*'] };
  authState.auth.skipAuth = false;
  updateMocks.showUpdateBadge = false;
});

afterEach(() => cleanup());

describe('UserProfileMenu keyboard navigation', () => {
  it('ArrowDown 在未聚焦任何项时聚焦第一项', () => {
    renderMenu();
    const menu = openMenu();
    const items = screen.getAllByRole('menuitem');
    expect(document.activeElement).not.toBe(items[0]);
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[0]);
  });

  it('ArrowUp 在未聚焦任何项时聚焦最后一项（而非倒数第二项）', () => {
    renderMenu();
    const menu = openMenu();
    const items = screen.getAllByRole('menuitem');
    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[items.length - 1]);
  });

  it('已聚焦时 ArrowDown/ArrowUp 循环移动', () => {
    renderMenu();
    const menu = openMenu();
    const items = screen.getAllByRole('menuitem');
    items[0].focus();
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[0]);
  });

  it('Home/End 聚焦首/末项；其他按键不移动焦点', () => {
    renderMenu();
    const menu = openMenu();
    const items = screen.getAllByRole('menuitem');
    fireEvent.keyDown(menu, { key: 'End' });
    expect(document.activeElement).toBe(items[items.length - 1]);
    fireEvent.keyDown(menu, { key: 'Home' });
    expect(document.activeElement).toBe(items[0]);
    items[0].focus();
    fireEvent.keyDown(menu, { key: 'a' });
    expect(document.activeElement).toBe(items[0]);
  });
});

describe('UserProfileMenu interactions', () => {
  it('Escape 关闭菜单并恢复触发按钮焦点', async () => {
    renderMenu();
    const trigger = screen.getByRole('button', { name: /admin/ });
    fireEvent.click(trigger);
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('其他按键不关闭菜单', () => {
    renderMenu();
    openMenu();
    fireEvent.keyDown(document, { key: 'a' });
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });

  it('点击外部关闭菜单；点击内部不关闭', () => {
    renderMenu();
    openMenu();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /admin/ }));
    fireEvent.mouseDown(screen.getByRole('menu'));
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });

  it('点击设置项导航并关闭菜单', () => {
    renderMenu();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'nav.settings' }));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('点击关于项打开 About', () => {
    renderMenu();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'about.title' }));
    expect(updateMocks.openAbout).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('非 guest 点击登出调用 logout', () => {
    renderMenu();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'app.logout' }));
    expect(authState.logout).toHaveBeenCalledTimes(1);
    expect(authState.exitGuestMode).not.toHaveBeenCalled();
  });

  it('guest 模式：显示退出 guest 文案并调用 exitGuestMode', async () => {
    authState.auth.skipAuth = true;
    renderMenu();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'app.exitGuestMode' }));
    expect(authState.exitGuestMode).toHaveBeenCalledTimes(1);
    expect(authState.logout).not.toHaveBeenCalled();
  });

  it('user 为 null 时显示默认用户名', () => {
    authState.auth.user = null;
    renderMenu();
    expect(screen.getByRole('button', { name: 'auth.user' })).toBeInTheDocument();
  });

  it('有更新徽标时显示红点', () => {
    updateMocks.showUpdateBadge = true;
    renderMenu();
    openMenu();
    // 触发按钮与 About 项各有一个徽标点
    const menu = screen.getByRole('menu');
    expect(menu.querySelectorAll('span[style]')).toHaveLength(1);
  });

  it('折叠模式：触发按钮带 title，菜单为宽版', () => {
    renderMenu(true);
    const trigger = screen.getByRole('button', { name: /admin/ });
    expect(trigger.getAttribute('title')).toBe('admin');
    fireEvent.click(trigger);
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });
});
