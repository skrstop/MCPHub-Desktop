import { describe, expect, it } from 'vitest';
import type { EnvVar, ServerFormData } from '../types';
import { buildServerPayload } from './serverFormPayload';

const envVars: EnvVar[] = [
  { key: ' A ', value: '1' },
  { key: '', value: 'dropped' },
  { key: 'B', value: '2' },
];

const baseForm = {
  name: ' my-server ',
  description: '  ',
  tags: [' t1 '],
  options: {},
} as unknown as ServerFormData;

describe('buildServerPayload', () => {
  it('builds a stdio payload with command/args/env', () => {
    const form = {
      ...baseForm,
      command: ' npx ',
      args: ['-y', 'x'],
    } as ServerFormData;
    const p = buildServerPayload({ formData: form, serverType: 'stdio', envVars, headerVars: [] });
    expect(p.name).toBe('my-server');
    expect(p.config).toMatchObject({
      type: 'stdio',
      description: '',
      tags: ['t1'],
      command: 'npx',
      args: ['-y', 'x'],
      env: { A: '1', B: '2' },
    });
  });

  it('echoes numeric options and drops invalid ones', () => {
    const form = {
      ...baseForm,
      command: 'x',
      options: {
        timeout: 5000,
        resetTimeoutOnProgress: true,
        maxTotalTimeout: 10000,
      },
    } as unknown as ServerFormData;
    const p = buildServerPayload({ formData: form, serverType: 'stdio', envVars: [], headerVars: [] });
    expect(p.config.options).toEqual({
      timeout: 5000,
      resetTimeoutOnProgress: true,
      maxTotalTimeout: 10000,
    });

    const minimal = buildServerPayload({
      formData: { ...baseForm, command: 'x', options: { timeout: Number.NaN } } as ServerFormData,
      serverType: 'stdio',
      envVars: [],
      headerVars: [],
    });
    expect(minimal.config.options).toEqual({});
  });

  it('validates maxBufferSize', () => {
    const form = {
      ...baseForm,
      command: 'x',
      options: { maxBufferSize: 1024 },
    } as unknown as ServerFormData;
    const p = buildServerPayload({ formData: form, serverType: 'stdio', envVars: [], headerVars: [] });
    expect(p.config.options).toEqual({ maxBufferSize: 1024 });

    const bad = { ...baseForm, command: 'x', options: { maxBufferSize: 0 } } as unknown as ServerFormData;
    expect(() =>
      buildServerPayload({ formData: bad, serverType: 'stdio', envVars: [], headerVars: [] }),
    ).toThrow('options.maxBufferSize must be a positive safe integer in bytes');

    const unsafe = {
      ...baseForm,
      command: 'x',
      options: { maxBufferSize: 1.5 },
    } as unknown as ServerFormData;
    expect(() =>
      buildServerPayload({ formData: unsafe, serverType: 'stdio', envVars: [], headerVars: [] }),
    ).toThrow();
  });

  it('builds an sse payload with keep-alive, oauth and passthrough headers', () => {
    const form = {
      ...baseForm,
      url: ' http://a ',
      passthroughHeaders: 'X-1, X-2,,',
      keepAlive: { enabled: true, interval: 5000 },
      oauth: {
        clientId: ' c ',
        clientSecret: ' s ',
        scopes: 'a, b  c',
        accessToken: 'at',
        refreshToken: 'rt',
        authorizationEndpoint: 'ae',
        tokenEndpoint: 'te',
        resource: 'r',
        allowInsecureTokenEndpoint: true,
        dynamicRegistration: { enabled: true },
        revocationEndpoint: 'rev',
        redirectUri: 'redir',
      },
      protocolNegotiation: 'auto',
    } as unknown as ServerFormData;
    const p = buildServerPayload({ formData: form, serverType: 'sse', envVars, headerVars: envVars });
    expect(p.config).toMatchObject({
      type: 'sse',
      url: 'http://a',
      env: { A: '1', B: '2' },
      headers: { A: '1', B: '2' },
      passthroughHeaders: ['X-1', 'X-2'],
      enableKeepAlive: true,
      keepAliveInterval: 5000,
      protocolNegotiation: undefined,
      oauth: {
        clientId: 'c',
        clientSecret: 's',
        scopes: ['a', 'b', 'c'],
        accessToken: 'at',
        refreshToken: 'rt',
        authorizationEndpoint: 'ae',
        tokenEndpoint: 'te',
        resource: 'r',
        allowInsecureTokenEndpoint: true,
        dynamicRegistration: { enabled: true },
        revocationEndpoint: 'rev',
        redirectUri: 'redir',
      },
    });
  });

  it('defaults keepAliveInterval and disables negotiation for sse', () => {
    const form = {
      ...baseForm,
      url: 'http://a',
      keepAlive: { enabled: true },
    } as unknown as ServerFormData;
    const p = buildServerPayload({ formData: form, serverType: 'sse', envVars: [], headerVars: [] });
    expect(p.config.keepAliveInterval).toBe(60000);
    expect(p.config.protocolNegotiation).toBeUndefined();
    expect(p.config.enableKeepAlive).toBe(true);
  });

  it('keeps protocolNegotiation only for streamable-http', () => {
    const form = {
      ...baseForm,
      url: 'http://a',
      protocolNegotiation: 'legacy',
    } as unknown as ServerFormData;
    const p = buildServerPayload({
      formData: form,
      serverType: 'streamable-http',
      envVars: [],
      headerVars: [],
    });
    expect(p.config.protocolNegotiation).toBe('legacy');
  });

  it('builds an openapi payload with url / schema / security variants', () => {
    const urlForm = {
      ...baseForm,
      openapi: {
        version: '',
        inputMode: 'url',
        url: 'http://spec',
        passthroughHeaders: 'A,B',
        securityType: 'apiKey',
        apiKeyName: 'k',
        apiKeyIn: 'query',
        apiKeyValue: 'v',
      },
    } as unknown as ServerFormData;
    const p1 = buildServerPayload({ formData: urlForm, serverType: 'openapi', envVars: [], headerVars: envVars });
    expect(p1.config.openapi).toEqual({
      version: '3.1.0',
      passthroughHeaders: ['A', 'B'],
      url: 'http://spec',
      security: { type: 'apiKey', apiKey: { name: 'k', in: 'query', value: 'v' } },
    });
    expect(p1.config.headers).toEqual({ A: '1', B: '2' });

    const schemaForm = {
      ...baseForm,
      openapi: {
        inputMode: 'schema',
        schema: '{"openapi":"3.1.0"}',
        securityType: 'http',
        httpScheme: 'basic',
        httpCredentials: 'c',
      },
    } as unknown as ServerFormData;
    const p2 = buildServerPayload({ formData: schemaForm, serverType: 'openapi', envVars: [], headerVars: [] });
    expect(p2.config.openapi!.schema).toEqual({ openapi: '3.1.0' });
    expect(p2.config.openapi!.security).toEqual({
      type: 'http',
      http: { scheme: 'basic', credentials: 'c' },
    });

    const oauth2Form = {
      ...baseForm,
      openapi: { inputMode: 'url', securityType: 'oauth2', oauth2Token: 't' },
    } as unknown as ServerFormData;
    expect(
      buildServerPayload({ formData: oauth2Form, serverType: 'openapi', envVars: [], headerVars: [] })
        .config.openapi!.security,
    ).toEqual({ type: 'oauth2', oauth2: { token: 't' } });

    const oidcForm = {
      ...baseForm,
      openapi: { inputMode: 'url', securityType: 'openIdConnect', openIdConnectUrl: 'u', openIdConnectToken: 't' },
    } as unknown as ServerFormData;
    expect(
      buildServerPayload({ formData: oidcForm, serverType: 'openapi', envVars: [], headerVars: [] })
        .config.openapi!.security,
    ).toEqual({ type: 'openIdConnect', openIdConnect: { url: 'u', token: 't' } });

    const noneForm = {
      ...baseForm,
      openapi: { inputMode: 'url', securityType: 'none' },
    } as unknown as ServerFormData;
    expect(
      buildServerPayload({ formData: noneForm, serverType: 'openapi', envVars: [], headerVars: [] })
        .config.openapi!.security,
    ).toBeUndefined();
  });

  it('builds openapi specSecurity variants (origin #1079/#1604)', () => {
    // '' (inherit) → no specSecurity emitted.
    const inheritForm = {
      ...baseForm,
      openapi: { inputMode: 'url', specSecurityType: '' },
    } as unknown as ServerFormData;
    expect(
      buildServerPayload({ formData: inheritForm, serverType: 'openapi', envVars: [], headerVars: [] })
        .config.openapi!.specSecurity,
    ).toBeUndefined();

    // 'none' → anonymous download marker.
    const noneForm = {
      ...baseForm,
      openapi: { inputMode: 'url', specSecurityType: 'none' },
    } as unknown as ServerFormData;
    expect(
      buildServerPayload({ formData: noneForm, serverType: 'openapi', envVars: [], headerVars: [] })
        .config.openapi!.specSecurity,
    ).toEqual({ type: 'none' });

    // apiKey → dedicated header credential.
    const apiKeyForm = {
      ...baseForm,
      openapi: {
        inputMode: 'url',
        specSecurityType: 'apiKey',
        specApiKeyName: 'X-Spec-Key',
        specApiKeyValue: 'sv',
      },
    } as unknown as ServerFormData;
    expect(
      buildServerPayload({ formData: apiKeyForm, serverType: 'openapi', envVars: [], headerVars: [] })
        .config.openapi!.specSecurity,
    ).toEqual({ type: 'apiKey', apiKey: { name: 'X-Spec-Key', in: 'header', value: 'sv' } });

    // http → dedicated basic/bearer credential.
    const httpForm = {
      ...baseForm,
      openapi: {
        inputMode: 'url',
        specSecurityType: 'http',
        specHttpScheme: 'basic',
        specHttpCredentials: 'cred',
      },
    } as unknown as ServerFormData;
    expect(
      buildServerPayload({ formData: httpForm, serverType: 'openapi', envVars: [], headerVars: [] })
        .config.openapi!.specSecurity,
    ).toEqual({ type: 'http', http: { scheme: 'basic', credentials: 'cred' } });

    // oauth2 → static token only.
    const oauth2Form = {
      ...baseForm,
      openapi: { inputMode: 'url', specSecurityType: 'oauth2', specOauth2Token: 'tok' },
    } as unknown as ServerFormData;
    expect(
      buildServerPayload({ formData: oauth2Form, serverType: 'openapi', envVars: [], headerVars: [] })
        .config.openapi!.specSecurity,
    ).toEqual({ type: 'oauth2', oauth2: { token: 'tok' } });
  });

  it('throws on invalid schema JSON', () => {
    const form = {
      ...baseForm,
      openapi: { inputMode: 'schema', schema: '{oops' },
    } as unknown as ServerFormData;
    expect(() =>
      buildServerPayload({ formData: form, serverType: 'openapi', envVars: [], headerVars: [] }),
    ).toThrow('Invalid JSON schema format');
  });

  it('handles perSessionClient and stdio start-on-demand scoping', () => {
    const stdioOn = {
      ...baseForm,
      command: 'x',
      perSessionClient: true,
      startOnDemand: true,
      idleTimeoutMs: 1000,
    } as unknown as ServerFormData;
    const p1 = buildServerPayload({ formData: stdioOn, serverType: 'stdio', envVars: [], headerVars: [] });
    expect(p1.config.perSessionClient).toBe(true);
    expect(p1.config.startOnDemand).toBe(true);
    expect(p1.config.idleTimeoutMs).toBe(1000);

    const stdioDefault = {
      ...baseForm,
      command: 'x',
      startOnDemand: true,
    } as unknown as ServerFormData;
    const p2 = buildServerPayload({ formData: stdioDefault, serverType: 'stdio', envVars: [], headerVars: [] });
    expect(p2.config.idleTimeoutMs).toBe(300000);

    const sseForm = { ...baseForm, url: 'http://a', perSessionClient: true } as unknown as ServerFormData;
    const p3 = buildServerPayload({ formData: sseForm, serverType: 'sse', envVars: [], headerVars: [] });
    expect(p3.config.perSessionClient).toBe(true);
    expect(p3.config.startOnDemand).toBeUndefined();

    const openapiForm = {
      ...baseForm,
      openapi: { inputMode: 'url' },
      perSessionClient: true,
    } as unknown as ServerFormData;
    const p4 = buildServerPayload({ formData: openapiForm, serverType: 'openapi', envVars: [], headerVars: [] });
    expect(p4.config.perSessionClient).toBeUndefined();
  });

  it('round-trips the proxy config', () => {
    const form = { ...baseForm, command: 'x', proxy: { enabled: true } } as unknown as ServerFormData;
    const p = buildServerPayload({ formData: form, serverType: 'stdio', envVars: [], headerVars: [] });
    expect(p.config.proxy).toEqual({ enabled: true });
  });
});

describe('buildServerPayload: sparse field fallbacks', () => {
  it('emits only the provided oauth fields', () => {
    const form = {
      ...baseForm,
      url: 'http://a',
      oauth: { clientId: 'c', scopes: ' , ', allowInsecureTokenEndpoint: false },
    } as unknown as ServerFormData;
    const p = buildServerPayload({ formData: form, serverType: 'sse', envVars: [], headerVars: [] });
    expect(p.config.oauth).toEqual({ clientId: 'c', allowInsecureTokenEndpoint: false });
  });

  it('defaults openapi version/passthroughHeaders and security sub-fields', () => {
    const form = {
      ...baseForm,
      openapi: { inputMode: 'schema', schema: '{"a":1}', securityType: 'apiKey' },
    } as unknown as ServerFormData;
    const p = buildServerPayload({ formData: form, serverType: 'openapi', envVars: [], headerVars: [] });
    expect(p.config.openapi).toEqual({
      version: '3.1.0',
      passthroughHeaders: [],
      schema: { a: 1 },
      security: { type: 'apiKey', apiKey: { name: '', in: 'header', value: '' } },
    });

    const httpForm = {
      ...baseForm,
      openapi: { inputMode: 'url', securityType: 'http' },
    } as unknown as ServerFormData;
    expect(
      buildServerPayload({ formData: httpForm, serverType: 'openapi', envVars: [], headerVars: [] })
        .config.openapi!.security,
    ).toEqual({ type: 'http', http: { scheme: 'bearer', credentials: '' } });

    const oauth2Form = {
      ...baseForm,
      openapi: { inputMode: 'url', securityType: 'oauth2' },
    } as unknown as ServerFormData;
    expect(
      buildServerPayload({ formData: oauth2Form, serverType: 'openapi', envVars: [], headerVars: [] })
        .config.openapi!.security,
    ).toEqual({ type: 'oauth2', oauth2: { token: '' } });

    const oidcForm = {
      ...baseForm,
      openapi: { inputMode: 'url', securityType: 'openIdConnect' },
    } as unknown as ServerFormData;
    expect(
      buildServerPayload({ formData: oidcForm, serverType: 'openapi', envVars: [], headerVars: [] })
        .config.openapi!.security,
    ).toEqual({
      type: 'openIdConnect',
      openIdConnect: { url: '', token: '' },
    });
  });

  it('emits an empty oauth object when nothing is set', () => {
    const form = { ...baseForm, url: 'http://a', oauth: {} } as unknown as ServerFormData;
    const p = buildServerPayload({ formData: form, serverType: 'sse', envVars: [], headerVars: [] });
    expect(p.config.oauth).toEqual({});
  });

  it('skips the openapi schema block when inputMode is schema without schema', () => {
    const form = {
      ...baseForm,
      openapi: { inputMode: 'schema' },
    } as unknown as ServerFormData;
    const p = buildServerPayload({ formData: form, serverType: 'openapi', envVars: [], headerVars: [] });
    expect(p.config.openapi).toEqual({ version: '3.1.0', passthroughHeaders: [] });
    expect(p.config.openapi!.url).toBeUndefined();
    expect(p.config.openapi!.schema).toBeUndefined();
  });

  it('skips absent optional option fields', () => {
    const form = { ...baseForm, command: 'x' } as ServerFormData;
    const p = buildServerPayload({ formData: form, serverType: 'stdio', envVars: [], headerVars: [] });
    expect(p.config.options).toEqual({});
  });
});

describe('buildServerPayload: #1547 rewrite regression (G1-G10)', () => {
  const base = baseForm as ServerFormData;

  it('G1: round-trips the stored proxychains config untouched', () => {
    const proxy = { enabled: true, type: 'socks5' as const, host: '127.0.0.1', port: 1080 };
    const form = { ...base, command: 'x', proxy } as ServerFormData;
    const p = buildServerPayload({ formData: form, serverType: 'stdio', envVars: [], headerVars: [] });
    expect(p.config.proxy).toEqual(proxy);
  });

  it('G2: keeps perSessionClient when set, drops it for openapi', () => {
    const form = { ...base, url: 'https://x/mcp', perSessionClient: true } as ServerFormData;
    const p = buildServerPayload({ formData: form, serverType: 'streamable-http', envVars: [], headerVars: [] });
    expect(p.config.perSessionClient).toBe(true);
    const oa = { ...base, openapi: { inputMode: 'url' as const, url: 'https://x/openapi.json', perSessionClient: true } } as unknown as ServerFormData;
    const p2 = buildServerPayload({ formData: oa, serverType: 'openapi', envVars: [], headerVars: [] });
    expect(p2.config.perSessionClient).toBeUndefined();
  });

  it('G3: keepAlive enabled carries interval; disabled clears it', () => {
    const form = { ...base, url: 'https://x/mcp', keepAlive: { enabled: true, interval: 30000 } } as ServerFormData;
    const p = buildServerPayload({ formData: form, serverType: 'sse', envVars: [], headerVars: [] });
    expect(p.config.enableKeepAlive).toBe(true);
    expect(p.config.keepAliveInterval).toBe(30000);
    const off = { ...base, url: 'https://x/mcp', keepAlive: { enabled: false, interval: 30000 } } as ServerFormData;
    const p2 = buildServerPayload({ formData: off, serverType: 'sse', envVars: [], headerVars: [] });
    expect(p2.config.enableKeepAlive).toBe(false);
    expect(p2.config.keepAliveInterval).toBeUndefined();
  });

  it('G4: protocolNegotiation only applies to streamable-http', () => {
    const form = { ...base, url: 'https://x/mcp', protocolNegotiation: 'legacy' as const } as ServerFormData;
    const p = buildServerPayload({ formData: form, serverType: 'streamable-http', envVars: [], headerVars: [] });
    expect(p.config.protocolNegotiation).toBe('legacy');
    const p2 = buildServerPayload({ formData: form, serverType: 'sse', envVars: [], headerVars: [] });
    expect(p2.config.protocolNegotiation).toBeUndefined();
  });

  it('G5: openapi specSecurity is emitted from form fields', () => {
    const form = {
      ...base,
      openapi: {
        inputMode: 'url' as const,
        url: 'https://x/openapi.json',
        specSecurityType: 'http' as const,
        specHttpScheme: 'bearer' as const,
        specHttpCredentials: 'tok',
      },
    } as ServerFormData;
    const p = buildServerPayload({ formData: form, serverType: 'openapi', envVars: [], headerVars: [] });
    expect(p.config.openapi?.specSecurity).toEqual({
      type: 'http',
      http: { scheme: 'bearer', credentials: 'tok' },
    });
  });

  it('G6: metadata links round-trip and clear on empty', () => {
    const form = {
      ...base,
      command: 'x',
      repositoryUrl: ' https://github.com/a/b ',
      documentationUrl: 'https://docs.example.com',
    } as ServerFormData;
    const p = buildServerPayload({ formData: form, serverType: 'stdio', envVars: [], headerVars: [] });
    expect(p.config.repositoryUrl).toBe('https://github.com/a/b');
    expect(p.config.documentationUrl).toBe('https://docs.example.com');
    const cleared = { ...base, command: 'x', repositoryUrl: '  ', documentationUrl: '' } as ServerFormData;
    const p2 = buildServerPayload({ formData: cleared, serverType: 'stdio', envVars: [], headerVars: [] });
    expect(p2.config.repositoryUrl).toBeUndefined();
    expect(p2.config.documentationUrl).toBeUndefined();
  });

  it('G8: non-editable OAuth sub-fields round-trip (dynamicRegistration/redirectUri/revocationEndpoint/authorizationParams)', () => {
    const dyn = { enabled: true, issuer: 'https://i' };
    const form = {
      ...base,
      url: 'https://x/mcp',
      oauth: {
        clientId: 'c',
        dynamicRegistration: dyn,
        redirectUri: 'http://localhost:3000/cb',
        revocationEndpoint: 'https://x/revoke',
        authorizationParams: { access_type: 'offline' },
      },
    } as unknown as ServerFormData;
    const p = buildServerPayload({ formData: form, serverType: 'streamable-http', envVars: [], headerVars: [] });
    expect(p.config.oauth?.dynamicRegistration).toEqual(dyn);
    expect(p.config.oauth?.redirectUri).toBe('http://localhost:3000/cb');
    expect(p.config.oauth?.revocationEndpoint).toBe('https://x/revoke');
    expect(p.config.oauth?.authorizationParams).toEqual({ access_type: 'offline' });
  });

  it('#1646: unre-filled hidden rows retain; deleted keys land in removeValues; revealed/edited values are sent', () => {
    const form = { ...base, command: 'x' } as ServerFormData;
    const envVars: EnvVar[] = [
      { key: 'KEEP', value: '', retain: true, hidden: true },
      { key: 'NEW', value: 'v' },
    ];
    const p = buildServerPayload({
      formData: form,
      serverType: 'stdio',
      envVars,
      headerVars: [],
      originalKeys: { env: ['KEEP', 'GONE', 'OLD'] },
    });
    expect(p.config.env).toEqual({ NEW: 'v' });
    expect(p.config.retainValues).toEqual({ env: ['KEEP'] });
    expect(p.config.removeValues).toEqual({ env: ['GONE', 'OLD'] });
  });

  it('#1646: revealed (eye) value is sent as a replacement, not retained', () => {
    const form = { ...base, command: 'x' } as ServerFormData;
    const envVars: EnvVar[] = [{ key: 'SECRET', value: 'hush', retain: false, hidden: true }];
    const p = buildServerPayload({
      formData: form,
      serverType: 'stdio',
      envVars,
      headerVars: [],
      originalKeys: { env: ['SECRET'] },
    });
    expect(p.config.env).toEqual({ SECRET: 'hush' });
    expect(p.config.retainValues).toBeUndefined();
    expect(p.config.removeValues).toBeUndefined();
  });

  it('G10: duplicate/create prefill produces a full standalone payload (no edit-only fields)', () => {
    const form = { ...base, command: 'x', env: [] } as ServerFormData;
    const p = buildServerPayload({ formData: form, serverType: 'stdio', envVars: [], headerVars: [] });
    expect(p.config.retainValues).toBeUndefined();
    expect(p.config.removeValues).toBeUndefined();
    expect(p.config.expectedVisibleValues).toBeUndefined();
  });
});

describe('buildServerPayload: #1767 credential slot prefix', () => {
  const formWithSlots = (slots: unknown[]) =>
    ({
      ...baseForm,
      command: 'x',
      url: 'http://127.0.0.1:9/mcp',
      credentialTemplate: slots,
    }) as unknown as ServerFormData;

  it('carries prefix only for headers slots with a non-empty prefix', () => {
    const p = buildServerPayload({
      formData: formWithSlots([
        { target: 'headers', name: 'X-Token', label: 'Token', prefix: 'Bearer ' },
        { target: 'env', name: 'K', prefix: 'strip-me' },
        { target: 'headers', name: 'X-Empty', prefix: '' },
      ]),
      serverType: 'streamable-http',
      envVars: [],
      headerVars: [],
    });
    const slots = p.config.credentialTemplate as unknown as Array<Record<string, unknown>>;
    expect(slots[0]).toMatchObject({ target: 'headers', prefix: 'Bearer ' });
    expect(slots[1].prefix).toBeUndefined();
    expect(slots[2].prefix).toBeUndefined();
  });

  it('keeps empty template array → undefined semantics', () => {
    const p = buildServerPayload({
      formData: formWithSlots([]),
      serverType: 'streamable-http',
      envVars: [],
      headerVars: [],
    });
    expect(p.config.credentialTemplate).toBeUndefined();
  });
});

describe('buildServerPayload: graphql (T8.2/T8.3)', () => {
  const graphqlForm = (graphql: Record<string, unknown>) =>
    ({ ...baseForm, command: '', graphql }) as unknown as ServerFormData;

  it('builds an inline-schema graphql config with endpoint as url', () => {
    const p = buildServerPayload({
      formData: graphqlForm({
        endpoint: ' https://api.example.com/graphql ',
        schema: 'type Query { a: String }',
        operations: [{ inputMode: 'inline', document: ' query A { a } ', description: ' Op ' }],
        securityType: 'none',
        passthroughHeaders: 'A, B',
      }),
      serverType: 'graphql',
      envVars: [],
      headerVars: [],
    });
    expect(p.config.url).toBe('https://api.example.com/graphql');
    expect(p.config.graphql).toEqual({
      schema: 'type Query { a: String }',
      operations: [{ document: 'query A { a }', description: 'Op' }],
      passthroughHeaders: ['A', 'B'],
    });
    expect(p.config.graphql!.security).toBeUndefined();
  });

  it('builds a path-schema graphql config with root', () => {
    const p = buildServerPayload({
      formData: graphqlForm({
        endpoint: 'https://api.example.com/graphql',
        schemaInputMode: 'path',
        schemaPath: ' schema.graphql ',
        root: ' /srv/graphql ',
        operations: [],
        securityType: 'none',
      }),
      serverType: 'graphql',
      envVars: [],
      headerVars: [],
    });
    expect(p.config.graphql).toMatchObject({
      schemaPath: 'schema.graphql',
      root: '/srv/graphql',
    });
    expect(p.config.graphql!.operations).toBeUndefined();
  });

  it('emits exactly one of document|path per operation', () => {
    const p = buildServerPayload({
      formData: graphqlForm({
        endpoint: 'https://api.example.com/graphql',
        schema: 'type Query { a: String }',
        operations: [
          { inputMode: 'inline', document: 'query A { a }', path: 'should-be-dropped' },
          { inputMode: 'path', path: 'ops/b.graphql', document: 'should-be-dropped' },
        ],
        securityType: 'none',
      }),
      serverType: 'graphql',
      envVars: [],
      headerVars: [],
    });
    expect(p.config.graphql!.operations).toEqual([
      { document: 'query A { a }', description: undefined },
      { path: 'ops/b.graphql', description: undefined },
    ]);
  });

  it('assembles all five security shapes', () => {
    const build = (securityType: string, extra: Record<string, unknown> = {}) =>
      buildServerPayload({
        formData: graphqlForm({
          endpoint: 'https://api.example.com/graphql',
          schema: 'type Query { a: String }',
          operations: [{ inputMode: 'inline', document: 'query A { a }' }],
          securityType,
          ...extra,
        }),
        serverType: 'graphql',
        envVars: [],
        headerVars: [],
      }).config.graphql!.security;

    expect(build('none')).toBeUndefined();
    expect(
      build('apiKey', { apiKeyName: 'X-Key', apiKeyIn: 'query', apiKeyValue: 'secret' }),
    ).toEqual({ type: 'apiKey', apiKey: { name: 'X-Key', in: 'query', value: 'secret' } });
    expect(build('http', { httpScheme: 'basic', httpCredentials: 'user:pass' })).toEqual({
      type: 'http',
      http: { scheme: 'basic', credentials: 'user:pass' },
    });
    expect(
      build('oauth2', {
        oauth2TokenUrl: 'https://a/token',
        oauth2ClientId: 'cid',
        oauth2ClientSecret: 'csec',
        oauth2Token: 'tok',
      }),
    ).toEqual({
      type: 'oauth2',
      oauth2: { tokenUrl: 'https://a/token', clientId: 'cid', clientSecret: 'csec', token: 'tok' },
    });
    expect(
      build('openIdConnect', { openIdConnectUrl: 'https://a/.well-known', openIdConnectToken: 'idt' }),
    ).toEqual({
      type: 'openIdConnect',
      openIdConnect: { url: 'https://a/.well-known', token: 'idt' },
    });
  });
});
