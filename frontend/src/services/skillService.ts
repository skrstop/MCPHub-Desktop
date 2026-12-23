import {
  Skill,
  SkillAgent,
  ScannedSkill,
  SkillSearchResult,
  ExportResultItem,
  SkillPage,
  ApiResponse,
} from '@/types';
import { apiGet, apiPost, apiPut, apiDelete } from '../utils/fetchInterceptor';

/**
 * Get the configured AI agents and their skills install paths.
 */
export const listSkillAgents = async (): Promise<SkillAgent[]> => {
  const response: ApiResponse<SkillAgent[]> = await apiGet('/skills/agents');
  if (!response.success) {
    throw new Error(response.message || 'Failed to fetch skill agents');
  }
  return response.data || [];
};

/**
 * Persist the full list of agents (add/edit/delete).
 */
export const saveSkillAgents = async (agents: SkillAgent[]): Promise<void> => {
  const response: ApiResponse = await apiPut('/skills/agents', agents);
  if (!response.success) {
    throw new Error(response.message || 'Failed to save skill agents');
  }
};

/** Alias used by the settings card's per-section save helper. */
export const updateSkillsAgents = saveSkillAgents;

/** Create a new custom (user-added) agent. Refuses built-in names. */
export const createSkillAgent = async (
  name: string,
  skillsPath: string,
): Promise<SkillAgent> => {
  const response: ApiResponse<SkillAgent> = await apiPost('/skills/agents/create', { name, skillsPath });
  if (!response.success) {
    throw new Error(response.message || 'Failed to create agent');
  }
  return response.data!;
};

/** Delete a custom agent by id. Refuses to delete built-in agents. */
export const deleteSkillAgent = async (id: string): Promise<void> => {
  const response: ApiResponse = await apiPost('/skills/agents/delete', { id });
  if (!response.success) {
    throw new Error(response.message || 'Failed to delete agent');
  }
};

/**
 * Scan all configured agent skills paths for importable skills.
 * Symlinks/shortcuts are skipped server-side.
 */
export const scanSkillsForImport = async (): Promise<ScannedSkill[]> => {
  const response: ApiResponse<ScannedSkill[]> = await apiGet('/skills/scan');
  if (!response.success) {
    throw new Error(response.message || 'Failed to scan skills');
  }
  return response.data || [];
};

/**
 * List all skills in the app's managed library.
 */
export const listSkills = async (): Promise<Skill[]> => {
  const response: ApiResponse<Skill[]> = await apiGet('/skills');
  if (!response.success) {
    throw new Error(response.message || 'Failed to fetch skills');
  }
  return response.data || [];
};

/**
 * Get a single skill (with its exports) by id.
 */
export const getSkill = async (id: string): Promise<Skill> => {
  const response: ApiResponse<Skill> = await apiGet(`/skills/${encodeURIComponent(id)}`);
  if (!response.success) {
    throw new Error(response.message || 'Failed to fetch skill');
  }
  return response.data!;
};

/** 上游 SkillPublicationUpdate：可见性/共享 + 发布范围（enabled/global/groupIds）。
 *  enabled/global 缺省 = 保持现有值（后端 Option 语义）。 */
export interface SkillPublicationUpdate {
  enabled?: boolean;
  global?: boolean;
  groupIds: string[];
  visibility: 'private' | 'group' | 'public';
  sharedWithUsers: string[];
  sharedWithUserGroups: string[];
}

/**
 * P6 (origin #1608): update a skill's visibility, shares and publication scope.
 * Owner or admin only (enforced server-side).
 */
export const updateSkillSharing = async (
  id: string,
  payload: SkillPublicationUpdate,
): Promise<Skill> => {
  const response: ApiResponse<Skill> = await apiPut(
    `/skills/${encodeURIComponent(id)}/sharing`,
    payload,
  );
  if (!response.success) {
    throw new Error(response.message || 'Failed to update skill sharing');
  }
  return response.data!;
};

/** 上游 GET /skills/:id/share-candidates：可共享候选（用户 + 用户组）。
 *  响应兼容三种包装：裸数组 / web {data,userGroups} / tauri {data:{data,userGroups}}。 */
export const getSkillShareCandidates = async (
  id: string,
): Promise<{ users: string[]; userGroups: string[] }> => {
  const response = await apiGet<unknown>(
    `/skills/${encodeURIComponent(id)}/share-candidates`,
  );
  const payload = (response as { data?: unknown })?.data ?? response;
  const users = Array.isArray(payload)
    ? payload
    : Array.isArray((payload as { data?: unknown })?.data)
      ? ((payload as { data: string[] }).data)
      : [];
  const userGroups = Array.isArray((payload as { userGroups?: unknown })?.userGroups)
    ? (payload as { userGroups: string[] }).userGroups
    : Array.isArray((response as { userGroups?: unknown })?.userGroups)
      ? (response as { userGroups: string[] }).userGroups
      : [];
  return { users, userGroups };
};

/** 技能文件清单（仅路径名，不读内容）。 */
export const getSkillFiles = async (id: string): Promise<string[]> => {
  const response: ApiResponse<string[]> = await apiGet(
    `/skills/${encodeURIComponent(id)}/files`,
  );
  if (!response.success) {
    throw new Error(response.message || 'Failed to fetch skill files');
  }
  return response.data || [];
};

// ── B13/T14.3 技能历史修订 ──────────────────────────────────────────────────

/** 一条修订（revision.json 字段 + current 标记）。 */
export interface SkillRevisionEntry {
  revision: number;
  version: string;
  createdAt: string;
  fileCount: number;
  size: number;
  restoredFrom?: number | null;
  current: boolean;
}

/** 修订列表（新→旧）。 */
export const listSkillRevisions = async (id: string): Promise<SkillRevisionEntry[]> => {
  const response: ApiResponse<SkillRevisionEntry[]> = await apiGet(
    `/skills/${encodeURIComponent(id)}/revisions`,
  );
  if (!response.success) {
    throw new Error(response.message || 'Failed to fetch skill revisions');
  }
  return response.data || [];
};

/** 修订库内某文件的文本内容（预览用；二进制拒绝）。 */
export const readSkillRevisionFile = async (
  id: string,
  revision: number,
  path: string,
): Promise<string> => {
  const response: ApiResponse<string> = await apiGet(
    `/skills/${encodeURIComponent(id)}/revisions/${revision}/files?path=${encodeURIComponent(path)}`,
  );
  if (!response.success) {
    throw new Error(response.message || 'Failed to read revision file');
  }
  return response.data ?? '';
};

/** 「设为主版本」：当前内容入史 + 所选历史上台。返回 [新归档号, 来源号]。 */
export const restoreSkillRevision = async (
  id: string,
  revision: number,
): Promise<[number, number]> => {
  const response: ApiResponse<[number, number]> = await apiPost(
    `/skills/${encodeURIComponent(id)}/revisions/${revision}/restore`,
  );
  if (!response.success) {
    throw new Error(response.message || 'Failed to restore revision');
  }
  return response.data ?? [0, revision];
};

/** 删除单条历史修订。 */
export const deleteSkillRevision = async (id: string, revision: number): Promise<void> => {
  const response: ApiResponse<void> = await apiDelete(
    `/skills/${encodeURIComponent(id)}/revisions/${revision}`,
  );
  if (!response.success) {
    throw new Error(response.message || 'Failed to delete revision');
  }
};

/** 逐文件指纹（比对数据源）：side="revision" 读修订快照，side="live" 读当前版本。 */
export const listSkillFileDigests = async (
  id: string,
  side: 'revision' | 'live',
  revision?: number,
): Promise<Array<{ path: string; digest: string }>> => {
  const q = new URLSearchParams({ side });
  if (revision !== undefined) q.set('revision', String(revision));
  const response: ApiResponse<Array<[string, string]>> = await apiGet(
    `/skills/${encodeURIComponent(id)}/file-digests?${q.toString()}`,
  );
  if (!response.success) {
    throw new Error(response.message || 'Failed to fetch skill file digests');
  }
  return (response.data || []).map(([path, digest]) => ({ path, digest }));
};

/** 打开一条历史修订的快照文件夹（OS 文件管理器）。 */
export const openSkillRevisionDir = async (id: string, revision: number): Promise<void> => {
  const response: ApiResponse = await apiPost(
    `/skills/${encodeURIComponent(id)}/revisions/${revision}/open-dir`,
  );
  if (!response.success) {
    throw new Error(response.message || 'Failed to open revision folder');
  }
};

/**
 * Import selected skills into the app library. Agent-grouped items set `agentId`
 * (source = <agent.skillsPath>/<dirName>, a source-agent record is written);
 * manual items set `path` (source = that folder, no source-agent record).
 */
export interface ImportResultItemInfo {
  dir_name?: string;
  dirName?: string;
  success: boolean;
  message?: string | null;
  /** B13/T14.3：同名冲突标记（ask 模式返回）——前端弹三选后带 mode 重提。 */
  conflict?: boolean;
}

export const importSkills = async (
  items: Array<{
    agentId: string;
    dirName: string;
    path?: string;
    replaceExisting?: boolean;
    /** B13/T14.3：ask（默认）| overwrite（旧内容入史后覆盖）| add（派生名共存）。 */
    importMode?: 'ask' | 'overwrite' | 'add';
  }>,
): Promise<{ successCount: number; failureCount: number; results: ImportResultItemInfo[] }> => {
  const response: ApiResponse<{ successCount: number; failureCount: number; results: ImportResultItemInfo[] }> =
    await apiPost('/skills/import', { items });
  if (!response.success) {
    throw new Error(response.message || 'Failed to import skills');
  }
  return response.data || { successCount: 0, failureCount: 0, results: [] };
};

/**
 * Scan a manually-selected folder for skills (max 2-layer SKILL.md detection).
 * Returns skills with agentId="__manual__" (no source agent).
 */
export const scanFolderForSkills = async (path: string): Promise<ScannedSkill[]> => {
  const response: ApiResponse<ScannedSkill[]> = await apiPost('/skills/scan-folder', { path });
  if (!response.success) {
    throw new Error(response.message || 'Failed to scan folder');
  }
  return response.data || [];
};

/**
 * Search the skills.sh catalog (P4-1). Empty query = popular list.
 */
export const discoverSkills = async (query: string): Promise<SkillSearchResult[]> => {
  const response: ApiResponse<SkillSearchResult[]> = await apiGet(
    `/skills/discover?q=${encodeURIComponent(query)}`,
  );
  if (!response.success) {
    throw new Error(response.message || 'Failed to search skills.sh');
  }
  return response.data || [];
};

/** 技能详情（发现卡片点击）：摘要 + SKILL.md 正文（纯文本）。 */
export interface SkillDetailInfo {
  description: string;
  content: string;
}

export const getSkillDetail = async (
  source: string,
  skillId: string,
): Promise<SkillDetailInfo> => {
  const response: ApiResponse<SkillDetailInfo> = await apiGet(
    `/skills/detail?source=${encodeURIComponent(source)}&skillId=${encodeURIComponent(skillId)}`,
  );
  if (!response.success) {
    throw new Error(response.message || 'Failed to load skill detail');
  }
  return response.data ?? { description: '', content: '' };
};

/**
 * Download a remote skill (GitHub tree URL or skills.sh URL) and scan it for
 * import. Returns scanned skills ready to pass to importSkills.
 */
export const installRemoteSkill = async (url: string): Promise<ScannedSkill[]> => {
  const response: ApiResponse<ScannedSkill[]> = await apiPost('/skills/install-remote', { url });
  if (!response.success) {
    throw new Error(response.message || 'Failed to download remote skill');
  }
  return response.data || [];
};

/** Remove the temp download dir created by installRemoteSkill. */
export const cleanupRemoteSkill = async (): Promise<void> => {
  await apiPost('/skills/install-remote/cleanup', {});
};

/**
 * Export the given skills to the given agents using symlink or copy.
 */
export const exportSkills = async (
  skillIds: string[],
  agentIds: string[],
  method: 'symlink' | 'copy',
): Promise<ExportResultItem[]> => {
  const response: ApiResponse<ExportResultItem[]> = await apiPost('/skills/export', {
    skillIds,
    agentIds,
    method,
  });
  if (!response.success) {
    throw new Error(response.message || 'Failed to export skills');
  }
  return response.data || [];
};

/**
 * Reveal an agent's skills path in the OS file manager. The path may start
 * with `~` (expanded server-side in Phase 2).
 */
export const openAgentPath = async (path: string): Promise<void> => {
  const response: ApiResponse = await apiPost('/skills/open-path', { path });
  if (!response.success) {
    throw new Error(response.message || 'Failed to open path');
  }
};

/**
 * Open a skill's library folder (the managed copy) in the OS file manager.
 */
export const openSkillLibrary = async (id: string): Promise<void> => {
  const response: ApiResponse = await apiPost('/skills/open-library', { id });
  if (!response.success) {
    throw new Error(response.message || 'Failed to open skill folder');
  }
};

/**
 * Open the OS folder picker and return the chosen absolute path, or null if
 * the user cancelled. Phase 1 returns a mock path.
 */
export const pickDirectory = async (): Promise<string | null> => {
  // The command returns Option<String> → data is the path string directly
  // (or absent when cancelled).
  const response: ApiResponse<string | null> = await apiPost('/skills/pick-directory', {});
  if (!response.success) {
    throw new Error(response.message || 'Failed to pick directory');
  }
  return response.data ?? null;
};

/**
 * Open the OS file dialog to pick a .zip skill archive, or null if cancelled.
 */
export const pickSkillArchive = async (): Promise<string | null> => {
  const response: ApiResponse<string | null> = await apiPost('/skills/pick-archive', {});
  if (!response.success) {
    throw new Error(response.message || 'Failed to pick skill archive');
  }
  return response.data ?? null;
};

/**
 * Import a single skill from a .zip archive (unpacked and validated on the
 * Rust side; the error message is shown verbatim in the UI).
 */
export const importSkillArchive = async (
  path: string,
): Promise<{ successCount: number; failureCount: number; results: ImportResultItemInfo[] }> => {
  const response: ApiResponse<{ successCount: number; failureCount: number; results: ImportResultItemInfo[] }> =
    await apiPost('/skills/import-archive', { path });
  if (!response.success) {
    throw new Error(response.message || 'Failed to import skill archive');
  }
  return response.data as { successCount: number; failureCount: number; results: ImportResultItemInfo[] };
};

/**
 * Uninstall a skill from a single agent: remove the symlink/file copy at the
 * agent's skills path and delete the skill_exports record.
 */
export const uninstallSkill = async (skillId: string, agentId: string): Promise<void> => {
  const response: ApiResponse = await apiPost('/skills/uninstall', { skillId, agentId });
  if (!response.success) {
    throw new Error(response.message || 'Failed to uninstall skill');
  }
};

/**
 * Remove a skill from the library and optionally clean up its exported
 * copies/symlinks at the given agent paths. Symlink exports are always
 * removed (mandatory); copy exports are only removed when their agentId is
 * included in cleanupAgentIds.
 */
export const deleteSkill = async (id: string, cleanupAgentIds: string[] = []): Promise<void> => {
  const response: ApiResponse = await apiPost('/skills/delete', { id, cleanupAgentIds });
  if (!response.success) {
    throw new Error(response.message || 'Failed to delete skill');
  }
};

/**
 * Paginated library-skill search (SQL-level LIKE + ORDER BY dir_name; FS
 * existence filter applied server-side). `page` is 0-based.
 */
export const searchSkills = async (
  searchKey: string,
  page: number,
  pageSize: number,
): Promise<SkillPage> => {
  const response: ApiResponse<SkillPage> = await apiPost('/skills/search', {
    searchKey,
    page,
    pageSize,
  });
  if (!response.success) throw new Error(response.message || 'Failed to search skills');
  return response.data ?? { items: [], total: 0, page, pageSize };
};
