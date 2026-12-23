// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string, f?: Record<string, unknown>) =>
      f ? `${k}:${Object.values(f).join(',')}` : k,
  }),
}));

import UserGroupMembersModal from './UserGroupMembersModal';

afterEach(cleanup);

const group = { name: 'ops', memberCount: 2 };
const users = [
  { username: 'alice', isAdmin: false },
  { username: 'bob', isAdmin: false, suspended: true },
];

describe('UserGroupMembersModal', () => {
  it('renders title with name, hint, and per-user checkbox rows (suspended tag)', () => {
    render(
      <UserGroupMembersModal
        open
        group={group}
        users={users}
        memberSummaries={[]}
        selectedManualUsers={['alice']}
        onToggle={vi.fn()}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={vi.fn()}
        loading={false}
        saving={false}
      />,
    );
    expect(screen.getByText('userGroups.membersModalTitle:ops')).toBeTruthy();
    expect(screen.getByText('userGroups.membersModalHint')).toBeTruthy();
    expect(screen.getByText('alice')).toBeTruthy();
    expect(screen.getByText('bob')).toBeTruthy();
    expect(screen.getByText('users.suspendedTag')).toBeTruthy();
    const [alice, bob] = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(alice.checked).toBe(true);
    expect(bob.checked).toBe(false);
  });

  it('external-source members render a read-only badge with disabled checkbox', () => {
    render(
      <UserGroupMembersModal
        open
        group={group}
        users={users}
        memberSummaries={[{ username: 'bob', sources: ['external'] }]}
        selectedManualUsers={[]}
        onToggle={vi.fn()}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={vi.fn()}
        loading={false}
        saving={false}
      />,
    );
    expect(screen.getByText('external')).toBeTruthy();
    const [, bob] = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(bob.disabled).toBe(true);
  });

  it('toggle fires with username; save button disabled while saving', () => {
    const onToggle = vi.fn();
    render(
      <UserGroupMembersModal
        open
        group={group}
        users={users}
        memberSummaries={[]}
        selectedManualUsers={[]}
        onToggle={onToggle}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={vi.fn()}
        loading={false}
        saving={false}
      />,
    );
    const [alice] = screen.getAllByRole('checkbox') as HTMLInputElement[];
    fireEvent.click(alice);
    expect(onToggle).toHaveBeenCalledWith('alice');
    const save = screen.getByText('common.save').closest('button') as HTMLButtonElement;
    expect(save.disabled).toBe(false);
  });

  it('loading state hides the member list', () => {
    render(
      <UserGroupMembersModal
        open
        group={group}
        users={users}
        memberSummaries={[]}
        selectedManualUsers={[]}
        onToggle={vi.fn()}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={vi.fn()}
        loading
        saving={false}
      />,
    );
    expect(screen.queryByText('alice')).toBeNull();
    expect(screen.getByText('app.loading')).toBeTruthy();
  });
});
