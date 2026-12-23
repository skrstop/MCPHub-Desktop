import type { ServerConfig } from '../types';

type ServerLike = {
  owner?: string;
};

type UserLike = {
  username: string;
  isAdmin?: boolean;
  /** 上游 #1628：允许非 admin 安装 stdio 服务器。 */
  allowStdioInstall?: boolean;
} | null | undefined;

/** 上游 #1628：stdio 安装资格 = admin 或显式授权（与后端 can_install_stdio 对齐）。 */
export const canInstallStdio = (user: UserLike): boolean =>
  user?.isAdmin === true || user?.allowStdioInstall === true;

/** 归属型可管理判定（admin 或 owner）；owner 为空 = 仅 admin。 */
const canManageOwned = (owner: string | undefined, user: UserLike): boolean => {
  if (!user) return false;
  if (user.isAdmin) return true;
  return Boolean(owner && owner === user.username);
};

export const canManageServer = (server: ServerLike, user: UserLike): boolean =>
  canManageOwned(server.owner, user);

type GroupLike = { owner?: string };

/** #1670：分组编辑/删除/配置工具按钮显隐门（对齐 canManageServer 族）。 */
export const canManageGroup = (group: GroupLike, user: UserLike): boolean =>
  canManageOwned(group.owner, user);

// Mirror the backend's isPrivilegedServerConfig; parity is covered by tests.
export const getServerConfigPermissionError = (
  config: ServerConfig,
  isAdmin?: boolean,
): string | null => {
  if (isAdmin === true) return null;
  if (config.oauth?.allowInsecureTokenEndpoint === true) {
    return 'server.httpOAuthRequiresAdmin';
  }
  // GraphQL 本地文件（schemaPath / 任一 operation.path）需 admin
  if (config.graphql?.schemaPath || config.graphql?.operations?.some((op) => op.path)) {
    return 'server.graphqlLocalFilesRequireAdmin';
  }
  if (
    config.type === 'stdio' ||
    config.command ||
    (Array.isArray(config.args) && config.args.length > 0) ||
    (!config.url && !config.openapi?.url && !config.openapi?.schema && !config.graphql)
  ) {
    return 'server.localExecutionRequiresAdmin';
  }
  return null;
};

/** #1670：写操作报错 message 是否为 not-found 语义（大小写不敏感）——与后端防枚举口径统一。 */
export const isNotFoundOrNoAccess = (message: string | null | undefined): boolean =>
  typeof message === 'string' && /not found/i.test(message);
