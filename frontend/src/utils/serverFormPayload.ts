import type { EnvVar, ServerConfig, ServerFormData, ServerValueKeys } from '../types';
import { normalizeTags } from './serverTags';

type ServerType = NonNullable<ServerConfig['type']>;

interface BuildServerPayloadInput {
  formData: ServerFormData;
  serverType: ServerType;
  envVars: EnvVar[];
  headerVars: EnvVar[];
  /** 编辑开始时的存量键列表（#1646：用于推导被删除的隐藏键）。 */
  originalKeys?: ServerValueKeys;
}

const buildKeyValueRecord = (vars: EnvVar[]): Record<string, string> =>
  Object.fromEntries(
    vars
      .filter(({ key, retain, missing }) => key.trim() && !retain && !missing)
      .map(({ key, value }) => [key.trim(), value]),
  );

const parseCommaSeparatedList = (value?: string): string[] => {
  if (!value) {
    return [];
  }

  return value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
};

const buildOptions = (options?: ServerFormData['options']) => {
  const nextOptions: NonNullable<ServerFormData['options']> = {};

  // Always echo the timeout, even when it equals the 60000 default: dropping it
  // makes the payload differ from a stored explicit `timeout: 60000` and trips
  // the backend's "connection changed" fast-path check on unrelated edits. The
  // backend comparison normalizes the default timeout, so an explicit 60000 and
  // an absent one compare as equal.
  if (typeof options?.timeout === 'number' && !Number.isNaN(options.timeout)) {
    nextOptions.timeout = options.timeout;
  }

  if (typeof options?.resetTimeoutOnProgress === 'boolean') {
    nextOptions.resetTimeoutOnProgress = options.resetTimeoutOnProgress;
  }

  if (options?.maxTotalTimeout) {
    nextOptions.maxTotalTimeout = options.maxTotalTimeout;
  }

  if (options?.maxBufferSize !== undefined) {
    if (!Number.isSafeInteger(options.maxBufferSize) || options.maxBufferSize <= 0) {
      throw new Error('options.maxBufferSize must be a positive safe integer in bytes');
    }
    nextOptions.maxBufferSize = options.maxBufferSize;
  }

  return nextOptions;
};

const buildOAuthConfig = (
  oauth?: ServerFormData['oauth'],
): Partial<NonNullable<ServerConfig['oauth']>> => {
  if (!oauth) {
    return {};
  }

  const nextOAuth: Partial<NonNullable<ServerConfig['oauth']>> = {};
  // Origin #1974: only persist the explicit off state — omitted = enabled.
  if (oauth.enabled === false) {
    nextOAuth.enabled = false;
  }
  if (oauth.allowInsecureTokenEndpoint !== undefined) {
    nextOAuth.allowInsecureTokenEndpoint = oauth.allowInsecureTokenEndpoint;
  }
  const clientId = oauth.clientId?.trim();
  const clientSecret = oauth.clientSecret?.trim();
  const scopes = oauth.scopes?.trim();
  const accessToken = oauth.accessToken?.trim();
  const refreshToken = oauth.refreshToken?.trim();
  const authorizationEndpoint = oauth.authorizationEndpoint?.trim();
  const tokenEndpoint = oauth.tokenEndpoint?.trim();
  const resource = oauth.resource?.trim();

  if (clientId) nextOAuth.clientId = clientId;
  if (clientSecret) nextOAuth.clientSecret = clientSecret;
  if (scopes) {
    const parsedScopes = scopes
      .split(/[\s,]+/)
      .map((scope) => scope.trim())
      .filter((scope) => scope.length > 0);

    if (parsedScopes.length > 0) {
      nextOAuth.scopes = parsedScopes;
    }
  }
  if (accessToken) nextOAuth.accessToken = accessToken;
  if (refreshToken) nextOAuth.refreshToken = refreshToken;
  if (authorizationEndpoint) nextOAuth.authorizationEndpoint = authorizationEndpoint;
  if (tokenEndpoint) nextOAuth.tokenEndpoint = tokenEndpoint;
  if (resource) nextOAuth.resource = resource;
  // Origin #1612: faithful pass-through of extra authorize params (validated
  // server-side; not editable in the desktop form).
  if (oauth.authorizationParams && Object.keys(oauth.authorizationParams).length > 0) {
    nextOAuth.authorizationParams = oauth.authorizationParams;
  }

  // Faithful pass-through of the non-editable OAuth sub-fields: the
  // `dynamicRegistration` sub-object (RFC7591) plus `revocationEndpoint`
  // (RFC 7009) and `redirectUri`. They are never rendered in the form, only
  // round-tripped, so a faithful re-emission survives persistence (#1193).
  if (oauth.dynamicRegistration) {
    nextOAuth.dynamicRegistration = oauth.dynamicRegistration;
  }
  if (oauth.revocationEndpoint) {
    nextOAuth.revocationEndpoint = oauth.revocationEndpoint;
  }
  if (oauth.redirectUri) {
    nextOAuth.redirectUri = oauth.redirectUri;
  }

  return nextOAuth;
};

const buildOpenApiConfig = (formData: ServerFormData): NonNullable<ServerConfig['openapi']> => {
  const openapi: NonNullable<ServerConfig['openapi']> = {
    version: formData.openapi?.version || '3.1.0',
    passthroughHeaders: parseCommaSeparatedList(formData.openapi?.passthroughHeaders),
  };

  if (formData.openapi?.inputMode === 'url') {
    openapi.url = formData.openapi?.url || '';
  } else if (formData.openapi?.inputMode === 'schema' && formData.openapi?.schema) {
    try {
      openapi.schema = JSON.parse(formData.openapi.schema);
    } catch {
      throw new Error('Invalid JSON schema format');
    }
  }

  if (formData.openapi?.securityType && formData.openapi.securityType !== 'none') {
    openapi.security = {
      type: formData.openapi.securityType,
      ...(formData.openapi.securityType === 'apiKey' && {
        apiKey: {
          name: formData.openapi.apiKeyName || '',
          in: formData.openapi.apiKeyIn || 'header',
          value: formData.openapi.apiKeyValue || '',
        },
      }),
      ...(formData.openapi.securityType === 'http' && {
        http: {
          scheme: formData.openapi.httpScheme || 'bearer',
          credentials: formData.openapi.httpCredentials || '',
        },
      }),
      ...(formData.openapi.securityType === 'oauth2' && {
        oauth2: {
          token: formData.openapi.oauth2Token || '',
        },
      }),
      ...(formData.openapi.securityType === 'openIdConnect' && {
        openIdConnect: {
          url: formData.openapi.openIdConnectUrl || '',
          token: formData.openapi.openIdConnectToken || '',
        },
      }),
    };
  }

  // Spec download security (origin #1079/#1604). Omitted ('') inherits API
  // auth behaviour; explicit 'none' downloads anonymously; other types name a
  // dedicated credential used only for the document fetch.
  const specSecurityType = formData.openapi?.specSecurityType;
  if (specSecurityType && formData.openapi) {
    const oa = formData.openapi;
    openapi.specSecurity = {
      type: specSecurityType,
      ...(specSecurityType === 'apiKey' && {
        apiKey: {
          name: oa.specApiKeyName || '',
          in: 'header' as const,
          value: oa.specApiKeyValue || '',
        },
      }),
      ...(specSecurityType === 'http' && {
        http: {
          scheme: oa.specHttpScheme || 'bearer',
          credentials: oa.specHttpCredentials || '',
        },
      }),
      ...(specSecurityType === 'oauth2' && {
        oauth2: {
          token: oa.specOauth2Token || '',
        },
      }),
    };
  }

  return openapi;
};

const buildGraphQLConfig = (formData: ServerFormData): NonNullable<ServerConfig['graphql']> => {
  const graphql: NonNullable<ServerConfig['graphql']> = {
    passthroughHeaders: parseCommaSeparatedList(formData.graphql?.passthroughHeaders),
  };
  if (formData.graphql?.schemaInputMode === 'path') {
    graphql.schemaPath = formData.graphql.schemaPath?.trim() || '';
  } else {
    graphql.schema = formData.graphql?.schema || '';
  }
  const root = formData.graphql?.root?.trim();
  if (root) graphql.root = root; // 操作读文件时也需要 root（校验②兜住）
  const operations = (formData.graphql?.operations ?? []).map((operation) => ({
    ...(operation.inputMode === 'path'
      ? { path: operation.path?.trim() || undefined }
      : { document: operation.document?.trim() || undefined }), // document|path 恰好其一
    description: operation.description?.trim() || undefined,
  }));
  if (operations.length > 0) graphql.operations = operations;

  const securityType = formData.graphql?.securityType;
  if (securityType && securityType !== 'none') {
    const oauth2TokenUrl = formData.graphql?.oauth2TokenUrl?.trim();
    const oauth2ClientId = formData.graphql?.oauth2ClientId?.trim();
    const oauth2ClientSecret = formData.graphql?.oauth2ClientSecret?.trim();
    const oauth2Token = formData.graphql?.oauth2Token?.trim();
    graphql.security = {
      type: securityType,
      ...(securityType === 'apiKey' && {
        apiKey: {
          name: formData.graphql?.apiKeyName || '',
          in: formData.graphql?.apiKeyIn || 'header',
          value: formData.graphql?.apiKeyValue || '',
        },
      }),
      ...(securityType === 'http' && {
        http: {
          scheme: formData.graphql?.httpScheme || 'bearer',
          credentials: formData.graphql?.httpCredentials || '',
        },
      }),
      ...(securityType === 'oauth2' && {
        oauth2: {
          ...(oauth2TokenUrl && { tokenUrl: oauth2TokenUrl }),
          ...(oauth2ClientId && { clientId: oauth2ClientId }),
          ...(oauth2ClientSecret && { clientSecret: oauth2ClientSecret }),
          ...(oauth2Token && { token: oauth2Token }),
        },
      }),
      ...(securityType === 'openIdConnect' && {
        openIdConnect: {
          url: formData.graphql?.openIdConnectUrl || '',
          token: formData.graphql?.openIdConnectToken || '',
        },
      }),
    };
  }
  return graphql;
};

const buildRouteConfig = (formData: ServerFormData): NonNullable<ServerConfig['route']> => {
  const members: Record<string, string> = {};
  for (const entry of formData.route?.members ?? []) {
    const synonym = entry.synonym.trim();
    const serverName = entry.serverName.trim();
    if (synonym && serverName) {
      members[synonym] = serverName;
    }
  }
  const defaultRoute = formData.route?.defaultRoute?.trim();
  return {
    primary: formData.route?.primary?.trim() || '',
    requireIdentical: formData.route?.requireIdentical !== false,
    ...(defaultRoute ? { defaultRoute } : {}),
    members,
  };
};

export const buildServerPayload = ({
  formData,
  serverType,
  envVars,
  headerVars,
  originalKeys,
}: BuildServerPayloadInput) => {
  const env = buildKeyValueRecord(envVars);
  const headers = buildKeyValueRecord(headerVars);
  const options = buildOptions(formData.options);
  const description = formData.description?.trim() || '';

  const config: Partial<ServerConfig> = {
    type: serverType,
    description,
    tags: normalizeTags(formData.tags),
    // Optional metadata links (origin #1495). The backend validates the URL
    // shape, so an empty field is sent as undefined to clear a previously
    // stored link.
    repositoryUrl: formData.repositoryUrl?.trim() || undefined,
    documentationUrl: formData.documentationUrl?.trim() || undefined,
    // 归属与可见性（多用户体系）：owner 由后端注入/守卫，这里只透传
    // visibility 与分享列表。
    visibility: formData.visibility ?? 'private',
    sharedWithUsers: formData.sharedWithUsers?.length ? formData.sharedWithUsers : undefined,
    sharedWithUserGroups: formData.sharedWithUserGroups?.length
      ? formData.sharedWithUserGroups
      : undefined,
    options,
  };

  if (serverType === 'route') {
    config.route = buildRouteConfig(formData);
  } else if (serverType === 'graphql') {
    config.url = formData.graphql?.endpoint?.trim() || '';
    config.headers = headers;
    config.graphql = buildGraphQLConfig(formData);
  } else if (serverType === 'openapi') {
    config.headers = headers;
    config.openapi = buildOpenApiConfig(formData);
  } else if (serverType === 'sse' || serverType === 'streamable-http') {
    const keepAliveEnabled = formData.keepAlive?.enabled === true;

    // #1382: protocol negotiation only applies to streamable-http; sse stays legacy.
    config.proxySkills = serverType === 'streamable-http' ? formData.proxySkills : undefined;
    config.protocolNegotiation =
      serverType === 'streamable-http' ? formData.protocolNegotiation : undefined;
    config.url = formData.url.trim();
    config.env = env;
    config.headers = headers;
    config.passthroughHeaders = parseCommaSeparatedList(formData.passthroughHeaders);
    config.oauth = buildOAuthConfig(formData.oauth);
    config.enableKeepAlive = keepAliveEnabled;
    config.keepAliveInterval = keepAliveEnabled ? formData.keepAlive?.interval || 60000 : undefined;
  } else {
    config.command = formData.command.trim();
    config.args = formData.args;
    config.env = env;
  }

  // Per-session client isolation applies to any server type — except openapi,
  // where the form renders no checkbox (a stored true would be unremovable
  // from the UI, so it is dropped on save).
  config.perSessionClient =
    serverType !== 'openapi' && formData.perSessionClient === true ? true : undefined;
  // On-demand spawning (stdio only): only set when enabled, scoped to stdio servers
  if (serverType === 'stdio') {
    config.startOnDemand = formData.startOnDemand === true ? true : undefined;
    config.idleTimeoutMs = formData.startOnDemand === true ? (formData.idleTimeoutMs ?? 300000) : undefined;
  }
  // 上游 credentialTemplate：槽位声明 round-trip（空数组 → undefined，
  // 避免存量 NULL 被写成 '[]'）。#1767：仅 headers 槽且 prefix 非空才携带
  // prefix；空串/非 headers 槽一律剥除。
  config.credentialTemplate =
    formData.credentialTemplate && formData.credentialTemplate.length > 0
      ? formData.credentialTemplate.map(({ prefix, ...slot }) => ({
          ...slot,
          ...(slot.target === 'headers' && prefix ? { prefix } : {}),
        }))
      : undefined;
  // Round-trip the stored proxychains config (no in-form editor) so an edit
  // of any other field does not drop it and force an avoidable reload.
  config.proxy = formData.proxy;

  // 上游 #1646：值可见性字段（后端合并语义见 server_value_visibility.rs）。
  // visibleValues = 明文回显的键；retain = 本轮未重填的存量隐藏键（值由后端
  // 取回）；removeValues = originalKeys 中已被删除的键。
  // 值可见性（#1646 桌面语义）：表单不再提供「可显示」开关——隐藏值默认
  // 全隐藏，小眼睛仅按需揭示视图值。未重填的隐藏行走 retain（后端从存量
  // 取回）；被删除的键经 originalKeys 推导 removeValues；visibleValues 由
  // ServerForm 原样往返，不在此构造。
  for (const [field, rows] of [['env', envVars], ['headers', headerVars]] as const) {
    if (config[field] === undefined) continue;
    const retained = rows.filter((row) => row.retain && row.key.trim()).map((row) => row.key);
    if (retained.length) (config.retainValues ??= {})[field] = retained;
    if (originalKeys) {
      const currentKeys = new Set(rows.map((row) => row.key.trim()));
      const removed = (originalKeys[field] ?? []).filter((key) => !currentKeys.has(key));
      if (removed.length) (config.removeValues ??= {})[field] = removed;
    }
  }

  return {
    name: formData.name.trim(),
    config,
  };
};
