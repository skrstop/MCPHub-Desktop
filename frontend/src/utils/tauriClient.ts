import { invoke } from '@tauri-apps/api/core';
import type { CapabilitySummary } from '../types';

/**
 * Detect whether running inside a Tauri desktop app.
 */
export const isTauri = (): boolean =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

// ---------------------------------------------------------------------------
// REST → Tauri command routing
// ---------------------------------------------------------------------------

interface RouteResult {
  command: string;
  args: Record<string, unknown>;
}

/**
 * Map an HTTP method + endpoint path to a Tauri command name + args.
 * Endpoint is the path WITHOUT the /api prefix, e.g. "/servers", "/auth/login".
 */
export function mapRestToCommand(method: string, endpoint: string, body?: unknown): RouteResult {
  const m = method.toUpperCase();
  // Normalize: strip leading slash and query string (Tauri commands don't use query params)
  const p = endpoint.replace(/^\//, '').split('?')[0];
  const segs = p.split('/');
  const fullUrl = endpoint;

  // Public config (skipAuth check, no auth required)
  if (p === 'public-config' && m === 'GET')
    return { command: 'get_public_config', args: {} };

  // Auth
  if (p === 'auth/login' && m === 'POST')
    return { command: 'login', args: { request: body } };
  if (p === 'auth/register' && m === 'POST') {
    const b = body as Record<string, unknown>;
    return { command: 'register', args: { username: b?.username, password: b?.password } };
  }
  if (p === 'auth/logout' && m === 'POST')
    return { command: 'logout', args: {} };
  // /auth/user and /auth/me both resolve current session
  if ((p === 'auth/user' || p === 'auth/me') && m === 'GET')
    return { command: 'get_current_user', args: {} };
  if (p === 'auth/change-password' && m === 'POST') {
    const b = body as Record<string, unknown>;
    return {
      command: 'change_password',
      args: { oldPassword: b?.currentPassword, newPassword: b?.newPassword },
    };
  }
  // legacy path variant
  if (p === 'auth/password' && m === 'PUT') {
    const b = body as Record<string, unknown>;
    return {
      command: 'change_password',
      args: { oldPassword: b?.oldPassword ?? b?.currentPassword, newPassword: b?.newPassword },
    };
  }

  // Servers
  if (p === 'servers' && m === 'GET') return { command: 'list_servers', args: {} };
  if (p === 'servers' && m === 'POST') {
    // Frontend sends { name, config: { type, command, ... } } — flatten into a single ServerConfig
    const b = body as { name?: string; config?: Record<string, unknown> } | null;
    return { command: 'add_server', args: { config: { name: b?.name, ...b?.config } } };
  }
  // Batch add — handled client-side in invokeMapped to avoid a separate Rust command
  if (p === 'servers/batch' && m === 'POST') {
    const b = body as { servers?: Array<{ name: string; config?: Record<string, unknown> }> } | null;
    return { command: '__batch_servers__', args: { servers: b?.servers ?? [] } };
  }
  // Persisted update-check states (badge replay on startup). Must precede the
  // generic GET /servers/:name handler below or it resolves as a server name.
  if (p === 'servers/update-states' && m === 'GET')
    return { command: 'list_update_states', args: {} };
  if (segs[0] === 'servers' && segs.length === 2 && m === 'GET')
    return { command: 'get_server', args: { name: decodeURIComponent(segs[1]) } };
  if (segs[0] === 'servers' && segs.length === 2 && m === 'PUT') {
    // Frontend sends { config: { type, command, ... }, newName?: '...' } — flatten
    const b = body as { config?: Record<string, unknown>; newName?: string } | null;
    const originalName = decodeURIComponent(segs[1]);
    return {
      command: 'update_server',
      args: {
        name: originalName,
        config: { name: b?.newName ?? originalName, ...b?.config },
      },
    };
  }
  if (segs[0] === 'servers' && segs.length === 2 && m === 'DELETE')
    return { command: 'delete_server', args: { name: decodeURIComponent(segs[1]) } };
  // frontend uses POST for toggle (apiPost), accept both PUT and POST
  if (segs[0] === 'servers' && segs[2] === 'toggle' && (m === 'PUT' || m === 'POST'))
    return { command: 'toggle_server', args: { name: decodeURIComponent(segs[1]) } };
  if (segs[0] === 'servers' && segs[2] === 'reload' && m === 'POST')
    return { command: 'reload_server', args: { name: decodeURIComponent(segs[1]) } };
  if (segs[0] === 'servers' && segs[2] === 'reinstall' && m === 'POST')
    return { command: 'reinstall_server', args: { name: decodeURIComponent(segs[1]) } };
  // Single-server package-update check (npx/uvx stdio). segs[2] === 'check-update'
  // on a 3-segment path only (deeper paths like .../tools/toggle must not match).
  if (segs[0] === 'servers' && segs.length === 3 && segs[2] === 'check-update' && m === 'POST')
    return { command: 'check_server_update', args: { name: decodeURIComponent(segs[1]) } };
  // T18.2 (#281 镜像): upstream prompt list for a server (pool cache +
  // prompt config consumption). GET /servers/:s/prompts
  if (segs[0] === 'servers' && segs.length === 3 && segs[2] === 'prompts' && m === 'GET')
    return { command: 'list_server_prompts', args: { serverName: decodeURIComponent(segs[1]) } };
  // Batch package-update check across all npx/uvx stdio servers.
  if (p === 'servers/check-stdio-updates' && m === 'POST')
    return { command: 'check_stdio_updates', args: {} };
  // Dismiss update hints for the named servers (page-level "×" on the button).
  if (p === 'servers/dismiss-update-states' && m === 'POST') {
    const b = body as { names?: string[] } | null;
    return { command: 'dismiss_update_states', args: { names: b?.names ?? [] } };
  }
  // Paginated server search (dashboard list). Runtime status/tool-name
  // matching is merged in Rust; page is 1-based like the dashboard list.
  if (p === 'servers/search' && m === 'POST') {
    const b = body as { search?: string; typeFilter?: string; statusFilter?: string; tag?: string; page?: number; pageSize?: number } | null;
    return {
      command: 'search_servers',
      args: {
        search: b?.search ?? '',
        typeFilter: b?.typeFilter ?? 'custom',
        statusFilter: b?.statusFilter ?? 'all',
        tag: b?.tag ?? '',
        page: b?.page ?? 1,
        pageSize: b?.pageSize ?? 10,
      },
    };
  }
  // Upstream OAuth (v1.1.1004): connect starts the full authorization flow
  // (discovery → registration → PKCE → system browser + loopback listener);
  // disconnect clears stored credentials; status reports the flow state.
  if (segs[0] === 'servers' && segs.length === 4 && segs[2] === 'oauth' && segs[3] === 'connect' && m === 'POST')
    return {
      command: 'oauth_connect',
      args: { serverName: decodeURIComponent(segs[1]), challenge: (body as { challenge?: string } | null)?.challenge ?? null },
    };
  if (segs[0] === 'servers' && segs.length === 4 && segs[2] === 'oauth' && segs[3] === 'disconnect' && m === 'POST')
    return { command: 'oauth_disconnect', args: { serverName: decodeURIComponent(segs[1]) } };
  if (segs[0] === 'servers' && segs.length === 4 && segs[2] === 'oauth' && segs[3] === 'status' && m === 'GET')
    return { command: 'get_server_oauth_status', args: { serverName: decodeURIComponent(segs[1]) } };
  // Personal upstream OAuth (P3-6): per-user grants under /oauth/personal/*.
  if (segs[0] === 'servers' && segs.length === 5 && segs[2] === 'oauth' && segs[3] === 'personal' && segs[4] === 'connect' && m === 'POST')
    return {
      command: 'personal_oauth_connect',
      args: { serverName: decodeURIComponent(segs[1]), challenge: (body as { challenge?: string } | null)?.challenge ?? null },
    };
  if (segs[0] === 'servers' && segs.length === 5 && segs[2] === 'oauth' && segs[3] === 'personal' && segs[4] === 'disconnect' && m === 'POST')
    return { command: 'personal_oauth_disconnect', args: { serverName: decodeURIComponent(segs[1]) } };
  if (segs[0] === 'servers' && segs.length === 5 && segs[2] === 'oauth' && segs[3] === 'personal' && segs[4] === 'status' && m === 'GET')
    return { command: 'get_personal_oauth_status', args: { serverName: decodeURIComponent(segs[1]) } };
  // OAuth Provider client management (v1.1.1004 §B4).
  if (segs[0] === 'oauth-clients' && segs.length === 1 && m === 'GET')
    return { command: 'list_oauth_clients', args: {} };
  if (segs[0] === 'oauth-clients' && segs.length === 2 && m === 'DELETE')
    return { command: 'revoke_oauth_client', args: { clientId: decodeURIComponent(segs[1]) } };

  // Per-server tool/prompt/resource toggle & description overrides.
  // Server-level $smart pin: POST /servers/:s/tools/:t/pin
  if (
    segs[0] === 'servers' &&
    segs.length === 5 &&
    segs[2] === 'tools' &&
    segs[4] === 'pin' &&
    m === 'POST'
  ) {
    const b = body as { pinned?: boolean } | null;
    return {
      command: 'set_server_tool_pinned',
      args: {
        serverName: decodeURIComponent(segs[1]),
        itemType: 'tool',
        itemName: decodeURIComponent(segs[3]),
        pinned: b?.pinned ?? true,
      },
    };
  }
  // List server-level pinned tools: GET /servers/:s/tools/pins
  if (
    segs[0] === 'servers' &&
    segs.length === 4 &&
    segs[2] === 'tools' &&
    segs[3] === 'pins' &&
    m === 'GET'
  ) {
    return { command: 'list_server_tool_pins', args: { serverName: decodeURIComponent(segs[1]) } };
  }
  if (
    segs[0] === 'servers' &&
    segs.length >= 5 &&
    (segs[2] === 'tools' || segs[2] === 'prompts' || segs[2] === 'resources') &&
    segs[4] === 'toggle' &&
    m === 'POST'
  ) {
    const itemType = segs[2] === 'prompts' ? 'prompt' : segs[2] === 'resources' ? 'resource' : 'tool';
    const b = body as { enabled?: boolean } | null;
    return {
      command: 'toggle_server_item',
      args: {
        serverName: decodeURIComponent(segs[1]),
        itemType,
        itemName: decodeURIComponent(segs[3]),
        enabled: b?.enabled ?? true,
      },
    };
  }
  if (
    segs[0] === 'servers' &&
    segs.length >= 5 &&
    segs[2] === 'tools' &&
    segs[4] === 'hidden-params' &&
    m === 'PUT'
  ) {
    const b = body as { hiddenParams?: string[] } | null;
    return {
      command: 'update_server_tool_hidden_params',
      args: {
        serverName: decodeURIComponent(segs[1]),
        toolName: decodeURIComponent(segs[3]),
        hiddenParams: Array.isArray(b?.hiddenParams) ? b!.hiddenParams : [],
      },
    };
  }
  if (
    segs[0] === 'servers' &&
    segs.length >= 5 &&
    segs[2] === 'tools' &&
    segs[4] === 'result-compression' &&
    m === 'PUT'
  ) {
    const b = body as { disableResultCompression?: boolean } | null;
    return {
      command: 'set_tool_result_compression',
      args: {
        serverName: decodeURIComponent(segs[1]),
        toolName: decodeURIComponent(segs[3]),
        disableResultCompression: b?.disableResultCompression === true,
      },
    };
  }
  // #1720 L2：工具级标签（GET/PUT /servers/:s/tools/:t/tags）
  if (segs[0] === 'servers' && segs.length === 6 && segs[2] === 'tools' && segs[4] === 'tags') {
    const toolName = decodeURIComponent(segs[3]);
    if (m === 'GET')
      return { command: 'get_server_tool_tags', args: { serverName: decodeURIComponent(segs[1]), itemName: toolName } };
    if (m === 'PUT') {
      const b = body as { tags?: string[] } | null;
      return { command: 'update_server_tool_tags', args: { serverName: decodeURIComponent(segs[1]), itemName: toolName, tags: b?.tags ?? [] } };
    }
  }
  if (
    segs[0] === 'servers' &&
    segs.length >= 5 &&
    (segs[2] === 'tools' || segs[2] === 'prompts' || segs[2] === 'resources') &&
    segs[4] === 'description'
  ) {
    const itemType = segs[2] === 'prompts' ? 'prompt' : segs[2] === 'resources' ? 'resource' : 'tool';
    if (m === 'PUT') {
      const b = body as { description?: string } | null;
      return {
        command: 'update_server_item_description',
        args: {
          serverName: decodeURIComponent(segs[1]),
          itemType,
          itemName: decodeURIComponent(segs[3]),
          description: b?.description ?? null,
        },
      };
    }
    if (m === 'DELETE') {
      return {
        command: 'reset_server_item_description',
        args: {
          serverName: decodeURIComponent(segs[1]),
          itemType,
          itemName: decodeURIComponent(segs[3]),
        },
      };
    }
    if (m === 'GET') {
      return {
        command: 'list_server_item_configs',
        args: {
          serverName: decodeURIComponent(segs[1]),
          itemType,
        },
      };
    }
  }

  // Groups
  // Helper: normalize servers array — accepts string[] or IGroupServerConfig[] and returns string[]
  // v8 ignore start: kept for parity with origin but currently unused (dead code).
  const toServerNames = (arr: Array<unknown>): string[] =>
    arr
      .map(s => (typeof s === 'string' ? s : (s as Record<string, unknown>)?.name ?? ''))
      .filter(Boolean) as string[];
  // v8 ignore stop

  if (p === 'groups' && m === 'GET') return { command: 'list_groups', args: {} };
  // Paginated group search (ServerForm group dropdown). page is 0-based.
  if (p === 'groups/search' && m === 'POST') {
    const b = body as { searchKey?: string; page?: number; pageSize?: number } | null;
    return {
      command: 'search_groups',
      args: { searchKey: b?.searchKey ?? '', page: b?.page ?? 0, pageSize: b?.pageSize ?? 50 },
    };
  }
  if (p === 'groups' && m === 'POST') {
    // Rust GroupPayload.servers: Vec<JsonValue> — preserve full IGroupServerConfig[]
    const b = body as {
      name?: string;
      description?: string;
      instructions?: string;
      servers?: Array<unknown>;
      visibility?: 'private' | 'group' | 'public';
      sharedWithUsers?: string[];
      sharedWithUserGroups?: string[];
      skillsDelivery?: string;
    } | null;
    return {
      command: 'add_group',
      args: {
        payload: {
          name: b?.name ?? '',
          description: b?.description,
          // R17: without this the field serde-defaults to None and the
          // user's instructions never persist (AddGroupForm sends it).
          instructions: b?.instructions,
          servers: b?.servers ?? [],
          // Default [] = expose no builtins until the user explicitly selects.
          visibility: b?.visibility,
          sharedWithUsers: b?.sharedWithUsers,
          sharedWithUserGroups: b?.sharedWithUserGroups,
          skillsDelivery: b?.skillsDelivery,
        },
      },
    };
  }
  // Batch group import — loop client-side
  if (p === 'groups/batch' && m === 'POST') {
    const b = body as { groups?: Array<Record<string, unknown>> } | null;
    return { command: '__batch_groups__', args: { groups: b?.groups ?? [] } };
  }
  if (segs[0] === 'groups' && segs.length === 2 && m === 'PUT') {
    // Rust GroupPayload.servers: Vec<JsonValue> — preserve full IGroupServerConfig[]
    const b = body as {
      name?: string;
      description?: string;
      instructions?: string;
      servers?: Array<unknown>;
      visibility?: 'private' | 'group' | 'public';
      sharedWithUsers?: string[];
      sharedWithUserGroups?: string[];
      skillsDelivery?: string;
      pluginName?: string;
    } | null;
    return {
      command: 'update_group',
      args: {
        id: segs[1],
        payload: {
          name: b?.name ?? '',
          description: b?.description,
          // R17: absent here serde-defaults to None → UPDATE binds NULL and
          // ANY group edit silently wiped the stored instructions.
          instructions: b?.instructions,
          servers: b?.servers ?? [],
          visibility: b?.visibility,
          sharedWithUsers: b?.sharedWithUsers,
          sharedWithUserGroups: b?.sharedWithUserGroups,
          skillsDelivery: b?.skillsDelivery,
          pluginName: b?.pluginName,
        },
      },
    };
  }
  if (segs[0] === 'groups' && segs.length === 3 && segs[2] === 'skills' && m === 'PATCH') {
    // 上游 PATCH /groups/:id/skills：分组管理权限门的技能关联/取消
    const b = body as { add?: string[]; remove?: string[] } | null;
    return {
      command: 'update_group_skills',
      args: {
        id: segs[1],
        add: b?.add ?? [],
        remove: b?.remove ?? [],
      },
    };
  }
  if (segs[0] === 'groups' && segs.length === 2 && m === 'DELETE')
    return { command: 'delete_group', args: { id: segs[1] } };
  // T16.3：Git 插件市场（admin 命令面）。
  if (segs[0] === 'groups' && segs.length === 4 && segs[2] === 'marketplace' && segs[3] === 'git' && m === 'GET')
    return { command: 'git_marketplace_read', args: { id: decodeURIComponent(segs[1]) } };
  if (segs[0] === 'groups' && segs.length === 4 && segs[2] === 'marketplace' && segs[3] === 'git' && m === 'PUT')
    return { command: 'git_marketplace_save', args: { id: decodeURIComponent(segs[1]), input: body } };
  if (segs[0] === 'groups' && segs.length === 4 && segs[2] === 'marketplace' && segs[3] === 'git' && m === 'DELETE') {
    const b = body as { revision?: string } | null;
    return { command: 'git_marketplace_delete', args: { id: decodeURIComponent(segs[1]), revision: b?.revision ?? '' } };
  }
  if (segs[0] === 'groups' && segs.length === 5 && segs[2] === 'marketplace' && segs[3] === 'git' && segs[4] === 'publish' && m === 'POST') {
    const b = body as { revision?: string } | null;
    return { command: 'git_marketplace_publish', args: { id: decodeURIComponent(segs[1]), revision: b?.revision ?? '' } };
  }
  // Add server to group: POST /groups/:id/servers { serverName }
  if (segs[0] === 'groups' && segs[2] === 'servers' && segs.length === 3 && m === 'POST') {
    const b = body as { serverName?: string } | null;
    return {
      command: '__group_add_server__',
      args: { id: decodeURIComponent(segs[1]), serverName: b?.serverName ?? '' },
    };
  }
  // Batch update servers in group: PUT /groups/:id/servers/batch { servers }
  if (
    segs[0] === 'groups' &&
    segs[2] === 'servers' &&
    segs[3] === 'batch' &&
    segs.length === 4 &&
    m === 'PUT'
  ) {
    const b = body as { servers?: Array<unknown> } | null;
    return {
      command: '__group_update_servers__',
      args: { id: decodeURIComponent(segs[1]), servers: b?.servers ?? [] },
    };
  }
  // Remove server from group: DELETE /groups/:id/servers/:serverName
  if (segs[0] === 'groups' && segs[2] === 'servers' && segs.length === 4 && m === 'DELETE') {
    return {
      command: '__group_remove_server__',
      args: {
        id: decodeURIComponent(segs[1]),
        serverName: decodeURIComponent(segs[3]),
      },
    };
  }

  // Tools
  if (p === 'tools' && m === 'GET') return { command: 'list_tools', args: {} };
  // Express form: POST /tools/call/:server with body { toolName, arguments }
  if (segs[0] === 'tools' && segs[1] === 'call' && segs.length === 3 && m === 'POST') {
    const b = body as { toolName?: string; arguments?: unknown } | null;
    return {
      command: 'call_tool',
      args: {
        serverName: decodeURIComponent(segs[2]),
        toolName: b?.toolName ?? '',
        arguments: b?.arguments ?? {},
      },
    };
  }
  // OpenAPI form: POST /tools/:server/:toolName with body = arguments
  if (segs[0] === 'tools' && segs.length === 3 && segs[1] !== 'call' && m === 'POST') {
    return {
      command: 'call_tool',
      args: {
        serverName: decodeURIComponent(segs[1]),
        toolName: decodeURIComponent(segs[2]),
        arguments: body ?? {},
      },
    };
  }
  // Generic: POST /tools/call with body { serverName, toolName, arguments }
  if (p === 'tools/call' && m === 'POST') {
    const b = body as { serverName?: string; toolName?: string; arguments?: unknown } | null;
    return {
      command: 'call_tool',
      args: {
        serverName: b?.serverName ?? '',
        toolName: b?.toolName ?? '',
        arguments: b?.arguments ?? {},
      },
    };
  }

  // Users
  if (p === 'users' && m === 'GET') return { command: 'list_users', args: {} };
  if (p === 'users' && m === 'POST') {
    const b = body as Record<string, unknown>;
    return { command: 'add_user', args: { payload: { ...b, role: b?.isAdmin ? 'admin' : 'user' } } };
  }
  if (segs[0] === 'users' && segs.length === 2 && m === 'PUT') {
    const b = body as Record<string, unknown>;
    // Suspension toggle (origin #1588 parity) rides the same PUT endpoint.
    if (b && 'suspended' in b && b.isAdmin === undefined && b.newPassword === undefined) {
      return {
        command: 'set_user_suspended',
        args: {
          username: decodeURIComponent(segs[1]),
          suspended: !!b.suspended,
          suspendedUntil: b.suspendedUntil ?? null,
        },
      };
    }
    return {
      command: 'update_user',
      args: {
        username: decodeURIComponent(segs[1]),
        isAdmin: b?.isAdmin,
        newPassword: b?.newPassword,
        permissions: b?.permissions,
        newUsername: b?.newUsername,
        userGroups: b?.userGroups,
        allowUserSkillImport: b?.allowUserSkillImport,
        allowStdioInstall: b?.allowStdioInstall,
      },
    };
  }
  if (segs[0] === 'users' && segs.length === 2 && m === 'DELETE')
    return { command: 'delete_user', args: { username: decodeURIComponent(segs[1]) } };

  // ── User groups (first-class, name-keyed) — #1777 ─────────────────────
  // 判定顺序：members（segs.length===3）→ 单名（segs.length===2）→ 精确路径。
  if (segs[0] === 'user-groups') {
    const groupName = segs[1] ? decodeURIComponent(segs[1]) : '';
    if (segs.length === 3 && segs[2] === 'members' && m === 'GET')
      return { command: 'get_user_group_members', args: { name: groupName } };
    if (segs.length === 3 && segs[2] === 'members' && m === 'PUT') {
      const b = body as { usernames?: string[] } | null;
      return { command: 'set_user_group_members', args: { name: groupName, usernames: b?.usernames ?? [] } };
    }
    if (segs.length === 2 && m === 'GET')
      return { command: 'get_user_group', args: { name: groupName } };
    if (segs.length === 2 && m === 'PUT') {
      const b = body as { name?: string; description?: string } | null;
      return { command: 'update_user_group', args: { name: groupName, newName: b?.name, description: b?.description } };
    }
    if (segs.length === 2 && m === 'DELETE')
      return { command: 'delete_user_group', args: { name: groupName } };
  }
  if (p === 'user-groups' && m === 'GET') return { command: 'list_user_groups', args: {} };
  if (p === 'user-groups' && m === 'POST') {
    const b = body as { name?: string; description?: string } | null;
    return { command: 'create_user_group', args: { name: b?.name, description: b?.description } };
  }

  // Settings (full config + bearerKeys, used by SettingsContext)
  if (p === 'settings' && m === 'GET') return { command: 'get_settings', args: {} };
  // System config partial-merge update (used by all updateXxxConfig calls)
  if (p === 'system-config' && m === 'PUT')
    return { command: 'update_system_config', args: { config: body } };
  // MCP settings export (query string included in segs[1])
  if (segs[0] === 'mcp-settings' && segs[1]?.startsWith('export') && m === 'GET') {
    // If serverName is provided, use the no-auth command for single server copy
    const qsIdx = endpoint.indexOf('?');
    const qs = qsIdx >= 0 ? new URLSearchParams(endpoint.slice(qsIdx + 1)) : new URLSearchParams();
    const serverName = qs.get('serverName');
    if (serverName) {
      return { command: 'get_server_config_for_copy', args: { serverName } };
    }
    return { command: 'export_settings', args: {} };
  }

  // Config (legacy paths kept for compatibility)
  if (p === 'config' && m === 'GET') return { command: 'get_system_config', args: {} };
  if (p === 'config' && m === 'PUT')
    return { command: 'update_system_config', args: { config: body } };
  if (p === 'config/import' && m === 'POST')
    return { command: 'import_settings', args: { json: JSON.stringify(body) } };
  if (p === 'config/export' && m === 'GET') return { command: 'export_settings', args: {} };

  // Logs
  if (p === 'logs' && m === 'GET') {
    // Optional ?search=&pageSize= → LogQuery (backend FTS weighted search);
    // empty query keeps the default latest-50 fetch used by polling.
    let query: Record<string, unknown> = {};
    const qsi = endpoint.indexOf('?');
    if (qsi >= 0) {
      const qs = new URLSearchParams(endpoint.slice(qsi + 1));
      const search = qs.get('search')?.trim();
      const pageSize = Number(qs.get('pageSize'));
      if (search) query = { search, page: 1, pageSize: pageSize > 0 ? pageSize : 200 };
    }
    return { command: 'get_logs', args: { query } };
  }
  if (p === 'logs' && m === 'DELETE') return { command: 'clear_logs', args: {} };
  if (p === 'logs/activity' && m === 'GET')
    return { command: 'get_tool_activities', args: { page: 1, pageSize: 50 } };
  if (p === 'logs/cleanup' && m === 'POST') return { command: 'cleanup_old_logs', args: {} };
  if (p === 'logs/last-cleanup' && m === 'GET')
    return { command: 'get_last_cleanup_time', args: {} };

  // Bearer key management
  if (segs[0] === 'auth' && segs[1] === 'keys') {
    if (m === 'GET') return { command: 'list_bearer_keys', args: {} };
    if (m === 'POST') return { command: 'create_bearer_key', args: { payload: body } };
    if (m === 'PUT') return { command: 'update_bearer_key', args: { id: segs[2], payload: body } };
    if (m === 'DELETE') return { command: 'delete_bearer_key', args: { id: segs[2] } };
  }

  // Builtin prompts CRUD
  if (segs[0] === 'prompts') {
    if (p === 'prompts/search' && m === 'POST') {
      const b = body as { searchKey?: string; filter?: string; page?: number; pageSize?: number } | null;
      return {
        command: 'search_builtin_prompts',
        args: { searchKey: b?.searchKey ?? '', filter: b?.filter ?? 'all', page: b?.page ?? 0, pageSize: b?.pageSize ?? 10 },
      };
    }
    if (segs[1] === 'call') return { command: 'call_builtin_prompt', args: { id: segs[2] ?? '', args: body ?? {} } };
    if (m === 'GET' && segs.length === 1) return { command: 'list_builtin_prompts', args: {} };
    if (m === 'GET' && segs.length === 2) return { command: 'get_builtin_prompt', args: { id: segs[1] } };
    if (m === 'POST') return { command: 'create_builtin_prompt', args: { payload: body } };
    if (m === 'PUT') return { command: 'update_builtin_prompt', args: { id: segs[1], payload: body } };
    if (m === 'DELETE') return { command: 'delete_builtin_prompt', args: { id: segs[1] } };
  }

  // Builtin resources CRUD
  if (segs[0] === 'resources') {
    if (p === 'resources/search' && m === 'POST') {
      const b = body as { searchKey?: string; filter?: string; page?: number; pageSize?: number } | null;
      return {
        command: 'search_builtin_resources',
        args: { searchKey: b?.searchKey ?? '', filter: b?.filter ?? 'all', page: b?.page ?? 0, pageSize: b?.pageSize ?? 10 },
      };
    }
    if (m === 'GET' && segs.length === 1) return { command: 'list_builtin_resources', args: {} };
    if (m === 'GET' && segs.length === 2) return { command: 'get_builtin_resource', args: { id: segs[1] } };
    if (m === 'POST') return { command: 'create_builtin_resource', args: { payload: body } };
    if (m === 'PUT') return { command: 'update_builtin_resource', args: { id: segs[1], payload: body } };
    if (m === 'DELETE') return { command: 'delete_builtin_resource', args: { id: segs[1] } };
  }

  // MCP HTTP pass-through endpoints (/mcp/*) — not available; tools are accessed via invoke directly
  if (segs[0] === 'mcp')
    return { command: '__stub__', args: { __response: { success: false, message: 'MCP HTTP proxy is not available in desktop mode' } } };

  // Configuration template import/export — not implemented in desktop
  if (segs[0] === 'templates')
    return { command: '__stub__', args: { __response: { success: false, message: 'Configuration templates are not available in desktop mode' } } };

  // MCPB upload — multipart upload not supported in desktop
  if (segs[0] === 'mcpb')
    return { command: '__stub__', args: { __response: { success: false, message: 'MCPB upload is not available in desktop mode' } } };

  // User stats endpoint — desktop doesn't track user stats
  if (p === 'users-stats' && m === 'GET')
    return { command: '__stub__', args: { __response: { success: true, data: { totalUsers: 0, adminUsers: 0 } } } };

  // Activity log endpoints
  if (segs[0] === 'activities') {
    if (p === 'activities/available') return { command: 'get_activity_available', args: {} };
    if (p === 'activities/filters') return { command: 'get_activity_filters', args: {} };
    // Paginated searchable filter options (server/tool/group/keyName dropdowns)
    if (p === 'activities/filter-options') {
      const qsIdx = endpoint.indexOf('?');
      const qs = qsIdx >= 0 ? new URLSearchParams(endpoint.slice(qsIdx + 1)) : new URLSearchParams();
      return {
        command: 'get_activity_filter_options',
        args: {
          field: qs.get('field') ?? '',
          search: qs.get('search') ?? null,
          page: Number(qs.get('page') ?? 1),
          pageSize: Number(qs.get('pageSize') ?? 50),
        },
      };
    }
    if (segs[1] === 'stats') {
      // Pass filter params through to stats query
      const qsIdx = endpoint.indexOf('?');
      const qs = qsIdx >= 0 ? new URLSearchParams(endpoint.slice(qsIdx + 1)) : new URLSearchParams();
      return {
        command: 'get_activity_stats',
        args: {
          server: qs.get('server') ?? null,
          status: qs.get('status') ?? null,
          tool: qs.get('tool') ?? null,
          groupName: qs.get('group') ?? null,
          keyName: qs.get('keyName') ?? null,
        },
      };
    }
    // Cleanup old activities (by daysOld param) — must come before generic DELETE
    if (segs[1] === 'cleanup' && m === 'DELETE') {
      const qsIdx = endpoint.indexOf('?');
      const qs = qsIdx >= 0 ? new URLSearchParams(endpoint.slice(qsIdx + 1)) : new URLSearchParams();
      const raw = qs.get('daysOld');
      const daysOld = raw === null ? 30 : Number(raw);
      if (!Number.isSafeInteger(daysOld)) {
        throw new Error('daysOld must be a safe integer');
      }
      return { command: 'cleanup_activity_logs', args: { daysOld: raw === null ? null : daysOld } };
    }
    if (m === 'GET') {
      const qsIdx = endpoint.indexOf('?');
      const qs = qsIdx >= 0 ? new URLSearchParams(endpoint.slice(qsIdx + 1)) : new URLSearchParams();
      return {
        command: 'get_tool_activities',
        args: {
          page: Number(qs.get('page') ?? 1),
          // activityService sends `limit` (origin parity); without this
          // fallback the per-page selector was silently ignored (always 20).
          pageSize: Number(qs.get('pageSize') ?? qs.get('page_size') ?? qs.get('limit') ?? 20),
          server: qs.get('server') ?? null,
          status: qs.get('status') ?? null,
          tool: qs.get('tool') ?? null,
          groupName: qs.get('group') ?? null,
          keyName: qs.get('keyName') ?? null,
        },
      };
    }
    if (m === 'DELETE') return { command: 'clear_tool_activities', args: {} };
    return { command: '__stub__', args: { __response: { success: false, message: 'Not found' } } };
  }

  // Market endpoints — reads from bundled servers.json catalog
  if (segs[0] === 'market') {
    // HostedMarket（MCPHub Registry）目录代理 —— 必须在 list_market_servers 兜底之前
    if (m === 'GET' && segs[1] === 'catalog') {
      if (segs.length === 2) {
        const qsIdx = endpoint.indexOf('?');
        const qs = qsIdx >= 0 ? new URLSearchParams(endpoint.slice(qsIdx + 1)) : new URLSearchParams();
        return {
          command: 'get_hosted_market_catalog',
          args: {
            q: qs.get('q') ?? '',
            category: qs.get('category') ?? '',
            transport: qs.get('transport') ?? '',
            page: Number(qs.get('page') ?? '1') || 1,
            pageSize: Number(qs.get('pageSize') ?? '12') || 12,
          },
        };
      }
      if (segs.length === 3 && segs[2] === 'categories')
        return { command: 'get_hosted_market_categories', args: {} };
      if (segs.length === 3 && segs[2] === 'featured')
        return { command: 'get_hosted_market_featured', args: {} };
      if (segs.length === 4)
        return {
          command: 'get_hosted_market_detail',
          args: { author: decodeURIComponent(segs[2]), name: decodeURIComponent(segs[3]) },
        };
    }
    if (p === 'market/categories') return { command: 'get_market_categories', args: {} };
    if (p === 'market/tags') return { command: 'get_market_tags', args: {} };
    // /market/categories/:cat and /market/tags/:tag — filter list
    if (segs[1] === 'categories' && segs[2])
      return { command: 'list_market_servers', args: { category: decodeURIComponent(segs[2]) } };
    if (segs[1] === 'tags' && segs[2])
      return { command: 'list_market_servers', args: { tag: decodeURIComponent(segs[2]) } };
    // /market/servers/search?query=...
    if (segs[1] === 'servers' && segs[2] === 'search') {
      const qsIdx = endpoint.indexOf('?');
      const qs = qsIdx >= 0 ? new URLSearchParams(endpoint.slice(qsIdx + 1)) : new URLSearchParams();
      return { command: 'list_market_servers', args: { q: qs.get('query') ?? '' } };
    }
    // /market/servers/:name
    if (segs[1] === 'servers' && segs[2])
      return { command: 'get_market_server', args: { name: decodeURIComponent(segs[2]) } };
    // /market/servers (list all)
    if (m === 'GET') return { command: 'list_market_servers', args: {} };
    return { command: '__stub__', args: { __response: { success: true, data: null } } };
  }

  if (segs[0] === 'registry') {
    if (segs[1] === 'servers' && segs[2] && segs[3] === 'versions' && m === 'GET')
      return { command: 'get_registry_server_versions', args: { serverName: decodeURIComponent(segs[2]) } };
    // /registry/servers/versions?serverName=X — query-based variant used by
    // useRegistryData's version list; without this branch it falls through to
    // list_registry_servers and silently returns the whole registry.
    if (segs[1] === 'servers' && segs[2] === 'versions' && m === 'GET') {
      const qsIdx = endpoint.indexOf('?');
      const qs = qsIdx >= 0 ? new URLSearchParams(endpoint.slice(qsIdx + 1)) : new URLSearchParams();
      const serverName = qs.get('serverName');
      if (serverName)
        return { command: 'get_registry_server_versions', args: { serverName } };
    }
    // /registry/servers/version?serverName=X&version=Y — single version detail
    if (segs[1] === 'servers' && segs[2] === 'version' && m === 'GET') {
      const qsIdx = endpoint.indexOf('?');
      const qs = qsIdx >= 0 ? new URLSearchParams(endpoint.slice(qsIdx + 1)) : new URLSearchParams();
      const serverName = qs.get('serverName');
      const version = qs.get('version');
      if (serverName && version)
        return { command: 'get_registry_server_version', args: { serverName, version } };
    }
    if (segs[1] === 'servers' && m === 'GET') {
      const qsIdx = endpoint.indexOf('?');
      const qs = qsIdx >= 0 ? new URLSearchParams(endpoint.slice(qsIdx + 1)) : new URLSearchParams();
      return {
        command: 'list_registry_servers',
        args: {
          limit: qs.get('limit') ? Number(qs.get('limit')) : null,
          cursor: qs.get('cursor') ?? null,
          search: qs.get('search') ?? null,
        },
      };
    }
    return { command: '__stub__', args: { __response: { success: true, data: null } } };
  }

  // Cost endpoints — not implemented in desktop client
  // Context footprint / cost calculation
  if (segs[0] === 'cost' && segs[1] === 'servers') {
    return { command: 'get_server_costs', args: {} };
  }
  if (segs[0] === 'cost' && segs[1] === 'groups') {
    return { command: 'get_group_costs', args: {} };
  }
  if (segs[0] === 'cost') {
    return { command: '__stub__', args: { __response: { success: true, data: [] } } };
  }

  // Cache endpoints
  if (segs[0] === 'cache' && segs[1] === 'clear' && m === 'POST')
    return { command: 'clear_cache', args: {} };

  // Changelog endpoints — not implemented in desktop client
  if (segs[0] === 'changelog') {
    return { command: '__stub__', args: { __response: { success: true, data: { hasUpdate: false, entries: [] } } } };
  }

  // ── Skills (技能) — Phase 1: mock data via __stub__.
  //    Phase 2 will replace these with real Tauri commands
  //    (list_skill_agents, scan_skills_for_import, list_skills, get_skill,
  //     import_skills, export_skills_to_agents, delete_skill, save_skill_agents).
  if (segs[0] === 'skills') {
    // Paginated library-skill search (Skills page toolbar). page is 0-based.
    if (p === 'skills/search' && m === 'POST') {
      const b = body as { searchKey?: string; page?: number; pageSize?: number } | null;
      return {
        command: 'search_skills',
        args: { searchKey: b?.searchKey ?? '', page: b?.page ?? 0, pageSize: b?.pageSize ?? 10 },
      };
    }
    // GET /skills/agents — list configured agents (Phase 2.2: real command)
    if (segs[1] === 'agents' && m === 'GET')
      return { command: 'list_skill_agents', args: {} };
    // PUT /skills/agents — save agents (Phase 2.2: real command)
    if (segs[1] === 'agents' && m === 'PUT')
      return { command: 'save_skill_agents', args: { agents: body } };

    // POST /skills/agents/create — create a custom agent (agent-management UI)
    if (segs[1] === 'agents' && segs[2] === 'create' && m === 'POST') {
      const b = body as { name?: string; skillsPath?: string } | null;
      return {
        command: 'create_skill_agent',
        args: { name: b?.name ?? '', skillsPath: b?.skillsPath ?? '' },
      };
    }
    // POST /skills/agents/delete — delete a custom agent by id
    if (segs[1] === 'agents' && segs[2] === 'delete' && m === 'POST') {
      const b = body as { id?: string } | null;
      return { command: 'delete_skill_agent', args: { id: b?.id ?? '' } };
    }

    // GET /skills/scan — scan all agents for importable skills (Phase 2.3: real command)
    if (segs[1] === 'scan' && m === 'GET')
      return { command: 'scan_skills_for_import', args: {} };

    // GET /skills/discover?q= — search the skills.sh catalog (P4-1).
    // Must match BEFORE the /skills/:id catch-all below, otherwise
    // "discover" is treated as a skill id ("skill 'discover' not found").
    if (segs[1] === 'discover' && m === 'GET') {
      const url = new URL(fullUrl, 'http://local');
      return { command: 'discover_skills', args: { query: url.searchParams.get('q') ?? '' } };
    }

    // GET /skills/detail?source=&skillId= — skill detail page scrape
    // (must match BEFORE the /skills/:id catch-all below).
    if (segs[1] === 'detail' && m === 'GET') {
      const url = new URL(fullUrl, 'http://local');
      return {
        command: 'skill_detail',
        args: {
          source: url.searchParams.get('source') ?? '',
          skillId: url.searchParams.get('skillId') ?? '',
        },
      };
    }

    // GET /skills/:id — single skill with exports (Phase 2.3: real command)
    if (m === 'GET' && segs.length === 2)
      return { command: 'get_skill', args: { id: decodeURIComponent(segs[1]) } };

    // GET /skills — list library skills (Phase 2.3: real command)
    if (m === 'GET' && segs.length === 1)
      return { command: 'list_skills', args: {} };

    // POST /skills/import — import selected skills (Phase 2.3: real command)
    if (segs[1] === 'import' && m === 'POST') {
      const b = body as { items?: unknown[] } | null;
      return { command: 'import_skills', args: { items: b?.items ?? [] } };
    }

    // POST /skills/scan-folder — scan a manually-selected folder for skills
    // (2-layer SKILL.md detection). Returns skills with agent_id="__manual__".
    if (segs[1] === 'scan-folder' && m === 'POST') {
      const b = body as { path?: string } | null;
      return { command: 'scan_folder_for_skills', args: { path: b?.path ?? '' } };
    }
    // POST /skills/install-remote — download a remote skill (GitHub tree /
    // skills.sh URL) into a temp dir and scan it for import (P4-1)
    if (segs[1] === 'install-remote' && m === 'POST') {
      const b = body as { url?: string } | null;
      return { command: 'install_remote_skill', args: { url: b?.url ?? '' } };
    }

    // POST /skills/install-remote/cleanup — remove the temp download dir
    if (segs[1] === 'install-remote' && segs[2] === 'cleanup' && m === 'POST') {
      return { command: 'cleanup_remote_skill', args: {} };
    }

    // POST /skills/pick-archive — OS 文件对话框选 .zip（POST 守卫使其在 catch-all 之后仍安全）
    if (segs[1] === 'pick-archive' && m === 'POST') return { command: 'pick_skill_archive', args: {} };
    // POST /skills/import-archive — zip 归档导入
    if (segs[1] === 'import-archive' && m === 'POST') {
      const b = body as { path?: string } | null;
      return { command: 'import_skill_archive', args: { path: b?.path ?? '' } };
    }

    // POST /skills/export — export skills to agents (Phase 2.4: real command)
    if (segs[1] === 'export' && m === 'POST') {
      const b = body as { skillIds?: string[]; agentIds?: string[]; method?: string } | null;
      return {
        command: 'export_skills_to_agents',
        args: {
          skillIds: b?.skillIds ?? [],
          agentIds: b?.agentIds ?? [],
          method: b?.method ?? 'symlink',
        },
      };
    }

    // POST /skills/open-path — reveal an agent's skills path in the OS file
    // manager (Phase 2.6: real command; expands ~).
    if (segs[1] === 'open-path' && m === 'POST') {
      const b = body as { path?: string } | null;
      return { command: 'open_path_in_explorer', args: { path: b?.path ?? '' } };
    }

    // POST /skills/pick-directory — open the OS folder picker and return the
    // chosen path (Phase 2.6: real command; returns null when cancelled).
    if (segs[1] === 'pick-directory' && m === 'POST')
      return { command: 'pick_directory', args: {} };

    // POST /skills/open-library — open a skill's library folder in the OS
    // file manager (the managed copy under $APPDATA/skills).
    if (segs[1] === 'open-library' && m === 'POST') {
      const b = body as { id?: string } | null;
      return { command: 'open_skill_library_dir', args: { id: b?.id ?? '' } };
    }

    // POST /skills/delete — delete a skill from the library, optionally also
    // removing exported copies/symlinks at the given agent paths. Symlink
    // exports are always removed (mandatory); copy exports are optional
    // (caller passes the chosen agentIds in cleanupAgentIds). (Phase 2.5: real)
    if (segs[1] === 'delete' && m === 'POST') {
      const b = body as { id?: string; cleanupAgentIds?: string[] } | null;
      return { command: 'delete_skill', args: { id: b?.id ?? '', cleanupAgentIds: b?.cleanupAgentIds ?? [] } };
    }

    // POST /skills/uninstall — remove a single (skill, agent) install: deletes
    // the symlink/file copy at the agent's path and the skill_exports row.
    // (Phase 2.5: real)
    if (segs[1] === 'uninstall' && m === 'POST') {
      const b = body as { skillId?: string; agentId?: string } | null;
      return { command: 'uninstall_skill', args: { skillId: b?.skillId ?? '', agentId: b?.agentId ?? '' } };
    }

    // PUT /skills/:id/sharing — update visibility + shares + publication scope
    // (P6, origin #1608 + upstream SkillPublication sync)
    if (segs.length === 3 && segs[2] === 'sharing' && m === 'PUT') {
      const b = body as {
        visibility?: string;
        sharedWithUsers?: string[];
        sharedWithUserGroups?: string[];
        groupIds?: string[];
        enabled?: boolean;
        global?: boolean;
      } | null;
      return {
        command: 'update_skill_sharing',
        args: {
          id: decodeURIComponent(segs[1]),
          visibility: b?.visibility ?? 'private',
          sharedWithUsers: b?.sharedWithUsers ?? [],
          sharedWithUserGroups: b?.sharedWithUserGroups ?? [],
          groupIds: b?.groupIds ?? [],
          enabled: b?.enabled ?? null,
          global: b?.global ?? null,
        },
      };
    }

    // GET /skills/:id/share-candidates — share candidate users + user groups
    if (segs.length === 3 && segs[2] === 'share-candidates' && m === 'GET') {
      return {
        command: 'get_skill_share_candidates',
        args: { id: decodeURIComponent(segs[1]) },
      };
    }

    // GET /skills/:id/files — file names inside the skill folder (no contents)
    if (segs.length === 3 && segs[2] === 'files' && m === 'GET') {
      return {
        command: 'list_skill_files',
        args: { id: decodeURIComponent(segs[1]) },
      };
    }

    // B13/T14.3 技能历史修订（上游 #1832 REST 面语义）：
    // GET /skills/:id/revisions
    if (segs.length === 3 && segs[2] === 'revisions' && m === 'GET') {
      return {
        command: 'list_skill_revisions',
        args: { id: decodeURIComponent(segs[1]) },
      };
    }
    // GET /skills/:id/revisions/:revision/files?path=... — 修订文件内容预览
    if (segs.length === 5 && segs[2] === 'revisions' && segs[4] === 'files' && m === 'GET') {
      return {
        command: 'read_skill_revision_file',
        args: {
          id: decodeURIComponent(segs[1]),
          revision: Number(segs[3]),
          path: String(new URLSearchParams(endpoint.split('?')[1] || '').get('path') ?? ''),
        },
      };
    }
    // POST /skills/:id/revisions/:revision/restore — 设为主版本
    if (segs.length === 5 && segs[2] === 'revisions' && segs[4] === 'restore' && m === 'POST') {
      return {
        command: 'restore_skill_revision',
        args: { id: decodeURIComponent(segs[1]), revision: Number(segs[3]) },
      };
    }
    // DELETE /skills/:id/revisions/:revision
    if (segs.length === 4 && segs[2] === 'revisions' && m === 'DELETE') {
      return {
        command: 'delete_skill_revision',
        args: { id: decodeURIComponent(segs[1]), revision: Number(segs[3]) },
      };
    }
    // GET /skills/:id/file-digests?side=revision|live&revision=N — 逐文件指纹（比对数据源）
    if (segs.length === 3 && segs[2] === 'file-digests' && m === 'GET') {
      const q = new URLSearchParams(endpoint.split('?')[1] || '');
      return {
        command: 'list_skill_file_digests',
        args: {
          id: decodeURIComponent(segs[1]),
          side: String(q.get('side') ?? 'live'),
          revision: q.get('revision') ? Number(q.get('revision')) : undefined,
        },
      };
    }
    // POST /skills/:id/revisions/:revision/open-dir — 打开修订快照文件夹
    if (segs.length === 5 && segs[2] === 'revisions' && segs[4] === 'open-dir' && m === 'POST') {
      return {
        command: 'open_skill_revision_dir',
        args: { id: decodeURIComponent(segs[1]), revision: Number(segs[3]) },
      };
    }

    // DELETE /skills/:id — plain library delete (kept for compatibility)
    if (m === 'DELETE' && segs.length === 2)
      return { command: '__stub__', args: { __response: { success: true } } };

    return { command: '__stub__', args: { __response: { success: false, message: 'Not found' } } };
  }

  // RAG endpoints — (rag_toggle, rag_status, list_rag_docs, get_rag_doc,
  // upload_rag_docs, delete_rag_doc, rag_search_command, get_rag_settings,
  // save_rag_settings, open_rag_file_location).
  // ── Smart Routing (desktop commands, Phase 4) ─────────────────────────
  // NOTE: must live OUTSIDE the `segs[0] === 'rag'` block — it was previously
  // nested inside it, so /smart-routing/* never matched ("Unmapped route").
  // GET /smart-routing/performance — index summary mapped into the origin
  // panel shape (vectorStore rows + byServer; coverage/database are
  // desktop-degenerate but keep the keys the panel reads).
  if (p === 'smart-routing/performance' && m === 'GET')
    return { command: 'smart_routing_performance', args: {} };
  // POST /smart-routing/reindex — full index rebuild (skip-check makes it
  // cheap); returns the count of servers re-indexed.
  if (p === 'smart-routing/reindex' && m === 'POST')
    return { command: 'smart_routing_reindex', args: {} };
  // GET /smart-routing/status
  if (p === 'smart-routing/status' && m === 'GET')
    return { command: 'smart_routing_status', args: {} };
  // GET /smart-routing/reindex-participants — model-swap dialog confirm-phase
  // meta ("N 个服务器"); read-only count mirroring reindex_all's denominator.
  if (p === 'smart-routing/reindex-participants' && m === 'GET')
    return { command: 'smart_routing_reindex_participants', args: {} };
  // POST /smart-routing/search — relevance search over the smart tool index
  // (ServersPage dialog; same hybrid engine as the $smart meta tool).
  if (p === 'smart-routing/search' && m === 'POST') {
    const b = body as {
      query?: string;
      scope?: string;
      limit?: number;
      tags?: string[];
      servers?: string[];
    } | null;
    return {
      command: 'smart_routing_search',
      args: {
        payload: {
          query: b?.query ?? '',
          scope: b?.scope ?? 'all',
          limit: b?.limit,
          tags: b?.tags ?? null,
          servers: b?.servers ?? null,
        },
      },
    };
  }

  // ── 模型总开关 + 系统资源占用（用户直接指令 2026-12-21）──
  if (segs[0] === 'mv' && segs[1] === 'master') {
    // GET /mv/master — 总开关状态
    if (segs[2] === undefined && m === 'GET')
      return { command: 'mv_master_status', args: {} };
    // PUT /mv/master/vector — 向量模型总开关
    if (segs[2] === 'vector' && m === 'PUT') {
      const b = body as { enabled?: boolean } | null;
      return { command: 'mv_set_vector_master', args: { enabled: b?.enabled ?? false } };
    }
    // PUT /mv/master/decision — 决策模型总开关
    if (segs[2] === 'decision' && m === 'PUT') {
      const b = body as { enabled?: boolean } | null;
      return { command: 'mv_set_decision_master', args: { enabled: b?.enabled ?? false } };
    }
  }
  if (segs[0] === 'system' && segs[1] === 'resource-usage' && m === 'GET') {
    return { command: 'system_resource_usage', args: {} };
  }

  if (segs[0] === 'decision') {
    // GET /decision/status — enable flag + selected model
    if (segs[1] === 'status' && m === 'GET')
      return { command: 'decision_status', args: {} };
    // GET /decision/tools — app-level decision tool definitions (for the
    // "view tools" dialog)
    if (segs[1] === 'tools' && m === 'GET')
      return { command: 'decision_tools', args: {} };
    // POST /decision/decide — run one structured decision (source "ui")
    if (segs[1] === 'decide' && m === 'POST') {
      const b = body as Record<string, unknown> | null;
      return { command: 'decision_decide', args: { request: b ?? {} } };
    }
    // PUT /decision/enabled — toggle decision support
    if (segs[1] === 'enabled' && m === 'PUT') {
      const b = body as { enabled?: boolean } | null;
      return { command: 'decision_set_enabled', args: { enabled: b?.enabled ?? false } };
    }
    // GET /decision/models — decision model dropdown entries
    if (segs[1] === 'models' && m === 'GET')
      return { command: 'decision_list_models', args: {} };
    // POST /decision/select-model — persist the selection
    if (segs[1] === 'select-model' && m === 'POST') {
      const b = body as { model?: string } | null;
      return { command: 'decision_select_model', args: { model: b?.model ?? '' } };
    }
    // POST /decision/download-model — background download (same machinery as
    // embedding models; progress on rag://model-download).
    if (segs[1] === 'download-model' && m === 'POST') {
      const b = body as { model?: string; source?: string } | null;
      return {
        command: 'decision_download_model',
        args: { model: b?.model ?? '', source: b?.source ?? null },
      };
    }
    // GET /decision/download-status?model= — progress snapshot
    if (segs[1] === 'download-status' && m === 'GET') {
      const qsi = endpoint.indexOf('?');
      const qs = qsi >= 0 ? new URLSearchParams(endpoint.slice(qsi + 1)) : new URLSearchParams();
      return { command: 'decision_download_status', args: { model: qs.get('model') ?? '' } };
    }
    // POST /decision/download-cancel — cancel a running download
    if (segs[1] === 'download-cancel' && m === 'POST') {
      const b = body as { model?: string } | null;
      return { command: 'decision_download_cancel', args: { model: b?.model ?? '' } };
    }
    // GET /decision/history?limit&offset — request history, newest first
    if (segs[1] === 'history' && segs.length === 2 && m === 'GET') {
      const qsi = endpoint.indexOf('?');
      const qs = qsi >= 0 ? new URLSearchParams(endpoint.slice(qsi + 1)) : new URLSearchParams();
      // Number('abc') is NaN, which fails serde's Option<i64> deserialization
      // and surfaces a raw error instead of the backend default — fall back
      // to null (→ backend unwrap_or defaults) for non-finite values.
      const num = (k: string): number | null => {
        if (qs.get(k) == null) return null;
        const n = Number(qs.get(k));
        return Number.isFinite(n) ? n : null;
      };
      return {
        command: 'decision_history_list',
        args: { limit: num('limit'), offset: num('offset') },
      };
    }
    // GET /decision/history/count — total rows (pagination footer). Must be
    // matched before the /decision/history/:id branch.
    if (segs[1] === 'history' && segs.length === 3 && segs[2] === 'count' && m === 'GET')
      return { command: 'decision_history_count', args: {} };
    // GET /decision/history/:id — one entry
    if (segs[1] === 'history' && segs.length === 3 && m === 'GET')
      return { command: 'decision_history_get', args: { id: decodeURIComponent(segs[2]) } };
    // DELETE /decision/history — clear all (exact path only: a deeper path
    // such as a future DELETE /decision/history/:id must NOT fall through to
    // the clear-all command).
    if (segs[1] === 'history' && segs.length === 2 && m === 'DELETE')
      return { command: 'decision_history_clear', args: {} };
  }

  // GET /admin/tools-docs — admin MCP tool catalog (documentation command, T5.3)
  if (segs[0] === 'admin' && segs[1] === 'tools-docs' && m === 'GET')
    return { command: 'admin_tools_docs', args: {} };
  if (segs[0] === 'rag') {
    // GET /rag/status — runtime status (switch state)
    if (segs[1] === 'status' && m === 'GET')
      return { command: 'rag_status', args: {} };
    // POST /rag/toggle — enable/disable RAG (blocks until ready on enable)
    if (segs[1] === 'toggle' && m === 'POST') {
      const b = body as { enabled?: boolean } | null;
      return { command: 'rag_toggle', args: { enabled: b?.enabled ?? false } };
    }
    // GET /rag/settings — search weights + max results
    if (segs[1] === 'settings' && m === 'GET')
      return { command: 'get_rag_settings', args: {} };
    // GET /rag/model-limits — model context window (tokens), to cap chunk_size
    if (segs[1] === 'model-limits' && m === 'GET')
      return { command: 'rag_model_limits', args: {} };
    // GET /rag/tools — app-level RAG tool definitions (for the "view tools" dialog)
    if (segs[1] === 'tools' && m === 'GET')
      return { command: 'rag_tools', args: {} };
    // PUT /rag/settings — persist search settings
    if (segs[1] === 'settings' && m === 'PUT')
      return { command: 'save_rag_settings', args: { settings: body } };
    // POST /rag/docs/history/list — doc history version list (newest first)
    if (segs[1] === 'docs' && segs[2] === 'history' && segs[3] === 'list' && m === 'POST') {
      const b = body as { docId?: string } | null;
      return { command: 'list_rag_doc_history', args: { docId: b?.docId ?? '' } };
    }
    // POST /rag/docs/history/get — read one historical version's content
    if (segs[1] === 'docs' && segs[2] === 'history' && segs[3] === 'get' && m === 'POST') {
      const b = body as { docId?: string; version?: number } | null;
      return { command: 'get_rag_doc_history', args: { docId: b?.docId ?? '', version: b?.version ?? 0 } };
    }
    // POST /rag/docs/history/delete — batch-delete historical versions
    if (segs[1] === 'docs' && segs[2] === 'history' && segs[3] === 'delete' && m === 'POST') {
      const b = body as { docId?: string; versions?: number[] } | null;
      return { command: 'delete_rag_doc_history', args: { docId: b?.docId ?? '', versions: b?.versions ?? [] } };
    }
    // POST /rag/docs/history/restore — B13/T14.3 设为主版本（当前入史 + 历史上台）
    if (segs[1] === 'docs' && segs[2] === 'history' && segs[3] === 'restore' && m === 'POST') {
      const b = body as { docId?: string; version?: number } | null;
      return {
        command: 'restore_rag_doc_history',
        args: { docId: b?.docId ?? '', version: b?.version ?? 0 },
      };
    }
    // POST /rag/docs/history/diff — diff two versions (toVersion omitted = current)
    if (segs[1] === 'docs' && segs[2] === 'history' && segs[3] === 'diff' && m === 'POST') {
      const b = body as { docId?: string; fromVersion?: number; toVersion?: number } | null;
      return {
        command: 'diff_rag_doc_history',
        args: { docId: b?.docId ?? '', fromVersion: b?.fromVersion ?? 0, toVersion: b?.toVersion },
      };
    }
    // POST /rag/search — similarity search (optional tag filter)
    if (segs[1] === 'search' && m === 'POST') {
      const b = body as { query?: string; tags?: string[] } | null;
      return {
        command: 'rag_search_command',
        args: { query: b?.query ?? '', tags: b?.tags ?? [] },
      };
    }
    // POST /rag/tags/search — list/search distinct tags (optional search_key)
    if (segs[1] === 'tags' && segs[2] === 'search' && m === 'POST') {
      const b = body as { searchKey?: string[] } | null;
      return { command: 'rag_tag_search', args: { searchKey: b?.searchKey ?? [] } };
    }
    // POST /rag/tags/search-paged — paginated tag search for the searchable
    // dropdowns. SQL-level LIKE + LIMIT/OFFSET; returns {items,total,page,pageSize}.
    if (segs[1] === 'tags' && segs[2] === 'search-paged' && m === 'POST') {
      const b = body as { searchKey?: string; page?: number; pageSize?: number } | null;
      return {
        command: 'rag_tag_search_paged',
        args: { searchKey: b?.searchKey ?? '', page: b?.page ?? 0, pageSize: b?.pageSize ?? 50 },
      };
    }
    // POST /rag/docs/search-paged - paginated doc search for the file list's
    // toolbar (name substring + ANY-match tag filter). SQL-level filtering
    // over the rag_docs mirror; returns {items,total,page,pageSize}.
    if (segs[1] === 'docs' && segs[2] === 'search-paged' && m === 'POST') {
      const b = body as { searchKey?: string; tags?: string[]; page?: number; pageSize?: number } | null;
      return {
        command: 'rag_doc_search_paged',
        args: { searchKey: b?.searchKey ?? '', tags: b?.tags ?? [], page: b?.page ?? 0, pageSize: b?.pageSize ?? 50 },
      };
    }
    // POST /rag/docs/set-tags — set a document's tag list (re-indexes)
    if (segs[1] === 'docs' && segs[2] === 'set-tags' && m === 'POST') {
      const b = body as { id?: string; tags?: string[] } | null;
      return { command: 'set_rag_tags', args: { id: b?.id ?? '', tags: b?.tags ?? [] } };
    }
    // GET /rag/excluded-paths — the exclusion registry (paths the update
    // pipeline ignores). Backs the import dialog's ban toggles + doc badges.
    if (segs[1] === 'excluded-paths' && m === 'GET')
      return { command: 'list_rag_excluded_paths', args: {} };
    // POST /rag/excluded-paths/set — replace the registry wholesale (the
    // import dialog persists its dialog-local diff in one call).
    if (segs[1] === 'excluded-paths' && segs[2] === 'set' && m === 'POST') {
      const b = body as { paths?: string[] } | null;
      return { command: 'set_rag_excluded_paths', args: { paths: b?.paths ?? [] } };
    }
    // GET /rag/git-clone-dir?url=… — the persistent clone dir for a git
    // source (the tree view's per-source exclude button registry entry).
    if (segs[1] === 'git-clone-dir' && m === 'GET') {
      const q = new URLSearchParams(endpoint.split('?')[1] || '');
      return { command: 'get_rag_git_clone_dir', args: { url: q.get('url') ?? '' } };
    }
    // POST /rag/source-alias — set/clear a folder/git source's display alias
    // (the tree view's per-source rename button).
    if (segs[1] === 'source-alias' && m === 'POST') {
      const b = body as { kind?: string; identity?: string; alias?: string } | null;
      return {
        command: 'set_rag_source_alias',
        args: { kind: b?.kind ?? '', identity: b?.identity ?? '', alias: b?.alias ?? '' },
      };
    }
    // POST /rag/open-location — reveal a doc's file in the OS file manager
    // (target: "source" = original file, default/omitted = content file)
    if (segs[1] === 'open-location' && m === 'POST') {
      const b = body as { id?: string; target?: string } | null;
      return { command: 'open_rag_file_location', args: { id: b?.id ?? '', target: b?.target } };
    }
    // POST /rag/open-source-file — open a doc's ORIGINAL source file with the
    // OS default application ("view source file" for PDF/Office/image docs)
    if (segs[1] === 'open-source-file' && m === 'POST') {
      const b = body as { id?: string } | null;
      return { command: 'open_rag_doc_source_file', args: { id: b?.id ?? '' } };
    }
    // POST /rag/open-history-source — open one HISTORY version's archived RAW
    // original ("查看源文件" in the history detail dialog)
    if (segs[1] === 'open-history-source' && m === 'POST') {
      const b = body as { docId?: string; version?: number } | null;
      return {
        command: 'open_rag_doc_history_source',
        args: { docId: b?.docId ?? '', version: b?.version ?? 0 },
      };
    }
    // POST /rag/open-history-location — reveal one HISTORY version's archived
    // files in the file manager ("文件跳转" in the history dialog)
    if (segs[1] === 'open-history-location' && m === 'POST') {
      const b = body as { docId?: string; version?: number } | null;
      return {
        command: 'open_rag_doc_history_location',
        args: { docId: b?.docId ?? '', version: b?.version ?? 0 },
      };
    }
    // POST /rag/reindex-all — re-embed every doc with the currently-loaded
    // model (after a model swap recreated the vector table). Emits progress
    // events; returns the count of docs re-embedded.
    if (segs[1] === 'reindex-all' && m === 'POST') {
      return { command: 'rag_reindex_all', args: {} };
    }
    // GET /rag/models - list available model sizes (ready / downloadable).
    if (segs[1] === 'models' && m === 'GET')
      return { command: 'rag_list_models', args: {} };
    // GET /rag/ocr-status - OCR capability probe (upload dialog pre-flight +
    // the OCR-missing failure dialog). Linux tesseract probe is cached.
    if (segs[1] === 'ocr-status' && m === 'GET')
      return { command: 'get_ocr_status', args: {} };
    // GET /rag/model - the currently-selected model size (or null).
    if (segs[1] === 'model' && m === 'GET')
      return { command: 'rag_current_model', args: {} };
    // POST /rag/select-model - persist + auto-restart RAG with the new model.
    if (segs[1] === 'select-model' && m === 'POST') {
      const b = body as { size?: string } | null;
      return { command: 'rag_select_model', args: { size: b?.size ?? '' } };
    }
    // POST /rag/download-model - start a BACKGROUND model download (selected
    // or first downloadUrls source; temp model.gguf.downloadtemp renamed on
    // success).
    if (segs[1] === 'download-model' && m === 'POST') {
      const b = body as { size?: string; source?: string } | null;
      return {
        command: 'rag_download_model',
        args: { size: b?.size ?? '', source: b?.source ?? null },
      };
    }
    // GET /rag/download-status?size= - in-memory progress snapshot of a
    // background model download (null when none / expired done snapshot).
    if (segs[1] === 'download-status' && m === 'GET') {
      const qsi = endpoint.indexOf('?');
      const qs = qsi >= 0 ? new URLSearchParams(endpoint.slice(qsi + 1)) : new URLSearchParams();
      return { command: 'rag_model_download_status', args: { size: qs.get('size') ?? '' } };
    }
    // POST /rag/download-cancel - cancel a running background model download.
    if (segs[1] === 'download-cancel' && m === 'POST') {
      const b = body as { size?: string } | null;
      return { command: 'rag_model_download_cancel', args: { size: b?.size ?? '' } };
    }
    // POST /rag/open-model-dir - open a model size's directory in the OS
    // file manager; returns the opened path.
    if (segs[1] === 'open-model-dir' && m === 'POST') {
      const b = body as { size?: string } | null;
      return { command: 'rag_open_model_dir', args: { size: b?.size ?? '' } };
    }
    // POST /rag/docs/pick — OS multi-file picker (plain-text), returns paths
    if (segs[1] === 'docs' && segs[2] === 'pick' && m === 'POST')
      return { command: 'pick_rag_files', args: {} };
    // POST /rag/docs/pick-folder — OS folder picker; backend scans the folder
    // (recursive=true walks all descendant dirs, skipping dev dirs/hidden/
    // symlinks, capped; false = immediate file children only) and returns a
    // grouped candidate list for the Upload dialog's tree view.
    if (segs[1] === 'docs' && segs[2] === 'pick-folder' && m === 'POST') {
      const b = body as { recursive?: boolean } | null;
      return { command: 'pick_rag_folder', args: { recursive: b?.recursive ?? false } };
    }
    // POST /rag/pick-git — Git data source: clone/pull the repo (optional
    // username/password for auth) and scan the clone dir, returning the same
    // grouped scan shape as the folder picker. GIT_AUTH_REQUIRED-prefixed
    // errors are shown inline in the Git form (advanced section auto-expands).
    if (segs[1] === 'pick-git' && m === 'POST') {
      const b = body as { url?: string; branch?: string; username?: string; password?: string; depth?: number } | null;
      return {
        command: 'pick_rag_git_repo',
        args: {
          url: b?.url ?? '',
          branch: b?.branch ?? null,
          username: b?.username ?? null,
          password: b?.password ?? null,
          depth: b?.depth ?? 1,
        },
      };
    }
    // POST /rag/cancel-git-pick — cancel an in-flight git pick/clone.
    if (segs[1] === 'cancel-git-pick' && m === 'POST') {
      const b = body as { url?: string } | null;
      return { command: 'cancel_rag_git_pick', args: { url: b?.url ?? '' } };
    }
    // POST /rag/import-session/begin|end — bracket the frontend upload loop.
    // While the session is active the backend defers git-source refreshes +
    // the auto-update tick (no clone-swap racing per-file imports) and can
    // request a cancel when the window is closed mid-import.
    if (segs[1] === 'import-session' && m === 'POST') {
      return {
        command: segs[2] === 'end' ? 'end_rag_import_session' : 'begin_rag_import_session',
        args: {},
      };
    }
    // POST /rag/docs/upload — upload a single file by disk path (backend reads
    // bytes from disk + detects encoding; no base64/JSON byte transfer). `method`
    // selects the import method: "symlink" (default — record original_path, no
    // copy) or "copy". `source` carries data-source provenance (file/folder/git).
    if (segs[1] === 'docs' && segs[2] === 'upload' && m === 'POST') {
      const b = body as { filePath?: string; tags?: string[]; method?: string; source?: unknown } | null;
      return {
        command: 'upload_rag_doc',
        args: {
          filePath: b?.filePath ?? '',
          tags: b?.tags ?? [],
          method: b?.method ?? 'symlink',
          source: b?.source ?? null,
        },
      };
    }
    // POST /rag/docs/delete - delete a doc + its vector records (symlink docs
    // keep the original file untouched).
    if (segs[1] === 'docs' && segs[2] === 'delete' && m === 'POST') {
      const b = body as { id?: string } | null;
      return { command: 'delete_rag_doc', args: { id: b?.id ?? '' } };
    }
    // POST /rag/docs/update - replace a doc's content + meta + vectors by id.
    // mode="original" re-reads the recorded original_path; mode="file" reads a
    // freshly-picked filePath (which then becomes the recorded original_path).
    if (segs[1] === 'docs' && segs[2] === 'update' && m === 'POST') {
      const b = body as { id?: string; mode?: string; filePath?: string } | null;
      return {
        command: 'update_rag_doc',
        args: {
          id: b?.id ?? '',
          mode: b?.mode ?? 'file',
          filePath: b?.filePath ?? null,
        },
      };
    }
    // POST /rag/docs/check-update - classify the recorded original's state for
    // the per-row UpdateDialog (lost / changed / no-change / legacy-no-path).
    if (segs[1] === 'docs' && segs[2] === 'check-update' && m === 'POST') {
      const b = body as { id?: string } | null;
      return { command: 'check_rag_update', args: { id: b?.id ?? '' } };
    }
    // POST /rag/docs/batch-preview - aggregate counts for the confirm dialog.
    if (segs[1] === 'docs' && segs[2] === 'batch-preview' && m === 'POST') {
      return { command: 'preview_batch_update', args: {} };
    }
    // GET /rag/git-errors - last recorded git-source refresh failures (no
    // network I/O). Backs the progress dialog's warning icon.
    if (segs[1] === 'git-errors' && m === 'GET') {
      return { command: 'get_git_source_errors', args: {} };
    }
    // POST /rag/docs/batch-update - kick off the background re-index pass.
    if (segs[1] === 'docs' && segs[2] === 'batch-update' && m === 'POST') {
      return { command: 'batch_update_rag_docs', args: {} };
    }
    // POST /rag/source-update — source-level manual update (the tree view's
    // per-source refresh button): git force-refresh + scoped sync + scoped
    // md5 re-index. Shares the batch flow's progress events + running guard.
    // ⚠️ Must require segs.length === 2 — otherwise this branch also swallows
    // /rag/source-update/preview (segs[1] is still 'source-update') and the
    // preview call would EXECUTE the update and return [added,removed,updated],
    // leaving the confirm dialog counts undefined/blank.
    if (segs[1] === 'source-update' && segs.length === 2 && m === 'POST') {
      const b = body as { kind?: string; url?: string; root?: string } | null;
      return {
        command: 'refresh_rag_source',
        args: { kind: b?.kind ?? '', url: b?.url ?? null, root: b?.root ?? null },
      };
    }
    // POST /rag/source-update/preview — source-scoped batch preview (the
    // confirm dialog counts for the per-source refresh button).
    if (segs[1] === 'source-update' && segs[2] === 'preview' && m === 'POST') {
      const b = body as { kind?: string; url?: string; root?: string } | null;
      return {
        command: 'preview_rag_source_update',
        args: { kind: b?.kind ?? '', url: b?.url ?? null, root: b?.root ?? null },
      };
    }
    // GET /rag/docs/:id — full document (with content)
    if (segs[1] === 'docs' && m === 'GET' && segs.length === 3)
      return { command: 'get_rag_doc', args: { id: decodeURIComponent(segs[2]) } };
    // POST /rag/docs/get-paged - paged doc-detail read for the View dialog
    // (offsetBytes skipped, limitBytes returned; 0 limit = configured page
    // size). Returns truncated/nextOffset/contentTotalBytes for "load more".
    if (segs[1] === 'docs' && segs[2] === 'get-paged' && m === 'POST') {
      const b = body as { id?: string; offsetBytes?: number; limitBytes?: number } | null;
      return {
        command: 'get_rag_doc_paged',
        args: {
          id: b?.id ?? '',
          offsetBytes: b?.offsetBytes ?? 0,
          limitBytes: b?.limitBytes ?? 0,
        },
      };
    }
    // POST /rag/docs/chunks - a document's chunks (index + text) for the
    // "view chunks" dialog (RAG must be enabled; chunks live in lancedb).
    if (segs[1] === 'docs' && segs[2] === 'chunks' && m === 'POST') {
      const b = body as { id?: string } | null;
      return { command: 'get_rag_chunks', args: { id: b?.id ?? '' } };
    }
    // POST /rag/docs/chunks-paged - paginated chunks (offset skipped, pageSize
    // returned + total) for the scroll-to-load-more "view chunks" dialog.
    if (segs[1] === 'docs' && segs[2] === 'chunks-paged' && m === 'POST') {
      const b = body as { id?: string; offset?: number; pageSize?: number } | null;
      return {
        command: 'get_rag_chunks_paged',
        args: { id: b?.id ?? '', offset: b?.offset ?? 0, pageSize: b?.pageSize ?? 5 },
      };
    }
    // GET /rag/docs — list documents (metadata only)
    if (segs[1] === 'docs' && m === 'GET' && segs.length === 2)
      return { command: 'list_rag_docs', args: {} };

    return { command: '__stub__', args: { __response: { success: false, message: 'Not found' } } };
  }

  throw new Error(`[tauriClient] Unmapped route: ${m} /${p}`);
}

// ---------------------------------------------------------------------------
// Response transformation: Tauri raw results → HTTP-API-compatible shapes
// ---------------------------------------------------------------------------

/**
 * Transform a raw Tauri invoke result into the same JSON shape the HTTP API
 * returns, so the existing frontend code works without modification.
 */
export function transformTauriResponse(command: string, result: unknown): unknown {
  // ── Auth commands ─────────────────────────────────────────────────────────
  if (command === 'login' || command === 'register') {
    const t = result as {
      token: string;
      userId: string;
      username: string;
      role: string;
      permissions?: string[];
    } | null;
    if (!t) return { success: false, message: 'Authentication failed' };
    return {
      success: true,
      token: t.token,
      user: {
        username: t.username,
        isAdmin: t.role === 'admin',
        domainPermissions: t.permissions,
      },
    };
  }
  if (command === 'get_current_user') {
    const u = result as { id: string; username: string; role: string; permissions?: Record<string, string> } | null;
    if (!u) return { success: false, message: 'Not authenticated' };
    return {
      success: true,
      user: {
        username: u.username,
        isAdmin: u.role === 'admin',
        domainPermissions: u.permissions,
      },
    };
  }
  if (command === 'logout' || command === 'change_password') {
    return { success: true };
  }

  // ── Smart Routing commands: map desktop shapes into the origin panel API ──
  if (command === 'smart_routing_performance') {
    const r = (result ?? {}) as {
      serverRows?: number; toolRows?: number; totalRows?: number;
    };
    // Desktop command returns row totals; per-server breakdown arrives via a
    // follow-up status call in the service layer when available.
    return {
      success: true,
      data: {
        enabled: true,
        reindexing: false,
        config: { provider: 'local', model: null, configuredDimensions: null },
        database: { connected: true, healthy: true, lastError: null },
        vectorStore: {
          available: true,
          totalRows: r.totalRows ?? 0,
          toolRows: r.toolRows ?? 0,
          serverRows: r.serverRows ?? 0,
          distinctServers: r.serverRows ?? 0,
          dimensions: null,
          byModel: [],
          byServer: [],
          oldestUpdatedAt: null,
          newestUpdatedAt: null,
        },
        coverage: {
          totalServers: r.serverRows ?? 0,
          connectedServers: r.serverRows ?? 0,
          personalCredentialServers: 0,
          indexedServers: r.serverRows ?? 0,
          missingIndexServerCount: 0,
          missingIndexServers: [],
        },
      },
    };
  }
  if (command === 'smart_routing_reindex') {
    const n = typeof result === 'number' ? result : 0;
    return {
      success: true,
      data: {
        syncedServers: n,
        failedServers: 0,
        skippedServers: 0,
        totalTools: n,
        results: [],
      },
    };
  }
  if (command === 'smart_routing_status') {
    return { success: true, data: result };
  }
  // smart_routing_search now returns a SmartSearchResponse envelope
  // (items/total/unmatchedTags/unmatchedServers/availableTags, camelCase serde).
  if (command === 'smart_routing_search') {
    return { success: true, data: result };
  }
  // get_server_oauth_status returns a plain status string.
  if (command === 'get_server_oauth_status') {
    return { success: true, data: { status: result } };
  }

  // ── Void-return commands ──────────────────────────────────────────────────
  // NOTE: commands returning Option<T> (get_server, get_market_server, ...)
  // must NOT hit this generic null-success fallback — a null here means
  // "not found" and must surface as a failure. Those are handled explicitly
  // below (and in their own branches), so intercept them first.
  if (result === null || result === undefined) {
    // All Result<Option<T>, String> commands: a null result must surface as a
  // not-found FAILURE, not {success:true} with no data (stale-list opens
  // rendered empty dialogs instead of "no longer exists" errors).
  const optionCommands = [
    'get_server',
    'get_market_server',
    'get_rag_doc',
    'get_rag_doc_paged',
    'get_rag_chunks',
    'get_rag_chunks_paged',
    'get_builtin_prompt',
    'get_builtin_resource',
  ];
    if (optionCommands.includes(command)) {
      return { success: false, message: 'Server not found' };
    }
    return { success: true };
  }

  // ── Config commands ───────────────────────────────────────────────────────
  // get_public_config returns { skipAuth, permissions } — wrap in success envelope
  if (command === 'get_public_config') {
    return { success: true, data: result };
  }
  // get_settings returns { systemConfig, bearerKeys } already – just wrap in success envelope
  if (command === 'get_settings') {
    return { success: true, data: result };
  }
  if (command === 'get_system_config' || command === 'update_system_config') {
    return { success: true, data: { systemConfig: result } };
  }

  // ── User list: map role → isAdmin ─────────────────────────────────────────
  if (command === 'list_users') {
    const arr = result as Array<{ id: string; username: string; role: string; createdAt: string }>;
    const users = arr.map(u => ({ ...u, isAdmin: u.role === 'admin' }));
    return { success: true, data: users, total: users.length, page: 1, pageSize: users.length };
  }
  // update_user returns { ...UserInfo, token? } — token present when the
  // caller renamed their own account (session must swap to the fresh JWT).
  if (command === 'update_user') {
    const r = result as { username: string; role: string; token?: string };
    return {
      success: true,
      data: { ...r, isAdmin: r.role === 'admin' },
      token: r.token,
    } as { success: true; data: unknown; token?: string };
  }

  // ── Server commands: Rust ServerInfo { config, status: obj, tools }
  //    → Frontend Server { name, status: string, tools, config, enabled }
  const toFrontendServer = (si: Record<string, unknown>) => {
    const cfg = si.config as Record<string, unknown> | undefined;
    const st = si.status as Record<string, unknown> | undefined;
    // OAuth (v1.1.1004): a connect failure whose message marks a pending
    // authorization surfaces as the oauth_required status (StatusDot renders
    // a warn badge + the ServerCard OAuth action button becomes available).
    const oauthPending = typeof st?.error === 'string'
      && st.error.includes('OAuth authorization is pending');
    return {
      name: cfg?.name ?? st?.name ?? '',
      status: oauthPending
        ? 'oauth_required'
        : st?.starting
          ? 'connecting'
          : st?.connected
            ? 'connected'
            : 'disconnected',
      error: st?.error ?? null,
      recovery: (si.recovery as { attempts: number; lastAttemptAt?: string; nextAttemptAt?: string } | undefined) ?? undefined,
      version: (st?.serverVersion as string | undefined) ?? undefined,
      protocolVersion: (st?.protocolVersion as string | undefined) ?? undefined,
      capabilitySummary: (st?.capabilitySummary as CapabilitySummary | undefined) ?? undefined,
      tools: si.tools ?? [],
      prompts: si.prompts ?? [],
      resources: si.resources ?? [],
      // Rust 把 hiddenValues 挂在 ServerInfo 顶层（models/server.rs），而
      // ServerForm 按 config.hiddenValues 读取保留行——不合并会导致隐藏键
      // 在编辑表单里无行可依、下一次保存被静默删除。
      config: cfg && si.hiddenValues !== undefined
        ? { ...cfg, hiddenValues: si.hiddenValues }
        : cfg,
      enabled: cfg?.enabled ?? true,
    };
  };
  if (command === 'list_servers') {
    const servers = (result as Record<string, unknown>[]).map(toFrontendServer);
    return { success: true, data: servers, total: servers.length, page: 1, pageSize: servers.length };
  }
  if (command === 'get_server') {
    if (!result) return { success: false, message: 'Server not found' };
    return { success: true, data: toFrontendServer(result as Record<string, unknown>) };
  }
  if (command === 'add_server' || command === 'update_server') {
    return { success: true, data: toFrontendServer(result as Record<string, unknown>) };
  }
  // search_servers returns a Rust ServerPage { items: ServerInfo[], total, page,
  // pageSize }. Map each ServerInfo → frontend Server (same as list_servers) so
  // ServerCard gets the flat { name, status: string, tools, config, enabled }
  // shape it expects; otherwise server.status is a raw ServerStatus object and
  // renders as "[object Object]" in the status cell.
  if (command === 'search_servers') {
    const r = result as { items?: unknown[]; total?: number; page?: number; pageSize?: number } | null;
    const items = (r?.items ?? []).map((si) => toFrontendServer(si as Record<string, unknown>));
    return {
      success: true,
      data: { items, total: r?.total ?? items.length, page: r?.page ?? 1, pageSize: r?.pageSize ?? items.length },
      total: r?.total ?? items.length,
      page: r?.page ?? 1,
      pageSize: r?.pageSize ?? items.length,
    };
  }
  if (command === 'delete_server' || command === 'toggle_server' || command === 'reload_server') {
    return { success: true };
  }
  // check_stdio_updates returns { checked } — expose the count at the top level
  // (not nested under data) so the frontend can read result.checked directly.
  if (command === 'check_stdio_updates') {
    const r = result as { checked?: number } | null;
    return { success: true, checked: (r?.checked as number) ?? 0 };
  }

  // ── Paginated search pages (Rust *Page { items, total, page, pageSize }) ──
  // These come back already camelCased and shape-compatible with the frontend
  // *Page types, so they'd also survive the generic-object fallback below. We
  // branch explicitly anyway (defensive defaults + identical handling for all)
  // so a future nested-shape change here is caught at one place rather than
  // silently leaking a raw object into a list cell (see the search_servers fix).
  if (
    command === 'search_groups' ||
    command === 'search_builtin_prompts' ||
    command === 'search_builtin_resources' ||
    command === 'search_skills' ||
    command === 'rag_doc_search_paged' ||
    command === 'rag_tag_search_paged'
  ) {
    const r = result as { items?: unknown[]; total?: number; page?: number; pageSize?: number } | null;
    const items = r?.items ?? [];
    return {
      success: true,
      data: { items, total: r?.total ?? items.length, page: r?.page ?? 0, pageSize: r?.pageSize ?? items.length },
    };
  }
  // get_rag_chunks_paged returns RagChunkPage { items, total, offset, pageSize }
  // — same camelCase passthrough, but with an offset (0-based chunk index)
  // instead of a page number.
  if (command === 'get_rag_chunks_paged') {
    const r = result as { items?: unknown[]; total?: number; offset?: number; pageSize?: number } | null;
    const items = r?.items ?? [];
    return {
      success: true,
      data: {
        items,
        total: r?.total ?? items.length,
        offset: r?.offset ?? 0,
        pageSize: r?.pageSize ?? items.length,
      },
    };
  }

  // ── Activity log commands ─────────────────────────────────────────────────
  if (command === 'get_activity_available') {
    return { success: true, data: result };
  }
  if (command === 'get_activity_filters') {
    const arr = Array.isArray(result) ? result : [];
    return { success: true, data: arr };
  }
  if (command === 'get_activity_stats') {
    const r = result as Record<string, unknown> | null;
    if (!r) return { success: true, data: { totalCalls: 0, successCount: 0, errorCount: 0, avgDuration: 0 } };
    return {
      success: true,
      data: {
        totalCalls: (r.total as number) ?? 0,
        successCount: (r.success as number) ?? 0,
        errorCount: (r.error as number) ?? 0,
        avgDuration: Math.round((r.avgDuration as number) ?? 0),
      },
    };
  }
  if (command === 'cleanup_activity_logs') {
    const r = result as Record<string, unknown> | null;
    return {
      success: true,
      data: {
        deletedCount: (r?.deletedCount as number) ?? 0,
        cutoffDate: (r?.cutoffDate as string) ?? '',
      },
    };
  }
  if (command === 'get_tool_activities') {
    const r = result as { data: unknown[]; page: number; pageSize: number; total: number } | null;
    if (!r) return { success: true, data: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 1, hasNextPage: false, hasPrevPage: false } };
    const totalPages = Math.max(1, Math.ceil(r.total / (r.pageSize || 20)));
    // Transform backend camelCase fields to frontend expected format
    const activities = ((r.data || []) as Record<string, unknown>[]).map((e) => ({
      id: e.id,
      createdAt: e.createdAt,
      server: e.server,
      tool: e.tool,
      duration: (e.durationMs as number) ?? 0,  // durationMs → duration
      status: e.status,
      input: typeof e.input === 'string' ? e.input : JSON.stringify(e.input),
      output: typeof e.output === 'string' ? e.output : JSON.stringify(e.output),
      group: e.groupName,        // groupName → group
      username: e.username,
      keyId: e.keyId,
      keyName: e.keyName,
      sourceIp: e.sourceIp,
      errorMessage: e.errorMessage,
    }));
    return {
      success: true,
      data: activities,
      pagination: {
        page: r.page,
        limit: r.pageSize,
        total: r.total,
        totalPages,
        hasNextPage: r.page < totalPages,
        hasPrevPage: r.page > 1,
      },
    };
  }
  if (command === 'clear_tool_activities') {
    const r = result as Record<string, unknown> | null;
    return { success: true, data: { deletedCount: (r?.deletedCount as number) ?? 0 } };
  }
  if (command === 'get_activity_filter_options') {
    const r = result as Record<string, unknown> | null;
    if (!r) return { success: true, data: { options: [], total: 0, page: 1, pageSize: 50 } };
    return {
      success: true,
      data: {
        options: (r.options as string[]) ?? [],
        total: (r.total as number) ?? 0,
        page: (r.page as number) ?? 1,
        pageSize: (r.pageSize as number) ?? 50,
      },
    };
  }

  // ── call_tool: frontend reads response.content directly (not response.data.content)
  if (command === 'call_tool') {
    const r = result as { content?: unknown[]; isError?: boolean } | null;
    if (r?.isError) {
      // Extract detailed error message from content
      const contentArr = r.content ?? [];
      const errorTexts: string[] = [];
      for (const item of contentArr) {
        if (item && typeof item === 'object') {
          const c = item as Record<string, unknown>;
          if (c.type === 'text' && typeof c.text === 'string') {
            errorTexts.push(c.text);
          } else if (typeof c.text === 'string') {
            errorTexts.push(c.text);
          }
        } else if (typeof item === 'string') {
          errorTexts.push(item);
        }
      }
      const detail = errorTexts.length > 0 ? errorTexts.join('\n') : 'Unknown error';
      // Keep structuredContent/_meta so callers can detect MRTR
      // input_required flows and render structured results later.
      return {
        success: false,
        content: contentArr,
        message: detail,
        structuredContent: (r as Record<string, unknown>).structuredContent ?? null,
        _meta: (r as Record<string, unknown>).rawMeta ?? null,
      };
    }
    return {
      success: true,
      content: r?.content ?? [],
      structuredContent: (r as Record<string, unknown>).structuredContent ?? null,
      _meta: (r as Record<string, unknown>).rawMeta ?? null,
    };
  }

  // ── list_tools: keep as plain array (consumers iterate or use .data)
  if (command === 'list_tools') {
    const arr = Array.isArray(result) ? result : [];
    return { success: true, data: arr, total: arr.length };
  }

  // ── get_logs: Rust LogEntry { id, level, message, serverName, createdAt }
  //    → Frontend LogEntry { timestamp, type, source, message, processId }
  if (command === 'get_logs') {
    const arr = Array.isArray(result) ? result : [];
    const logs = arr.map((e: Record<string, unknown>) => ({
      // R43: backend stores "YYYY-MM-DD HH:MM:SS" (space-separated) —
      // WKWebView/JavaScriptCore returns Invalid Date for it (Chromium is
      // lenient). Normalize to ISO before parsing.
      timestamp: e.createdAt
        ? new Date(String(e.createdAt).replace(' ', 'T')).getTime() || Date.now()
        : Date.now(),
      type: (e.level as string) ?? 'info',
      source: (e.serverName as string) ?? 'system',
      message: (e.message as string) ?? '',
      processId: e.id as string,
      ...(e.toolName ? { toolName: e.toolName as string } : {}),
    }));
    return { success: true, data: logs, total: logs.length };
  }

  // ── List commands ─────────────────────────────────────────────────────────
  if (Array.isArray(result)) {
    return { success: true, data: result, total: result.length, page: 1, pageSize: result.length };
  }

  // ── Generic object / scalar ───────────────────────────────────────────────
  return { success: true, data: result };
}

/**
 * Invoke a Tauri command and return an HTTP-API-compatible response object.
 * Commands prefixed with __stub__ never call invoke — they return args.__response directly.
 */
export async function invokeMapped<T>(command: string, args: Record<string, unknown>): Promise<T> {
  if (command === '__stub__') {
    return (args.__response as T) ?? ({ success: true } as T);
  }
  // Batch server add — loop client-side rather than adding a dedicated Rust command
  if (command === '__batch_servers__') {
    const servers = args.servers as Array<{ name: string; config?: Record<string, unknown> }>;
    const results: Array<{ name: string; success: boolean; message?: string }> = [];
    for (const server of servers) {
      try {
        const config = { name: server.name, ...server.config };
        await invoke('add_server', { config });
        results.push({ name: server.name, success: true });
      } catch (e) {
        results.push({ name: server.name, success: false, message: String(e) });
      }
    }
    const successCount = results.filter(r => r.success).length;
    const failureCount = results.length - successCount;
    return { success: true, data: { successCount, failureCount, results } } as T;
  }
  // Batch group import — loop client-side
  if (command === '__batch_groups__') {
    const groups = args.groups as Array<Record<string, unknown>>;
    const results: Array<{ name: string; success: boolean; message?: string }> = [];
    for (const g of groups) {
      const name = String(g?.name ?? '');
      try {
        // Pass the FULL server entries through: GroupImportForm advertises
        // (and previews) the {name, tools, prompts, resources} config format,
        // but collapsing to bare names silently reset every member to
        // "expose all tools" (R17 review). Rust takes Vec<JsonValue>.
        const servers = Array.isArray(g.servers) ? g.servers : [];
        await invoke('add_group', {
          payload: {
            name,
            description: g.description,
            instructions: g.instructions,
            servers,
            visibility: g.visibility,
            sharedWithUsers: g.sharedWithUsers,
            sharedWithUserGroups: g.sharedWithUserGroups,
            skillsDelivery: g.skillsDelivery,
          },
        });
        results.push({ name, success: true });
      } catch (e) {
        results.push({ name, success: false, message: String(e) });
      }
    }
    const successCount = results.filter(r => r.success).length;
    const failureCount = results.length - successCount;
    return { success: true, data: { successCount, failureCount, results } } as T;
  }
  // Group server-membership operations: synthesized via list_groups + update_group
  if (
    command === '__group_add_server__' ||
    command === '__group_remove_server__' ||
    command === '__group_update_servers__'
  ) {
    const id = String(args.id ?? '');
    const groups = (await invoke<Array<Record<string, unknown>>>('list_groups', {})) ?? [];
    const group = groups.find(g => String(g.id) === id || String(g.name) === id);
    if (!group) {
      return { success: false, message: `Group '${id}' not found` } as T;
    }
    const currentServers = Array.isArray(group.servers) ? (group.servers as unknown[]) : [];
    const nameOf = (s: unknown): string =>
      typeof s === 'string' ? s : ((s as { name?: string })?.name ?? '');
    // Preserve the FULL member objects (strings stay strings, config objects
    // keep url/headers/...) — collapsing to bare names silently dropped
    // per-member config when adding/removing a single member.
    let nextServers: unknown[];
    if (command === '__group_add_server__') {
      const sn = String(args.serverName ?? '');
      const exists = currentServers.some(s => nameOf(s) === sn);
      nextServers = exists ? [...currentServers] : sn ? [...currentServers, { name: sn }] : [...currentServers];
    } else if (command === '__group_remove_server__') {
      const sn = String(args.serverName ?? '');
      nextServers = currentServers.filter(s => nameOf(s) !== sn);
    } else {
      // For __group_update_servers__, use the caller-provided full configs
      nextServers = (args.servers as unknown[]) ?? [];
    }
    const payload = {
      name: group.name,
      description: group.description,
      // R17: same serde-default wipe as PUT /groups/:id — membership edits
      // must round-trip the stored instructions AND the access/publication
      // fields (visibility/shares/skillsDelivery were added later).
      instructions: group.instructions,
      servers: nextServers,
      visibility: group.visibility,
      // 保留 undefined（serde None → 归一化为空名单），显式传值则完整 round-trip
      sharedWithUsers: group.sharedWithUsers,
      sharedWithUserGroups: group.sharedWithUserGroups,
      skillsDelivery: group.skillsDelivery,
    };
    try {
      const updated = await invoke<Record<string, unknown>>('update_group', {
        id: String(group.id),
        payload,
      });
      return { success: true, data: updated } as T;
    } catch (e) {
      return { success: false, message: String(e) } as T;
    }
  }
  const raw = await invoke<unknown>(command, args);
  return transformTauriResponse(command, raw) as T;
}

