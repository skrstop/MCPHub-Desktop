import React from 'react';
import { useSettingsDraft } from '@/hooks/useSettingsDraft';
import { useTranslation } from 'react-i18next';
import { Select } from '@/components/ui/Select';
import { FileText } from 'lucide-react';
import { Switch } from '@/components/ui/ToggleGroup';
import { useToast } from '@/contexts/ToastContext';
import { PermissionChecker } from '@/components/PermissionChecker';
import { PERMISSIONS } from '@/constants/permissions';
import { SectionTitle } from '@/components/settings/SearchHighlight';

interface ToolResultCompressionConfig {
  enabled: boolean;
  minTokens: number;
  maxOutputTokens: number;
  strategy: 'auto' | 'json' | 'log' | 'search' | 'diff' | 'text';
  binaryPayloadMaxTokens: number;
  excludedServers: string[];
}

interface ToolResultCompressionSectionProps {
  expanded: boolean;
  onToggle: () => void;
  loading: boolean;
  config: ToolResultCompressionConfig;
  updateConfig: (
    key:
      | 'enabled'
      | 'minTokens'
      | 'maxOutputTokens'
      | 'strategy'
      | 'binaryPayloadMaxTokens'
      | 'excludedServers',
    value: unknown,
  ) => Promise<unknown> | unknown;
  updateConfigBatch: (updates: Record<string, unknown>) => Promise<unknown> | unknown;
}

/** 工具结果压缩分区（桌面/web 共用；配置经 /system-config 通用合并持久化）。 */
const ToolResultCompressionSection: React.FC<ToolResultCompressionSectionProps> = ({
  expanded,
  onToggle,
  loading,
  config,
  updateConfig,
  updateConfigBatch,
}) => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const draft = useSettingsDraft<{
    minTokens: string;
    maxOutputTokens: string;
    strategy: 'auto' | 'json' | 'log' | 'search' | 'diff' | 'text';
    binaryPayloadMaxTokens: string;
    excludedServers: string;
  }>({
    minTokens: String(config.minTokens || 2000),
    maxOutputTokens: String(config.maxOutputTokens || 1200),
    strategy: config.strategy || 'auto',
    binaryPayloadMaxTokens: String(config.binaryPayloadMaxTokens || 25000),
    excludedServers: (config.excludedServers || []).join(', '),
  });

  const parsePositiveIntegerSetting = (value: string, label: string): number | null => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      showToast(t('settings.mustBePositiveNumber', { label }), 'error');
      return null;
    }
    return Math.floor(parsed);
  };

  const handleConfigChange = (
    key: 'minTokens' | 'maxOutputTokens' | 'strategy' | 'binaryPayloadMaxTokens' | 'excludedServers',
    value: string,
  ) => {
    draft.setField(key, value as any);
  };

  const handleEnabledChange = async (value: boolean) => {
    await updateConfig('enabled', value);
  };

  const handleSaveConfig = async () => {
    const minTokens = parsePositiveIntegerSetting(
      draft.values.minTokens,
      t('settings.toolResultCompressionMinTokens') || 'Minimum tokens',
    );
    if (minTokens === null) return;

    const maxOutputTokens = parsePositiveIntegerSetting(
      draft.values.maxOutputTokens,
      t('settings.toolResultCompressionMaxOutputTokens') || 'Output token budget',
    );
    if (maxOutputTokens === null) return;

    const binaryPayloadMaxTokens = parsePositiveIntegerSetting(
      draft.values.binaryPayloadMaxTokens,
      t('settings.toolResultCompressionBinaryPayloadMaxTokens') || 'Binary payload limit',
    );
    if (binaryPayloadMaxTokens === null) return;

    // excludedServers：逗号分隔 → trim / 去空 / 去重 / 截 200（与 Rust normalize 同规则）。
    const excludedServers = Array.from(
      new Set(
        draft.values.excludedServers
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s.length > 0),
      ),
    ).slice(0, 200);

    const updates: any = {};
    if (minTokens !== config.minTokens) {
      updates.minTokens = minTokens;
    }
    if (maxOutputTokens !== config.maxOutputTokens) {
      updates.maxOutputTokens = maxOutputTokens;
    }
    if (draft.values.strategy !== config.strategy) {
      updates.strategy = draft.values.strategy;
    }
    if (binaryPayloadMaxTokens !== config.binaryPayloadMaxTokens) {
      updates.binaryPayloadMaxTokens = binaryPayloadMaxTokens;
    }
    if (JSON.stringify(excludedServers) !== JSON.stringify(config.excludedServers || [])) {
      updates.excludedServers = excludedServers;
    }

    if (Object.keys(updates).length > 0) {
      const epoch = draft.beginSave();
      const ok = await updateConfigBatch(updates);
      if (ok === false) return; // 保存失败不清草稿
      draft.commit({
        minTokens: String(minTokens),
        maxOutputTokens: String(maxOutputTokens),
        strategy: draft.values.strategy,
        binaryPayloadMaxTokens: String(binaryPayloadMaxTokens),
        excludedServers: excludedServers.join(', '),
      }, epoch);
    } else {
      showToast(t('settings.noChanges') || 'No changes to save', 'info');
    }
  };

  return (
    <PermissionChecker permissions={PERMISSIONS.SETTINGS_SMART_ROUTING}>
      <div className="hub-card mb-6 overflow-hidden">
        <div
          className="flex justify-between items-center cursor-pointer transition-colors hover:bg-[var(--hub-surface-hover)] px-6 py-3"
          onClick={onToggle}
        >
          <div className="flex items-center gap-2.5">
            <FileText size={15} className="text-[var(--hub-ink-2)]" />
            <h2 className="font-medium text-[var(--hub-ink)]">
              <SectionTitle text={t('settings.toolResultCompressionTitle') || 'Tool Result Compression'} />
            </h2>
            <span
              className="hub-status ml-2"
              data-state={config.enabled ? 'on' : 'off'}
            >
              <span
                className="hub-dot"
                style={{
                  background: config.enabled ? 'var(--hub-ok)' : 'var(--hub-ink-3)',
                  boxShadow: config.enabled
                    ? '0 0 0 3px oklch(0.66 0.15 145 / 0.15)'
                    : 'none',
                }}
              />
              <span
                style={{
                  color: config.enabled ? 'oklch(0.4 0.13 145)' : 'var(--hub-ink-3)',
                  fontSize: 12,
                }}
              >
                {config.enabled ? t('common.active') : t('common.inactive')}
              </span>
            </span>
          </div>
          <span className="text-[var(--hub-ink-3)]">{expanded ? '−' : '+'}</span>
        </div>

        {expanded && (
          <div className="px-6 py-5 border-t border-[var(--hub-line-2)]">
            <div
              className="flex items-center justify-between mb-4"
              style={{
                padding: '12px 14px',
                border: '1px solid var(--hub-line)',
                borderRadius: 8,
                background: 'var(--hub-item)',
              }}
            >
              <div>
                <h3 className="font-medium" style={{ color: 'var(--hub-ink)', fontSize: 13 }}>
                  {t('settings.toolResultCompressionEnable') || 'Enable compression'}
                </h3>
                <p style={{ fontSize: 12, color: 'var(--hub-ink-3)' }}>
                  {t('settings.toolResultCompressionDescription') ||
                    'Reduce large text tool outputs before they reach MCP clients. Changes apply to the next tool call.'}
                </p>
              </div>
              <Switch
                disabled={loading}
                checked={config.enabled}
                onCheckedChange={(checked) => handleEnabledChange(checked)}
              />
            </div>

            <div className="space-y-3">
              <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                <div className="mb-2">
                  <h3 className="font-medium text-gray-700">
                    {t('settings.toolResultCompressionStrategy') || 'Strategy'}
                  </h3>
                  <p className="text-xs text-gray-500 mt-1">
                    {t('settings.toolResultCompressionStrategyDescription') ||
                      'Auto detects JSON, logs, search output, diffs, and plain text.'}
                  </p>
                </div>
                <Select
                  className="w-full"
                  value={draft.values.strategy}
                  onChange={(nextValue) => handleConfigChange('strategy', nextValue as any)}
                  disabled={loading}
                  options={[
                    { value: 'auto', label: t('settings.toolResultCompressionAuto') },
                    { value: 'json', label: 'JSON' },
                    { value: 'log', label: t('settings.toolResultCompressionLog') },
                    { value: 'search', label: t('settings.toolResultCompressionSearch') },
                    { value: 'diff', label: t('settings.toolResultCompressionDiff') },
                    { value: 'text', label: t('settings.toolResultCompressionText') },
                  ]}
                />
              </div>

              <div className="grid gap-3 md:grid-cols-2">
                <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                  <div className="mb-2">
                    <h3 className="font-medium text-gray-700">
                      {t('settings.toolResultCompressionMinTokens') || 'Minimum tokens'}
                    </h3>
                    <p className="text-xs text-gray-500 mt-1">
                      {t('settings.toolResultCompressionMinTokensDescription') ||
                        'Only compress text blocks at or above this size.'}
                    </p>
                  </div>
                  <input
                    type="number"
                    min="1"
                    value={draft.values.minTokens}
                    onChange={(e) => handleConfigChange('minTokens', e.target.value)}
                    className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                    disabled={loading}
                  />
                </div>

                <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                  <div className="mb-2">
                    <h3 className="font-medium text-gray-700">
                      {t('settings.toolResultCompressionMaxOutputTokens') ||
                        'Output token budget'}
                    </h3>
                    <p className="text-xs text-gray-500 mt-1">
                      {t('settings.toolResultCompressionMaxOutputTokensDescription') ||
                        'Target maximum tokens for each compressed text block.'}
                    </p>
                  </div>
                  <input
                    type="number"
                    min="1"
                    value={draft.values.maxOutputTokens}
                    onChange={(e) => handleConfigChange('maxOutputTokens', e.target.value)}
                    className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                    disabled={loading}
                  />
                </div>

                <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                  <div className="mb-2">
                    <h3 className="font-medium text-gray-700">
                      {t('settings.toolResultCompressionBinaryPayloadMaxTokens') ||
                        'Binary payload limit'}
                    </h3>
                    <p className="text-xs text-gray-500 mt-1">
                      {t('settings.toolResultCompressionBinaryPayloadMaxTokensDescription') ||
                        'Encoded binary payloads above this token count are refused, never cut.'}
                    </p>
                  </div>
                  <input
                    type="number"
                    min="1"
                    value={draft.values.binaryPayloadMaxTokens}
                    onChange={(e) => handleConfigChange('binaryPayloadMaxTokens', e.target.value)}
                    className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                    disabled={loading}
                  />
                </div>
              </div>

              <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                <div className="mb-2">
                  <h3 className="font-medium text-gray-700">
                    {t('settings.toolResultCompressionExcludedServers') || 'Excluded servers'}
                  </h3>
                  <p className="text-xs text-gray-500 mt-1">
                    {t('settings.toolResultCompressionExcludedServersDescription') ||
                      'Comma-separated server names whose tool results are never compressed.'}
                  </p>
                </div>
                <input
                  type="text"
                  value={draft.values.excludedServers}
                  onChange={(e) => handleConfigChange('excludedServers', e.target.value)}
                  className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                  disabled={loading}
                />
              </div>
            </div>

            <div className="flex justify-end pt-4">
              <button
                onClick={handleSaveConfig}
                disabled={loading}
                className="hub-btn primary"
              >
                {t('common.save')}
              </button>
            </div>
          </div>
        )}
      </div>
    </PermissionChecker>
  );
};

export default ToolResultCompressionSection;
