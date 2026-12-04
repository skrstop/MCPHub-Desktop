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

export const canManageServer = (server: ServerLike, user: UserLike): boolean => {
  if (!user) {
    return false;
  }

  if (user.isAdmin) {
    return true;
  }

  return Boolean(server.owner && server.owner === user.username);
};

// Mirror the backend's isPrivilegedServerConfig; parity is covered by tests.
export const getServerConfigPermissionError = (
  config: ServerConfig,
  isAdmin?: boolean,
): string | null => {
  if (isAdmin === true) return null;
  if (config.oauth?.allowInsecureTokenEndpoint === true) {
    return 'server.httpOAuthRequiresAdmin';
  }
  if (
    config.type === 'stdio' ||
    config.command ||
    (Array.isArray(config.args) && config.args.length > 0) ||
    (!config.url && !config.openapi?.url && !config.openapi?.schema)
  ) {
    return 'server.localExecutionRequiresAdmin';
  }
  return null;
};
