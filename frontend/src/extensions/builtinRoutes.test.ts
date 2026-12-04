// @vitest-environment jsdom
// #19：桌面 13 个内置路由连通——每个保留路径段都有对应的懒加载页面，
// 且扩展注册表不得劫持这些路径。
import { describe, expect, it } from 'vitest';
import { RESERVED_EXTENSION_PATH_SEGMENTS } from './registry';

const BUILTIN_ROUTES = [
  'activity',
  'cloud',
  'decision',
  'groups',
  'login',
  'logs',
  'market',
  'prompts',
  'rag',
  'resources',
  'servers',
  'settings',
  'skills',
] as const;

describe('builtin route connectivity (#19)', () => {
  it('all 13 builtin routes are reserved from extension hijack', () => {
    for (const route of BUILTIN_ROUTES) {
      expect(
        RESERVED_EXTENSION_PATH_SEGMENTS.has(route),
        `route /${route} must be reserved`,
      ).toBe(true);
    }
  });

  it('each builtin route has a lazily loaded page in the route table', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const src = fs.readFileSync(path.resolve(__dirname, '../App.tsx'), 'utf8');
    for (const route of BUILTIN_ROUTES) {
      expect(src.includes(`/${route}`), `App.tsx must route /${route}`).toBe(true);
    }
  });
});
