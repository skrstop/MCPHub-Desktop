import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invokeMapped } from './tauriClient';
import { invoke } from '@tauri-apps/api/core';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

const invokeMock = vi.mocked(invoke);

describe('invokeMapped', () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it('returns the stub response without invoking', async () => {
    const resp = { success: false, message: 'nope' };
    await expect(invokeMapped('__stub__', { __response: resp })).resolves.toBe(resp);
    expect(invokeMock).not.toHaveBeenCalled();
    await expect(invokeMapped('__stub__', {})).resolves.toEqual({ success: true });
  });

  describe('__cloud_server_by_name__', () => {
    it('finds servers by name or config_name', async () => {
      invokeMock.mockResolvedValue([
        { name: 'a', kind: 1 },
        { config_name: 'b', kind: 2 },
      ]);
      await expect(invokeMapped('__cloud_server_by_name__', { name: 'a' })).resolves.toEqual({
        success: true,
        data: { name: 'a', kind: 1 },
      });
      await expect(invokeMapped('__cloud_server_by_name__', { name: 'b' })).resolves.toEqual({
        success: true,
        data: { config_name: 'b', kind: 2 },
      });
      expect(invokeMock).toHaveBeenCalledWith('list_cloud_servers', {});
    });

    it('reports not-found and tolerates null lists', async () => {
      invokeMock.mockResolvedValue(null);
      await expect(invokeMapped('__cloud_server_by_name__', { name: 'x' })).resolves.toEqual({
        success: false,
        message: 'Server not found',
      });
    });
  });

  describe('__cloud_server_search__', () => {
    it('filters by name or description case-insensitively', async () => {
      invokeMock.mockResolvedValue([
        { name: 'Fast MCP', description: 'none' },
        { name: 'slow', description: 'Very FAST server' },
        { name: 'other', description: 'nope' },
      ]);
      await expect(invokeMapped('__cloud_server_search__', { query: 'fast' })).resolves.toEqual({
        success: true,
        data: [{ name: 'Fast MCP', description: 'none' }, { name: 'slow', description: 'Very FAST server' }],
      });
    });

    it('returns everything for an empty query', async () => {
      invokeMock.mockResolvedValue([{ name: 'a' }]);
      await expect(invokeMapped('__cloud_server_search__', {})).resolves.toEqual({
        success: true,
        data: [{ name: 'a' }],
      });
    });
  });

  describe('__batch_servers__', () => {
    it('adds each server and reports per-item results', async () => {
      invokeMock.mockImplementation((async (_cmd: string, args: { config: { name: string } }) => {
        if (args.config.name === 'bad') throw new Error('dup');
        return null;
      }) as unknown as Parameters<typeof invokeMock.mockImplementation>[0]);
      await expect(
        invokeMapped('__batch_servers__', {
          servers: [
            { name: 'good', config: { type: 'stdio' } },
            { name: 'bad' },
          ],
        }),
      ).resolves.toEqual({
        success: true,
        data: {
          successCount: 1,
          failureCount: 1,
          results: [
            { name: 'good', success: true },
            { name: 'bad', success: false, message: 'Error: dup' },
          ],
        },
      });
      expect(invokeMock).toHaveBeenCalledWith('add_server', {
        config: { name: 'good', type: 'stdio' },
      });
    });
  });

  describe('__batch_groups__', () => {
    it('normalizes member servers and reports failures', async () => {
      invokeMock.mockImplementation((async (cmd: string, args: { payload: { name: string } }) => {
        if (args.payload.name === 'bad') throw new Error('x');
        expect(cmd).toBe('add_group');
        return null;
      }) as unknown as Parameters<typeof invokeMock.mockImplementation>[0]);
      await expect(
        invokeMapped('__batch_groups__', {
          groups: [
            { name: 'g1', description: 'd', servers: ['a', { name: 'b' }, { nope: 1 }, ''] },
            { name: 'bad' },
            { servers: 'not-an-array' },
          ],
        }),
      ).resolves.toEqual({
        success: true,
        data: {
          successCount: 2,
          failureCount: 1,
          results: [
            { name: 'g1', success: true },
            { name: 'bad', success: false, message: 'Error: x' },
            { name: '', success: true },
          ],
        },
      });
      expect(invokeMock).toHaveBeenCalledWith('add_group', {
        payload: { name: '', description: undefined, instructions: undefined, servers: [] },
      });
      // R17: full server entries pass through (collapsing to bare names
      // silently reset every member to "expose all tools").
      expect(invokeMock).toHaveBeenCalledWith('add_group', {
        payload: {
          name: 'g1',
          description: 'd',
          instructions: undefined,
          servers: ['a', { name: 'b' }, { nope: 1 }, ''],
        },
      });
    });
  });

  describe('group membership operations', () => {
    const group = {
      id: 'g1',
      name: 'My Group',
      description: 'd',
      servers: ['a', { name: 'b', url: 'http://x' }],
    };

    it('fails when the group does not exist', async () => {
      invokeMock.mockResolvedValue([]);
      await expect(
        invokeMapped('__group_add_server__', { id: 'missing', serverName: 's' }),
      ).resolves.toEqual({ success: false, message: "Group 'missing' not found" });
    });

    it('matches groups by name as well as id', async () => {
      invokeMock.mockResolvedValue([group]);
      invokeMock.mockResolvedValueOnce([group]);
      await expect(
        invokeMapped('__group_add_server__', { id: 'My Group', serverName: 'c' }),
      ).resolves.toEqual({ success: true, data: expect.anything() });
      expect(invokeMock).toHaveBeenLastCalledWith('update_group', {
        id: 'g1',
        payload: {
          name: 'My Group',
          description: 'd',
          servers: ['a', { name: 'b', url: 'http://x' }, { name: 'c' }],
        },
      });
    });

    it('adds a server, skipping duplicates and empty names', async () => {
      invokeMock.mockResolvedValue([group]);
      await invokeMapped('__group_add_server__', { id: 'g1', serverName: 'a' });
      expect(invokeMock).toHaveBeenLastCalledWith('update_group', {
        id: 'g1',
        payload: { name: 'My Group', description: 'd', servers: group.servers },
      });

      await invokeMapped('__group_add_server__', { id: 'g1', serverName: '' });
      expect(invokeMock).toHaveBeenLastCalledWith('update_group', {
        id: 'g1',
        payload: { name: 'My Group', description: 'd', servers: group.servers },
      });
    });

    it('removes a server while preserving member configs', async () => {
      invokeMock.mockResolvedValue([group]);
      await invokeMapped('__group_remove_server__', { id: 'g1', serverName: 'b' });
      expect(invokeMock).toHaveBeenLastCalledWith('update_group', {
        id: 'g1',
        payload: { name: 'My Group', description: 'd', servers: ['a'] },
      });
    });

    it('replaces the member list for batch updates', async () => {
      invokeMock.mockResolvedValue([group]);
      await invokeMapped('__group_update_servers__', { id: 'g1', servers: ['x'] });
      expect(invokeMock).toHaveBeenLastCalledWith('update_group', {
        id: 'g1',
        payload: { name: 'My Group', description: 'd', servers: ['x'] },
      });
    });

    it('backfills stored instructions on member updates (R17/R26)', async () => {
      const withInst = { ...group, instructions: 'keep-me' };
      invokeMock.mockResolvedValue([withInst]);
      await invokeMapped('__group_update_servers__', { id: 'g1', servers: ['x'] });
      expect(invokeMock).toHaveBeenLastCalledWith('update_group', {
        id: 'g1',
        payload: { name: 'My Group', description: 'd', instructions: 'keep-me', servers: ['x'] },
      });
    });

    it('surfaces update_group failures', async () => {
      invokeMock.mockResolvedValueOnce([group]);
      invokeMock.mockRejectedValueOnce(new Error('locked'));
      await expect(
        invokeMapped('__group_remove_server__', { id: 'g1', serverName: 'b' }),
      ).resolves.toEqual({ success: false, message: 'Error: locked' });
    });
  });

  it('invokes and transforms regular commands', async () => {
    invokeMock.mockResolvedValue([{ id: '1', username: 'u', role: 'admin', createdAt: 'c' }]);
    await expect(invokeMapped('list_users', {})).resolves.toEqual({
      success: true,
      data: [{ id: '1', username: 'u', role: 'admin', createdAt: 'c', isAdmin: true }],
      total: 1,
      page: 1,
      pageSize: 1,
    });
    expect(invokeMock).toHaveBeenCalledWith('list_users', {});
  });
});
