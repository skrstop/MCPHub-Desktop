import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('./fetchInterceptor', () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
}));

import { mapRestToCommand, transformTauriResponse } from './tauriClient';

describe('mapRestToCommand: POST /smart-routing/search', () => {
  it('maps to smart_routing_search with the payload wrapper', () => {
    const r = mapRestToCommand('POST', '/smart-routing/search', {
      query: 'deploy',
      scope: 'group:uuid-1',
      limit: 20,
    });
    expect(r.command).toBe('smart_routing_search');
    expect(r.args).toEqual({
      payload: { query: 'deploy', scope: 'group:uuid-1', limit: 20, tags: null, servers: null },
    });
  });

  it('defaults scope to "all" and query to "" when body fields are missing', () => {
    const r = mapRestToCommand('POST', '/smart-routing/search', {});
    expect(r.args).toEqual({
      payload: { query: '', scope: 'all', limit: undefined, tags: null, servers: null },
    });
  });

  it('handles a null body', () => {
    const r = mapRestToCommand('POST', '/smart-routing/search', null);
    expect(r.command).toBe('smart_routing_search');
    expect(r.args).toEqual({
      payload: { query: '', scope: 'all', limit: undefined, tags: null, servers: null },
    });
  });

  it('throws loudly for other methods on the same path (no silent fallback)', () => {
    expect(() => mapRestToCommand('GET', '/smart-routing/search')).toThrow(
      'Unmapped route: GET /smart-routing/search',
    );
  });
});

describe('transformTauriResponse: smart_routing_search', () => {
  beforeEach(() => vi.clearAllMocks());

  it('passes an envelope result through as {success, data}', () => {
    const envelope = {
      items: [
        {
          serverName: 'playwright',
          toolName: 'click',
          contentId: 'c1',
          contentType: 'tool',
          textContent: null,
          metadata: { description: 'd' },
          score: 1.42,
        },
      ],
      total: 1,
      unmatchedTags: [],
      unmatchedServers: [],
      availableTags: ['sql'],
    };
    expect(transformTauriResponse('smart_routing_search', envelope)).toEqual({
      success: true,
      data: envelope,
    });
  });

  it('passes a non-array result through unchanged', () => {
    expect(transformTauriResponse('smart_routing_search', null)).toEqual({
      success: true,
      data: null,
    });
    expect(transformTauriResponse('smart_routing_search', 'garbage')).toEqual({
      success: true,
      data: 'garbage',
    });
  });

  it('preserves an empty envelope', () => {
    const envelope = { items: [], total: 0, unmatchedTags: [], unmatchedServers: [], availableTags: [] };
    expect(transformTauriResponse('smart_routing_search', envelope)).toEqual({
      success: true,
      data: envelope,
    });
  });
});
