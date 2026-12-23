// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';

const h = vi.hoisted(() => ({
  createUser: vi.fn(),
  updateUser: vi.fn(),
  useUserGroupOptions: vi.fn(),
}));
vi.mock('@/hooks/useUserData', () => ({
  useUserData: () => ({ createUser: h.createUser, updateUser: h.updateUser }),
}));
vi.mock('@/hooks/useUserGroupOptions', () => ({
  useUserGroupOptions: (...a: unknown[]) => h.useUserGroupOptions(...a),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string, f?: Record<string, unknown>) =>
      f ? `${k}:${Object.values(f).join(',')}` : k,
  }),
}));

import AddUserForm from './AddUserForm';

const ok = <T,>(data: T) => ({ success: true, data });

beforeEach(() => {
  vi.clearAllMocks();
  h.useUserGroupOptions.mockReturnValue({
    options: ['ops', 'dev'],
    loading: false,
    error: false,
    reload: vi.fn(),
  });
  h.createUser.mockResolvedValue(ok({}));
});
afterEach(cleanup);

describe('AddUserForm (#1777 userGroups multi-select)', () => {
  it('renders the user-group multi-select with the rewritten hint key', () => {
    render(<AddUserForm onAdd={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByText('users.userGroupsHint')).toBeTruthy();
    expect(screen.getByText('ops')).toBeTruthy();
    expect(screen.getByText('dev')).toBeTruthy();
  });

  it('submitting payload carries userGroups as a name array (full list)', async () => {
    render(<AddUserForm onAdd={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('users.username', { exact: false }), { target: { value: 'u1' } });
    fireEvent.change(screen.getByLabelText('users.password', { exact: false }), { target: { value: 'secret1' } });
    fireEvent.click(screen.getByText('ops'));
    fireEvent.submit(screen.getByLabelText('users.username', { exact: false }).closest('form')!);
    await waitFor(() => expect(h.createUser).toHaveBeenCalled());
    const payload = h.createUser.mock.calls[0][0];
    expect(payload.userGroups).toEqual(['ops']);
  });
});
