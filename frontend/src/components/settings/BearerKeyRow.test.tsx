// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import '@/test/settingsTestSetup';
import { toastMocks, emptyTKeys } from '@/test/settingsTestSetup';
import BearerKeyRow from './BearerKeyRow';

import type { BearerKey } from '@/types';

// 通过 navigator.clipboard 控制 copyText 成功/失败（避免模块 mock 的提升顺序问题）
const writeTextMock = vi.fn(async () => {});
Object.defineProperty(navigator, 'clipboard', {
  value: { writeText: writeTextMock },
  configurable: true,
});
Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });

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

const groupSearchFn = vi.fn(async () => ({ items: [], total: 0 }));
const onSave = vi.fn(async () => {});
const onDelete = vi.fn(async () => {});

const availableServers = [
  { value: 's1', label: 'S1' },
  { value: 's2', label: 'S2' },
];
const availableGroups = [
  { value: 'g1', label: 'G1' },
  { value: 'g2', label: 'G2' },
];

const renderRow = (keyData: BearerKey = makeKey(), isAdmin = true) =>
  render(
    <table>
      <tbody>
        <BearerKeyRow
          keyData={keyData}
          loading={false}
          availableServers={availableServers}
          availableGroups={availableGroups}
          groupSearchFn={groupSearchFn}
          isAdmin={isAdmin}
          onSave={onSave}
          onDelete={onDelete}
        />
      </tbody>
    </table>,
  );

const openEditor = () => {
  fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
};

const chooseAccessType = async (label: string) => {
  fireEvent.click(screen.getByRole('combobox', { name: 'settings.bearerKeyAccessType' }));
  fireEvent.click(screen.getByRole('option', { name: label }));
};

afterEach(cleanup);

beforeEach(() => {
  writeTextMock.mockClear();
  onSave.mockClear();
  onDelete.mockClear();
  groupSearchFn.mockClear();
});

describe('BearerKeyRow', () => {
  it('非编辑态：渲染名称/截断 token/状态/访问范围', () => {
    renderRow(makeKey({ accessType: 'all' }));
    expect(screen.getByText('Key 1')).toBeTruthy();
    expect(screen.getByText('tok-1234...abcd')).toBeTruthy();
    expect(screen.getByText('common.active')).toBeTruthy();
    expect(screen.getByText('settings.bearerKeyAccessAll')).toBeTruthy();
  });

  it('短 token 原样显示', () => {
    renderRow(makeKey({ token: 'short' }));
    expect(screen.getByText('short')).toBeTruthy();
  });

  it.each([
    [
      'user 键带 owner',
      makeKey({ kind: 'user', owner: 'alice', accessType: 'all' }),
      'settings.bearerKeyAccessUserVisibility · alice',
    ],
    [
      'user 键无 owner',
      makeKey({ kind: 'user', accessType: 'all' }),
      'settings.bearerKeyAccessUserVisibility',
    ],
    [
      'groups',
      makeKey({ accessType: 'groups', allowedGroups: ['g1', 'g2'] }),
      'settings.bearerKeyAccessGroups: g1,g2',
    ],
    [
      'servers',
      makeKey({ accessType: 'servers', allowedServers: ['s1'] }),
      'settings.bearerKeyAccessServers: s1',
    ],
    [
      'custom 两者',
      makeKey({ accessType: 'custom', allowedGroups: ['g1'], allowedServers: ['s1'] }),
      'settings.bearerKeyAccessCustom: settings.bearerKeyAccessGroups: g1; settings.bearerKeyAccessServers: s1',
    ],
    [
      'custom 仅 servers',
      makeKey({ accessType: 'custom', allowedServers: ['s1'] }),
      'settings.bearerKeyAccessCustom: settings.bearerKeyAccessServers: s1',
    ],
    [
      'exclude 两者',
      makeKey({ accessType: 'exclude', excludedGroups: ['g1'], excludedServers: ['s1'] }),
      'settings.bearerKeyAccessExclude: settings.bearerKeyExcludedGroups: g1; settings.bearerKeyExcludedServers: s1',
    ],
    [
      'exclude 仅 servers',
      makeKey({ accessType: 'exclude', excludedServers: ['s2'] }),
      'settings.bearerKeyAccessExclude: settings.bearerKeyExcludedServers: s2',
    ],
  ])('访问范围展示：%s', (_name, key, expected) => {
    renderRow(key);
    expect(screen.getByText(expected)).toBeTruthy();
  });

  it('未知 accessType 显示空字符串', () => {
    renderRow(makeKey({ accessType: undefined as unknown as BearerKey['accessType'] }));
    expect(screen.getByText('Key 1')).toBeTruthy();
  });

  it('禁用键显示 inactive 状态', () => {
    renderRow(makeKey({ enabled: false }));
    expect(screen.getByText('common.inactive')).toBeTruthy();
  });

  it('复制按钮成功/失败分别提示', async () => {
    renderRow();
    fireEvent.click(screen.getByRole('button', { name: 'common.copy' }));
    await waitFor(() => {
      expect(toastMocks.showToast).toHaveBeenCalledWith('common.copySuccess', 'success');
    });
    writeTextMock.mockRejectedValueOnce(new Error('denied'));
    fireEvent.click(screen.getByRole('button', { name: 'common.copy' }));
    await waitFor(() => {
      expect(toastMocks.showToast).toHaveBeenCalledWith('common.copyFailed', 'error');
    });
  });

  it('编辑态：打开/关闭编辑器，取消后重置为 keyData 值', () => {
    renderRow();
    openEditor();
    expect(screen.getByDisplayValue('Key 1')).toBeTruthy();
    const nameInput = screen.getByDisplayValue('Key 1') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'Renamed' } });
    expect(screen.getByDisplayValue('Renamed')).toBeTruthy();
    // 关闭编辑器（isEditing=false 触发 effect 重置）；表单内取消按钮是第二个
    fireEvent.click(screen.getAllByRole('button', { name: 'common.cancel' })[1]);
    expect(screen.queryByDisplayValue('Renamed')).not.toBeTruthy();
    // 再次打开：名称回到 keyData.name
    openEditor();
    expect(screen.getByDisplayValue('Key 1')).toBeTruthy();
  });

  it('编辑态保存：提交 payload 并关闭编辑器', async () => {
    renderRow(makeKey({ accessType: 'custom', allowedGroups: ['g1'], allowedServers: ['s1'] }));
    openEditor();
    fireEvent.change(screen.getByDisplayValue('Key 1'), { target: { value: 'New Name' } });
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith('k1', {
        name: 'New Name',
        enabled: false,
        accessType: 'custom',
        allowedGroups: 'g1',
        allowedServers: 's1',
        excludedGroups: '',
        excludedServers: '',
      });
    });
    await waitFor(() => {
      expect(screen.queryByDisplayValue('New Name')).not.toBeTruthy();
    });
  });

  it('保存失败（onSave reject）：编辑器保持打开', async () => {
    onSave.mockRejectedValueOnce(new Error('boom'));
    renderRow();
    openEditor();
    fireEvent.change(screen.getByDisplayValue('Key 1'), { target: { value: 'X' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(onSave).toHaveBeenCalled();
    });
    expect(screen.getByDisplayValue('X')).toBeTruthy();
  });

  it.each([
    ['groups', 'settings.bearerKeyAccessGroups', 'settings.selectAtLeastOneGroup'],
    ['servers', 'settings.bearerKeyAccessServers', 'settings.selectAtLeastOneServer'],
    ['custom', 'settings.bearerKeyAccessCustom', 'settings.selectAtLeastOneGroupOrServer'],
    [
      'exclude',
      'settings.bearerKeyAccessExclude',
      'settings.selectAtLeastOneExcludedGroupOrServer',
    ],
  ])('系统键校验：%s 无选择时提示且不保存', async (_mode, label, toastKey) => {
    renderRow();
    openEditor();
    await chooseAccessType(label);
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(toastMocks.showToast).toHaveBeenCalledWith(toastKey, 'error');
    });
    expect(onSave).not.toHaveBeenCalled();
  });

  it('非系统键跳过校验：groups 为空也可保存', async () => {
    renderRow(makeKey({ kind: 'user', owner: 'alice', accessType: 'groups' }));
    openEditor();
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(onSave).toHaveBeenCalled();
    });
    expect(toastMocks.showToast).not.toHaveBeenCalled();
  });

  it('isAdmin=false：编辑态不渲染访问范围选择器', () => {
    renderRow(makeKey(), false);
    openEditor();
    expect(
      screen.queryByRole('combobox', { name: 'settings.bearerKeyAccessType' }),
    ).not.toBeTruthy();
  });

  it('删除：确认后调用 onDelete', async () => {
    renderRow();
    fireEvent.click(screen.getByRole('button', { name: 'common.delete' }));
    // 应用内 ConfirmDialog（wry 不支持 window.confirm）
    fireEvent.click(await screen.findByRole('button', { name: 'common.confirm' }));
    await waitFor(() => {
      expect(onDelete).toHaveBeenCalledWith('k1');
    });
  });

  it('删除：取消确认则不调用 onDelete', async () => {
    renderRow();
    fireEvent.click(screen.getByRole('button', { name: 'common.delete' }));
    await screen.findByRole('button', { name: 'common.confirm' });
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    expect(onDelete).not.toHaveBeenCalled();
  });
});

describe('BearerKeyRow 补充分支（翻译缺失回退）', () => {
  const emptyKeys = [
    'settings.selectAtLeastOneGroup',
    'settings.selectAtLeastOneServer',
    'settings.selectAtLeastOneGroupOrServer',
    'settings.selectAtLeastOneExcludedGroupOrServer',
    'settings.deleteBearerKeyConfirm',
    'settings.bearerKeyAccessUserVisibility',
    'settings.bearerKeyAccessAll',
    'settings.bearerKeyAccessGroups',
    'settings.bearerKeyAccessServers',
    'settings.bearerKeyAccessCustom',
    'settings.bearerKeyAccessExclude',
    'settings.bearerKeyExcludedGroups',
    'settings.bearerKeyExcludedServers',
    'settings.bearerKeyName',
    'settings.bearerKeyToken',
    'settings.bearerKeyEnabled',
    'settings.bearerKeyAccessType',
    'settings.bearerKeyAllowedGroups',
    'settings.bearerKeyAllowedServers',
    'settings.selectGroups',
    'settings.selectServers',
    'common.active',
    'common.inactive',
    'common.cancel',
    'common.saving',
    'common.save',
    'common.copySuccess',
    'common.copyFailed',
    'common.copy',
    'common.delete',
  ];

  it('翻译缺失时渲染回退文案（列表 + 各访问范围 + 编辑器各模式）', async () => {
    emptyKeys.forEach((k) => emptyTKeys.add(k));
    renderRow(makeKey({ kind: 'user', owner: 'alice', accessType: 'all' }));
    renderRow(makeKey({ id: 'k0', name: 'K0', accessType: 'all' }));
    renderRow(makeKey({ id: 'k2', name: 'K2', accessType: 'groups', allowedGroups: ['g1'] }));
    renderRow(makeKey({ id: 'k3', name: 'K3', accessType: 'servers', allowedServers: ['s1'] }));
    renderRow(makeKey({ id: 'k4', name: 'K4', accessType: 'custom', allowedGroups: ['g1'] }));
    renderRow(makeKey({ id: 'k5', name: 'K5', accessType: 'custom', allowedServers: ['s1'] }));
    renderRow(makeKey({ id: 'k6', name: 'K6', accessType: 'exclude', excludedGroups: ['g1'] }));
    renderRow(makeKey({ id: 'k7', name: 'K7', accessType: 'exclude', excludedServers: ['s1'] }));
    renderRow(makeKey({ id: 'k8', name: 'K8', enabled: false, token: 'short', kind: undefined as never, accessType: undefined as never }));
    expect(screen.getByText('User visibility · alice')).toBeTruthy();
    expect(screen.getByText('All Resources')).toBeTruthy();
    expect(screen.getByText('Groups: g1')).toBeTruthy();
    expect(screen.getByText('All except: Excluded groups: g1')).toBeTruthy();
    expect(screen.getByText('Inactive')).toBeTruthy();

    // 编辑器：groups 模式打开后切换到 custom / exclude / servers / all
    fireEvent.click(screen.getAllByRole('button', { name: 'common.edit' })[2]);
    expect(screen.getByText('Name')).toBeTruthy();
    expect(screen.getByText('Token')).toBeTruthy();
    expect(screen.getByText('Status')).toBeTruthy();
    expect(screen.getByText('Access scope')).toBeTruthy();
    expect(screen.getByText('Allowed groups')).toBeTruthy();
    const combobox = screen.getByRole('combobox', { name: 'Access scope' });
    const pickOption = (index: number) => {
      fireEvent.click(combobox);
      fireEvent.click(screen.getAllByRole('option')[index]);
    };
    pickOption(3); // custom
    expect(screen.getByText('Allowed servers')).toBeTruthy();
    pickOption(4); // exclude
    expect(screen.getByText('Excluded groups')).toBeTruthy();
    expect(screen.getByText('Excluded servers')).toBeTruthy();
    pickOption(2); // servers
    expect(screen.getAllByText('Allowed servers').length).toBeGreaterThan(0);
    pickOption(0); // all
    expect(screen.getByText('Cancel')).toBeTruthy();
    expect(screen.getByText('Save')).toBeTruthy();
  });

  it('翻译缺失时保存中/复制/删除均使用回退文案', async () => {
    let resolveSave: () => void = () => {};
    onSave.mockImplementation(() => new Promise<void>((res) => (resolveSave = res)));
    const { rerender } = renderRow();
    openEditor();
    emptyKeys.forEach((k) => emptyTKeys.add(k));
    rerender(
      <table><tbody><BearerKeyRow
        keyData={makeKey()}
        loading={false}
        availableServers={availableServers}
        availableGroups={availableGroups}
        groupSearchFn={groupSearchFn}
        isAdmin={true}
        onSave={onSave}
        onDelete={onDelete}
      /></tbody></table>,
    );
    // 校验 toast 回退文案（groups/servers/custom/exclude 空选择）
    const validationCases: [number, string][] = [
      [1, 'Please select at least one group'],
      [2, 'Please select at least one server'],
      [3, 'Please select at least one group or server'],
      [4, 'Please select at least one group or server to exclude'],
    ];
    const combo = screen.getByRole('combobox', { name: 'Access scope' });
    for (const [optIdx, fallbackMsg] of validationCases) {
      fireEvent.click(combo);
      fireEvent.click(screen.getAllByRole('option')[optIdx]);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => {
        expect(toastMocks.showToast).toHaveBeenLastCalledWith(fallbackMsg, 'error');
      });
      expect(onSave).not.toHaveBeenCalled();
    }
    // 编辑器内禁用状态回退文案
    fireEvent.click(screen.getByRole('switch'));
    expect(screen.getByText('Inactive')).toBeTruthy();
    fireEvent.click(screen.getByRole('switch'));
    // 保存中回退文案（切回 all 避免空选择校验拦截）
    fireEvent.click(combo);
    fireEvent.click(screen.getAllByRole('option')[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saving...')).toBeTruthy();
    resolveSave();
    await waitFor(() => {
      expect(screen.queryByText('Saving...')).not.toBeTruthy();
    });
    // 复制成功/失败回退文案
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => {
      expect(toastMocks.showToast).toHaveBeenCalledWith('Copied to clipboard', 'success');
    });
    writeTextMock.mockRejectedValueOnce(new Error('denied'));
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => {
      expect(toastMocks.showToast).toHaveBeenCalledWith('Copy failed', 'error');
    });
    // 删除确认（应用内 ConfirmDialog）
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    // 翻译缺失时 i18next 回退为键名
    const confirmBtn = await screen.findByRole('button', { name: 'common.confirm' });
    fireEvent.click(confirmBtn.parentElement!.querySelector('button.hub-btn') ?? confirmBtn);
    expect(onDelete).not.toHaveBeenCalled();
    onSave.mockImplementation(async () => {});
  });
});

describe('BearerKeyRow #1704 name validation', () => {
  it('shows the required hint and disables save for a blank name', () => {
    renderRow(makeKey());
    openEditor();
    const nameInput = screen.getByDisplayValue('Key 1') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: '   ' } });
    expect(screen.getByText('settings.bearerKeyNameRequired')).toBeTruthy();
    const saveBtn = screen.getAllByRole('button', { name: 'common.save' })[0] as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
  });

  it('shows the invalid hint for control characters or >64 chars', () => {
    renderRow(makeKey());
    openEditor();
    const nameInput = screen.getByDisplayValue('Key 1') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'a\u0007b' } });
    expect(screen.getByText('settings.bearerKeyNameInvalid')).toBeTruthy();
    fireEvent.change(nameInput, { target: { value: 'x'.repeat(65) } });
    expect(screen.getByText('settings.bearerKeyNameInvalid')).toBeTruthy();
    // 合法名字无红字且保存可用
    fireEvent.change(nameInput, { target: { value: 'ok-name' } });
    expect(screen.queryByText('settings.bearerKeyNameInvalid')).toBeNull();
    const saveBtn = screen.getAllByRole('button', { name: 'common.save' })[0] as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(false);
  });
});
