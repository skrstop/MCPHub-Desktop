import { isValidRouteKey } from './routeMembers';
import type { ServerConfig, ServerFormData } from '../types';
import { isValidServerName } from './serverName';

export type ServerType = 'stdio' | 'sse' | 'streamable-http' | 'openapi' | 'graphql' | 'route';

export type ServerFormTab = 'connection' | 'auth' | 'access' | 'runtime';

export interface ServerFormConfiguredTabs {
  connection: boolean;
  auth: boolean;
  access: boolean;
  runtime: boolean;
}

export interface ServerFormValidationIssue {
  tab: ServerFormTab;
  messageKey: string;
  focusId?: string;
}

export const getAvailableServerFormTabs = (serverType: ServerType): ServerFormTab[] => {
  if (serverType === 'route') {
    return ['connection', 'access'];
  }
  // Neither source has an MCP transport, so the runtime tab has nothing to show.
  if (serverType === 'openapi' || serverType === 'graphql') {
    return ['connection', 'auth', 'access'];
  }
  return ['connection', 'auth', 'access', 'runtime'];
};

export const isValidHttpUrl = (value: string): boolean => {
  const trimmed = value.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return Boolean(parsed.protocol && parsed.host);
  } catch {
    return false;
  }
};

// #2034：可选服务器元数据（description/tags/repositoryUrl/documentationUrl）
// —— 表单里折叠为「可选元数据（n）」disclosure，连接字段优先。
export const countServerMetadataFields = (formData: ServerFormData): number => {
  let count = 0;
  if ((formData.description || '').trim()) count += 1;
  if ((formData.tags ?? []).length > 0) count += 1;
  if ((formData.repositoryUrl || '').trim()) count += 1;
  if ((formData.documentationUrl || '').trim()) count += 1;
  return count;
};

export const hasServerMetadata = (formData: ServerFormData): boolean =>
  countServerMetadataFields(formData) > 0;

export const getServerFormConfiguredTabs = ({
  formData,
  serverType,
}: {
  formData: ServerFormData;
  serverType: ServerType;
}): ServerFormConfiguredTabs => {
  let auth: boolean;

  if (serverType === 'route') {
    auth = false;
  } else if (serverType === 'openapi') {
    auth =
      Boolean(formData.openapi?.securityType && formData.openapi.securityType !== 'none') ||
      Boolean(formData.openapi?.specSecurityType && formData.openapi.specSecurityType !== 'none') ||
      Boolean(formData.openapi?.passthroughHeaders?.trim());
  } else if (serverType === 'graphql') {
    auth =
      Boolean(formData.graphql?.securityType && formData.graphql.securityType !== 'none') ||
      Boolean(formData.graphql?.passthroughHeaders?.trim());
  } else {
    const oauth = formData.oauth;
    const hasOAuth =
      Boolean(oauth?.clientId?.trim()) ||
      Boolean(oauth?.clientSecret?.trim()) ||
      Boolean(oauth?.allowInsecureTokenEndpoint);
    const hasPassthrough =
      (serverType === 'sse' || serverType === 'streamable-http') &&
      Boolean(formData.passthroughHeaders?.trim());
    auth = hasOAuth || hasPassthrough;
  }

  const access = Boolean(formData.visibility && formData.visibility !== 'private');

  let runtime = false;
  if (serverType !== 'openapi' && serverType !== 'graphql' && serverType !== 'route') {
    const opts = formData.options;
    const hasCustomOptions =
      (opts?.timeout !== undefined && opts.timeout !== 60000) ||
      opts?.maxTotalTimeout !== undefined ||
      opts?.maxBufferSize !== undefined ||
      opts?.resetTimeoutOnProgress === false;
    const hasKeepAlive =
      (serverType === 'sse' || serverType === 'streamable-http') &&
      Boolean(formData.keepAlive?.enabled);
    const hasLifecycle =
      (serverType === 'streamable-http' && formData.proxySkills === false) ||
      Boolean(formData.perSessionClient) ||
      (serverType === 'stdio' && Boolean(formData.startOnDemand));
    runtime = hasCustomOptions || hasKeepAlive || hasLifecycle;
  }

  return {
    connection: false,
    auth,
    access,
    runtime,
  };
};

type GraphQLOperationForm = NonNullable<NonNullable<ServerFormData['graphql']>['operations']>[number];

interface FormRule {
  id: string;
  /** true = 通过 */
  test: (formData: ServerFormData, index?: number) => boolean;
  messageKey: string;
  focusId: (formData: ServerFormData, index?: number) => string;
  /** 逐操作规则：对每个 operation index 依序展开 */
  perOperation?: boolean;
}

const graphqlOperationAt = (formData: ServerFormData, index = 0): GraphQLOperationForm =>
  formData.graphql?.operations?.[index] ?? {};

const graphqlUsesFileSource = (formData: ServerFormData): boolean =>
  formData.graphql?.schemaInputMode === 'path' ||
  (formData.graphql?.operations ?? []).some((operation) => operation.inputMode === 'path');

/** graphql 连接校验规则表：行序 = 执行序，返回首个不通过的规则。 */
export const GRAPHQL_RULES: FormRule[] = [
  {
    id: 'endpoint',
    test: (formData) => isValidHttpUrl(formData.graphql?.endpoint || ''),
    messageKey: 'server.validationGraphQLEndpointRequired',
    focusId: () => 'graphql-endpoint',
  },
  {
    id: 'root',
    test: (formData) => !graphqlUsesFileSource(formData) || Boolean(formData.graphql?.root?.trim()),
    messageKey: 'server.validationGraphQLRootRequired',
    focusId: () => 'graphql-root',
  },
  {
    id: 'schemaPath',
    test: (formData) =>
      formData.graphql?.schemaInputMode !== 'path' || Boolean(formData.graphql?.schemaPath?.trim()),
    messageKey: 'server.validationGraphQLSchemaPathRequired',
    focusId: () => 'graphql-schema-path',
  },
  {
    id: 'schema',
    test: (formData) =>
      formData.graphql?.schemaInputMode === 'path' || Boolean(formData.graphql?.schema?.trim()),
    messageKey: 'server.validationGraphQLSchemaRequired',
    focusId: () => 'graphql-schema',
  },
  {
    id: 'operations',
    test: (formData) => (formData.graphql?.operations?.length ?? 0) > 0,
    messageKey: 'server.validationGraphQLOperationsRequired',
    focusId: () => 'graphql-operations',
  },
  {
    id: 'operationPath',
    perOperation: true,
    test: (formData, index) =>
      graphqlOperationAt(formData, index).inputMode !== 'path' ||
      Boolean(graphqlOperationAt(formData, index).path?.trim()),
    messageKey: 'server.validationGraphQLOperationPathRequired',
    focusId: (_formData, index) => `graphql-operation-${index}`,
  },
  {
    id: 'operationDocument',
    perOperation: true,
    test: (formData, index) =>
      graphqlOperationAt(formData, index).inputMode === 'path' ||
      Boolean(graphqlOperationAt(formData, index).document?.trim()),
    messageKey: 'server.validationGraphQLOperationRequired',
    focusId: (_formData, index) => `graphql-operation-${index}`,
  },
];

const validateGraphqlConnection = (formData: ServerFormData): ServerFormValidationIssue | null => {
  const operationCount = formData.graphql?.operations?.length ?? 0;
  for (const rule of GRAPHQL_RULES) {
    if (rule.perOperation) {
      for (let i = 0; i < operationCount; i += 1) {
        if (!rule.test(formData, i)) {
          return { tab: 'connection', messageKey: rule.messageKey, focusId: rule.focusId(formData, i) };
        }
      }
    } else if (!rule.test(formData)) {
      return { tab: 'connection', messageKey: rule.messageKey, focusId: rule.focusId(formData) };
    }
  }
  return null;
};

export const validateServerForm = ({
  formData,
  serverType,
  initialServerName,
  initialConfig,
}: {
  formData: ServerFormData;
  serverType: ServerType;
  initialServerName?: string | null;
  initialConfig?: ServerConfig | null;
}): ServerFormValidationIssue | null => {
  const trimmedName = formData.name.trim();
  if (!trimmedName) {
    return {
      tab: 'connection',
      messageKey: 'server.validationNameRequired',
      focusId: 'server-name',
    };
  }

  // Enforce MCP tool-name charset on create and rename; allow no-op edit of legacy names.
  const isNameChanging = !initialServerName || formData.name !== initialServerName;
  if (isNameChanging && !isValidServerName(formData.name)) {
    return {
      tab: 'connection',
      messageKey: 'server.nameInvalid',
      focusId: 'server-name',
    };
  }

  if (serverType === 'stdio') {
    if (!formData.command.trim()) {
      return {
        tab: 'connection',
        messageKey: 'server.validationCommandRequired',
        focusId: 'server-command',
      };
    }
  } else if (serverType === 'sse' || serverType === 'streamable-http') {
    if (!isValidHttpUrl(formData.url)) {
      return {
        tab: 'connection',
        messageKey: 'server.validationUrlRequired',
        focusId: 'server-url',
      };
    }
    } else if (serverType === 'route') {
    const members = (formData.route?.members ?? []).filter(
      (entry) => entry.synonym.trim() || entry.serverName.trim(),
    );
    if (members.length === 0) {
      return {
        tab: 'connection',
        messageKey: 'server.validationRouteMembersRequired',
        focusId: 'route-member-synonym-0',
      };
    }
    const seenSynonyms = new Set<string>();
    const memberServers = new Set<string>();
    for (let i = 0; i < members.length; i += 1) {
      const synonym = members[i].synonym.trim();
      const serverName = members[i].serverName.trim();
      if (!synonym || !serverName) {
        return {
          tab: 'connection',
          messageKey: 'server.validationRouteMemberIncomplete',
          focusId: !synonym ? `route-member-synonym-${i}` : `route-member-server-${i}`,
        };
      }
      if (!isValidRouteKey(synonym)) {
        return {
          tab: 'connection',
          messageKey: 'server.validationRouteInvalidSynonym',
          focusId: `route-member-synonym-${i}`,
        };
      }
      if (seenSynonyms.has(synonym)) {
        return {
          tab: 'connection',
          messageKey: 'server.validationRouteDuplicateSynonym',
          focusId: `route-member-synonym-${i}`,
        };
      }
      seenSynonyms.add(synonym);
      memberServers.add(serverName);
    }
    const primary = formData.route?.primary?.trim() || '';
    if (!primary || !memberServers.has(primary)) {
      return {
        tab: 'connection',
        messageKey: 'server.validationRoutePrimaryRequired',
        focusId: 'route-primary',
      };
    }
    const defaultRoute = formData.route?.defaultRoute?.trim() || '';
    if (defaultRoute && !seenSynonyms.has(defaultRoute)) {
      return {
        tab: 'connection',
        messageKey: 'server.validationRouteDefaultInvalid',
        focusId: 'route-default',
      };
    }
  } else if (serverType === 'openapi') {
    if (formData.openapi?.inputMode === 'schema') {
      const schema = formData.openapi.schema?.trim() || '';
      if (!schema) {
        return {
          tab: 'connection',
          messageKey: 'server.validationOpenApiSchemaRequired',
          focusId: 'openapi-schema',
        };
      }
      try {
        JSON.parse(schema);
      } catch {
        return {
          tab: 'connection',
          messageKey: 'server.validationOpenApiSchemaInvalid',
          focusId: 'openapi-schema',
        };
      }
    } else if (!isValidHttpUrl(formData.openapi?.url || '')) {
      return {
        tab: 'connection',
        messageKey: 'server.validationOpenApiUrlRequired',
        focusId: 'openapi-url',
      };
    }
  } else if (serverType === 'graphql') {
    const issue = validateGraphqlConnection(formData);
    if (issue) return issue;
  }

  // Auth & Security validations

  // Access & Credential Slots validations
  for (let i = 0; i < (formData.credentialTemplate?.length || 0); i += 1) {
    const slot = formData.credentialTemplate![i];
    if (!slot.name?.trim()) {
      return {
        tab: 'access',
        messageKey: 'server.validationCredentialSlotNameRequired',
        focusId: `credential-slot-name-${i}`,
      };
    }
    if (slot.target === 'url') {
      const hasAllowed = (slot.allowed || []).some((entry) => entry.trim().length > 0);
      if (!hasAllowed) {
        return {
          tab: 'access',
          messageKey: 'server.validationCredentialSlotAllowedRequired',
          focusId: `credential-slot-allowed-${i}`,
        };
      }
    }
    // Mirrors the Rust rule (is_valid_slot_prefix): visible ASCII up to 64
    // characters, not starting with a space. 改规则必须前后端同步。
    if (
      serverType !== 'stdio' &&
      slot.target !== 'url' &&
      slot.prefix &&
      !/^[\x21-\x7e][\x20-\x7e]{0,63}$/.test(slot.prefix)
    ) {
      return {
        tab: 'access',
        messageKey: 'server.validationCredentialSlotPrefixInvalid',
        focusId: `credential-slot-prefix-${i}`,
      };
    }
  }

  // Runtime & Advanced validations
  // Preserve unchanged stored numeric settings so editing unrelated fields
  // (e.g. description or visibility) never blocks valid persisted configs.
  if (serverType !== 'openapi' && serverType !== 'graphql') {
    const timeout = formData.options?.timeout;
    const isUnchangedTimeout =
      timeout !== undefined && initialConfig?.options?.timeout === timeout;
    if (
      timeout !== undefined &&
      !isUnchangedTimeout &&
      (!Number.isFinite(timeout) || timeout < 1000)
    ) {
      return {
        tab: 'runtime',
        messageKey: 'server.validationTimeoutRange',
        focusId: 'timeout',
      };
    }

    const maxTotalTimeout = formData.options?.maxTotalTimeout;
    const isUnchangedMaxTotal =
      maxTotalTimeout !== undefined && initialConfig?.options?.maxTotalTimeout === maxTotalTimeout;
    if (
      maxTotalTimeout !== undefined &&
      !isUnchangedMaxTotal &&
      (!Number.isFinite(maxTotalTimeout) || maxTotalTimeout < 1000)
    ) {
      return {
        tab: 'runtime',
        messageKey: 'server.validationMaxTotalTimeoutMin',
        focusId: 'maxTotalTimeout',
      };
    }

    const maxBufferSize = formData.options?.maxBufferSize;
    if (
      serverType === 'stdio' &&
      maxBufferSize !== undefined &&
      (!Number.isSafeInteger(maxBufferSize) || maxBufferSize <= 0)
    ) {
      return {
        tab: 'runtime',
        messageKey: 'server.validationMaxBufferSizeMin',
        focusId: 'maxBufferSize',
      };
    }

    if (
      (serverType === 'sse' || serverType === 'streamable-http') &&
      formData.keepAlive?.enabled
    ) {
      const interval = formData.keepAlive.interval;
      const isUnchangedInterval =
        interval !== undefined && initialConfig?.keepAliveInterval === interval;
      if (
        interval !== undefined &&
        !isUnchangedInterval &&
        (!Number.isFinite(interval) || interval < 5000)
      ) {
        return {
          tab: 'runtime',
          messageKey: 'server.validationKeepAliveRange',
          focusId: 'keepAliveInterval',
        };
      }
    }

    if (serverType === 'stdio' && formData.startOnDemand) {
      const idleTimeoutMs = formData.idleTimeoutMs;
      const isUnchangedIdleTimeout =
        idleTimeoutMs !== undefined && initialConfig?.idleTimeoutMs === idleTimeoutMs;
      if (
        idleTimeoutMs !== undefined &&
        !isUnchangedIdleTimeout &&
        (!Number.isFinite(idleTimeoutMs) || idleTimeoutMs < 10000)
      ) {
        return {
          tab: 'runtime',
          messageKey: 'server.validationIdleTimeoutMin',
          focusId: 'idleTimeoutMs',
        };
      }
    }
  }

  return null;
};
