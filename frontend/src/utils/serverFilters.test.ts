import { describe, it, expect } from 'vitest';
import { filterServers, selectServerPage, getServerFilterCounts } from './serverFilters';
import type { Server } from '../types';

const server = (name: string, over: Partial<Server> = {}): Server =>
  ({ name, status: 'connected', enabled: true, config: {}, tools: [], ...over }) as unknown as Server;

describe('serverFilters tag support (origin #1507)', () => {
  const servers = [
    server('a', { config: { tags: ['Frontend'] } }),
    server('b', { config: { tags: ['backend'] }, status: 'disconnected' }),
    server('c', {}),
  ];

  it('filters by tag case-insensitively', () => {
    expect(filterServers(servers, 'all', '', 'frontend').map((s) => s.name)).toEqual(['a']);
    expect(filterServers(servers, 'all', '', 'BACKEND').map((s) => s.name)).toEqual(['b']);
  });

  it('empty tag key keeps all servers', () => {
    expect(filterServers(servers, 'all', '', '')).toHaveLength(3);
  });

  it('combines tag filter with status filter and search', () => {
    expect(filterServers(servers, 'online', '', 'backend')).toEqual([]);
    expect(filterServers(servers, 'all', 'a', 'frontend').map((s) => s.name)).toEqual(['a']);
  });

  it('search haystack includes tags', () => {
    expect(filterServers(servers, 'all', 'front').map((s) => s.name)).toEqual(['a']);
  });

  it('selectServerPage paginates the tag-filtered result', () => {
    const tagged = [
      server('a', { config: { tags: ['t'] } }),
      server('b', { config: { tags: ['t'] } }),
      server('c', {}),
    ];
    const page = selectServerPage(tagged, 'all', '', 1, 1, 't');
    expect(page.servers.map((s) => s.name)).toEqual(['a']);
    expect(page.pagination.total).toBe(2);
    expect(page.pagination.totalPages).toBe(2);
  });

  it('getServerFilterCounts computes all four buckets', () => {
    const counts = getServerFilterCounts([
      server('a'),
      server('b', { status: 'disconnected' }),
      server('c', { status: 'disconnected', enabled: false }),
      server('d', { enabled: false }),
    ]);
    expect(counts).toEqual({ all: 4, online: 2, issues: 1, disabled: 2 });
  });

  it('search matches tool names in the haystack', () => {
    const withTools = server('a', { tools: [{ name: 'deploy-site' }] as never });
    expect(filterServers([withTools], 'all', 'deploy')).toHaveLength(1);
    expect(filterServers([withTools], 'all', 'nomatch')).toHaveLength(0);
  });

  it('status filters exclude by runtime state', () => {
    const list = [
      server('a'),
      server('b', { status: 'disconnected' }),
      server('c', { status: 'disconnected', enabled: false }),
      server('d', { enabled: false }),
    ];
    expect(filterServers(list, 'online', '').map((s) => s.name)).toEqual(['a', 'd']);
    expect(filterServers(list, 'issues', '').map((s) => s.name)).toEqual(['b']);
    expect(filterServers(list, 'disabled', '').map((s) => s.name)).toEqual(['c', 'd']);
  });
});
