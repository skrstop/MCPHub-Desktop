// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import '@/test/settingsTestSetup';
import { toastMocks, emptyTKeys } from '@/test/settingsTestSetup';
import BearerKeysSection from './BearerKeysSection';

import type { BearerKey, User } from '@/types';

// jsdom 未实现 scrollIntoView
Element.prototype.scrollIntoView = vi.fn();

const makeKey = (over: Partial<BearerKey> = {}): BearerKey => ({
  id: 'k1',
  name: 'Key 1',
  token: 'tok-1234567890abcd',
  enabled: true,
  kind: 'system',
  accessType: 'all',
  ...over,
});

const availableServers = [
  { value: 's1', label: 'S1' },
  { value: 's2', label: 'S2' },
];
const availableGroups = [
  { value: 'g1', label: 'G1' },
  { value: 'g2', label: 'G2' },
];

const makeProps = (over: Record<string, unknown> = {}) => ({
  isAdmin: true,
  loading: false,
  expanded: true,
  onToggle: vi.fn(),
  bearerKeys: [] as BearerKey[],
  routingConfig: { enableBearerAuth: false },
  tempRoutingConfig: { bearerAuthHeaderName: 'Authorization' },
  onRoutingConfigChange: vi.fn(async () => {}),
  onTempRoutingConfigChange: vi.fn(),
  availableServers,
  availableGroups,
  groupSearchFn: vi.fn(async () => ({ items: [], total: 0 })),
  createBearerKey: vi.fn(async () => ({ id: 'new' })),
  updateBearerKey: vi.fn(async () => ({})),
  deleteBearerKey: vi.fn(async () => true),
  refreshBearerKeys: vi.fn(async () => {}),
  users: [] as User[],
  ...over,
});

const chooseComboboxOption = (comboboxName: string, optionLabel: string) => {
  fireEvent.click(screen.getByRole('combobox', { name: comboboxName }));
  fireEvent.click(screen.getByRole('option', { name: optionLabel }));
};

const openAddForm = () => {
  fireEvent.click(screen.getAllByRole('button', { name: 'settings.addBearerKey' })[0]);
};

afterEach(cleanup);

beforeEach(() => {
  toastMocks.showToast.mockClear();
});

describe('BearerKeysSection', () => {
  it('折叠态：点击头部触发 onToggle，不渲染内容', () => {
    const props = makeProps({ expanded: false });
    render(<BearerKeysSection {...props} />);
    fireEvent.click(screen.getByText('settings.bearerKeysSectionTitle'));
    expect(props.onToggle).toHaveBeenCalled();
    expect(screen.queryByText('settings.noBearerKeys')).not.toBeTruthy();
  });

  it('isAdmin=false：不渲染 bearer 开关与 header 名称配置', () => {
    const props = makeProps({ isAdmin: false });
    render(<BearerKeysSection {...props} />);
    expect(screen.queryByRole('switch')).not.toBeTruthy();
    expect(screen.queryByText('settings.bearerAuthHeaderName')).not.toBeTruthy();
    expect(screen.getByText('settings.noBearerKeys')).toBeTruthy();
  });

  it('isAdmin=true：bearer 开关与 header 名称输入可用', async () => {
    const props = makeProps();
    render(<BearerKeysSection {...props} />);
    fireEvent.click(screen.getByRole('switch'));
    await waitFor(() => {
      expect(props.onRoutingConfigChange).toHaveBeenCalledWith('enableBearerAuth', true);
    });
    const input = screen.getByDisplayValue('Authorization');
    fireEvent.change(input, { target: { value: 'X-Auth' } });
    expect(props.onTempRoutingConfigChange).toHaveBeenCalledWith('bearerAuthHeaderName', 'X-Auth');
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(props.onRoutingConfigChange).toHaveBeenCalledWith('bearerAuthHeaderName', 'Authorization');
    });
  });

  it('文本搜索：按名称/token 过滤', () => {
    const props = makeProps({
      bearerKeys: [
        makeKey({ id: 'a', name: 'Alpha', token: 'tok-alpha-123456' }),
        makeKey({ id: 'b', name: 'Beta', token: 'tok-beta-456789' }),
      ],
    });
    const { rerender } = render(<BearerKeysSection {...props} />);
    expect(screen.getByText('Alpha')).toBeTruthy();
    expect(screen.getByText('Beta')).toBeTruthy();
    const input = screen.getByPlaceholderText('common.search');
    fireEvent.change(input, { target: { value: 'alpha' } });
    expect(screen.getByText('Alpha')).toBeTruthy();
    expect(screen.queryByText('Beta')).not.toBeTruthy();
    fireEvent.change(input, { target: { value: 'tok-beta' } });
    expect(screen.queryByText('Alpha')).not.toBeTruthy();
    expect(screen.getByText('Beta')).toBeTruthy();
    fireEvent.change(input, { target: { value: 'zzz' } });
    expect(screen.queryByText('Alpha')).not.toBeTruthy();
    expect(screen.queryByText('Beta')).not.toBeTruthy();
    rerender(<BearerKeysSection {...props} />);
  });

  it('范围筛选：system / user:owner 过滤，选项失效回退 all', () => {
    const props = makeProps({
      bearerKeys: [
        makeKey({ id: 'sys', name: 'SysKey', kind: 'system' }),
        makeKey({ id: 'usr', name: 'UsrKey', kind: 'user', owner: 'alice' }),
      ],
      users: [{ username: 'alice', isAdmin: false }],
    });
    const { rerender } = render(<BearerKeysSection {...props} />);
    chooseComboboxOption('settings.bearerKeyScopeFilter', 'System-level');
    expect(screen.getByText('SysKey')).toBeTruthy();
    expect(screen.queryByText('UsrKey')).not.toBeTruthy();

    chooseComboboxOption('settings.bearerKeyScopeFilter', 'User-level · alice');
    expect(screen.getByText('UsrKey')).toBeTruthy();
    expect(screen.queryByText('SysKey')).not.toBeTruthy();

    // 键列表变化后 'user:alice' 选项失效 → effect 回退 'all'
    rerender(
      <BearerKeysSection
        {...props}
        bearerKeys={[makeKey({ id: 'sys2', name: 'SysKey2', kind: 'system' })]}
      />,
    );
    expect(screen.getByText('SysKey2')).toBeTruthy();
  });

  it('新增表单：打开与取消', () => {
    const props = makeProps();
    render(<BearerKeysSection {...props} />);
    openAddForm();
    expect(screen.getByPlaceholderText('settings.bearerKeyNamePlaceholder')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    expect(screen.queryByPlaceholderText('settings.bearerKeyNamePlaceholder')).not.toBeTruthy();
  });

  it('创建校验：名称必填', async () => {
    const props = makeProps();
    render(<BearerKeysSection {...props} />);
    openAddForm();
    fireEvent.click(screen.getByRole('button', { name: 'settings.addBearerKeyButton' }));
    await waitFor(() => {
      expect(toastMocks.showToast).toHaveBeenCalledWith('settings.bearerKeyNameRequired', 'error');
    });
    expect(props.createBearerKey).not.toHaveBeenCalled();
  });

  it.each([
    ['settings.bearerKeyAccessGroups', 'settings.selectAtLeastOneGroup'],
    ['settings.bearerKeyAccessServers', 'settings.selectAtLeastOneServer'],
    ['settings.bearerKeyAccessCustom', 'settings.selectAtLeastOneGroupOrServer'],
    ['settings.bearerKeyAccessExclude', 'settings.selectAtLeastOneExcludedGroupOrServer'],
  ])('创建校验：%s 无选择时提示', async (label, toastKey) => {
    const props = makeProps();
    render(<BearerKeysSection {...props} />);
    openAddForm();
    fireEvent.change(screen.getByPlaceholderText('settings.bearerKeyNamePlaceholder'), {
      target: { value: 'My Key' },
    });
    chooseComboboxOption('settings.bearerKeyAccessType', label);
    fireEvent.click(screen.getByRole('button', { name: 'settings.addBearerKeyButton' }));
    await waitFor(() => {
      expect(toastMocks.showToast).toHaveBeenCalledWith(toastKey, 'error');
    });
    expect(props.createBearerKey).not.toHaveBeenCalled();
  });

  it('创建成功（all）：payload 正确、表单关闭并刷新', async () => {
    const props = makeProps();
    render(<BearerKeysSection {...props} />);
    openAddForm();
    fireEvent.change(screen.getByPlaceholderText('settings.bearerKeyNamePlaceholder'), {
      target: { value: 'My Key' },
    });
    fireEvent.click(screen.getAllByRole('switch')[1]);
    fireEvent.click(screen.getByRole('button', { name: 'settings.addBearerKeyButton' }));
    await waitFor(() => {
      expect(props.createBearerKey).toHaveBeenCalledWith({
        name: 'My Key',
        enabled: false,
        accessType: 'all',
        allowedGroups: undefined,
        allowedServers: undefined,
        excludedGroups: undefined,
        excludedServers: undefined,
      });
    });
    await waitFor(() => {
      expect(props.refreshBearerKeys).toHaveBeenCalled();
    });
    expect(screen.queryByPlaceholderText('settings.bearerKeyNamePlaceholder')).not.toBeTruthy();
  });

  it('创建成功（groups）：通过 MultiSelect 选择分组', async () => {
    const props = makeProps();
    render(<BearerKeysSection {...props} />);
    openAddForm();
    fireEvent.change(screen.getByPlaceholderText('settings.bearerKeyNamePlaceholder'), {
      target: { value: 'My Key' },
    });
    chooseComboboxOption('settings.bearerKeyAccessType', 'settings.bearerKeyAccessGroups');
    fireEvent.click(screen.getByText('settings.selectGroups'));
    fireEvent.click(screen.getByText('G1'));
    fireEvent.click(screen.getByRole('button', { name: 'settings.addBearerKeyButton' }));
    await waitFor(() => {
      expect(props.createBearerKey).toHaveBeenCalledWith(
        expect.objectContaining({ accessType: 'groups', allowedGroups: ['g1'] }),
      );
    });
  });

  it('创建成功（custom）：同时选择分组与服务器', async () => {
    const props = makeProps();
    render(<BearerKeysSection {...props} />);
    openAddForm();
    fireEvent.change(screen.getByPlaceholderText('settings.bearerKeyNamePlaceholder'), {
      target: { value: 'My Key' },
    });
    chooseComboboxOption('settings.bearerKeyAccessType', 'settings.bearerKeyAccessCustom');
    fireEvent.click(screen.getAllByText('settings.selectGroups')[0]);
    fireEvent.click(screen.getByText('G1'));
    fireEvent.click(screen.getByText('settings.selectServers'));
    fireEvent.click(screen.getByText('S2'));
    fireEvent.click(screen.getByRole('button', { name: 'settings.addBearerKeyButton' }));
    await waitFor(() => {
      expect(props.createBearerKey).toHaveBeenCalledWith(
        expect.objectContaining({
          accessType: 'custom',
          allowedGroups: ['g1'],
          allowedServers: ['s2'],
        }),
      );
    });
  });

  it('创建成功（exclude）：选择排除服务器', async () => {
    const props = makeProps();
    render(<BearerKeysSection {...props} />);
    openAddForm();
    fireEvent.change(screen.getByPlaceholderText('settings.bearerKeyNamePlaceholder'), {
      target: { value: 'My Key' },
    });
    chooseComboboxOption('settings.bearerKeyAccessType', 'settings.bearerKeyAccessExclude');
    fireEvent.click(screen.getByText('settings.selectServers'));
    fireEvent.click(screen.getByText('S1'));
    fireEvent.click(screen.getByRole('button', { name: 'settings.addBearerKeyButton' }));
    await waitFor(() => {
      expect(props.createBearerKey).toHaveBeenCalledWith(
        expect.objectContaining({
          accessType: 'exclude',
          excludedGroups: undefined,
          excludedServers: ['s1'],
        }),
      );
    });
  });

  it('创建返回 null：提前返回，不刷新', async () => {
    const props = makeProps({ createBearerKey: vi.fn(async () => null) });
    render(<BearerKeysSection {...props} />);
    openAddForm();
    fireEvent.change(screen.getByPlaceholderText('settings.bearerKeyNamePlaceholder'), {
      target: { value: 'My Key' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'settings.addBearerKeyButton' }));
    await waitFor(() => {
      expect(props.createBearerKey).toHaveBeenCalled();
    });
    expect(props.refreshBearerKeys).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText('settings.bearerKeyNamePlaceholder')).toBeTruthy();
  });

  it('accessType 切换清空选择：groups 选择在切走后清空', () => {
    const props = makeProps();
    render(<BearerKeysSection {...props} />);
    openAddForm();
    chooseComboboxOption('settings.bearerKeyAccessType', 'settings.bearerKeyAccessGroups');
    fireEvent.click(screen.getByText('settings.selectGroups'));
    fireEvent.click(screen.getByText('G1'));
    // 切到 servers 再切回 groups：选择被清空，重新显示 placeholder
    chooseComboboxOption('settings.bearerKeyAccessType', 'settings.bearerKeyAccessServers');
    chooseComboboxOption('settings.bearerKeyAccessType', 'settings.bearerKeyAccessGroups');
    expect(screen.getByText('settings.selectGroups')).toBeTruthy();
  });

  it('exclude 对称清空：排除选择在切走后清空', () => {
    const props = makeProps();
    render(<BearerKeysSection {...props} />);
    openAddForm();
    chooseComboboxOption('settings.bearerKeyAccessType', 'settings.bearerKeyAccessExclude');
    fireEvent.click(screen.getByText('settings.selectServers'));
    fireEvent.click(screen.getByText('S1'));
    chooseComboboxOption('settings.bearerKeyAccessType', 'settings.bearerKeyAccessAll');
    chooseComboboxOption('settings.bearerKeyAccessType', 'settings.bearerKeyAccessExclude');
    expect(screen.getByText('settings.selectServers')).toBeTruthy();
  });

  it('行内更新：payload 逗号分隔解析并刷新', async () => {
    const props = makeProps({
      bearerKeys: [makeKey({ accessType: 'custom', allowedGroups: ['g1'], allowedServers: ['s1'] })],
    });
    render(<BearerKeysSection {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
    fireEvent.change(screen.getByDisplayValue('Key 1'), { target: { value: 'Updated' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'common.save' })[1]);
    await waitFor(() => {
      expect(props.updateBearerKey).toHaveBeenCalledWith('k1', {
        name: 'Updated',
        enabled: true,
        accessType: 'custom',
        allowedGroups: ['g1'],
        allowedServers: ['s1'],
        excludedGroups: undefined,
        excludedServers: undefined,
      });
    });
    await waitFor(() => {
      expect(props.refreshBearerKeys).toHaveBeenCalled();
    });
  });

  it('行内更新返回 null：抛错保持编辑器打开，不刷新', async () => {
    const props = makeProps({
      bearerKeys: [makeKey()],
      updateBearerKey: vi.fn(async () => null),
    });
    render(<BearerKeysSection {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
    fireEvent.change(screen.getByDisplayValue('Key 1'), { target: { value: 'Changed' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'common.save' })[1]);
    await waitFor(() => {
      expect(props.updateBearerKey).toHaveBeenCalled();
    });
    expect(props.refreshBearerKeys).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('Changed')).toBeTruthy();
  });

  it('行内删除：确认后删除并刷新', async () => {
    const props = makeProps({ bearerKeys: [makeKey()] });
    render(<BearerKeysSection {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'common.delete' }));
    // 应用内 ConfirmDialog（wry 不支持 window.confirm）
    fireEvent.click(await screen.findByRole('button', { name: 'common.confirm' }));
    await waitFor(() => {
      expect(props.deleteBearerKey).toHaveBeenCalledWith('k1');
    });
    await waitFor(() => {
      expect(props.refreshBearerKeys).toHaveBeenCalled();
    });
  });
});

describe('BearerKeysSection 补充分支', () => {
  it('创建成功（exclude + 排除分组）：excludedGroups 提交', async () => {
    const props = makeProps({
      groupSearchFn: vi.fn(async () => ({ items: availableGroups, total: availableGroups.length })),
    });
    render(<BearerKeysSection {...props} />);
    openAddForm();
    fireEvent.change(screen.getByPlaceholderText('settings.bearerKeyNamePlaceholder'), {
      target: { value: 'My Key' },
    });
    chooseComboboxOption('settings.bearerKeyAccessType', 'settings.bearerKeyAccessExclude');
    fireEvent.click(screen.getByText('settings.selectGroups'));
    // exclude 模式的分组选择器走后端搜索（250ms 防抖）
    fireEvent.click(await screen.findByText('G1', {}, { timeout: 3000 }));
    fireEvent.click(screen.getByRole('button', { name: 'settings.addBearerKeyButton' }));
    await waitFor(() => {
      expect(props.createBearerKey).toHaveBeenCalledWith(
        expect.objectContaining({
          accessType: 'exclude',
          excludedGroups: ['g1'],
        }),
      );
    });
  });

  it('行内更新返回 null：抛错且不刷新', async () => {
    const props = makeProps({
      bearerKeys: [makeKey()],
      updateBearerKey: vi.fn(async () => null),
    });
    render(<BearerKeysSection {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'common.save' })[1]);
    await waitFor(() => {
      expect(props.updateBearerKey).toHaveBeenCalled();
    });
    expect(props.refreshBearerKeys).not.toHaveBeenCalled();
  });
});

describe('BearerKeysSection 补充分支（翻译缺失回退）', () => {
  const emptyKeys = [
    'settings.bearerKeyNameRequired',
    'settings.selectAtLeastOneGroup',
    'settings.selectAtLeastOneServer',
    'settings.selectAtLeastOneGroupOrServer',
    'settings.selectAtLeastOneExcludedGroupOrServer',
    'settings.bearerKeysSectionTitle',
    'settings.enableBearerAuth',
    'settings.enableBearerAuthDescription',
    'settings.bearerKeysSectionDescription',
    'common.search',
    'settings.bearerKeyScopeFilter',
    'settings.addBearerKey',
    'settings.noBearerKeys',
    'settings.bearerKeyName',
    'settings.bearerKeyToken',
    'settings.bearerKeyEnabled',
    'settings.bearerKeyAccessType',
    'common.actions',
    'common.active',
    'common.inactive',
    'settings.bearerKeyAccessAll',
    'settings.bearerKeyAccessGroups',
    'settings.bearerKeyAccessServers',
    'settings.bearerKeyAccessCustom',
    'settings.bearerKeyAccessExclude',
    'settings.bearerKeyAllowedGroups',
    'settings.bearerKeyAllowedServers',
    'settings.selectGroups',
    'settings.selectServers',
    'settings.bearerKeyExcludedGroups',
    'settings.bearerKeyExcludedServers',
    'common.cancel',
    'settings.addBearerKeyButton',
  ];

  it('翻译缺失时渲染回退文案并触发校验回退提示', async () => {
    emptyKeys.forEach((k) => emptyTKeys.add(k));
    const props = makeProps({ bearerKeys: [makeKey({ enabled: false })] });
    const { rerender, container } = render(<BearerKeysSection {...props} />);
    expect(container.textContent.length).toBeGreaterThan(0);
    expect(screen.getByText('Name')).toBeTruthy();
    expect(screen.getByText('Token')).toBeTruthy();
    expect(screen.getByText('Status')).toBeTruthy();
    expect(screen.getByText('Access Scope')).toBeTruthy();
    expect(screen.getByText('Actions')).toBeTruthy();
    expect(screen.getByText('Inactive')).toBeTruthy();
    expect(screen.getByPlaceholderText('Search...')).toBeTruthy();

    // 空列表渲染
    rerender(<BearerKeysSection {...makeProps()} />);

    // 打开新增表单（按钮文案为回退值）
    fireEvent.click(screen.getAllByRole('button', { name: 'Add bearer key' })[0]);
    expect(screen.getByText('Access scope')).toBeTruthy();
    const createBtn = screen.getByRole('button', { name: 'Create Key' });
    const combo = screen.getByRole('combobox', { name: 'Access scope' });
    const pick = (i: number) => {
      fireEvent.click(combo);
      fireEvent.click(screen.getAllByRole('option')[i]);
    };

    // 名称必填回退提示
    fireEvent.click(createBtn);
    await waitFor(() => {
      expect(toastMocks.showToast).toHaveBeenLastCalledWith('Name is required', 'error');
    });
    fireEvent.change(screen.getByPlaceholderText('settings.bearerKeyNamePlaceholder'), {
      target: { value: 'My Key' },
    });

    // 各模式空选择校验回退提示
    const cases: [number, string][] = [
      [1, 'Please select at least one group'],
      [2, 'Please select at least one server'],
      [3, 'Please select at least one group or server'],
      [4, 'Please select at least one group or server to exclude'],
    ];
    for (const [opt, msg] of cases) {
      pick(opt);
      fireEvent.click(screen.getByRole('button', { name: 'Create Key' }));
      await waitFor(() => {
        expect(toastMocks.showToast).toHaveBeenLastCalledWith(msg, 'error');
      });
      expect(props.createBearerKey).not.toHaveBeenCalled();
    }

    // 新增表单禁用状态回退文案
    fireEvent.click(screen.getAllByRole('switch')[1]);
    expect(screen.getByText('Inactive')).toBeTruthy();

    // custom / exclude 模式渲染双选择器回退文案
    pick(3);
    expect(screen.getByText('Allowed groups')).toBeTruthy();
    expect(screen.getByText('Allowed servers')).toBeTruthy();
    pick(4);
    expect(screen.getByText('Excluded groups')).toBeTruthy();
    expect(screen.getByText('Excluded servers')).toBeTruthy();
    expect(screen.getByText('Cancel')).toBeTruthy();
  });

  it('翻译缺失时行内更新失败抛错使用回退文案', async () => {
    emptyTKeys.add('errors.failedToUpdateBearerKey');
    const props = makeProps({
      bearerKeys: [makeKey()],
      updateBearerKey: vi.fn(async () => null),
    });
    render(<BearerKeysSection {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'common.save' })[1]);
    await waitFor(() => {
      expect(props.updateBearerKey).toHaveBeenCalled();
    });
    expect(props.refreshBearerKeys).not.toHaveBeenCalled();
  });
});
