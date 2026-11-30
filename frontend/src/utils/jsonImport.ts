import type { ServerConfig } from '../types';
import { normalizeTags, SERVER_TAG_MAX_LENGTH } from './serverTags';

export interface ImportJsonFormat {
  mcpServers: Record<string, ServerConfig>;
}

export interface NormalizedServer {
  name: string;
  config: Partial<ServerConfig>;
}

export interface ImportIssue {
  name: string;
  message: string;
}

export interface NormalizeResult {
  servers: NormalizedServer[];
  issues: ImportIssue[];
}

// Keys that mcphub understands on a server config. Anything else is either a
// typo or copied from another tool's schema (e.g. an `auth` block), and would
// otherwise be silently dropped during import - leaving the user confused when
// the imported server does not behave as their JSON suggested.
const KNOWN_KEYS = new Set<keyof ServerConfig | string>([
  'type',
  'description',
  'url',
  'command',
  'args',
  'env',
  'headers',
  'passthroughHeaders',
  'enabled',
  'visibility',
  'enableKeepAlive',
  'protocolNegotiation',
  'keepAliveInterval',
  'perSessionClient',
  'startOnDemand',
  'idleTimeoutMs',
  'tools',
  'prompts',
  'options',
  'proxy',
  'oauth',
  'openapi',
  'tags',
  'repositoryUrl',
  'documentationUrl',
]);

/**
 * Parse server type from string, handling various formats
 */
function parseServerType(typeStr: string | undefined): NonNullable<ServerConfig['type']> {
  // v8 ignore next: all call sites pass a non-empty detected type
  if (!typeStr) return 'stdio';

  const normalized = typeStr
    .trim()
    .toLowerCase()
    .replace(/_/g, '-')
    .replace(/\s+/g, '-');

  // Direct matches
  if (normalized === 'sse') return 'sse';
  if (normalized === 'streamable-http' || normalized === 'streamablehttp' || normalized === 'streamable') {
    return 'streamable-http';
  }
  if (normalized === 'openapi' || normalized === 'open-api') return 'openapi';
  if (normalized === 'stdio') return 'stdio';

  // Pattern-based detection
  if (normalized.includes('sse')) return 'sse';
  if (normalized.includes('http') || normalized.includes('stream')) return 'streamable-http';
  if (normalized.includes('openapi') || normalized.includes('open-api')) return 'openapi';

  return 'stdio';
}

/**
 * Auto-detect server type based on config properties
 */
function autoDetectType(config: Partial<ServerConfig>): string {
  // If type is explicitly set and valid, use it
  if (config.type && config.type !== 'stdio') {
    return parseServerType(config.type);
  }

  // Auto-detect from URL presence
  if (config.url && !config.command) {
    // Has URL but no command - likely SSE or HTTP
    return 'sse';
  }

  // Auto-detect from openapi config
  if (config.openapi) {
    return 'openapi';
  }

  return 'stdio';
}

/**
 * Normalize imported server configs and collect human-readable issues.
 *
 * Keeps the desktop's lenient type detection (fuzzy `type` matching + auto-detect
 * from url/openapi, see commit 74e3f17) while surfacing problems the old code
 * silently dropped: unknown top-level keys (e.g. an `auth` block), remote servers
 * missing a `url`, and stdio servers missing a `command`. Also carries `oauth`
 * through for remote servers so it is no longer lost on import.
 */
export const normalizeImportedServers = (parsed: ImportJsonFormat): NormalizeResult => {
  const servers: NormalizedServer[] = [];
  const issues: ImportIssue[] = [];

  for (const [name, rawConfig] of Object.entries(parsed.mcpServers)) {
    const config = (rawConfig ?? {}) as ServerConfig & Record<string, unknown>;
    const normalizedConfig: Partial<ServerConfig> = {};

    // Surface unknown top-level keys (e.g. the `auth` block some tools use).
    const unknownKeys = Object.keys(config).filter((key) => !KNOWN_KEYS.has(key));
    if (unknownKeys.length > 0) {
      issues.push({
        name,
        message: `unknown field(s) "${unknownKeys.join('", "')}" - not part of the mcphub server schema. For OAuth, use an "oauth" object (e.g. {"scopes":["email"]}).`,
      });
      continue;
    }

    // Detect the server type using multiple strategies (desktop: lenient detection).
    const detectedType = autoDetectType(config);
    normalizedConfig.type = parseServerType(detectedType);

    // #1382 parity: validate protocolNegotiation against the NORMALIZED type
    // (desktop lenient detection accepts "streamablehttp"/url-only variants
    // that origin's raw `config.type` check would misjudge as non-http).
    if (config.protocolNegotiation !== undefined) {
      if (
        !['auto', 'legacy'].includes(config.protocolNegotiation) ||
        (config.protocolNegotiation === 'auto' && normalizedConfig.type !== 'streamable-http')
      ) {
        issues.push({
          name,
          message: 'protocolNegotiation must be auto or legacy; auto requires streamable-http.',
        });
        continue;
      }
      normalizedConfig.protocolNegotiation = config.protocolNegotiation;
    }

    if (normalizedConfig.type === 'sse' || normalizedConfig.type === 'streamable-http') {
      normalizedConfig.url = config.url;
      if (config.headers) {
        normalizedConfig.headers = config.headers;
      }
      if (config.oauth) {
        normalizedConfig.oauth = config.oauth;
      }
      if (!config.url) {
        issues.push({
          name,
          message: `"${normalizedConfig.type}" servers require a "url" field.`,
        });
        continue;
      }
    } else if (normalizedConfig.type === 'openapi') {
      normalizedConfig.openapi = config.openapi;
    } else {
      normalizedConfig.type = 'stdio';
      normalizedConfig.command = config.command;
      normalizedConfig.args = config.args || [];
      if (config.env) {
        normalizedConfig.env = config.env;
      }
      if (config.options) {
        normalizedConfig.options = config.options;
      }
      if (!config.command) {
        issues.push({
          name,
          message: `stdio servers require a "command" field.`,
        });
        continue;
      }
    }

    if (config.tags != null) {
      if (!Array.isArray(config.tags) || !config.tags.every((tag) => typeof tag === 'string')) {
        issues.push({ name, message: `"tags" must be an array of strings.` });
        continue;
      }
      const tags = normalizeTags(config.tags as string[]);
      const tooLong = tags.find((tag) => tag.length > SERVER_TAG_MAX_LENGTH);
      if (tooLong) {
        issues.push({
          name,
          message: `tag "${tooLong}" is longer than ${SERVER_TAG_MAX_LENGTH} characters.`,
        });
        continue;
      }
      if (tags.length > 0) {
        normalizedConfig.tags = tags;
      }
    }

    for (const field of ['repositoryUrl', 'documentationUrl'] as const) {
      const value = config[field];
      if (value === undefined) {
        continue;
      }
      if (typeof value !== 'string') {
        issues.push({ name, message: `"${field}" must be a string URL.` });
        continue;
      }
      const trimmed = value.trim();
      if (!trimmed) {
        continue;
      }
      normalizedConfig[field] = trimmed;
    }

    servers.push({ name, config: normalizedConfig });
  }

  return { servers, issues };
};
