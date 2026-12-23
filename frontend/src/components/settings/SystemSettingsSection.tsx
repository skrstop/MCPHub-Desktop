import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SlidersHorizontal } from 'lucide-react';
import { Switch } from '@/components/ui/ToggleGroup';
import { useBranding } from '@/contexts/BrandingContext';
import { useToast } from '@/contexts/ToastContext';
import { apiPut } from '@/utils/fetchInterceptor';
import { useSettingsDraft } from '@/hooks/useSettingsDraft';
import { PermissionChecker } from '@/components/PermissionChecker';
import { PERMISSIONS } from '@/constants/permissions';
import { SectionTitle } from '@/components/settings/SearchHighlight';
import BrandingAssetsControl from '@/components/settings/BrandingAssetsControl';

interface SystemSettingsSectionProps {
  loading: boolean;
  expanded: boolean;
  onToggle: () => void;
  enableSessionRebuild: boolean;
  onUpdateSessionRebuild: (enabled: boolean) => Promise<unknown> | unknown;
  storeToolPayload: boolean;
  onUpdateStoreToolPayload: (enabled: boolean) => Promise<unknown> | unknown;
  nameSeparator: string;
  onUpdateNameSeparator: (value: string) => Promise<unknown> | unknown;
}

/** 系统设置分区：控制台名称 / 工具名分隔符 / 会话重建 / 活动日志载荷。 */
const SystemSettingsSection: React.FC<SystemSettingsSectionProps> = ({
  loading,
  expanded,
  onToggle,
  enableSessionRebuild,
  onUpdateSessionRebuild,
  storeToolPayload,
  onUpdateStoreToolPayload,
  nameSeparator,
  onUpdateNameSeparator,
}) => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const { dashboardName, setDashboardName } = useBranding();
  const [tempDashboardName, setTempDashboardName] = useState(dashboardName);
  const [savingDashboardName, setSavingDashboardName] = useState(false);
  const separatorDraft = useSettingsDraft<{ value: string }>({ value: nameSeparator });
  const tempNameSeparator = separatorDraft.values.value;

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

  const saveNameSeparator = async () => {
    const epoch = separatorDraft.beginSave();
    const ok = await onUpdateNameSeparator(tempNameSeparator);
    // 保存失败不清草稿：输入保留，用户可重试
    if (ok !== false) separatorDraft.commit({ value: tempNameSeparator }, epoch);
  };

  return (
    <PermissionChecker permissions={PERMISSIONS.SETTINGS_SYSTEM_CONFIG}>
      <div className="hub-card mb-6 overflow-hidden">
        <div
          className="flex justify-between items-center cursor-pointer transition-colors hover:bg-[var(--hub-surface-hover)] py-3 px-5"
          onClick={onToggle}
        >
          <div className="flex items-center gap-2.5">
            <SlidersHorizontal size={15} className="text-[var(--hub-ink-2)]" />
            <h2 className="font-medium text-[var(--hub-ink)]"><SectionTitle text={t('settings.systemSettings')} /></h2>
          </div>
          <span className="text-[var(--hub-ink-3)]">{expanded ? '−' : '+'}</span>
        </div>

        {expanded && (
          <div className="space-y-4 pb-4 px-6 pt-4 border-t border-[var(--hub-line-2)]">
            <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
              <label htmlFor="dashboard-name" className="block font-medium text-gray-700">
                {t('settings.dashboardName')}
              </label>
              <p id="dashboard-name-description" className="text-sm text-gray-500 mb-2">
                {t('settings.dashboardNameDescription')}
              </p>
              <div className="flex items-center gap-3">
                <input
                  id="dashboard-name"
                  aria-describedby="dashboard-name-description"
                  value={tempDashboardName}
                  onChange={(e) => setTempDashboardName(e.target.value)}
                  maxLength={100}
                  placeholder={t('app.title')}
                  disabled={savingDashboardName}
                  className="flex-1 min-w-0 py-2 px-3 border border-gray-300 rounded-md form-input"
                />
                <button
                  onClick={saveDashboardName}
                  disabled={savingDashboardName}
                  className="hub-btn primary"
                >
                  {t('common.save')}
                </button>
              </div>
            </div>
            <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
              <div className="mb-2">
                <h3 className="font-medium text-gray-700">{t('settings.nameSeparatorLabel')}</h3>
                <p className="text-sm text-gray-500">{t('settings.nameSeparatorDescription')}</p>
              </div>
              <div className="flex items-center gap-3">
                <input
                  type="text"
                  value={tempNameSeparator}
                  onChange={(e) => separatorDraft.setField('value', e.target.value)}
                  placeholder="-"
                  className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                  disabled={loading}
                  maxLength={5}
                />
                <button
                  onClick={saveNameSeparator}
                  disabled={loading}
                  className="hub-btn primary"
                >
                  {t('common.save')}
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
              <div>
                <h3 className="font-medium text-gray-700">
                  {t('settings.enableSessionRebuild')}
                </h3>
                <p className="text-sm text-gray-500">
                  {t('settings.enableSessionRebuildDescription')}
                </p>
              </div>
              <Switch
                disabled={loading}
                checked={enableSessionRebuild}
                onCheckedChange={(checked) => onUpdateSessionRebuild(checked)}
              />
            </div>

            <div className="flex items-center justify-between p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
              <div>
                <h3 className="font-medium text-gray-700">
                  {t('settings.storeToolPayload')}
                </h3>
                <p className="text-sm text-gray-500">
                  {t('settings.storeToolPayloadDescription')}
                </p>
              </div>
              <Switch
                disabled={loading}
                checked={storeToolPayload}
                onCheckedChange={(checked) => onUpdateStoreToolPayload(checked)}
              />
            </div>

            {/* 上游 #1840：品牌自定义 logo/favicon */}
            <BrandingAssetsControl />
          </div>
        )}
      </div>
    </PermissionChecker>
  );
};
export default SystemSettingsSection;
