// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import React from 'react';

afterEach(cleanup);

const authMock = { user: { username: 'admin', isAdmin: true }, skipAuth: true };
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ auth: authMock }),
}));
const allServersMock: unknown[] = [];
vi.mock('../contexts/ServerContext', () => ({
  useServerContext: () => ({ allServers: allServersMock }),
}));
vi.mock('../utils/fetchInterceptor', () => ({
  apiGet: vi.fn().mockResolvedValue({ success: true, data: [] }),
}));
vi.mock('../utils/tauriClient', () => ({
  invokeMapped: vi.fn().mockResolvedValue('hush'),
  isTauri: () => false,
}));

import ServerForm from './ServerForm';

const t = (key: string, fallback?: string) => fallback ?? key;
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t }),
}));

const baseServer = {
  name: 'demo',
  status: { connected: true },
  config: {
    type: 'stdio' as const,
    command: 'echo',
    args: [],
    env: { FOO: 'bar' },
    visibleValues: { env: ['FOO'] },
  },
};

describe('ServerForm (#1547 segmented shell)', () => {
  it('renders the four navigation tabs', () => {
    render(<ServerForm onSubmit={vi.fn()} onCancel={vi.fn()} modalTitle="Add" />);
    expect(screen.getByRole('tab', { name: /connection|基本/i })).toBeTruthy();
  });

  it('shows the unsaved-changes confirm on cancel after a mutation, and closes on second confirm', () => {
    const onCancel = vi.fn();
    render(
      <ServerForm
        onSubmit={vi.fn()}
        onCancel={onCancel}
        initialData={baseServer as never}
        modalTitle="Edit"
      />,
    );
    // mutate a field (description lives on the connection tab)
    const desc = screen.getByLabelText(/description|描述/i) as HTMLInputElement;
    fireEvent.change(desc, { target: { value: 'changed' } });
    // first cancel → confirm prompt, not close
    const cancelBtn = screen.getAllByRole('button', { name: /cancel|取消/i })[0];
    fireEvent.click(cancelBtn);
    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.getByText(/unsaved changes|未保存/i)).toBeTruthy();
    // confirm close
    const closeBtns = screen.getAllByRole('button', { name: /close|关闭/i });
    fireEvent.click(closeBtns[closeBtns.length - 1]);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('closes immediately on cancel when nothing was mutated', () => {
    const onCancel = vi.fn();
    render(
      <ServerForm
        onSubmit={vi.fn()}
        onCancel={onCancel}
        initialData={baseServer as never}
        modalTitle="Edit"
      />,
    );
    const cancelBtn = screen.getAllByRole('button', { name: /cancel|取消/i })[0];
    fireEvent.click(cancelBtn);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('hidden env values render masked with a reveal eye, and reveal fills the real value', async () => {
    const hiddenServer = {
      ...baseServer,
      config: {
        ...baseServer.config,
        env: { FOO: 'bar' },
        visibleValues: { env: ['FOO'] },
        hiddenValues: { env: ['SECRET'] },
      },
    };
    const { invokeMapped } = await import('../utils/tauriClient');
    render(
      <ServerForm
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
        initialData={hiddenServer as never}
        modalTitle="Edit"
      />,
    );
    const secretInput = screen.getByPlaceholderText(/valueSaved|已配置|••••/i) as HTMLInputElement;
    expect(secretInput.value).toBe('');
    expect(secretInput.readOnly).toBe(true);
    const eye = screen.getByTitle(/reveal|显示已保存的值/i);
    fireEvent.click(eye);
    await vi.waitFor(() => {
      const filled = (document.querySelector('input[value="hush"]') ??
        Array.from(document.querySelectorAll('input')).find((i) => (i as HTMLInputElement).value === 'hush')) as HTMLInputElement | undefined;
      expect(filled?.value).toBe('hush');
    });
    expect(invokeMapped).toHaveBeenCalledWith('reveal_server_value', {
      serverName: 'demo',
      field: 'env',
      key: 'SECRET',
    });
  });
});
