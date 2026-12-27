// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string, f?: Record<string, unknown>) => (f ? `${k}:${JSON.stringify(f)}` : k),
  }),
}));

const apiPost = vi.fn();
vi.mock('@/utils/fetchInterceptor', () => ({
  apiPost: (...args: unknown[]) => apiPost(...args),
}));

import TemplateImportForm from './TemplateImportForm';

afterEach(cleanup);

const baseTemplate = {
  version: '1.0',
  name: 'tpl',
  createdAt: '2026-01-01T00:00:00Z',
  servers: { a: { type: 'stdio' } },
  groups: [],
  requiredEnvVars: [],
};

const paste = (container: HTMLElement, json: unknown) => {
  const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
  fireEvent.change(textarea, { target: { value: JSON.stringify(json) } });
};

const clickImport = async () => {
  fireEvent.click(screen.getByRole('button', { name: /template\.import$/ }));
  await waitFor(() => expect(apiPost).toHaveBeenCalled());
};

// T25.2（#2038）：导入结果分区 + 自动关闭语义。
describe('TemplateImportForm (#2038)', () => {
  beforeEach(() => {
    apiPost.mockReset();
  });

  it('auto-closes when nothing needs attention', async () => {
    apiPost.mockResolvedValue({
      data: {
        success: true,
        serversCreated: 1,
        serversSkipped: 0,
        groupsCreated: 0,
        groupsSkipped: 0,
        requiredEnvVars: [],
        details: [{ type: 'server', name: 'a', action: 'created' }],
      },
    });
    const onCancel = vi.fn();
    const { container } = render(
      <TemplateImportForm onSuccess={vi.fn()} onCancel={onCancel} />,
    );
    paste(container, baseTemplate);
    await clickImport();
    await waitFor(() => expect(onCancel).toHaveBeenCalled(), { timeout: 2000 });
  });

  it('stays open and shows the waiting panel when servers miss env vars', async () => {
    apiPost.mockResolvedValue({
      data: {
        success: true,
        serversCreated: 1,
        serversSkipped: 0,
        groupsCreated: 0,
        groupsSkipped: 0,
        requiredEnvVars: [],
        details: [
          { type: 'server', name: 'a', action: 'created', missingEnvVars: ['TOKEN_A'] },
        ],
      },
    });
    const onCancel = vi.fn();
    const { container } = render(
      <TemplateImportForm onSuccess={vi.fn()} onCancel={onCancel} />,
    );
    paste(container, baseTemplate);
    await clickImport();
    await waitFor(() => expect(screen.getByText(/serversWaiting/)).toBeTruthy());
    expect(screen.getByText(/TOKEN_A/)).toBeTruthy();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('shows the failed panel with per-server messages', async () => {
    apiPost.mockResolvedValue({
      data: {
        success: false,
        serversCreated: 0,
        serversSkipped: 0,
        groupsCreated: 0,
        groupsSkipped: 0,
        requiredEnvVars: [],
        details: [
          { type: 'server', name: 'bad', action: 'failed', message: 'boom' },
        ],
      },
    });
    const { container } = render(
      <TemplateImportForm onSuccess={vi.fn()} onCancel={vi.fn()} />,
    );
    paste(container, baseTemplate);
    await clickImport();
    await waitFor(() => expect(screen.getByText(/serversFailed/)).toBeTruthy());
    expect(screen.getByText(/bad: boom/)).toBeTruthy();
  });
});
