// T3.7：zip 归档导入两函数的路由映射（tauriClient mapRestToCommand）。
import { describe, it, expect } from 'vitest';
import { mapRestToCommand } from '../utils/tauriClient';

describe('skill archive routes (T3.7)', () => {
  it('POST /skills/pick-archive maps to pick_skill_archive', () => {
    expect(mapRestToCommand('POST', '/skills/pick-archive', {})).toEqual({
      command: 'pick_skill_archive',
      args: {},
    });
  });

  it('POST /skills/import-archive maps to import_skill_archive with path', () => {
    expect(mapRestToCommand('POST', '/skills/import-archive', { path: '/tmp/a.zip' })).toEqual({
      command: 'import_skill_archive',
      args: { path: '/tmp/a.zip' },
    });
    expect(mapRestToCommand('POST', '/skills/import-archive', null)).toEqual({
      command: 'import_skill_archive',
      args: { path: '' },
    });
  });

  it('GET /skills/:id catch-all still wins for GET (regression guard)', () => {
    expect(mapRestToCommand('GET', '/skills/pick-archive')).toEqual({
      command: 'get_skill',
      args: { id: 'pick-archive' },
    });
  });
});
