import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { emit } from '@tauri-apps/api/event';
import ChangePasswordForm from '@/components/ChangePasswordForm';
import { Switch } from '@/components/ui/ToggleGroup';
import { MultiSelect } from '@/components/ui/MultiSelect';
import { SimpleSelect } from '@/components/ui/SimpleSelect';
import RuntimeVersionManager from '@/components/RuntimeVersionManager';
import { useSettingsData } from '@/hooks/useSettingsData';
import { useRagData } from '@/hooks/useRagData';
import { searchGroups } from '@/services/groupService';
import { useToast } from '@/contexts/ToastContext';
import { PermissionChecker } from '@/components/PermissionChecker';
import { PERMISSIONS } from '@/constants/permissions';
import { isTauri } from '@/utils/tauriClient';
import { getSmartRoutingPath } from '@/utils/runtime';
import { buildMcpClientConfig, mcpConfigUsesTokenPlaceholder } from '@/utils/mcpConfig';
import { invoke } from '@tauri-apps/api/core';
import { Copy, Check, Download, Edit, Trash2, Code as CodeIcon, Zap, Database, Wrench, Sparkles, RefreshCw, Route as RouteIcon, Key, Lock, Cloud, SlidersHorizontal, ShieldCheck, Package, KeyRound, FileDown, X, FileText, Loader2 } from 'lucide-react';
import { EndpointCopy, copyText } from '@/components/ui/EndpointCopy';
import type { BearerKey, User } from '@/types';
import { useServerContext } from '@/contexts/ServerContext';
import { useGroupData } from '@/hooks/useGroupData';
import { useAuth } from '@/contexts/AuthContext';
import { useBranding } from '@/contexts/BrandingContext';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import ToolPolicyPanel from '@/components/ToolPolicyPanel';
import SmartRoutingIndexPanel from '@/components/SmartRoutingIndexPanel';
import ModelVectorSettings from '@/components/ModelVectorSettings';
import { reindexSmartRouting } from '@/services/smartRoutingService';
import ReindexDialog from '@/components/ReindexDialog';
import { apiDelete, apiGet, apiPost, apiPut } from '@/utils/fetchInterceptor';
import {
  filterBearerKeysByScopeFilter,
  getBearerKeyScopeFilterOptions,
  type BearerKeyScopeFilterValue,
} from '@/utils/bearerKeyScopeFilter';
import BearerKeyRow from '@/components/settings/BearerKeyRow';
import SystemSettingsSection from '@/components/settings/SystemSettingsSection';
import PasswordSection from '@/components/settings/PasswordSection';
import ExportConfigSection from '@/components/settings/ExportConfigSection';
import McpRouterSection from '@/components/settings/McpRouterSection';
import ToolResultCompressionSection from '@/components/settings/ToolResultCompressionSection';
import InstallConfigSection from '@/components/settings/InstallConfigSection';
import RouteConfigSection from '@/components/settings/RouteConfigSection';
import BearerKeysSection from '@/components/settings/BearerKeysSection';
import OAuthServerSection from '@/components/settings/OAuthServerSection';
import SmartRoutingSection from '@/components/settings/SmartRoutingSection';
import {
  searchSettingsSections,
  type SettingsSectionId,
} from '@/components/settings/settingsRegistry';
import OAuthClientsPager, { OAUTH_CLIENTS_PAGE_SIZE, type OAuthClientRow } from '@/components/settings/OAuthClientsPager';
import SrSlider from '@/components/settings/SrSlider';
import {
  getDefaultTokenLimitForUI,
  EMBEDDING_PROVIDER_PRESETS,
  getEmbeddingProviderPresetId,
  parseEmbeddingMaxTokensForUpdate,
  parseEmbeddingDimensionsForUpdate,
  parseOptionalSearchSettingForUpdate,
  parseBasePacingDelayForUpdate,
  isSimilarityThreshold,
  isFullSchemaTopN,
  type EmbeddingProviderPresetId,
} from '@/components/settings/embeddingPresets';

// Mirrors TOOL_DEFINITION_FIELDS / DEFAULT_TOOL_DEFINITION_FIELDS in
// origin src/constants/smartRoutingDefaults.ts (origin #1286; the desktop
// smart_routing backend consumes the same key).
import {
  TOOL_DEFINITION_FIELDS,
  DEFAULT_TOOL_DEFINITION_FIELDS,
  fieldTipKey,
} from '@/utils/toolDefinitionFields';



const SettingsPage: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const { allServers: servers } = useServerContext(); // Use allServers for settings (not paginated)
  const { groups } = useGroupData();
  const { auth, reloadAuth, exitGuestMode } = useAuth();
  const isAdmin = auth.user?.isAdmin === true;

  const [installConfig, setInstallConfig] = useState<{
    pythonIndexUrl: string;
    npmRegistry: string;
    baseUrl: string;
  }>({
    pythonIndexUrl: '',
    npmRegistry: '',
    baseUrl: 'http://localhost:23333',
  });



  const [tempMCPRouterConfig, setTempMCPRouterConfig] = useState<{
    apiKey: string;
    referer: string;
    title: string;
    baseUrl: string;
  }>({
    apiKey: '',
    referer: 'https://www.mcphub.app',
    title: 'MCPHub',
    baseUrl: 'https://api.mcprouter.to/v1',
  });




  const { dashboardName, setDashboardName } = useBranding();
  const [tempDashboardName, setTempDashboardName] = useState(dashboardName);
  const [savingDashboardName, setSavingDashboardName] = useState(false);
  useEffect(() => {
    setTempDashboardName(dashboardName);
  }, [dashboardName]);
  const saveDashboardName = async () => {
    setSavingDashboardName(true);
    try {
      const name = tempDashboardName.trim();
      const result = await apiPut('/system-config', { dashboardName: name });
      if (!result.success) throw new Error(result.message || result.error);
      setDashboardName(name);
      setTempDashboardName(name);
      showToast(t('settings.systemConfigUpdated'));
    } catch {
      showToast(t('settings.dashboardNameSaveFailed'), 'error');
    } finally {
      setSavingDashboardName(false);
    }
  };

  const [tempNameSeparator, setTempNameSeparator] = useState<string>('-');
  const [users, setUsers] = useState<User[]>([]);

  const {
    routingConfig,
    tempRoutingConfig,
    setTempRoutingConfig,
    installConfig: savedInstallConfig,
    smartRoutingConfig,
    toolResultCompressionConfig,
    mcpRouterConfig,
    oauthServerConfig,
    nameSeparator,
    enableSessionRebuild,
    allowedCidrs,
    updateAllowedCidrs,
    toolPolicies,
    updateToolPolicies,
    error: settingsError,
    fetchSettings,
    storeToolPayload,
    loading,
    bearerKeys,
    updateRoutingConfig,
    updateSystemConfig,
    updateInstallConfig,
    updateSmartRoutingConfig,
    updateSmartRoutingConfigBatch,
    updateToolResultCompressionConfig,
    updateToolResultCompressionConfigBatch,
    updateMCPRouterConfig,
    updateOAuthServerConfig,
    updateNameSeparator,
    updateSessionRebuild,
    updateStoreToolPayload,
    exportMCPSettings,
    createBearerKey,
    updateBearerKey,
    deleteBearerKey,
    refreshBearerKeys,
  } = useSettingsData();
  // Startup model-reload dialog state (Provider-level): suppress the local
  // Smart Routing reload dialog while it is open (no stacked modals).
  const { reindexConfirm: startupReindexConfirm } = useRagData();

  // Smart routing resolves env vars first, so a value typed here can be shadowed
  // without any visible change: the form shows the key you just pasted while the
  // runtime keeps calling the provider with a stale OPENAI_API_KEY from .env, and
  // the only symptom is a 401 far away in the logs (issue #642). The API reports
  // which fields are in that state, so say it next to the input.


  // Update local installConfig when savedInstallConfig changes.
  // Draft protection: saving npmRegistry must not wipe an un-saved
  // pythonIndexUrl draft (and vice versa) — track locally-touched keys and
  // keep the draft value for them while merging the rest of the saved
  // snapshot. Keys leave the touched set once their save resolves (saved
  // value now equals the draft, so the rebuild is a no-op).
  const installDraftKeysRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (savedInstallConfig) {
      const touched = installDraftKeysRef.current;
      if (touched.size === 0) {
        setInstallConfig(savedInstallConfig);
      } else {
        setInstallConfig((prev) => {
          const merged = { ...savedInstallConfig };
          for (const k of touched) {
            if (k in prev) {
              (merged as Record<string, unknown>)[k] =
                (prev as Record<string, unknown>)[k];
            }
          }
          return merged;
        });
      }
    }
  }, [savedInstallConfig]);


  // Update local tempMCPRouterConfig when mcpRouterConfig changes
  useEffect(() => {
    if (mcpRouterConfig) {
      setTempMCPRouterConfig({
        apiKey: mcpRouterConfig.apiKey || '',
        referer: mcpRouterConfig.referer || 'https://www.mcphub.app',
        title: mcpRouterConfig.title || 'MCPHub',
        baseUrl: mcpRouterConfig.baseUrl || 'https://api.mcprouter.to/v1',
      });
    }
  }, [mcpRouterConfig]);


  // Update local tempNameSeparator when nameSeparator changes
  useEffect(() => {
    setTempNameSeparator(nameSeparator);
  }, [nameSeparator]);

  // Refresh bearer keys when component mounts
  useEffect(() => {
    refreshBearerKeys();
  }, []);

  useEffect(() => {
    if (!isAdmin) return;
    apiGet<{ success: boolean; data?: User[] }>('/users').then((result) => {
      if (result.success && Array.isArray(result.data)) {
        setUsers(result.data);
      }
    });
  }, [isAdmin]);

  const bearerKeyScopeFilterOptions = useMemo(
    () => getBearerKeyScopeFilterOptions(t, bearerKeys, users),
    [t, bearerKeys, users],
  );

  const [sectionsVisible, setSectionsVisible] = useState({
    routingConfig: false,
    installConfig: false,
    smartRoutingConfig: false,
    toolResultCompressionConfig: false,
    oauthServerConfig: false,
    mcpRouterConfig: false,
    nameSeparator: false,
    password: false,
    exportConfig: false,
    bearerKeys: false,
    allowedCidrs: false,
  });

  // 设置内搜索（自有实现，采纳 origin #1521 想法）：按标题/关键词过滤分区，
  // 搜索时命中的分区强制展开，清空搜索恢复用户手动展开状态。
  const [settingsSearch, setSettingsSearch] = useState('');
  const searchHits = useMemo(
    () => searchSettingsSections(settingsSearch, (key, fallback) => t(key, { defaultValue: fallback ?? '' }) as string),
    [settingsSearch, t],
  );
  const searchActive = settingsSearch.trim().length > 0;
  const sectionShown = (id: SettingsSectionId) => !searchActive || searchHits.has(id);
  const sectionExpanded = (id: SettingsSectionId, manual: boolean) =>
    (searchActive && searchHits.has(id)) || manual;

  const toggleSection = (
    section:
      | 'routingConfig'
      | 'installConfig'
      | 'smartRoutingConfig'
      | 'toolResultCompressionConfig'
      | 'oauthServerConfig'
      | 'mcpRouterConfig'
      | 'nameSeparator'
      | 'password'
      | 'exportConfig'
      | 'bearerKeys'
      | 'allowedCidrs',
  ) => {
    setSectionsVisible((prev) => {
      const next = { ...prev, [section]: !prev[section] };
      return next;
    });
  };

  const handleRoutingConfigChange = async (
    key:
      | 'enableGlobalRoute'
      | 'enableGroupNameRoute'
      | 'enableBearerAuth'
      | 'bearerAuthKey'
      | 'bearerAuthHeaderName'
      | 'jsonBodyLimit'
      | 'skipAuth'
      | 'exposeHttp'
      | 'httpPort'
      | 'mcpStrictValidation',
    value: boolean | string | number,
  ) => {
    // exposeHttp and httpPort are top-level config, not inside routing
    if (key === 'exposeHttp' || key === 'httpPort') {
      await updateSystemConfig({ [key]: value });
      return;
    }
    // mcpStrictValidation lives in config.mcp.strictValidation (nested)
    if (key === 'mcpStrictValidation') {
      await updateSystemConfig({ mcpStrictValidation: value, mcp: { strictValidation: value } });
      return;
    }
    await updateRoutingConfig(key, value);

    // skipAuth toggle drives the auth mode for the whole app:
    //  - ON  → reload auth so the public-config check admits a guest session,
    //          effectively switching into guest mode live (no re-login needed).
    //  - OFF → the guest session is no longer valid; clear local auth state
    //          (skipAuth already persisted above by updateRoutingConfig) and
    //          drop to the login page so the user must authenticate (or
    //          re-enable guest) to continue.
    if (key === 'skipAuth') {
      if (value === true) {
        await reloadAuth();
      } else {
        await exitGuestMode({ skipServerUpdate: true });
        navigate('/login');
      }
    }
  };

  const handleTempRoutingConfigChange = (
    key: 'bearerAuthHeaderName' | 'jsonBodyLimit',
    value: string,
  ) => {
    setTempRoutingConfig((prev) => ({
      ...prev,
      [key]: value,
    }));
  };

  const handleInstallConfigChange = (
    key: 'pythonIndexUrl' | 'npmRegistry' | 'baseUrl',
    value: string,
  ) => {
    installDraftKeysRef.current.add(key);
    setInstallConfig({
      ...installConfig,
      [key]: value,
    });
  };

  const saveInstallConfig = async (key: 'pythonIndexUrl' | 'npmRegistry' | 'baseUrl') => {
    await updateInstallConfig(key, installConfig[key]);
    // Saved value now matches the draft — let future saved-snapshot rebuilds
    // own this key again.
    installDraftKeysRef.current.delete(key);
  };

  const handleMCPRouterConfigChange = (
    key: 'apiKey' | 'referer' | 'title' | 'baseUrl',
    value: string,
  ) => {
    setTempMCPRouterConfig({
      ...tempMCPRouterConfig,
      [key]: value,
    });
  };

  const saveMCPRouterConfig = async (key: 'apiKey' | 'referer' | 'title' | 'baseUrl') => {
    await updateMCPRouterConfig(key, tempMCPRouterConfig[key]);
  };

  const saveNameSeparator = async () => {
    await updateNameSeparator(tempNameSeparator);
  };

  const handlePasswordChangeSuccess = () => {
    setTimeout(() => {
      navigate('/');
    }, 2000);
  };

  const [copiedConfig, setCopiedConfig] = useState(false);
  const [mcpSettingsJson, setMcpSettingsJson] = useState<string>('');

  // New-key form state. Desktop has no user/key-type system (the legacy
  // `kind`/`owner` fields were UI-only - dropped by the backend), so every key
  // is effectively system-level and always gets the access-scope UI.
  // Prepare options for MultiSelect
  const availableServers = servers.map((server) => ({
    value: server.name,
    label: server.name,
  }));

  const availableGroups = groups.map((group) => ({
    value: group.name,
    label: group.name,
  }));

  // Backend paginated search backing the group MultiSelect dropdowns (SQL
  // LIKE + LIMIT/OFFSET; `availableGroups` above stays as the selected-label
  // fallback). Stable identity so MultiSelect's effect deps don't churn.
  const groupSearchFn = useCallback(
    async (searchKey: string, page: number, pageSize: number) => {
      const res = await searchGroups(searchKey, page, pageSize);
      return {
        items: res.items.map((g) => ({ value: g.name, label: g.name })),
        total: res.total,
      };
    },
    [],
  );

  const fetchMcpSettings = async () => {
    try {
      const result = await exportMCPSettings();
      console.log('Fetched MCP settings:', result);
      // Rust returns export_settings as a pretty-printed JSON string, so use it
      // as-is when it is already a string; otherwise stringify the object.
      const configJson =
        typeof result.data === 'string' ? result.data : JSON.stringify(result.data, null, 2);
      setMcpSettingsJson(configJson);
    } catch (error) {
      console.error('Error fetching MCP settings:', error);
      showToast(t('settings.exportError') || 'Failed to fetch settings', 'error');
    }
  };

  useEffect(() => {
    // Refetch on every open: mcpSettingsJson is a snapshot — after the first
    // fetch it would serve stale config for Copy/Download even after the user
    // changed settings.
    if (sectionsVisible.exportConfig) {
      fetchMcpSettings();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sectionsVisible.exportConfig]);

  const handleCopyConfig = async () => {
    if (!mcpSettingsJson) return;

    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(mcpSettingsJson);
        setCopiedConfig(true);
        showToast(t('common.copySuccess') || 'Copied to clipboard', 'success');
        setTimeout(() => setCopiedConfig(false), 2000);
      } else {
        // Fallback for HTTP or unsupported clipboard API
        const textArea = document.createElement('textarea');
        textArea.value = mcpSettingsJson;
        textArea.style.position = 'fixed';
        textArea.style.left = '-9999px';
        document.body.appendChild(textArea);
        textArea.focus();
        textArea.select();
        try {
          document.execCommand('copy');
          setCopiedConfig(true);
          showToast(t('common.copySuccess') || 'Copied to clipboard', 'success');
          setTimeout(() => setCopiedConfig(false), 2000);
        } catch (err) {
          showToast(t('common.copyFailed') || 'Copy failed', 'error');
          console.error('Copy to clipboard failed:', err);
        }
        document.body.removeChild(textArea);
      }
    } catch (error) {
      console.error('Error copying configuration:', error);
      showToast(t('common.copyFailed') || 'Copy failed', 'error');
    }
  };

  const handleDownloadConfig = async () => {
    if (!mcpSettingsJson) return;

    // The Tauri webview cannot perform programmatic blob-URL downloads the way
    // a browser can, so on desktop we hand the file to a native "Save As" dialog
    // implemented in Rust (save_settings_json). On web we fall back to a Blob.
    if (isTauri()) {
      try {
        await invoke<string>('save_settings_json', {
          content: mcpSettingsJson,
          fileName: 'mcp_settings.json',
        });
        showToast(t('settings.exportSuccess') || 'Settings exported successfully', 'success');
      } catch (e) {
        // The Rust command returns Err("cancelled") when the user dismisses the
        // save dialog — treat that as a silent no-op rather than an error.
        if (String(e) !== 'cancelled') {
          showToast(t('settings.exportError') || 'Failed to export settings', 'error');
          console.error('Error saving settings file:', e);
        }
      }
      return;
    }

    const blob = new Blob([mcpSettingsJson], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'mcp_settings.json';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast(t('settings.exportSuccess') || 'Settings exported successfully', 'success');
  };

  return (
    <div>
      <div className="mb-6">
        <h1 className="hub-h1">{t('pages.settings.title')}</h1>
        <p className="hub-sub">{t('settings.subtitle') || ''}</p>
        <input
          type="search"
          value={settingsSearch}
          onChange={(e) => setSettingsSearch(e.target.value)}
          placeholder={t('settings.searchPlaceholder', '搜索设置…') as string}
          className="mt-3 block w-full max-w-md py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
        />
      </div>

      {isAdmin && (
        <ToolPolicyPanel
          nameSeparator={nameSeparator}
          rules={toolPolicies}
          loading={loading}
          loadError={settingsError}
          onRetry={fetchSettings}
          onSave={updateToolPolicies}
          users={users}
          bearerKeys={bearerKeys}
          servers={servers}
          groups={groups}
        />
      )}

      {sectionShown('bearerKeys') && (
      <BearerKeysSection
        isAdmin={isAdmin}
        loading={loading}
        expanded={sectionExpanded('bearerKeys', sectionsVisible.bearerKeys)}
        onToggle={() => toggleSection('bearerKeys')}
        bearerKeys={bearerKeys}
        routingConfig={routingConfig}
        tempRoutingConfig={tempRoutingConfig}
        onRoutingConfigChange={handleRoutingConfigChange}
        onTempRoutingConfigChange={handleTempRoutingConfigChange}
        availableServers={availableServers}
        availableGroups={availableGroups}
        groupSearchFn={groupSearchFn}
        createBearerKey={createBearerKey}
        updateBearerKey={updateBearerKey}
        deleteBearerKey={deleteBearerKey}
        refreshBearerKeys={refreshBearerKeys}
        users={users}
      />
      )}



      {sectionShown('smartRoutingConfig') && (
      <SmartRoutingSection
        loading={loading}
        expanded={sectionExpanded('smartRoutingConfig', sectionsVisible.smartRoutingConfig)}
        onToggle={() => toggleSection('smartRoutingConfig')}
        smartRoutingConfig={smartRoutingConfig}
        updateSmartRoutingConfig={updateSmartRoutingConfig}
        updateSmartRoutingConfigBatch={updateSmartRoutingConfigBatch}
        httpPort={routingConfig?.httpPort}
        webBaseUrl={installConfig.baseUrl}
        routingConfig={routingConfig}
        bearerKeys={bearerKeys}
      />
      )}



      {sectionShown('toolResultCompressionConfig') && (
      <ToolResultCompressionSection
        expanded={sectionExpanded('toolResultCompressionConfig', sectionsVisible.toolResultCompressionConfig)}
        onToggle={() => toggleSection('toolResultCompressionConfig')}
        loading={loading}
        config={toolResultCompressionConfig}
        updateConfig={updateToolResultCompressionConfig}
        updateConfigBatch={updateToolResultCompressionConfigBatch}
      />
      )}


      {sectionShown('oauthServerConfig') && (
      <OAuthServerSection
        loading={loading}
        expanded={sectionExpanded('oauthServerConfig', sectionsVisible.oauthServerConfig)}
        onToggle={() => toggleSection('oauthServerConfig')}
        oauthServerConfig={oauthServerConfig}
        exposeHttp={routingConfig.exposeHttp}
        updateOAuthServerConfig={updateOAuthServerConfig}
        updateSystemConfig={updateSystemConfig}
      />
      )}



      {sectionShown('mcpRouterConfig') && (
      <McpRouterSection
        expanded={sectionExpanded('mcpRouterConfig', sectionsVisible.mcpRouterConfig)}
        onToggle={() => toggleSection('mcpRouterConfig')}
        loading={loading}
        updateMCPRouterConfig={updateMCPRouterConfig}
      />
      )}


      {sectionShown('nameSeparator') && (
      <SystemSettingsSection
        loading={loading}
        expanded={sectionExpanded('nameSeparator', sectionsVisible.nameSeparator)}
        onToggle={() => toggleSection('nameSeparator')}
        enableSessionRebuild={enableSessionRebuild}
        onUpdateSessionRebuild={updateSessionRebuild}
        storeToolPayload={storeToolPayload}
        onUpdateStoreToolPayload={updateStoreToolPayload}
        onUpdateNameSeparator={updateNameSeparator}
      />
      )}


      {/* 模型和向量（桌面端专属）：共享的本地 embedding 模型与向量库运行时
          管理入口（单实例，RAG / Smart Routing 共享）。Web 模式无本地运行时，
          不渲染。见 doc/smart_routing_port_plan_20260925.md §3.4。 */}
      {isTauri() && <ModelVectorSettings />}

      {sectionShown('routingConfig') && (
      <RouteConfigSection
        expanded={sectionExpanded('routingConfig', sectionsVisible.routingConfig)}
        onToggle={() => toggleSection('routingConfig')}
        loading={loading}
        routingConfig={routingConfig}
        tempRoutingConfig={tempRoutingConfig}
        onTempRoutingConfigChange={handleTempRoutingConfigChange}
        onRoutingConfigChange={handleRoutingConfigChange}
        allowedCidrs={allowedCidrs}
        updateAllowedCidrs={updateAllowedCidrs}
      />
      )}


      {sectionShown('installConfig') && (
      <InstallConfigSection
        expanded={sectionExpanded('installConfig', sectionsVisible.installConfig)}
        onToggle={() => toggleSection('installConfig')}
        loading={loading}
        installConfig={installConfig}
        onChange={handleInstallConfigChange}
        onSave={saveInstallConfig}
      />
      )}


      {sectionShown('password') && (
      <PasswordSection
        skipAuth={auth.skipAuth}
        expanded={sectionExpanded('password', sectionsVisible.password)}
        onToggle={() => toggleSection('password')}
      />
      )}


      {sectionShown('exportConfig') && (
      <ExportConfigSection
        expanded={sectionExpanded('exportConfig', sectionsVisible.exportConfig)}
        onToggle={() => toggleSection('exportConfig')}
        exportMCPSettings={exportMCPSettings}
      />
      )}


    </div>
  );
};

export default SettingsPage;
