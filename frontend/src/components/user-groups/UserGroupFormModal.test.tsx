// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string, f?: Record<string, unknown>) =>
      f ? `${k}:${Object.values(f).join(',')}` : k,
  }),
}));

import UserGroupFormModal from './UserGroupFormModal';

afterEach(cleanup);

const base = {
  open: true,
  editing: null,
  name: '',
  description: '',
  onNameChange: vi.fn(),
  onDescriptionChange: vi.fn(),
  onSubmit: vi.fn(),
  onCancel: vi.fn(),
  saving: false,
  error: null,
};

describe('UserGroupFormModal', () => {
  it('create title when not editing; edit title + prefilled values when editing', () => {
    const { unmount } = render(<UserGroupFormModal {...base} />);
    expect(screen.getByText('userGroups.createTitle')).toBeTruthy();
    unmount();

    render(
      <UserGroupFormModal
        {...base}
        editing={{ name: 'ops', memberCount: 1, description: 'd' }}
        name="ops"
        description="d"
      />,
    );
    expect(screen.getByText('userGroups.editTitle')).toBeTruthy();
    expect((screen.getByLabelText('userGroups.name', { exact: false }) as HTMLInputElement).value).toBe('ops');
    expect((screen.getByLabelText('userGroups.description', { exact: false }) as HTMLTextAreaElement).value).toBe('d');
  });

  it('shows nameRequired when name is empty and disables submit', () => {
    render(<UserGroupFormModal {...base} />);
    expect(screen.getByText('userGroups.nameRequired')).toBeTruthy();
    const submit = screen.getByText('common.save').closest('button') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
  });

  it('maxLength bounds and submit/cancel handlers', () => {
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    render(
      <UserGroupFormModal
        {...base}
        name="x"
        onSubmit={onSubmit}
        onCancel={onCancel}
      />,
    );
    expect(
      (screen.getByLabelText('userGroups.name', { exact: false }) as HTMLInputElement).maxLength,
    ).toBe(120);
    expect(
      (screen.getByLabelText('userGroups.description', { exact: false }) as HTMLTextAreaElement)
        .maxLength,
    ).toBe(500);
    fireEvent.click(screen.getByText('common.cancel'));
    expect(onCancel).toHaveBeenCalled();
    fireEvent.submit(screen.getByLabelText('userGroups.name', { exact: false }).closest('form')!);
    expect(onSubmit).toHaveBeenCalled();
  });
});
