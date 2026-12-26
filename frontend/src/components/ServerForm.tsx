import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  Plug,
  Shield,
  SlidersHorizontal,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useUserGroupOptions } from '@/hooks/useUserGroupOptions';
import { useServerContext } from '../contexts/ServerContext';
import { getServerTagOptions, normalizeTags } from '../utils/serverTags';
import { canInstallStdio, getServerConfigPermissionError } from '../utils/serverPermissions';
import type { Server, EnvVar, ServerFormData, User } from '@/types';
import { apiGet } from '../utils/fetchInterceptor';
import { invokeMapped } from '../utils/tauriClient';
import { buildServerPayload } from '../utils/serverFormPayload';
import { getInitialMetadataLinks } from '../utils/serverMetadataLinks';
import { isValidServerName } from '../utils/serverName';
import {
  deselectShareUsers,
  filterShareUsers,
  getSelectableShareUsers,
  selectShareUsers,
} from '../utils/shareUserSelection';
import {
  getAvailableServerFormTabs,
  getServerFormConfiguredTabs,
  validateServerForm,
  type ServerFormTab,
  type ServerType,
} from '../utils/serverFormUi';
import { ConnectionSection } from './server-form/ConnectionSection';
import { AuthSection } from './server-form/AuthSection';
import { AccessSection } from './server-form/AccessSection';
import { RuntimeSection } from './server-form/RuntimeSection';

interface ServerFormProps {
  onSubmit: (payload: any) => void | Promise<void>;
  onCancel: () => void;
  initialData?: Server | null;
  modalTitle: string;
  formError?: string | null;
  onClearFormError?: () => void;
  isSubmitting?: boolean;
  /**
   * Which flow this form drives. `initialData` pre-fills the form for the edit
   * flow *and* for create flows that start from an existing configuration
   * (marketplace/registry install, duplicate), so it cannot decide this on its
   * own: it defaults to 'edit' when `initialData` is set, matching the install
   * forms, and callers that create a server pass 'create' explicitly.
   */
  mode?: 'create' | 'edit';
  /**
   * Upstream #1547: server whose share candidates the visibility picker loads.
   * Unused on desktop (candidates come from the user list), kept for callers.
   */
  shareCandidatesFrom?: string | null;
}

const updateValueRow = (
  row: EnvVar,
  field: 'key' | 'value',
  value: string,
): EnvVar => {
  if (typeof value !== 'string' || row[field] === value) return row;
  if (field === 'key') return { ...row, key: value, retain: false };
  return { ...row, value, retain: false, missing: false };
};

const ServerForm = ({
  onSubmit,
  onCancel,
  initialData = null,
  modalTitle,
  formError = null,
  onClearFormError,
  isSubmitting: externalSubmitting = false,
  mode,
}: ServerFormProps) => {
  const { t } = useTranslation();
  const { auth } = useAuth();
  const { allServers } = useServerContext();
  // #1777：shareUserGroups 候选来自一等用户组（修活 AccessSection 显隐门控）
  const { options: userGroupOptions } = useUserGroupOptions();
  const titleId = useId();
  const formId = useId();
  const contentRef = useRef<HTMLDivElement>(null);

  const tagSuggestions = useMemo(
    () => getServerTagOptions(allServers).map((option) => option.tag),
    [allServers],
  );

  // Native `pattern`/`maxLength` on the name field are enforced on create and
  // on edit of an already-valid name. Editing a legacy (invalid) name without
  // changing it stays allowed, mirroring the backend create/rename-only rule.
  const enforceNamePattern = !initialData?.name || isValidServerName(initialData.name);

  const getInitialServerType = (): ServerType => {
    if (!initialData || !initialData.config) return 'stdio';

    if (initialData.config.type) {
      return initialData.config.type as ServerType;
    } else if (initialData.config.url) {
      return 'sse';
    } else {
      return 'stdio';
    }
  };

  const isEdit = mode ? mode === 'edit' : Boolean(initialData);
  const getInitialValues = (field: 'env' | 'headers'): EnvVar[] => {
    const config = initialData?.config;
    const visible = config?.visibleValues?.[field] ?? [];
    return [
      ...Object.entries(config?.[field] ?? {}).map(([key, value]) => ({
        key, value, visible: visible.includes(key), retain: isEdit,
      })),
      ...(config?.hiddenValues?.[field] ?? []).map((key) => ({
        key, value: '', retain: isEdit, hidden: isEdit, missing: !isEdit,
      })),
    ];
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
      authorizationParams: oauth?.authorizationParams,
      // Faithful pass-through: carry non-editable OAuth sub-fields through round-trip.
      ...(oauth?.dynamicRegistration && { dynamicRegistration: oauth.dynamicRegistration }),
      ...(oauth?.revocationEndpoint && { revocationEndpoint: oauth.revocationEndpoint }),
      ...(oauth?.redirectUri && { redirectUri: oauth.redirectUri }),
    };
  };

  const [serverType, setServerType] = useState<ServerType>(getInitialServerType());
  const [activeTab, setActiveTab] = useState<ServerFormTab>('connection');
  const [isDirty, setIsDirty] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [localSubmitting, setLocalSubmitting] = useState(false);

  const initialSpecSecurityType = initialData?.config?.openapi?.specSecurity?.type;
  const [formData, setFormData] = useState<ServerFormData>({
    name: (initialData && initialData.name) || '',
    description: (initialData && initialData.config && initialData.config.description) || '',
    tags: normalizeTags(initialData?.config?.tags),
    url: (initialData && initialData.config && initialData.config.url) || '',
    command: (initialData && initialData.config && initialData.config.command) || '',
    // The edit form submits the whole config, so a field that is not seeded
    // here is cleared on an unrelated save (#1495 review).
    ...getInitialMetadataLinks(initialData),
    arguments: '',
    args: (initialData && initialData.config && initialData.config.args) || [],
    type: getInitialServerType(),
    env: getInitialValues('env'),
    headers: [],
    passthroughHeaders: initialData?.config?.passthroughHeaders?.join(', ') || '',
    credentialTemplate: initialData?.config?.credentialTemplate || [],
    visibility: (initialData?.config?.visibility ?? 'private') as 'private' | 'group' | 'public',
    sharedWithUsers: initialData?.config?.sharedWithUsers || [],
    sharedWithUserGroups: initialData?.config?.sharedWithUserGroups || [],
    options: {
      maxBufferSize: initialData?.config?.options?.maxBufferSize,
      timeout:
        (initialData &&
          initialData.config &&
          initialData.config.options &&
          initialData.config.options.timeout) ||
        60000,
      resetTimeoutOnProgress: initialData?.config?.options?.resetTimeoutOnProgress ?? true,
      maxTotalTimeout:
        (initialData &&
          initialData.config &&
          initialData.config.options &&
          initialData.config.options.maxTotalTimeout) ||
        undefined,
    },
    oauth: getInitialOAuthConfig(initialData),
    keepAlive: {
      enabled: initialData?.config?.enableKeepAlive === true,
      interval: initialData?.config?.keepAliveInterval || 60000,
    },
    perSessionClient: initialData?.config?.perSessionClient === true,
    protocolNegotiation: initialData?.config?.protocolNegotiation,
    proxySkills: initialData?.config?.proxySkills,
    // Round-trip non-editable stored values so edits do not drop them.
    proxy: initialData?.config?.proxy,
    startOnDemand: initialData?.config?.startOnDemand === true,
    idleTimeoutMs: initialData?.config?.idleTimeoutMs ?? 300000,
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
            apiKeyName: initialData.config.openapi.security?.apiKey?.name || '',
            apiKeyIn: initialData.config.openapi.security?.apiKey?.in || 'header',
            apiKeyValue: initialData.config.openapi.security?.apiKey?.value || '',
            httpScheme: initialData.config.openapi.security?.http?.scheme || 'bearer',
            httpCredentials: initialData.config.openapi.security?.http?.credentials || '',
            oauth2TokenUrl: initialData.config.openapi.security?.oauth2?.tokenUrl || '',
            oauth2ClientId: initialData.config.openapi.security?.oauth2?.clientId || '',
            oauth2ClientSecret: initialData.config.openapi.security?.oauth2?.clientSecret || '',
            oauth2Token: initialData.config.openapi.security?.oauth2?.token || '',
            openIdConnectUrl: initialData.config.openapi.security?.openIdConnect?.url || '',
            openIdConnectToken: initialData.config.openapi.security?.openIdConnect?.token || '',
            specSecurityType:
              initialSpecSecurityType === 'openIdConnect' ? undefined : initialSpecSecurityType,
            specApiKeyName: initialData.config.openapi.specSecurity?.apiKey?.name || '',
            specApiKeyIn: initialData.config.openapi.specSecurity?.apiKey?.in || 'header',
            specApiKeyValue: initialData.config.openapi.specSecurity?.apiKey?.value || '',
            specHttpScheme:
              initialData.config.openapi.specSecurity?.http?.scheme === 'bearer'
                ? 'bearer'
                : 'basic',
            specHttpCredentials: initialData.config.openapi.specSecurity?.http?.credentials || '',
            specOauth2Token: initialData.config.openapi.specSecurity?.oauth2?.token || '',
            passthroughHeaders: initialData.config.openapi.passthroughHeaders
              ? initialData.config.openapi.passthroughHeaders.join(', ')
              : '',
          }
        : {
            inputMode: 'url',
            url: '',
            schema: '',
            version: '3.1.0',
            securityType: 'none',
            specHttpScheme: 'basic',
            passthroughHeaders: '',
          },
    graphql: initialData?.config?.graphql
      ? {
          endpoint: initialData.config.url || '',
          schemaInputMode: initialData.config.graphql.schemaPath ? 'path' : 'inline',
          schema: initialData.config.graphql.schema || '',
          schemaPath: initialData.config.graphql.schemaPath || '',
          root: initialData.config.graphql.root || '',
          operations: (initialData.config.graphql.operations ?? []).map((operation) => ({
            inputMode: (operation.path ? 'path' : 'inline') as 'inline' | 'path',
            document: operation.document || '',
            path: operation.path || '',
            description: operation.description || '',
          })),
          securityType: initialData.config.graphql.security?.type || 'none',
          apiKeyName: initialData.config.graphql.security?.apiKey?.name || '',
          apiKeyIn: initialData.config.graphql.security?.apiKey?.in || 'header',
          apiKeyValue: initialData.config.graphql.security?.apiKey?.value || '',
          httpScheme: initialData.config.graphql.security?.http?.scheme || 'bearer',
          httpCredentials: initialData.config.graphql.security?.http?.credentials || '',
          oauth2TokenUrl: initialData.config.graphql.security?.oauth2?.tokenUrl || '',
          oauth2ClientId: initialData.config.graphql.security?.oauth2?.clientId || '',
          oauth2ClientSecret: initialData.config.graphql.security?.oauth2?.clientSecret || '',
          oauth2Token: initialData.config.graphql.security?.oauth2?.token || '',
          openIdConnectUrl: initialData.config.graphql.security?.openIdConnect?.url || '',
          openIdConnectToken: initialData.config.graphql.security?.openIdConnect?.token || '',
          passthroughHeaders: initialData.config.graphql.passthroughHeaders
            ? initialData.config.graphql.passthroughHeaders.join(', ')
            : '',
        }
      : { endpoint: '', schemaInputMode: 'inline', operations: [] },
    route: initialData?.config?.route
      ? {
          primary: initialData.config.route.primary || '',
          requireIdentical: initialData.config.route.requireIdentical !== false,
          defaultRoute: initialData.config.route.defaultRoute || '',
          members: Object.entries(initialData.config.route.members ?? {}).map(
            ([synonym, serverName]) => ({ synonym, serverName }),
          ),
        }
      : {
          primary: '',
          requireIdentical: true,
          defaultRoute: '',
          members: [{ synonym: '', serverName: '' }],
        },
  });

  // Desktop adaptation: share candidates come from the user list (no
  // per-server share-candidates endpoint). Admins and the current user are
  // excluded; the desktop has no user-group entities, so the group picker
  // stays hidden unless the stored config already carries group shares.
  const [shareCandidates, setShareCandidates] = useState<string[]>([]);
  const [shareCandidatesLoading, setShareCandidatesLoading] = useState(false);
  const [shareCandidatesError, setShareCandidatesError] = useState(false);
  const [shareUserSearch, setShareUserSearch] = useState('');

  useEffect(() => {
    if (formData.visibility !== 'group') {
      return;
    }

    let cancelled = false;
    setShareCandidatesLoading(true);
    setShareCandidatesError(false);

    void apiGet<{ success: boolean; data?: User[] }>('/users')
      .then((response) => {
        if (cancelled) return;

        if (response.success && Array.isArray(response.data)) {
          const currentUsername = auth.user?.username;
          setShareCandidates(
            response.data
              .filter((user) => !user.isAdmin && user.username !== currentUsername)
              .map((user) => user.username),
          );
        } else {
          setShareCandidatesError(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setShareCandidatesError(true);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setShareCandidatesLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formData.visibility]);

  const selectableShareUsers = getSelectableShareUsers(
    formData.sharedWithUsers || [],
    shareCandidates,
  );
  const filteredShareUsers = filterShareUsers(selectableShareUsers, shareUserSearch);
  const selectedShareUsers = new Set(formData.sharedWithUsers || []);
  const allFilteredShareUsersSelected =
    filteredShareUsers.length > 0 &&
    filteredShareUsers.every((username) => selectedShareUsers.has(username));
  const noFilteredShareUsersSelected =
    filteredShareUsers.length === 0 ||
    filteredShareUsers.every((username) => !selectedShareUsers.has(username));

  const toggleSharedUser = (username: string) => {
    setFormData((previous) => {
      const selected = new Set(previous.sharedWithUsers || []);
      if (selected.has(username)) {
        selected.delete(username);
      } else {
        selected.add(username);
      }
      return { ...previous, sharedWithUsers: Array.from(selected) };
    });
  };

  const selectFilteredShareUsers = () => {
    setFormData((previous) => ({
      ...previous,
      sharedWithUsers: selectShareUsers(previous.sharedWithUsers || [], filteredShareUsers),
    }));
  };

  const deselectFilteredShareUsers = () => {
    setFormData((previous) => ({
      ...previous,
      sharedWithUsers: deselectShareUsers(previous.sharedWithUsers || [], filteredShareUsers),
    }));
  };

  const [envVars, setEnvVars] = useState<EnvVar[]>(() => getInitialValues('env'));
  const [headerVars, setHeaderVars] = useState<EnvVar[]>(() => getInitialValues('headers'));

  const [error, setError] = useState<string | null>(null);
  const isSubmitting = externalSubmitting || localSubmitting;
  const isAdmin = auth.user?.isAdmin === true;
  const canUseStdio = canInstallStdio(auth.user as User | null);

  const availableTabs = useMemo(() => getAvailableServerFormTabs(serverType), [serverType]);
  const configuredTabs = useMemo(
    () => getServerFormConfiguredTabs({ formData, serverType }),
    [formData, serverType],
  );

  // Ensure activeTab remains valid when switching to OpenAPI (which has no runtime tab).
  useEffect(() => {
    if (!availableTabs.includes(activeTab)) {
      setActiveTab('connection');
    }
  }, [availableTabs, activeTab]);

  const handleRequestClose = useCallback(() => {
    if (isSubmitting) return;
    if (isDirty && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    onCancel();
  }, [isSubmitting, isDirty, confirmDiscard, onCancel]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        // 放弃确认弹窗打开时跳过：ConfirmDialog 自己的 Esc 处理会关掉它；
        // 这里再触发会因 confirmDiscard 状态未更新而重开弹窗（闪烁），
        // 第二次 Esc 更会绕过确认直接丢弃全部编辑。
        if (confirmDiscard) return;
        event.stopPropagation();
        handleRequestClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleRequestClose, confirmDiscard]);

  const handleFieldMutated = useCallback(() => {
    setIsDirty(true);
    setConfirmDiscard(false);
    setError(null);
    onClearFormError?.();
  }, [onClearFormError]);

  const handleTabChange = (tab: ServerFormTab) => {
    setActiveTab(tab);
    if (contentRef.current) {
      contentRef.current.scrollTop = 0;
    }
  };

  const updateServerType = (type: ServerType) => {
    setServerType(type);
    setFormData((prev) => ({
      ...prev,
      type,
      // 凭据槽位 target 必须属于新传输的合法集合（stdio: env|args，HTTP 系:
      // headers|url）。不归一化时下拉框按传输强转显示、保存却带走旧 target，
      // 连接时注入错位。按位置映射（env↔headers、args↔url）保证来回切换可逆。
      credentialTemplate: prev.credentialTemplate?.map((slot) => {
        if (type === 'stdio') {
          if (slot.target === 'headers') return { ...slot, target: 'env' as const };
          if (slot.target === 'url') return { ...slot, target: 'args' as const, allowed: undefined };
          return slot;
        }
        if (slot.target === 'env') return { ...slot, target: 'headers' as const };
        if (slot.target === 'args') {
          return { ...slot, target: 'url' as const, allowed: slot.allowed ?? [] };
        }
        return slot;
      }),
    }));
  };

  const handleEnvVarChange = (
    index: number, field: 'key' | 'value', value: string,
  ) => {
    handleFieldMutated();
    setEnvVars((prev) =>
      prev.map((item, i) => (i === index ? updateValueRow(item, field, value) : item)),
    );
  };

  const addEnvVar = () => {
    handleFieldMutated();
    setEnvVars((prev) => [...prev, { key: '', value: '', visible: false }]);
  };

  // 凭据槽位标签点击：追加一行，key=字段名、value={{cred.X}} 占位符
  const addEnvVarWithKey = (key: string, value: string) => {
    handleFieldMutated();
    setEnvVars((prev) => [...prev, { key, value, visible: false }]);
  };

  const removeEnvVar = (index: number) => {
    handleFieldMutated();
    setEnvVars((prev) => prev.filter((_, i) => i !== index));
  };

  const handleHeaderVarChange = (
    index: number, field: 'key' | 'value', value: string,
  ) => {
    handleFieldMutated();
    setHeaderVars((prev) =>
      prev.map((item, i) => (i === index ? updateValueRow(item, field, value) : item)),
    );
  };

  const addHeaderVar = () => {
    handleFieldMutated();
    setHeaderVars((prev) => [...prev, { key: '', value: '', visible: false }]);
  };

  // 凭据槽位标签点击：追加一行，key=字段名、value={{cred.X}} 占位符
  const addHeaderVarWithKey = (key: string, value: string) => {
    handleFieldMutated();
    setHeaderVars((prev) => [...prev, { key, value, visible: false }]);
  };

  const removeHeaderVar = (index: number) => {
    handleFieldMutated();
    setHeaderVars((prev) => prev.filter((_, i) => i !== index));
  };

  // 小眼睛：按需向後端揭示一个隐藏的存量值（owner/admin 门控在命令内）。
  const revealValue = async (
    setter: React.Dispatch<React.SetStateAction<EnvVar[]>>,
    field: 'env' | 'headers',
    index: number,
  ) => {
    const row = (field === 'env' ? envVars : headerVars)[index];
    if (!row?.key.trim() || !initialData?.name) return;
    try {
      const value = await invokeMapped<string>('reveal_server_value', {
        serverName: initialData.name,
        field,
        key: row.key,
      });
      setter((prev) =>
        prev.map((item, i) =>
          i === index ? { ...item, value, retain: false, missing: false } : item,
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRevealEnvVar = (index: number) => void revealValue(setEnvVars, 'env', index);
  const handleRevealHeaderVar = (index: number) => void revealValue(setHeaderVars, 'headers', index);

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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    setError(null);
    setConfirmDiscard(false);

    // Normalize numeric defaults before validation & payload assembly.
    const normalizedFormData: ServerFormData = {
      ...formData,
      options: {
        ...formData.options,
        timeout:
          formData.options?.timeout === undefined || Number.isNaN(formData.options.timeout)
            ? 60000
            : formData.options.timeout,
      },
      keepAlive: {
        ...formData.keepAlive,
        interval:
          formData.keepAlive?.interval === undefined || Number.isNaN(formData.keepAlive.interval)
            ? 60000
            : formData.keepAlive.interval,
      },
      idleTimeoutMs:
        formData.idleTimeoutMs === undefined || Number.isNaN(formData.idleTimeoutMs)
          ? 300000
          : formData.idleTimeoutMs,
    };

    const validationIssue = validateServerForm({
      formData: normalizedFormData,
      serverType,
      initialServerName: initialData?.name,
      initialConfig: initialData?.config,
    });

    if (validationIssue) {
      setActiveTab(validationIssue.tab);
      setError(t(validationIssue.messageKey));
      if (validationIssue.focusId) {
        window.requestAnimationFrame(() => {
          const target = document.getElementById(validationIssue.focusId!);
          target?.focus();
          target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
      }
      return;
    }

    try {
      const payload = buildServerPayload({
        formData: normalizedFormData,
        serverType,
        envVars,
        headerVars,
        originalKeys: isEdit
          ? {
              env: getInitialValues('env').map(({ key }) => key),
              headers: getInitialValues('headers').map(({ key }) => key),
            }
          : undefined,
      });

      if (isEdit) {
        payload.config.expectedVisibleValues = initialData?.config?.visibleValues ?? {};
        // 值可见性（桌面语义）：回显所有值；仅「未重填的存量隐藏键」保持
        // 隐藏。visibleValues = 存量可见键 ∪ 本轮提供了明文值的键（用户
        // 重填的值保存后明文回显），未触碰的隐藏键不进列表 → 出口继续
        // 脱敏，小眼睛按需揭示。
        const initialVisible = initialData?.config?.visibleValues;
        // 桌面语义（server_value_visibility.rs）：visibleValues 未设置 =
        // 全部键明文可见。此时表单里展示的存量键都是可见键，合并基线必须
        // 取「当前 config[field] 键全集」——否则未触碰的键被误判为隐藏，
        // 保存后出口脱敏、再下一次保存被静默删除。仅当显式列表存在时才以
        // 列表为基线（Some 但该域缺列表 = 该域全隐藏，与 Rust 一致）。
        const baseline = (field: 'env' | 'headers'): string[] => {
          if (initialVisible === undefined) {
            return Object.keys(initialData?.config?.[field] ?? {});
          }
          return initialVisible[field] ?? [];
        };
        const mergedVisible: Record<'env' | 'headers', string[] | undefined> = {
          env: baseline('env'),
          headers: baseline('headers'),
        };
        for (const [field, rows] of [
          ['env', envVars],
          ['headers', headerVars],
        ] as const) {
          if (payload.config[field] === undefined) continue;
          const provided = rows
            .filter((row) => row.key.trim() && !row.retain)
            .map((row) => row.key.trim());
          const list = new Set(mergedVisible[field] ?? []);
          for (const key of provided) list.add(key);
          mergedVisible[field] = list.size ? [...list] : mergedVisible[field];
        }
        if (mergedVisible.env?.length || mergedVisible.headers?.length) {
          payload.config.visibleValues = {
            env: mergedVisible.env?.length ? mergedVisible.env : undefined,
            headers: mergedVisible.headers?.length ? mergedVisible.headers : undefined,
          };
        } else if (payload.config.visibleValues === undefined) {
          payload.config.visibleValues = initialData?.config?.visibleValues;
        }
      }
      const permissionError = getServerConfigPermissionError(payload.config, isAdmin);
      if (permissionError) {
        setError(t(permissionError));
        return;
      }

      setLocalSubmitting(true);
      await Promise.resolve(onSubmit(payload));
    } catch (err) {
      setError(`Error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLocalSubmitting(false);
    }
  };

  const allNavItems: Array<{
    id: ServerFormTab;
    label: string;
    icon: typeof Plug;
    configured: boolean;
  }> = [
    {
      id: 'connection',
      label: t('server.tabConnection', 'Basic & Connection'),
      icon: Plug,
      configured: configuredTabs.connection,
    },
    {
      id: 'auth',
      label: t('server.tabAuth', 'Auth & Security'),
      icon: Shield,
      configured: configuredTabs.auth,
    },
    {
      id: 'access',
      label: t('server.tabAccess', 'Access & Credentials'),
      icon: Users,
      configured: configuredTabs.access,
    },
    {
      id: 'runtime',
      label: t('server.tabRuntime', 'Runtime & Advanced'),
      icon: SlidersHorizontal,
      configured: configuredTabs.runtime,
    },
  ];
  const navItems = allNavItems.filter((item) => availableTabs.includes(item.id));

  const transportBadgeLabel =
    serverType === 'stdio'
      ? t('server.typeStdio')
      : serverType === 'streamable-http'
        ? t('server.typeStreamableHttp')
        : serverType === 'sse'
          ? t('server.typeSse')
          : serverType === 'graphql'
            ? t('server.typeGraphql')
            : serverType === 'route'
              ? t('server.typeRoute', 'Route')
              : t('server.typeOpenapi');

  const activeError = error || formError;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="hub-server-modal"
    >
      {/* Fixed Header */}
      <div
        className="flex items-center justify-between gap-3 px-5 py-3.5 flex-shrink-0"
        style={{
          borderBottom: '1px solid var(--hub-line)',
          background: 'var(--hub-surface)',
        }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <h2 id={titleId} className="text-[15px] font-semibold text-[var(--hub-ink)] truncate">
            {modalTitle}
          </h2>
          <span className="hub-tag flex-shrink-0">{transportBadgeLabel}</span>
        </div>
        <button
          type="button"
          onClick={handleRequestClose}
          disabled={isSubmitting}
          className="hub-icon-btn sm flex-shrink-0"
          aria-label={t('app.closeButton', 'Close')}
        >
          <X size={15} />
        </button>
      </div>

      {/* Middle: Left Navigation Rail + Independent Scrollable Content Pane */}
      <form
        id={formId}
        noValidate
        onSubmit={handleSubmit}
        className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden"
      >
        <nav
          role="tablist"
          aria-label={modalTitle}
          className="hub-server-nav flex md:flex-col gap-1 p-2.5 md:p-3 border-b md:border-b-0 md:border-r md:w-[216px] flex-shrink-0 overflow-x-auto md:overflow-y-auto"
        >
          {navItems.map(({ id, label, icon: Icon, configured }) => {
            const selected = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`${formId}-panel-${id}`}
                id={`${formId}-tab-${id}`}
                onClick={() => handleTabChange(id)}
                className="hub-server-nav-item"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <Icon size={14} className="flex-shrink-0 opacity-80" />
                  <span className="truncate">{label}</span>
                </span>
                {configured && (
                  <span
                    className="hub-server-nav-dot"
                    title={t('server.configured', 'Configured')}
                    aria-label={t('server.configured', 'Configured')}
                  />
                )}
              </button>
            );
          })}
        </nav>

        <div
          ref={contentRef}
          role="tabpanel"
          id={`${formId}-panel-${activeTab}`}
          aria-labelledby={`${formId}-tab-${activeTab}`}
          className="flex-1 min-w-0 overflow-y-auto p-4 md:p-5"
          style={{ background: 'var(--hub-bg)' }}
        >
          {activeTab === 'connection' && (
            <ConnectionSection
              formData={formData}
              setFormData={setFormData}
              serverType={serverType}
              onServerTypeChange={updateServerType}
              canInstallStdio={canUseStdio}
              isAdmin={isAdmin}
              isEdit={isEdit}
              initialServerName={initialData?.name}
              enforceNamePattern={enforceNamePattern}
              tagSuggestions={tagSuggestions}
              envVars={envVars}
              onAddEnvVarWithKey={addEnvVarWithKey}
              onAddEnvVar={addEnvVar}
              onEnvVarChange={handleEnvVarChange}
              onRevealEnvVar={handleRevealEnvVar}
              onRemoveEnvVar={removeEnvVar}
              headerVars={headerVars}
              onAddHeaderVarWithKey={addHeaderVarWithKey}
              onAddHeaderVar={addHeaderVar}
              onHeaderVarChange={handleHeaderVarChange}
              onRevealHeaderVar={handleRevealHeaderVar}
              onRemoveHeaderVar={removeHeaderVar}
              onFieldMutated={handleFieldMutated}
            />
          )}

          {activeTab === 'auth' && (
            <AuthSection
              formData={formData}
              setFormData={setFormData}
              serverType={serverType}
              isAdmin={isAdmin}
              onOAuthChange={handleOAuthChange}
              onFieldMutated={handleFieldMutated}
            />
          )}

          {activeTab === 'access' && (
            <AccessSection
              formData={formData}
              setFormData={setFormData}
              serverType={serverType}
              isEdit={isEdit}
              shareUserGroups={userGroupOptions}
              shareCandidatesLoading={shareCandidatesLoading}
              shareCandidatesError={shareCandidatesError}
              selectableShareUsers={selectableShareUsers}
              filteredShareUsers={filteredShareUsers}
              selectedShareUsers={selectedShareUsers}
              shareUserSearch={shareUserSearch}
              setShareUserSearch={setShareUserSearch}
              allFilteredShareUsersSelected={allFilteredShareUsersSelected}
              noFilteredShareUsersSelected={noFilteredShareUsersSelected}
              onToggleSharedUser={toggleSharedUser}
              onSelectFilteredShareUsers={selectFilteredShareUsers}
              onDeselectFilteredShareUsers={deselectFilteredShareUsers}
              onFieldMutated={handleFieldMutated}
            />
          )}

          {activeTab === 'runtime' &&
            serverType !== 'openapi' &&
            serverType !== 'graphql' &&
            serverType !== 'route' && (
            <RuntimeSection
              formData={formData}
              setFormData={setFormData}
              serverType={serverType}
              onOptionsChange={handleOptionsChange}
              onFieldMutated={handleFieldMutated}
            />
          )}
        </div>
      </form>

      {/* Persistent Error Banner above Footer (always visible regardless of scroll) */}
      {activeError && (
        <div
          role="alert"
          className="error-box mx-5 my-2.5 px-3 py-2 flex items-center gap-2 text-xs flex-shrink-0"
        >
          <AlertCircle size={14} className="flex-shrink-0" />
          <span className="flex-1 min-w-0 break-words">{activeError}</span>
        </div>
      )}

      {/* Fixed Footer */}
      <div
        className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 flex-shrink-0"
        style={{
          borderTop: '1px solid var(--hub-line)',
          background: 'var(--hub-surface)',
        }}
      >
        <div className="min-w-0 flex-1">
          {confirmDiscard && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-amber-700 dark:text-amber-300">
              <span>
                {t(
                  'server.unsavedChangesConfirm',
                  'You have unsaved changes. Discard them and close?',
                )}
              </span>
              <button
                type="button"
                onClick={() => setConfirmDiscard(false)}
                className="hub-btn sm"
              >
                {t('server.cancel')}
              </button>
              <button type="button" onClick={onCancel} className="hub-btn sm danger">
                {t('app.closeButton', 'Close')}
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 flex-shrink-0">
          <button
            type="button"
            onClick={handleRequestClose}
            disabled={isSubmitting}
            className="hub-btn"
          >
            {t('server.cancel')}
          </button>
          <button
            type="submit"
            form={formId}
            disabled={isSubmitting}
            className={`hub-btn primary ${isSubmitting ? 'is-loading' : ''}`}
          >
            {isSubmitting
              ? isEdit
                ? t('server.saving', 'Saving…')
                : t('server.adding', 'Adding…')
              : isEdit
                ? t('server.save')
                : t('server.add')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default ServerForm;
