import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Search, ChevronRight } from 'lucide-react';



import { useSettingsData } from '@/hooks/useSettingsData';
import { useRagData } from '@/hooks/useRagData';
import { searchGroups } from '@/services/groupService';
import { useToast } from '@/contexts/ToastContext';


import { isTauri } from '@/utils/tauriClient';





import type { BearerKey, User } from '@/types';
import { useServerContext } from '@/contexts/ServerContext';
import { useGroupData } from '@/hooks/useGroupData';
import { useAuth } from '@/contexts/AuthContext';
import { usePermissionPoint } from '@/utils/domainAccess';
import { usePermissionCheck } from '@/components/PermissionChecker';
import PERMISSIONS from '@/constants/permissions';
import ToolPolicyPanel from '@/components/ToolPolicyPanel';
import {
  LocalModelSettingsSection,
  VectorModelSection,
  DecisionModelSection,
} from '@/components/ModelVectorSettings';

import { apiGet } from '@/utils/fetchInterceptor';

import SystemSettingsSection from '@/components/settings/SystemSettingsSection';
import PasswordSection from '@/components/settings/PasswordSection';
import AppearanceSection from '@/components/settings/AppearanceSection';
import CredentialsSection from '@/components/settings/CredentialsSection';
import ExportConfigSection from '@/components/settings/ExportConfigSection';
import McpRouterSection from '@/components/settings/McpRouterSection';
import ToolResultCompressionSection from '@/components/settings/ToolResultCompressionSection';
import InstallConfigSection from '@/components/settings/InstallConfigSection';
import RouteConfigSection from '@/components/settings/RouteConfigSection';
import BearerKeysSection from '@/components/settings/BearerKeysSection';
import OAuthServerSection from '@/components/settings/OAuthServerSection';
import SmartRoutingSection from '@/components/settings/SmartRoutingSection';
import DataCleanupSection from '@/components/settings/DataCleanupSection';
import { searchSettingsSections, SETTINGS_GROUPS, WEB_ONLY_SECTIONS, DESKTOP_ONLY_SECTIONS, type SettingsSectionId } from '@/components/settings/settingsRegistry';
import { SearchHighlightContext } from '@/components/settings/SearchHighlight';


// Mirrors TOOL_DEFINITION_FIELDS / DEFAULT_TOOL_DEFINITION_FIELDS in
// origin src/constants/smartRoutingDefaults.ts (origin #1286; the desktop
// smart_routing backend consumes the same key).
import { TOOL_DEFINITION_FIELDS, DEFAULT_TOOL_DEFINITION_FIELDS } from '@/utils/toolDefinitionFields';



const SettingsPage: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const { allServers: servers } = useServerContext(); // Use allServers for settings (not paginated)
  const { groups } = useGroupData({ refreshOnMount: true });
  const { auth, reloadAuth, exitGuestMode } = useAuth();
  // 多用户体系：设置分区按权限点勾选显隐（admin/免登录恒可见）。
  // Hooks called UNCONDITIONALLY (auth.user flips null → value on load).
  const showSecRouting = usePermissionPoint('settings.routing');
  const showSecBearerKeys = usePermissionPoint('settings.bearerKeys');
  const showSecSmartRouting = usePermissionPoint('settings.smartRouting');
  const showSecToolPolicies = usePermissionPoint('settings.toolPolicies');
  const showSecToolCompression = usePermissionPoint('settings.toolCompression');
  const showSecOauth = usePermissionPoint('settings.oauth');
  const showSecMcpRouter = usePermissionPoint('settings.mcpRouter');
  const showSecNameSeparator = usePermissionPoint('settings.nameSeparator');
  const showSecModels = usePermissionPoint('settings.models');
  const showSecInstall = usePermissionPoint('settings.install');
  const showSecExport = usePermissionPoint('settings.export');
  const showSecDataCleanup = usePermissionPoint('settings.dataCleanup');
  const isAdmin = auth.user?.isAdmin === true;
  // 分区级权限预检（与各分区组件内 PermissionChecker 同源），供搜索可见性判定
  const canSmartRouting = usePermissionCheck(PERMISSIONS.SETTINGS_SMART_ROUTING);
  const canRouteConfig = usePermissionCheck(PERMISSIONS.SETTINGS_ROUTE_CONFIG);
  const canInstallConfig = usePermissionCheck(PERMISSIONS.SETTINGS_INSTALL_CONFIG);
  const canSystemConfig = usePermissionCheck(PERMISSIONS.SETTINGS_SYSTEM_CONFIG);
  const canOAuthServer = usePermissionCheck(PERMISSIONS.SETTINGS_OAUTH_SERVER);
  const canExportConfig = usePermissionCheck(PERMISSIONS.SETTINGS_EXPORT_CONFIG);
  const sectionPermission: Partial<Record<SettingsSectionId, boolean>> = {
    smartRoutingConfig: canSmartRouting,
    toolResultCompressionConfig: canSmartRouting,
    routingConfig: canRouteConfig,
    installConfig: canInstallConfig,
    mcpRouterConfig: canInstallConfig,
    nameSeparator: canSystemConfig,
    oauthServerConfig: canOAuthServer,
    exportConfig: canExportConfig,
  };

  const [installConfig, setInstallConfig] = useState<{
    pythonIndexUrl: string;
    npmRegistry: string;
    baseUrl: string;
  }>({
    pythonIndexUrl: '',
    npmRegistry: '',
    baseUrl: 'http://localhost:23333',
  });







  const [users, setUsers] = useState<User[]>([]);
  useEffect(() => {
    if (!isAdmin) return;
    apiGet<{ success: boolean; data?: User[] }>('/users')
      .then((result) => {
        if (result.success && Array.isArray(result.data)) {
          setUsers(result.data);
        }
      })
      .catch(() => {
        // 用户列表拉取失败不阻塞设置页（仅影响策略用户名补全/筛选排序）
      });
  }, [isAdmin]);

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
            /* v8 ignore next 1 — touched 键只能来自 handleInstallConfigChange，
             * 该处 setInstallConfig 以展开 prev 的方式写入，prev 恒包含 touched 键，
             * `k in prev` 恒真（防御式判空）。 */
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
    toolPolicies: false,
    dataCleanup: false,
    appearance: false,
    localModelSettings: false,
    vectorModel: false,
    decisionModel: false,
  });
  // 搜索态下被用户手动折叠的命中分区（覆盖强制展开；查询变化时重置）
  const [searchCollapsed, setSearchCollapsed] = useState<Set<SettingsSectionId>>(
    () => new Set(),
  );

  // 设置内搜索（自有实现，采纳 origin #1521 想法）：按标题/关键词过滤分区，
  // 搜索时命中的分区强制展开，清空搜索恢复用户手动展开状态。
  const [settingsSearch, setSettingsSearch] = useState('');
  useEffect(() => {
    setSearchCollapsed(new Set());
  }, [settingsSearch]);
  const searchHits = useMemo(
    /* v8 ignore next 1 — searchSettingsSections 恒以 section.fallbackTitle（字符串）调用
     * translate，`fallback` 不会为空值，`?? ''` 右分支不可达（防御式判空）。 */
    () => searchSettingsSections(settingsSearch, (key, fallback) => t(key, { defaultValue: fallback ?? '' }) as string),
    [settingsSearch, t],
  );
  const searchActive = settingsSearch.trim().length > 0;
  // 搜索词高亮：与 searchSettingsSections 相同的 token 归一化
  const searchTokens = useMemo(
    () => settingsSearch.trim().toLowerCase().split(/\s+/).filter(Boolean),
    [settingsSearch],
  );
  const sectionShown = (id: SettingsSectionId) =>
    !searchActive ||
    (searchHits.has(id) &&
      !(WEB_ONLY_SECTIONS.has(id) && isTauri()) &&
      !(DESKTOP_ONLY_SECTIONS.has(id) && !isTauri()));
  // 搜索命中但当前用户不可见的分区（权限/skipAuth 门在渲染处）不算有效命中，
  // 否则唯一命中不可见时既无内容也无空态提示（R30）。
  const sectionSearchable = (id: SettingsSectionId) =>
    !(WEB_ONLY_SECTIONS.has(id) && isTauri()) &&
    !(DESKTOP_ONLY_SECTIONS.has(id) && !isTauri()) &&
    (id !== 'toolPolicies' || showSecToolPolicies) &&
    (id !== 'password' || !auth.skipAuth) &&
    sectionPermission[id] !== false;
  const searchEmpty =
    searchActive && ![...searchHits].some((id) => sectionSearchable(id));
  const sectionExpanded = (id: SettingsSectionId, manual: boolean) =>
    manual ||
    (searchActive && searchHits.has(id) && !searchCollapsed.has(id));

  const toggleSection = (
    section:
      | 'routingConfig'
      | 'installConfig'
      | 'smartRoutingConfig'
      | 'toolPolicies'
      | 'toolResultCompressionConfig'
      | 'oauthServerConfig'
      | 'mcpRouterConfig'
      | 'nameSeparator'
      | 'password'
      | 'exportConfig'
      | 'bearerKeys'
      | 'dataCleanup'
      | 'appearance'
      | 'localModelSettings'
      | 'vectorModel'
      | 'decisionModel'
  ) => {
    if (searchActive && searchHits.has(section)) {
      // 搜索态：命中分区默认强制展开，点击切换为用户手动折叠/展开
      const effective =
        sectionsVisible[section] ||
        (searchHits.has(section) && !searchCollapsed.has(section));
      setSearchCollapsed((prev) => {
        const next = new Set(prev);
        if (effective) next.add(section);
        else next.delete(section);
        return next;
      });
      return;
    }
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
      | 'multiUser'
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
    const ok = await updateInstallConfig(key, installConfig[key]);
    if (ok === false) return; // 保存失败保留 touched 保护，防远端快照冲掉未保存编辑
    // Saved value now matches the draft — let future saved-snapshot rebuilds
    // own this key again.
    installDraftKeysRef.current.delete(key);
  };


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

  // P4-4: upstream-parity layout — sticky left nav of visible sections;
  // click expands (if collapsed) and scrolls to the section.
  // 导航按 6 个分组折叠展示（手风琴）：点击分组缩起其他分组、展开当前。
  const navMeta = useMemo(
    () => ({
      toolPolicies: { titleKey: 'settings.toolPolicies.title', visible: showSecToolPolicies },
      bearerKeys: { titleKey: 'settings.bearerKeysSectionTitle', visible: showSecBearerKeys },
      smartRoutingConfig: { titleKey: 'pages.settings.smartRouting', visible: showSecSmartRouting },
      toolResultCompressionConfig: {
        titleKey: 'settings.toolResultCompressionTitle',
        visible: showSecToolCompression,
      },
      oauthServerConfig: { titleKey: 'pages.settings.oauthServer', visible: showSecOauth },
      mcpRouterConfig: { titleKey: 'settings.mcpRouterConfig', visible: !isTauri() && showSecMcpRouter },
      nameSeparator: { titleKey: 'settings.systemSettings', visible: showSecNameSeparator },
      localModelSettings: { titleKey: 'settings.localModelSettings', visible: isTauri() && showSecModels },
      vectorModel: { titleKey: 'settings.vectorModelTitle', visible: isTauri() && showSecModels },
      decisionModel: { titleKey: 'settings.decisionTitle', visible: isTauri() && showSecModels },
      routingConfig: { titleKey: 'pages.settings.routeConfig', visible: showSecRouting },
      installConfig: { titleKey: 'settings.installConfig', visible: showSecInstall },
      password: { titleKey: 'auth.changePassword', visible: !auth.skipAuth },
      credentials: { titleKey: 'settings.credentialsTitle', visible: true },
      exportConfig: { titleKey: 'settings.exportMcpSettings', visible: showSecExport },
      dataCleanup: { titleKey: 'settings.dataCleanup.title', visible: showSecDataCleanup },
      appearance: { titleKey: 'pages.settings.appearance', visible: true },
    }),
    [showSecToolPolicies, showSecBearerKeys, showSecSmartRouting, showSecToolCompression, showSecOauth, showSecMcpRouter, showSecNameSeparator, showSecModels, showSecRouting, showSecInstall, showSecExport, showSecDataCleanup, auth.skipAuth],
  );

  const navGroups = useMemo(
    () =>
      SETTINGS_GROUPS.map((g) => ({
        ...g,
        items: g.sectionIds
          .map((id) => ({ id, titleKey: navMeta[id as keyof typeof navMeta]?.titleKey ?? id }))
          .filter((it) => {
            const meta = navMeta[it.id as keyof typeof navMeta];
            if (!meta?.visible) return false;
            return (
              it.id === 'credentials' ||
              it.id === 'password' ||
              sectionShown(it.id as SettingsSectionId)
            );
          }),
      })).filter((g) => g.items.length > 0),
    [navMeta, settingsSearch],
  );

  // 手风琴：点击分组缩起其他分组、展开当前选中分组
  const [openNavGroup, setOpenNavGroup] = useState<string | null>(null);
  const effectiveOpenGroup = openNavGroup ?? navGroups[0]?.id ?? null;

  // 右侧内容只展示当前选中分组的分区（搜索态下展示全部命中分区）
  const activeGroupSections = useMemo(() => {
    const g = SETTINGS_GROUPS.find((x) => x.id === effectiveOpenGroup);
    return new Set(g ? g.sectionIds : []);
  }, [effectiveOpenGroup]);
  const inActiveGroup = (id: string) => searchActive || activeGroupSections.has(id);

  const handleNavClick = (id: string) => {
    // 收起其余分区、只展开选中的分区
    if (searchActive) {
      const next = new Set<SettingsSectionId>();
      for (const sid of searchHits) {
        if (sid !== id) next.add(sid);
      }
      setSearchCollapsed(next);
    } else if (id !== 'credentials') {
      setSectionsVisible((prev) =>
        Object.fromEntries(Object.keys(prev).map((k) => [k, k === id])) as typeof prev,
      );
    }
    requestAnimationFrame(() => {
      document.getElementById(`settings-sec-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  return (
    <div>
      <SearchHighlightContext.Provider value={{ active: searchActive, tokens: searchTokens }}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between mb-6">
        <div>
          <h1 className="hub-h1">{t('pages.settings.title')}</h1>
          <p className="hub-sub">{t('settings.subtitle') || ''}</p>
        </div>
        <div className="relative w-full sm:w-72">
          <Search
            size={14}
            aria-hidden="true"
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--hub-ink-3)]"
          />
          <input
            type="search"
            value={settingsSearch}
            onChange={(e) => setSettingsSearch(e.target.value)}
            aria-label={t('settings.searchPlaceholder', '搜索设置…') as string}
            placeholder={t('settings.searchPlaceholder', '搜索设置…') as string}
            className="hub-input"
            style={{ paddingLeft: 32, paddingRight: 28 }}
          />
        </div>
      </div>

      {searchEmpty && (
        <p className="hub-sub mt-4" role="status">
          {t('settings.searchNoResults', '未找到匹配的设置分区') as string}
        </p>
      )}

      {/* P4-4: upstream-parity 2-column layout — sticky section nav + content */}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[232px_minmax(0,1fr)]">
        <aside className="sticky top-6 hidden lg:block">
          <nav aria-label={t('pages.settings.title')} className="hub-card flex flex-col gap-0.5 p-1.5">
            {navGroups.map((g) => {
              const open = effectiveOpenGroup === g.id;
              return (
                <div key={g.id}>
                  <button
                    type="button"
                    onClick={() => setOpenNavGroup(g.id)}
                    aria-expanded={open}
                    className="flex w-full items-center gap-1.5 rounded-md px-2.5 py-2 text-left text-[12px] font-medium text-[var(--hub-ink-3)] transition-colors hover:bg-[var(--hub-surface-hover)] hover:text-[var(--hub-ink-2)]"
                  >
                    <ChevronRight
                      size={12}
                      className={`flex-shrink-0 transition-transform ${open ? 'rotate-90' : ''}`}
                    />
                    <span className="min-w-0 flex-1 truncate">{t(g.titleKey)}</span>
                  </button>
                  {open &&
                    g.items.map((it) => (
                      <button
                        key={it.id}
                        type="button"
                        onClick={() => handleNavClick(it.id)}
                        className="flex w-full items-center gap-2 rounded-md py-1.5 pl-7 pr-2.5 text-left text-[13px] text-[var(--hub-ink-2)] transition-colors hover:bg-[var(--hub-surface-hover)] hover:text-[var(--hub-ink)]"
                      >
                        <span className="min-w-0 flex-1 truncate">{t(it.titleKey)}</span>
                      </button>
                    ))}
                </div>
              );
            })}
          </nav>
        </aside>

        <div className="min-w-0 space-y-4">

      <div id="settings-sec-appearance" className="scroll-mt-6">{inActiveGroup('appearance') && sectionShown('appearance') && (
      <AppearanceSection
        expanded={sectionExpanded('appearance', sectionsVisible.appearance)}
        onToggle={() => toggleSection('appearance')}
      />
      )}</div>

      <div id="settings-sec-routingConfig" className="scroll-mt-6">{showSecRouting && inActiveGroup('routingConfig') && sectionShown('routingConfig') && (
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
      )}</div>

      <div id="settings-sec-toolResultCompressionConfig" className="scroll-mt-6">{showSecToolCompression && inActiveGroup('toolResultCompressionConfig') && sectionShown('toolResultCompressionConfig') && (
      <ToolResultCompressionSection
        expanded={sectionExpanded('toolResultCompressionConfig', sectionsVisible.toolResultCompressionConfig)}
        onToggle={() => toggleSection('toolResultCompressionConfig')}
        loading={loading}
        config={toolResultCompressionConfig}
        updateConfig={updateToolResultCompressionConfig}
        updateConfigBatch={updateToolResultCompressionConfigBatch}
      />
      )}</div>

      <div id="settings-sec-nameSeparator" className="scroll-mt-6">{showSecNameSeparator && inActiveGroup('nameSeparator') && sectionShown('nameSeparator') && (
      <SystemSettingsSection
        loading={loading}
        expanded={sectionExpanded('nameSeparator', sectionsVisible.nameSeparator)}
        onToggle={() => toggleSection('nameSeparator')}
        enableSessionRebuild={enableSessionRebuild}
        onUpdateSessionRebuild={updateSessionRebuild}
        storeToolPayload={storeToolPayload}
        onUpdateStoreToolPayload={updateStoreToolPayload}
        nameSeparator={nameSeparator}
        onUpdateNameSeparator={updateNameSeparator}
      />
      )}</div>

      <div id="settings-sec-localModelSettings" className="scroll-mt-6">{isTauri() && showSecModels && inActiveGroup('localModelSettings') && sectionShown('localModelSettings') && (
      <LocalModelSettingsSection
        expanded={sectionExpanded('localModelSettings', sectionsVisible.localModelSettings)}
        onToggle={() => toggleSection('localModelSettings')}
      />
      )}</div>

      <div id="settings-sec-vectorModel" className="scroll-mt-6">{isTauri() && showSecModels && inActiveGroup('vectorModel') && sectionShown('vectorModel') && (
      <VectorModelSection
        expanded={sectionExpanded('vectorModel', sectionsVisible.vectorModel)}
        onToggle={() => toggleSection('vectorModel')}
      />
      )}</div>

      <div id="settings-sec-decisionModel" className="scroll-mt-6">{isTauri() && showSecModels && inActiveGroup('decisionModel') && sectionShown('decisionModel') && (
      <DecisionModelSection
        expanded={sectionExpanded('decisionModel', sectionsVisible.decisionModel)}
        onToggle={() => toggleSection('decisionModel')}
      />
      )}</div>

      <div id="settings-sec-bearerKeys" className="scroll-mt-6">{showSecBearerKeys && inActiveGroup('bearerKeys') && sectionShown('bearerKeys') && (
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
      )}</div>

      <div id="settings-sec-oauthServerConfig" className="scroll-mt-6">{showSecOauth && inActiveGroup('oauthServerConfig') && sectionShown('oauthServerConfig') && (
      <OAuthServerSection
        loading={loading}
        expanded={sectionExpanded('oauthServerConfig', sectionsVisible.oauthServerConfig)}
        onToggle={() => toggleSection('oauthServerConfig')}
        oauthServerConfig={oauthServerConfig}
        exposeHttp={routingConfig.exposeHttp}
        updateOAuthServerConfig={updateOAuthServerConfig}
        updateSystemConfig={updateSystemConfig}
      />
      )}</div>

      <div id="settings-sec-toolPolicies" className="scroll-mt-6">{showSecToolPolicies && inActiveGroup('toolPolicies') && sectionShown('toolPolicies') && (
        <ToolPolicyPanel
          nameSeparator={nameSeparator}
          rules={toolPolicies}
          loading={loading}
          loadError={settingsError}
          onRetry={fetchSettings}
          onSave={updateToolPolicies}
          bearerKeys={bearerKeys}
          servers={servers}
          groups={groups}
          expanded={sectionExpanded('toolPolicies', sectionsVisible.toolPolicies)}
          onToggle={() => toggleSection('toolPolicies')}
        />
      )}</div>

      <div id="settings-sec-smartRoutingConfig" className="scroll-mt-6">{showSecSmartRouting && inActiveGroup('smartRoutingConfig') && sectionShown('smartRoutingConfig') && (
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
      )}</div>

      <div id="settings-sec-installConfig" className="scroll-mt-6">{showSecInstall && inActiveGroup('installConfig') && sectionShown('installConfig') && (
      <InstallConfigSection
        expanded={sectionExpanded('installConfig', sectionsVisible.installConfig)}
        onToggle={() => toggleSection('installConfig')}
        loading={loading}
        installConfig={installConfig}
        onChange={handleInstallConfigChange}
        onSave={saveInstallConfig}
      />
      )}</div>

      <div id="settings-sec-exportConfig" className="scroll-mt-6">{showSecExport && inActiveGroup('exportConfig') && sectionShown('exportConfig') && (
      <ExportConfigSection
        expanded={sectionExpanded('exportConfig', sectionsVisible.exportConfig)}
        onToggle={() => toggleSection('exportConfig')}
        exportMCPSettings={exportMCPSettings}
      />
      )}</div>

      <div id="settings-sec-dataCleanup" className="scroll-mt-6">{showSecDataCleanup && inActiveGroup('dataCleanup') && sectionShown('dataCleanup') && (
      <DataCleanupSection
        loading={loading}
        expanded={sectionExpanded('dataCleanup', sectionsVisible.dataCleanup)}
        onToggle={() => toggleSection('dataCleanup')}
      />
      )}</div>

      <div id="settings-sec-mcpRouterConfig" className="scroll-mt-6">{showSecMcpRouter && inActiveGroup('mcpRouterConfig') && sectionShown('mcpRouterConfig') && (
      <McpRouterSection
        expanded={sectionExpanded('mcpRouterConfig', sectionsVisible.mcpRouterConfig)}
        onToggle={() => toggleSection('mcpRouterConfig')}
        loading={loading}
        mcpRouterConfig={mcpRouterConfig}
        updateMCPRouterConfig={updateMCPRouterConfig}
      />
      )}</div>

      <div id="settings-sec-password" className="scroll-mt-6">{inActiveGroup('password') && sectionShown('password') && (
      <PasswordSection
        skipAuth={auth.skipAuth}
        expanded={sectionExpanded('password', sectionsVisible.password)}
        onToggle={() => toggleSection('password')}
      />
      )}</div>

      <div id="settings-sec-credentials" className="scroll-mt-6">{inActiveGroup('credentials') && <CredentialsSection />}</div>


        </div>
      </div>

      </SearchHighlightContext.Provider>
    </div>
  );
};

export default SettingsPage;
