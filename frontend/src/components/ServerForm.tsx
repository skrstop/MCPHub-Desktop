import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { useServerContext } from '../contexts/ServerContext';
import TagInput from './ui/TagInput';
import { getServerTagOptions, normalizeTags } from '../utils/serverTags';
import { X } from 'lucide-react';
import { Server, EnvVar, ServerFormData, User } from '@/types';
import { buildServerPayload } from '../utils/serverFormPayload';
import { getInitialMetadataLinks } from '../utils/serverMetadataLinks';
import { isTauri } from '../utils/tauriClient';
import {
  SectionCard,
  FieldLabel,
  FORM_CONTROL_CLASS,
  FORM_TEXTAREA_CLASS,
  KeyValueListEditor,
  ServerTypeSelector,
} from './server-form/FormPrimitives';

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
    visibility: (initialData?.config?.visibility ?? 'private') as
      | 'private'
      | 'group'
      | 'public',
    sharedWithUsers: initialData?.config?.sharedWithUsers ?? [],
    sharedWithUserGroups: initialData?.config?.sharedWithUserGroups ?? [],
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
    // 上游 #1646：编辑开始时的可见键快照（乐观并发校验）。
    visibleValuesSnapshot: initialData?.config?.visibleValues,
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
            // Spec download security initialization (origin #1079/#1604)
            specSecurityType: (initialData.config.openapi.specSecurity?.type || '') as '' | 'none' | 'apiKey' | 'http' | 'oauth2',
            specApiKeyName: initialData.config.openapi.specSecurity?.apiKey?.name || '',
            specApiKeyValue: initialData.config.openapi.specSecurity?.apiKey?.value || '',
            specHttpScheme: (initialData.config.openapi.specSecurity?.http?.scheme as 'basic' | 'bearer') || 'bearer',
            specHttpCredentials: initialData.config.openapi.specSecurity?.http?.credentials || '',
            specOauth2Token: initialData.config.openapi.specSecurity?.oauth2?.token || '',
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
            specSecurityType: '' as '' | 'none' | 'apiKey' | 'http' | 'oauth2',
            passthroughHeaders: '',
          },
  });

  // 上游 #1646：值可见性——已保存的键默认隐藏（opt-in 回显）；出口脱敏的键
  // （值缺失、键名在 hiddenValues 中）标记 savedHidden，值不可读只能重填。
  const initialEnvHidden = new Set(initialData?.config?.hiddenValues?.env ?? []);
  const initialHeaderHidden = new Set(initialData?.config?.hiddenValues?.headers ?? []);
  const [envVars, setEnvVars] = useState<EnvVar[]>(
    initialData && initialData.config && initialData.config.env
      ? Object.entries(initialData.config.env).map(([key, value]) => ({
          key,
          value,
          visible: false,
          savedHidden: initialEnvHidden.has(key) || undefined,
        }))
      : [],
  );

  const [headerVars, setHeaderVars] = useState<EnvVar[]>(
    initialData && initialData.config && initialData.config.headers
      ? Object.entries(initialData.config.headers).map(([key, value]) => ({
          key,
          value,
          visible: false,
          savedHidden: initialHeaderHidden.has(key) || undefined,
        }))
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
    setEnvVars([...envVars, { key: '', value: '', visible: true }]);
  };

  // 上游 #1646：切换回显。已保存且隐藏的值明文不可读——开启回显即要求重填。
  const handleEnvVisibilityChange = (index: number, visible: boolean) => {
    setEnvVars(envVars.map((v, i) => (i === index ? { ...v, visible, value: visible ? '' : v.value } : v)));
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
    setHeaderVars([...headerVars, { key: '', value: '', visible: true }]);
  };

  const handleHeaderVisibilityChange = (index: number, visible: boolean) => {
    setHeaderVars(headerVars.map((v, i) => (i === index ? { ...v, visible, value: visible ? '' : v.value } : v)));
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
          <SectionCard title={t('server.sectionBasicInfo')}>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            <div className="md:col-span-1">
              <FieldLabel htmlFor="name" required>
                {t('server.name')}
              </FieldLabel>
              <input
                type="text"
                name="name"
                id="name"
                value={formData.name}
                onChange={handleInputChange}
                className={`${FORM_CONTROL_CLASS} hub-mono`}
                placeholder="time-mcp"
                required
              />
            </div>

            <div className="md:col-span-2">
              <FieldLabel htmlFor="description">{t('server.description')}</FieldLabel>
              <input
                type="text"
                name="description"
                id="description"
                value={formData.description || ''}
                onChange={handleInputChange}
                className={FORM_CONTROL_CLASS}
                placeholder={t('server.descriptionPlaceholder')}
              />
            </div>

            <div className="md:col-span-2">
              <FieldLabel htmlFor="server-tags">{t('server.tags')}</FieldLabel>
              <TagInput
                id="server-tags"
                value={formData.tags ?? []}
                onChange={(tags) => setFormData((prev) => ({ ...prev, tags }))}
                suggestions={tagSuggestions}
                placeholder={t('server.tagsPlaceholder')}
              />
            </div>

            <div className="md:col-span-1">
              <FieldLabel htmlFor="server-repository-url">{t('server.repositoryUrl')}</FieldLabel>
              <input
                type="url"
                name="repositoryUrl"
                id="server-repository-url"
                value={formData.repositoryUrl || ''}
                onChange={(e) =>
                  setFormData((prev) => ({ ...prev, repositoryUrl: e.target.value }))
                }
                className={FORM_CONTROL_CLASS}
                placeholder={t('server.repositoryUrlPlaceholder')}
              />
            </div>

            <div className="md:col-span-1">
              <FieldLabel htmlFor="server-documentation-url">
                {t('server.documentationUrl')}
              </FieldLabel>
              <input
                type="url"
                name="documentationUrl"
                id="server-documentation-url"
                value={formData.documentationUrl || ''}
                onChange={(e) =>
                  setFormData((prev) => ({ ...prev, documentationUrl: e.target.value }))
                }
                className={FORM_CONTROL_CLASS}
                placeholder={t('server.documentationUrlPlaceholder')}
              />
            </div>
          </div>

          {/* ─── 归属与可见性（多用户体系）：admin/owner 可编辑 ─── */}
          <div className="mt-4 pt-4 border-t border-gray-200 dark:border-gray-700">
            <div className="md:grid md:grid-cols-3 md:gap-4">
              <div className="md:col-span-1">
                <label
                  className="block text-sm font-medium mb-1.5 text-[var(--hub-ink-2)]"
                  htmlFor="server-visibility"
                >
                  {t('server.visibility')}
                </label>
                <select
                  id="server-visibility"
                  value={formData.visibility ?? 'private'}
                  onChange={(e) =>
                    setFormData((prev) => ({
                      ...prev,
                      visibility: e.target.value as 'private' | 'group' | 'public',
                    }))
                  }
                  className={FORM_CONTROL_CLASS}
                >
                  <option value="private">{t('server.visibilityPrivate')}</option>
                  <option value="group">{t('server.visibilityGroup')}</option>
                  <option value="public">{t('server.visibilityPublic')}</option>
                </select>
                <p className="mt-1 text-xs text-[var(--hub-ink-3)]">{t('server.visibilityHint')}</p>
              </div>

              {formData.visibility === 'group' && (
                <>
                  <div className="md:col-span-1">
                    <label
                      className="block text-sm font-medium mb-1.5 text-[var(--hub-ink-2)]"
                      htmlFor="server-shared-users"
                    >
                      {t('server.sharedUsers')}
                    </label>
                    <input
                      type="text"
                      id="server-shared-users"
                      value={(formData.sharedWithUsers ?? []).join(', ')}
                      onChange={(e) =>
                        setFormData((prev) => ({
                          ...prev,
                          sharedWithUsers: e.target.value
                            .split(',')
                            .map((s) => s.trim())
                            .filter(Boolean),
                        }))
                      }
                      className={FORM_CONTROL_CLASS}
                      placeholder={t('server.sharedUsersPlaceholder')}
                    />
                  </div>
                  <div className="md:col-span-1">
                    <label
                      className="block text-sm font-medium mb-1.5 text-[var(--hub-ink-2)]"
                      htmlFor="server-shared-groups"
                    >
                      {t('server.sharedUserGroups')}
                    </label>
                    <input
                      type="text"
                      id="server-shared-groups"
                      value={(formData.sharedWithUserGroups ?? []).join(', ')}
                      onChange={(e) =>
                        setFormData((prev) => ({
                          ...prev,
                          sharedWithUserGroups: e.target.value
                            .split(',')
                            .map((s) => s.trim())
                            .filter(Boolean),
                        }))
                      }
                      className={FORM_CONTROL_CLASS}
                      placeholder={t('server.sharedUserGroupsPlaceholder')}
                    />
                  </div>
                </>
              )}
            </div>
          </div>
          </SectionCard>
        </div>

        {/* ─── Section 2: Connection ─── */}
        <div className="mb-5">
          <SectionCard title={t('server.sectionConnection')}>
          <div className="mb-4">
            <FieldLabel>{t('server.type')}</FieldLabel>
            <ServerTypeSelector
              value={serverType}
              onChange={(nextType) => updateServerType(nextType)}
              // 上游 #1628：stdio 安装资格 = admin 或持有 allowStdioInstall。
              isAdmin={
                !!auth.user?.isAdmin ||
                !!(auth.user as User | null)?.allowStdioInstall
              }
            />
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
                      className={FORM_CONTROL_CLASS}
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
                      className={`${FORM_TEXTAREA_CLASS} hub-mono text-xs`}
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
                    className={FORM_CONTROL_CLASS}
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
                          className={FORM_CONTROL_CLASS}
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
                          className={FORM_CONTROL_CLASS}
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
                          className={FORM_CONTROL_CLASS}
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
                          className={FORM_CONTROL_CLASS}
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
                          className={FORM_CONTROL_CLASS}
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
                          className={FORM_CONTROL_CLASS}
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
                          className={FORM_CONTROL_CLASS}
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
                          className={FORM_CONTROL_CLASS}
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
                          className={FORM_CONTROL_CLASS}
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
                          className={FORM_CONTROL_CLASS}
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
                          className={FORM_CONTROL_CLASS}
                          placeholder="access-token"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* Spec Download Security (origin #1079/#1604): the spec
                    document endpoint may authenticate differently from the
                    API. '' inherits API auth behaviour; 'none' downloads
                    anonymously; others name a dedicated credential used only
                    for the document fetch. */}
                <div>
                  <label htmlFor="openapi-specSecurityType" className="block text-[13px] font-medium text-[var(--hub-ink)] mb-1">
                    {t('server.openapi.specSecurityTitle')}
                  </label>
                  <select
                    id="openapi-specSecurityType"
                    value={formData.openapi?.specSecurityType ?? ''}
                    onChange={(e) =>
                      setFormData((prev) => ({
                        ...prev,
                        openapi: {
                          ...prev.openapi,
                          url: prev.openapi?.url || '',
                          specSecurityType: e.target.value as '' | 'none' | 'apiKey' | 'http' | 'oauth2',
                        },
                      }))
                    }
                    className={FORM_CONTROL_CLASS}
                  >
                    <option value="">{t('server.openapi.specSecurityInherit')}</option>
                    <option value="none">{t('server.openapi.securityNone')}</option>
                    <option value="http">{t('server.openapi.securityHttp')}</option>
                    <option value="apiKey">{t('server.openapi.securityApiKey')}</option>
                    <option value="oauth2">{t('server.openapi.securityOAuth2')}</option>
                  </select>
                  <p className="text-xs text-[var(--hub-ink-3)] mt-1">{t('server.openapi.specSecurityHelp')}</p>
                </div>

                {formData.openapi?.specSecurityType === 'apiKey' && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="openapi-specApiKeyName" className="block text-[13px] font-medium text-[var(--hub-ink)] mb-1">
                        {t('server.openapi.apiKeyName')}
                      </label>
                      <input
                        type="text"
                        value={formData.openapi?.specApiKeyName || ''}
                        onChange={(e) =>
                          setFormData((prev) => ({
                            ...prev,
                            openapi: { ...prev.openapi, specApiKeyName: e.target.value, url: prev.openapi?.url || '' },
                          }))
                        }
                        className={FORM_CONTROL_CLASS}
                        placeholder="X-Api-Key"
                      />
                    </div>
                    <div>
                      <label htmlFor="openapi-specApiKeyValue" className="block text-[13px] font-medium text-[var(--hub-ink)] mb-1">
                        {t('server.openapi.apiKeyValue')}
                      </label>
                      <input
                        type="password"
                        value={formData.openapi?.specApiKeyValue || ''}
                        onChange={(e) =>
                          setFormData((prev) => ({
                            ...prev,
                            openapi: { ...prev.openapi, specApiKeyValue: e.target.value, url: prev.openapi?.url || '' },
                          }))
                        }
                        className={FORM_CONTROL_CLASS}
                      />
                    </div>
                  </div>
                )}

                {formData.openapi?.specSecurityType === 'http' && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="openapi-specHttpScheme" className="block text-[13px] font-medium text-[var(--hub-ink)] mb-1">
                        {t('server.openapi.httpScheme')}
                      </label>
                      <select
                        id="openapi-specHttpScheme"
                        value={formData.openapi?.specHttpScheme || 'bearer'}
                        onChange={(e) =>
                          setFormData((prev) => ({
                            ...prev,
                            openapi: {
                              ...prev.openapi,
                              specHttpScheme: e.target.value as 'basic' | 'bearer',
                              url: prev.openapi?.url || '',
                            },
                          }))
                        }
                        className={FORM_CONTROL_CLASS}
                      >
                        <option value="basic">{t('server.openapi.httpSchemeBasic')}</option>
                        <option value="bearer">{t('server.openapi.httpSchemeBearer')}</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="openapi-specHttpCredentials" className="block text-[13px] font-medium text-[var(--hub-ink)] mb-1">
                        {t('server.openapi.httpCredentials')}
                      </label>
                      <input
                        type="password"
                        value={formData.openapi?.specHttpCredentials || ''}
                        onChange={(e) =>
                          setFormData((prev) => ({
                            ...prev,
                            openapi: { ...prev.openapi, specHttpCredentials: e.target.value, url: prev.openapi?.url || '' },
                          }))
                        }
                        className={FORM_CONTROL_CLASS}
                      />
                    </div>
                  </div>
                )}

                {formData.openapi?.specSecurityType === 'oauth2' && (
                  <div>
                    <label htmlFor="openapi-specOauth2Token" className="block text-[13px] font-medium text-[var(--hub-ink)] mb-1">
                      {t('server.openapi.oauth2Token')}
                    </label>
                    <input
                      type="password"
                      value={formData.openapi?.specOauth2Token || ''}
                      onChange={(e) =>
                        setFormData((prev) => ({
                          ...prev,
                          openapi: { ...prev.openapi, specOauth2Token: e.target.value, url: prev.openapi?.url || '' },
                        }))
                      }
                      className={FORM_CONTROL_CLASS}
                      placeholder="access-token"
                    />
                  </div>
                )}

                {/* Cookie Session Handling - hidden in desktop client:
                    upstream cookie persistence (#1047) is not implemented in the
                    Rust rmcp-openapi transport, so the toggle would be a no-op. */}

                <KeyValueListEditor
                  label={t('server.headers')}
                  addLabel={t('common.add', 'Add')}
                  items={headerVars}
                  onAdd={addHeaderVar}
                  onChange={handleHeaderVarChange}
                  onRemove={removeHeaderVar}
                  keyPlaceholder="Authorization"
                  valuePlaceholder="******"
                  getRemoveAriaLabel={(i) => t('server.removeHeaderVar', 'Remove header {{index}}', { index: i })}
                  onVisibilityChange={handleHeaderVisibilityChange}
                  hiddenValuePlaceholder={t('server.valueHidden', 'Saved — hidden')}
                />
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
                    className={FORM_CONTROL_CLASS}
                    placeholder={
                      serverType === 'streamable-http'
                        ? 'e.g.: http://localhost:3000/mcp'
                        : 'e.g.: http://localhost:3000/sse'
                    }
                    required={serverType === 'sse' || serverType === 'streamable-http'}
                  />
                </div>

                <KeyValueListEditor
                  label={t('server.headers')}
                  addLabel={t('common.add', 'Add')}
                  items={headerVars}
                  onAdd={addHeaderVar}
                  onChange={handleHeaderVarChange}
                  onRemove={removeHeaderVar}
                  keyPlaceholder="Authorization"
                  valuePlaceholder="******"
                  getRemoveAriaLabel={(i) => t('server.removeHeaderVar', 'Remove header {{index}}', { index: i })}
                />

                <KeyValueListEditor
                  label={t('server.envVars')}
                  addLabel={t('common.add', 'Add')}
                  items={envVars}
                  onAdd={addEnvVar}
                  onChange={handleEnvVarChange}
                  onRemove={removeEnvVar}
                  keyPlaceholder={t('server.key')}
                  valuePlaceholder={t('server.value')}
                  getRemoveAriaLabel={(i) => t('server.removeEnvVar', 'Remove environment variable {{index}}', { index: i })}
                  onVisibilityChange={handleEnvVisibilityChange}
                  hiddenValuePlaceholder={t('server.valueHidden', 'Saved — hidden')}
                />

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
                    className={FORM_CONTROL_CLASS}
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
                    className={FORM_CONTROL_CLASS}
                    placeholder="e.g.: -y time-mcp"
                  />
                </div>

                <KeyValueListEditor
                  label={t('server.envVars')}
                  addLabel={t('common.add', 'Add')}
                  items={envVars}
                  onAdd={addEnvVar}
                  onChange={handleEnvVarChange}
                  onRemove={removeEnvVar}
                  keyPlaceholder={t('server.key')}
                  valuePlaceholder={t('server.value')}
                  getRemoveAriaLabel={(i) => t('server.removeEnvVar', 'Remove environment variable {{index}}', { index: i })}
                  onVisibilityChange={handleEnvVisibilityChange}
                  hiddenValuePlaceholder={t('server.valueHidden', 'Saved — hidden')}
                />
              </>
            )}
          </div>
          </SectionCard>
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
                    className={FORM_CONTROL_CLASS}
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
                    className={FORM_CONTROL_CLASS}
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
                            className={FORM_CONTROL_CLASS}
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
                            className={FORM_CONTROL_CLASS}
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
                            className={FORM_CONTROL_CLASS}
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
                            className={FORM_CONTROL_CLASS}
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
                              className={FORM_CONTROL_CLASS}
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
                          className={FORM_CONTROL_CLASS}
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
                            className={FORM_CONTROL_CLASS}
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
