// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor, cleanup, renderHook } from '@testing-library/react';
import { afterEach } from 'vitest';
import React from 'react';

const authServiceMocks = vi.hoisted(() => ({
  getToken: vi.fn<() => string | null>(() => null),
  getCurrentUser: vi.fn(),
  removeToken: vi.fn(),
  login: vi.fn(),
  register: vi.fn(),
  logout: vi.fn(),
}));
vi.mock('../services/authService', () => authServiceMocks);

const getPublicConfig = vi.hoisted(() => vi.fn());
vi.mock('../services/configService', () => ({ getPublicConfig: (...a: unknown[]) => getPublicConfig(...a) }));

const apiPut = vi.hoisted(() => vi.fn());
vi.mock('../utils/fetchInterceptor', () => ({ apiPut: (...a: unknown[]) => apiPut(...a) }));

vi.mock('react-i18next', () => {
  const t = (k: string) => k;
  return { useTranslation: () => ({ t }) };
});

import { AuthProvider, useAuth } from './AuthContext';

const Probe: React.FC<{ onReady?: (a: ReturnType<typeof useAuth>) => void }> = ({ onReady }) => {
  const ctx = useAuth();
  onReady?.(ctx);
  return (
    <div>
      <span data-testid="loading">{String(ctx.auth.loading)}</span>
      <span data-testid="authed">{String(ctx.auth.isAuthenticated)}</span>
      <span data-testid="user">{ctx.auth.user ? ctx.auth.user.username : 'none'}</span>
      <span data-testid="error">{ctx.auth.error ?? ''}</span>
      <span data-testid="skip">{String(!!(ctx.auth as { skipAuth?: boolean }).skipAuth)}</span>
    </div>
  );
};

const renderAuth = (onReady?: (a: ReturnType<typeof useAuth>) => void) =>
  render(
    <AuthProvider>
      <Probe onReady={onReady} />
    </AuthProvider>,
  );

const user = { id: 1, username: 'admin', isAdmin: true, permissions: ['*'] };

beforeEach(() => {
  vi.clearAllMocks();
  authServiceMocks.getToken.mockReturnValue(null);
  getPublicConfig.mockResolvedValue({ skipAuth: false, permissions: ['*'] });
});

afterEach(() => {
  cleanup();
});

describe('AuthContext', () => {
  it('skipAuth=true 时进入免登录访客态', async () => {
    getPublicConfig.mockResolvedValue({ skipAuth: true, permissions: ['p1'] });
    authServiceMocks.getToken.mockReturnValue('tok');
    renderAuth();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    expect(screen.getByTestId('authed').textContent).toBe('true');
    expect(screen.getByTestId('skip').textContent).toBe('true');
    expect(screen.getByTestId('user').textContent).toBe('auth.skipAuthGuestName');
    expect(authServiceMocks.getCurrentUser).not.toHaveBeenCalled();
  });

  it('无 token 时保持未认证', async () => {
    renderAuth();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    expect(screen.getByTestId('authed').textContent).toBe('false');
    expect(screen.getByTestId('user').textContent).toBe('none');
  });

  it('有 token 且 getCurrentUser 成功 → 认证', async () => {
    authServiceMocks.getToken.mockReturnValue('tok');
    authServiceMocks.getCurrentUser.mockResolvedValue({ success: true, user });
    renderAuth();
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('admin'));
    expect(screen.getByTestId('authed').textContent).toBe('true');
  });

  it('getCurrentUser 返回 success=false → 清 token 并保持未认证', async () => {
    authServiceMocks.getToken.mockReturnValue('tok');
    authServiceMocks.getCurrentUser.mockResolvedValue({ success: false });
    renderAuth();
    await waitFor(() => expect(authServiceMocks.removeToken).toHaveBeenCalled());
    expect(screen.getByTestId('authed').textContent).toBe('false');
  });

  it('getCurrentUser 抛错 → 清 token 并保持未认证', async () => {
    authServiceMocks.getToken.mockReturnValue('tok');
    authServiceMocks.getCurrentUser.mockRejectedValue(new Error('boom'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    renderAuth();
    await waitFor(() => expect(authServiceMocks.removeToken).toHaveBeenCalled());
    expect(screen.getByTestId('authed').textContent).toBe('false');
    spy.mockRestore();
  });

  it('getPublicConfig 抛错 → 外层兜底清除 loading', async () => {
    getPublicConfig.mockRejectedValue(new Error('net'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    renderAuth();
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    expect(screen.getByTestId('authed').textContent).toBe('false');
    spy.mockRestore();
  });

  it('login 成功 → 认证并返回 isUsingDefaultPassword', async () => {
    authServiceMocks.login.mockResolvedValue({
      success: true,
      token: 't',
      user,
      isUsingDefaultPassword: true,
    });
    let ctx!: ReturnType<typeof useAuth>;
    renderAuth((a) => (ctx = a));
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    await act(async () => {
      const res = await ctx.login('u', 'p');
      expect(res.success).toBe(true);
      expect(res.isUsingDefaultPassword).toBe(true);
    });
    expect(screen.getByTestId('authed').textContent).toBe('true');
    expect(screen.getByTestId('user').textContent).toBe('admin');
  });

  it('login 失败 → 设置 error 并返回 message', async () => {
    authServiceMocks.login.mockResolvedValue({ success: false, message: 'bad creds' });
    let ctx!: ReturnType<typeof useAuth>;
    renderAuth((a) => (ctx = a));
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    await act(async () => {
      const res = await ctx.login('u', 'p');
      expect(res.success).toBe(false);
      expect(res.message).toBe('bad creds');
    });
    expect(screen.getByTestId('error').textContent).toBe('bad creds');
    expect(screen.getByTestId('authed').textContent).toBe('false');
  });

  it('login 抛 Error → 返回 error.message', async () => {
    authServiceMocks.login.mockRejectedValue(new Error('network down'));
    let ctx!: ReturnType<typeof useAuth>;
    renderAuth((a) => (ctx = a));
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    await act(async () => {
      const res = await ctx.login('u', 'p');
      expect(res.success).toBe(false);
      expect(res.message).toBe('network down');
    });
    expect(screen.getByTestId('error').textContent).toBe('Authentication failed');
  });

  it('login 抛非 Error → message 为 undefined', async () => {
    authServiceMocks.login.mockRejectedValue('str');
    let ctx!: ReturnType<typeof useAuth>;
    renderAuth((a) => (ctx = a));
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    await act(async () => {
      const res = await ctx.login('u', 'p');
      expect(res.success).toBe(false);
      expect(res.message).toBeUndefined();
    });
  });

  it('register 成功 → 认证', async () => {
    authServiceMocks.register.mockResolvedValue({ success: true, token: 't', user });
    let ctx!: ReturnType<typeof useAuth>;
    renderAuth((a) => (ctx = a));
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    await act(async () => {
      await expect(ctx.register('u', 'p', true)).resolves.toBe(true);
    });
    expect(authServiceMocks.register).toHaveBeenCalledWith({ username: 'u', password: 'p', isAdmin: true });
    expect(screen.getByTestId('authed').textContent).toBe('true');
  });

  it('register 失败 → error 与 false', async () => {
    authServiceMocks.register.mockResolvedValue({ success: false, message: 'exists' });
    let ctx!: ReturnType<typeof useAuth>;
    renderAuth((a) => (ctx = a));
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    await act(async () => {
      await expect(ctx.register('u', 'p')).resolves.toBe(false);
    });
    expect(screen.getByTestId('error').textContent).toBe('exists');
  });

  it('register 抛错 → false', async () => {
    authServiceMocks.register.mockRejectedValue(new Error('x'));
    let ctx!: ReturnType<typeof useAuth>;
    renderAuth((a) => (ctx = a));
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    await act(async () => {
      await expect(ctx.register('u', 'p')).resolves.toBe(false);
    });
    expect(screen.getByTestId('error').textContent).toBe('Registration failed');
  });

  it('logout 清空认证态', async () => {
    authServiceMocks.getToken.mockReturnValue('tok');
    authServiceMocks.getCurrentUser.mockResolvedValue({ success: true, user });
    let ctx!: ReturnType<typeof useAuth>;
    renderAuth((a) => (ctx = a));
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('admin'));
    // logout() now re-runs loadUser (to refresh the multiUser flag for the
    // login page) — simulate the token being gone before it runs.
    authServiceMocks.getToken.mockReturnValue(null);
    act(() => ctx.logout());
    expect(authServiceMocks.logout).toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('authed').textContent).toBe('false'));
  });

  it('exitGuestMode 默认调用 apiPut 关闭 skipAuth', async () => {
    apiPut.mockResolvedValue({});
    let ctx!: ReturnType<typeof useAuth>;
    renderAuth((a) => (ctx = a));
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    await act(async () => {
      await ctx.exitGuestMode();
    });
    expect(apiPut).toHaveBeenCalledWith('/system-config', { routing: { skipAuth: false } });
    expect(authServiceMocks.logout).toHaveBeenCalled();
    expect(screen.getByTestId('authed').textContent).toBe('false');
  });

  it('exitGuestMode 在 apiPut 抛错时不登出并报错（R37：静默登出会让用户误以为已启用认证）', async () => {
    apiPut.mockRejectedValue(new Error('put fail'));
    const dbg = vi.spyOn(console, 'debug').mockImplementation(() => {});
    let ctx!: ReturnType<typeof useAuth>;
    renderAuth((a) => (ctx = a));
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    await act(async () => {
      await ctx.exitGuestMode();
    });
    expect(dbg).toHaveBeenCalled();
    // R37: server write failed — stay logged in as guest and surface the error.
    expect(authServiceMocks.logout).not.toHaveBeenCalled();
    expect(ctx.auth.error).toBeTruthy();
    dbg.mockRestore();
  });

  it('exitGuestMode skipServerUpdate=true 跳过 apiPut', async () => {
    let ctx!: ReturnType<typeof useAuth>;
    renderAuth((a) => (ctx = a));
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    await act(async () => {
      await ctx.exitGuestMode({ skipServerUpdate: true });
    });
    expect(apiPut).not.toHaveBeenCalled();
    expect(authServiceMocks.logout).toHaveBeenCalled();
  });

  it('reloadAuth 重新拉取用户', async () => {
    authServiceMocks.getToken.mockReturnValue('tok');
    authServiceMocks.getCurrentUser.mockResolvedValue({ success: true, user });
    let ctx!: ReturnType<typeof useAuth>;
    renderAuth((a) => (ctx = a));
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('admin'));
    authServiceMocks.getCurrentUser.mockResolvedValue({ success: true, user: { ...user, username: 'admin2' } });
    await act(async () => {
      await ctx.reloadAuth();
    });
    expect(screen.getByTestId('user').textContent).toBe('admin2');
  });

  it('在 Provider 外使用 useAuth 返回默认空实现', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result } = renderHook(() => useAuth());
    expect(result.current.auth.isAuthenticated).toBe(false);
    await expect(result.current.login('u', 'p')).resolves.toEqual({ success: false });
    await expect(result.current.register('u', 'p')).resolves.toBe(false);
    await expect(result.current.exitGuestMode()).resolves.toBeUndefined();
    await expect(result.current.reloadAuth()).resolves.toBeUndefined();
    expect(() => result.current.logout()).not.toThrow();
    spy.mockRestore();
  });

  it('login 失败且无 message → 使用默认错误文案', async () => {
    authServiceMocks.login.mockResolvedValue({ success: false });
    let ctx!: ReturnType<typeof useAuth>;
    renderAuth((a) => (ctx = a));
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    await act(async () => {
      const res = await ctx.login('u', 'p');
      expect(res.success).toBe(false);
      expect(res.message).toBeUndefined();
    });
    expect(screen.getByTestId('error').textContent).toBe('Authentication failed');
  });

  it('register 失败且无 message → 使用默认错误文案', async () => {
    authServiceMocks.register.mockResolvedValue({ success: false });
    let ctx!: ReturnType<typeof useAuth>;
    renderAuth((a) => (ctx = a));
    await waitFor(() => expect(screen.getByTestId('loading').textContent).toBe('false'));
    await act(async () => {
      await expect(ctx.register('u', 'p')).resolves.toBe(false);
    });
    expect(screen.getByTestId('error').textContent).toBe('Registration failed');
  });
});
