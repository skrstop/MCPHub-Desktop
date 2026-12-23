// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';

const h = vi.hoisted(() => ({
  getToolTags: vi.fn(),
  updateToolTags: vi.fn(),
}));
vi.mock('@/services/toolService', () => ({
  getToolTags: (...a: unknown[]) => h.getToolTags(...a),
  updateToolTags: (...a: unknown[]) => h.updateToolTags(...a),
  callTool: vi.fn(),
  updateToolDescription: vi.fn(),
  resetToolDescription: vi.fn(),
  updateToolHiddenParams: vi.fn(),
  updateToolResultCompression: vi.fn(),
}));
vi.mock('@/contexts/ServerContext', () => ({
  useServerContext: () => ({
    allServers: [
      { name: 'demo', config: { tags: ['sql'] } },
    ],
  }),
}));
vi.mock('@/hooks/useSettingsData', () => ({
  useSettingsData: () => ({ nameSeparator: ' ', smartRoutingConfig: { enabled: false } }),
}));
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string, f?: Record<string, unknown>) =>
      f ? `${k}:${Object.values(f).join(',')}` : k,
  }),
}));

import ToolCard from './ToolCard';
import type { Tool } from '@/types';

const tool = {
  name: 'demo query',
  description: 'desc',
  inputSchema: { type: 'object', properties: {} },
  enabled: true,
} as unknown as Tool;

beforeEach(() => {
  vi.clearAllMocks();
  h.getToolTags.mockResolvedValue(['perf']);
  h.updateToolTags.mockResolvedValue({ success: true, tags: ['perf'] });
});
afterEach(cleanup);

const renderCard = () => render(<ToolCard server="demo" tool={tool} />);

describe('ToolCard (#1720 L2 tool tags)', () => {
  it('loads and saves tool tags', async () => {
    renderCard();
    await waitFor(() => expect(h.getToolTags).toHaveBeenCalledWith('demo', 'demo query'));
    // 服务器标签 chip（只读，带 inheritedFromServer 角标）+ 工具标签 chip
    await waitFor(() => expect(screen.getByText('perf')).toBeTruthy());
    expect(screen.getByText('sql')).toBeTruthy();
    expect(screen.getByText('tool.inheritedFromServer')).toBeTruthy();
    // 删除工具标签 → 变更即保存（B13 验收 #4：不再需要显式保存按钮）
    fireEvent.click(screen.getByLabelText('server.removeTag:perf'));
    await waitFor(() => expect(h.updateToolTags).toHaveBeenCalledWith('demo', 'demo query', []));
  });

  it('rolls back tags on save failure', async () => {
    h.updateToolTags.mockResolvedValue({ success: false, error: 'boom' });
    renderCard();
    await waitFor(() => expect(screen.getByText('perf')).toBeTruthy());
    fireEvent.click(screen.getByLabelText('server.removeTag:perf'));
    await waitFor(() => expect(h.updateToolTags).toHaveBeenCalled());
    // 回滚：chip 恢复旧值
    await waitFor(() => expect(screen.getByText('perf')).toBeTruthy());
  });

  it('server tags render read-only with server mark (no delete button)', async () => {
    renderCard();
    await waitFor(() => expect(screen.getByText('sql')).toBeTruthy());
    expect(screen.queryByLabelText('server.removeTag:sql')).toBeNull();
  });
});
