import type { EnvVar, ServerConfig, ServerFormData, ServerValueKeys } from '../types';
import { normalizeTags } from './serverTags';

type ServerType = NonNullable<ServerConfig['type']>;

interface BuildServerPayloadInput {
  formData: ServerFormData;
  serverType: ServerType;
  envVars: EnvVar[];
  headerVars: EnvVar[];
}

const buildKeyValueRecord = (vars: EnvVar[]): Record<string, string> => {
  const record: Record<string, string> = {};

  vars.forEach(({ key, value }) => {
    const trimmedKey = key.trim();
    if (trimmedKey) {
      record[trimmedKey] = value;
    }
  });

  return record;
};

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

export const buildServerPayload = ({
  formData,
  serverType,
  envVars,
  headerVars,
}: BuildServerPayloadInput) => {
  const env = buildKeyValueRecord(envVars);
  const headers = buildKeyValueRecord(headerVars);
  const options = buildOptions(formData.options);
  const description = formData.description?.trim() || '';

  // 上游 #1646：值可见性。visibleValues = 明文回显的键；已保存且隐藏、本轮
  // 未重填的键走 retainValues（值由后端从存量取回）；被删除的隐藏键走
  // removeValues；expectedVisibleValues 为编辑开始时的可见键快照（乐观并发）。
  const visibleKeys = (vars: EnvVar[]): string[] =>
    vars.filter((v) => v.visible && v.key.trim()).map((v) => v.key.trim());
  const retainedKeys = (vars: EnvVar[]): string[] =>
    vars.filter((v) => v.savedHidden && !v.visible && v.key.trim()).map((v) => v.key.trim());
  const removedKeys = (vars: EnvVar[]): string[] =>
    vars.filter((v) => v.savedHidden && !v.key.trim()).map((v) => v.key.trim());

  const envVisible = visibleKeys(envVars);
  const headerVisible = visibleKeys(headerVars);
  const envRetained = retainedKeys(envVars);
  const headerRetained = retainedKeys(headerVars);
  const envRemoved = removedKeys(envVars);
  const headerRemoved = removedKeys(headerVars);
  const visibleValues: ServerValueKeys | undefined =
    envVisible.length || headerVisible.length
      ? { ...(envVisible.length && { env: envVisible }), ...(headerVisible.length && { headers: headerVisible }) }
      : undefined;
  const retainValues: ServerValueKeys | undefined =
    envRetained.length || headerRetained.length
      ? { ...(envRetained.length && { env: envRetained }), ...(headerRetained.length && { headers: headerRetained }) }
      : undefined;
  const removeValues: ServerValueKeys | undefined =
    envRemoved.length || headerRemoved.length
      ? { ...(envRemoved.length && { env: envRemoved }), ...(headerRemoved.length && { headers: headerRemoved }) }
      : undefined;
  const initialVisible = formData.visibleValuesSnapshot;
  const expectedVisibleValues: ServerValueKeys | undefined = initialVisible;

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

  if (serverType === 'openapi') {
    config.headers = headers;
    config.openapi = buildOpenApiConfig(formData);
  } else if (serverType === 'sse' || serverType === 'streamable-http') {
    const keepAliveEnabled = formData.keepAlive?.enabled === true;

    // #1382: protocol negotiation only applies to streamable-http; sse stays legacy.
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
  // Round-trip the stored proxychains config (no in-form editor) so an edit
  // of any other field does not drop it and force an avoidable reload.
  config.proxy = formData.proxy;

  // 上游 #1646：值可见性字段（后端合并语义见 server_value_visibility.rs）。
  config.visibleValues = visibleValues;
  config.retainValues = retainValues;
  config.removeValues = removeValues;
  config.expectedVisibleValues = expectedVisibleValues;

  return {
    name: formData.name.trim(),
    config,
  };
};
