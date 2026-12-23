import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { getMarketInstallConfig } from './marketInstallation';
import type { MarketServer, MarketServerInstallation } from '../types';

const catalog: Record<string, MarketServer> = JSON.parse(
  readFileSync(new URL('../../../src-tauri/runtimes/servers.json', import.meta.url), 'utf8'),
);

describe('marketInstallation (T11.7)', () => {
  it.each(Object.entries(catalog))(
    '%s has usable installation defaults',
    (_, { installations }) => {
      expect(getMarketInstallConfig(installations)).toBeDefined();
      for (const [key, method] of Object.entries(installations)) {
        const config = getMarketInstallConfig({ [key]: method });

        if (method.type === 'http') {
          expect(method.url).toMatch(/^https?:\/\//);
          expect(new URL(method.url).hostname).toBeTruthy();
          expect(config).toEqual({
            type: 'streamable-http',
            url: method.url,
            headers: method.headers,
          });
        } else {
          expect(['stdio', 'npm', 'uvx', 'docker', 'cli', 'python', 'custom']).toContain(
            method.type,
          );
          expect(method.command).toMatch(/\S/);
          expect(method.args).toEqual(expect.any(Array));
          for (const arg of method.args) expect(typeof arg).toBe('string');
          expect(config).toEqual({
            type: 'stdio',
            command: method.command,
            args: method.args,
            env: method.env,
          });
        }
      }
    },
  );

  it('prefers npm, uvx and default over the first listed method', () => {
    const remote = { type: 'http', url: 'https://example.com/mcp' } as const;
    const local: MarketServerInstallation = { type: 'stdio', command: 'npx', args: ['example'] };
    for (const key of ['npm', 'uvx', 'default']) {
      expect(getMarketInstallConfig({ remote, [key]: local })).toEqual(local);
    }
    expect(getMarketInstallConfig({})).toBeUndefined();
  });
});
