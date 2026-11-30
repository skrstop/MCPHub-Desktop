import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { useServerContext } from '../contexts/ServerContext';
import TagInput from './ui/TagInput';
import { getServerTagOptions, normalizeTags } from '../utils/serverTags';
import { X } from 'lucide-react';
import { Server, EnvVar, ServerFormData } from '@/types';
import { buildServerPayload } from '../utils/serverFormPayload';
import { getInitialMetadataLinks } from '../utils/serverMetadataLinks';
import { isTauri } from '../utils/tauriClient';

interface ServerFormProps {
  onSubmit: (payload: any) => void;
  onCancel: () => void;
  initialData?: Server | null;
  modalTitle: string;
  formError?: string | null;
  /**
   * Which flow this form drives. `initialData` pre-fills the form for the edit
   * flow *and* for create flows that start from an existing configuration
   * (duplicate), so it cannot decide this on its own: it defaults to 'edit'
   * when `initialData` is set, and callers that create a server pass 'create'
   * explicitly.
   */
  mode?: 'create' | 'edit';
  /** Upstream #1547: parent-driven submitting state; disables footer buttons. */
  isSubmitting?: boolean;
  /** Upstream #1547: clear the parent-held form error when the user resubmits. */
  onClearFormError?: () => void;
}

const ServerForm = ({
  onSubmit,
  onCancel,
  initialData = null,
  modalTitle,
  formError = null,
  mode,
  isSubmitting: externalSubmitting = false,
  onClearFormError,
}: ServerFormProps) => {
  const { t } = useTranslation();
  const { auth } = useAuth();
  const { allServers } = useServerContext();
  const tagSuggestions = getServerTagOptions(allServers).map((option) => option.tag);

  // Determine the initial server type from the initialData
  const getInitialServerType = (): 'stdio' | 'sse' | 'streamable-http' | 'openapi' => {
    if (!initialData || !initialData.config) return 'stdio';

    if (initialData.config.type && initialData.config.type !== 'builtin') {
      return initialData.config.type; // Use explicit type if available (never 'builtin' - ServerForm is for custom servers only)
    } else if (initialData.config.url) {
      return 'sse'; // Fallback to SSE if URL exists
    } else {
      return 'stdio'; // Default to stdio
    }
  };

  const getInitialServerEnvVars = (data: Server | null): EnvVar[] => {
    if (!data || !data.config || !data.config.env) return [];

    return Object.entries(data.config.env).map(([key, value]) => ({
      key,
      value,
      description: '', // You can set a default description if needed
    }));
  };

  const getInitialOAuthConfig = (data: Server | null): ServerFormData['oauth'] => {
    const oauth = data?.config?.oauth;
    return {
      clientId: oauth?.clientId || '',
      ...(oauth?.allowInsecureTokenEndpoint !== undefined && {
        allowInsecureTokenEndpoint: oauth.allowInsecureTokenEndpoint,
      }),
      clientSecret: oauth?.clientSecret || '',
      scopes: oauth?.scopes ? oauth.scopes.join(' ') : '',
      accessToken: oauth?.accessToken || '',
      refreshToken: oauth?.refreshToken || '',
      authorizationEndpoint: oauth?.authorizationEndpoint || '',
      tokenEndpoint: oauth?.tokenEndpoint || '',
      resource: oauth?.resource || '',
      // Faithful pass-through (#1193): carry the non-editable OAuth sub-fields —
      // the `dynamicRegistration` sub-object (RFC7591), `revocationEndpoint`
      // (RFC 7009) and `redirectUri` — through the edit/duplicate round-trip so
      // a save does not silently drop them. They have no in-form editors and
      // are re-emitted verbatim by buildServerPayload.
      ...(oauth?.dynamicRegistration && { dynamicRegistration: oauth.dynamicRegistration }),
      ...(oauth?.revocationEndpoint && { revocationEndpoint: oauth.revocationEndpoint }),
      ...(oauth?.redirectUri && { redirectUri: oauth.redirectUri }),
    };
  };

  const [serverType, setServerType] = useState<'stdio' | 'sse' | 'streamable-http' | 'openapi'>(
    getInitialServerType(),
  );

  const [formData, setFormData] = useState<ServerFormData>({
    name: (initialData && initialData.name) || '',
    description: (initialData && initialData.config && initialData.config.description) || '',
    tags: normalizeTags(initialData?.config?.tags),
    // The edit form submits the whole config, so a field that is not seeded
    // here is cleared on an unrelated save (origin #1495 review).
    ...getInitialMetadataLinks(initialData),
    url: (initialData && initialData.config && initialData.config.url) || '',
    command: (initialData && initialData.config && initialData.config.command) || '',
    arguments:
      initialData && initialData.config && initialData.config.args
        ? Array.isArray(initialData.config.args)
          ? initialData.config.args.map(quoteArg).join(' ')
          : String(initialData.config.args)
        : '',
    args: (initialData && initialData.config && initialData.config.args) || [],
    type: getInitialServerType(), // Initialize the type field
    env: getInitialServerEnvVars(initialData),
    headers: [],
    passthroughHeaders: Array.isArray(initialData?.config?.passthroughHeaders)
      ? initialData.config.passthroughHeaders.join(', ')
      : // Legacy configs may carry a plain string here — show it rather than
        // silently dropping it on save (parity with the openapi branch below).
        initialData?.config?.passthroughHeaders
        ? String(initialData.config.passthroughHeaders)
        : '',
    visibility: (initialData?.config?.visibility ?? 'public') as
      | 'private'
      | 'group'
      | 'public',
    options: {
      maxBufferSize: initialData?.config?.options?.maxBufferSize,
      timeout:
        (initialData &&
          initialData.config &&
          initialData.config.options &&
          initialData.config.options.timeout) ||
        60000,
      resetTimeoutOnProgress:
        initialData?.config?.options?.resetTimeoutOnProgress ?? true,
      maxTotalTimeout:
        (initialData &&
          initialData.config &&
          initialData.config.options &&
          initialData.config.options.maxTotalTimeout) ||
        undefined,
    },
    oauth: getInitialOAuthConfig(initialData),
    // KeepAlive configuration initialization
    keepAlive: {
      enabled: initialData?.config?.enableKeepAlive === true,
      interval: initialData?.config?.keepAliveInterval || 60000,
    },
    // Per-session client isolation initialization
    perSessionClient: initialData?.config?.perSessionClient === true,
    // Upstream protocol negotiation (origin #1382, streamable-http only)
    protocolNegotiation: initialData?.config?.protocolNegotiation,
    // Proxychains proxy config: round-trip the stored value so editing the
    // server does not silently drop it (there is no in-form editor for it).
    proxy: initialData?.config?.proxy,
    // On-demand spawning initialization
    startOnDemand: initialData?.config?.startOnDemand === true,
    idleTimeoutMs: initialData?.config?.idleTimeoutMs ?? 300000,
    // OpenAPI configuration initialization
    openapi:
      initialData && initialData.config && initialData.config.openapi
        ? {
            url: initialData.config.openapi.url || '',
            schema: initialData.config.openapi.schema
              ? JSON.stringify(initialData.config.openapi.schema, null, 2)
              : '',
            inputMode: initialData.config.openapi.url
              ? 'url'
              : initialData.config.openapi.schema
                ? 'schema'
                : 'url',
            version: initialData.config.openapi.version || '3.1.0',
            securityType: initialData.config.openapi.security?.type || 'none',
            // API Key initialization
            apiKeyName: initialData.config.openapi.security?.apiKey?.name || '',
            apiKeyIn: initialData.config.openapi.security?.apiKey?.in || 'header',
            apiKeyValue: initialData.config.openapi.security?.apiKey?.value || '',
            // HTTP auth initialization
            httpScheme: initialData.config.openapi.security?.http?.scheme || 'bearer',
            httpCredentials: initialData.config.openapi.security?.http?.credentials || '',
            // OAuth2 initialization
            oauth2TokenUrl: initialData.config.openapi.security?.oauth2?.tokenUrl || '',
            oauth2ClientId: initialData.config.openapi.security?.oauth2?.clientId || '',
            oauth2ClientSecret: initialData.config.openapi.security?.oauth2?.clientSecret || '',
            oauth2Token: initialData.config.openapi.security?.oauth2?.token || '',
            // OpenID Connect initialization
            openIdConnectUrl: initialData.config.openapi.security?.openIdConnect?.url || '',
            openIdConnectToken: initialData.config.openapi.security?.openIdConnect?.token || '',
            // Passthrough headers initialization
            // Guard: legacy configs may carry a plain string here — .join on
            // a non-array throws inside this initializer and crashes the
            // whole form.
            passthroughHeaders: Array.isArray(initialData.config.openapi.passthroughHeaders)
              ? initialData.config.openapi.passthroughHeaders.join(', ')
              : initialData.config.openapi.passthroughHeaders
                ? String(initialData.config.openapi.passthroughHeaders)
                : '',
          }
        : {
            inputMode: 'url',
            url: '',
            schema: '',
            version: '3.1.0',
            securityType: 'none',
            passthroughHeaders: '',
          },
  });

  const [envVars, setEnvVars] = useState<EnvVar[]>(
    initialData && initialData.config && initialData.config.env
      ? Object.entries(initialData.config.env).map(([key, value]) => ({ key, value }))
      : [],
  );

  const [headerVars, setHeaderVars] = useState<EnvVar[]>(
    initialData && initialData.config && initialData.config.headers
      ? Object.entries(initialData.config.headers).map(([key, value]) => ({ key, value }))
      : [],
  );

  const [isRequestOptionsExpanded, setIsRequestOptionsExpanded] = useState<boolean>(false);
  const [isOAuthSectionExpanded, setIsOAuthSectionExpanded] = useState<boolean>(false);
  const [isKeepAliveSectionExpanded, setIsKeepAliveSectionExpanded] = useState<boolean>(false);
  const [isAdvancedExpanded, setIsAdvancedExpanded] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const isEdit = mode ? mode === 'edit' : !!initialData;

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setFormData({ ...formData, [name]: value });
  };

  // Transform space-separated arguments string into array
  const handleArgsChange = (value: string) => {
    const args = splitArgs(value);
    setFormData({ ...formData, arguments: value, args });
  };

  const updateServerType = (type: 'stdio' | 'sse' | 'streamable-http' | 'openapi') => {
    setServerType(type);
    setFormData((prev) => ({ ...prev, type }));
  };

  const handleEnvVarChange = (index: number, field: 'key' | 'value', value: string) => {
    // Copy the row too: mutating the shared object would break snapshot
    // comparisons on envVars items (state-immutability discipline).
    const newEnvVars = envVars.map((v, i) => (i === index ? { ...v, [field]: value } : v));
    setEnvVars(newEnvVars);
  };

  const addEnvVar = () => {
    setEnvVars([...envVars, { key: '', value: '' }]);
  };

  const removeEnvVar = (index: number) => {
    const newEnvVars = [...envVars];
    newEnvVars.splice(index, 1);
    setEnvVars(newEnvVars);
  };

  const handleHeaderVarChange = (index: number, field: 'key' | 'value', value: string) => {
    const newHeaderVars = headerVars.map((v, i) => (i === index ? { ...v, [field]: value } : v));
    setHeaderVars(newHeaderVars);
  };

  const addHeaderVar = () => {
    setHeaderVars([...headerVars, { key: '', value: '' }]);
  };

  const removeHeaderVar = (index: number) => {
    const newHeaderVars = [...headerVars];
    newHeaderVars.splice(index, 1);
    setHeaderVars(newHeaderVars);
  };

  const handleOAuthChange = <K extends keyof NonNullable<ServerFormData['oauth']>>(
    field: K,
    value: NonNullable<ServerFormData['oauth']>[K],
  ) => {
    setFormData((prev) => ({
      ...prev,
      oauth: {
        ...(prev.oauth || {}),
        [field]: value,
      },
    }));
  };

  // Handle options changes
  const handleOptionsChange = (
    field: 'timeout' | 'resetTimeoutOnProgress' | 'maxTotalTimeout' | 'maxBufferSize',
    value: number | boolean | undefined,
  ) => {
    setFormData((prev) => ({
      ...prev,
      options: {
        ...prev.options,
        [field]: value,
      },
    }));
  };

  // Submit handler for server configuration
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (externalSubmitting) return;
    setError(null);
    onClearFormError?.();

    try {
      const payload = buildServerPayload({
        formData,
        serverType,
        envVars,
        headerVars,
      });

      onSubmit(payload);
    } catch (err) {
      setError(`Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div className="hub-card p-6 w-full max-w-3xl max-h-screen overflow-y-auto">
      <div className="flex justify-between items-center mb-5">
        <h2 className="text-lg font-semibold text-[var(--hub-ink)]">{modalTitle}</h2>
        <button
          onClick={onCancel}
          className="hub-icon-btn"
          aria-label="Close"
        >
          <X size={16} />
        </button>
      </div>

      {(error || formError) && (
        <div className="bg-red-50 text-red-700 p-3 rounded mb-4">{formError || error}</div>
      )}

      <form onSubmit={handleSubmit}>
        {/* ─── Section 1: Basic Info ─── */}
        <div className="mb-5">
          <h3 className="text-sm font-semibold text-[var(--hub-ink)] mb-3 pb-2 border-b border-gray-200 dark:border-gray-700">
            {t('server.sectionBasicInfo')}
          </h3>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
            <div className="md:col-span-1">
              <label className="block text-sm font-medium mb-1.5 text-[var(--hub-ink-2)]" htmlFor="name">
                {t('server.name')}
              </label>
              <input
                type="text"
                name="name"
                id="name"
                value={formData.name}
                onChange={handleInputChange}
                className="w-full py-2 px-3 form-input"
                placeholder="e.g.: time-mcp"
                required
              />
            </div>

            <div className="md:col-span-2">
              <label className="block text-sm font-medium mb-1.5 text-[var(--hub-ink-2)]" htmlFor="description">
                {t('server.description')}
              </label>
              <input
                type="text"
                name="description"
                id="description"
                value={formData.description || ''}
                onChange={handleInputChange}
                className="w-full py-2 px-3 form-input"
                placeholder={t('server.descriptionPlaceholder')}
              />
            </div>

            <div className="md:col-span-2">
              <label
                className="block text-sm font-medium mb-1.5 text-[var(--hub-ink-2)]"
                htmlFor="server-tags"
              >
                {t('server.tags')}
              </label>
              <TagInput
                id="server-tags"
                value={formData.tags ?? []}
                onChange={(tags) => setFormData((prev) => ({ ...prev, tags }))}
                suggestions={tagSuggestions}
                placeholder={t('server.tagsPlaceholder')}
              />
            </div>

            <div className="md:col-span-1">
              <label
                className="block text-sm font-medium mb-1.5 text-[var(--hub-ink-2)]"
                htmlFor="server-repository-url"
              >
                {t('server.repositoryUrl')}
              </label>
              <input
                type="url"
                name="repositoryUrl"
                id="server-repository-url"
                value={formData.repositoryUrl || ''}
                onChange={(e) =>
                  setFormData((prev) => ({ ...prev, repositoryUrl: e.target.value }))
                }
                className="w-full py-2 px-3 form-input"
                placeholder={t('server.repositoryUrlPlaceholder')}
              />
            </div>

            <div className="md:col-span-1">
              <label
                className="block text-sm font-medium mb-1.5 text-[var(--hub-ink-2)]"
                htmlFor="server-documentation-url"
              >
                {t('server.documentationUrl')}
              </label>
              <input
                type="url"
                name="documentationUrl"
                id="server-documentation-url"
                value={formData.documentationUrl || ''}
                onChange={(e) =>
                  setFormData((prev) => ({ ...prev, documentationUrl: e.target.value }))
                }
                className="w-full py-2 px-3 form-input"
                placeholder={t('server.documentationUrlPlaceholder')}
              />
            </div>
          </div>
        </div>

        {/* ─── Section 2: Connection ─── */}
        <div className="mb-5">
          <h3 className="text-sm font-semibold text-[var(--hub-ink)] mb-3 pb-2 border-b border-gray-200 dark:border-gray-700">
            {t('server.sectionConnection')}
          </h3>

          <div className="mb-4">
            <label className="block text-sm font-medium mb-1.5 text-[var(--hub-ink-2)]">{t('server.type')}</label>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              <div>
                <input
                  type="radio"
                  id="command"
                  name="serverType"
                  value="command"
                  checked={serverType === 'stdio'}
                  onChange={() => updateServerType('stdio')}
                  className="mr-1"
                />
                <label htmlFor="command" className="text-[var(--hub-ink)]">{t('server.typeStdio')}</label>
              </div>
              <div>
                <input
                  type="radio"
                  id="url"
                  name="serverType"
                  value="url"
                  checked={serverType === 'sse'}
                  onChange={() => updateServerType('sse')}
                  className="mr-1"
                />
                <label htmlFor="url" className="text-[var(--hub-ink)]">{t('server.typeSse')}</label>
              </div>
              <div>
                <input
                  type="radio"
                  id="streamable-http"
                  name="serverType"
                  value="streamable-http"
                  checked={serverType === 'streamable-http'}
                  onChange={() => updateServerType('streamable-http')}
                  className="mr-1"
                />
                <label htmlFor="streamable-http" className="text-[var(--hub-ink)]">{t('server.typeStreamableHttp')}</label>
              </div>
              <div>
                <input
                  type="radio"
                  id="openapi"
                  name="serverType"
                  value="openapi"
                  checked={serverType === 'openapi'}
                  onChange={() => updateServerType('openapi')}
                  className="mr-1"
                />
                <label htmlFor="openapi" className="text-[var(--hub-ink)]">{t('server.typeOpenapi')}</label>
              </div>
            </div>
          </div>

          {/* Connection details — indented to show hierarchy under Server Type */}
          <div className="pl-4 border-l-2 border-gray-200 dark:border-gray-700 ml-2">
            {serverType === 'openapi' ? (
              <>
                {/* Input Mode Selection */}
                <div className="mb-4">
                  <label className="block text-sm font-medium mb-1.5 text-[var(--hub-ink-2)]">
                    {t('server.openapi.inputMode')}
                  </label>
                  <div className="flex space-x-4">
                    <div>
                      <input
                        type="radio"
                        id="input-mode-url"
                        name="inputMode"
                        value="url"
                        checked={formData.openapi?.inputMode === 'url'}
                        onChange={() =>
                          setFormData((prev) => ({
                            ...prev,
                            openapi: { ...prev.openapi!, inputMode: 'url' },
                          }))
                        }
                        className="mr-1"
                      />
                      <label htmlFor="input-mode-url">{t('server.openapi.inputModeUrl')}</label>
                    </div>
                    <div>
                      <input
                        type="radio"
                        id="input-mode-schema"
                        name="inputMode"
                        value="schema"
                        checked={formData.openapi?.inputMode === 'schema'}
                        onChange={() =>
                          setFormData((prev) => ({
                            ...prev,
                            openapi: { ...prev.openapi!, inputMode: 'schema' },
                          }))
                        }
                        className="mr-1"
                      />
                      <label htmlFor="input-mode-schema">{t('server.openapi.inputModeSchema')}</label>
                    </div>
                  </div>
                </div>

                {/* URL Input */}
                {formData.openapi?.inputMode === 'url' && (
                  <div className="mb-4">
                    <label className="block text-sm font-medium mb-1.5 text-[var(--hub-ink-2)]" htmlFor="openapi-url">
                      {t('server.openapi.specUrl')}
                    </label>
                    <input
                      type="url"
                      name="openapi-url"
                      id="openapi-url"
                      value={formData.openapi?.url || ''}
                      onChange={(e) =>
                        setFormData((prev) => ({
                          ...prev,
                          openapi: { ...prev.openapi!, url: e.target.value },
                        }))
                      }
                      className="w-full py-2 px-3 form-input"
                      placeholder="e.g.: https://api.example.com/openapi.json"
                      required={serverType === 'openapi' && formData.openapi?.inputMode === 'url'}
                    />
                  </div>
                )}

                {/* Schema Input */}
                {formData.openapi?.inputMode === 'schema' && (
                  <div className="mb-4">
                    <label
                      className="block text-sm font-medium mb-1.5 text-[var(--hub-ink-2)]"
                      htmlFor="openapi-schema"
                    >
                      {t('server.openapi.schema')}
                    </label>
                    <textarea
                      name="openapi-schema"
                      id="openapi-schema"
                      rows={10}
                      value={formData.openapi?.schema || ''}
                      onChange={(e) =>
                        setFormData((prev) => ({
                          ...prev,
                          openapi: { ...prev.openapi!, schema: e.target.value },
                        }))
                      }
                      className="w-full py-2 px-3 form-input font-mono text-sm"
                      placeholder={`{
  "openapi": "3.1.0",
  "info": {
    "title": "API",
    "version": "1.0.0"
  },
  "servers": [
    {
      "url": "https://api.example.com"
    }
  ],
  "paths": {
    ...
  }
}`}
                      required={serverType === 'openapi' && formData.openapi?.inputMode === 'schema'}
                    />
                    <p className="text-xs text-[var(--hub-ink-3)] mt-1">{t('server.openapi.schemaHelp')}</p>
                  </div>
                )}

                {/* Security Configuration */}
                <div className="mb-4">
                  <label className="block text-sm font-medium mb-1.5 text-[var(--hub-ink-2)]">
                    {t('server.openapi.security')}
                  </label>
                  <select
                    value={formData.openapi?.securityType || 'none'}
                    onChange={(e) =>
                      setFormData((prev) => ({
                        ...prev,
                        openapi: {
                          ...prev.openapi,
                          securityType: e.target.value as any,
                          url: prev.openapi?.url || '',
                        },
                      }))
                    }
                    className="w-full py-2 px-3 form-input"
                  >
                    <option value="none">{t('server.openapi.securityNone')}</option>
                    <option value="apiKey">{t('server.openapi.securityApiKey')}</option>
                    <option value="http">{t('server.openapi.securityHttp')}</option>
                    <option value="oauth2">{t('server.openapi.securityOAuth2')}</option>
                    <option value="openIdConnect">{t('server.openapi.securityOpenIdConnect')}</option>
                  </select>
                </div>

                {/* API Key Configuration */}
                {formData.openapi?.securityType === 'apiKey' && (
                  <div className="mb-4 p-4 border border-gray-200 dark:border-gray-700 rounded bg-gray-50 dark:bg-gray-800">
                    <h4 className="text-sm font-medium mb-3 text-[var(--hub-ink-2)]">
                      {t('server.openapi.apiKeyConfig')}
                    </h4>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs text-[var(--hub-ink-2)] mb-1">
                          {t('server.openapi.apiKeyName')}
                        </label>
                        <input
                          type="text"
                          value={formData.openapi?.apiKeyName || ''}
                          onChange={(e) =>
                            setFormData((prev) => ({
                              ...prev,
                              openapi: {
                                ...prev.openapi,
                                apiKeyName: e.target.value,
                                url: prev.openapi?.url || '',
                              },
                            }))
                          }
                          className="w-full border rounded px-2 py-1 text-sm form-input focus:outline-none"
                          placeholder="Authorization"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[var(--hub-ink-2)] mb-1">
                          {t('server.openapi.apiKeyIn')}
                        </label>
                        <select
                          value={formData.openapi?.apiKeyIn || 'header'}
                          onChange={(e) =>
                            setFormData((prev) => ({
                              ...prev,
                              openapi: {
                                ...prev.openapi,
                                apiKeyIn: e.target.value as any,
                                url: prev.openapi?.url || '',
                              },
                            }))
                          }
                          className="w-full border rounded px-2 py-1 text-sm focus:outline-none form-input"
                        >
                          <option value="header">{t('server.openapi.apiKeyInHeader')}</option>
                          <option value="query">{t('server.openapi.apiKeyInQuery')}</option>
                          <option value="cookie">{t('server.openapi.apiKeyInCookie')}</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs text-gray-600 mb-1">
                          {t('server.openapi.apiKeyValue')}
                        </label>
                        <input
                          type="password"
                          value={formData.openapi?.apiKeyValue || ''}
                          onChange={(e) =>
                            setFormData((prev) => ({
                              ...prev,
                              openapi: {
                                ...prev.openapi,
                                apiKeyValue: e.target.value,
                                url: prev.openapi?.url || '',
                              },
                            }))
                          }
                          className="w-full border rounded px-2 py-1 text-sm focus:outline-none form-input"
                          placeholder="your-api-key"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* HTTP Authentication Configuration */}
                {formData.openapi?.securityType === 'http' && (
                  <div className="mb-4 p-4 border border-gray-200 dark:border-gray-700 rounded bg-gray-50 dark:bg-gray-800">
                    <h4 className="text-sm font-medium mb-3 text-gray-700 dark:text-gray-300">
                      {t('server.openapi.httpAuthConfig')}
                    </h4>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs text-gray-600 mb-1">
                          {t('server.openapi.httpScheme')}
                        </label>
                        <select
                          value={formData.openapi?.httpScheme || 'bearer'}
                          onChange={(e) =>
                            setFormData((prev) => ({
                              ...prev,
                              openapi: {
                                ...prev.openapi,
                                httpScheme: e.target.value as any,
                                url: prev.openapi?.url || '',
                              },
                            }))
                          }
                          className="w-full border rounded px-2 py-1 text-sm focus:outline-none form-input"
                        >
                          <option value="basic">{t('server.openapi.httpSchemeBasic')}</option>
                          <option value="bearer">{t('server.openapi.httpSchemeBearer')}</option>
                          <option value="digest">{t('server.openapi.httpSchemeDigest')}</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs text-gray-600 mb-1">
                          {t('server.openapi.httpCredentials')}
                        </label>
                        <input
                          type="password"
                          value={formData.openapi?.httpCredentials || ''}
                          onChange={(e) =>
                            setFormData((prev) => ({
                              ...prev,
                              openapi: {
                                ...prev.openapi,
                                httpCredentials: e.target.value,
                                url: prev.openapi?.url || '',
                              },
                            }))
                          }
                          className="w-full border rounded px-2 py-1 text-sm focus:outline-none form-input"
                          placeholder={
                            formData.openapi?.httpScheme === 'basic'
                              ? 'base64-encoded-credentials'
                              : 'bearer-token'
                          }
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* OpenID Connect Configuration */}
                {formData.openapi?.securityType === 'openIdConnect' && (
                  <div className="mb-4 p-4 border border-gray-200 dark:border-gray-700 rounded bg-gray-50 dark:bg-gray-800">
                    <h4 className="text-sm font-medium mb-3 text-gray-700 dark:text-gray-300">
                      {t('server.openapi.openIdConnectConfig')}
                    </h4>
                    <div className="grid grid-cols-1 gap-3">
                      <div>
                        <label className="block text-xs text-gray-600 mb-1">
                          {t('server.openapi.openIdConnectUrl')}
                        </label>
                        <input
                          type="url"
                          value={formData.openapi?.openIdConnectUrl || ''}
                          onChange={(e) =>
                            setFormData((prev) => ({
                              ...prev,
                              openapi: {
                                ...prev.openapi,
                                openIdConnectUrl: e.target.value,
                                url: prev.openapi?.url || '',
                              },
                            }))
                          }
                          className="w-full border rounded px-2 py-1 text-sm focus:outline-none form-input"
                          placeholder="https://example.com/.well-known/openid_configuration"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-gray-600 mb-1">
                          {t('server.openapi.openIdConnectToken')}
                        </label>
                        <input
                          type="password"
                          value={formData.openapi?.openIdConnectToken || ''}
                          onChange={(e) =>
                            setFormData((prev) => ({
                              ...prev,
                              openapi: {
                                ...prev.openapi,
                                openIdConnectToken: e.target.value,
                                url: prev.openapi?.url || '',
                              },
                            }))
                          }
                          className="w-full border rounded px-2 py-1 text-sm focus:outline-none form-input"
                          placeholder="id-token"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* OAuth2 Configuration */}
                {formData.openapi?.securityType === 'oauth2' && (
                  <div className="mb-4 p-4 border border-gray-200 dark:border-gray-700 rounded bg-gray-50 dark:bg-gray-800">
                    <h4 className="text-sm font-medium mb-3 text-gray-700 dark:text-gray-300">
                      {t('server.openapi.oauth2Config')}
                    </h4>
                    <div className="grid grid-cols-1 gap-3">
                      <div>
                        <label className="block text-xs text-gray-600 mb-1">
                          {t('server.oauth.tokenEndpoint')}
                        </label>
                        <input
                          type="url"
                          value={formData.openapi?.oauth2TokenUrl || ''}
                          onChange={(e) =>
                            setFormData((prev) => ({
                              ...prev,
                              openapi: {
                                ...prev.openapi,
                                oauth2TokenUrl: e.target.value,
                                url: prev.openapi?.url || '',
                              },
                            }))
                          }
                          className="w-full border rounded px-2 py-1 text-sm focus:outline-none form-input"
                          placeholder="https://example.com/oauth/token"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-gray-600 mb-1">
                          {t('server.oauth.clientId')}
                        </label>
                        <input
                          type="text"
                          value={formData.openapi?.oauth2ClientId || ''}
                          onChange={(e) =>
                            setFormData((prev) => ({
                              ...prev,
                              openapi: {
                                ...prev.openapi,
                                oauth2ClientId: e.target.value,
                                url: prev.openapi?.url || '',
                              },
                            }))
                          }
                          className="w-full border rounded px-2 py-1 text-sm focus:outline-none form-input"
                          placeholder="client-id"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-gray-600 mb-1">
                          {t('server.oauth.clientSecret')}
                        </label>
                        <input
                          type="password"
                          value={formData.openapi?.oauth2ClientSecret || ''}
                          onChange={(e) =>
                            setFormData((prev) => ({
                              ...prev,
                              openapi: {
                                ...prev.openapi,
                                oauth2ClientSecret: e.target.value,
                                url: prev.openapi?.url || '',
                              },
                            }))
                          }
                          className="w-full border rounded px-2 py-1 text-sm focus:outline-none form-input"
                          placeholder="client-secret"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-gray-600 mb-1">
                          {t('server.openapi.oauth2Token')}
                        </label>
                        <input
                          type="password"
                          value={formData.openapi?.oauth2Token || ''}
                          onChange={(e) =>
                            setFormData((prev) => ({
                              ...prev,
                              openapi: {
                                ...prev.openapi,
                                oauth2Token: e.target.value,
                                url: prev.openapi?.url || '',
                              },
                            }))
                          }
                          className="w-full border rounded px-2 py-1 text-sm focus:outline-none form-input"
                          placeholder="access-token"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* Cookie Session Handling - hidden in desktop client:
                    upstream cookie persistence (#1047) is not implemented in the
                    Rust rmcp-openapi transport, so the toggle would be a no-op. */}

                <div className="mb-4">
                  <div className="flex justify-between items-center mb-2">
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                      {t('server.headers')}
                    </label>
                    <button
                      type="button"
                      onClick={addHeaderVar}
                      className="hub-btn primary !w-[30px] !h-[30px] !p-0 justify-center text-base font-bold"
                    >
                      +
                    </button>
                  </div>
                  {headerVars.map((headerVar, index) => (
                    <div key={index} className="flex items-center mb-2">
                      <div className="flex items-center space-x-2 flex-grow">
                        <input
                          type="text"
                          value={headerVar.key}
                          onChange={(e) => handleHeaderVarChange(index, 'key', e.target.value)}
                          className="w-1/2 py-2 px-3 form-input"
                          placeholder="Authorization"
                        />
                        <span className="flex items-center">:</span>
                        <input
                          type="text"
                          value={headerVar.value}
                          onChange={(e) => handleHeaderVarChange(index, 'value', e.target.value)}
                          className="w-1/2 py-2 px-3 form-input"
                          placeholder="Bearer token..."
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => removeHeaderVar(index)}
                        className="bg-gray-200 hover:bg-gray-300 text-gray-700 font-medium py-1 px-2 rounded text-sm flex items-center justify-center min-w-[30px] min-h-[30px] ml-2 btn-danger"
                      >
                        -
                      </button>
                    </div>
                  ))}
                </div>
              </>
            ) : serverType === 'sse' || serverType === 'streamable-http' ? (
              <>
                <div className="mb-4">
                  <label className="block text-sm font-medium mb-1.5 text-gray-700 dark:text-gray-300" htmlFor="url">
                    {t('server.url')}
                  </label>
                  <input
                    type="url"
                    name="url"
                    id="url"
                    value={formData.url}
                    onChange={handleInputChange}
                    className="w-full py-2 px-3 form-input"
                    placeholder={
                      serverType === 'streamable-http'
                        ? 'e.g.: http://localhost:3000/mcp'
                        : 'e.g.: http://localhost:3000/sse'
                    }
                    required={serverType === 'sse' || serverType === 'streamable-http'}
                  />
                </div>

                <div className="mb-4">
                  <div className="flex justify-between items-center mb-2">
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                      {t('server.headers')}
                    </label>
                    <button
                      type="button"
                      onClick={addHeaderVar}
                      className="hub-btn primary !w-[30px] !h-[30px] !p-0 justify-center text-base font-bold"
                    >
                      +
                    </button>
                  </div>
                  {headerVars.map((headerVar, index) => (
                    <div key={index} className="flex items-center mb-2">
                      <div className="flex items-center space-x-2 flex-grow">
                        <input
                          type="text"
                          value={headerVar.key}
                          onChange={(e) => handleHeaderVarChange(index, 'key', e.target.value)}
                          className="w-1/2 py-2 px-3 form-input"
                          placeholder="Authorization"
                        />
                        <span className="flex items-center">:</span>
                        <input
                          type="text"
                          value={headerVar.value}
                          onChange={(e) => handleHeaderVarChange(index, 'value', e.target.value)}
                          className="w-1/2 py-2 px-3 form-input"
                          placeholder="Bearer token..."
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => removeHeaderVar(index)}
                        className="bg-gray-200 hover:bg-gray-300 text-gray-700 font-medium py-1 px-2 rounded text-sm flex items-center justify-center min-w-[30px] min-h-[30px] ml-2 btn-danger"
                      >
                        -
                      </button>
                    </div>
                  ))}
                </div>

                <div className="mb-4">
                  <div className="flex justify-between items-center mb-2">
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                      {t('server.envVars')}
                    </label>
                    <button
                      type="button"
                      onClick={addEnvVar}
                      className="hub-btn primary !w-[30px] !h-[30px] !p-0 justify-center text-base font-bold"
                    >
                      +
                    </button>
                  </div>
                  {envVars.map((envVar, index) => (
                    <div key={index} className="flex items-center mb-2">
                      <div className="flex items-center space-x-2 flex-grow">
                        <input
                          type="text"
                          value={envVar.key}
                          onChange={(e) => handleEnvVarChange(index, 'key', e.target.value)}
                          className="w-1/2 py-2 px-3 form-input"
                          placeholder={t('server.key')}
                        />
                        <span className="flex items-center">:</span>
                        <input
                          type="text"
                          value={envVar.value}
                          onChange={(e) => handleEnvVarChange(index, 'value', e.target.value)}
                          className="w-1/2 py-2 px-3 form-input"
                          placeholder={t('server.value')}
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => removeEnvVar(index)}
                        className="bg-gray-200 hover:bg-gray-300 text-gray-700 font-medium py-1 px-2 rounded text-sm flex items-center justify-center min-w-[30px] min-h-[30px] ml-2 btn-danger"
                      >
                        -
                      </button>
                    </div>
                  ))}
                </div>

                {/* Passthrough headers + OAuth (non-OpenAPI types) live in the
                    Advanced section below, keyed by serverType — mirroring
                    upstream #1055's consolidated placement. */}
              </>
            ) : (
              <>
                <div className="mb-4">
                  <label className="block text-sm font-medium mb-1.5 text-gray-700 dark:text-gray-300" htmlFor="command">
                    {t('server.command')}
                  </label>
                  <input
                    type="text"
                    name="command"
                    id="command"
                    value={formData.command}
                    onChange={handleInputChange}
                    className="w-full py-2 px-3 form-input"
                    placeholder="e.g.: npx"
                    required={serverType === 'stdio'}
                  />
                </div>
                <div className="mb-4">
                  <label className="block text-sm font-medium mb-1.5 text-gray-700 dark:text-gray-300" htmlFor="arguments">
                    {t('server.arguments')}
                  </label>
                  <input
                    type="text"
                    name="arguments"
                    id="arguments"
                    value={formData.arguments}
                    onChange={(e) => handleArgsChange(e.target.value)}
                    className="w-full py-2 px-3 form-input"
                    placeholder="e.g.: -y time-mcp"
                  />
                </div>

                <div className="mb-4">
                  <div className="flex justify-between items-center mb-2">
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                      {t('server.envVars')}
                    </label>
                    <button
                      type="button"
                      onClick={addEnvVar}
                      className="hub-btn primary !w-[30px] !h-[30px] !p-0 justify-center text-base font-bold"
                    >
                      +
                    </button>
                  </div>
                  {envVars.map((envVar, index) => (
                    <div key={index} className="flex items-center mb-2">
                      <div className="flex items-center space-x-2 flex-grow">
                        <input
                          type="text"
                          value={envVar.key}
                          onChange={(e) => handleEnvVarChange(index, 'key', e.target.value)}
                          className="w-1/2 py-2 px-3 form-input"
                          placeholder={t('server.key')}
                        />
                        <span className="flex items-center">:</span>
                        <input
                          type="text"
                          value={envVar.value}
                          onChange={(e) => handleEnvVarChange(index, 'value', e.target.value)}
                          className="w-1/2 py-2 px-3 form-input"
                          placeholder={t('server.value')}
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => removeEnvVar(index)}
                        className="bg-gray-200 hover:bg-gray-300 text-gray-700 font-medium py-1 px-2 rounded text-sm flex items-center justify-center min-w-[30px] min-h-[30px] ml-2 btn-danger"
                      >
                        -
                      </button>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>

        {/* ─── Section 3: Advanced Options (collapsible) ─── */}
        <div className="mb-4">
          <div
            className="flex items-center justify-between cursor-pointer bg-gray-50 dark:bg-gray-800 hover:bg-gray-100 dark:hover:bg-gray-700 p-3 rounded border border-gray-200 dark:border-gray-700"
            onClick={() => setIsAdvancedExpanded(!isAdvancedExpanded)}
          >
            <h3 className="text-sm font-semibold text-[var(--hub-ink)]">
              {t('server.sectionAdvanced')}
            </h3>
            <span className="text-gray-500 text-sm">{isAdvancedExpanded ? '▼' : '▶'}</span>
          </div>

          {isAdvancedExpanded && (
            <div className="border border-gray-200 dark:border-gray-700 rounded-b p-4 bg-white dark:bg-gray-900 border-t-0 space-y-4">
              {/* Visibility section hidden in desktop client - all servers are public by default */}

              {/* Passthrough Headers Configuration */}
              <div>
                <label className="block text-sm font-medium mb-1.5 text-[var(--hub-ink-2)]">
                  {t('server.openapi.passthroughHeaders')}
                </label>
                {serverType === 'openapi' ? (
                  <input
                    type="text"
                    value={formData.openapi?.passthroughHeaders || ''}
                    onChange={(e) =>
                      setFormData((prev) => ({
                        ...prev,
                        openapi: {
                          ...prev.openapi,
                          passthroughHeaders: e.target.value,
                          url: prev.openapi?.url || '',
                        },
                      }))
                    }
                    className="w-full py-2 px-3 form-input"
                    placeholder="Authorization, X-API-Key, X-Custom-Header"
                  />
                ) : (
                  <input
                    type="text"
                    value={formData.passthroughHeaders || ''}
                    onChange={(e) =>
                      setFormData((prev) => ({
                        ...prev,
                        passthroughHeaders: e.target.value,
                      }))
                    }
                    className="w-full py-2 px-3 form-input"
                    placeholder="Authorization, X-Custom-User-Id"
                  />
                )}
                <p className="text-xs text-gray-500 mt-1">
                  {t('server.openapi.passthroughHeadersHelp')}
                </p>
              </div>

              {/* OAuth Configuration - non-OpenAPI types */}
              {serverType !== 'openapi' && (
                <div>
                  <div
                    className="flex items-center justify-between cursor-pointer bg-gray-50 dark:bg-gray-800 hover:bg-gray-100 dark:hover:bg-gray-700 p-3 rounded border border-gray-200 dark:border-gray-700"
                    onClick={() => setIsOAuthSectionExpanded(!isOAuthSectionExpanded)}
                  >
                    <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                      {t('server.oauth.sectionTitle')}
                    </label>
                    <span className="text-gray-500 text-sm">{isOAuthSectionExpanded ? '▼' : '▶'}</span>
                  </div>

                  {isOAuthSectionExpanded && (
                    <div className="border border-gray-200 dark:border-gray-700 rounded-b p-4 bg-gray-50 dark:bg-gray-800 border-t-0">
                      <p className="text-xs text-gray-500 mb-3">
                        {t('server.oauth.sectionDescription')}
                      </p>
                      {(serverType === 'sse' || serverType === 'streamable-http') &&
                        (auth.user?.isAdmin || formData.oauth?.allowInsecureTokenEndpoint) && (
                          <div className="mb-3">
                            <label className="flex items-center gap-2 text-sm">
                              <input
                                type="checkbox"
                                checked={formData.oauth?.allowInsecureTokenEndpoint === true}
                                disabled={!auth.user?.isAdmin}
                                onChange={(e) =>
                                  handleOAuthChange('allowInsecureTokenEndpoint', e.target.checked)
                                }
                              />
                              {t('server.oauth.allowInsecureTokenEndpoint')}
                            </label>
                            <p className="text-xs text-amber-700 dark:text-amber-400 mt-1">
                              {/* Desktop (skipAuth, single user) has no admin
                                  roles — the origin help text's admin-ownership
                                  sentences would be misleading there. */}
                              {t(isTauri()
                                ? 'server.oauth.allowInsecureTokenEndpointHelpDesktop'
                                : 'server.oauth.allowInsecureTokenEndpointHelp')}
                            </p>
                          </div>
                        )}
                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                        <div>
                          <label className="block text-xs text-gray-600 mb-1">
                            {t('server.oauth.clientId')}
                          </label>
                          <input
                            type="text"
                            value={formData.oauth?.clientId || ''}
                            onChange={(e) => handleOAuthChange('clientId', e.target.value)}
                            className="w-full py-2 px-3 form-input"
                            placeholder="client id"
                            autoComplete="off"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-gray-600 mb-1">
                            {t('server.oauth.clientSecret')}
                          </label>
                          <input
                            type="password"
                            value={formData.oauth?.clientSecret || ''}
                            onChange={(e) => handleOAuthChange('clientSecret', e.target.value)}
                            className="w-full py-2 px-3 form-input"
                            placeholder="client secret"
                            autoComplete="off"
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Request Options Configuration */}
              {serverType !== 'openapi' && (
                <div>
                  <div
                    className="flex items-center justify-between cursor-pointer bg-gray-50 dark:bg-gray-800 hover:bg-gray-100 p-3 rounded border border-gray-200 dark:border-gray-700"
                    onClick={() => setIsRequestOptionsExpanded(!isRequestOptionsExpanded)}
                  >
                    <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                      {t('server.requestOptions')}
                    </label>
                    <span className="text-gray-500 text-sm">{isRequestOptionsExpanded ? '▼' : '▶'}</span>
                  </div>

                  {isRequestOptionsExpanded && (
                    <div className="border border-gray-200 dark:border-gray-700 rounded-b p-4 bg-gray-50 dark:bg-gray-800 border-t-0">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                          <label
                            className="block text-gray-600 text-sm font-medium mb-1"
                            htmlFor="timeout"
                          >
                            {t('server.timeout')}
                          </label>
                          <input
                            type="number"
                            id="timeout"
                            value={formData.options?.timeout || 60000}
                            onChange={(e) =>
                              handleOptionsChange(
                                'timeout',
                                Math.max(1000, parseInt(e.target.value) || 60000),
                              )
                            }
                            className="w-full py-2 px-3 form-input"
                            placeholder="30000"
                            min="1000"
                            max="300000"
                          />
                          <p className="text-xs text-gray-500 mt-1">{t('server.timeoutDescription')}</p>
                        </div>

                        <div>
                          <label
                            className="block text-gray-600 text-sm font-medium mb-1"
                            htmlFor="maxTotalTimeout"
                          >
                            {t('server.maxTotalTimeout')}
                          </label>
                          <input
                            type="number"
                            id="maxTotalTimeout"
                            value={formData.options?.maxTotalTimeout || ''}
                            onChange={(e) =>
                              handleOptionsChange(
                                'maxTotalTimeout',
                                e.target.value ? parseInt(e.target.value) : undefined,
                              )
                            }
                            className="w-full py-2 px-3 form-input"
                            placeholder="Optional"
                            min="1000"
                          />
                          <p className="text-xs text-gray-500 mt-1">
                            {t('server.maxTotalTimeoutDescription')}
                          </p>
                        </div>

                        {serverType === 'stdio' && (
                          <div>
                            <label
                              className="block text-gray-600 text-sm font-medium mb-1"
                              htmlFor="maxBufferSize"
                            >
                              {t('server.maxBufferSize')}
                            </label>
                            <input
                              type="number"
                              id="maxBufferSize"
                              value={formData.options?.maxBufferSize ?? ''}
                              onChange={(e) =>
                                handleOptionsChange(
                                  'maxBufferSize',
                                  e.target.value === '' ? undefined : Number(e.target.value),
                                )
                              }
                              className="w-full py-2 px-3 form-input"
                              placeholder="10485760"
                              min="1"
                              step="1"
                            />
                            <p className="text-xs text-gray-500 mt-1">
                              {t('server.maxBufferSizeDescription')}
                            </p>
                          </div>
                        )}
                      </div>

                      <div className="mt-3">
                        <label className="flex items-center">
                          <input
                            type="checkbox"
                            checked={formData.options?.resetTimeoutOnProgress ?? true}
                            onChange={(e) =>
                              handleOptionsChange('resetTimeoutOnProgress', e.target.checked)
                            }
                            className="mr-2"
                          />
                          <span className="text-gray-600 text-sm">
                            {t('server.resetTimeoutOnProgress')}
                          </span>
                        </label>
                        <p className="text-xs text-gray-500 mt-1 ml-6">
                          {t('server.resetTimeoutOnProgressDescription')}
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* KeepAlive Configuration - only for SSE/Streamable HTTP */}
              {(serverType === 'sse' || serverType === 'streamable-http') && (
                <div>
                  <div
                    className="flex items-center justify-between cursor-pointer bg-gray-50 dark:bg-gray-800 hover:bg-gray-100 p-3 rounded border border-gray-200 dark:border-gray-700"
                    onClick={() => setIsKeepAliveSectionExpanded(!isKeepAliveSectionExpanded)}
                  >
                    <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                      {t('server.keepAlive', 'Connection Health')}
                    </label>
                    <span className="text-gray-500 text-sm">
                      {isKeepAliveSectionExpanded ? '▼' : '▶'}
                    </span>
                  </div>

                  {isKeepAliveSectionExpanded && (
                    <div className="border border-gray-200 dark:border-gray-700 rounded-b p-4 bg-gray-50 dark:bg-gray-800 border-t-0">
                      <div className="flex items-center mb-3">
                        <input
                          type="checkbox"
                          id="enableKeepAlive"
                          checked={formData.keepAlive?.enabled || false}
                          onChange={(e) =>
                            setFormData((prev) => ({
                              ...prev,
                              keepAlive: {
                                ...prev.keepAlive,
                                enabled: e.target.checked,
                              },
                            }))
                          }
                          className="mr-2"
                        />
                        <label htmlFor="enableKeepAlive" className="text-gray-600 text-sm">
                          {t('server.enableKeepAlive', 'Enable Health Checks')}
                        </label>
                      </div>
                      <p className="text-xs text-gray-500 mb-3">
                        {t(
                          'server.keepAliveDescription',
                          'Run periodic health checks. Disconnected remote servers always reconnect automatically with backoff.',
                        )}
                      </p>
                      <div>
                        <label
                          className="block text-gray-600 text-sm font-medium mb-1"
                          htmlFor="keepAliveInterval"
                        >
                          {t('server.keepAliveInterval', 'Check interval (ms)')}
                        </label>
                        <input
                          type="number"
                          id="keepAliveInterval"
                          value={formData.keepAlive?.interval || 60000}
                          onChange={(e) =>
                            setFormData((prev) => ({
                              ...prev,
                              keepAlive: {
                                ...prev.keepAlive,
                                interval: parseInt(e.target.value) || 60000,
                              },
                            }))
                          }
                          className="w-full py-2 px-3 form-input"
                          placeholder="60000"
                          min="5000"
                          max="300000"
                        />
                        <p className="text-xs text-gray-500 mt-1">
                          {t(
                            'server.keepAliveIntervalDescription',
                            'Time between health checks in milliseconds (default: 60000ms = 1 minute)',
                          )}
                        </p>
                      </div>
                      {serverType === 'streamable-http' && (
                        <div className="mt-3">
                          <label
                            className="block text-gray-600 text-sm font-medium mb-1"
                            htmlFor="protocolNegotiation"
                          >
                            {t('server.protocolNegotiation', 'Protocol Negotiation')}
                          </label>
                          <select
                            id="protocolNegotiation"
                            value={formData.protocolNegotiation || 'auto'}
                            onChange={(e) =>
                              setFormData((prev) => ({
                                ...prev,
                                protocolNegotiation: e.target.value as 'auto' | 'legacy',
                              }))
                            }
                            className="w-full py-2 px-3 form-input"
                          >
                            <option value="auto">
                              {t('server.protocolNegotiationAuto', 'Auto (probe modern first)')}
                            </option>
                            <option value="legacy">
                              {t('server.protocolNegotiationLegacy', 'Legacy (initialize only)')}
                            </option>
                          </select>
                          <p className="text-xs text-gray-500 mt-1">
                            {t(
                              'server.protocolNegotiationDescription',
                              'Auto probes the 2026 modern protocol (server/discover) before falling back to the legacy handshake. Legacy skips the modern probe entirely.',
                            )}
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Per-session client isolation - applies to any server type except openapi */}
              {serverType !== 'openapi' && (
                <div>
                  <div className="flex items-center mb-1">
                    <input
                      type="checkbox"
                      id="perSessionClient"
                      checked={formData.perSessionClient || false}
                      onChange={(e) =>
                        setFormData((prev) => ({
                          ...prev,
                          perSessionClient: e.target.checked,
                        }))
                      }
                      className="mr-2"
                    />
                    <label htmlFor="perSessionClient" className="text-gray-700 dark:text-gray-300 text-sm font-medium">
                      {t('server.perSessionClient', 'Per-Session Client Isolation')}
                    </label>
                  </div>
                  <p className="text-xs text-gray-500 ml-6">
                    {t(
                      'server.perSessionClientDescription',
                      'Create a dedicated upstream connection per session instead of sharing one across all sessions. Enable for stateful servers like Playwright. Increases upstream connections with concurrent sessions.',
                    )}
                  </p>
                </div>
              )}

              {/* On-demand spawning - stdio only */}
              {serverType === 'stdio' && (
                <div>
                  <div className="flex items-center mb-1">
                    <input
                      type="checkbox"
                      id="startOnDemand"
                      checked={formData.startOnDemand || false}
                      onChange={(e) =>
                        setFormData((prev) => ({
                          ...prev,
                          startOnDemand: e.target.checked,
                        }))
                      }
                      className="mr-2"
                    />
                    <label htmlFor="startOnDemand" className="text-gray-700 dark:text-gray-300 text-sm font-medium">
                      {t('server.startOnDemand', 'Start On Demand')}
                    </label>
                  </div>
                  <p className="text-xs text-gray-500 ml-6">
                    {t(
                      'server.startOnDemandDescription',
                      'Skip startup connect and spawn this server only when a tool call arrives. The process is shut down automatically after the idle timeout, then restarted on the next call. Reduces persistent memory usage for rarely-used servers.',
                    )}
                  </p>
                  {formData.startOnDemand && (
                    <div className="ml-6 mt-2">
                      <label htmlFor="idleTimeoutMs" className="block text-xs text-gray-600 dark:text-gray-400 mb-1">
                        {t('server.idleTimeoutMs', 'Idle shutdown timeout (ms)')}
                      </label>
                      <input
                        type="number"
                        id="idleTimeoutMs"
                        min={10000}
                        step={1000}
                        value={formData.idleTimeoutMs ?? 300000}
                        onChange={(e) => {
                          // Free typing: store the raw number (even a
                          // partial "6"); clamping here would snap the
                          // first keystroke to 300000 and make manual
                          // entry impossible. Clamp on blur instead.
                          const n = Number(e.target.value);
                          setFormData((prev) => ({
                            ...prev,
                            idleTimeoutMs: e.target.value === '' || !Number.isFinite(n) ? undefined : n,
                          }));
                        }}
                        onBlur={() =>
                          setFormData((prev) => ({
                            ...prev,
                            // Clearing yields undefined — restore the
                            // default (0/NaN would defeat idle shutdown).
                            idleTimeoutMs:
                              prev.idleTimeoutMs === undefined ||
                              !Number.isFinite(prev.idleTimeoutMs as number) ||
                              (prev.idleTimeoutMs as number) < 10000
                                ? 300000
                                : prev.idleTimeoutMs,
                          }))
                        }
                        className="hub-input w-40 text-sm"
                      />
                      <p className="text-xs text-gray-500 mt-1">
                        {t(
                          'server.idleTimeoutMsDescription',
                          'Shut down the process after this many milliseconds with no tool calls. Default: 300000 (5 minutes).',
                        )}
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex justify-end mt-6">
          <button
            type="button"
            onClick={onCancel}
            disabled={externalSubmitting}
            className="hub-btn mr-2"
          >
            {t('server.cancel')}
          </button>
          <button
            type="submit"
            disabled={externalSubmitting}
            className={`hub-btn primary ${externalSubmitting ? 'is-loading' : ''}`}
          >
            {externalSubmitting
              ? isEdit
                ? t('server.saving')
                : t('server.adding')
              : isEdit
                ? t('server.save')
                : t('server.add')}
          </button>
        </div>
      </form>
    </div>
  );
};


// Quote-aware argv round-trip: args may legitimately contain spaces (e.g.
// `--header Content-Type: application/json`). Naive join(' ')/split(' ')
// silently rewrites stored configs on every edit.
const quoteArg = (arg: string): string =>
  arg === ''
    ? '""' // empty argv entries must round-trip: bare join loses them
    : /[\s"]/.test(arg)
      ? `"${arg.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
      : arg;

const splitArgs = (value: string): string[] => {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  let escaped = false;
  // True once the current token has seen a quote — an empty quoted token
  // ("" from quoteArg('')) is a real empty argv entry and must survive:
  // without this flag `["", "--flag"]` silently rewrites to ["--flag"] on
  // any edit of the args textarea.
  let sawQuote = false;
  for (const ch of value) {
    if (escaped) {
      cur += ch;
      escaped = false;
    } else if (ch === '\\') {
      // Escape prefix ONLY inside quotes (quoteArg now escapes both \ and "):
      // outside quotes a backslash is literal (Windows paths must survive).
      if (inQuotes) {
        escaped = true;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      sawQuote = true;
      inQuotes = !inQuotes;
      if (!inQuotes) {
        // Closing quote: the token is complete — push even if empty.
        out.push(cur);
        cur = '';
        sawQuote = false;
      }
      // Opening quote: keep building the quoted token.
    } else if (ch === ' ' && !inQuotes) {
      if (cur || sawQuote) {
        out.push(cur);
        cur = '';
        sawQuote = false;
      }
    } else {
      cur += ch;
    }
  }
  if (cur || sawQuote) out.push(cur);
  return out;
};

export default ServerForm;
