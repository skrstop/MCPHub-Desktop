// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiMocks = vi.hoisted(() => ({
  apiPost: vi.fn(),
}));
vi.mock('../utils/fetchInterceptor', () => ({
  apiGet: vi.fn(),
  apiPost: (...a: unknown[]) => apiMocks.apiPost(...a),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
}));

import { callTool } from './toolService';

describe('toolService.callTool (T20.7, origin #1999)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('isError:true 的工具级失败 → success:false', async () => {
    apiMocks.apiPost.mockResolvedValue({
      success: true,
      isError: true,
      content: [{ type: 'text', text: 'boom' }],
    });
    const got = await callTool({ toolName: 't', serverName: 's' }, 's');
    expect(got.success).toBe(false);
    expect(got.content).toEqual([{ type: 'text', text: 'boom' }]);
  });

  it('正常结果 → success:true', async () => {
    apiMocks.apiPost.mockResolvedValue({
      success: true,
      content: [{ type: 'text', text: 'ok' }],
    });
    const got = await callTool({ toolName: 't', serverName: 's' }, 's');
    expect(got.success).toBe(true);
  });

  it('content 为空且 structuredContent 存在 → 兜底为 JSON 文本块', async () => {
    apiMocks.apiPost.mockResolvedValue({
      success: true,
      content: [],
      structuredContent: { result: 42 },
    });
    const got = await callTool({ toolName: 't', serverName: 's' }, 's');
    expect(got.success).toBe(true);
    expect(got.content).toEqual([{ type: 'text', text: '{"result":42}' }]);
  });

  it('content 非空时不做 structured 兜底', async () => {
    apiMocks.apiPost.mockResolvedValue({
      success: true,
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: { result: 42 },
    });
    const got = await callTool({ toolName: 't', serverName: 's' }, 's');
    expect(got.content).toEqual([{ type: 'text', text: 'ok' }]);
  });
});
