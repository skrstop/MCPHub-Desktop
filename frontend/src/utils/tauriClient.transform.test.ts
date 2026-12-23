import { describe, expect, it } from 'vitest';
import { transformTauriResponse } from './tauriClient';

describe('transformTauriResponse: auth', () => {
  it('maps login/register results and failures', () => {
    expect(
      transformTauriResponse('login', { token: 't', userId: '1', username: 'u', role: 'admin' }),
    ).toEqual({ success: true, token: 't', user: { username: 'u', isAdmin: true } });
    expect(
      transformTauriResponse('register', { token: 't', userId: '1', username: 'u', role: 'user' }),
    ).toEqual({ success: true, token: 't', user: { username: 'u', isAdmin: false } });
    expect(transformTauriResponse('login', null)).toEqual({
      success: false,
      message: 'Authentication failed',
    });
  });

  it('maps current user and void commands', () => {
    expect(transformTauriResponse('get_current_user', { id: '1', username: 'u', role: 'user' })).toEqual({
      success: true,
      user: { username: 'u', isAdmin: false },
    });
    expect(transformTauriResponse('get_current_user', null)).toEqual({
      success: false,
      message: 'Not authenticated',
    });
    expect(transformTauriResponse('logout', null)).toEqual({ success: true });
    expect(transformTauriResponse('change_password', null)).toEqual({ success: true });
  });
});

describe('transformTauriResponse: smart routing', () => {
  it('builds the performance panel shape with defaults', () => {
    const r = transformTauriResponse('smart_routing_performance', null) as {
      success: boolean;
      data: Record<string, unknown>;
    };
    expect(r.success).toBe(true);
    const vectorStore = r.data.vectorStore as Record<string, unknown>;
    expect(vectorStore).toMatchObject({ totalRows: 0, toolRows: 0, serverRows: 0 });
    expect(r.data.coverage).toMatchObject({ totalServers: 0, indexedServers: 0 });

    const full = transformTauriResponse('smart_routing_performance', {
      serverRows: 3,
      toolRows: 9,
      totalRows: 12,
    }) as { data: { vectorStore: Record<string, unknown>; coverage: Record<string, unknown> } };
    expect(full.data.vectorStore).toMatchObject({ totalRows: 12, toolRows: 9, serverRows: 3 });
    expect(full.data.coverage).toMatchObject({ totalServers: 3, connectedServers: 3 });
  });

  it('maps reindex counts and status/search passthrough', () => {
    expect(transformTauriResponse('smart_routing_reindex', 4)).toEqual({
      success: true,
      data: {
        syncedServers: 4,
        failedServers: 0,
        skippedServers: 0,
        totalTools: 4,
        results: [],
      },
    });
    expect(transformTauriResponse('smart_routing_reindex', 'x')).toEqual({
      success: true,
      data: { syncedServers: 0, failedServers: 0, skippedServers: 0, totalTools: 0, results: [] },
    });
    expect(transformTauriResponse('smart_routing_status', { a: 1 })).toEqual({
      success: true,
      data: { a: 1 },
    });
    expect(transformTauriResponse('smart_routing_search', { items: [{ id: 1 }], total: 1 })).toEqual({
      success: true,
      data: { items: [{ id: 1 }], total: 1 },
    });
    expect(transformTauriResponse('smart_routing_search', 'nope')).toEqual({
      success: true,
      data: 'nope',
    });
    expect(transformTauriResponse('get_server_oauth_status', 'connected')).toEqual({
      success: true,
      data: { status: 'connected' },
    });
  });
});

describe('transformTauriResponse: null/undefined results', () => {
  it('surfaces not-found failures for Option commands', () => {
    for (const cmd of ['get_server', 'get_market_server', 'get_rag_doc', 'get_rag_doc_paged', 'get_rag_chunks', 'get_rag_chunks_paged', 'get_builtin_prompt', 'get_builtin_resource']) {
      expect(transformTauriResponse(cmd, null)).toEqual({ success: false, message: 'Server not found' });
    }
  });

  it('returns a bare success for other null/undefined results', () => {
    expect(transformTauriResponse('toggle_server', null)).toEqual({ success: true });
    expect(transformTauriResponse('whatever', undefined)).toEqual({ success: true });
  });
});

describe('transformTauriResponse: config & users', () => {
  it('wraps config payloads', () => {
    expect(transformTauriResponse('get_public_config', { skipAuth: true })).toEqual({
      success: true,
      data: { skipAuth: true },
    });
    expect(transformTauriResponse('get_settings', { systemConfig: {} })).toEqual({
      success: true,
      data: { systemConfig: {} },
    });
    expect(transformTauriResponse('get_system_config', { a: 1 })).toEqual({
      success: true,
      data: { systemConfig: { a: 1 } },
    });
    expect(transformTauriResponse('update_system_config', { a: 1 })).toEqual({
      success: true,
      data: { systemConfig: { a: 1 } },
    });
  });

  it('maps user roles', () => {
    expect(
      transformTauriResponse('list_users', [
        { id: '1', username: 'a', role: 'admin', createdAt: 'x' },
        { id: '2', username: 'b', role: 'user', createdAt: 'y' },
      ]),
    ).toEqual({
      success: true,
      data: [
        { id: '1', username: 'a', role: 'admin', createdAt: 'x', isAdmin: true },
        { id: '2', username: 'b', role: 'user', createdAt: 'y', isAdmin: false },
      ],
      total: 2,
      page: 1,
      pageSize: 2,
    });
  });
});

describe('transformTauriResponse: servers', () => {
  const serverInfo = (status: Record<string, unknown>, config?: Record<string, unknown>) => ({
    config: config ?? { name: 's', enabled: true },
    status,
    tools: [{ name: 't' }],
  });

  it('derives the frontend status from the Rust status object', () => {
    expect(transformTauriResponse('list_servers', [serverInfo({ connected: true })])).toMatchObject({
      success: true,
      total: 1,
      page: 1,
      pageSize: 1,
    });
    const [connected] = (transformTauriResponse('list_servers', [serverInfo({ connected: true })]) as { data: Array<Record<string, unknown>> }).data;
    expect(connected).toMatchObject({
      name: 's',
      status: 'connected',
      enabled: true,
      tools: [{ name: 't' }],
      prompts: [],
      resources: [],
      error: null,
    });

    const [starting] = (transformTauriResponse('list_servers', [serverInfo({ starting: true })]) as { data: Array<Record<string, unknown>> }).data;
    expect(starting.status).toBe('connecting');

    const [oauth] = (transformTauriResponse('list_servers', [
      serverInfo({ error: 'OAuth authorization is pending for X' }),
    ]) as { data: Array<Record<string, unknown>> }).data;
    expect(oauth.status).toBe('oauth_required');

    const [disconnected] = (transformTauriResponse('list_servers', [serverInfo({})]) as { data: Array<Record<string, unknown>> }).data;
    expect(disconnected.status).toBe('disconnected');
  });

  it('carries optional fields (error, recovery, versions) and config defaults', () => {
    const si = {
      config: { name: 's' },
      status: {
        connected: true,
        error: 'e',
        serverVersion: '1.0',
        protocolVersion: '2025',
      },
      recovery: { attempts: 2, lastAttemptAt: 'l', nextAttemptAt: 'n' },
      prompts: [{ name: 'p' }],
      resources: [{ name: 'r' }],
    };
    const [srv] = (transformTauriResponse('list_servers', [si]) as { data: Array<Record<string, unknown>> }).data;
    expect(srv).toMatchObject({
      error: 'e',
      recovery: { attempts: 2 },
      version: '1.0',
      protocolVersion: '2025',
      prompts: [{ name: 'p' }],
      resources: [{ name: 'r' }],
      enabled: true,
    });

    const [noCfg] = (transformTauriResponse('list_servers', [
      { status: { name: 'from-status', connected: true } },
    ]) as { data: Array<Record<string, unknown>> }).data;
    expect(noCfg.name).toBe('from-status');
    expect(noCfg.enabled).toBe(true);
    expect(noCfg.config).toBeUndefined();
    expect(noCfg.recovery).toBeUndefined();
  });

  it('maps get/add/update server and search pages', () => {
    const si = { config: { name: 's' }, status: { connected: true } };
    expect(transformTauriResponse('get_server', si)).toEqual({ success: true, data: expect.anything() });
    expect(transformTauriResponse('add_server', si)).toEqual({ success: true, data: expect.anything() });
    expect(transformTauriResponse('update_server', si)).toEqual({ success: true, data: expect.anything() });

    const page = transformTauriResponse('search_servers', {
      items: [si],
      total: 5,
      page: 2,
      pageSize: 1,
    }) as Record<string, unknown>;
    expect(page).toMatchObject({ success: true, total: 5, page: 2, pageSize: 1 });
    expect((page.data as Record<string, unknown>).items).toHaveLength(1);

    const defaults = transformTauriResponse('search_servers', {}) as Record<string, unknown>;
    expect(defaults).toMatchObject({ total: 0, page: 1, pageSize: 0 });

    expect(transformTauriResponse('delete_server', null)).toEqual({ success: true });
    expect(transformTauriResponse('toggle_server', null)).toEqual({ success: true });
    expect(transformTauriResponse('reload_server', null)).toEqual({ success: true });
    expect(transformTauriResponse('check_stdio_updates', { checked: 3 })).toEqual({
      success: true,
      checked: 3,
    });
    expect(transformTauriResponse('check_stdio_updates', {})).toEqual({
      success: true,
      checked: 0,
    });
  });
});

describe('transformTauriResponse: paginated search pages', () => {
  it('passes through page shapes with defaults', () => {
    for (const cmd of [
      'search_groups',
      'search_builtin_prompts',
      'search_builtin_resources',
      'search_skills',
      'rag_doc_search_paged',
      'rag_tag_search_paged',
    ]) {
      const r = transformTauriResponse(cmd, { items: [1], total: 4, page: 2, pageSize: 1 }) as Record<string, unknown>;
      expect(r).toEqual({ success: true, data: { items: [1], total: 4, page: 2, pageSize: 1 } });
      const empty = transformTauriResponse(cmd, {}) as Record<string, unknown>;
      expect(empty).toEqual({ success: true, data: { items: [], total: 0, page: 0, pageSize: 0 } });
    }
  });

  it('maps chunk pages with an offset', () => {
    expect(
      transformTauriResponse('get_rag_chunks_paged', { items: [1], total: 3, offset: 2, pageSize: 5 }),
    ).toEqual({ success: true, data: { items: [1], total: 3, offset: 2, pageSize: 5 } });
    expect(transformTauriResponse('get_rag_chunks_paged', {})).toEqual({
      success: true,
      data: { items: [], total: 0, offset: 0, pageSize: 0 },
    });
  });
});

describe('transformTauriResponse: activity logs', () => {
  it('maps available/filters/stats/cleanup', () => {
    expect(transformTauriResponse('get_activity_available', ['a'])).toEqual({
      success: true,
      data: ['a'],
    });
    expect(transformTauriResponse('get_activity_filters', 'x')).toEqual({ success: true, data: [] });
    expect(transformTauriResponse('get_activity_stats', 0)).toEqual({
      success: true,
      data: { totalCalls: 0, successCount: 0, errorCount: 0, avgDuration: 0 },
    });
    expect(
      transformTauriResponse('get_activity_stats', { total: 4, success: 3, error: 1, avgDuration: 1.6 }),
    ).toEqual({
      success: true,
      data: { totalCalls: 4, successCount: 3, errorCount: 1, avgDuration: 2 },
    });
    expect(transformTauriResponse('cleanup_activity_logs', 0)).toEqual({
      success: true,
      data: { deletedCount: 0, cutoffDate: '' },
    });
    expect(
      transformTauriResponse('cleanup_activity_logs', { deletedCount: 5, cutoffDate: 'd' }),
    ).toEqual({ success: true, data: { deletedCount: 5, cutoffDate: 'd' } });
  });

  it('maps tool activities with pagination and field renames', () => {
    expect(transformTauriResponse('get_tool_activities', 0)).toEqual({
      success: true,
      data: [],
      pagination: { page: 1, limit: 20, total: 0, totalPages: 1, hasNextPage: false, hasPrevPage: false },
    });

    const r = transformTauriResponse('get_tool_activities', {
      data: [
        {
          id: '1',
          createdAt: '2026-01-01T00:00:00Z',
          server: 's',
          tool: 't',
          durationMs: 12,
          status: 'success',
          input: { a: 1 },
          output: 'raw',
          groupName: 'g',
          username: 'u',
          keyId: 'k',
          keyName: 'kn',
          sourceIp: 'ip',
          errorMessage: 'e',
        },
      ],
      page: 2,
      pageSize: 1,
      total: 3,
    }) as { data: Array<Record<string, unknown>>; pagination: Record<string, unknown> };
    expect(r.data[0]).toMatchObject({
      duration: 12,
      input: '{"a":1}',
      output: 'raw',
      group: 'g',
      username: 'u',
    });
    expect(r.pagination).toEqual({
      page: 2,
      limit: 1,
      total: 3,
      totalPages: 3,
      hasNextPage: true,
      hasPrevPage: true,
    });

    const last = transformTauriResponse('get_tool_activities', {
      data: [],
      page: 3,
      pageSize: 0,
      total: 2,
    }) as { pagination: Record<string, unknown> };
    expect(last.pagination.totalPages).toBe(1);
    expect(last.pagination.hasNextPage).toBe(false);
    expect(last.pagination.hasPrevPage).toBe(true);
  });

  it('maps filter options with defaults', () => {
    expect(transformTauriResponse('get_activity_filter_options', 0)).toEqual({
      success: true,
      data: { options: [], total: 0, page: 1, pageSize: 50 },
    });
    expect(
      transformTauriResponse('get_activity_filter_options', { options: ['a'], total: 1, page: 2, pageSize: 5 }),
    ).toEqual({ success: true, data: { options: ['a'], total: 1, page: 2, pageSize: 5 } });
    expect(transformTauriResponse('clear_tool_activities', { deletedCount: 2 })).toEqual({
      success: true,
      data: { deletedCount: 2 },
    });
    expect(transformTauriResponse('clear_tool_activities', 0)).toEqual({
      success: true,
      data: { deletedCount: 0 },
    });
  });
});

describe('transformTauriResponse: call_tool', () => {
  it('extracts error text from content items', () => {
    const r = transformTauriResponse('call_tool', {
      isError: true,
      content: [
        { type: 'text', text: 'a' },
        { type: 'image', text: 'b' },
        { type: 'image' },
        'plain',
      ],
      structuredContent: { s: 1 },
      rawMeta: { m: 1 },
    }) as Record<string, unknown>;
    expect(r.success).toBe(false);
    expect(r.message).toBe('a\nb\nplain');
    expect(r.structuredContent).toEqual({ s: 1 });
    expect(r._meta).toEqual({ m: 1 });
  });

  it('falls back to Unknown error when no text is extractable', () => {
    expect(transformTauriResponse('call_tool', { isError: true, content: [{ type: 'image' }] })).toMatchObject({
      success: false,
      message: 'Unknown error',
    });
    expect(transformTauriResponse('call_tool', { isError: true })).toMatchObject({
      success: false,
      message: 'Unknown error',
      content: [],
    });
  });

  it('maps successful calls with defaults', () => {
    expect(transformTauriResponse('call_tool', { content: [{ type: 'text', text: 'hi' }] })).toEqual({
      success: true,
      content: [{ type: 'text', text: 'hi' }],
      structuredContent: null,
      _meta: null,
    });
    expect(transformTauriResponse('call_tool', false)).toEqual({
      success: true,
      content: [],
      structuredContent: null,
      _meta: null,
    });
  });
});

describe('transformTauriResponse: logs, lists and generics', () => {
  it('maps log entries to the frontend shape', () => {
    const r = transformTauriResponse('get_logs', [
      { id: '1', level: 'error', message: 'm', serverName: 's', createdAt: '2026-01-01T00:00:00Z' },
      { id: '2' },
    ]) as { success: boolean; data: Array<Record<string, unknown>> };
    expect(r.success).toBe(true);
    expect(r.data[0]).toMatchObject({ type: 'error', source: 's', message: 'm', processId: '1' });
    expect(r.data[0].timestamp).toBe(new Date('2026-01-01T00:00:00Z').getTime());
    expect(r.data[1]).toMatchObject({ type: 'info', source: 'system', message: '' });
    expect(typeof r.data[1].timestamp).toBe('number');
    expect(transformTauriResponse('get_logs', 'x')).toEqual({ success: true, data: [], total: 0 });
  });

  it('wraps arrays and plain values generically', () => {
    expect(transformTauriResponse('unknown_cmd', [1, 2])).toEqual({
      success: true,
      data: [1, 2],
      total: 2,
      page: 1,
      pageSize: 2,
    });
    expect(transformTauriResponse('unknown_cmd', { a: 1 })).toEqual({ success: true, data: { a: 1 } });
    expect(transformTauriResponse('unknown_cmd', 5)).toEqual({ success: true, data: 5 });
  });

  it('keeps list_tools as a plain array', () => {
    expect(transformTauriResponse('list_tools', [{ name: 't' }])).toEqual({
      success: true,
      data: [{ name: 't' }],
      total: 1,
    });
    expect(transformTauriResponse('list_tools', 'x')).toEqual({ success: true, data: [], total: 0 });
  });
});
