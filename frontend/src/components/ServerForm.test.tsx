// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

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
const ugOptionsMock = vi.hoisted(() => ({ options: [] as string[] }));
vi.mock('../hooks/useUserGroupOptions', () => ({
  useUserGroupOptions: () => ({
    options: ugOptionsMock.options,
    loading: false,
    error: false,
    reload: vi.fn(),
  }),
}));

import ServerForm from './ServerForm';

const t = (key: string, fallback?: unknown) =>
  fallback !== undefined && typeof fallback === 'object' ? key : (fallback as string) ?? key;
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
    // mutate a field (description lives in the collapsed metadata disclosure
    // since T24.4 #2034 — expand it first)
    const toggle = screen.getByRole('button', { name: /optionalMetadata|可选元数据/i });
    fireEvent.click(toggle);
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

  it('env var edits mark the form dirty so cancel asks for confirmation', () => {
    const onCancel = vi.fn();
    render(
      <ServerForm
        onSubmit={vi.fn()}
        onCancel={onCancel}
        initialData={baseServer as never}
        modalTitle="Edit"
      />,
    );
    // FOO is a visible env var — its value input is editable
    const envInput = screen.getByDisplayValue('bar') as HTMLInputElement;
    fireEvent.change(envInput, { target: { value: 'baz' } });
    const cancelBtn = screen.getAllByRole('button', { name: /cancel|取消/i })[0];
    fireEvent.click(cancelBtn);
    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.getByText(/unsaved changes|未保存/i)).toBeTruthy();
  });

  it('legacy server without visibleValues keeps untouched env keys visible on save', async () => {
    // 桌面语义：visibleValues 未设置 = 全部明文可见。只编辑 A 时，未触碰的
    // B/C 必须留在 visibleValues 里，否则会被出口脱敏并在下一次保存被删除。
    const legacyServer = {
      name: 'legacy',
      status: { connected: true },
      config: {
        type: 'stdio' as const,
        command: 'echo',
        args: [],
        env: { A: '1', B: '2', C: '3' },
      },
    };
    const onSubmit = vi.fn();
    render(
      <ServerForm
        onSubmit={onSubmit}
        onCancel={vi.fn()}
        initialData={legacyServer as never}
        modalTitle="Edit"
      />,
    );
    const aInput = screen.getByDisplayValue('1') as HTMLInputElement;
    fireEvent.change(aInput, { target: { value: '1x' } });
    fireEvent.click(document.querySelector('button[type="submit"]')!);
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalled());
    const payload = onSubmit.mock.calls[0][0];
    const visible: string[] = payload.config.visibleValues?.env ?? [];
    expect(visible).toContain('B');
    expect(visible).toContain('C');
    // 未触碰键走 retain（值由后端取回），本轮只有 A 的明文替换
    expect(payload.config.retainValues?.env ?? []).toEqual(expect.arrayContaining(['B', 'C']));
    expect(payload.config.env).toEqual({ A: '1x' });
  });

  it('hidden env keys render retain rows and survive save without becoming visible', async () => {
    const hiddenServer = {
      name: 'demo2',
      status: { connected: true },
      config: {
        type: 'stdio' as const,
        command: 'echo',
        args: [],
        env: { A: '1' },
        visibleValues: { env: ['A'] },
        hiddenValues: { env: ['B'] },
      },
    };
    const onSubmit = vi.fn();
    render(
      <ServerForm
        onSubmit={onSubmit}
        onCancel={vi.fn()}
        initialData={hiddenServer as never}
        modalTitle="Edit"
      />,
    );
    fireEvent.click(document.querySelector('button[type="submit"]')!);
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalled());
    const payload = onSubmit.mock.calls[0][0];
    // 隐藏键走 retain（值由后端取回），且不被标记为可见
    expect(payload.config.retainValues?.env ?? []).toContain('B');
    expect(payload.config.visibleValues?.env ?? []).not.toContain('B');
  });
});

describe('ServerForm #1767 credential slot prefix', () => {
  it('clears the prefix when a headers slot is switched to url, and restores an empty input back on headers', () => {
    // streamable-http 编辑态（默认 stdio 的槽位是 env，无 prefix 输入）
    render(
      <ServerForm
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
        initialData={
          {
            name: 'demo',
            config: { type: 'streamable-http', url: 'http://127.0.0.1:9/mcp' },
          } as never
        }
        modalTitle="Edit"
      />,
    );
    // 进入 Access 分区
    fireEvent.click(screen.getByRole('tab', { name: /access/i }));
    // 添加一个槽位（streamable-http 默认 headers 槽）
    fireEvent.click(screen.getByText(/addSlot|添加槽位/i));
    // 填写 prefix
    const prefixInput = screen.getByLabelText('credentials.prefix') as HTMLInputElement;
    fireEvent.change(prefixInput, { target: { value: 'Bearer ' } });
    expect(prefixInput.value).toBe('Bearer ');
    // 切到 url 槽 → prefix 输入消失（Select 组件：点开 combobox 再点 option）
    const targetSelect = screen.getByLabelText('credentials.target');
    fireEvent.click(targetSelect);
    fireEvent.click(screen.getByRole('option', { name: 'URL' }));
    expect(screen.queryByLabelText('credentials.prefix')).toBeNull();
    // 切回 headers → prefix 输入回来且已被清空
    const targetSelectAgain = screen.getByLabelText('credentials.target');
    fireEvent.click(targetSelectAgain);
    fireEvent.click(screen.getByRole('option', { name: 'server.headers' }));
    const prefixAgain = screen.getByLabelText('credentials.prefix') as HTMLInputElement;
    expect(prefixAgain.value).toBe('');
  });
});

describe('ServerForm #1777 shareUserGroups candidates', () => {
  it('feeds first-class user-group candidates into AccessSection (non-empty renders the selector)', async () => {
    ugOptionsMock.options = ['ops', 'dev'];
    const existing = {
      name: 'demo',
      status: { connected: true },
      config: {
        type: 'stdio' as const,
        command: 'echo',
        args: [],
        env: {},
        visibleValues: { env: [] },
      },
      sharedWithUserGroups: [],
    };
    (existing.config as Record<string, unknown>).visibility = 'group';
    render(
      <ServerForm
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
        modalTitle="Edit"
        initialData={existing as never}
        mode="edit"
      />,
    );
    fireEvent.click(screen.getAllByRole('tab').find((el) => /access/i.test(el.textContent || ''))!);
    await waitFor(() => {
      expect(document.body.textContent).toContain('ops');
    });
  });
});
