import React from 'react';
import { useSettingsDraft } from '@/hooks/useSettingsDraft';
import { useTranslation } from 'react-i18next';
import { Cloud } from 'lucide-react';
import { isTauri } from '@/utils/tauriClient';
import { PermissionChecker } from '@/components/PermissionChecker';
import { PERMISSIONS } from '@/constants/permissions';
import { SectionTitle } from '@/components/settings/SearchHighlight';

interface McpRouterSectionProps {
  expanded: boolean;
  onToggle: () => void;
  loading: boolean;
  mcpRouterConfig: { apiKey: string; referer: string; title: string; baseUrl: string };
  updateMCPRouterConfig: (
    key: 'apiKey' | 'referer' | 'title' | 'baseUrl',
    value: string,
  ) => Promise<unknown> | unknown;
}

type McpRouterField = 'apiKey' | 'referer' | 'title' | 'baseUrl';

/** MCPRouter 配置分区（web 模式专属，桌面端隐藏）。 */
const McpRouterSection: React.FC<McpRouterSectionProps> = ({
  expanded,
  onToggle,
  loading,
  mcpRouterConfig,
  updateMCPRouterConfig,
}) => {
  const { t } = useTranslation();
  const draft = useSettingsDraft<Record<McpRouterField, string>>({
    apiKey: mcpRouterConfig.apiKey || '',
    referer: mcpRouterConfig.referer || 'https://www.mcphub.app',
    title: mcpRouterConfig.title || 'MCPHub',
    baseUrl: mcpRouterConfig.baseUrl || 'https://api.mcprouter.to/v1',
  });

  const handleChange = (key: McpRouterField, value: string) => {
    draft.setField(key, value);
  };

  const save = async (key: McpRouterField) => {
    const epoch = draft.beginSave();
    const ok = await updateMCPRouterConfig(key, draft.values[key]);
    // 保存失败不清草稿：输入保留，用户可重试（对齐 OAuth 分区字段级保存语义）；
    // 成功也只清本字段草稿——另一字段的未保存编辑不能被冲掉
    if (ok !== false) draft.commitFields([key], epoch);
  };

  if (isTauri()) return null;

  return (
    <PermissionChecker permissions={PERMISSIONS.SETTINGS_INSTALL_CONFIG}>
      <div className="hub-card mb-6 overflow-hidden">
        <div
          className="flex justify-between items-center cursor-pointer transition-colors hover:bg-[var(--hub-surface-hover)] py-3 px-5"
          onClick={onToggle}
        >
          <div className="flex items-center gap-2.5">
            <Cloud size={15} className="text-[var(--hub-ink-2)]" />
            <h2 className="font-medium text-[var(--hub-ink)]"><SectionTitle titleKey='settings.mcpRouterConfig' text={t('settings.mcpRouterConfig')} /></h2>
          </div>
          <span className="text-[var(--hub-ink-3)]">{expanded ? '−' : '+'}</span>
        </div>

        {expanded && (
          <div className="space-y-4 pb-4 px-6 pt-4 border-t border-[var(--hub-line-2)]">
            <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
              <div className="mb-2">
                <h3 className="font-medium text-gray-700">{t('settings.mcpRouterApiKey')}</h3>
                <p className="text-sm text-gray-500">
                  {t('settings.mcpRouterApiKeyDescription')}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <input
                  type="password"
                  value={draft.values.apiKey}
                  onChange={(e) => handleChange('apiKey', e.target.value)}
                  placeholder={t('settings.mcpRouterApiKeyPlaceholder')}
                  className="flex-1 mt-1 block w-full py-2 px-3 border rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm border-gray-300 form-input"
                  disabled={loading}
                />
                <button
                  onClick={() => save('apiKey')}
                  disabled={loading}
                  className="hub-btn primary"
                >
                  {t('common.save')}
                </button>
              </div>
            </div>

            <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
              <div className="mb-2">
                <h3 className="font-medium text-gray-700">{t('settings.mcpRouterBaseUrl')}</h3>
                <p className="text-sm text-gray-500">
                  {t('settings.mcpRouterBaseUrlDescription')}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <input
                  type="text"
                  value={draft.values.baseUrl}
                  onChange={(e) => handleChange('baseUrl', e.target.value)}
                  placeholder={t('settings.mcpRouterBaseUrlPlaceholder')}
                  className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                  disabled={loading}
                />
                <button
                  onClick={() => save('baseUrl')}
                  disabled={loading}
                  className="hub-btn primary"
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

export default McpRouterSection;
