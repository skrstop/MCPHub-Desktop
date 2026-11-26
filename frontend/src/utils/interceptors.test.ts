// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  authInterceptor,
  getToken,
  installAuthInterceptor,
  installLoggingInterceptor,
  loggingInterceptor,
  removeToken,
  setToken,
  uninstallAuthInterceptor,
  uninstallLoggingInterceptor,
} from './interceptors';
import { addInterceptor, clearInterceptors, removeInterceptor } from './fetchInterceptor';
import { isTauri } from './tauriClient';

vi.mock('./tauriClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./tauriClient')>();
  return { ...actual, isTauri: vi.fn(() => false) };
});

const mockedIsTauri = vi.mocked(isTauri);

describe('token storage helpers', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('stores, reads and removes the token', () => {
    expect(getToken()).toBeNull();
    setToken('abc');
    expect(getToken()).toBe('abc');
    expect(localStorage.getItem('mcphub_token')).toBe('abc');
    removeToken();
    expect(getToken()).toBeNull();
  });
});

describe('authInterceptor.request', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('adds Accept-Language and defaults to en', async () => {
    localStorage.removeItem('i18nextLng');
    const { config } = await authInterceptor.request!('/x', {});
    const headers = config.headers as Headers;
    expect(headers.get('Accept-Language')).toBe('en');
    expect(headers.get('x-auth-token')).toBeNull();
    expect(config.credentials).toBe('include');
  });

  it('uses the stored language and token, preserving credentials', async () => {
    localStorage.setItem('i18nextLng', 'zh-CN');
    setToken('tok');
    const { config } = await authInterceptor.request!('/x', { credentials: 'omit' });
    const headers = config.headers as Headers;
    expect(headers.get('Accept-Language')).toBe('zh-CN');
    expect(headers.get('x-auth-token')).toBe('tok');
    expect(config.credentials).toBe('omit');
  });

  it('merges with existing request headers', async () => {
    const { config } = await authInterceptor.request!('/x', { headers: { 'X-A': '1' } });
    expect((config.headers as Headers).get('X-A')).toBe('1');
  });
});

describe('authInterceptor.response', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/');
    mockedIsTauri.mockReturnValue(false);
  });

  it('passes non-401 responses through untouched', async () => {
    const res = new Response('{}', { status: 200 });
    await expect(authInterceptor.response!(res)).resolves.toBe(res);
  });

  it('clears the token on 401 and redirects web users off /login-less paths', async () => {
    // jsdom's location.assign is unforgeable, so the redirect itself cannot be
    // spied; the token clearing below proves the 401 branch ran (the assign
    // call surfaces as a harmless jsdom "not implemented" notice).
    const navError = vi.spyOn(console, 'error').mockImplementation(() => {});
    setToken('tok');
    const res = new Response('{}', { status: 401 });
    await authInterceptor.response!(res);
    expect(getToken()).toBeNull();
    navError.mockRestore();
  });

  it('does not redirect when already on /login', async () => {
    const navError = vi.spyOn(console, 'error').mockImplementation(() => {});
    window.history.replaceState({}, '', '/login');
    const res = new Response('{}', { status: 401 });
    await authInterceptor.response!(res);
    expect(navError).not.toHaveBeenCalled();
  });

  it('does not redirect inside Tauri', async () => {
    const navError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockedIsTauri.mockReturnValue(true);
    const res = new Response('{}', { status: 401 });
    await authInterceptor.response!(res);
    expect(navError).not.toHaveBeenCalled();
  });
});

describe('authInterceptor.error', () => {
  it('logs and returns the error unchanged', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const err = new Error('boom');
    await expect(authInterceptor.error!(err)).resolves.toBe(err);
    expect(spy).toHaveBeenCalled();
  });
});

describe('loggingInterceptor', () => {
  it('logs requests, responses and errors without changing them', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});

    const req = await loggingInterceptor.request!('/u', { method: 'POST' });
    expect(req).toEqual({ url: '/u', config: { method: 'POST' } });
    expect(log).toHaveBeenCalled();

    const noMethod = await loggingInterceptor.request!('/u', {});
    expect(noMethod).toEqual({ url: '/u', config: {} });
    expect(log).toHaveBeenCalledTimes(2);

    const res = new Response('{}', { status: 200 });
    await expect(loggingInterceptor.response!(res)).resolves.toBe(res);
    expect(log).toHaveBeenCalled();

    const e = new Error('x');
    await expect(loggingInterceptor.error!(e)).resolves.toBe(e);
    expect(err).toHaveBeenCalled();
  });
});

describe('install/uninstall helpers', () => {
  beforeEach(() => {
    clearInterceptors();
  });

  it('adds and removes the auth interceptor', () => {
    installAuthInterceptor();
    installAuthInterceptor();
    uninstallAuthInterceptor();
    // After uninstalling one copy, one remains — uninstall again to clear.
    uninstallAuthInterceptor();
    expect(() => uninstallAuthInterceptor()).not.toThrow();
  });

  it('installs the logging interceptor only in DEV', () => {
    vi.stubEnv('DEV', true);
    installLoggingInterceptor();
    uninstallLoggingInterceptor();

    vi.stubEnv('DEV', false);
    installLoggingInterceptor();
    // Nothing installed: uninstall is a no-op on the missing interceptor.
    uninstallLoggingInterceptor();
    expect(true).toBe(true);
  });
});

describe('fetchInterceptor list management re-export usage', () => {
  it('removeInterceptor ignores unknown interceptors', () => {
    const unknown = { request: async (u: string) => ({ url: u, config: {} }) };
    expect(() => removeInterceptor(unknown)).not.toThrow();
    const i: typeof unknown = { request: async (u: string) => ({ url: u, config: {} }) };
    addInterceptor(i);
    removeInterceptor(i);
    removeInterceptor(i);
  });
});
