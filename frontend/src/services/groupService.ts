import { Group, GroupPage, ApiResponse } from '@/types';
import { apiPost, apiPatch } from '../utils/fetchInterceptor';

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
/** 上游 PATCH /groups/:id/skills：分组侧技能关联/取消（分组管理权限门）。 */
export const updateGroupSkills = async (
  id: string,
  add: string[],
  remove: string[],
): Promise<void> => {
  const response = await apiPatch(`/groups/${encodeURIComponent(id)}/skills`, { add, remove });
  if (!response?.success) {
    throw new Error(response?.message || 'Failed to update group skills');
  }
};

export const getGroupTools = async (groupName: string): Promise<Record<string, unknown>[]> => {
  const { invokeMapped } = await import('../utils/tauriClient');
  // invokeMapped wraps raw command output as {success, data} — unwrap here so
  // callers receive the plain tool array (mirrors the apiGet pattern).
  const response = await invokeMapped<{ success: boolean; data?: Record<string, unknown>[]; message?: string }>(
    'group_tools',
    { groupName },
  );
  if (response && typeof response === 'object' && 'success' in response) {
    if (!response.success) throw new Error(response.message || 'Failed to get group tools');
    return response.data ?? [];
  }
  return (response as unknown as Record<string, unknown>[]) ?? [];
};
