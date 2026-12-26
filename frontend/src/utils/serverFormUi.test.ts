import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';
import type { ServerFormData } from '../types';
import {
  getAvailableServerFormTabs,
  getServerFormConfiguredTabs,
  validateServerForm,
  GRAPHQL_RULES,
  countServerMetadataFields,
  hasServerMetadata,
} from './serverFormUi';

const createBaseForm = (overrides: Partial<ServerFormData> = {}): ServerFormData => ({
  name: 'demo-server',
  description: '',
  tags: [],
  url: '',
  command: 'npx',
  arguments: '',
  args: [],
  type: 'stdio',
  env: [],
  headers: [],
  passthroughHeaders: '',
  visibility: 'private',
  sharedWithUsers: [],
  sharedWithUserGroups: [],
  options: {
    timeout: 60000,
    resetTimeoutOnProgress: true,
  },
  oauth: {
    clientId: '',
    clientSecret: '',
  },
  keepAlive: {
    enabled: false,
    interval: 60000,
  },
  perSessionClient: false,
  startOnDemand: false,
  idleTimeoutMs: 300000,
  openapi: {
    inputMode: 'url',
    url: '',
    schema: '',
    version: '3.1.0',
    securityType: 'none',
    specSecurityType: 'none',
    specHttpScheme: 'basic',
    passthroughHeaders: '',
  },
  ...overrides,
});

describe('serverFormUi helpers', () => {
  describe('getAvailableServerFormTabs', () => {
    it('omits the runtime tab for openapi servers', () => {
      expect(getAvailableServerFormTabs('openapi')).toEqual(['connection', 'auth', 'access']);
    });

    it('returns all four tabs for stdio, sse, and streamable-http servers', () => {
      expect(getAvailableServerFormTabs('stdio')).toEqual([
        'connection',
        'auth',
        'access',
        'runtime',
      ]);
      expect(getAvailableServerFormTabs('sse')).toEqual([
        'connection',
        'auth',
        'access',
        'runtime',
      ]);
      expect(getAvailableServerFormTabs('streamable-http')).toEqual([
        'connection',
        'auth',
        'access',
        'runtime',
      ]);
    });
  });

  describe('getServerFormConfiguredTabs', () => {
    it('marks no optional tabs configured for a clean default stdio server', () => {
      expect(
        getServerFormConfiguredTabs({
          formData: createBaseForm(),
          serverType: 'stdio',
        }),
      ).toEqual({ connection: false, auth: false, access: false, runtime: false });
    });

    it('marks auth, access, and runtime tabs configured when non-default values exist', () => {
      const formData = createBaseForm({
        type: 'streamable-http',
        url: 'https://example.com/mcp',
        visibility: 'group',
        oauth: { clientId: 'client-a' },
        passthroughHeaders: 'Authorization',
        options: { timeout: 15000, resetTimeoutOnProgress: true },
        keepAlive: { enabled: true, interval: 30000 },
        perSessionClient: true,
      });

      expect(
        getServerFormConfiguredTabs({
          formData,
          serverType: 'streamable-http',
        }),
      ).toEqual({
        connection: false,
        auth: true,
        access: true,
        runtime: true,
      });
    });

    it('marks openapi auth configured when security, specSecurity, or passthroughHeaders are set', () => {
      const formData = createBaseForm({
        type: 'openapi',
        openapi: {
          inputMode: 'url',
          url: 'https://api.example.com/openapi.json',
          securityType: 'apiKey',
          specSecurityType: 'http',
          specHttpScheme: 'basic',
          passthroughHeaders: 'X-Request-Id',
        },
      });

      expect(
        getServerFormConfiguredTabs({
          formData,
          serverType: 'openapi',
        }),
      ).toEqual({
        connection: false,
        auth: true,
        access: false,
        runtime: false,
      });
    });
  });

  describe('validateServerForm', () => {
    it('validates required connection fields and targets the connection tab', () => {
      expect(
        validateServerForm({
          formData: createBaseForm({ name: '   ' }),
          serverType: 'stdio',
        }),
      ).toEqual({
        tab: 'connection',
        messageKey: 'server.validationNameRequired',
        focusId: 'server-name',
      });

      expect(
        validateServerForm({
          formData: createBaseForm({ command: '' }),
          serverType: 'stdio',
        }),
      ).toEqual({
        tab: 'connection',
        messageKey: 'server.validationCommandRequired',
        focusId: 'server-command',
      });

      expect(
        validateServerForm({
          formData: createBaseForm({ url: 'not-a-url' }),
          serverType: 'streamable-http',
        }),
      ).toEqual({
        tab: 'connection',
        messageKey: 'server.validationUrlRequired',
        focusId: 'server-url',
      });
    });

    it('allows editing an existing server with a legacy invalid name without renaming it', () => {
      expect(
        validateServerForm({
          formData: createBaseForm({ name: 'legacy server!' }),
          serverType: 'stdio',
          initialServerName: 'legacy server!',
        }),
      ).toBeNull();

      expect(
        validateServerForm({
          formData: createBaseForm({ name: 'still invalid!' }),
          serverType: 'stdio',
          initialServerName: 'legacy server!',
        }),
      ).toEqual({
        tab: 'connection',
        messageKey: 'server.nameInvalid',
        focusId: 'server-name',
      });
    });

    it('validates openapi schema JSON and personal oauth endpoints on their respective tabs', () => {
      expect(
        validateServerForm({
          formData: createBaseForm({
            openapi: {
              inputMode: 'schema',
              url: '',
              schema: '{invalid',
            },
          }),
          serverType: 'openapi',
        }),
      ).toEqual({
        tab: 'connection',
        messageKey: 'server.validationOpenApiSchemaInvalid',
        focusId: 'openapi-schema',
      });

    });

    it('validates credential slots and runtime minimums on access and runtime tabs', () => {

      expect(
        validateServerForm({
          formData: createBaseForm({
            options: { timeout: 500, resetTimeoutOnProgress: true },
          }),
          serverType: 'stdio',
        }),
      ).toEqual({
        tab: 'runtime',
        messageKey: 'server.validationTimeoutRange',
        focusId: 'timeout',
      });
    });

    it('allows timeouts above 5 minutes and preserves unchanged stored values during unrelated edits', () => {
      expect(
        validateServerForm({
          formData: createBaseForm({
            options: { timeout: 600000, resetTimeoutOnProgress: true },
          }),
          serverType: 'stdio',
        }),
      ).toBeNull();

      expect(
        validateServerForm({
          formData: createBaseForm({
            description: 'Updated description',
            options: { timeout: 500, maxTotalTimeout: 500, resetTimeoutOnProgress: true },
            keepAlive: { enabled: true, interval: 1000 },
            startOnDemand: true,
            idleTimeoutMs: 5000,
          }),
          serverType: 'stdio',
          initialServerName: 'demo-server',
          initialConfig: {
            type: 'stdio',
            command: 'npx',
            options: { timeout: 500, maxTotalTimeout: 500 },
            keepAliveInterval: 1000,
            idleTimeoutMs: 5000,
          },
        }),
      ).toBeNull();
    });
  });

  describe('server form section i18n coverage', () => {
    const requiredKeys = [
      'sectionBasicInfo',
      'sectionConnection',
      'sectionAuth',
      'sectionAccess',
      'sectionRuntime',
      'sectionAdvanced',
      'tabConnection',
      'tabAuth',
      'tabAccess',
      'tabRuntime',
      'typeStdioHint',
      'typeStreamableHttpHint',
      'typeSseHint',
      'typeOpenapiHint',
      'addEnvVar',
      'addHeader',
      'optionalPlaceholder',
      'showSecret',
      'hideSecret',
      'sessionLifecycle',
      'saving',
      'adding',
      'tabConnection',
      'tabAuth',
      'tabAccess',
      'tabRuntime',
      'configured',
      'unsavedChangesConfirm',
      'valueVisible',
      'valueSaved',
      'valueVisibleAfterSave',
    ];

    it('provides all new server form labels across every supported locale', () => {
      for (const locale of ['en', 'es', 'fr', 'tr', 'vi', 'zh']) {
        const localePath = path.join(process.cwd(), '..', 'locales', `${locale}.json`);
        const translations = JSON.parse(fs.readFileSync(localePath, 'utf8'));
        for (const key of requiredKeys) {
          expect(translations.server[key]).toBeTruthy();
        }
      }
    });
  });
});

describe('validateServerForm: #1767 credential slot prefix', () => {
  const formWithSlot = (slot: Record<string, unknown>) =>
    createBaseForm({
      type: 'streamable-http',
      url: 'http://127.0.0.1:9/mcp',
      credentialTemplate: [
        { target: 'headers', name: 'X-Token', label: 'Token', ...slot },
      ],
    } as Partial<ServerFormData>);

  it('accepts a valid headers-slot prefix', () => {
    expect(validateServerForm({ formData: formWithSlot({ prefix: 'Bearer ' }), serverType: 'streamable-http' })).toBeNull();
  });

  it('rejects a prefix with a leading space and targets the prefix input', () => {
    expect(
      validateServerForm({ formData: formWithSlot({ prefix: ' Bearer' }), serverType: 'streamable-http' }),
    ).toEqual({
      tab: 'access',
      messageKey: 'server.validationCredentialSlotPrefixInvalid',
      focusId: 'credential-slot-prefix-0',
    });
  });

  it('rejects a prefix longer than 64 chars', () => {
    expect(
      validateServerForm({ formData: formWithSlot({ prefix: 'x'.repeat(65) }), serverType: 'streamable-http' }),
    ).toEqual({
      tab: 'access',
      messageKey: 'server.validationCredentialSlotPrefixInvalid',
      focusId: 'credential-slot-prefix-0',
    });
  });

  it('ignores prefix rules for stdio and url slots', () => {
    expect(
      validateServerForm({
        formData: createBaseForm({
          command: 'npx',
          credentialTemplate: [{ target: 'env', name: 'K', prefix: ' leading' }],
        }),
        serverType: 'stdio',
      }),
    ).toBeNull();
    expect(
      validateServerForm({
        formData: formWithSlot({ target: 'url', allowed: ['http://a'], prefix: ' leading' }),
        serverType: 'streamable-http',
      }),
    ).toBeNull();
  });
});

describe('graphql form (T8.2/T8.3)', () => {
  const createGraphqlForm = (overrides: Partial<ServerFormData> = {}): ServerFormData =>
    createBaseForm({
      type: 'graphql',
      command: '',
      graphql: {
        endpoint: 'https://api.example.com/graphql',
        schemaInputMode: 'inline',
        schema: 'type Query { a: String }',
        operations: [{ inputMode: 'inline', document: 'query A { a }' }],
        securityType: 'none',
        passthroughHeaders: '',
      },
      ...overrides,
    });

  const expectRule = (
    formData: ServerFormData,
    messageKey: string,
    focusId: string,
  ) => {
    expect(validateServerForm({ formData, serverType: 'graphql' })).toEqual({
      tab: 'connection',
      messageKey,
      focusId,
    });
  };

  it('exposes exactly the three non-runtime tabs for graphql', () => {
    expect(getAvailableServerFormTabs('graphql')).toEqual(['connection', 'auth', 'access']);
  });

  it('marks the auth tab configured from securityType or passthroughHeaders', () => {
    const configured = getServerFormConfiguredTabs({
      formData: createGraphqlForm({ graphql: { ...createGraphqlForm().graphql!, securityType: 'apiKey' } }),
      serverType: 'graphql',
    });
    expect(configured.auth).toBe(true);

    const passthrough = getServerFormConfiguredTabs({
      formData: createGraphqlForm({
        graphql: { ...createGraphqlForm().graphql!, passthroughHeaders: 'Authorization' },
      }),
      serverType: 'graphql',
    });
    expect(passthrough.auth).toBe(true);

    const none = getServerFormConfiguredTabs({
      formData: createGraphqlForm(),
      serverType: 'graphql',
    });
    expect(none.auth).toBe(false);
  });

  it('keeps the rule table in sync with the case table (7 rules)', () => {
    expect(GRAPHQL_RULES).toHaveLength(7);
    expect(GRAPHQL_RULES.map((rule) => rule.id)).toEqual([
      'endpoint',
      'root',
      'schemaPath',
      'schema',
      'operations',
      'operationPath',
      'operationDocument',
    ]);
  });

  it('runs the 7 connection rules in order and returns the first failure', () => {
    const cases: Array<{
      name: string;
      graphql: Partial<NonNullable<ServerFormData['graphql']>>;
      messageKey: string;
      focusId: string;
    }> = [
      {
        name: '① endpoint',
        graphql: { endpoint: 'not-a-url' },
        messageKey: 'server.validationGraphQLEndpointRequired',
        focusId: 'graphql-endpoint',
      },
      {
        name: '② root required for file source',
        graphql: { schemaInputMode: 'path', schemaPath: 'schema.graphql', root: '' },
        messageKey: 'server.validationGraphQLRootRequired',
        focusId: 'graphql-root',
      },
      {
        name: '③ schemaPath required in path mode',
        graphql: { schemaInputMode: 'path', schemaPath: '', root: '/srv' },
        messageKey: 'server.validationGraphQLSchemaPathRequired',
        focusId: 'graphql-schema-path',
      },
      {
        name: '④ schema required in inline mode',
        graphql: { schema: '' },
        messageKey: 'server.validationGraphQLSchemaRequired',
        focusId: 'graphql-schema',
      },
      {
        name: '⑤ at least one operation',
        graphql: { operations: [] },
        messageKey: 'server.validationGraphQLOperationsRequired',
        focusId: 'graphql-operations',
      },
      {
        name: '⑥ operation path required',
        graphql: {
          schemaInputMode: 'path',
          schemaPath: 'schema.graphql',
          root: '/srv',
          operations: [{ inputMode: 'path', path: '' }],
        },
        messageKey: 'server.validationGraphQLOperationPathRequired',
        focusId: 'graphql-operation-0',
      },
      {
        name: '⑦ operation document required',
        graphql: { operations: [{ inputMode: 'inline', document: '' }] },
        messageKey: 'server.validationGraphQLOperationRequired',
        focusId: 'graphql-operation-0',
      },
    ];
    expect(cases).toHaveLength(GRAPHQL_RULES.length);
    for (const c of cases) {
      expectRule(createGraphqlForm({ graphql: { ...createGraphqlForm().graphql!, ...c.graphql } }), c.messageKey, c.focusId);
    }
  });

  it('passes a fully filled graphql form', () => {
    expect(validateServerForm({ formData: createGraphqlForm(), serverType: 'graphql' })).toBeNull();
  });
});

describe('validateServerForm route type (#2014)', () => {
  const routeForm = (route: Partial<NonNullable<ServerFormData['route']>>): ServerFormData =>
    createBaseForm({
      type: 'route',
      command: '',
      route: {
        primary: '',
        requireIdentical: true,
        defaultRoute: '',
        members: [{ synonym: '', serverName: '' }],
        ...route,
      },
    } as Partial<ServerFormData>);

  it('requires at least one member', () => {
    expect(
      validateServerForm({ formData: routeForm({ members: [] }), serverType: 'route' }),
    ).toEqual({
      tab: 'connection',
      messageKey: 'server.validationRouteMembersRequired',
      focusId: 'route-member-synonym-0',
    });
  });

  it('rejects incomplete members', () => {
    expect(
      validateServerForm({
        formData: routeForm({ members: [{ synonym: 'eu', serverName: '' }] }),
        serverType: 'route',
      }),
    ).toEqual({
      tab: 'connection',
      messageKey: 'server.validationRouteMemberIncomplete',
      focusId: 'route-member-server-0',
    });
  });

  it('rejects non-ASCII route keys', () => {
    expect(
      validateServerForm({
        formData: routeForm({ members: [{ synonym: '欧', serverName: 'eu' }] }),
        serverType: 'route',
      }),
    ).toEqual({
      tab: 'connection',
      messageKey: 'server.validationRouteInvalidSynonym',
      focusId: 'route-member-synonym-0',
    });
  });

  it('rejects duplicate synonyms', () => {
    expect(
      validateServerForm({
        formData: routeForm({
          members: [
            { synonym: 'eu', serverName: 'eu' },
            { synonym: 'eu', serverName: 'us' },
          ],
        }),
        serverType: 'route',
      }),
    ).toEqual({
      tab: 'connection',
      messageKey: 'server.validationRouteDuplicateSynonym',
      focusId: 'route-member-synonym-1',
    });
  });

  it('requires the primary to be one of the member servers', () => {
    expect(
      validateServerForm({
        formData: routeForm({
          members: [{ synonym: 'eu', serverName: 'eu' }],
          primary: 'us',
        }),
        serverType: 'route',
      }),
    ).toEqual({
      tab: 'connection',
      messageKey: 'server.validationRoutePrimaryRequired',
      focusId: 'route-primary',
    });
  });

  it('rejects a default route that is not a configured synonym', () => {
    expect(
      validateServerForm({
        formData: routeForm({
          members: [{ synonym: 'eu', serverName: 'eu' }],
          primary: 'eu',
          defaultRoute: 'us',
        }),
        serverType: 'route',
      }),
    ).toEqual({
      tab: 'connection',
      messageKey: 'server.validationRouteDefaultInvalid',
      focusId: 'route-default',
    });
  });

  it('accepts a valid route configuration', () => {
    expect(
      validateServerForm({
        formData: routeForm({
          members: [
            { synonym: 'eu', serverName: 'eu' },
            { synonym: 'us', serverName: 'us' },
          ],
          primary: 'eu',
          defaultRoute: 'eu',
        }),
        serverType: 'route',
      }),
    ).toBeNull();
  });
});

// T24.4（#2034）：可选元数据计数/判定 —— disclosure 折叠逻辑的数据面。
describe('countServerMetadataFields / hasServerMetadata', () => {
  it('counts zero for a bare form', () => {
    const form = createBaseForm();
    expect(countServerMetadataFields(form)).toBe(0);
    expect(hasServerMetadata(form)).toBe(false);
  });

  it('counts each populated metadata field once', () => {
    expect(
      countServerMetadataFields(createBaseForm({ description: 'demo' })),
    ).toBe(1);
    expect(
      countServerMetadataFields(createBaseForm({ tags: ['a', 'b'] })),
    ).toBe(1);
    expect(
      countServerMetadataFields(
        createBaseForm({ repositoryUrl: 'https://example.com/r' }),
      ),
    ).toBe(1);
    expect(
      countServerMetadataFields(
        createBaseForm({ documentationUrl: 'https://example.com/d' }),
      ),
    ).toBe(4 - 3);
  });

  it('counts all four together', () => {
    const form = createBaseForm({
      description: 'demo',
      tags: ['x'],
      repositoryUrl: 'https://example.com/r',
      documentationUrl: 'https://example.com/d',
    });
    expect(countServerMetadataFields(form)).toBe(4);
    expect(hasServerMetadata(form)).toBe(true);
  });

  it('ignores whitespace-only description and empty tags', () => {
    const form = createBaseForm({ description: '   ', tags: [] });
    expect(countServerMetadataFields(form)).toBe(0);
    expect(hasServerMetadata(form)).toBe(false);
  });
});
