import { apiGet } from '@/utils/fetchInterceptor';
import type { ApiResponse } from '@/types';

/** 单个 admin 工具的文档性描述（admin_tools_docs 输出；只读展示用）。 */
export interface AdminToolDoc {
  name: string;
  description: string;
  write: boolean;
  confirm: 'never' | 'always' | 'on-visibility-change';
  permission: string;
  readOnlyHint: boolean;
  destructive: boolean;
  idempotent: boolean;
  inputSchema: {
    type: 'object';
    properties?: Record<string, Record<string, unknown>>;
    required?: string[];
  };
}

/** admin MCP 端点文档（工具目录 + 生效开关/只读值 + 端点 instructions）。 */
export interface AdminToolsDocs {
  enabled: boolean;
  readOnly: boolean;
  instructions: string;
  tools: AdminToolDoc[];
}

/** 拉取 admin MCP 工具文档（照 getRagTools 形状；走 REST 面 → tauriClient 映射）。 */
export const getAdminToolsDocs = async (): Promise<AdminToolsDocs> => {
  const r: ApiResponse<AdminToolsDocs> = await apiGet('/admin/tools-docs');
  if (!r.success) throw new Error(r.message ?? 'Failed to get admin tools docs');
  return r.data!;
};
