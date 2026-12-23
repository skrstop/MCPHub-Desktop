// @vitest-environment jsdom
// #5/#12：分组卡片「查看工具」弹窗 + 分组表单三页签 UI 测试。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';

afterEach(cleanup);

const h = vi.hoisted(() => ({
  getGroupTools: vi.fn(),
}));

vi.mock('@/services/groupService', () => ({
  getGroupTools: (...a: unknown[]) => h.getGroupTools(...a),
}));

vi.mock('react-i18next', () => ({
  // 第二参为插值对象（如 { count }）时返回键名，避免对象被当 React child
  useTranslation: () => ({
    t: (k: string, f?: unknown) =>
      f !== undefined && typeof f === 'object' ? k : (f as string) ?? k,
  }),
}));

vi.mock('@/contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

vi.mock('@/hooks/useSettingsData', () => ({
  useSettingsData: () => ({ installConfig: {}, nameSeparator: '-', routingConfig: {} }),
}));

// #1670：canManageGroup 门控需要可控的 auth.user
const authState = { user: { username: 'alice', isAdmin: false } as unknown };
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ auth: authState }),
}));

import GroupCard, { GroupToolsDialog } from './GroupCard';

const group = {
  id: 'g1',
  name: 'demo-group',
  servers: ['srv-a'],
  skillsDelivery: 'tools',
} as never;

const server = {
  name: 'srv-a',
  status: { connected: true },
  tools: [{ name: 'srv-a_tool1', enabled: true }],
  prompts: [],
  resources: [],
} as never;

describe('GroupCard 查看工具（#5）', () => {
  beforeEach(() => {
    h.getGroupTools.mockReset();
  });

  it('卡片渲染查看工具按钮，点击打开弹窗并展示工具目录', async () => {
    h.getGroupTools.mockResolvedValue([
      { name: 'skill_list', description: 'list skills', inputSchema: { type: 'object', properties: { cursor: { type: 'string' } }, required: [] } },
      { name: 'srv-a_tool1', description: 'member tool' },
    ]);
    render(<GroupCard group={group} servers={[server]} />);
    const btn = screen.getByTitle('groups.viewTools');
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByText('skill_list')).toBeTruthy());
    expect(screen.getByText('srv-a_tool1')).toBeTruthy();
    // 关闭
    fireEvent.click(screen.getAllByRole('button', { name: 'common.close' })[0]);
    await waitFor(() => expect(screen.queryByText('skill_list')).toBeNull());
  });

  it('工具目录为空时显示空态，报错时显示错误', async () => {
    h.getGroupTools.mockResolvedValue([]);
    render(<GroupToolsDialog groupName="g" onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText('groups.toolsEmpty')).toBeTruthy());

    h.getGroupTools.mockRejectedValue(new Error('boom'));
    render(<GroupToolsDialog groupName="g2" onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText('boom')).toBeTruthy());
  });

  it('统计行显示提示词/资源/技能投递徽标（#13）', () => {
    render(<GroupCard group={group} servers={[server]} />);
    // skillsDelivery=tools → 技能徽标出现
    expect(screen.getByText(/skills.title/)).toBeTruthy();
  });
});

describe('GroupCard #1670 canManageGroup gating', () => {
  const baseProps: any = {
    servers: [server],
    cost: undefined,
    skills: [],
    prompts: [],
    resources: [],
  };

  it('hides edit/delete/configure-tools for a non-owner non-admin', () => {
    (authState as { user: unknown }).user = { username: 'mallory', isAdmin: false };
    render(
      <GroupCard group={group} onEdit={vi.fn()} onDelete={vi.fn()} {...baseProps} />,
    );
    expect(screen.queryByTitle('groups.edit')).toBeNull();
    expect(screen.queryByTitle('groups.delete')).toBeNull();
    expect(screen.queryByText('groups.configureTools')).toBeNull();
  });

  it('renders them for the owner', () => {
    (authState as { user: unknown }).user = { username: 'alice', isAdmin: false };
    render(
      <GroupCard group={{ ...(group as object), owner: 'alice' } as never} onEdit={vi.fn()} onDelete={vi.fn()} {...baseProps} />,
    );
    expect(screen.getByTitle('groups.edit')).toBeTruthy();
    expect(screen.getByTitle('groups.delete')).toBeTruthy();
    expect(screen.getByText('groups.configureTools')).toBeTruthy();
  });

  it('renders them for an admin', () => {
    (authState as { user: unknown }).user = { username: 'root', isAdmin: true };
    render(<GroupCard group={group} onEdit={vi.fn()} onDelete={vi.fn()} {...baseProps} />);
    expect(screen.getByTitle('groups.edit')).toBeTruthy();
    expect(screen.getByTitle('groups.delete')).toBeTruthy();
    expect(screen.getByText('groups.configureTools')).toBeTruthy();
  });

  it('renders nothing for a non-admin when owner is empty', () => {
    (authState as { user: unknown }).user = { username: 'bob', isAdmin: false };
    render(
      <GroupCard group={{ ...(group as object), owner: '' } as never} onEdit={vi.fn()} onDelete={vi.fn()} {...baseProps} />,
    );
    expect(screen.queryByTitle('groups.edit')).toBeNull();
    expect(screen.queryByTitle('groups.delete')).toBeNull();
    expect(screen.queryByText('groups.configureTools')).toBeNull();
  });
});
