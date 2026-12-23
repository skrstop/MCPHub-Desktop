import { describe, expect, it } from 'vitest';
import { normalizeImportedServers } from './jsonImport';

const wrap = (mcpServers: Record<string, unknown>) => ({ mcpServers }) as never;

describe('normalizeImportedServers', () => {
  it('normalizes a valid stdio server', () => {
    const r = normalizeImportedServers(
      wrap({ a: { command: 'npx', args: ['-y', 'x'], env: { K: 'V' }, options: { timeout: 1 } } }),
    );
    expect(r.issues).toEqual([]);
    expect(r.servers).toEqual([
      {
        name: 'a',
        config: {
          type: 'stdio',
          command: 'npx',
          args: ['-y', 'x'],
          env: { K: 'V' },
          options: { timeout: 1 },
        },
      },
    ]);
  });

  it('flags unknown top-level keys and skips the server', () => {
    const r = normalizeImportedServers(wrap({ a: { command: 'x', auth: { token: 't' } } }));
    expect(r.servers).toEqual([]);
    expect(r.issues[0].name).toBe('a');
    expect(r.issues[0].message).toContain('unknown field(s) "auth"');
  });

  it('parses fuzzy type strings', () => {
    const r = normalizeImportedServers(
      wrap({
        sse: { type: 'SSE', url: 'http://a' },
        http: { type: 'streamable_http', url: 'http://b' },
        streamable: { type: 'StreamableHTTP', url: 'http://c' },
        openapi: { type: 'open-api', openapi: { version: '3.0.0' } },
        pattern: { type: 'my-http-thing', url: 'http://d' },
        pattern2: { type: 'foo-sse-bar', url: 'http://e' },
        pattern3: { type: 'weird-openapi-ish', openapi: {} },
        pattern4: { type: 'x-open-api-y', openapi: {} },
        unknown: { type: 'xyz', command: 'run' },
        def: { command: 'run' },
      }),
    );
    expect(r.issues).toEqual([]);
    const types = Object.fromEntries(r.servers.map((s) => [s.name, s.config.type]));
    expect(types).toEqual({
      sse: 'sse',
      http: 'streamable-http',
      streamable: 'streamable-http',
      openapi: 'openapi',
      pattern: 'streamable-http',
      pattern2: 'sse',
      pattern3: 'openapi',
      pattern4: 'openapi',
      unknown: 'stdio',
      def: 'stdio',
    });
  });

  it('auto-detects type from url / openapi when type is unset or stdio', () => {
    const r = normalizeImportedServers(
      wrap({
        byUrl: { url: 'http://a' },
        byOpenapi: { openapi: {} },
        stdioDefault: { command: 'x' },
      }),
    );
    const types = Object.fromEntries(r.servers.map((s) => [s.name, s.config.type]));
    expect(types).toEqual({ byUrl: 'sse', byOpenapi: 'openapi', stdioDefault: 'stdio' });
  });

  it('requires url for sse/streamable-http and carries headers/oauth', () => {
    const ok = normalizeImportedServers(
      wrap({
        a: { type: 'sse', url: 'http://a', headers: { H: '1' }, oauth: { scopes: ['x'] } },
      }),
    );
    expect(ok.issues).toEqual([]);
    expect(ok.servers[0].config).toMatchObject({
      type: 'sse',
      url: 'http://a',
      headers: { H: '1' },
      oauth: { scopes: ['x'] },
    });

    const bad = normalizeImportedServers(wrap({ b: { type: 'sse' } }));
    expect(bad.servers).toEqual([]);
    expect(bad.issues[0].message).toContain('require a "url" field');
  });

  it('requires command for stdio servers', () => {
    const r = normalizeImportedServers(wrap({ a: {} }));
    expect(r.servers).toEqual([]);
    expect(r.issues[0].message).toContain('stdio servers require a "command" field');
  });

  it('validates protocolNegotiation against the normalized type', () => {
    const badValue = normalizeImportedServers(
      wrap({ a: { command: 'x', protocolNegotiation: 'nope' } }),
    );
    expect(badValue.issues[0].message).toContain('protocolNegotiation must be auto or legacy');

    const autoOnSse = normalizeImportedServers(
      wrap({ a: { type: 'sse', url: 'http://a', protocolNegotiation: 'auto' } }),
    );
    expect(autoOnSse.issues[0].message).toContain('auto requires streamable-http');

    const ok = normalizeImportedServers(
      wrap({
        legacy: { type: 'sse', url: 'http://a', protocolNegotiation: 'legacy' },
        auto: { type: 'streamable-http', url: 'http://b', protocolNegotiation: 'auto' },
      }),
    );
    expect(ok.issues).toEqual([]);
    expect(ok.servers[0].config.protocolNegotiation).toBe('legacy');
    expect(ok.servers[1].config.protocolNegotiation).toBe('auto');
  });

  it('validates tags', () => {
    const nonArray = normalizeImportedServers(wrap({ a: { command: 'x', tags: 'y' } }));
    expect(nonArray.issues[0].message).toBe('"tags" must be an array of strings.');

    const nonString = normalizeImportedServers(wrap({ a: { command: 'x', tags: [1] } }));
    expect(nonString.issues[0].message).toBe('"tags" must be an array of strings.');

    const tooLong = normalizeImportedServers(
      wrap({ a: { command: 'x', tags: ['t'.repeat(65)] } }),
    );
    expect(tooLong.issues[0].message).toContain('is longer than');

    const valid = normalizeImportedServers(wrap({ a: { command: 'x', tags: [' b ', 'a'] } }));
    expect(valid.issues).toEqual([]);
    expect(valid.servers[0].config.tags).toEqual(['b', 'a']);
  });

  it('handles null configs and empty tag arrays', () => {
    const r = normalizeImportedServers(wrap({ a: null, b: { command: 'x', tags: [] } }));
    expect(r.issues[0].message).toContain('stdio servers require a "command" field');
    expect(r.servers).toEqual([{ name: 'b', config: { type: 'stdio', command: 'x', args: [] } }]);
  });
});

describe('normalizeImportedServers: #1733 SHARED_KEYS', () => {
  const SHARED = [
    'description',
    'options',
    'enabled',
    'visibility',
    'enableKeepAlive',
    'keepAliveInterval',
    'perSessionClient',
    'startOnDemand',
    'idleTimeoutMs',
    'tools',
    'prompts',
    'passthroughHeaders',
    'proxy',
  ] as const;

  it('carries all 14 shared keys through normalization (per transport rules)', () => {
    const sharedValues = Object.fromEntries(
      SHARED.map((k, i) => [k, i === 0 ? 'desc' : i === 1 ? { timeout: 1 } : i % 2 === 0]),
    );
    // sse 服务器：13 个通用键 + headers 全保留
    const r = normalizeImportedServers(
      wrap({
        a: {
          type: 'sse',
          url: 'http://127.0.0.1:9/sse',
          ...sharedValues,
          headers: { 'X-Trace': '1' },
        },
      }),
    );
    expect(r.issues).toEqual([]);
    const cfg = r.servers[0].config as Record<string, unknown>;
    for (const k of SHARED) {
      expect(cfg[k], k).toBeDefined();
    }
    expect(cfg.headers).toEqual({ 'X-Trace': '1' });
  });

  it('openapi servers carry headers via SHARED_KEYS', () => {
    const r = normalizeImportedServers(
      wrap({
        o: {
          type: 'openapi',
          openapi: { url: 'http://x/openapi.json', version: '3.1.0' },
          headers: { Authorization: 'Bearer t' },
          description: 'd',
        },
      }),
    );
    expect(r.issues).toEqual([]);
    const cfg = r.servers[0].config as Record<string, unknown>;
    expect(cfg.headers).toEqual({ Authorization: 'Bearer t' });
    expect(cfg.description).toBe('d');
  });

  it('stdio servers carry options/env but never headers', () => {
    const r = normalizeImportedServers(
      wrap({
        s: {
          command: 'npx',
          args: [],
          env: { K: 'V' },
          options: { timeout: 5 },
          headers: { 'X-Drop': '1' },
          description: 'd',
        },
      }),
    );
    expect(r.issues).toEqual([]);
    const cfg = r.servers[0].config as Record<string, unknown>;
    expect(cfg.options).toEqual({ timeout: 5 });
    expect(cfg.env).toEqual({ K: 'V' });
    expect(cfg.description).toBe('d');
    expect(cfg.headers).toBeUndefined();
  });

  it('keeps unknown-key issues and tags validation intact', () => {
    const bad = normalizeImportedServers(wrap({ a: { command: 'x', auth: {} } }));
    expect(bad.issues[0].message).toContain('unknown field(s)');
    const badTags = normalizeImportedServers(wrap({ b: { command: 'x', tags: 'nope' } }));
    expect(badTags.issues[0].message).toContain('"tags" must be an array');
  });
});

describe('normalizeImportedServers: graphql (T8.3)', () => {
  it('auto-detects graphql from the graphql block before the url→sse branch (fixture a)', () => {
    const r = normalizeImportedServers(
      wrap({
        a: {
          url: 'https://api.example.com/graphql',
          graphql: {
            schema: 'type Query { a: String }',
            operations: [{ document: 'query A { a }' }],
          },
        },
      }),
    );
    expect(r.issues).toEqual([]);
    expect(r.servers[0].config.type).toBe('graphql');
    expect(r.servers[0].config.url).toBe('https://api.example.com/graphql');
    expect(r.servers[0].config.graphql).toEqual({
      schema: 'type Query { a: String }',
      operations: [{ document: 'query A { a }' }],
    });
  });

  it('parses an explicit "type": "graphql" through parseServerType (fixture b)', () => {
    const r = normalizeImportedServers(
      wrap({ b: { type: 'graphql', url: 'https://api.example.com/graphql' } }),
    );
    expect(r.issues).toEqual([]);
    expect(r.servers[0].config.type).toBe('graphql');
  });

  it('flags a graphql server without a url and skips it', () => {
    const r = normalizeImportedServers(
      wrap({
        c: {
          type: 'graphql',
          graphql: { schema: 'type Query { a: String }', operations: [{ document: 'query A { a }' }] },
        },
      }),
    );
    expect(r.servers).toEqual([]);
    expect(r.issues[0].name).toBe('c');
    expect(r.issues[0].message).toBe('"graphql" servers require a "url" field for the endpoint.');
  });

  it('does not report "graphql" as an unknown top-level key', () => {
    const r = normalizeImportedServers(
      wrap({
        d: {
          type: 'graphql',
          url: 'https://api.example.com/graphql',
          graphql: { schema: 'type Query { a: String }', operations: [{ document: 'query A { a }' }] },
        },
      }),
    );
    expect(r.issues).toEqual([]);
  });
});
