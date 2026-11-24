import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { emit } from '@tauri-apps/api/event';
import { Package, RefreshCw } from 'lucide-react';
import RuntimeVersionManager from '@/components/RuntimeVersionManager';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { useToast } from '@/contexts/ToastContext';
import { isTauri } from '@/utils/tauriClient';
import { apiPost } from '@/utils/fetchInterceptor';
import { PermissionChecker } from '@/components/PermissionChecker';
import { PERMISSIONS } from '@/constants/permissions';
import { SectionTitle } from '@/components/settings/SearchHighlight';

export interface InstallConfigDraft {
  pythonIndexUrl: string;
  npmRegistry: string;
  baseUrl: string;
}

type InstallConfigField = 'pythonIndexUrl' | 'npmRegistry' | 'baseUrl';

interface InstallConfigSectionProps {
  expanded: boolean;
  onToggle: () => void;
  loading: boolean;
  installConfig: InstallConfigDraft;
  onChange: (key: InstallConfigField, value: string) => void;
  onSave: (key: InstallConfigField) => Promise<void> | void;
}

/** 安装配置分区：包镜像源 + Node/Python 运行时版本管理 + 运行缓存清理。 */
const InstallConfigSection: React.FC<InstallConfigSectionProps> = ({
  expanded,
  onToggle,
  loading,
  installConfig,
  onChange,
  onSave,
}) => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [isClearingCache, setIsClearingCache] = useState(false);
  const [showClearCacheDialog, setShowClearCacheDialog] = useState(false);

  const handleClearCache = async () => {
    setIsClearingCache(true);
    try {
      const result = await apiPost<{
        success: boolean;
        message?: string;
        results?: Record<string, { status: string; message?: string }>;
      }>('/cache/clear', {});

      if (!result || !result.success) {
        showToast(result?.message || t('settings.clearCacheError') || 'Failed to clear cache', 'error');
        return;
      }

      // Build a summary message from per-runner results
      const results = result.results || {};
      const parts: string[] = [];
      for (const [runner, info] of Object.entries(results)) {
        if (info.status === 'cleared') {
          parts.push(`${runner}: ✓`);
        } else if (info.status === 'skipped') {
          parts.push(`${runner}: ${t('settings.clearCacheSkipped') || 'skipped'}`);
        } else {
          parts.push(`${runner}: ✗ ${info.message || ''}`);
        }
      }

      const summary = parts.length > 0 ? parts.join(', ') : t('settings.clearCacheSuccess');
      showToast(summary, 'success');

      // Notify RuntimeVersionManager to refresh version lists.
      // The Tauri event API throws on web, which would land in the catch
      // below and show a spurious "clear failed" toast after a success.
      if (isTauri()) emit('cache://cleared');
    } catch (err) {
      console.error('Failed to clear cache:', err);
      showToast(t('settings.clearCacheError') || 'Failed to clear cache', 'error');
    } finally {
      setIsClearingCache(false);
    }
  };

  return (
    <PermissionChecker permissions={PERMISSIONS.SETTINGS_INSTALL_CONFIG}>
      <div className="hub-card mb-6 overflow-hidden">
        <div
          className="flex justify-between items-center cursor-pointer transition-colors hover:bg-[var(--hub-surface-hover)] py-3 px-5"
          onClick={onToggle}
        >
          <div className="flex items-center gap-2.5">
            <Package size={15} className="text-[var(--hub-ink-2)]" />
            <h2 className="font-medium text-[var(--hub-ink)]"><SectionTitle titleKey='settings.installConfig' text={t('settings.installConfig')} /></h2>
          </div>
          <span className="text-[var(--hub-ink-3)]">{expanded ? '−' : '+'}</span>
        </div>

        {expanded && (
          <div className="space-y-4 pb-4 px-6 pt-4 border-t border-[var(--hub-line-2)]">
            {/* Base URL hidden in desktop client - port is configured in route config */}
            <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
              <div className="mb-2">
                <h3 className="font-medium text-gray-700">{t('settings.pythonIndexUrl')}</h3>
                <p className="text-sm text-gray-500">{t('settings.pythonIndexUrlDescription')}</p>
              </div>
              <div className="flex items-center gap-3">
                <input
                  type="text"
                  value={installConfig.pythonIndexUrl}
                  onChange={(e) => onChange('pythonIndexUrl', e.target.value)}
                  placeholder={t('settings.pythonIndexUrlPlaceholder')}
                  className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                  disabled={loading}
                />
                <button
                  onClick={() => onSave('pythonIndexUrl')}
                  disabled={loading}
                  className="hub-btn primary"
                >
                  {t('common.save')}
                </button>
              </div>
            </div>

            <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
              <div className="mb-2">
                <h3 className="font-medium text-gray-700">{t('settings.npmRegistry')}</h3>
                <p className="text-sm text-gray-500">{t('settings.npmRegistryDescription')}</p>
              </div>
              <div className="flex items-center gap-3">
                <input
                  type="text"
                  value={installConfig.npmRegistry}
                  onChange={(e) => onChange('npmRegistry', e.target.value)}
                  placeholder={t('settings.npmRegistryPlaceholder')}
                  className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                  disabled={loading}
                />
                <button
                  onClick={() => onSave('npmRegistry')}
                  disabled={loading}
                  className="hub-btn primary"
                >
                  {t('common.save')}
                </button>
              </div>
            </div>

            {/* Node.js Runtime Version */}
            <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
              <div className="mb-2">
                <h3 className="font-medium text-gray-700">{t('settings.nodeVersion', 'Node.js Version')}</h3>
                <p className="text-sm text-gray-500">{t('settings.nodeVersionDescription', 'Select or install a specific Node.js version for running MCP servers')}</p>
              </div>
              <RuntimeVersionManager runtime="node" />
            </div>

            {/* Python Runtime Version */}
            <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
              <div className="mb-2">
                <h3 className="font-medium text-gray-700">{t('settings.pythonVersion', 'Python Version')}</h3>
                <p className="text-sm text-gray-500">{t('settings.pythonVersionDescription', 'Select or install a specific Python version for running MCP servers')}</p>
              </div>
              <RuntimeVersionManager runtime="python" />
            </div>

            {/* Clear runner caches */}
            <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
              <div className="mb-2">
                <h3 className="font-medium text-gray-700">{t('settings.clearCache')}</h3>
                <p className="text-sm text-gray-500">{t('settings.clearCacheDescription')}</p>
              </div>
              <button
                onClick={() => setShowClearCacheDialog(true)}
                disabled={loading || isClearingCache}
                className="hub-btn primary flex items-center gap-2"
              >
                <RefreshCw size={14} className={isClearingCache ? 'animate-spin' : ''} />
                {isClearingCache ? t('settings.clearingCache') || 'Clearing...' : t('settings.clearCache')}
              </button>
            </div>
          </div>
        )}
      </div>

      <ConfirmDialog
        isOpen={showClearCacheDialog}
        onClose={() => setShowClearCacheDialog(false)}
        onConfirm={() => {
          setShowClearCacheDialog(false);
          handleClearCache();
        }}
        title={t('settings.clearCache')}
        message={t('settings.clearCacheConfirm') || 'This will clear the npm and uv package caches. Servers may need to re-download packages on next start.'}
        confirmText={t('settings.clearCache')}
        variant="warning"
      />
    </PermissionChecker>
  );
};

export default InstallConfigSection;
