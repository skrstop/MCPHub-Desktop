// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter, useSearchParams } from 'react-router';

const h = vi.hoisted(() => ({
  listUserGroups: vi.fn(),
  createUserGroup: vi.fn(),
  updateUserGroup: vi.fn(),
  deleteUserGroup: vi.fn(),
  listUserGroupMembers: vi.fn(),
  setUserGroupMembers: vi.fn(),
  useUserData: vi.fn(),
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
vi.mock('@/hooks/useUserData', () => ({
  useUserData: (...a: unknown[]) => h.useUserData(...a),
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ auth: { user: { username: 'admin', isAdmin: true } }, reloadAuth: vi.fn() }),
}));
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string, f?: Record<string, unknown>) =>
      f ? `${k}:${Object.values(f).join(',')}` : k,
  }),
}));

import UsersPage from './UsersPage';

const ok = <T,>(data: T) => ({ success: true, data });
const users = [
  { username: 'alice', isAdmin: false },
  { username: 'admin', isAdmin: true },
];

beforeEach(() => {
  vi.clearAllMocks();
  h.useUserData.mockReturnValue({
    users,
    loading: false,
    error: null,
    setError: vi.fn(),
    deleteUser: vi.fn().mockResolvedValue(ok(undefined)),
    setUserSuspended: vi.fn(),
    triggerRefresh: vi.fn(),
    createUser: vi.fn(),
    updateUser: vi.fn(),
  });
  h.listUserGroups.mockResolvedValue(ok([{ name: 'ops', memberCount: 1 }]));
});
afterEach(cleanup);

const SearchProbe = () => {
  const [sp] = useSearchParams();
  return <span data-testid="probe">{sp.toString()}</span>;
};

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/users']}>
      <UsersPage />
      <SearchProbe />
    </MemoryRouter>,
  );

describe('UsersPage (#1777 dual tab)', () => {
  it('users tab renders user list with suspend button and actions column (回归)', () => {
    renderPage();
    expect(screen.getByText('alice')).toBeTruthy();
    // 封禁按钮（alice 非 admin、非当前用户）
    expect(screen.getByTitle('users.suspend')).toBeTruthy();
    expect(screen.getAllByTitle('users.edit').length).toBeGreaterThan(0);
  });

  it('switches to groups tab and syncs ?tab=groups in the URL (replace)', async () => {
    renderPage();
    const groupsTab = screen.getByRole('tab', { name: 'userGroups.title' });
    fireEvent.click(groupsTab);
    await waitFor(() => expect(screen.getByText('ops')).toBeTruthy());
    expect(groupsTab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('probe').textContent).toContain('tab=groups');
  });

  it('group tab subtitle shows group count; refresh button drives group refresh', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('tab', { name: 'userGroups.title' }));
    await waitFor(() => expect(screen.getByText('userGroups.countLabel')).toBeTruthy());
    expect(screen.getByText('ops')).toBeTruthy();
    // 刷新按钮在 groups tab 下重拉列表
    const refreshCalls = h.listUserGroups.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'common.refresh' }));
    await waitFor(() =>
      expect(h.listUserGroups.mock.calls.length).toBeGreaterThan(refreshCalls),
    );
  });

  it('membership change triggers user list refresh', async () => {
    h.listUserGroupMembers.mockResolvedValue(
      ok([{ username: 'alice', disabled: false, sources: ['manual'] }]),
    );
    h.setUserGroupMembers.mockResolvedValue(ok([]));
    const triggerRefresh = vi.fn();
    h.useUserData.mockReturnValue({
      users,
      loading: false,
      error: null,
      setError: vi.fn(),
      deleteUser: vi.fn(),
      setUserSuspended: vi.fn(),
      triggerRefresh,
      createUser: vi.fn(),
      updateUser: vi.fn(),
    });
    renderPage();
    fireEvent.click(screen.getByRole('tab', { name: 'userGroups.title' }));
    await waitFor(() => expect(screen.getByText('ops')).toBeTruthy());
    fireEvent.click(screen.getAllByTitle('userGroups.manageMembers')[0]);
    await waitFor(() =>
      expect(screen.getByText('userGroups.membersModalTitle:ops')).toBeTruthy(),
    );
    fireEvent.click(screen.getByText('common.save'));
    await waitFor(() => expect(triggerRefresh).toHaveBeenCalled());
  });
});
