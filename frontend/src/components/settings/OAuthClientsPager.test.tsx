// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { render, fireEvent, act, screen, cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import OAuthClientsPager, { OAUTH_CLIENTS_PAGE_SIZE, type OAuthClientRow } from './OAuthClientsPager';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const t = ((key: string, fallback?: unknown) =>
  typeof fallback === 'string' ? fallback : key) as any;

const row = (id: string, extra: Partial<OAuthClientRow> = {}): OAuthClientRow => ({
  clientId: id,
  name: `name-${id}`,
  redirectUris: [`http://cb/${id}`],
  scopes: ['mcp:all'],
  createdAt: 1700000000,
  revoked: false,
  ...extra,
});

const renderPager = (clients: OAuthClientRow[], overrides = {}) =>
  render(
    <OAuthClientsPager
      clients={clients}
      t={t}
      onRevoke={vi.fn()}
      disabled={false}
      revokingClientId={null}
      {...overrides}
    />,
  );

const fireEscape = () =>
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

afterEach(cleanup);

describe('OAuthClientsPager', () => {
  it('导出分页大小常量', () => {
    expect(OAUTH_CLIENTS_PAGE_SIZE).toBe(5);
  });

  it('空列表渲染空 ul，无分页栏', () => {
    const { container } = renderPager([]);
    expect(container.querySelector('ul')?.children.length).toBe(0);
    expect(container.textContent).not.toContain('Previous');
  });

  it('单页（≤5 条）不渲染分页栏', () => {
    const { container } = renderPager([row('c1'), row('c2')]);
    expect(container.textContent).not.toContain('Previous');
  });

  it('name 为空时回退显示 clientId；scopes 为空时回退 mcp:all', () => {
    const { container } = renderPager([row('cid-1', { name: '', scopes: [] })]);
    expect(container.textContent).toContain('cid-1');
    expect(container.textContent).toContain('mcp:all');
  });

  it('revoked 行显示标记且无吊销按钮', () => {
    const onRevoke = vi.fn();
    const { container } = renderPager([row('c1', { revoked: true })], { onRevoke });
    expect(container.textContent).toContain('settings.oauthClientRevoked');
    expect(container.querySelector('button.hub-btn.danger')).toBeNull();
  });

  it('disabled 时查看/吊销按钮禁用；revokingClientId 匹配时吊销按钮禁用', () => {
    const { container } = renderPager([row('c1'), row('c2')], {
      disabled: true,
      revokingClientId: 'c2',
    });
    const btns = Array.from(container.querySelectorAll('button')) as HTMLButtonElement[];
    btns.forEach((b) => expect(b.disabled).toBe(true));
  });

  it('点击查看打开详情弹框，吊销按钮回调 clientId', () => {
    const onRevoke = vi.fn();
    const { container } = renderPager([row('c1')], { onRevoke });
    fireEvent.click(container.querySelector('ul button')!);
    const dialog = screen.getByRole('dialog', { name: 'settings.oauthClientDetail' });
    expect(dialog).toBeTruthy();
    expect(dialog.textContent).toContain('name-c1');
    expect(dialog.textContent).toContain('c1');
    expect(dialog.textContent).toContain('http://cb/c1');
    expect(dialog.textContent).toContain('mcp:all');
    expect(dialog.textContent).toContain('settings.oauthClientStatusActive');
    fireEvent.click(screen.getAllByText('settings.oauthClientRevoke')[0]);
    expect(onRevoke).toHaveBeenCalledWith('c1');
  });

  it('详情弹框：redirectUris 为空显示占位，revoked 显示状态', () => {
    const { container } = renderPager([row('c1', { redirectUris: [], revoked: true, name: '' })]);
    fireEvent.click(container.querySelector('ul button')!);
    const dialog = screen.getByRole('dialog', { name: 'settings.oauthClientDetail' });
    expect(dialog.textContent).toContain('settings.oauthClientRevoked');
    expect(dialog.textContent).toContain('—');
  });

  it('Escape 关闭详情弹框（document 级监听）', () => {
    const { container } = renderPager([row('c1')]);
    fireEvent.click(container.querySelector('ul button')!);
    expect(screen.getByRole('dialog')).toBeTruthy();
    act(() => fireEscape());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('点击遮罩关闭详情，点击弹框内部不关闭', () => {
    const { container } = renderPager([row('c1')]);
    fireEvent.click(container.querySelector('ul button')!);
    const overlay = screen.getByRole('dialog').parentElement!;
    fireEvent.click(screen.getByRole('dialog')); // stopPropagation
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(overlay);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('点击关闭按钮关闭详情', () => {
    const { container } = renderPager([row('c1')]);
    fireEvent.click(container.querySelector('ul button')!);
    fireEvent.click(screen.getByLabelText('Close'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('分页：下一页/上一页切换，边界按钮禁用', () => {
    const clients = Array.from({ length: 12 }, (_, i) => row(`c${i}`));
    const { container } = renderPager(clients);
    expect(container.textContent).toContain('1-5 / 12');
    const prev = screen.getByText('Previous') as HTMLButtonElement;
    const next = screen.getByText('Next') as HTMLButtonElement;
    expect(prev.disabled).toBe(true);
    expect(next.disabled).toBe(false);
    fireEvent.click(next);
    expect(container.textContent).toContain('6-10 / 12');
    expect(container.textContent).toContain('2 / 3');
    expect(prev.disabled).toBe(false);
    fireEvent.click(next);
    expect(container.textContent).toContain('11-12 / 12');
    expect(next.disabled).toBe(true);
    fireEvent.click(prev);
    expect(container.textContent).toContain('6-10 / 12');
  });

  it('clients 缩短后页码钳制到有效范围', () => {
    const clients = Array.from({ length: 12 }, (_, i) => row(`c${i}`));
    const { container, rerender } = renderPager(clients);
    fireEvent.click(screen.getByText('Next'));
    fireEvent.click(screen.getByText('Next'));
    expect(container.textContent).toContain('11-12 / 12');
    rerender(
      <OAuthClientsPager
        clients={clients.slice(0, 6)}
        t={t}
        onRevoke={vi.fn()}
        disabled={false}
        revokingClientId={null}
      />,
    );
    // page=2 超出 totalPages-1=1，钳制到第 2 页
    expect(container.textContent).toContain('6-6 / 6');
    expect(container.textContent).toContain('2 / 2');
  });

  it('clients 清空后钳制到第 1 页且分页栏消失', () => {
    const clients = Array.from({ length: 12 }, (_, i) => row(`c${i}`));
    const { container, rerender } = renderPager(clients);
    fireEvent.click(screen.getByText('Next'));
    rerender(
      <OAuthClientsPager
        clients={[]}
        t={t}
        onRevoke={vi.fn()}
        disabled={false}
        revokingClientId={null}
      />,
    );
    expect(container.textContent).not.toContain('Previous');
  });
});

describe('OAuthClientsPager 补充分支', () => {
  it('非 Escape 按键不关闭详情弹框', () => {
    const { container } = renderPager([row('c1')]);
    fireEvent.click(container.querySelector('ul button')!);
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(screen.queryByRole('dialog')).toBeTruthy();
  });

  it('详情弹框：scopes 为空时回退 mcp:all', () => {
    const { container } = renderPager([row('c1', { scopes: [] })]);
    fireEvent.click(container.querySelector('ul button')!);
    const dialog = screen.getByRole('dialog', { name: 'settings.oauthClientDetail' });
    expect(dialog.textContent).toContain('mcp:all');
  });
});
