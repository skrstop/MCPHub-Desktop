// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { isTauri, mapRestToCommand } from './tauriClient';

describe('isTauri (jsdom)', () => {
  it('is false without __TAURI_INTERNALS__', () => {
    expect(isTauri()).toBe(false);
  });

  it('is true when __TAURI_INTERNALS__ is present', () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    try {
      expect(isTauri()).toBe(true);
    } finally {
      delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    }
  });
});

describe('mapRestToCommand: null-body default fallbacks', () => {
  const cases: Array<[string, string, string, Record<string, unknown>]> = [
    ['POST', '/skills/agents/delete', 'delete_skill_agent', { id: '' }],
    ['POST', '/skills/scan-folder', 'scan_folder_for_skills', { path: '' }],
    ['POST', '/skills/open-path', 'open_path_in_explorer', { path: '' }],
    ['POST', '/skills/open-library', 'open_skill_library_dir', { id: '' }],
    ['POST', '/skills/delete', 'delete_skill', { id: '', cleanupAgentIds: [] }],
    ['POST', '/skills/uninstall', 'uninstall_skill', { skillId: '', agentId: '' }],
    ['POST', '/decision/select-model', 'decision_select_model', { model: '' }],
    ['POST', '/decision/download-model', 'decision_download_model', { model: '', source: null }],
    ['GET', '/decision/download-status', 'decision_download_status', { model: '' }],
    ['POST', '/decision/download-cancel', 'decision_download_cancel', { model: '' }],
    ['POST', '/rag/docs/history/list', 'list_rag_doc_history', { docId: '' }],
    ['POST', '/rag/docs/history/get', 'get_rag_doc_history', { docId: '', version: 0 }],
    ['POST', '/rag/docs/history/delete', 'delete_rag_doc_history', { docId: '', versions: [] }],
    [
      'POST',
      '/rag/docs/history/diff',
      'diff_rag_doc_history',
      { docId: '', fromVersion: 0, toVersion: undefined },
    ],
    ['POST', '/rag/search', 'rag_search_command', { query: '', tags: [] }],
    [
      'POST',
      '/rag/tags/search-paged',
      'rag_tag_search_paged',
      { searchKey: '', page: 0, pageSize: 50 },
    ],
    [
      'POST',
      '/rag/docs/search-paged',
      'rag_doc_search_paged',
      { searchKey: '', tags: [], page: 0, pageSize: 50 },
    ],
    ['POST', '/rag/docs/set-tags', 'set_rag_tags', { id: '', tags: [] }],
    ['POST', '/rag/excluded-paths/set', 'set_rag_excluded_paths', { paths: [] }],
    [
      'POST',
      '/rag/source-alias',
      'set_rag_source_alias',
      { kind: '', identity: '', alias: '' },
    ],
    ['POST', '/rag/open-location', 'open_rag_file_location', { id: '', target: undefined }],
    ['POST', '/rag/open-source-file', 'open_rag_doc_source_file', { id: '' }],
    [
      'POST',
      '/rag/open-history-source',
      'open_rag_doc_history_source',
      { docId: '', version: 0 },
    ],
    [
      'POST',
      '/rag/open-history-location',
      'open_rag_doc_history_location',
      { docId: '', version: 0 },
    ],
    ['POST', '/rag/select-model', 'rag_select_model', { size: '' }],
    ['POST', '/rag/download-cancel', 'rag_model_download_cancel', { size: '' }],
    ['POST', '/rag/open-model-dir', 'rag_open_model_dir', { size: '' }],
    ['GET', '/rag/download-status', 'rag_model_download_status', { size: '' }],
    ['POST', '/rag/cancel-git-pick', 'cancel_rag_git_pick', { url: '' }],
    ['POST', '/rag/docs/delete', 'delete_rag_doc', { id: '' }],
    ['POST', '/rag/docs/check-update', 'check_rag_update', { id: '' }],
    [
      'POST',
      '/rag/source-update',
      'refresh_rag_source',
      { kind: '', url: null, root: null },
    ],
    [
      'POST',
      '/rag/source-update/preview',
      'preview_rag_source_update',
      { kind: '', url: null, root: null },
    ],
    ['POST', '/rag/docs/chunks', 'get_rag_chunks', { id: '' }],
    [
      'POST',
      '/rag/docs/chunks-paged',
      'get_rag_chunks_paged',
      { id: '', offset: 0, pageSize: 5 },
    ],
    ['POST', '/rag/docs/upload', 'upload_rag_doc', { filePath: '', tags: [], method: 'symlink', source: null }],
    ['POST', '/rag/docs/update', 'update_rag_doc', { id: '', mode: 'file', filePath: null }],
    ['POST', '/rag/docs/get-paged', 'get_rag_doc_paged', { id: '', offsetBytes: 0, limitBytes: 0 }],
    ['POST', '/rag/pick-git', 'pick_rag_git_repo', { url: '', branch: null, username: null, password: null, depth: 1 }],
    ['POST', '/rag/docs/pick-folder', 'pick_rag_folder', { recursive: false }],
    ['POST', '/skills/import', 'import_skills', { items: [] }],
    [
      'POST',
      '/skills/export',
      'export_skills_to_agents',
      { skillIds: [], agentIds: [], method: 'symlink' },
    ],
    ['POST', '/skills/agents/create', 'create_skill_agent', { name: '', skillsPath: '' }],
    ['POST', '/skills/search', 'search_skills', { searchKey: '', page: 0, pageSize: 10 }],
    ['POST', '/prompts/search', 'search_builtin_prompts', { searchKey: '', filter: 'all', page: 0, pageSize: 10 }],
    ['POST', '/resources/search', 'search_builtin_resources', { searchKey: '', filter: 'all', page: 0, pageSize: 10 }],
    ['GET', '/prompts/call', 'call_builtin_prompt', { id: '', args: {} }],
    ['POST', '/groups/search', 'search_groups', { searchKey: '', page: 0, pageSize: 50 }],
    ['POST', '/servers/search', 'search_servers', { search: '', typeFilter: 'custom', statusFilter: 'all', tag: '', page: 1, pageSize: 10 }],
    [
      'POST',
      '/smart-routing/search',
      'smart_routing_search',
      { payload: { query: '', scope: 'all', limit: undefined } },
    ],
    ['POST', '/tools/call', 'call_tool', { serverName: '', toolName: '', arguments: {} }],
    ['POST', '/tools/call/srv', 'call_tool', { serverName: 'srv', toolName: '', arguments: {} }],
    ['POST', '/tools/srv/t', 'call_tool', { serverName: 'srv', toolName: 't', arguments: {} }],
    ['POST', '/servers/s/tools/t/pin', 'set_server_tool_pinned', { serverName: 's', itemType: 'tool', itemName: 't', pinned: true }],
    ['POST', '/servers/s/tools/t/toggle', 'toggle_server_item', { serverName: 's', itemType: 'tool', itemName: 't', enabled: true }],
    ['PUT', '/servers/s/tools/t/hidden-params', 'update_server_tool_hidden_params', { serverName: 's', toolName: 't', hiddenParams: [] }],
    ['PUT', '/servers/s/tools/t/description', 'update_server_item_description', { serverName: 's', itemType: 'tool', itemName: 't', description: null }],
    ['POST', '/servers/batch', '__batch_servers__', { servers: [] }],
    ['POST', '/groups/batch', '__batch_groups__', { groups: [] }],
    ['POST', '/groups', 'add_group', { payload: { name: '', description: undefined, servers: [] } }],
    ['POST', '/groups/g1/servers', '__group_add_server__', { id: 'g1', serverName: '' }],
    ['PUT', '/groups/g1/servers/batch', '__group_update_servers__', { id: 'g1', servers: [] }],
    ['PUT', '/groups/g1', 'update_group', { id: 'g1', payload: { name: '', description: undefined, servers: [] } }],
    ['POST', '/servers', 'add_server', { config: { name: undefined } }],
    ['POST', '/auth/register', 'register', { username: undefined, password: undefined }],
    ['GET', '/cloud/servers/search', '__cloud_server_search__', { query: '' }],
    ['GET', '/market/servers/search', 'list_market_servers', { q: '' }],
    ['GET', '/activities/filter-options', 'get_activity_filter_options', { field: '', search: null, page: 1, pageSize: 50 }],
    ['GET', '/activities/stats', 'get_activity_stats', { server: null, status: null, tool: null, groupName: null, keyName: null }],
    ['DELETE', '/activities/cleanup', 'cleanup_activity_logs', { daysOld: 30 }],
    ['GET', '/logs', 'get_logs', { query: {} }],
    ['GET', '/registry/servers', 'list_registry_servers', { limit: null, cursor: null, search: null }],
    ['GET', '/mcp-settings/export', 'export_settings', {}],
  ];

  it.each(cases)('%s %s → %s', (method, endpoint, command, args) => {
    expect(mapRestToCommand(method, endpoint, undefined)).toEqual({ command, args });
  });

  it('falls through the description branch for unmatched methods', () => {
    expect(() => mapRestToCommand('POST', '/servers/s/tools/t/description')).toThrow();
  });

  it('skips bearer-key mapping for non-keys auth paths', () => {
    expect(() => mapRestToCommand('GET', '/auth/other')).toThrow();
  });

  it('maps create routes for nested builtin ids', () => {
    expect(mapRestToCommand('POST', '/prompts/p1', { a: 1 }).command).toBe('create_builtin_prompt');
    expect(mapRestToCommand('POST', '/resources/r1', { a: 1 }).command).toBe('create_builtin_resource');
  });

  it('treats an empty server segment in cloud paths as the list route', () => {
    expect(mapRestToCommand('GET', '/cloud/servers/')).toEqual({
      command: 'list_cloud_servers',
      args: {},
    });
  });

  it('parses fuzzy open-api pattern types', () => {
    expect(mapRestToCommand('GET', '/servers')).toEqual({ command: 'list_servers', args: {} });
  });

  it('maps PUT /groups with partial payloads', () => {
    expect(mapRestToCommand('PUT', '/groups/g1', { name: 'n' })).toEqual({
      command: 'update_group',
      args: { id: 'g1', payload: { name: 'n', description: undefined, servers: [] } },
    });
  });
});

describe('mapRestToCommand: unmatched-method fall-throughs', () => {
  it('falls through bearer-key, prompt and resource blocks for unknown methods', () => {
    expect(() => mapRestToCommand('PATCH', '/auth/keys/1')).toThrow();
    expect(() => mapRestToCommand('PATCH', '/prompts/p1')).toThrow();
    expect(() => mapRestToCommand('PATCH', '/resources/r1')).toThrow();
  });

  it('maps registry path-version route without a query string', () => {
    expect(mapRestToCommand('GET', '/registry/servers/n1/versions')).toEqual({
      command: 'get_registry_server_versions',
      args: { serverName: 'n1' },
    });
    expect(mapRestToCommand('GET', '/registry/servers/version')).toEqual({
      command: 'list_registry_servers',
      args: { limit: null, cursor: null, search: null },
    });
  });
});
