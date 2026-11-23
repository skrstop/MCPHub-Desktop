import { describe, it, expect } from 'vitest';
import { normalizeImportedServers } from './jsonImport';
import { buildServerPayload } from './serverFormPayload';
import type { ServerFormData } from '../types';

describe('jsonImport tags (origin #1507)', () => {
  const parse = (config: Record<string, unknown>) =>
    normalizeImportedServers({ mcpServers: { s: config as never } });

  it('accepts and normalizes valid tags', () => {
    const { servers, issues } = parse({ command: 'npx', tags: ['  A ', 'a', 'b  c'] });
    expect(issues).toEqual([]);
    expect(servers[0].config.tags).toEqual(['A', 'b c']);
  });

  it('rejects non-array tags', () => {
    const { issues } = parse({ command: 'npx', tags: 'frontend' });
    expect(issues[0].message).toContain('must be an array of strings');
  });

  it('rejects non-string entries', () => {
    const { issues } = parse({ command: 'npx', tags: ['a', 1] });
    expect(issues[0].message).toContain('must be an array of strings');
  });

  it('rejects over-long tags', () => {
    const { issues } = parse({ command: 'npx', tags: ['x'.repeat(65)] });
    expect(issues[0].message).toContain('longer than 64');
  });

  it('drops tags that normalize to empty', () => {
    const { servers } = parse({ command: 'npx', tags: ['   '] });
    expect(servers[0].config.tags).toBeUndefined();
  });

  it('tags is a known key (no unknown-field issue)', () => {
    const { issues } = parse({ command: 'npx', tags: ['a'] });
    expect(issues).toEqual([]);
  });

  it('treats null tags as unset (export round-trip parity, cross-review A #1)', () => {
    // export_settings emits "tags": null for untagged servers; the import
    // must not reject the whole server.
    const { servers, issues } = parse({ command: 'npx', tags: null });
    expect(issues).toEqual([]);
    expect(servers[0].config.tags).toBeUndefined();
  });

  it('stdio branch keeps env and options', () => {
    const { servers, issues } = parse({
      command: 'node',
      env: { A: '1' },
      options: { timeout: 5 },
    });
    expect(issues).toEqual([]);
    expect(servers[0].config.env).toEqual({ A: '1' });
    expect(servers[0].config.options).toEqual({ timeout: 5 });
  });

  it('stdio without command is rejected', () => {
    const { issues } = parse({ args: ['x'] });
    expect(issues[0].message).toContain('require a "command"');
  });

  it('sse/http branch keeps headers and oauth, requires url', () => {
    const ok = parse({ url: 'http://x', headers: { h: '1' }, oauth: { scopes: ['a'] } });
    expect(ok.issues).toEqual([]);
    expect(ok.servers[0].config.headers).toEqual({ h: '1' });
    expect(ok.servers[0].config.oauth).toEqual({ scopes: ['a'] });
    const bad = parse({ type: 'sse', url: '' });
    expect(bad.issues[0].message).toContain('require a "url"');
  });

  it('openapi branch passes the openapi block through', () => {
    const { servers } = parse({ openapi: { schema: {} } });
    expect(servers[0].config.openapi).toEqual({ schema: {} });
  });

  it('invalid protocolNegotiation is rejected', () => {
    const { issues } = parse({ command: 'npx', protocolNegotiation: 'auto' });
    expect(issues[0].message).toContain('protocolNegotiation');
  });
});

describe('buildServerPayload tags', () => {
  it('normalizes form tags into the payload', () => {
    const formData = {
      name: 's',
      url: '',
      command: 'npx',
      arguments: '',
      env: [],
      headers: [],
      tags: ['  A ', 'a', 'b  c'],
    } as unknown as ServerFormData;
    const payload = buildServerPayload({ formData, serverType: 'stdio', envVars: [], headerVars: [] });
    expect(payload.config.tags).toEqual(['A', 'b c']);
  });

  it('omits tags when the form has none', () => {
    const formData = {
      name: 's',
      url: '',
      command: 'npx',
      arguments: '',
      env: [],
      headers: [],
    } as unknown as ServerFormData;
    const payload = buildServerPayload({ formData, serverType: 'stdio', envVars: [], headerVars: [] });
    expect(payload.config.tags).toEqual([]);
  });
});
