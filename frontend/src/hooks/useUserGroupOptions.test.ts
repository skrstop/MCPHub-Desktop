// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor, cleanup } from '@testing-library/react';

const h = vi.hoisted(() => ({
  listUserGroups: vi.fn(),
}));
vi.mock('@/services/userGroupService', () => ({
  listUserGroups: (...a: unknown[]) => h.listUserGroups(...a),
}));

import { useUserGroupOptions } from './useUserGroupOptions';

const ok = <T,>(data: T) => ({ success: true, data });

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

describe('useUserGroupOptions', () => {
  it('loads names from listUserGroups and exposes reload', async () => {
    h.listUserGroups.mockResolvedValue(
      ok([
        { name: 'ops', memberCount: 1 },
        { name: 'dev', memberCount: 0 },
      ]),
    );
    const { result } = renderHook(() => useUserGroupOptions());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.options).toEqual(['ops', 'dev']);
    expect(result.current.error).toBe(false);

    h.listUserGroups.mockResolvedValue(
      ok([{ name: 'ops2', memberCount: 0 }]),
    );
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.options).toEqual(['ops2']));
  });

  it('sets error on failure', async () => {
    h.listUserGroups.mockRejectedValue(new Error('boom'));
    const { result } = renderHook(() => useUserGroupOptions());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe(true);
    expect(result.current.options).toEqual([]);
  });
});
