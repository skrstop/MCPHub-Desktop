import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invokeMapped } from './tauriClient';
import { invoke } from '@tauri-apps/api/core';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

const invokeMock = vi.mocked(invoke);

describe('invokeMapped: remaining fallback branches', () => {
  beforeEach(() => invokeMock.mockReset());

  it('handles missing name/query args for cloud helpers', async () => {
    invokeMock.mockResolvedValue([{ description: 'd' }]);
    await expect(invokeMapped('__cloud_server_by_name__', {})).resolves.toEqual({
      success: false,
      message: 'Server not found',
    });

    invokeMock.mockResolvedValue(null);
    await expect(invokeMapped('__cloud_server_search__', { query: 'x' })).resolves.toEqual({
      success: true,
      data: [],
    });

    invokeMock.mockResolvedValue([{ name: undefined, description: undefined }]);
    await expect(invokeMapped('__cloud_server_search__', { query: 'x' })).resolves.toEqual({
      success: true,
      data: [],
    });
  });

  it('handles missing ids and non-array member lists for group ops', async () => {
    invokeMock.mockResolvedValue([]);
    await expect(invokeMapped('__group_add_server__', {})).resolves.toEqual({
      success: false,
      message: "Group '' not found",
    });

    const group = { id: 'g1', name: 'G', description: undefined, servers: 'not-an-array' };
    invokeMock.mockResolvedValue([group]);
    await invokeMapped('__group_add_server__', { id: 'g1', serverName: 's' });
    expect(invokeMock).toHaveBeenLastCalledWith('update_group', {
      id: 'g1',
      payload: { name: 'G', description: undefined, servers: [{ name: 's' }] },
    });

    await invokeMapped('__group_remove_server__', { id: 'g1', serverName: 's' });
    expect(invokeMock).toHaveBeenLastCalledWith('update_group', {
      id: 'g1',
      payload: { name: 'G', description: undefined, servers: [] },
    });

    await invokeMapped('__group_update_servers__', { id: 'g1' });
    expect(invokeMock).toHaveBeenLastCalledWith('update_group', {
      id: 'g1',
      payload: { name: 'G', description: undefined, servers: [] },
    });
  });

  it('treats members without names as empty strings', async () => {
    const group = { id: 'g1', name: 'G', servers: [{ url: 'x' }] };
    invokeMock.mockResolvedValue([group]);
    await invokeMapped('__group_add_server__', { id: 'g1', serverName: 's' });
    expect(invokeMock).toHaveBeenLastCalledWith('update_group', {
      id: 'g1',
      payload: { name: 'G', servers: [{ url: 'x' }, { name: 's' }] },
    });
  });
});

describe('invokeMapped: null list fallbacks', () => {
  beforeEach(() => invokeMock.mockReset());

  it('tolerates null lists for cloud search and group lookups', async () => {
    invokeMock.mockResolvedValue(null);
    await expect(invokeMapped('__cloud_server_search__', { query: 'x' })).resolves.toEqual({
      success: true,
      data: [],
    });
    await expect(invokeMapped('__cloud_server_search__', {})).resolves.toEqual({
      success: true,
      data: [],
    });
    await expect(invokeMapped('__group_add_server__', { id: 'g1', serverName: 's' })).resolves.toEqual({
      success: false,
      message: "Group 'g1' not found",
    });
  });

  it('defaults missing serverName for add/remove membership ops', async () => {
    const group = { id: 'g1', name: 'G', servers: ['a'] };
    invokeMock.mockResolvedValue([group]);
    await invokeMapped('__group_add_server__', { id: 'g1' });
    expect(invokeMock).toHaveBeenLastCalledWith('update_group', {
      id: 'g1',
      payload: { name: 'G', servers: ['a'] },
    });
    await invokeMapped('__group_remove_server__', { id: 'g1' });
    expect(invokeMock).toHaveBeenLastCalledWith('update_group', {
      id: 'g1',
      payload: { name: 'G', servers: ['a'] },
    });
  });
});
