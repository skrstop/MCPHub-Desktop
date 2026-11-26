import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../utils/fetchInterceptor', () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}));

vi.mock('../utils/interceptors', () => ({
  getToken: vi.fn(),
  setToken: vi.fn(),
  removeToken: vi.fn(),
}));

import { apiGet, apiPost } from '../utils/fetchInterceptor';
import { getToken, setToken, removeToken } from '../utils/interceptors';
import {
  login,
  register,
  getCurrentUser,
  changePassword,
  logout,
  getToken as reexportedGetToken,
  setToken as reexportedSetToken,
  removeToken as reexportedRemoveToken,
} from './authService';

const mockedPost = vi.mocked(apiPost);
const mockedGet = vi.mocked(apiGet);
const mockedGetToken = vi.mocked(getToken);
const mockedSetToken = vi.mocked(setToken);
const mockedRemoveToken = vi.mocked(removeToken);

beforeEach(() => {
  mockedPost.mockReset();
  mockedGet.mockReset();
  mockedGetToken.mockReset();
  mockedSetToken.mockReset();
  mockedRemoveToken.mockReset();
});

describe('token re-exports', () => {
  it('re-exports the token management functions', () => {
    expect(reexportedGetToken).toBe(getToken);
    expect(reexportedSetToken).toBe(setToken);
    expect(reexportedRemoveToken).toBe(removeToken);
  });
});

describe('login', () => {
  it('stores the token and returns the response on success', async () => {
    const resp = { success: true, token: 'tok-1', message: 'ok' };
    mockedPost.mockResolvedValue(resp);
    const out = await login({ username: 'u', password: 'p' });
    expect(mockedPost).toHaveBeenCalledWith('/auth/login', { username: 'u', password: 'p' });
    expect(mockedSetToken).toHaveBeenCalledWith('tok-1');
    expect(out).toBe(resp);
  });

  it('returns failure with the server message when token is missing', async () => {
    mockedPost.mockResolvedValue({ success: true, message: 'no token issued' });
    const out = await login({ username: 'u', password: 'p' });
    expect(out).toEqual({ success: false, message: 'no token issued' });
    expect(mockedSetToken).not.toHaveBeenCalled();
  });

  it('returns failure with the default message when success and no message', async () => {
    mockedPost.mockResolvedValue({ success: false });
    const out = await login({ username: 'u', password: 'p' });
    expect(out).toEqual({ success: false, message: 'Login failed' });
  });

  it('returns the Error message on rejection', async () => {
    mockedPost.mockRejectedValue(new Error('network down'));
    const out = await login({ username: 'u', password: 'p' });
    expect(out).toEqual({ success: false, message: 'network down' });
  });

  it('returns the generic message on non-Error rejection', async () => {
    mockedPost.mockRejectedValue('boom');
    const out = await login({ username: 'u', password: 'p' });
    expect(out).toEqual({ success: false, message: 'An error occurred during login' });
  });
});

describe('register', () => {
  it('stores the token and returns the response on success', async () => {
    const resp = { success: true, token: 'tok-2' };
    mockedPost.mockResolvedValue(resp);
    const out = await register({ username: 'u', password: 'p' });
    expect(mockedPost).toHaveBeenCalledWith('/auth/register', { username: 'u', password: 'p' });
    expect(mockedSetToken).toHaveBeenCalledWith('tok-2');
    expect(out).toBe(resp);
  });

  it('returns failure with the server message when token is missing', async () => {
    mockedPost.mockResolvedValue({ success: true, message: 'denied' });
    const out = await register({ username: 'u', password: 'p' });
    expect(out).toEqual({ success: false, message: 'denied' });
  });

  it('returns the default message when success and no message', async () => {
    mockedPost.mockResolvedValue({ success: false });
    const out = await register({ username: 'u', password: 'p' });
    expect(out).toEqual({ success: false, message: 'Registration failed' });
  });

  it('returns the Error message on rejection', async () => {
    mockedPost.mockRejectedValue(new Error('conflict'));
    const out = await register({ username: 'u', password: 'p' });
    expect(out).toEqual({ success: false, message: 'conflict' });
  });

  it('returns the generic message on non-Error rejection', async () => {
    mockedPost.mockRejectedValue(42);
    const out = await register({ username: 'u', password: 'p' });
    expect(out).toEqual({ success: false, message: 'An error occurred during registration' });
  });
});

describe('getCurrentUser', () => {
  it('returns no-token failure when there is no token', async () => {
    mockedGetToken.mockReturnValue(null);
    const out = await getCurrentUser();
    expect(out).toEqual({ success: false, message: 'No authentication token' });
    expect(mockedGet).not.toHaveBeenCalled();
  });

  it('returns the API response when a token exists', async () => {
    mockedGetToken.mockReturnValue('tok');
    const resp = { success: true, user: { id: 1 } } as never;
    mockedGet.mockResolvedValue(resp);
    const out = await getCurrentUser();
    expect(mockedGet).toHaveBeenCalledWith('/auth/user');
    expect(out).toBe(resp);
  });

  it('returns the generic failure message on rejection', async () => {
    mockedGetToken.mockReturnValue('tok');
    mockedGet.mockRejectedValue(new Error('offline'));
    const out = await getCurrentUser();
    expect(out).toEqual({
      success: false,
      message: 'An error occurred while fetching user data',
    });
  });
});

describe('changePassword', () => {
  it('returns no-token failure when there is no token', async () => {
    mockedGetToken.mockReturnValue(null);
    const out = await changePassword({ currentPassword: 'a', newPassword: 'b' });
    expect(out).toEqual({ success: false, message: 'No authentication token' });
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('posts the credentials and returns the response', async () => {
    mockedGetToken.mockReturnValue('tok');
    const resp = { success: true } as never;
    mockedPost.mockResolvedValue(resp);
    const creds = { currentPassword: 'a', newPassword: 'b' };
    const out = await changePassword(creds);
    expect(mockedPost).toHaveBeenCalledWith('/auth/change-password', creds);
    expect(out).toBe(resp);
  });

  it('returns the generic failure message on rejection', async () => {
    mockedGetToken.mockReturnValue('tok');
    mockedPost.mockRejectedValue(new Error('bad request'));
    const out = await changePassword({ currentPassword: 'a', newPassword: 'b' });
    expect(out).toEqual({
      success: false,
      message: 'An error occurred while changing password',
    });
  });
});

describe('logout', () => {
  it('calls the logout endpoint and removes the token', async () => {
    mockedPost.mockResolvedValue({ success: true } as never);
    await logout();
    expect(mockedPost).toHaveBeenCalledWith('/auth/logout');
    expect(mockedRemoveToken).toHaveBeenCalledTimes(1);
  });

  it('still removes the token when the API call fails', async () => {
    mockedPost.mockRejectedValue(new Error('offline'));
    await expect(logout()).resolves.toBeUndefined();
    expect(mockedRemoveToken).toHaveBeenCalledTimes(1);
  });
});
