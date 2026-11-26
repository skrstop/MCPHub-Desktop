// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addInterceptor,
  apiDelete,
  apiGet,
  apiPatch,
  apiPost,
  apiPut,
  apiRequest,
  clearInterceptors,
  fetchWithInterceptors,
  removeInterceptor,
  type FetchInterceptor,
} from './fetchInterceptor';
import { isTauri, invokeMapped, mapRestToCommand } from './tauriClient';
import { getApiBaseUrl } from './runtime';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

vi.mock('./tauriClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./tauriClient')>();
  return {
    ...actual,
    isTauri: vi.fn(() => false),
    invokeMapped: vi.fn(async (cmd: string, args: Record<string, unknown>) => ({
      success: true,
      command: cmd,
      args,
    })),
  };
});

const mockedIsTauri = vi.mocked(isTauri);
const mockedInvokeMapped = vi.mocked(invokeMapped);

describe('interceptor registry', () => {
  beforeEach(() => clearInterceptors());

  it('add/remove/clear manage the registry', async () => {
    const a: FetchInterceptor = { request: async (u, c) => ({ url: u + 'a', config: c }) };
    const b: FetchInterceptor = { request: async (u, c) => ({ url: u + 'b', config: c }) };
    addInterceptor(a);
    addInterceptor(b);
    removeInterceptor(a);
    removeInterceptor(a); // no-op

    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    await fetchWithInterceptors('http://x/', {});
    expect(fetchMock).toHaveBeenCalledWith('http://x/b', {});
  });

  it('applies request and response interceptors in order', async () => {
    const calls: string[] = [];
    addInterceptor({
      request: async (u, c) => {
        calls.push('req1');
        return { url: u + '?1', config: c };
      },
      response: async (r) => {
        calls.push('res1');
        return r;
      },
    });
    addInterceptor({
      request: async (u, c) => {
        calls.push('req2');
        return { url: u + '&2', config: c };
      },
      response: async (r) => {
        calls.push('res2');
        return r;
      },
    });
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);

    const res = await fetchWithInterceptors('http://x/', {});
    expect(calls).toEqual(['req1', 'req2', 'res1', 'res2']);
    expect(fetchMock).toHaveBeenCalledWith('http://x/?1&2', {});
    expect(res.status).toBe(200);
  });

  it('runs error interceptors and rethrows the processed error', async () => {
    addInterceptor({ error: async (e) => new Error('wrapped:' + e.message) });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('net')));

    await expect(fetchWithInterceptors('http://x/', {})).rejects.toThrow('wrapped:net');
  });

  it('skips interceptors without an error handler', async () => {
    addInterceptor({ request: async (u, c) => ({ url: u, config: c }) });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('raw2')));
    await expect(fetchWithInterceptors('http://x/', {})).rejects.toThrow('raw2');
  });

  it('rethrows the raw error when no error interceptor exists', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('raw')));
    await expect(fetchWithInterceptors('http://x/', {})).rejects.toThrow('raw');
  });
});

describe('fetchWithInterceptors button loading tracking', () => {
  beforeEach(() => clearInterceptors());
  afterEach(() => vi.restoreAllMocks());

  const clickButton = () => {
    const btn = document.createElement('button');
    document.body.appendChild(btn);
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return btn;
  };

  it('marks the last clicked button as loading during the request and cleans up after', async () => {
    let resolveFetch!: (v: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => new Promise<Response>((r) => (resolveFetch = r))),
    );
    const btn = clickButton();
    const pending = fetchWithInterceptors('http://x/', {});
    expect(btn.classList.contains('is-loading')).toBe(true);

    resolveFetch(new Response('{}'));
    await pending;
    expect(btn.classList.contains('is-loading')).toBe(false);

    // The 100ms click timeout clears the tracked button: a later request no
    // longer touches the (stale) clicked button.
    await new Promise((r) => setTimeout(r, 150));
    const stale = clickButton();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}')));
    await fetchWithInterceptors('http://x/', {});
    expect(stale.classList.contains('is-loading')).toBe(false);
  });

  it('keeps loading while concurrent requests are in flight', async () => {
    const resolvers: Array<(v: Response) => void> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => new Promise<Response>((r) => resolvers.push(r))),
    );
    const btn = clickButton();
    const p1 = fetchWithInterceptors('http://x/', {});
    const p2 = fetchWithInterceptors('http://x/', {});
    resolvers[0](new Response('{}'));
    await p1;
    expect(btn.classList.contains('is-loading')).toBe(true);
    resolvers[1](new Response('{}'));
    await p2;
    expect(btn.classList.contains('is-loading')).toBe(false);
  });

  it('removes the loading class even when the request fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('x')));
    const btn = clickButton();
    await expect(fetchWithInterceptors('http://x/', {})).rejects.toThrow('x');
    expect(btn.classList.contains('is-loading')).toBe(false);
  });
});

describe('apiRequest — Tauri desktop path', () => {
  beforeEach(() => {
    clearInterceptors();
    mockedIsTauri.mockReturnValue(true);
    mockedInvokeMapped.mockClear();
  });

  it('routes mapped commands through invokeMapped', async () => {
    const result = await apiRequest('/servers');
    expect(mockedInvokeMapped).toHaveBeenCalledWith('list_servers', {});
    expect(result).toEqual({ success: true, command: 'list_servers', args: {} });
  });

  it('strips the /api base prefix and normalizes the leading slash', async () => {
    await apiRequest('servers');
    expect(mockedInvokeMapped).toHaveBeenCalledWith('list_servers', {});

    await apiRequest('/api/servers');
    expect(mockedInvokeMapped).toHaveBeenCalledWith('list_servers', {});
    expect(getApiBaseUrl()).toBe('/api');
  });

  it('parses JSON bodies and falls back to the raw string', async () => {
    await apiRequest('/tools/call', {
      method: 'POST',
      body: JSON.stringify({ toolName: 't' }),
    });
    expect(mockedInvokeMapped).toHaveBeenCalledWith('call_tool', {
      serverName: '',
      toolName: 't',
      arguments: {},
    });

    await apiRequest('/tools/call', { method: 'POST', body: 'not-json' });
    expect(mockedInvokeMapped).toHaveBeenLastCalledWith('call_tool', {
      serverName: '',
      toolName: '',
      arguments: {},
    });
  });

  it('returns a failure envelope when invokeMapped rejects', async () => {
    mockedInvokeMapped.mockRejectedValueOnce(new Error('boom'));
    expect(await apiRequest('/servers')).toEqual({ success: false, message: 'boom' });

    mockedInvokeMapped.mockRejectedValueOnce('plain');
    expect(await apiRequest('/servers')).toEqual({ success: false, message: 'plain' });
  });
});

describe('apiRequest — web path', () => {
  beforeEach(() => {
    clearInterceptors();
    mockedIsTauri.mockReturnValue(false);
  });

  it('parses JSON responses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true, data: 1 }), { status: 200 })),
    );
    expect(await apiRequest('/servers')).toEqual({ success: true, data: 1 });
  });

  it('falls back to a generic envelope when the body is not JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('ok', { status: 200, statusText: 'OK' })),
    );
    expect(await apiRequest('/servers')).toEqual({ success: true, message: 'Request successful' });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('<html>', { status: 502, statusText: 'Bad Gateway' })),
    );
    expect(await apiRequest('/servers')).toEqual({
      success: false,
      message: 'HTTP 502: Bad Gateway',
    });
  });

  it('marks non-ok JSON envelopes as failed when success is not already false', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ data: 1 }), { status: 500, statusText: 'ISE' }),
      ),
    );
    expect(await apiRequest('/servers')).toEqual({
      data: 1,
      success: false,
      message: 'HTTP 500: ISE',
    });
  });

  it('keeps explicit failure envelopes from the server', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ success: false, message: 'nope' }), { status: 400 }),
      ),
    );
    expect(await apiRequest('/servers')).toEqual({ success: false, message: 'nope' });
  });

  it('returns an error envelope when fetch itself fails', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    expect(await apiRequest('/servers')).toEqual({ success: false, message: 'offline' });
    expect(spy).toHaveBeenCalled();

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue('str'));
    expect(await apiRequest('/servers')).toEqual({
      success: false,
      message: 'An unknown error occurred',
    });
  });
});

describe('api convenience methods', () => {
  beforeEach(() => {
    clearInterceptors();
    mockedIsTauri.mockReturnValue(false);
  });

  it('sends the right method, headers and bodies', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ success: true })));
    vi.stubGlobal('fetch', fetchMock);

    await apiGet('/a');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'GET' });

    await apiPost('/a', { x: 1 });
    expect(fetchMock.mock.calls[1][1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ x: 1 }),
      headers: { 'Content-Type': 'application/json' },
    });

    await apiPost('/a');
    expect(fetchMock.mock.calls[2][1].body).toBeUndefined();

    await apiPut('/a', { y: 2 }, { headers: { 'X-Extra': '1' } });
    expect(fetchMock.mock.calls[3][1]).toMatchObject({
      method: 'PUT',
      body: JSON.stringify({ y: 2 }),
      headers: { 'Content-Type': 'application/json', 'X-Extra': '1' },
    });

    await apiDelete('/a');
    expect(fetchMock.mock.calls[4][1]).toMatchObject({ method: 'DELETE' });

    await apiPatch('/a', { z: 3 });
    expect(fetchMock.mock.calls[5][1]).toMatchObject({
      method: 'PATCH',
      body: JSON.stringify({ z: 3 }),
    });
  });
});

describe('mapRestToCommand smoke (used by the Tauri path)', () => {
  it('maps a couple of representative routes', () => {
    expect(mapRestToCommand('GET', '/servers').command).toBe('list_servers');
    expect(mapRestToCommand('POST', '/tools/call', { serverName: 's', toolName: 't' }).command).toBe(
      'call_tool',
    );
  });
});

describe('fetchWithInterceptors: misc branches', () => {
  beforeEach(() => clearInterceptors());
  afterEach(() => vi.restoreAllMocks());

  it('ignores clicks on non-button elements', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}')));
    const div = document.createElement('div');
    document.body.appendChild(div);
    div.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await fetchWithInterceptors('http://x/', {});
    expect(div.classList.contains('is-loading')).toBe(false);
  });

  it('clears the previous click timeout when clicking twice quickly', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}')));
    const b1 = document.createElement('button');
    const b2 = document.createElement('button');
    document.body.append(b1, b2);
    b1.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    b2.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await fetchWithInterceptors('http://x/', {});
    expect(b2.classList.contains('is-loading')).toBe(false);
    expect(b1.classList.contains('is-loading')).toBe(false);
  });

  it('runs without a tracked button', async () => {
    await expect(fetchWithInterceptors('http://x/', {})).resolves.toBeInstanceOf(Response);
  });

  it('sends PUT/PATCH without a body when no data is given', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    await apiPut('/a');
    expect(fetchMock.mock.calls[0][1].body).toBeUndefined();
    await apiPatch('/a');
    expect(fetchMock.mock.calls[1][1].body).toBeUndefined();
  });
});
