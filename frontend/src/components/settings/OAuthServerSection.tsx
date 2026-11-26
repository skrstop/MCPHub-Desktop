import React, { useEffect, useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Lock, X } from 'lucide-react';
import { Switch } from '@/components/ui/ToggleGroup';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import OAuthClientsPager, { type OAuthClientRow } from '@/components/settings/OAuthClientsPager';
import { useToast } from '@/contexts/ToastContext';
import { isTauri } from '@/utils/tauriClient';
import { apiDelete, apiGet } from '@/utils/fetchInterceptor';
import { PermissionChecker } from '@/components/PermissionChecker';
import { PERMISSIONS } from '@/constants/permissions';
import { SectionTitle } from '@/components/settings/SearchHighlight';

interface OAuthServerConfig {
  enabled: boolean;
  requireClientSecret: boolean;
  requireState: boolean;
  accessTokenLifetime?: number;
  refreshTokenLifetime?: number;
  authorizationCodeLifetime?: number;
  allowedScopes?: string[];
  dynamicRegistration: {
    enabled: boolean;
    requiresAuthentication: boolean;
    clientTtl?: number;
    allowedGrantTypes?: string[];
  };
}

interface OAuthServerSectionProps {
  loading: boolean;
  expanded: boolean;
  onToggle: () => void;
  oauthServerConfig: OAuthServerConfig;
  exposeHttp: boolean;
  updateOAuthServerConfig: (key: any, value: any) => Promise<unknown> | unknown;
  updateSystemConfig: (updates: Record<string, unknown>) => Promise<unknown> | unknown;
}

/** OAuth Provider 分区（桌面 v1.1.1004）：provider 端点挂在内置 HTTP 服务上。 */
const OAuthServerSection: React.FC<OAuthServerSectionProps> = ({
  loading,
  expanded,
  onToggle,
  oauthServerConfig,
  exposeHttp,
  updateOAuthServerConfig,
  updateSystemConfig,
}) => {
  const { t } = useTranslation();
  const { showToast } = useToast();

  const [tempOAuthServerConfig, setTempOAuthServerConfig] = useState<{
    accessTokenLifetime: string;
    refreshTokenLifetime: string;
    authorizationCodeLifetime: string;
    allowedScopes: string;
    dynamicRegistrationAllowedGrantTypes: string;
    dynamicRegistrationClientTtl: string;
  }>({
    accessTokenLifetime: '3600',
    refreshTokenLifetime: '1209600',
    authorizationCodeLifetime: '60',
    allowedScopes: '',
    dynamicRegistrationAllowedGrantTypes: 'authorization_code, refresh_token',
    dynamicRegistrationClientTtl: '0',
  });

  const oauthDirtyRef = useRef(false);

  // OAuth Provider registered clients (desktop): loaded when the section
  // expands; revoke drops the client + all its tokens.
  const [oauthClients, setOauthClients] = useState<
    { clientId: string; name: string; redirectUris: string[]; scopes: string[]; createdAt: number; revoked: boolean }[]
  >([]);
  const [revokeClientTarget, setRevokeClientTarget] = useState<string | null>(null);
  const [revokingClientId, setRevokingClientId] = useState<string | null>(null);
  const [showOAuthClientsList, setShowOAuthClientsList] = useState(false);

  // Escape closes the clients-list dialog; the listener lives on document
  // because the overlay div never receives keyboard focus. Skipped while the
  // revoke confirmation is stacked on top so Escape only closes the top layer.
  useEffect(() => {
    if (!showOAuthClientsList) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !revokeClientTarget) setShowOAuthClientsList(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [showOAuthClientsList, revokeClientTarget]);

  useEffect(() => {
    // Drafts typed into tempOAuthServerConfig must survive immediate-write
    // toggles in the same section (requireState / dynamicRegistration / etc.):
    // each toggle updates the saved config, which re-fires this effect — an
    // unconditional rebuild would silently discard unsaved edits. Same
    // dirty-ref pattern as smartRouting above.
    if (oauthServerConfig && !oauthDirtyRef.current) {
      setTempOAuthServerConfig({
        accessTokenLifetime:
          oauthServerConfig.accessTokenLifetime !== undefined
            ? String(oauthServerConfig.accessTokenLifetime)
            : '',
        refreshTokenLifetime:
          oauthServerConfig.refreshTokenLifetime !== undefined
            ? String(oauthServerConfig.refreshTokenLifetime)
            : '',
        authorizationCodeLifetime:
          oauthServerConfig.authorizationCodeLifetime !== undefined
            ? String(oauthServerConfig.authorizationCodeLifetime)
            : '',
        allowedScopes:
          oauthServerConfig.allowedScopes && oauthServerConfig.allowedScopes.length > 0
            ? oauthServerConfig.allowedScopes.join(', ')
            : '',
        dynamicRegistrationAllowedGrantTypes: oauthServerConfig.dynamicRegistration
          ?.allowedGrantTypes?.length
          ? oauthServerConfig.dynamicRegistration.allowedGrantTypes.join(', ')
          : '',
        dynamicRegistrationClientTtl:
          oauthServerConfig.dynamicRegistration?.clientTtl !== undefined
            ? String(oauthServerConfig.dynamicRegistration.clientTtl)
            : '',
      });
    }
  }, [oauthServerConfig]);

  // Load the OAuth client list when the section is expanded on desktop.
  useEffect(() => {
    if (expanded && isTauri()) {
      loadOauthClients();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded]);

  const loadOauthClients = async () => {
    try {
      const result = await apiGet<{ success: boolean; data?: OAuthClientRow[] }>('/oauth-clients');
      setOauthClients(
        (result.data ?? []).map((c) => ({ ...c, redirectUris: c.redirectUris ?? [] })),
      );
    } catch {
      showToast(t('settings.oauthClientsLoadFailed'));
    }
  };

  const handleRevokeOAuthClient = async (clientId: string) => {
    if (revokingClientId) return;
    setRevokingClientId(clientId);
    try {
      const ok = await apiDelete<{ success: boolean; data?: boolean }>(`/oauth-clients/${encodeURIComponent(clientId)}`);
      if (ok?.data) {
        showToast(t('settings.oauthClientRevokeSuccess'));
      } else {
        showToast(t('settings.oauthClientRevokeFailed'));
      }
      loadOauthClients();
    } catch {
      showToast(t('settings.oauthClientRevokeFailed'));
    } finally {
      setRevokingClientId(null);
    }
  };

  type OAuthServerNumberField =
    | 'accessTokenLifetime'
    | 'refreshTokenLifetime'
    | 'authorizationCodeLifetime';

  // Temp-config fields handled by the generic number input; nested
  // dynamicRegistration fields get their own dedicated save handler.
  type OAuthServerTempNumberField = OAuthServerNumberField | 'dynamicRegistrationClientTtl';

  const handleOAuthServerNumberChange = (key: OAuthServerTempNumberField, value: string) => {
    oauthDirtyRef.current = true;
    setTempOAuthServerConfig((prev) => ({
      ...prev,
      [key]: value,
    }));
  };

  const handleOAuthServerTextChange = (
    key: 'allowedScopes' | 'dynamicRegistrationAllowedGrantTypes',
    value: string,
  ) => {
    oauthDirtyRef.current = true;
    setTempOAuthServerConfig((prev) => ({
      ...prev,
      [key]: value,
    }));
  };

  const saveOAuthServerNumberConfig = async (key: OAuthServerNumberField) => {
    const rawValue = tempOAuthServerConfig[key];
    if (!rawValue || rawValue.trim() === '') {
      showToast(t('settings.invalidNumberInput') || 'Please enter a valid number', 'error');
      return;
    }

    const parsedValue = Number(rawValue);
    // Rust contract: `.filter(|v| *v > 0)` + as_i64 — 0, negatives, and
    // fractions silently fall back to the default lifetime while the UI would
    // keep showing the stored value. Reject at the source.
    if (
      Number.isNaN(parsedValue) ||
      parsedValue <= 0 ||
      !Number.isInteger(parsedValue) ||
      parsedValue > Number.MAX_SAFE_INTEGER // 超过 i64 安全上限会被后端静默回退默认值（R48）
    ) {
      showToast(t('settings.invalidNumberInput') || 'Please enter a valid number', 'error');
      return;
    }

    const ok = await updateOAuthServerConfig(key, parsedValue);
    if (ok) {
      // Keep the displayed value in sync with the persisted (normalized)
      // number — temp would otherwise keep showing the raw input.
      setTempOAuthServerConfig((prev) => ({ ...prev, [key]: parsedValue }));
    }
    // Field-scoped save: leave the section-wide dirty ref alone — clearing
    // it here would let the temp-rebuild effect overwrite OTHER fields'
    // unsaved drafts (cross-field draft wipe, round 11 review). There is no
    // full-section save for this section: the flag is intentionally never
    // auto-cleared and temp re-syncs from saved config on section remount.
  };

  const saveDynamicRegistrationClientTtl = async () => {
    const rawValue = tempOAuthServerConfig.dynamicRegistrationClientTtl;
    if (rawValue.trim() === '') {
      showToast(t('settings.invalidNumberInput') || 'Please enter a valid number', 'error');
      return;
    }

    const parsedValue = Number(rawValue);
    if (
      Number.isNaN(parsedValue) ||
      parsedValue < 0 ||
      !Number.isFinite(parsedValue) || // Infinity 会绕过 <0/NaN 检查并序列化为 null（R48）
      parsedValue > Number.MAX_SAFE_INTEGER // 超过 i64 安全上限会被后端静默回退为 0（禁用清理）（R49）
    ) {
      showToast(t('settings.invalidNumberInput') || 'Please enter a valid number', 'error');
      return;
    }

    const normalizedTtl = Math.floor(parsedValue);
    const ok = await updateOAuthServerConfig('dynamicRegistration', {
      ...oauthServerConfig.dynamicRegistration,
      clientTtl: normalizedTtl,
    });
    if (ok) {
      setTempOAuthServerConfig((prev) => ({ ...prev, dynamicRegistrationClientTtl: String(normalizedTtl) }));
    }
    // Field-scoped save: leave the section-wide dirty ref alone — clearing
    // it here would let the temp-rebuild effect overwrite OTHER fields'
    // unsaved drafts (cross-field draft wipe, round 11 review). There is no
    // full-section save for this section: the flag is intentionally never
    // auto-cleared and temp re-syncs from saved config on section remount.
  };

  const saveOAuthServerAllowedScopes = async () => {
    const scopes = tempOAuthServerConfig.allowedScopes
      .split(',')
      .map((scope) => scope.trim())
      .filter((scope) => scope.length > 0);

    const ok = await updateOAuthServerConfig('allowedScopes', scopes);
    // Field-scoped save: leave the section-wide dirty ref alone — clearing
    // it here would let the temp-rebuild effect overwrite OTHER fields'
    // unsaved drafts (cross-field draft wipe, round 11 review). There is no
    // full-section save for this section: the flag is intentionally never
    // auto-cleared and temp re-syncs from saved config on section remount.
  };

  const saveOAuthServerGrantTypes = async () => {
    const grantTypes = tempOAuthServerConfig.dynamicRegistrationAllowedGrantTypes
      .split(',')
      .map((grant) => grant.trim())
      .filter((grant) => grant.length > 0);

    const ok = await updateOAuthServerConfig('dynamicRegistration', {
      ...oauthServerConfig.dynamicRegistration,
      allowedGrantTypes: grantTypes,
    });
    // Field-scoped save: leave the section-wide dirty ref alone — clearing
    // it here would let the temp-rebuild effect overwrite OTHER fields'
    // unsaved drafts (cross-field draft wipe, round 11 review). There is no
    // full-section save for this section: the flag is intentionally never
    // auto-cleared and temp re-syncs from saved config on section remount.
  };

  const handleOAuthServerToggle = async (
    key: 'enabled' | 'requireClientSecret' | 'requireState',
    value: boolean,
  ) => {
    // Linkage: enabling the OAuth server requires the built-in HTTP server —
    // turn it on automatically so external clients can actually reach /oauth/*.
    if (key === 'enabled' && value && !exposeHttp) {
      const linked = await updateSystemConfig({ exposeHttp: true });
      // Provider without the HTTP server is unreachable — abort the enable so
      // the persisted state can't end up oauth-on/expose-off.
      if (!linked) return false;
    }
    return await updateOAuthServerConfig(key, value);
  };

  const handleDynamicRegistrationToggle = async (
    updates: Partial<typeof oauthServerConfig.dynamicRegistration>,
  ) => {
    await updateOAuthServerConfig('dynamicRegistration', {
      ...oauthServerConfig.dynamicRegistration,
      ...updates,
    });
  };


  return (
    <PermissionChecker permissions={PERMISSIONS.SETTINGS_OAUTH_SERVER}>
        <div className="hub-card mb-6 overflow-hidden">
          <div
            className="flex justify-between items-center cursor-pointer transition-colors hover:bg-[var(--hub-surface-hover)] py-3 px-5"
            onClick={() => onToggle()}
          >
            <div className="flex items-center gap-2.5">
              <Lock size={15} className="text-[var(--hub-ink-2)]" />
              <h2 className="font-medium text-[var(--hub-ink)]"><SectionTitle text={t('pages.settings.oauthServer')} /></h2>
            </div>
            <span className="text-[var(--hub-ink-3)]">{expanded ? '−' : '+'}</span>
          </div>

          {expanded && (
            <div className="space-y-4 pb-4 px-6 pt-4 border-t border-[var(--hub-line-2)]">
              <div className="flex items-center justify-between p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                <div>
                  <h3 className="font-medium text-gray-700">{t('settings.enableOauthServer')}</h3>
                  <p className="text-sm text-gray-500">
                    {t('settings.enableOauthServerDescription')}
                  </p>
                  {isTauri() && (
                    <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">
                      {t('settings.oauthServerDesktopHint')}
                    </p>
                  )}
                </div>
                <Switch
                  disabled={loading}
                  checked={oauthServerConfig.enabled}
                  onCheckedChange={(checked) => handleOAuthServerToggle('enabled', checked)}
                />
              </div>

              <div className="flex items-center justify-between p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                <div>
                  <h3 className="font-medium text-gray-700">{t('settings.requireClientSecret')}</h3>
                  <p className="text-sm text-gray-500">
                    {t('settings.requireClientSecretDescription')}
                  </p>
                </div>
                <Switch
                  disabled={loading || !oauthServerConfig.enabled}
                  checked={oauthServerConfig.requireClientSecret}
                  onCheckedChange={(checked) =>
                    handleOAuthServerToggle('requireClientSecret', checked)
                  }
                />
              </div>

              <div className="flex items-center justify-between p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                <div>
                  <h3 className="font-medium text-gray-700">{t('settings.requireState')}</h3>
                  <p className="text-sm text-gray-500">{t('settings.requireStateDescription')}</p>
                </div>
                <Switch
                  disabled={loading || !oauthServerConfig.enabled}
                  checked={oauthServerConfig.requireState}
                  onCheckedChange={(checked) => handleOAuthServerToggle('requireState', checked)}
                />
              </div>

              <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                <div className="mb-2">
                  <h3 className="font-medium text-gray-700">{t('settings.accessTokenLifetime')}</h3>
                  <p className="text-sm text-gray-500">
                    {t('settings.accessTokenLifetimeDescription')}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <input
                    type="number"
                    value={tempOAuthServerConfig.accessTokenLifetime}
                    onChange={(e) =>
                      handleOAuthServerNumberChange('accessTokenLifetime', e.target.value)
                    }
                    placeholder={t('settings.accessTokenLifetimePlaceholder')}
                    className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                    disabled={loading}
                  />
                  <button
                    onClick={() => saveOAuthServerNumberConfig('accessTokenLifetime')}
                    disabled={loading}
                    className="hub-btn primary"
                  >
                    {t('common.save')}
                  </button>
                </div>
              </div>

              <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                <div className="mb-2">
                  <h3 className="font-medium text-gray-700">
                    {t('settings.refreshTokenLifetime')}
                  </h3>
                  <p className="text-sm text-gray-500">
                    {t('settings.refreshTokenLifetimeDescription')}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <input
                    type="number"
                    value={tempOAuthServerConfig.refreshTokenLifetime}
                    onChange={(e) =>
                      handleOAuthServerNumberChange('refreshTokenLifetime', e.target.value)
                    }
                    placeholder={t('settings.refreshTokenLifetimePlaceholder')}
                    className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                    disabled={loading}
                  />
                  <button
                    onClick={() => saveOAuthServerNumberConfig('refreshTokenLifetime')}
                    disabled={loading}
                    className="hub-btn primary"
                  >
                    {t('common.save')}
                  </button>
                </div>
              </div>

              <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                <div className="mb-2">
                  <h3 className="font-medium text-gray-700">
                    {t('settings.authorizationCodeLifetime')}
                  </h3>
                  <p className="text-sm text-gray-500">
                    {t('settings.authorizationCodeLifetimeDescription')}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <input
                    type="number"
                    value={tempOAuthServerConfig.authorizationCodeLifetime}
                    onChange={(e) =>
                      handleOAuthServerNumberChange('authorizationCodeLifetime', e.target.value)
                    }
                    placeholder={t('settings.authorizationCodeLifetimePlaceholder')}
                    className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                    disabled={loading}
                  />
                  <button
                    onClick={() => saveOAuthServerNumberConfig('authorizationCodeLifetime')}
                    disabled={loading}
                    className="hub-btn primary"
                  >
                    {t('common.save')}
                  </button>
                </div>
              </div>

              <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                <div className="mb-2">
                  <h3 className="font-medium text-gray-700">{t('settings.allowedScopes')}</h3>
                  <p className="text-sm text-gray-500">{t('settings.allowedScopesDescription')}</p>
                </div>
                <div className="flex items-center gap-3">
                  <input
                    type="text"
                    value={tempOAuthServerConfig.allowedScopes}
                    onChange={(e) => handleOAuthServerTextChange('allowedScopes', e.target.value)}
                    placeholder={t('settings.allowedScopesPlaceholder')}
                    className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                    disabled={loading}
                  />
                  <button
                    onClick={saveOAuthServerAllowedScopes}
                    disabled={loading}
                    className="hub-btn primary"
                  >
                    {t('common.save')}
                  </button>
                </div>
              </div>

              <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md space-y-4">
                <div className="flex justify-between items-center">
                  <div>
                    <h3 className="font-medium text-gray-700">
                      {t('settings.enableDynamicRegistration')}
                    </h3>
                    <p className="text-sm text-gray-500">
                      {t('settings.dynamicRegistrationDescription')}
                    </p>
                  </div>
                  <Switch
                    disabled={loading || !oauthServerConfig.enabled}
                    checked={oauthServerConfig.dynamicRegistration.enabled}
                    onCheckedChange={(checked) =>
                      handleDynamicRegistrationToggle({ enabled: checked })
                    }
                  />
                </div>

                <div>
                  <div className="mb-2">
                    <h3 className="font-medium text-gray-700">
                      {t('settings.dynamicRegistrationAllowedGrantTypes')}
                    </h3>
                    <p className="text-sm text-gray-500">
                      {t('settings.dynamicRegistrationAllowedGrantTypesDescription')}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <input
                      type="text"
                      value={tempOAuthServerConfig.dynamicRegistrationAllowedGrantTypes}
                      onChange={(e) =>
                        handleOAuthServerTextChange(
                          'dynamicRegistrationAllowedGrantTypes',
                          e.target.value,
                        )
                      }
                      placeholder={t('settings.dynamicRegistrationAllowedGrantTypesPlaceholder')}
                      className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                      disabled={
                        loading ||
                        !oauthServerConfig.enabled ||
                        !oauthServerConfig.dynamicRegistration.enabled
                      }
                    />
                    <button
                      onClick={saveOAuthServerGrantTypes}
                      disabled={
                        loading ||
                        !oauthServerConfig.enabled ||
                        !oauthServerConfig.dynamicRegistration.enabled
                      }
                      className="hub-btn primary"
                    >
                      {t('common.save')}
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="font-medium text-gray-700">
                      {t('settings.dynamicRegistrationAuth')}
                    </h3>
                    <p className="text-sm text-gray-500">
                      {t('settings.dynamicRegistrationAuthDescription')}
                    </p>
                  </div>
                  <Switch
                    disabled={
                      loading ||
                      !oauthServerConfig.enabled ||
                      !oauthServerConfig.dynamicRegistration.enabled
                    }
                    checked={oauthServerConfig.dynamicRegistration.requiresAuthentication}
                    onCheckedChange={(checked) =>
                      handleDynamicRegistrationToggle({ requiresAuthentication: checked })
                    }
                  />
                </div>

                <div>
                  <div className="mb-2">
                    <h3 className="font-medium text-gray-700">
                      {t('settings.dynamicRegistrationClientTtl')}
                    </h3>
                    <p className="text-sm text-gray-500">
                      {t('settings.dynamicRegistrationClientTtlDescription')}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <input
                      type="number"
                      min={0}
                      value={tempOAuthServerConfig.dynamicRegistrationClientTtl}
                      onChange={(e) =>
                        handleOAuthServerNumberChange('dynamicRegistrationClientTtl', e.target.value)
                      }
                      placeholder={t('settings.dynamicRegistrationClientTtlPlaceholder')}
                      className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                      disabled={
                        loading ||
                        !oauthServerConfig.enabled ||
                        !oauthServerConfig.dynamicRegistration.enabled
                      }
                    />
                    <button
                      onClick={saveDynamicRegistrationClientTtl}
                      disabled={
                        loading ||
                        !oauthServerConfig.enabled ||
                        !oauthServerConfig.dynamicRegistration.enabled
                      }
                      className="hub-btn primary"
                    >
                      {t('common.save')}
                    </button>
                  </div>
                </div>

                {isTauri() && (
                  <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                    <div className="mb-2">
                      <h3 className="font-medium text-gray-700">{t('settings.oauthClients')}</h3>
                      <p className="text-sm text-gray-500">{t('settings.oauthClientsDescription')}</p>
                    </div>
                    <button
                      className="hub-btn"
                      disabled={oauthClients.length === 0}
                      onClick={() => setShowOAuthClientsList(true)}
                    >
                      {t('settings.oauthClientsViewList')}
                      {oauthClients.length > 0 && ` (${oauthClients.length})`}
                    </button>
                    {oauthClients.length === 0 && (
                      <p className="text-sm text-gray-500 mt-2">{t('settings.oauthClientsEmpty')}</p>
                    )}
                  </div>
                )}
              </div>
              <ConfirmDialog
                isOpen={revokeClientTarget !== null}
                onClose={() => setRevokeClientTarget(null)}
                onConfirm={() => {
                  const id = revokeClientTarget;
                  setRevokeClientTarget(null);
                  /* v8 ignore next 1 — 确认弹框仅在 revokeClientTarget 非空时渲染，
                   * onConfirm 触发前 id 已捕获非空值，`if (id)` 恒真（防御式判空）。 */
                  if (id) handleRevokeOAuthClient(id);
                }}
                title={t('settings.oauthClientRevoke')}
                message={t('settings.oauthClientRevokeConfirm')}
                confirmText={t('settings.oauthClientRevoke')}
                variant="danger"
              />
              {showOAuthClientsList && (
                <div
                  className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
                  onClick={() => setShowOAuthClientsList(false)}
                >
                  <div
                    role="dialog"
                    aria-modal="true"
                    aria-label={t('settings.oauthClients')}
                    className="bg-white dark:bg-gray-800 rounded-lg shadow-xl w-full max-w-2xl mx-4 max-h-[80vh] overflow-y-auto"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex items-center justify-between px-5 py-3 border-b border-gray-200 dark:border-gray-700 sticky top-0 bg-white dark:bg-gray-800 z-10">
                      <h3 className="text-base font-medium text-gray-900 dark:text-gray-100">
                        {t('settings.oauthClients')}
                        {oauthClients.length > 0 && ` (${oauthClients.length})`}
                      </h3>
                      <button
                        type="button"
                        autoFocus
                        onClick={() => setShowOAuthClientsList(false)}
                        className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
                        aria-label={t('common.close', 'Close')}
                      >
                        <X size={18} />
                      </button>
                    </div>
                    <div className="px-5 py-4">
                      <OAuthClientsPager
                        clients={oauthClients}
                        t={t}
                        onRevoke={(id) => setRevokeClientTarget(id)}
                        disabled={loading}
                        revokingClientId={revokingClientId}
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </PermissionChecker>

  );
};

export default OAuthServerSection;
