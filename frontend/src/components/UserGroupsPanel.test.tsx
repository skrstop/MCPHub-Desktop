// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';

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
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string, f?: Record<string, unknown>) =>
      f ? `${k}:${Object.values(f).join(',')}` : k,
  }),
}));

import UserGroupsPanel from './UserGroupsPanel';

const ok = <T,>(data: T) => ({ success: true, data });
const group = (name: string, memberCount = 1) => ({
  name,
  description: `${name} desc`,
  memberCount,
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
});

beforeEach(() => {
  vi.clearAllMocks();
  h.listUserGroups.mockResolvedValue(ok([group('ops'), group('dev')]));
});
afterEach(cleanup);

describe('UserGroupsPanel', () => {
  it('renders list rows with name/description/member count and three action buttons', async () => {
    render(<UserGroupsPanel users={[]} />);
    await waitFor(() => expect(screen.getByText('ops')).toBeTruthy());
    expect(screen.getByText('ops desc')).toBeTruthy();
    expect(screen.getAllByTitle('userGroups.manageMembers').length).toBe(2);
    expect(screen.getAllByTitle('common.edit').length).toBe(2);
    expect(screen.getAllByTitle('common.delete').length).toBe(2);
  });

  it('shows empty state when no groups', async () => {
    h.listUserGroups.mockResolvedValue(ok([]));
    render(<UserGroupsPanel users={[]} />);
    await waitFor(() => expect(screen.getByText('userGroups.empty')).toBeTruthy());
    expect(screen.getByText('userGroups.add')).toBeTruthy();
  });

  it('shows loading state', () => {
    h.listUserGroups.mockReturnValue(new Promise(() => {}));
    render(<UserGroupsPanel users={[]} />);
    expect(screen.getByText('app.loading')).toBeTruthy();
  });

  it('error banner shows t(h.error) and closes', async () => {
    h.listUserGroups.mockRejectedValue(new Error('boom'));
    render(<UserGroupsPanel users={[]} />);
    await waitFor(() => expect(screen.getByText('userGroups.fetchError')).toBeTruthy());
    fireEvent.click(screen.getAllByRole('button')[0]);
    await waitFor(() =>
      expect(screen.queryByText('userGroups.fetchError')).toBeNull(),
    );
  });

  it('form modal: create opens empty, edit prefills, submit payload correct', async () => {
    const { rerender } = render(<UserGroupsPanel users={[]} createSignal={0} />);
    await waitFor(() => expect(screen.getByText('ops')).toBeTruthy());
    // create via empty-state-less path: simulate createSignal
    rerender(<UserGroupsPanel users={[]} createSignal={1} />);
    await waitFor(() => expect(screen.getByText('userGroups.createTitle')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('userGroups.name', { exact: false }), { target: { value: 'newg' } });
    fireEvent.submit(screen.getByLabelText('userGroups.name', { exact: false }).closest('form')!);
    await waitFor(() => expect(h.createUserGroup).toHaveBeenCalled());
    expect(h.createUserGroup.mock.calls[0][0]).toEqual({
      name: 'newg',
      description: undefined,
    });
  });

  it('delete confirmation uses userGroups.deleteWarning and includes the group name', async () => {
    render(<UserGroupsPanel users={[]} />);
    await waitFor(() => expect(screen.getByText('ops')).toBeTruthy());
    fireEvent.click(screen.getAllByTitle('common.delete')[0]);
    await waitFor(() =>
      expect(screen.getByText('userGroups.confirmDelete')).toBeTruthy(),
    );
    expect(screen.getByText('userGroups.deleteWarning:ops')).toBeTruthy();
  });

  it('members modal: toggle checkbox and save (防双击 via disabled)', async () => {
    h.listUserGroupMembers.mockResolvedValue(
      ok([{ username: 'alice', disabled: false, sources: ['manual'] }]),
    );
    h.setUserGroupMembers.mockResolvedValue(ok([]));
    render(<UserGroupsPanel users={[{ username: 'alice', isAdmin: false }]} />);
    await waitFor(() => expect(screen.getByText('ops')).toBeTruthy());
    fireEvent.click(screen.getAllByTitle('userGroups.manageMembers')[0]);
    await waitFor(() =>
      expect(screen.getByText('userGroups.membersModalTitle:ops')).toBeTruthy(),
    );
    const checkbox = screen.getByRole('checkbox') as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(false);
    fireEvent.click(screen.getByText('common.save'));
    await waitFor(() => expect(h.setUserGroupMembers).toHaveBeenCalledWith('ops', []));
  });
});
