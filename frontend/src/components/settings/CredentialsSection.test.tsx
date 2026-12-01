// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';

import CredentialsSection from './CredentialsSection';

const h = vi.hoisted(() => ({
  invokeMock: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...a: unknown[]) => h.invokeMock(...a),
}));

vi.mock('@/contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

describe('CredentialsSection', () => {
  beforeEach(() => {
    h.invokeMock.mockReset();
  });

  it('空状态渲染 + 新建表单提交调用 set_user_credential', async () => {
    h.invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'list_user_credentials') return Promise.resolve([]);
      return Promise.resolve(null);
    });
    render(<CredentialsSection />);
    await waitFor(() => expect(screen.getByText('credentials.empty')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /add|新增|credentialsAdd/i }));
    fireEvent.change(screen.getByPlaceholderText(/server/i), { target: { value: 'srv-a' } });
    fireEvent.change(screen.getByPlaceholderText(/name/i), { target: { value: 'API_KEY' } });
    fireEvent.change(screen.getByPlaceholderText(/value/i), { target: { value: 'secret-123' } });
    fireEvent.click(screen.getByRole('button', { name: /save|保存/i }));
    await waitFor(() => {
      const calls = h.invokeMock.mock.calls.filter((c) => c[0] === 'set_user_credential');
      expect(calls.length).toBe(1);
      expect(calls[0][1]).toMatchObject({
        serverName: 'srv-a',
        credName: 'API_KEY',
        credValue: 'secret-123',
      });
    });
  });

  it('列表渲染掩码值（不出现完整值）', async () => {
    h.invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'list_user_credentials')
        return Promise.resolve([
          {
            id: '1',
            username: 'u',
            serverName: 'srv-a',
            credName: 'API_KEY',
            maskedValue: '****abcd',
            createdAt: '',
            updatedAt: '',
          },
        ]);
      return Promise.resolve(null);
    });
    render(<CredentialsSection />);
    await waitFor(() => expect(screen.getByText('****abcd')).toBeTruthy());
    expect(screen.queryByText(/secret-123/)).toBeNull();
  });
});
