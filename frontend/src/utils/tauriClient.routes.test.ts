import { describe, expect, it } from 'vitest';
import { mapRestToCommand } from './tauriClient';

describe('mapRestToCommand: public config & auth', () => {
  it('maps GET /public-config', () => {
    expect(mapRestToCommand('GET', '/public-config')).toEqual({
      command: 'get_public_config',
      args: {},
    });
  });

  it('maps login/register/logout/session routes', () => {
    expect(mapRestToCommand('POST', '/auth/login', { u: 1 })).toEqual({
      command: 'login',
      args: { request: { u: 1 } },
    });
    expect(mapRestToCommand('POST', '/auth/login')).toEqual({ command: 'login', args: { request: undefined } });
    expect(
      mapRestToCommand('POST', '/auth/register', { username: 'a', password: 'b' }),
    ).toEqual({ command: 'register', args: { username: 'a', password: 'b' } });
    expect(mapRestToCommand('POST', '/auth/register', null)).toEqual({
      command: 'register',
      args: { username: undefined, password: undefined },
    });
    expect(mapRestToCommand('POST', '/auth/logout')).toEqual({ command: 'logout', args: {} });
    expect(mapRestToCommand('GET', '/auth/user')).toEqual({ command: 'get_current_user', args: {} });
    expect(mapRestToCommand('GET', '/auth/me')).toEqual({ command: 'get_current_user', args: {} });
  });

  it('maps change-password variants', () => {
    expect(
      mapRestToCommand('POST', '/auth/change-password', { currentPassword: 'o', newPassword: 'n' }),
    ).toEqual({ command: 'change_password', args: { oldPassword: 'o', newPassword: 'n' } });
    expect(mapRestToCommand('PUT', '/auth/password', { oldPassword: 'o', newPassword: 'n' })).toEqual({
      command: 'change_password',
      args: { oldPassword: 'o', newPassword: 'n' },
    });
    expect(mapRestToCommand('PUT', '/auth/password', { currentPassword: 'c', newPassword: 'n' })).toEqual({
      command: 'change_password',
      args: { oldPassword: 'c', newPassword: 'n' },
    });
  });
});

describe('mapRestToCommand: servers', () => {
  it('maps list/add and flattens the nested config', () => {
    expect(mapRestToCommand('GET', '/servers')).toEqual({ command: 'list_servers', args: {} });
    expect(mapRestToCommand('GET', '/servers/update-states')).toEqual({
      command: 'list_update_states',
      args: {},
    });
    expect(
      mapRestToCommand('POST', '/servers/dismiss-update-states', { names: ['a', 'b'] }),
    ).toEqual({ command: 'dismiss_update_states', args: { names: ['a', 'b'] } });
    expect(mapRestToCommand('POST', '/servers/dismiss-update-states')).toEqual({
      command: 'dismiss_update_states',
      args: { names: [] },
    });
    expect(
      mapRestToCommand('POST', '/servers', { name: 's', config: { type: 'stdio', command: 'x' } }),
    ).toEqual({ command: 'add_server', args: { config: { name: 's', type: 'stdio', command: 'x' } } });
    expect(mapRestToCommand('POST', '/servers', null)).toEqual({
      command: 'add_server',
      args: { config: { name: undefined } },
    });
  });

  it('maps batch add with a default empty list', () => {
    expect(mapRestToCommand('POST', '/servers/batch', { servers: [{ name: 'a' }] })).toEqual({
      command: '__batch_servers__',
      args: { servers: [{ name: 'a' }] },
    });
    expect(mapRestToCommand('POST', '/servers/batch')).toEqual({
      command: '__batch_servers__',
      args: { servers: [] },
    });
  });

  it('maps per-server CRUD with decoded names', () => {
    expect(mapRestToCommand('GET', '/servers/a%20b')).toEqual({
      command: 'get_server',
      args: { name: 'a b' },
    });
    expect(
      mapRestToCommand('PUT', '/servers/a', { config: { type: 'stdio' }, newName: 'b' }),
    ).toEqual({
      command: 'update_server',
      args: { name: 'a', config: { name: 'b', type: 'stdio' } },
    });
    expect(mapRestToCommand('PUT', '/servers/a', { config: { type: 'stdio' } })).toEqual({
      command: 'update_server',
      args: { name: 'a', config: { name: 'a', type: 'stdio' } },
    });
    expect(mapRestToCommand('DELETE', '/servers/a')).toEqual({
      command: 'delete_server',
      args: { name: 'a' },
    });
  });

  it('maps toggle (PUT and POST), reload and reinstall', () => {
    expect(mapRestToCommand('PUT', '/servers/a/toggle')).toEqual({
      command: 'toggle_server',
      args: { name: 'a' },
    });
    expect(mapRestToCommand('POST', '/servers/a/toggle')).toEqual({
      command: 'toggle_server',
      args: { name: 'a' },
    });
    expect(mapRestToCommand('POST', '/servers/a/reload')).toEqual({
      command: 'reload_server',
      args: { name: 'a' },
    });
    expect(mapRestToCommand('POST', '/servers/a/reinstall')).toEqual({
      command: 'reinstall_server',
      args: { name: 'a' },
    });
  });

  it('maps check-update only on 3-segment paths', () => {
    expect(mapRestToCommand('POST', '/servers/a/check-update')).toEqual({
      command: 'check_server_update',
      args: { name: 'a' },
    });
    // 4-segment paths must not match the check-update branch
    expect(() => mapRestToCommand('POST', '/servers/a/tools/toggle')).toThrow();
    expect(mapRestToCommand('POST', '/servers/check-stdio-updates')).toEqual({
      command: 'check_stdio_updates',
      args: {},
    });
  });

  it('maps server search with defaults', () => {
    expect(
      mapRestToCommand('POST', '/servers/search', {
        search: 'q',
        typeFilter: 'stdio',
        statusFilter: 'on',
        tag: 't',
        page: 2,
        pageSize: 20,
      }),
    ).toEqual({
      command: 'search_servers',
      args: { search: 'q', typeFilter: 'stdio', statusFilter: 'on', tag: 't', page: 2, pageSize: 20 },
    });
    expect(mapRestToCommand('POST', '/servers/search')).toEqual({
      command: 'search_servers',
      args: { search: '', typeFilter: 'custom', statusFilter: 'all', tag: '', page: 1, pageSize: 10 },
    });
  });

  it('maps upstream OAuth connect/disconnect/status', () => {
    expect(mapRestToCommand('POST', '/servers/a/oauth/connect', { challenge: 'c' })).toEqual({
      command: 'oauth_connect',
      args: { serverName: 'a', challenge: 'c' },
    });
    expect(mapRestToCommand('POST', '/servers/a/oauth/connect')).toEqual({
      command: 'oauth_connect',
      args: { serverName: 'a', challenge: null },
    });
    expect(mapRestToCommand('POST', '/servers/a/oauth/disconnect')).toEqual({
      command: 'oauth_disconnect',
      args: { serverName: 'a' },
    });
    expect(mapRestToCommand('GET', '/servers/a/oauth/status')).toEqual({
      command: 'get_server_oauth_status',
      args: { serverName: 'a' },
    });
  });

  it('maps OAuth provider client management', () => {
    expect(mapRestToCommand('GET', '/oauth-clients')).toEqual({
      command: 'list_oauth_clients',
      args: {},
    });
    expect(mapRestToCommand('DELETE', '/oauth-clients/c%201')).toEqual({
      command: 'revoke_oauth_client',
      args: { clientId: 'c 1' },
    });
  });
});

describe('mapRestToCommand: per-server items', () => {
  it('maps the $smart pin with a default of true', () => {
    expect(mapRestToCommand('POST', '/servers/s/tools/t/pin', { pinned: false })).toEqual({
      command: 'set_server_tool_pinned',
      args: { serverName: 's', itemType: 'tool', itemName: 't', pinned: false },
    });
    expect(mapRestToCommand('POST', '/servers/s/tools/t/pin')).toEqual({
      command: 'set_server_tool_pinned',
      args: { serverName: 's', itemType: 'tool', itemName: 't', pinned: true },
    });
    expect(mapRestToCommand('GET', '/servers/s/tools/pins')).toEqual({
      command: 'list_server_tool_pins',
      args: { serverName: 's' },
    });
  });

  it('maps toggle for tools/prompts/resources with a default of true', () => {
    expect(mapRestToCommand('POST', '/servers/s/tools/t/toggle', { enabled: false })).toEqual({
      command: 'toggle_server_item',
      args: { serverName: 's', itemType: 'tool', itemName: 't', enabled: false },
    });
    expect(mapRestToCommand('POST', '/servers/s/prompts/p/toggle')).toEqual({
      command: 'toggle_server_item',
      args: { serverName: 's', itemType: 'prompt', itemName: 'p', enabled: true },
    });
    expect(mapRestToCommand('POST', '/servers/s/resources/r/toggle', { enabled: true })).toEqual({
      command: 'toggle_server_item',
      args: { serverName: 's', itemType: 'resource', itemName: 'r', enabled: true },
    });
  });

  it('maps hidden-params with a default empty array', () => {
    expect(
      mapRestToCommand('PUT', '/servers/s/tools/t/hidden-params', { hiddenParams: ['a'] }),
    ).toEqual({
      command: 'update_server_tool_hidden_params',
      args: { serverName: 's', toolName: 't', hiddenParams: ['a'] },
    });
    expect(mapRestToCommand('PUT', '/servers/s/tools/t/hidden-params', {})).toEqual({
      command: 'update_server_tool_hidden_params',
      args: { serverName: 's', toolName: 't', hiddenParams: [] },
    });
  });

  it('maps description PUT/DELETE/GET for each item type', () => {
    expect(
      mapRestToCommand('PUT', '/servers/s/tools/t/description', { description: 'd' }),
    ).toEqual({
      command: 'update_server_item_description',
      args: { serverName: 's', itemType: 'tool', itemName: 't', description: 'd' },
    });
    expect(mapRestToCommand('PUT', '/servers/s/prompts/p/description')).toEqual({
      command: 'update_server_item_description',
      args: { serverName: 's', itemType: 'prompt', itemName: 'p', description: null },
    });
    expect(mapRestToCommand('DELETE', '/servers/s/resources/r/description')).toEqual({
      command: 'reset_server_item_description',
      args: { serverName: 's', itemType: 'resource', itemName: 'r' },
    });
    expect(mapRestToCommand('GET', '/servers/s/tools/t/description')).toEqual({
      command: 'list_server_item_configs',
      args: { serverName: 's', itemType: 'tool' },
    });
    expect(mapRestToCommand('GET', '/servers/s/prompts/p/description')).toEqual({
      command: 'list_server_item_configs',
      args: { serverName: 's', itemType: 'prompt' },
    });
  });
});

describe('mapRestToCommand: groups', () => {
  it('maps list/search/add/batch', () => {
    expect(mapRestToCommand('GET', '/groups')).toEqual({ command: 'list_groups', args: {} });
    expect(mapRestToCommand('POST', '/groups/search', { searchKey: 'k', page: 1, pageSize: 5 })).toEqual({
      command: 'search_groups',
      args: { searchKey: 'k', page: 1, pageSize: 5 },
    });
    expect(mapRestToCommand('POST', '/groups/search')).toEqual({
      command: 'search_groups',
      args: { searchKey: '', page: 0, pageSize: 50 },
    });
    expect(
      mapRestToCommand('POST', '/groups', { name: 'g', description: 'd', servers: ['a'] }),
    ).toEqual({
      command: 'add_group',
      args: { payload: { name: 'g', description: 'd', servers: ['a'] } },
    });
    expect(mapRestToCommand('POST', '/groups')).toEqual({
      command: 'add_group',
      args: { payload: { name: '', description: undefined, servers: [] } },
    });
    expect(mapRestToCommand('POST', '/groups/batch', { groups: [{ name: 'g' }] })).toEqual({
      command: '__batch_groups__',
      args: { groups: [{ name: 'g' }] },
    });
    expect(mapRestToCommand('POST', '/groups/batch')).toEqual({
      command: '__batch_groups__',
      args: { groups: [] },
    });
    // R26: instructions must survive the mapping (R17 regression guard —
    // dropping it silently cleared user instructions on every save).
    expect(
      mapRestToCommand('POST', '/groups', {
        name: 'g',
        description: 'd',
        instructions: 'inst-post',
        servers: ['a'],
      }),
    ).toEqual({
      command: 'add_group',
      args: { payload: { name: 'g', description: 'd', instructions: 'inst-post', servers: ['a'] } },
    });
  });

  it('maps update/delete and membership ops', () => {
    expect(
      mapRestToCommand('PUT', '/groups/g1', { name: 'n', description: 'd', servers: [{ name: 's' }] }),
    ).toEqual({
      command: 'update_group',
      args: { id: 'g1', payload: { name: 'n', description: 'd', servers: [{ name: 's' }] } },
    });
    // R26: PUT instructions passthrough (R17 regression guard).
    expect(
      mapRestToCommand('PUT', '/groups/g1', {
        name: 'n',
        description: 'd',
        instructions: 'inst-put',
        servers: [],
      }),
    ).toEqual({
      command: 'update_group',
      args: {
        id: 'g1',
        payload: { name: 'n', description: 'd', instructions: 'inst-put', servers: [] },
      },
    });
    expect(mapRestToCommand('DELETE', '/groups/g1')).toEqual({
      command: 'delete_group',
      args: { id: 'g1' },
    });
    expect(mapRestToCommand('POST', '/groups/g%201/servers', { serverName: 's' })).toEqual({
      command: '__group_add_server__',
      args: { id: 'g 1', serverName: 's' },
    });
    expect(mapRestToCommand('POST', '/groups/g1/servers')).toEqual({
      command: '__group_add_server__',
      args: { id: 'g1', serverName: '' },
    });
    expect(mapRestToCommand('PUT', '/groups/g1/servers/batch', { servers: ['a'] })).toEqual({
      command: '__group_update_servers__',
      args: { id: 'g1', servers: ['a'] },
    });
    expect(mapRestToCommand('PUT', '/groups/g1/servers/batch')).toEqual({
      command: '__group_update_servers__',
      args: { id: 'g1', servers: [] },
    });
    expect(mapRestToCommand('DELETE', '/groups/g1/servers/s%201')).toEqual({
      command: '__group_remove_server__',
      args: { id: 'g1', serverName: 's 1' },
    });
  });
});

describe('mapRestToCommand: tools', () => {
  it('maps list and the three call forms', () => {
    expect(mapRestToCommand('GET', '/tools')).toEqual({ command: 'list_tools', args: {} });
    expect(
      mapRestToCommand('POST', '/tools/call/srv', { toolName: 't', arguments: { a: 1 } }),
    ).toEqual({
      command: 'call_tool',
      args: { serverName: 'srv', toolName: 't', arguments: { a: 1 } },
    });
    expect(mapRestToCommand('POST', '/tools/call/srv')).toEqual({
      command: 'call_tool',
      args: { serverName: 'srv', toolName: '', arguments: {} },
    });
    expect(mapRestToCommand('POST', '/tools/srv/t%201', { a: 1 })).toEqual({
      command: 'call_tool',
      args: { serverName: 'srv', toolName: 't 1', arguments: { a: 1 } },
    });
    expect(mapRestToCommand('POST', '/tools/srv/t')).toEqual({
      command: 'call_tool',
      args: { serverName: 'srv', toolName: 't', arguments: {} },
    });
    expect(
      mapRestToCommand('POST', '/tools/call', { serverName: 's', toolName: 't', arguments: {} }),
    ).toEqual({
      command: 'call_tool',
      args: { serverName: 's', toolName: 't', arguments: {} },
    });
    expect(mapRestToCommand('POST', '/tools/call')).toEqual({
      command: 'call_tool',
      args: { serverName: '', toolName: '', arguments: {} },
    });
  });
});

describe('mapRestToCommand: users & settings', () => {
  it('maps user CRUD with role mapping', () => {
    expect(mapRestToCommand('GET', '/users')).toEqual({ command: 'list_users', args: {} });
    expect(mapRestToCommand('POST', '/users', { username: 'u', isAdmin: true })).toEqual({
      command: 'add_user',
      args: { payload: { username: 'u', isAdmin: true, role: 'admin' } },
    });
    expect(mapRestToCommand('POST', '/users', { username: 'u' })).toEqual({
      command: 'add_user',
      args: { payload: { username: 'u', role: 'user' } },
    });
    expect(mapRestToCommand('PUT', '/users/u', { isAdmin: true, newPassword: 'p' })).toEqual({
      command: 'update_user',
      args: { username: 'u', isAdmin: true, newPassword: 'p' },
    });
    expect(mapRestToCommand('DELETE', '/users/u')).toEqual({
      command: 'delete_user',
      args: { username: 'u' },
    });
  });

  it('maps settings and legacy config routes', () => {
    expect(mapRestToCommand('GET', '/settings')).toEqual({ command: 'get_settings', args: {} });
    expect(mapRestToCommand('PUT', '/system-config', { a: 1 })).toEqual({
      command: 'update_system_config',
      args: { config: { a: 1 } },
    });
    expect(mapRestToCommand('GET', '/config')).toEqual({ command: 'get_system_config', args: {} });
    expect(mapRestToCommand('PUT', '/config', { a: 1 })).toEqual({
      command: 'update_system_config',
      args: { config: { a: 1 } },
    });
    expect(mapRestToCommand('POST', '/config/import', { a: 1 })).toEqual({
      command: 'import_settings',
      args: { json: '{"a":1}' },
    });
    expect(mapRestToCommand('GET', '/config/export')).toEqual({
      command: 'export_settings',
      args: {},
    });
  });

  it('maps mcp-settings export with and without serverName', () => {
    expect(mapRestToCommand('GET', '/mcp-settings/export')).toEqual({
      command: 'export_settings',
      args: {},
    });
    expect(mapRestToCommand('GET', '/mcp-settings/export?serverName=s%201')).toEqual({
      command: 'get_server_config_for_copy',
      args: { serverName: 's 1' },
    });
  });
});

describe('mapRestToCommand: logs & bearer keys', () => {
  it('maps log routes with optional search query', () => {
    expect(mapRestToCommand('GET', '/logs')).toEqual({
      command: 'get_logs',
      args: { query: {} },
    });
    expect(mapRestToCommand('GET', '/logs?search=err&pageSize=25')).toEqual({
      command: 'get_logs',
      args: { query: { search: 'err', page: 1, pageSize: 25 } },
    });
    expect(mapRestToCommand('GET', '/logs?search=err&pageSize=bad')).toEqual({
      command: 'get_logs',
      args: { query: { search: 'err', page: 1, pageSize: 200 } },
    });
    expect(mapRestToCommand('GET', '/logs?search=%20%20')).toEqual({
      command: 'get_logs',
      args: { query: {} },
    });
    expect(mapRestToCommand('DELETE', '/logs')).toEqual({ command: 'clear_logs', args: {} });
    expect(mapRestToCommand('GET', '/logs/activity')).toEqual({
      command: 'get_tool_activities',
      args: { page: 1, pageSize: 50 },
    });
    expect(mapRestToCommand('POST', '/logs/cleanup')).toEqual({
      command: 'cleanup_old_logs',
      args: {},
    });
    expect(mapRestToCommand('GET', '/logs/last-cleanup')).toEqual({
      command: 'get_last_cleanup_time',
      args: {},
    });
  });

  it('maps bearer key CRUD', () => {
    expect(mapRestToCommand('GET', '/auth/keys')).toEqual({ command: 'list_bearer_keys', args: {} });
    expect(mapRestToCommand('POST', '/auth/keys', { name: 'k' })).toEqual({
      command: 'create_bearer_key',
      args: { payload: { name: 'k' } },
    });
    expect(mapRestToCommand('PUT', '/auth/keys/7', { enabled: true })).toEqual({
      command: 'update_bearer_key',
      args: { id: '7', payload: { enabled: true } },
    });
    expect(mapRestToCommand('DELETE', '/auth/keys/7')).toEqual({
      command: 'delete_bearer_key',
      args: { id: '7' },
    });
  });
});

describe('mapRestToCommand: builtin prompts & resources', () => {
  it('maps prompt CRUD, search and call', () => {
    expect(mapRestToCommand('POST', '/prompts/search', { searchKey: 'k', filter: 'f', page: 2, pageSize: 9 })).toEqual({
      command: 'search_builtin_prompts',
      args: { searchKey: 'k', filter: 'f', page: 2, pageSize: 9 },
    });
    expect(mapRestToCommand('POST', '/prompts/search')).toEqual({
      command: 'search_builtin_prompts',
      args: { searchKey: '', filter: 'all', page: 0, pageSize: 10 },
    });
    expect(mapRestToCommand('GET', '/prompts/call/p1', { a: 1 })).toEqual({
      command: 'call_builtin_prompt',
      args: { id: 'p1', args: { a: 1 } },
    });
    expect(mapRestToCommand('POST', '/prompts/call')).toEqual({
      command: 'call_builtin_prompt',
      args: { id: '', args: {} },
    });
    expect(mapRestToCommand('GET', '/prompts')).toEqual({ command: 'list_builtin_prompts', args: {} });
    expect(mapRestToCommand('GET', '/prompts/p1')).toEqual({
      command: 'get_builtin_prompt',
      args: { id: 'p1' },
    });
    expect(mapRestToCommand('POST', '/prompts', { body: 1 })).toEqual({
      command: 'create_builtin_prompt',
      args: { payload: { body: 1 } },
    });
    expect(mapRestToCommand('PUT', '/prompts/p1', { body: 1 })).toEqual({
      command: 'update_builtin_prompt',
      args: { id: 'p1', payload: { body: 1 } },
    });
    expect(mapRestToCommand('DELETE', '/prompts/p1')).toEqual({
      command: 'delete_builtin_prompt',
      args: { id: 'p1' },
    });
  });

  it('maps resource CRUD and search', () => {
    expect(mapRestToCommand('POST', '/resources/search')).toEqual({
      command: 'search_builtin_resources',
      args: { searchKey: '', filter: 'all', page: 0, pageSize: 10 },
    });
    expect(mapRestToCommand('GET', '/resources')).toEqual({
      command: 'list_builtin_resources',
      args: {},
    });
    expect(mapRestToCommand('GET', '/resources/r1')).toEqual({
      command: 'get_builtin_resource',
      args: { id: 'r1' },
    });
    expect(mapRestToCommand('POST', '/resources', { b: 1 })).toEqual({
      command: 'create_builtin_resource',
      args: { payload: { b: 1 } },
    });
    expect(mapRestToCommand('PUT', '/resources/r1', { b: 1 })).toEqual({
      command: 'update_builtin_resource',
      args: { id: 'r1', payload: { b: 1 } },
    });
    expect(mapRestToCommand('DELETE', '/resources/r1')).toEqual({
      command: 'delete_builtin_resource',
      args: { id: 'r1' },
    });
  });
});

describe('mapRestToCommand: desktop-unsupported stubs', () => {
  it('stubs MCP HTTP proxy, templates and mcpb upload', () => {
    expect(mapRestToCommand('GET', '/mcp/x')).toEqual({
      command: '__stub__',
      args: { __response: { success: false, message: 'MCP HTTP proxy is not available in desktop mode' } },
    });
    expect(mapRestToCommand('GET', '/templates/x')).toEqual({
      command: '__stub__',
      args: { __response: { success: false, message: 'Configuration templates are not available in desktop mode' } },
    });
    expect(mapRestToCommand('POST', '/mcpb')).toEqual({
      command: '__stub__',
      args: { __response: { success: false, message: 'MCPB upload is not available in desktop mode' } },
    });
    expect(mapRestToCommand('GET', '/users-stats')).toEqual({
      command: '__stub__',
      args: { __response: { success: true, data: { totalUsers: 0, adminUsers: 0 } } },
    });
  });
});

describe('mapRestToCommand: activities', () => {
  it('maps available/filters/filter-options', () => {
    expect(mapRestToCommand('GET', '/activities/available')).toEqual({
      command: 'get_activity_available',
      args: {},
    });
    expect(mapRestToCommand('GET', '/activities/filters')).toEqual({
      command: 'get_activity_filters',
      args: {},
    });
    expect(
      mapRestToCommand('GET', '/activities/filter-options?field=server&search=a&page=2&pageSize=10'),
    ).toEqual({
      command: 'get_activity_filter_options',
      args: { field: 'server', search: 'a', page: 2, pageSize: 10 },
    });
    expect(mapRestToCommand('GET', '/activities/filter-options')).toEqual({
      command: 'get_activity_filter_options',
      args: { field: '', search: null, page: 1, pageSize: 50 },
    });
  });

  it('maps stats with per-field query params and null defaults', () => {
    expect(
      mapRestToCommand('GET', '/activities/stats?server=s&status=ok&tool=t&group=g&keyName=k'),
    ).toEqual({
      command: 'get_activity_stats',
      args: { server: 's', status: 'ok', tool: 't', groupName: 'g', keyName: 'k' },
    });
    expect(mapRestToCommand('GET', '/activities/stats')).toEqual({
      command: 'get_activity_stats',
      args: { server: null, status: null, tool: null, groupName: null, keyName: null },
    });
  });

  it('maps cleanup (before generic DELETE), paged GET, clear and the fallback stub', () => {
    expect(mapRestToCommand('DELETE', '/activities/cleanup?daysOld=7')).toEqual({
      command: 'cleanup_activity_logs',
      args: { daysOld: 7 },
    });
    expect(mapRestToCommand('DELETE', '/activities/cleanup')).toEqual({
      command: 'cleanup_activity_logs',
      args: { daysOld: null },
    });
    expect(mapRestToCommand('GET', '/activities?page=3&pageSize=9')).toEqual({
      command: 'get_tool_activities',
      args: { page: 3, pageSize: 9, server: null, status: null, tool: null, groupName: null, keyName: null },
    });
    expect(mapRestToCommand('GET', '/activities')).toEqual({
      command: 'get_tool_activities',
      args: { page: 1, pageSize: 20, server: null, status: null, tool: null, groupName: null, keyName: null },
    });
    // R26: activityService sends `limit` — the fallback must survive
    // (R19 regression guard: dropping it broke per-page size).
    expect(mapRestToCommand('GET', '/activities?page=2&limit=7')).toEqual({
      command: 'get_tool_activities',
      args: { page: 2, pageSize: 7, server: null, status: null, tool: null, groupName: null, keyName: null },
    });
    expect(mapRestToCommand('DELETE', '/activities')).toEqual({
      command: 'clear_tool_activities',
      args: {},
    });
    expect(mapRestToCommand('POST', '/activities/whatever')).toEqual({
      command: '__stub__',
      args: { __response: { success: false, message: 'Not found' } },
    });
  });
});

describe('mapRestToCommand: market', () => {
  it('maps categories/tags and filtered lists', () => {
    expect(mapRestToCommand('GET', '/market/categories')).toEqual({
      command: 'get_market_categories',
      args: {},
    });
    expect(mapRestToCommand('GET', '/market/tags')).toEqual({
      command: 'get_market_tags',
      args: {},
    });
    expect(mapRestToCommand('GET', '/market/categories/c%201')).toEqual({
      command: 'list_market_servers',
      args: { category: 'c 1' },
    });
    expect(mapRestToCommand('GET', '/market/tags/t1')).toEqual({
      command: 'list_market_servers',
      args: { tag: 't1' },
    });
  });

  it('maps server search/detail/list and the fallback stub', () => {
    expect(mapRestToCommand('GET', '/market/servers/search?query=ab')).toEqual({
      command: 'list_market_servers',
      args: { q: 'ab' },
    });
    expect(mapRestToCommand('GET', '/market/servers/search')).toEqual({
      command: 'list_market_servers',
      args: { q: '' },
    });
    expect(mapRestToCommand('GET', '/market/servers/n1')).toEqual({
      command: 'get_market_server',
      args: { name: 'n1' },
    });
    expect(mapRestToCommand('GET', '/market/servers')).toEqual({
      command: 'list_market_servers',
      args: {},
    });
    expect(mapRestToCommand('POST', '/market/other')).toEqual({
      command: '__stub__',
      args: { __response: { success: true, data: null } },
    });
  });
});

describe('mapRestToCommand: registry', () => {
  it('maps version routes (path and query variants)', () => {
    expect(mapRestToCommand('GET', '/registry/servers/n1/versions')).toEqual({
      command: 'get_registry_server_versions',
      args: { serverName: 'n1' },
    });
    expect(mapRestToCommand('GET', '/registry/servers/versions?serverName=n2')).toEqual({
      command: 'get_registry_server_versions',
      args: { serverName: 'n2' },
    });
    expect(mapRestToCommand('GET', '/registry/servers/version?serverName=n2&version=1.0')).toEqual({
      command: 'get_registry_server_version',
      args: { serverName: 'n2', version: '1.0' },
    });
  });

  it('falls through to list_registry_servers when query params are missing', () => {
    expect(mapRestToCommand('GET', '/registry/servers/versions')).toEqual({
      command: 'list_registry_servers',
      args: { limit: null, cursor: null, search: null },
    });
    expect(mapRestToCommand('GET', '/registry/servers/version?serverName=n2')).toEqual({
      command: 'list_registry_servers',
      args: { limit: null, cursor: null, search: null },
    });
  });

  it('maps the registry list with limit/cursor/search and the fallback stub', () => {
    expect(mapRestToCommand('GET', '/registry/servers?limit=5&cursor=c&search=s')).toEqual({
      command: 'list_registry_servers',
      args: { limit: 5, cursor: 'c', search: 's' },
    });
    expect(mapRestToCommand('GET', '/registry/servers')).toEqual({
      command: 'list_registry_servers',
      args: { limit: null, cursor: null, search: null },
    });
    expect(mapRestToCommand('POST', '/registry/other')).toEqual({
      command: '__stub__',
      args: { __response: { success: true, data: null } },
    });
  });
});

describe('mapRestToCommand: cost / cache / changelog', () => {
  it('maps cost, cache and changelog routes', () => {
    expect(mapRestToCommand('GET', '/cost/servers')).toEqual({ command: 'get_server_costs', args: {} });
    expect(mapRestToCommand('GET', '/cost/groups')).toEqual({ command: 'get_group_costs', args: {} });
    expect(mapRestToCommand('GET', '/cost/other')).toEqual({
      command: '__stub__',
      args: { __response: { success: true, data: [] } },
    });
    expect(mapRestToCommand('POST', '/cache/clear')).toEqual({ command: 'clear_cache', args: {} });
    expect(mapRestToCommand('GET', '/changelog')).toEqual({
      command: '__stub__',
      args: { __response: { success: true, data: { hasUpdate: false, entries: [] } } },
    });
  });
});

describe('mapRestToCommand: skills', () => {
  it('maps search, agents and scan routes', () => {
    expect(mapRestToCommand('POST', '/skills/search', { searchKey: 'k', page: 1, pageSize: 5 })).toEqual({
      command: 'search_skills',
      args: { searchKey: 'k', page: 1, pageSize: 5 },
    });
    expect(mapRestToCommand('POST', '/skills/search')).toEqual({
      command: 'search_skills',
      args: { searchKey: '', page: 0, pageSize: 10 },
    });
    expect(mapRestToCommand('GET', '/skills/agents')).toEqual({ command: 'list_skill_agents', args: {} });
    expect(mapRestToCommand('PUT', '/skills/agents', { a: 1 })).toEqual({
      command: 'save_skill_agents',
      args: { agents: { a: 1 } },
    });
    expect(mapRestToCommand('POST', '/skills/agents/create', { name: 'n', skillsPath: '/p' })).toEqual({
      command: 'create_skill_agent',
      args: { name: 'n', skillsPath: '/p' },
    });
    expect(mapRestToCommand('POST', '/skills/agents/create')).toEqual({
      command: 'create_skill_agent',
      args: { name: '', skillsPath: '' },
    });
    expect(mapRestToCommand('POST', '/skills/agents/delete', { id: '1' })).toEqual({
      command: 'delete_skill_agent',
      args: { id: '1' },
    });
    expect(mapRestToCommand('GET', '/skills/scan')).toEqual({
      command: 'scan_skills_for_import',
      args: {},
    });
  });

  it('maps library CRUD and import/export helpers', () => {
    expect(mapRestToCommand('GET', '/skills/s1')).toEqual({ command: 'get_skill', args: { id: 's1' } });
    expect(mapRestToCommand('GET', '/skills')).toEqual({ command: 'list_skills', args: {} });
    expect(mapRestToCommand('POST', '/skills/import', { items: [1] })).toEqual({
      command: 'import_skills',
      args: { items: [1] },
    });
    expect(mapRestToCommand('POST', '/skills/import')).toEqual({
      command: 'import_skills',
      args: { items: [] },
    });
    expect(mapRestToCommand('POST', '/skills/scan-folder', { path: '/p' })).toEqual({
      command: 'scan_folder_for_skills',
      args: { path: '/p' },
    });
    expect(
      mapRestToCommand('POST', '/skills/export', { skillIds: ['a'], agentIds: ['b'], method: 'copy' }),
    ).toEqual({
      command: 'export_skills_to_agents',
      args: { skillIds: ['a'], agentIds: ['b'], method: 'copy' },
    });
    expect(mapRestToCommand('POST', '/skills/export')).toEqual({
      command: 'export_skills_to_agents',
      args: { skillIds: [], agentIds: [], method: 'symlink' },
    });
    expect(mapRestToCommand('POST', '/skills/open-path', { path: '/p' })).toEqual({
      command: 'open_path_in_explorer',
      args: { path: '/p' },
    });
    expect(mapRestToCommand('POST', '/skills/pick-directory')).toEqual({
      command: 'pick_directory',
      args: {},
    });
    expect(mapRestToCommand('POST', '/skills/open-library', { id: 'x' })).toEqual({
      command: 'open_skill_library_dir',
      args: { id: 'x' },
    });
    expect(mapRestToCommand('POST', '/skills/delete', { id: 'x', cleanupAgentIds: ['a'] })).toEqual({
      command: 'delete_skill',
      args: { id: 'x', cleanupAgentIds: ['a'] },
    });
    expect(mapRestToCommand('POST', '/skills/uninstall', { skillId: 's', agentId: 'a' })).toEqual({
      command: 'uninstall_skill',
      args: { skillId: 's', agentId: 'a' },
    });
    expect(mapRestToCommand('DELETE', '/skills/s1')).toEqual({
      command: '__stub__',
      args: { __response: { success: true } },
    });
    expect(mapRestToCommand('PATCH', '/skills/s1')).toEqual({
      command: '__stub__',
      args: { __response: { success: false, message: 'Not found' } },
    });
  });

  it('maps detail/share-candidates/files routes (order-sensitive before :id catch-all)', () => {
    // skill_detail 必须先于 GET /skills/:id 兜底命中，否则 detail 被当成
    // get_skill { id: 'detail' }——分支顺序回归由本断言钉住。
    expect(mapRestToCommand('GET', '/skills/detail?source=o%2Fr&skillId=s')).toEqual({
      command: 'skill_detail',
      args: { source: 'o/r', skillId: 's' },
    });
    expect(mapRestToCommand('GET', '/skills/s1/share-candidates')).toEqual({
      command: 'get_skill_share_candidates',
      args: { id: 's1' },
    });
    expect(mapRestToCommand('GET', '/skills/s1/files')).toEqual({
      command: 'list_skill_files',
      args: { id: 's1' },
    });
  });
});

describe('mapRestToCommand: smart routing', () => {
  it('maps performance/reindex/status/participants', () => {
    expect(mapRestToCommand('GET', '/smart-routing/performance')).toEqual({
      command: 'smart_routing_performance',
      args: {},
    });
    expect(mapRestToCommand('POST', '/smart-routing/reindex')).toEqual({
      command: 'smart_routing_reindex',
      args: {},
    });
    expect(mapRestToCommand('GET', '/smart-routing/status')).toEqual({
      command: 'smart_routing_status',
      args: {},
    });
    expect(mapRestToCommand('GET', '/smart-routing/reindex-participants')).toEqual({
      command: 'smart_routing_reindex_participants',
      args: {},
    });
  });

  it('maps search with defaults', () => {
    expect(mapRestToCommand('POST', '/smart-routing/search', { query: 'q', scope: 'tools', limit: 5 })).toEqual({
      command: 'smart_routing_search',
      args: { payload: { query: 'q', scope: 'tools', limit: 5, tags: null, servers: null } },
    });
    expect(mapRestToCommand('POST', '/smart-routing/search')).toEqual({
      command: 'smart_routing_search',
      args: { payload: { query: '', scope: 'all', limit: undefined, tags: null, servers: null } },
    });
  });
});

describe('mapRestToCommand: rag', () => {
  it('maps status/toggle/settings/model routes', () => {
    expect(mapRestToCommand('GET', '/rag/status')).toEqual({ command: 'rag_status', args: {} });
    expect(mapRestToCommand('POST', '/rag/toggle', { enabled: true })).toEqual({
      command: 'rag_toggle',
      args: { enabled: true },
    });
    expect(mapRestToCommand('POST', '/rag/toggle')).toEqual({
      command: 'rag_toggle',
      args: { enabled: false },
    });
    expect(mapRestToCommand('GET', '/rag/settings')).toEqual({ command: 'get_rag_settings', args: {} });
    expect(mapRestToCommand('PUT', '/rag/settings', { w: 1 })).toEqual({
      command: 'save_rag_settings',
      args: { settings: { w: 1 } },
    });
    expect(mapRestToCommand('GET', '/rag/model-limits')).toEqual({
      command: 'rag_model_limits',
      args: {},
    });
    expect(mapRestToCommand('GET', '/rag/tools')).toEqual({ command: 'rag_tools', args: {} });
  });

  it('maps admin tools-docs route', () => {
    expect(mapRestToCommand('GET', '/admin/tools-docs')).toEqual({
      command: 'admin_tools_docs',
      args: {},
    });
  });

  it('maps doc history routes', () => {
    expect(mapRestToCommand('POST', '/rag/docs/history/list', { docId: 'd' })).toEqual({
      command: 'list_rag_doc_history',
      args: { docId: 'd' },
    });
    expect(mapRestToCommand('POST', '/rag/docs/history/get', { docId: 'd', version: 2 })).toEqual({
      command: 'get_rag_doc_history',
      args: { docId: 'd', version: 2 },
    });
    expect(mapRestToCommand('POST', '/rag/docs/history/delete', { docId: 'd', versions: [1] })).toEqual({
      command: 'delete_rag_doc_history',
      args: { docId: 'd', versions: [1] },
    });
    expect(
      mapRestToCommand('POST', '/rag/docs/history/diff', { docId: 'd', fromVersion: 1, toVersion: 3 }),
    ).toEqual({
      command: 'diff_rag_doc_history',
      args: { docId: 'd', fromVersion: 1, toVersion: 3 },
    });
    expect(mapRestToCommand('POST', '/rag/docs/history/diff', { docId: 'd', fromVersion: 1 })).toEqual({
      command: 'diff_rag_doc_history',
      args: { docId: 'd', fromVersion: 1, toVersion: undefined },
    });
  });

  it('maps search/tags/paged searches', () => {
    expect(mapRestToCommand('POST', '/rag/search', { query: 'q', tags: ['t'] })).toEqual({
      command: 'rag_search_command',
      args: { query: 'q', tags: ['t'] },
    });
    expect(mapRestToCommand('POST', '/rag/search')).toEqual({
      command: 'rag_search_command',
      args: { query: '', tags: [] },
    });
    expect(mapRestToCommand('POST', '/rag/tags/search', { searchKey: ['a'] })).toEqual({
      command: 'rag_tag_search',
      args: { searchKey: ['a'] },
    });
    expect(mapRestToCommand('POST', '/rag/tags/search')).toEqual({
      command: 'rag_tag_search',
      args: { searchKey: [] },
    });
    expect(
      mapRestToCommand('POST', '/rag/tags/search-paged', { searchKey: 'k', page: 1, pageSize: 9 }),
    ).toEqual({
      command: 'rag_tag_search_paged',
      args: { searchKey: 'k', page: 1, pageSize: 9 },
    });
    expect(
      mapRestToCommand('POST', '/rag/docs/search-paged', { searchKey: 'k', tags: ['t'], page: 2, pageSize: 8 }),
    ).toEqual({
      command: 'rag_doc_search_paged',
      args: { searchKey: 'k', tags: ['t'], page: 2, pageSize: 8 },
    });
  });

  it('maps excluded paths, git clone dir and source alias', () => {
    expect(mapRestToCommand('GET', '/rag/excluded-paths')).toEqual({
      command: 'list_rag_excluded_paths',
      args: {},
    });
    expect(mapRestToCommand('POST', '/rag/excluded-paths/set', { paths: ['p'] })).toEqual({
      command: 'set_rag_excluded_paths',
      args: { paths: ['p'] },
    });
    expect(mapRestToCommand('GET', '/rag/git-clone-dir?url=u')).toEqual({
      command: 'get_rag_git_clone_dir',
      args: { url: 'u' },
    });
    expect(mapRestToCommand('GET', '/rag/git-clone-dir')).toEqual({
      command: 'get_rag_git_clone_dir',
      args: { url: '' },
    });
    expect(
      mapRestToCommand('POST', '/rag/source-alias', { kind: 'git', identity: 'i', alias: 'a' }),
    ).toEqual({
      command: 'set_rag_source_alias',
      args: { kind: 'git', identity: 'i', alias: 'a' },
    });
  });

  it('maps open-location / source-file / history-source routes', () => {
    expect(mapRestToCommand('POST', '/rag/open-location', { id: 'd', target: 'source' })).toEqual({
      command: 'open_rag_file_location',
      args: { id: 'd', target: 'source' },
    });
    expect(mapRestToCommand('POST', '/rag/open-location', { id: 'd' })).toEqual({
      command: 'open_rag_file_location',
      args: { id: 'd', target: undefined },
    });
    expect(mapRestToCommand('POST', '/rag/open-source-file', { id: 'd' })).toEqual({
      command: 'open_rag_doc_source_file',
      args: { id: 'd' },
    });
    expect(mapRestToCommand('POST', '/rag/open-history-source', { docId: 'd', version: 2 })).toEqual({
      command: 'open_rag_doc_history_source',
      args: { docId: 'd', version: 2 },
    });
    expect(mapRestToCommand('POST', '/rag/open-history-location', { docId: 'd', version: 1 })).toEqual({
      command: 'open_rag_doc_history_location',
      args: { docId: 'd', version: 1 },
    });
  });

  it('maps model management routes', () => {
    expect(mapRestToCommand('POST', '/rag/reindex-all')).toEqual({
      command: 'rag_reindex_all',
      args: {},
    });
    expect(mapRestToCommand('GET', '/rag/models')).toEqual({ command: 'rag_list_models', args: {} });
    expect(mapRestToCommand('GET', '/rag/ocr-status')).toEqual({ command: 'get_ocr_status', args: {} });
    expect(mapRestToCommand('GET', '/rag/model')).toEqual({ command: 'rag_current_model', args: {} });
    expect(mapRestToCommand('POST', '/rag/select-model', { size: 's' })).toEqual({
      command: 'rag_select_model',
      args: { size: 's' },
    });
    expect(mapRestToCommand('POST', '/rag/download-model', { size: 's', source: 'gh' })).toEqual({
      command: 'rag_download_model',
      args: { size: 's', source: 'gh' },
    });
    expect(mapRestToCommand('POST', '/rag/download-model')).toEqual({
      command: 'rag_download_model',
      args: { size: '', source: null },
    });
    expect(mapRestToCommand('GET', '/rag/download-status?size=s')).toEqual({
      command: 'rag_model_download_status',
      args: { size: 's' },
    });
    expect(mapRestToCommand('POST', '/rag/download-cancel', { size: 's' })).toEqual({
      command: 'rag_model_download_cancel',
      args: { size: 's' },
    });
    expect(mapRestToCommand('POST', '/rag/open-model-dir', { size: 's' })).toEqual({
      command: 'rag_open_model_dir',
      args: { size: 's' },
    });
  });

  it('maps pickers and git import', () => {
    expect(mapRestToCommand('POST', '/rag/docs/pick')).toEqual({ command: 'pick_rag_files', args: {} });
    expect(mapRestToCommand('POST', '/rag/docs/pick-folder', { recursive: true })).toEqual({
      command: 'pick_rag_folder',
      args: { recursive: true },
    });
    expect(mapRestToCommand('POST', '/rag/docs/pick-folder')).toEqual({
      command: 'pick_rag_folder',
      args: { recursive: false },
    });
    expect(
      mapRestToCommand('POST', '/rag/pick-git', {
        url: 'u', branch: 'b', username: 'user', password: 'pw', depth: 3,
      }),
    ).toEqual({
      command: 'pick_rag_git_repo',
      args: { url: 'u', branch: 'b', username: 'user', password: 'pw', depth: 3 },
    });
    expect(mapRestToCommand('POST', '/rag/pick-git')).toEqual({
      command: 'pick_rag_git_repo',
      args: { url: '', branch: null, username: null, password: null, depth: 1 },
    });
    expect(mapRestToCommand('POST', '/rag/cancel-git-pick', { url: 'u' })).toEqual({
      command: 'cancel_rag_git_pick',
      args: { url: 'u' },
    });
  });

  it('maps import-session begin/end', () => {
    expect(mapRestToCommand('POST', '/rag/import-session/begin')).toEqual({
      command: 'begin_rag_import_session',
      args: {},
    });
    expect(mapRestToCommand('POST', '/rag/import-session/end')).toEqual({
      command: 'end_rag_import_session',
      args: {},
    });
  });

  it('maps doc upload/delete/update/check/batch routes', () => {
    expect(
      mapRestToCommand('POST', '/rag/docs/upload', {
        filePath: '/f', tags: ['t'], method: 'copy', source: 'folder',
      }),
    ).toEqual({
      command: 'upload_rag_doc',
      args: { filePath: '/f', tags: ['t'], method: 'copy', source: 'folder' },
    });
    expect(mapRestToCommand('POST', '/rag/docs/upload')).toEqual({
      command: 'upload_rag_doc',
      args: { filePath: '', tags: [], method: 'symlink', source: null },
    });
    expect(mapRestToCommand('POST', '/rag/docs/delete', { id: 'd' })).toEqual({
      command: 'delete_rag_doc',
      args: { id: 'd' },
    });
    expect(mapRestToCommand('POST', '/rag/docs/update', { id: 'd', mode: 'original', filePath: '/f' })).toEqual({
      command: 'update_rag_doc',
      args: { id: 'd', mode: 'original', filePath: '/f' },
    });
    expect(mapRestToCommand('POST', '/rag/docs/update')).toEqual({
      command: 'update_rag_doc',
      args: { id: '', mode: 'file', filePath: null },
    });
    expect(mapRestToCommand('POST', '/rag/docs/check-update', { id: 'd' })).toEqual({
      command: 'check_rag_update',
      args: { id: 'd' },
    });
    expect(mapRestToCommand('POST', '/rag/docs/batch-preview')).toEqual({
      command: 'preview_batch_update',
      args: {},
    });
    expect(mapRestToCommand('GET', '/rag/git-errors')).toEqual({
      command: 'get_git_source_errors',
      args: {},
    });
    expect(mapRestToCommand('POST', '/rag/docs/batch-update')).toEqual({
      command: 'batch_update_rag_docs',
      args: {},
    });
  });

  it('maps source-update (exact depth) and its preview', () => {
    expect(mapRestToCommand('POST', '/rag/source-update', { kind: 'git', url: 'u', root: 'r' })).toEqual({
      command: 'refresh_rag_source',
      args: { kind: 'git', url: 'u', root: 'r' },
    });
    expect(mapRestToCommand('POST', '/rag/source-update/preview', { kind: 'folder' })).toEqual({
      command: 'preview_rag_source_update',
      args: { kind: 'folder', url: null, root: null },
    });
  });

  it('maps doc reads, set-tags, chunks and paged reads', () => {
    expect(mapRestToCommand('GET', '/rag/docs/d%201')).toEqual({
      command: 'get_rag_doc',
      args: { id: 'd 1' },
    });
    expect(
      mapRestToCommand('POST', '/rag/docs/get-paged', { id: 'd', offsetBytes: 5, limitBytes: 10 }),
    ).toEqual({
      command: 'get_rag_doc_paged',
      args: { id: 'd', offsetBytes: 5, limitBytes: 10 },
    });
    expect(mapRestToCommand('POST', '/rag/docs/get-paged')).toEqual({
      command: 'get_rag_doc_paged',
      args: { id: '', offsetBytes: 0, limitBytes: 0 },
    });
    expect(mapRestToCommand('POST', '/rag/docs/chunks', { id: 'd' })).toEqual({
      command: 'get_rag_chunks',
      args: { id: 'd' },
    });
    expect(
      mapRestToCommand('POST', '/rag/docs/chunks-paged', { id: 'd', offset: 2, pageSize: 9 }),
    ).toEqual({
      command: 'get_rag_chunks_paged',
      args: { id: 'd', offset: 2, pageSize: 9 },
    });
    expect(mapRestToCommand('POST', '/rag/docs/chunks-paged')).toEqual({
      command: 'get_rag_chunks_paged',
      args: { id: '', offset: 0, pageSize: 5 },
    });
    expect(mapRestToCommand('GET', '/rag/docs')).toEqual({ command: 'list_rag_docs', args: {} });
    expect(mapRestToCommand('POST', '/rag/docs/set-tags', { id: 'd', tags: ['t'] })).toEqual({
      command: 'set_rag_tags',
      args: { id: 'd', tags: ['t'] },
    });
    expect(mapRestToCommand('PATCH', '/rag/whatever')).toEqual({
      command: '__stub__',
      args: { __response: { success: false, message: 'Not found' } },
    });
  });
});

describe('mapRestToCommand: decision extras', () => {
  it('maps status/models/select/download-status/cancel/count', () => {
    expect(mapRestToCommand('GET', '/decision/status')).toEqual({ command: 'decision_status', args: {} });
    expect(mapRestToCommand('GET', '/decision/models')).toEqual({
      command: 'decision_list_models',
      args: {},
    });
    expect(mapRestToCommand('POST', '/decision/select-model', { model: 'm' })).toEqual({
      command: 'decision_select_model',
      args: { model: 'm' },
    });
    expect(mapRestToCommand('GET', '/decision/download-status?model=m')).toEqual({
      command: 'decision_download_status',
      args: { model: 'm' },
    });
    expect(mapRestToCommand('POST', '/decision/download-cancel', { model: 'm' })).toEqual({
      command: 'decision_download_cancel',
      args: { model: 'm' },
    });
    expect(mapRestToCommand('GET', '/decision/history/count')).toEqual({
      command: 'decision_history_count',
      args: {},
    });
  });
});

describe('mapRestToCommand: unmapped routes', () => {
  it('throws for unknown endpoints', () => {
    expect(() => mapRestToCommand('GET', '/definitely-not-a-route')).toThrow(
      '[tauriClient] Unmapped route: GET /definitely-not-a-route',
    );
  });

  it('strips query strings before matching', () => {
    expect(mapRestToCommand('GET', '/servers?x=1')).toEqual({ command: 'list_servers', args: {} });
  });
});

describe('mapRestToCommand: #1734 daysOld validation', () => {
  it('rejects a non-numeric daysOld', () => {
    expect(() => mapRestToCommand('DELETE', '/activities/cleanup?daysOld=abc')).toThrow();
    expect(() => mapRestToCommand('DELETE', '/activities/cleanup?daysOld=NaN')).toThrow();
  });

  it('rejects a fractional daysOld', () => {
    expect(() => mapRestToCommand('DELETE', '/activities/cleanup?daysOld=2.5')).toThrow();
  });

  it('passes a valid daysOld through', () => {
    expect(mapRestToCommand('DELETE', '/activities/cleanup?daysOld=90')).toEqual({
      command: 'cleanup_activity_logs',
      args: { daysOld: 90 },
    });
  });
});

describe('mapRestToCommand: user-groups (name-keyed)', () => {
  it('maps GET /user-groups to list_user_groups', () => {
    expect(mapRestToCommand('GET', '/user-groups')).toEqual({
      command: 'list_user_groups',
      args: {},
    });
  });

  it('maps POST /user-groups with name/description passthrough', () => {
    expect(mapRestToCommand('POST', '/user-groups', { name: 'eng', description: 'd' })).toEqual({
      command: 'create_user_group',
      args: { name: 'eng', description: 'd' },
    });
    expect(mapRestToCommand('POST', '/user-groups', null)).toEqual({
      command: 'create_user_group',
      args: { name: undefined, description: undefined },
    });
  });

  it('maps GET /user-groups/:name to get_user_group with decoded name', () => {
    expect(mapRestToCommand('GET', '/user-groups/dev%2Fops')).toEqual({
      command: 'get_user_group',
      args: { name: 'dev/ops' },
    });
  });

  it('maps PUT /user-groups/:name to update_user_group (newName undefined when only description)', () => {
    expect(mapRestToCommand('PUT', '/user-groups/eng', { name: 'eng2', description: 'd' })).toEqual({
      command: 'update_user_group',
      args: { name: 'eng', newName: 'eng2', description: 'd' },
    });
    expect(mapRestToCommand('PUT', '/user-groups/eng', { description: 'd' })).toEqual({
      command: 'update_user_group',
      args: { name: 'eng', newName: undefined, description: 'd' },
    });
  });

  it('maps DELETE /user-groups/:name to delete_user_group', () => {
    expect(mapRestToCommand('DELETE', '/user-groups/eng')).toEqual({
      command: 'delete_user_group',
      args: { name: 'eng' },
    });
  });

  it('maps GET /user-groups/:name/members to get_user_group_members', () => {
    expect(mapRestToCommand('GET', '/user-groups/eng/members')).toEqual({
      command: 'get_user_group_members',
      args: { name: 'eng' },
    });
  });

  it('maps PUT /user-groups/:name/members with usernames (encoded name decoded)', () => {
    expect(
      mapRestToCommand('PUT', '/user-groups/dev%2Fops/members', { usernames: ['a', 'b'] }),
    ).toEqual({
      command: 'set_user_group_members',
      args: { name: 'dev/ops', usernames: ['a', 'b'] },
    });
    expect(mapRestToCommand('PUT', '/user-groups/eng/members', null)).toEqual({
      command: 'set_user_group_members',
      args: { name: 'eng', usernames: [] },
    });
  });
});

describe('mapRestToCommand: hosted market catalog', () => {
  it('maps GET /market/catalog with query params (page/pageSize 数字化)', () => {
    expect(
      mapRestToCommand('GET', '/market/catalog?q=git&page=2&pageSize=24'),
    ).toEqual({
      command: 'get_hosted_market_catalog',
      args: { q: 'git', category: '', transport: '', page: 2, pageSize: 24 },
    });
    expect(mapRestToCommand('GET', '/market/catalog')).toEqual({
      command: 'get_hosted_market_catalog',
      args: { q: '', category: '', transport: '', page: 1, pageSize: 12 },
    });
  });

  it('maps GET /market/catalog/categories and /featured', () => {
    expect(mapRestToCommand('GET', '/market/catalog/categories')).toEqual({
      command: 'get_hosted_market_categories',
      args: {},
    });
    expect(mapRestToCommand('GET', '/market/catalog/featured')).toEqual({
      command: 'get_hosted_market_featured',
      args: {},
    });
  });

  it('maps GET /market/catalog/:author/:name to detail (双参解码)', () => {
    expect(mapRestToCommand('GET', '/market/catalog/author-x/name-y')).toEqual({
      command: 'get_hosted_market_detail',
      args: { author: 'author-x', name: 'name-y' },
    });
    // 编码斜杠先按段切分再解码：author 解码为 'a/b'，slug 校验由 Rust 侧拒绝
    expect(mapRestToCommand('GET', '/market/catalog/a%2Fb/c')).toEqual({
      command: 'get_hosted_market_detail',
      args: { author: 'a/b', name: 'c' },
    });
  });

  it('兜底不吞：GET /market 仍是 list_market_servers；/market/catalog 不落兜底', () => {
    expect(mapRestToCommand('GET', '/market')).toEqual({ command: 'list_market_servers', args: {} });
    expect(mapRestToCommand('GET', '/market/catalog')).not.toEqual({
      command: 'list_market_servers',
      args: {},
    });
  });
});
