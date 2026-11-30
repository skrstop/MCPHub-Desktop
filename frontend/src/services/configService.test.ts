import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../utils/fetchInterceptor', () => ({
  apiGet: vi.fn(),
  fetchWithInterceptors: vi.fn(),
}));

vi.mock('../utils/runtime', () => ({
  getBasePath: vi.fn(() => ''),
}));

import { apiGet } from '../utils/fetchInterceptor';
import {
  getPublicConfig,
  getSystemConfigPublic,
  shouldSkipAuth,
} from './configService';

const mockedGet = vi.mocked(apiGet);

beforeEach(() => {
  mockedGet.mockReset();
});

describe('getPublicConfig', () => {
  it('maps a successful payload to skipAuth/permissions/dashboardName', async () => {
    mockedGet.mockResolvedValue({
      success: true,
      data: { skipAuth: true, permissions: { a: 1 }, dashboardName: 'Hub' },
    });
    const out = await getPublicConfig();
    expect(mockedGet).toHaveBeenCalledWith('/public-config');
    expect(out).toEqual({ skipAuth: true, multiUser: false, permissions: { a: 1 }, dashboardName: 'Hub' });
  });

  it('coerces non-true skipAuth to false and defaults permissions to {}', async () => {
    mockedGet.mockResolvedValue({ success: true, data: { skipAuth: 'yes' } });
    const out = await getPublicConfig();
    expect(out).toEqual({ skipAuth: false, multiUser: false, permissions: {}, dashboardName: undefined });
  });

  it('defaults to skipAuth:true when the response is unsuccessful', async () => {
    mockedGet.mockResolvedValue({ success: false, message: 'nope' });
    await expect(getPublicConfig()).resolves.toEqual({ skipAuth: true, multiUser: false });
  });

  it('defaults to skipAuth:true when the request throws', async () => {
    mockedGet.mockRejectedValue(new Error('offline'));
    await expect(getPublicConfig()).resolves.toEqual({ skipAuth: true, multiUser: false });
  });
});

describe('getSystemConfigPublic', () => {
  it('returns the systemConfig on success', async () => {
    const cfg = { routing: { skipAuth: true } };
    mockedGet.mockResolvedValue({ success: true, data: { systemConfig: cfg } });
    const out = await getSystemConfigPublic();
    expect(mockedGet).toHaveBeenCalledWith('/settings');
    expect(out).toBe(cfg);
  });

  it('returns null when systemConfig is missing', async () => {
    mockedGet.mockResolvedValue({ success: true, data: {} });
    await expect(getSystemConfigPublic()).resolves.toBeNull();
  });

  it('returns null when the response is unsuccessful', async () => {
    mockedGet.mockResolvedValue({ success: false });
    await expect(getSystemConfigPublic()).resolves.toBeNull();
  });

  it('returns null when the request throws', async () => {
    mockedGet.mockRejectedValue(new Error('offline'));
    await expect(getSystemConfigPublic()).resolves.toBeNull();
  });
});

describe('shouldSkipAuth', () => {
  it('returns the public config skipAuth value', async () => {
    mockedGet.mockResolvedValue({ success: true, data: { skipAuth: false } });
    await expect(shouldSkipAuth()).resolves.toBe(false);
  });

  it('returns true when the public config defaults to skipAuth', async () => {
    mockedGet.mockResolvedValue({ success: false });
    await expect(shouldSkipAuth()).resolves.toBe(true);
  });

  it('returns false when checking throws', async () => {
    // getPublicConfig swallows apiGet errors, so the only way its promise
    // rejects (reaching shouldSkipAuth's own catch) is its catch handler
    // throwing — force console.debug to throw.
    const debugSpy = vi
      .spyOn(console, 'debug')
      .mockImplementationOnce(() => {
        throw new Error('debug exploded');
      });
    mockedGet.mockRejectedValue(new Error('offline'));
    try {
      await expect(shouldSkipAuth()).resolves.toBe(false);
    } finally {
      debugSpy.mockRestore();
    }
  });
});
