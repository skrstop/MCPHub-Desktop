// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor, cleanup } from '@testing-library/react';

const h = vi.hoisted(() => ({
  listUserGroups: vi.fn(),
  createUserGroup: vi.fn(),
  updateUserGroup: vi.fn(),
  deleteUserGroup: vi.fn(),
  listUserGroupMembers: vi.fn(),
  setUserGroupMembers: vi.fn(),
}));
vi.mock('@/services/userGroupService', () => ({
  listUserGroups: (...a: unknown[]) => h.listUserGroups(...a),
  getUserGroup: (...a: unknown[]) => h.listUserGroups(...a),
  createUserGroup: (...a: unknown[]) => h.createUserGroup(...a),
  updateUserGroup: (...a: unknown[]) => h.updateUserGroup(...a),
  deleteUserGroup: (...a: unknown[]) => h.deleteUserGroup(...a),
  listUserGroupMembers: (...a: unknown[]) => h.listUserGroupMembers(...a),
  setUserGroupMembers: (...a: unknown[]) => h.setUserGroupMembers(...a),
}));

import { useUserGroups } from './useUserGroups';

const ok = <T,>(data: T) => ({ success: true, data });
const group = (name: string, memberCount = 0) => ({
  name,
  memberCount,
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
});

beforeEach(() => {
  vi.clearAllMocks();
  h.listUserGroups.mockResolvedValue(ok([group('ops', 2)]));
});
afterEach(cleanup);

describe('useUserGroups', () => {
  it('loads list and reports count via onCountChange; refreshSignal triggers reload', async () => {
    const onCountChange = vi.fn();
    const { result, rerender } = renderHook(
      (props: { refreshSignal?: number }) => useUserGroups({ users: [], ...props, onCountChange }),
      { initialProps: { refreshSignal: 0 } },
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.groups).toHaveLength(1);
    expect(onCountChange).toHaveBeenCalledWith(1);

    h.listUserGroups.mockResolvedValue(ok([group('ops'), group('dev')]));
    rerender({ refreshSignal: 1 });
    await waitFor(() => expect(result.current.groups).toHaveLength(2));
  });

  it('createSignal opens the create modal', async () => {
    const { result, rerender } = renderHook(
      (props: { createSignal?: number }) => useUserGroups({ users: [], ...props }),
      { initialProps: { createSignal: 0 } },
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.modal).toBe('none');
    rerender({ createSignal: 1 });
    await waitFor(() => expect(result.current.modal).toBe('form'));
    expect(result.current.editing).toBeNull();
  });

  it('saveGroup with empty name does not send a request', async () => {
    const { result } = renderHook(() => useUserGroups({ users: [] }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.openCreate());
    act(() => result.current.setFormName('   '));
    await act(async () => {
      await result.current.saveGroup({ preventDefault: () => {} } as React.FormEvent);
    });
    expect(h.createUserGroup).not.toHaveBeenCalled();
  });

  it('saveGroup creates then closes and reloads; double submit sends once (防双击)', async () => {
    h.createUserGroup.mockResolvedValue(ok(group('new')));
    const { result } = renderHook(() => useUserGroups({ users: [] }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.openCreate());
    act(() => result.current.setFormName('new'));
    const first = result.current.saveGroup({ preventDefault: () => {} } as React.FormEvent);
    const second = result.current.saveGroup({ preventDefault: () => {} } as React.FormEvent);
    await act(async () => {
      await Promise.all([first, second]);
    });
    expect(h.createUserGroup).toHaveBeenCalledTimes(1);
    expect(result.current.modal).toBe('none');
  });

  it('saveMembers sends full usernames and fires onMembershipChanged', async () => {
    h.listUserGroupMembers.mockResolvedValue(
      ok([
        { username: 'alice', disabled: false, sources: ['manual'] },
        { username: 'bob', disabled: false, sources: ['external'] },
      ]),
    );
    h.setUserGroupMembers.mockResolvedValue(ok([]));
    const onMembershipChanged = vi.fn();
    const { result } = renderHook(() =>
      useUserGroups({ users: [], onMembershipChanged }),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => {
      await result.current.openMembers(group('ops'));
    });
    expect(result.current.selectedManualUsers).toEqual(['alice']);
    act(() => result.current.toggleManualUser('bob'));
    await act(async () => {
      await result.current.saveMembers();
    });
    // 全量 PUT：manual + 勾选的外部来源用户都在名字数组里
    expect(h.setUserGroupMembers).toHaveBeenCalledWith('ops', ['alice', 'bob']);
    expect(onMembershipChanged).toHaveBeenCalled();
    expect(result.current.modal).toBe('none');
  });

  it('service failure sets an i18n key error and clearError resets it', async () => {
    h.listUserGroups.mockRejectedValue(new Error('boom'));
    const { result } = renderHook(() => useUserGroups({ users: [] }));
    await waitFor(() => expect(result.current.error).toBe('userGroups.fetchError'));
    act(() => result.current.clearError());
    expect(result.current.error).toBeNull();
  });

  it('confirmDelete deletes, reloads and notifies; failure sets deleteError', async () => {
    h.deleteUserGroup.mockResolvedValue(ok(undefined));
    const onMembershipChanged = vi.fn();
    const { result } = renderHook(() =>
      useUserGroups({ users: [], onMembershipChanged }),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.askDelete(group('ops')));
    expect(result.current.modal).toBe('delete');
    await act(async () => {
      await result.current.confirmDelete();
    });
    expect(h.deleteUserGroup).toHaveBeenCalledWith('ops');
    expect(onMembershipChanged).toHaveBeenCalled();

    h.deleteUserGroup.mockRejectedValue(new Error('boom'));
    act(() => result.current.askDelete(group('ops')));
    await act(async () => {
      await result.current.confirmDelete();
    });
    expect(result.current.error).toBe('userGroups.deleteError');
  });
});
