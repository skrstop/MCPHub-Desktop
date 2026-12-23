// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';

vi.mock('@/services/skillService', () => ({
  getSkillShareCandidates: vi.fn().mockResolvedValue({ success: true, data: { users: [], groups: [] } }),
}));
vi.mock('@/utils/runtime', () => ({ getSmartRoutingPath: () => '/mcp' }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string, f?: Record<string, unknown>) =>
      f ? `${k}:${Object.values(f).join(',')}` : k,
  }),
}));

import SkillPublicationForm from './SkillPublicationForm';
import type { Group, Skill } from '@/types';

const group: Group = {
  id: 'gid-1',
  name: 'G',
  servers: [],
  createdAt: '2026-01-01',
} as unknown as Group;

const skill = (overrides: Partial<Record<string, unknown>> = {}) =>
  ({
    id: 'id-a',
    dirName: 'a',
    name: 'a',
    owner: 'other',
    visibility: 'private',
    groupIds: [],
    enabled: true,
    globalPublish: false,
    ...overrides,
  }) as unknown as Skill;

const base = {
  groups: [group],
  groupsLoading: false,
  groupsError: null,
  globalRoute: true,
  isAdmin: true,
  currentUsername: 'admin',
  busy: false,
  error: '',
  onClose: vi.fn(),
  onSave: vi.fn().mockResolvedValue(true),
};

beforeEach(() => {
  vi.clearAllMocks();
  base.onSave = vi.fn().mockResolvedValue(true);
});
afterEach(cleanup);

const renderForm = (overrides: Record<string, unknown> = {}) =>
  render(<SkillPublicationForm {...base} skill={skill()} {...overrides} />);

describe('SkillPublicationForm (#1688① publish = grant)', () => {
  it('renders publish grant hint under publish legend', () => {
    renderForm();
    expect(screen.getByText('skills.publishGrantHint')).toBeTruthy();
  });

  it('shows publish grant warning for private skill with group targets', () => {
    renderForm();
    // 勾选 1 个发布分组 → draft !== null 且 added === 1
    fireEvent.click(screen.getByRole('checkbox', { name: /G/ }));
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('skills.publishGrantWarning');
  });

  it('hides warning when visibility is public', () => {
    renderForm({ skill: skill({ visibility: 'public' }) });
    fireEvent.click(screen.getByRole('checkbox', { name: /G/ }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('warning disappears after successful save', async () => {
    renderForm();
    fireEvent.click(screen.getByRole('checkbox', { name: /G/ }));
    expect(screen.getByRole('alert')).toBeTruthy();
    // 提交保存（onSave resolve true → setDraft(null) → 警示条消失）
    fireEvent.submit(document.querySelector('form')!);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});
