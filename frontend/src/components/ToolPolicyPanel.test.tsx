// @vitest-environment jsdom
import '@/test/settingsTestSetup';
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest';
import { render, screen, within, waitFor, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ToolPolicyPanel from './ToolPolicyPanel';
import type { ToolPolicyRule, BearerKey, Group, Server, User } from '@/types';

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(cleanup);

const users: User[] = [{ id: 1, username: 'admin' } as unknown as User];
const bearerKeys: BearerKey[] = [{ id: 'k1', name: 'key-one' } as unknown as BearerKey];
const groups: Group[] = [{ id: 'g1', name: 'group-one' } as unknown as Group];
const servers: Server[] = [
  {
    name: 'srv',
    status: 'connected',
    config: { id: 'srv1' } as Server['config'],
    tools: [{ name: 'srv::toolA' }, { name: 'bare-tool' }],
  } as unknown as Server,
  { name: 'noconfig', status: 'connected' } as unknown as Server,
];

const baseRules: ToolPolicyRule[] = [
  { id: 'r1', effect: 'deny', keyId: 'k1' },
  { id: 'r2', effect: 'allow', serverId: 'srv1', tool: 'toolA' },
];

const baseProps = {
  nameSeparator: '::',
  rules: baseRules as ToolPolicyRule[],
  loading: false,
  loadError: null as string | null,
  onRetry: vi.fn(() => Promise.resolve()),
  onSave: vi.fn(() => Promise.resolve(true)),
  users,
  bearerKeys,
  servers,
  groups,
};

const renderComp = (
  overrides: Partial<typeof baseProps & { expanded?: boolean; onToggle?: () => void }> = {},
) =>
  render(<ToolPolicyPanel {...baseProps} {...overrides} />);

const openPanel = async () => {
  await userEvent.click(screen.getByRole('button', { name: /settings.toolPolicies.title/ }));
};

describe('ToolPolicyPanel', () => {
  beforeEach(() => {
    baseProps.onRetry.mockClear();
    baseProps.onSave.mockClear();
    baseProps.onSave.mockImplementation(() => Promise.resolve(true));
  });

  it('rules 未加载时显示 loading 与重试按钮，点击触发 onRetry', async () => {
    const user = userEvent.setup();
    renderComp({ rules: undefined });
    await openPanel();
    expect(screen.getByRole('status').textContent).toContain('common.loading');
    await user.click(screen.getByText('settings.toolPolicies.retry'));
    expect(baseProps.onRetry).toHaveBeenCalledTimes(1);
  });

  it('rules 未加载且 loadError 时显示错误文本', async () => {
    renderComp({ rules: undefined, loadError: 'boom' });
    await openPanel();
    expect(screen.getByRole('status').textContent).toContain('boom');
  });

  it('rules 未加载且 loading 时不显示重试按钮', async () => {
    renderComp({ rules: undefined, loading: true });
    await openPanel();
    expect(screen.queryByText('settings.toolPolicies.retry')).toBeNull();
  });

  it('非受控模式：点击标题展开/收起', async () => {
    const user = userEvent.setup();
    renderComp({ rules: [] });
    const header = screen.getByRole('button', { name: /settings.toolPolicies.title/ });
    expect(header.getAttribute('aria-expanded')).toBe('false');
    await user.click(header);
    expect(header.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('settings.toolPolicies.empty')).not.toBeNull();
    await user.click(header);
    expect(header.getAttribute('aria-expanded')).toBe('false');
  });

  it('受控模式展开：点击标题调用 onToggle 且不自行收起', async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    renderComp({ rules: [], expanded: true, onToggle });
    await user.click(screen.getByRole('button', { name: /settings.toolPolicies.title/ }));
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(screen.getByText('settings.toolPolicies.empty')).not.toBeNull();
  });

  it('受控模式收起：点击标题调用 onToggle 且内容不出现', async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    renderComp({ expanded: false, onToggle });
    await user.click(screen.getByRole('button', { name: /settings.toolPolicies.title/ }));
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('settings.toolPolicies.empty')).toBeNull();
  });

  it('渲染规则行、tool datalist 与已选引用标签', async () => {
    renderComp();
    await openPanel();
    expect(screen.getAllByText('settings.toolPolicies.rule').length).toBeGreaterThan(1);
    // keyId 已选：显示 key 名称标签（每条规则各一个 datalist option + 已选 span）
    expect(screen.getAllByText('key-one').length).toBe(3);
    // tool datalist：带分隔符前缀的工具名被剥离
    const toolInput = screen.getByDisplayValue('toolA') as HTMLInputElement;
    const datalist = document.getElementById(toolInput.getAttribute('list')!)!;
    const values = Array.from(datalist.querySelectorAll('option')).map((o) =>
      o.getAttribute('value'),
    );
    expect(values).toContain('toolA');
    expect(values).toContain('bare-tool');
  });

  it('编辑规则进入草稿态并显示未保存提示，取消恢复', async () => {
    const user = userEvent.setup();
    renderComp();
    await openPanel();
    expect(screen.queryByText('settings.toolPolicies.unsaved')).toBeNull();
    const idInput = screen.getByDisplayValue('r1');
    await user.type(idInput, 'x');
    expect(screen.getByText('settings.toolPolicies.unsaved')).not.toBeNull();
    await user.click(screen.getByText('common.cancel'));
    expect(screen.queryByText('settings.toolPolicies.unsaved')).toBeNull();
    expect(screen.getByDisplayValue('r1')).not.toBeNull();
  });

  it('清空选择器输入会删除该键', async () => {
    const user = userEvent.setup();
    renderComp();
    await openPanel();
    const keyInput = screen.getByDisplayValue('k1');
    await user.clear(keyInput);
    // 清空后已选标签消失（仅剩两条规则各自的 datalist option）
    expect(screen.getAllByText('key-one').length).toBe(2);
  });

  it('effect 下拉切换为 allow', async () => {
    const user = userEvent.setup();
    renderComp();
    await openPanel();
    const combobox = screen.getAllByRole('combobox')[0];
    await user.click(combobox);
    await user.click(screen.getByRole('option', { name: 'settings.toolPolicies.allow' }));
    expect(combobox.textContent).toContain('settings.toolPolicies.allow');
  });

  it('新增规则与删除规则', async () => {
    const user = userEvent.setup();
    renderComp();
    await openPanel();
    await user.click(screen.getByText('settings.toolPolicies.add'));
    // 新规则 id 为空，删除它（两个删除按钮 aria-label 相同，取最后一个）
    const deleteButtons = screen.getAllByLabelText('settings.toolPolicies.deleteRule');
    expect(deleteButtons).toHaveLength(3);
    await user.click(deleteButtons[deleteButtons.length - 1]);
    expect(screen.getAllByLabelText('settings.toolPolicies.deleteRule')).toHaveLength(2);
  });

  it('requestSave 校验失败（空 id）显示错误告警', async () => {
    const user = userEvent.setup();
    renderComp();
    await openPanel();
    await user.click(screen.getByText('settings.toolPolicies.add'));
    await user.click(screen.getByText('settings.toolPolicies.save'));
    expect(screen.getByRole('alert').textContent).toContain('settings.toolPolicies.invalid');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('保存成功：确认对话框 → onSave → 草稿清空', async () => {
    const user = userEvent.setup();
    renderComp();
    await openPanel();
    const idInput = screen.getByDisplayValue('r1');
    await user.type(idInput, 'x');
    await user.click(screen.getByText('settings.toolPolicies.save'));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('settings.toolPolicies.confirm');
    await user.click(within(dialog).getByText('common.save'));
    await waitFor(() => expect(baseProps.onSave).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('settings.toolPolicies.unsaved')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('确认对话框点击取消关闭且不保存', async () => {
    const user = userEvent.setup();
    renderComp();
    await openPanel();
    await user.type(screen.getByDisplayValue('r1'), 'x');
    await user.click(screen.getByText('settings.toolPolicies.save'));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByText('common.cancel'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(baseProps.onSave).not.toHaveBeenCalled();
  });

  it('保存失败（onSave 返回 false）显示错误', async () => {
    const user = userEvent.setup();
    baseProps.onSave.mockResolvedValueOnce(false);
    renderComp();
    await openPanel();
    await user.type(screen.getByDisplayValue('r1'), 'x');
    await user.click(screen.getByText('settings.toolPolicies.save'));
    await user.click(within(screen.getByRole('dialog')).getByText('common.save'));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        'settings.toolPolicies.saveFailed',
      ),
    );
  });

  it('保存抛异常显示错误', async () => {
    const user = userEvent.setup();
    baseProps.onSave.mockRejectedValueOnce(new Error('net'));
    renderComp();
    await openPanel();
    await user.type(screen.getByDisplayValue('r1'), 'x');
    await user.click(screen.getByText('settings.toolPolicies.save'));
    await user.click(within(screen.getByRole('dialog')).getByText('common.save'));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        'settings.toolPolicies.saveFailed',
      ),
    );
  });

  it('saving 期间保存按钮显示 saving 文案，结束后消失', async () => {
    const user = userEvent.setup();
    let resolveSave: (v: boolean) => void = () => {};
    baseProps.onSave.mockImplementationOnce(
      () => new Promise<boolean>((res) => (resolveSave = res)),
    );
    renderComp();
    await openPanel();
    await user.type(screen.getByDisplayValue('r1'), 'x');
    await user.click(screen.getByText('settings.toolPolicies.save'));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByText('common.save'));
    expect(screen.getByText('common.saving')).not.toBeNull();
    resolveSave(true);
    await waitFor(() => expect(screen.queryByText('common.saving')).toBeNull());
  });

  it('失效引用告警列出缺失的 serverId/keyId/groupId', async () => {
    const staleRules: ToolPolicyRule[] = [
      { id: 'r1', effect: 'deny', serverId: 'gone-srv', keyId: 'gone-key', groupId: 'gone-grp' },
    ];
    renderComp({ rules: staleRules });
    await openPanel();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('settings.toolPolicies.missingReferences');
    expect(within(alert).getAllByRole('listitem')).toHaveLength(3);
  });

  it('空规则保存走 confirmClear 文案', async () => {
    const user = userEvent.setup();
    renderComp();
    await openPanel();
    // 删除全部规则后 dirty，保存
    const deletes = screen.getAllByLabelText('settings.toolPolicies.deleteRule');
    await user.click(deletes[deletes.length - 1]);
    await user.click(screen.getAllByLabelText('settings.toolPolicies.deleteRule')[0]);
    await user.click(screen.getByText('settings.toolPolicies.save'));
    expect(screen.getByRole('dialog').textContent).toContain(
      'settings.toolPolicies.confirmClear',
    );
  });
});
