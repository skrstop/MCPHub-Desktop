// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getApiBaseUrl,
  getApiUrl,
  getBasePath,
  getRuntimeConfig,
  getSmartRoutingPath,
  loadRuntimeConfig,
} from './runtime';

type ConfigWindow = Window & { __MCPHUB_CONFIG__?: Record<string, unknown> };
// Window 全局声明了 __MCPHUB_CONFIG__?: RuntimeConfig，与局部类型交叉后必填字段冲突；
// 测试刻意注入部分字段以验证回退，故经 unknown 旁路写入。
const setCfg = (v: Record<string, unknown>) => {
  (window as unknown as { __MCPHUB_CONFIG__?: unknown }).__MCPHUB_CONFIG__ = v;
};

describe('runtime', () => {
  beforeEach(() => {
    delete (window as ConfigWindow).__MCPHUB_CONFIG__;
    window.history.replaceState({}, '', '/');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  describe('getRuntimeConfig', () => {
    it('returns defaults when no runtime config is present', () => {
      expect(getRuntimeConfig()).toEqual({ basePath: '', version: 'dev', name: 'mcphub' });
    });

    it('returns the injected runtime config when present', () => {
      setCfg({ basePath: '/hub', version: '1.2.3', name: 'x' });
      expect(getRuntimeConfig()).toEqual({ basePath: '/hub', version: '1.2.3', name: 'x' });
    });
  });

  describe('getBasePath', () => {
    it('returns empty string for empty basePath', () => {
      expect(getBasePath()).toBe('');
    });

    it('prefixes a leading slash when missing', () => {
      setCfg({ basePath: 'hub' });
      expect(getBasePath()).toBe('/hub');
    });

    it('keeps an existing leading slash', () => {
      setCfg({ basePath: '/hub' });
      expect(getBasePath()).toBe('/hub');
    });
  });

  describe('getApiBaseUrl / getApiUrl', () => {
    it('appends /api to the base path', () => {
      expect(getApiBaseUrl()).toBe('/api');
      setCfg({ basePath: '/hub' });
      expect(getApiBaseUrl()).toBe('/hub/api');
    });

    it('normalizes the endpoint leading slash', () => {
      expect(getApiUrl('servers')).toBe('/api/servers');
      expect(getApiUrl('/servers')).toBe('/api/servers');
    });
  });

  describe('getSmartRoutingPath', () => {
    it('defaults to $smart when unset', () => {
      expect(getSmartRoutingPath()).toBe('$smart');
    });

    it('returns the configured smart routing path', () => {
      setCfg({ smartRoutingPath: 'smart' });
      expect(getSmartRoutingPath()).toBe('smart');
    });
  });

  describe('loadRuntimeConfig', () => {
    it('returns config data from the first responding path', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ success: true, data: { basePath: '/x', version: '9', name: 'n' } }),
      });
      vi.stubGlobal('fetch', fetchMock);

      const cfg = await loadRuntimeConfig();
      expect(cfg).toEqual({ basePath: '/x', version: '9', name: 'n' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toBe('/config');
    });

    it('walks candidate paths until one succeeds', async () => {
      window.history.replaceState({}, '', '/sub/page');
      const fetchMock = vi
        .fn()
        .mockRejectedValueOnce(new Error('404'))
        .mockResolvedValueOnce({ ok: false })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ success: true, data: { basePath: '/sub' } }),
        });
      vi.stubGlobal('fetch', fetchMock);

      const cfg = await loadRuntimeConfig();
      expect(cfg).toEqual({ basePath: '/sub' });
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('continues past responses without success data', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ success: false }) })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ success: true, data: { basePath: '/y' } }),
        });
      vi.stubGlobal('fetch', fetchMock);

      expect(await loadRuntimeConfig()).toEqual({ basePath: '/y' });
    });

    it('falls back to defaults when every path fails', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));

      expect(await loadRuntimeConfig()).toEqual({ basePath: '', version: 'dev', name: 'mcphub' });
      expect(warn).toHaveBeenCalled();
    });

    it('falls back to defaults when responses are not ok', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));

      expect(await loadRuntimeConfig()).toEqual({ basePath: '', version: 'dev', name: 'mcphub' });
      expect(warn).toHaveBeenCalled();
    });

    it('uses the outer catch when the inner catch handler itself throws', async () => {
      const err = vi.spyOn(console, 'error').mockImplementation(() => {});
      const debug = vi.spyOn(console, 'debug').mockImplementation(() => {
        throw new Error('debug exploded');
      });
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));

      expect(await loadRuntimeConfig()).toEqual({ basePath: '', version: 'dev', name: 'mcphub' });
      expect(debug).toHaveBeenCalled();
      expect(err).toHaveBeenCalled();
    });
  });
});
