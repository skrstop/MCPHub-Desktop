// @vitest-environment jsdom
// #12：分组表单三页签（基本/服务器/技能）UI 测试。
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import React from 'react';

afterEach(cleanup);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, f?: string) => f ?? k }),
}));

vi.mock('@/contexts/GroupContext', () => ({
  useGroupContext: () => ({ groups: [], addGroup: vi.fn() }),
}));
vi.mock('@/hooks/useGroupData', () => ({
  useGroupData: () => ({ createGroup: vi.fn().mockResolvedValue(true) }),
}));
const STABLE_SERVERS: never[] = [];
vi.mock('@/hooks/useServerData', () => ({
  useServerData: () => ({ allServers: STABLE_SERVERS }),
}));
vi.mock('@/contexts/ServerContext', () => ({
  useServerContext: () => ({ allServers: [], servers: [], refresh: vi.fn() }),
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ auth: { user: { isAdmin: true }, skipAuth: true } }),
}));
vi.mock('@/hooks/useCostData', () => ({
  useCostData: () => ({ serverCosts: [] }),
}));

vi.mock('./ServerToolConfig', () => ({
  ServerToolConfig: () => <div data-testid="server-tool-config">groups.configureCapabilities</div>,
}));

vi.mock('@/hooks/useSettingsData', () => ({
  useSettingsData: () => ({ installConfig: {}, nameSeparator: '-', routingConfig: {} }),
}));
vi.mock('@/utils/fetchInterceptor', () => ({
  apiGet: vi.fn().mockResolvedValue({ success: true, data: [] }),
  apiPost: vi.fn().mockResolvedValue({ success: true, data: [] }),
  apiPut: vi.fn().mockResolvedValue({ success: true }),
  apiDelete: vi.fn().mockResolvedValue({ success: true }),
}));

import AddGroupForm from './AddGroupForm';

describe('AddGroupForm 分段页签（#12）', () => {
  it('默认显示基本页签（名称输入），服务器/技能内容隐藏', () => {
    render(<AddGroupForm onAdd={() => {}} onCancel={() => {}} />);
    expect(screen.getByLabelText(/groups.name/)).toBeTruthy();
    // 服务器页签的 ServerToolConfig 未渲染
    expect(screen.queryByText('groups.configureCapabilities')).toBeNull();
  });

  it('切换到服务器页签显示能力配置，切到技能页签显示投递模式', async () => {
    render(<AddGroupForm onAdd={() => {}} onCancel={() => {}} />);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.length).toBe(3);
    fireEvent.click(tabs[1]); // servers
    await waitFor(() => expect(screen.getAllByText('groups.configureCapabilities').length).toBeGreaterThan(0));
    expect(screen.queryByLabelText(/groups.name/)).toBeNull();

    fireEvent.click(tabs[2]); // skills
    await waitFor(() => expect(screen.getByLabelText(/groups.skillsDelivery/)).toBeTruthy());
    expect(screen.queryByText('groups.configureCapabilities')).toBeNull();
  });
});
