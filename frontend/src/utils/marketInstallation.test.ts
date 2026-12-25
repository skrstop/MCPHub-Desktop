import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { getMarketInstallConfig } from './marketInstallation';
import type { MarketServer, MarketServerInstallation } from '../types';

// T20.9 (origin #1994): the catalog source of truth is one file per server in
// src-tauri/runtimes/servers/ — aggregate it here the same way build.rs does.
const serversDir = path.resolve(__dirname, '../../../src-tauri/runtimes/servers');
const catalog: Record<string, MarketServer> = Object.fromEntries(
  readdirSync(serversDir)
    .filter((file) => file.endsWith('.json'))
    .sort((a, b) => a.localeCompare(b))
    .map((file) => [
      file.slice(0, -'.json'.length),
      JSON.parse(readFileSync(path.join(serversDir, file), 'utf8')) as MarketServer,
    ]),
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
