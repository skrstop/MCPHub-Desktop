// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';

import CredentialsSection from './CredentialsSection';

const h = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  servers: undefined as unknown[] | undefined,
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...a: unknown[]) => h.invokeMock(...a),
}));

vi.mock('@/contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

// CredentialsSection 读服务器声明的槽位做 key 提示（useServerData → useServerContext）
vi.mock('@/hooks/useServerData', () => ({
  useServerData: () => ({ servers: h.servers ?? [] }),
}));

describe('CredentialsSection', () => {
  beforeEach(() => {
    h.invokeMock.mockReset();
  });
  afterEach(() => cleanup());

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

  it('列表明文渲染值（用户要求不脱敏）', async () => {
    h.invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'list_user_credentials')
        return Promise.resolve([
          {
            id: '1',
            username: 'u',
            serverName: 'srv-a',
            credName: 'API_KEY',
            value: 'secret-123',
            maskedValue: '****abcd',
            createdAt: '',
            updatedAt: '',
          },
        ]);
      return Promise.resolve(null);
    });
    render(<CredentialsSection />);
    await waitFor(() => expect(screen.getByText('secret-123')).toBeTruthy());
    expect(screen.queryByText('****abcd')).toBeNull();
  });
});

describe('CredentialsSection 折叠（#2 伸缩）', () => {
  beforeEach(() => {
    h.invokeMock.mockReset();
    h.invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'list_user_credentials') return Promise.resolve([]);
      return Promise.resolve(null);
    });
  });

  it('默认展开，点击头部收起后表格隐藏，再点恢复', async () => {
    render(<CredentialsSection />);
    await waitFor(() => expect(screen.getByText('credentials.title')).toBeTruthy());
    const table = document.querySelector('table');
    expect(table).toBeTruthy();
    // 点击头部（标题所在行）收起
    fireEvent.click(screen.getAllByText('credentials.title')[0]);
    expect(document.querySelector('table')).toBeNull();
    // 再点展开
    fireEvent.click(screen.getAllByText('credentials.title')[0]);
    expect(document.querySelector('table')).toBeTruthy();
  });

  it('点击「添加」不触发折叠（stopPropagation）', async () => {
    render(<CredentialsSection />);
    await waitFor(() => expect(screen.getAllByText('credentials.title')[0]).toBeTruthy());
    fireEvent.click(screen.getAllByText('credentials.add')[0]);
    // 添加表单出现且卡片未折叠
    expect(screen.getByPlaceholderText('credentials.serverPlaceholder')).toBeTruthy();
    expect(document.querySelector('table')).toBeTruthy();
  });
});

describe('CredentialsSection #1767 prefixApplied', () => {
  afterEach(() => {
    h.servers = undefined;
    cleanup();
  });

  it('renders prefixApplied hint for slots that declare a prefix', async () => {
    h.servers = [
      {
        name: 'srv-a',
        config: {
          credentialTemplate: [
            { target: 'headers', name: 'X-Token', label: 'Token', prefix: 'Bearer ' },
            { target: 'headers', name: 'X-Plain', label: 'Plain' },
          ],
        },
      },
    ];
    h.invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'list_user_credentials') return Promise.resolve([]);
      return Promise.resolve(null);
    });
    render(<CredentialsSection />);
    // 选中声明了槽位的服务器后，key 提示区才渲染
    fireEvent.change(screen.getByPlaceholderText(/server/i), { target: { value: 'srv-a' } });
    // 本测试环境 t() 返回键名（全局 i18n mock），插值由 i18n 运行时负责；
    // 此处断言条件渲染：仅声明了 prefix 的槽位出现提示 span。
    await waitFor(() => expect(screen.getAllByText('credentials.prefixApplied')).toHaveLength(1));
    expect(screen.queryByTitle('X-Plain')).toBeTruthy();
  });
});
