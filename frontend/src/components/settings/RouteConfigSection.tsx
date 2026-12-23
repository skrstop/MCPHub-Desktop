import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ShieldCheck } from 'lucide-react';
import { Switch } from '@/components/ui/ToggleGroup';
import { useToast } from '@/contexts/ToastContext';
import { PermissionChecker } from '@/components/PermissionChecker';
import { PERMISSIONS } from '@/constants/permissions';
import { SectionTitle } from '@/components/settings/SearchHighlight';
import { isValidJsonBodyLimit } from '@/utils/jsonBodyLimit';

interface RoutingConfig {
  enableGlobalRoute: boolean;
  enableGroupNameRoute: boolean;
  skipAuth: boolean;
  multiUser: boolean;
  jsonBodyLimit: string | number;
  exposeHttp: boolean;
  mcpStrictValidation: boolean;
  httpPort: number;
}

interface RouteConfigSectionProps {
  expanded: boolean;
  onToggle: () => void;
  loading: boolean;
  routingConfig: RoutingConfig;
  tempRoutingConfig: { jsonBodyLimit: string; bearerAuthHeaderName: string };
  onTempRoutingConfigChange: (key: 'bearerAuthHeaderName' | 'jsonBodyLimit', value: string) => void;
  onRoutingConfigChange: (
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
  ) => Promise<unknown> | unknown;
  allowedCidrs: string[];
  updateAllowedCidrs: (cidrs: string[]) => Promise<unknown> | unknown;
}

/** 路由与网络分区：全局/分组路由、skipAuth、HTTP 服务、严格校验、CIDR 白名单。 */
const RouteConfigSection: React.FC<RouteConfigSectionProps> = ({
  expanded,
  onToggle,
  loading,
  routingConfig,
  tempRoutingConfig,
  onTempRoutingConfigChange,
  onRoutingConfigChange,
  allowedCidrs,
  updateAllowedCidrs,
}) => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  // #1711：红字只在有草稿且非法时出现（初次加载的空草稿不误报）；
  // 保存按钮的前置校验用完整规则（空串也拒）。
  const jsonBodyLimitDraft = tempRoutingConfig.jsonBodyLimit;
  const jsonBodyLimitInvalid =
    jsonBodyLimitDraft.trim() !== '' && !isValidJsonBodyLimit(jsonBodyLimitDraft);
  const [tempAllowedCidrs, setTempAllowedCidrs] = useState('');

  useEffect(() => {
    setTempAllowedCidrs(allowedCidrs.join('\n'));
  }, [allowedCidrs]);

  // Draft state for the HTTP port input: commit on blur instead of per
  // keystroke (per-keystroke commits flipped global loading + toasts and
  // bounced an intentionally-empty input back to the default).
  const [httpPortDraft, setHttpPortDraft] = useState(
    String(routingConfig?.httpPort ?? 23333),
  );
  useEffect(() => {
    setHttpPortDraft(String(routingConfig?.httpPort ?? 23333));
  }, [routingConfig?.httpPort]);

  return (
    <PermissionChecker permissions={PERMISSIONS.SETTINGS_ROUTE_CONFIG}>
      <div className="hub-card mb-6 overflow-hidden">
        <div
          className="flex justify-between items-center cursor-pointer transition-colors hover:bg-[var(--hub-surface-hover)] py-3 px-5"
          onClick={onToggle}
        >
          <div className="flex items-center gap-2.5">
            <ShieldCheck size={15} className="text-[var(--hub-ink-2)]" />
            <h2 className="font-medium text-[var(--hub-ink)]"><SectionTitle text={t('pages.settings.routeConfig')} /></h2>
          </div>
          <span className="text-[var(--hub-ink-3)]">{expanded ? '−' : '+'}</span>
        </div>

        {expanded && (
          <div className="space-y-4 pb-4 px-6 pt-4 border-t border-[var(--hub-line-2)]">
            <div className="flex items-center justify-between p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
              <div>
                <h3 className="font-medium text-gray-700">{t('settings.enableGlobalRoute')}</h3>
                <p className="text-sm text-gray-500">
                  {t('settings.enableGlobalRouteDescription')}
                </p>
              </div>
              <Switch
                disabled={loading}
                checked={routingConfig.enableGlobalRoute}
                onCheckedChange={(checked) =>
                  onRoutingConfigChange('enableGlobalRoute', checked)
                }
              />
            </div>

            <div className="flex items-center justify-between p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
              <div>
                <h3 className="font-medium text-gray-700">
                  {t('settings.enableGroupNameRoute')}
                </h3>
                <p className="text-sm text-gray-500">
                  {t('settings.enableGroupNameRouteDescription')}
                </p>
              </div>
              <Switch
                disabled={loading}
                checked={routingConfig.enableGroupNameRoute}
                onCheckedChange={(checked) =>
                  onRoutingConfigChange('enableGroupNameRoute', checked)
                }
              />
            </div>

            <div className="flex items-center justify-between p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
              <div>
                <h3 className="font-medium text-gray-700">{t('settings.skipAuth')}</h3>
                <p className="text-sm text-gray-500">{t('settings.skipAuthDescription')}</p>
              </div>
              <Switch
                disabled={loading}
                checked={routingConfig.skipAuth}
                onCheckedChange={(checked) => onRoutingConfigChange('skipAuth', checked)}
              />
            </div>

            <div className="flex items-center justify-between p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
              <div>
                <h3 className="font-medium text-gray-700">{t('settings.multiUser')}</h3>
                <p className="text-sm text-gray-500">{t('settings.multiUserDescription')}</p>
              </div>
              <Switch
                disabled={loading || routingConfig.skipAuth}
                checked={!routingConfig.skipAuth && routingConfig.multiUser}
                onCheckedChange={(checked) => onRoutingConfigChange('multiUser', checked)}
              />
            </div>

            <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
              <div className="mb-2">
                <h3 className="font-medium text-gray-700">{t('settings.jsonBodyLimit')}</h3>
                <p className="text-sm text-gray-500">{t('settings.jsonBodyLimitDescription')}</p>
              </div>
              <div className="flex items-center gap-3">
                <input
                  type="text"
                  value={tempRoutingConfig.jsonBodyLimit}
                  onChange={(e) => onTempRoutingConfigChange('jsonBodyLimit', e.target.value)}
                  placeholder={t('settings.jsonBodyLimitPlaceholder')}
                  className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                  disabled={loading}
                />
                {jsonBodyLimitInvalid && (
                  <p className="mt-1 text-xs text-[var(--hub-err)]">{t('settings.jsonBodyLimitInvalid')}</p>
                )}
                <button
                  onClick={() => {
                    if (!isValidJsonBodyLimit(jsonBodyLimitDraft)) {
                      showToast(t('settings.jsonBodyLimitInvalid'), 'error');
                      return;
                    }
                    void onRoutingConfigChange('jsonBodyLimit', jsonBodyLimitDraft);
                  }}
                  disabled={loading}
                  className="hub-btn primary"
                >
                  {t('common.save')}
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
              <div>
                <h3 className="font-medium text-gray-700">{t('settings.exposeHttp', '启用 HTTP 服务')}</h3>
                <p className="text-sm text-gray-500">{t('settings.exposeHttpDescription', '启用后，MCP 服务将通过 HTTP 暴露给外部客户端')}</p>
              </div>
              <Switch
                disabled={loading}
                checked={routingConfig.exposeHttp}
                onCheckedChange={(checked) => onRoutingConfigChange('exposeHttp', checked)}
              />
            </div>

            <div className="flex items-center justify-between p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
              <div>
                <h3 className="font-medium text-gray-700">{t('settings.mcpStrictValidation', '严格协议校验')}</h3>
                <p className="text-sm text-gray-500">{t('settings.mcpStrictValidationDescription', '开启后按 MCP 规范严格校验请求头与参数；默认关闭，宽容不完整请求以兼容未跟进新规范的客户端')}</p>
              </div>
              <Switch
                disabled={loading}
                checked={routingConfig.mcpStrictValidation}
                onCheckedChange={(checked) => onRoutingConfigChange('mcpStrictValidation', checked)}
              />
            </div>

            <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
              <div className="mb-2">
                <h3 className="font-medium text-gray-700">{t('settings.httpPort', 'HTTP 服务端口')}</h3>
                <p className="text-sm text-gray-500">{t('settings.httpPortDescription', 'MCP HTTP 服务监听端口，修改后需重启应用生效')}</p>
              </div>
              <div className="flex items-center gap-3">
                <input
                  type="number"
                  value={httpPortDraft}
                  onChange={(e) => setHttpPortDraft(e.target.value)}
                  onBlur={() => {
                    // Commit on blur (not per keystroke): every commit
                    // flips global `loading` + toasts, and `|| 23333`
                    // bounced an intentionally-empty input back. Validate
                    // the range explicitly — min/max attrs are hints only.
                    const n = parseInt(httpPortDraft, 10);
                    if (Number.isFinite(n) && n >= 1024 && n <= 65535) {
                      if (n !== routingConfig.httpPort) {
                        onRoutingConfigChange('httpPort', n);
                      }
                    } else {
                      setHttpPortDraft(String(routingConfig.httpPort));
                      showToast(t('settings.httpPortInvalid', '端口需在 1024–65535 之间'), 'error');
                    }
                  }}
                  placeholder="23333"
                  min="1024"
                  max="65535"
                  className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                  disabled={loading}
                />
              </div>
              <p className="text-xs text-amber-600 mt-2">
                ⚠️ {t('settings.httpPortWarning', '修改端口后需要重启应用才能生效')}
              </p>
            </div>

            {/* 允许访问的上游 CIDR 范围（安全配置子项，桌面语义）：无身份
                判断，管理员与免登录模式均可编辑，调用时只看配置。留空 =
                允许全部（默认）；非空 = 内网段默认拦截、列表内放行。 */}
            <div className="rounded-lg p-4 bg-gray-50 dark:bg-[var(--hub-item)]">
              <h3 className="font-medium text-gray-900 dark:text-gray-100 mb-3 flex items-center gap-2">
                <ShieldCheck size={15} className="text-[var(--hub-ink-2)]" />
                {t('settings.allowedCidrs')}
              </h3>
              <div className="space-y-3">
                <p className="text-sm text-[var(--hub-ink-2)]">{t('settings.allowedCidrsDescription')}</p>
                <textarea
                  id="allowed-cidrs"
                  value={tempAllowedCidrs}
                  onChange={(event) => setTempAllowedCidrs(event.target.value)}
                  placeholder={'192.168.1.0/24\nfd00::/64'}
                  rows={4}
                  disabled={loading}
                  className="block w-full py-2 px-3 border border-gray-300 rounded-md form-input font-mono"
                />
                <button
                  className="hub-btn primary"
                  disabled={loading}
                  onClick={() => updateAllowedCidrs(tempAllowedCidrs.split(/\s+/).filter(Boolean))}
                >
                  {t('common.save')}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </PermissionChecker>
  );
};
export default RouteConfigSection;
