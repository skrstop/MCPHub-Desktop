import { Group, GroupPage, ApiResponse } from '@/types';
import { apiPost } from '../utils/fetchInterceptor';

/**
 * Paginated group search (SQL-level LIKE + LIMIT/OFFSET), backing the
 * ServerForm group dropdown. `page` is 0-based.
 */
export const searchGroups = async (
  searchKey: string,
  page: number,
  pageSize: number,
): Promise<GroupPage> => {
  const response: ApiResponse<GroupPage> = await apiPost('/groups/search', {
    searchKey,
    page,
    pageSize,
  });
  if (!response.success) throw new Error(response.message || 'Failed to search groups');
  return response.data ?? { items: [] as Group[], total: 0, page, pageSize };
};

/**
 * 分组「查看工具」：拉取该分组经 MCP 桥接面暴露的完整工具目录
 * （成员工具 + allow-list 过滤 + #1587 技能工具），与 /mcp/{group} 同语义。
 */
export const getGroupTools = async (groupName: string): Promise<Record<string, unknown>[]> => {
  const { invokeMapped } = await import('../utils/tauriClient');
  return invokeMapped<Record<string, unknown>[]>('group_tools', { groupName });
};
