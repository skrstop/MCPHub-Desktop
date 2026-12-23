// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';

const h = vi.hoisted(() => ({
  updateUser: vi.fn(),
  useUserGroupOptions: vi.fn(),
}));
vi.mock('@/hooks/useUserData', () => ({
  useUserData: () => ({ updateUser: h.updateUser }),
}));
vi.mock('@/hooks/useUserGroupOptions', () => ({
  useUserGroupOptions: (...a: unknown[]) => h.useUserGroupOptions(...a),
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ auth: { user: { username: 'admin', isAdmin: true } }, reloadAuth: vi.fn() }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string, f?: Record<string, unknown>) =>
      f ? `${k}:${Object.values(f).join(',')}` : k,
  }),
}));

import EditUserForm from './EditUserForm';

const ok = <T,>(data: T) => ({ success: true, data });
const user = {
  username: 'alice',
  isAdmin: false,
  email: 'a@x.com',
  userGroups: ['ops'],
};

beforeEach(() => {
  vi.clearAllMocks();
  h.useUserGroupOptions.mockReturnValue({
    options: ['ops', 'dev'],
    loading: false,
    error: false,
    reload: vi.fn(),
  });
  h.updateUser.mockResolvedValue(ok({}));
});
afterEach(cleanup);

describe('EditUserForm (#1777 userGroups multi-select)', () => {
  it('initial userGroups come from user.userGroups (回显)', () => {
    render(<EditUserForm user={user as never} onEdit={vi.fn()} onCancel={vi.fn()} />);
    const ops = screen.getByText('ops').closest('label')!.querySelector('input') as HTMLInputElement;
    const dev = screen.getByText('dev').closest('label')!.querySelector('input') as HTMLInputElement;
    expect(ops.checked).toBe(true);
    expect(dev.checked).toBe(false);
  });

  it('submit payload sends userGroups as a full name array', async () => {
    render(<EditUserForm user={user as never} onEdit={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByText('dev'));
    fireEvent.submit(screen.getByText('users.update').closest('form')!);
    await waitFor(() => expect(h.updateUser).toHaveBeenCalled());
    const [, updateData] = h.updateUser.mock.calls[0];
    expect(updateData.userGroups).toEqual(['ops', 'dev']);
  });

  it('hint shows the rewritten users.userGroupsHint key', () => {
    render(<EditUserForm user={user as never} onEdit={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByText('users.userGroupsHint')).toBeTruthy();
  });
});
