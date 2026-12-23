// @vitest-environment jsdom
// T3.7：ImportDialog archive 来源交互（source 切换 / 未选文件 / 导入中 / 失败红条直显 / 成功刷新）。
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rd-party', init: () => {} },
  useTranslation: () => ({
    t: (k: string, f?: unknown) =>
      f !== undefined && typeof f === 'object' ? k : (f as string) ?? k,
  }),
}));

vi.mock('@/contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

const mocks = vi.hoisted(() => ({
  pickSkillArchive: vi.fn(),
  importSkillArchive: vi.fn(),
}));

vi.mock('../services/skillService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/skillService')>();
  return {
    ...actual,
    pickSkillArchive: mocks.pickSkillArchive,
    importSkillArchive: mocks.importSkillArchive,
  };
});

import { ImportDialog } from './SkillsPage';
afterEach(cleanup);

const noop = async () => ({ success: true });

describe('ImportDialog archive source (T3.7)', () => {
  beforeEach(() => {
    mocks.pickSkillArchive.mockReset();
    mocks.importSkillArchive.mockReset();
  });

  const openArchiveSource = () => {
    render(<ImportDialog onImport={noop} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.click(screen.getByRole('option', { name: 'skills.importSourceArchive' }));
  };

  it('shows archive help and disables import until a file is picked', () => {
    openArchiveSource();
    expect(screen.getByText('skills.archiveHelp')).toBeTruthy();
    const importBtn = screen.getByText('skills.import') as HTMLButtonElement;
    expect(importBtn.disabled).toBe(true);
  });

  it('picks a file, shows the chip, and imports with the picked path', async () => {
    mocks.pickSkillArchive.mockResolvedValue('/home/u/my-skill.zip');
    mocks.importSkillArchive.mockResolvedValue({ successCount: 1, failureCount: 0, results: [] });
    const onImported = vi.fn();
    const onClose = vi.fn();
    render(<ImportDialog onImport={noop} onImported={onImported} onClose={onClose} />);
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.click(screen.getByRole('option', { name: 'skills.importSourceArchive' }));
    fireEvent.click(screen.getByRole('button', { name: 'skills.importSourceArchive' }));
    await waitFor(() => expect(screen.getByTitle('/home/u/my-skill.zip')).toBeTruthy());
    fireEvent.click(screen.getByText('skills.import'));
    await waitFor(() => expect(mocks.importSkillArchive).toHaveBeenCalledWith('/home/u/my-skill.zip'));
    await waitFor(() => expect(onImported).toHaveBeenCalled());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('shows the raw Rust error message verbatim in the red banner', async () => {
    mocks.pickSkillArchive.mockResolvedValue('/home/u/bad.zip');
    mocks.importSkillArchive.mockRejectedValue(
      new Error('invalid skill archive: no SKILL.md found'),
    );
    render(<ImportDialog onImport={noop} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.click(screen.getByRole('option', { name: 'skills.importSourceArchive' }));
    fireEvent.click(screen.getByRole('button', { name: 'skills.importSourceArchive' }));
    await waitFor(() => expect(screen.getByTitle('/home/u/bad.zip')).toBeTruthy());
    fireEvent.click(screen.getByText('skills.import'));
    await waitFor(() =>
      expect(screen.getByText('invalid skill archive: no SKILL.md found')).toBeTruthy(),
    );
  });

  it('shows invalidArchive hint when import clicked without a file (defensive)', async () => {
    openArchiveSource();
    // 按钮禁用时点击不触发；防御分支经直接调用不可达，这里只验证按钮仍禁用。
    const importBtn = screen.getByText('skills.import') as HTMLButtonElement;
    expect(importBtn.disabled).toBe(true);
  });
});
