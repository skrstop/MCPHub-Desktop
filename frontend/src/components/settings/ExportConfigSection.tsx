import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { Check, Copy, Download, FileDown } from 'lucide-react';
import { useToast } from '@/contexts/ToastContext';
import { isTauri } from '@/utils/tauriClient';
import { PermissionChecker } from '@/components/PermissionChecker';
import { PERMISSIONS } from '@/constants/permissions';
import { SectionTitle } from '@/components/settings/SearchHighlight';

interface ExportConfigSectionProps {
  expanded: boolean;
  onToggle: () => void;
  exportMCPSettings: () => Promise<{ data: unknown }>;
}

/** 导出 MCP 设置分区：复制 / 下载当前配置 JSON 快照。 */
const ExportConfigSection: React.FC<ExportConfigSectionProps> = ({
  expanded,
  onToggle,
  exportMCPSettings,
}) => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [copiedConfig, setCopiedConfig] = useState(false);
  const [mcpSettingsJson, setMcpSettingsJson] = useState<string>('');

  const fetchMcpSettings = async () => {
    try {
      const result = await exportMCPSettings();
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
    if (expanded) {
      fetchMcpSettings();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded]);

  const handleCopyConfig = async () => {
    // v8 ignore next 1 — the copy button is disabled while the JSON is empty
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
    // v8 ignore next 1 — the download button is disabled while the JSON is empty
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
    <PermissionChecker permissions={PERMISSIONS.SETTINGS_EXPORT_CONFIG}>
      <div className="hub-card mb-6 overflow-hidden">
        <div
          className="flex justify-between items-center cursor-pointer transition-colors hover:bg-[var(--hub-surface-hover)] py-3 px-5"
          onClick={onToggle}
        >
          <div className="flex items-center gap-2.5">
            <FileDown size={15} className="text-[var(--hub-ink-2)]" />
            <h2 className="font-medium text-[var(--hub-ink)]"><SectionTitle text={t('settings.exportMcpSettings')} /></h2>
          </div>
          <span className="text-[var(--hub-ink-3)]">{expanded ? '−' : '+'}</span>
        </div>

        {expanded && (
          <div className="space-y-4 pb-4 px-6 pt-4 border-t border-[var(--hub-line-2)]">
            <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
              <div className="mb-4">
                <h3 className="font-medium text-gray-700">{t('settings.mcpSettingsJson')}</h3>
                <p className="text-sm text-gray-500">
                  {t('settings.mcpSettingsJsonDescription')}
                </p>
              </div>
              <div className="space-y-3">
                <div className="flex items-center gap-3">
                  <button
                    onClick={handleCopyConfig}
                    disabled={!mcpSettingsJson}
                    className="hub-btn primary"
                  >
                    {copiedConfig ? <Check size={16} /> : <Copy size={16} />}
                    {copiedConfig ? t('common.copied') : t('settings.copyToClipboard')}
                  </button>
                  <button
                    onClick={handleDownloadConfig}
                    disabled={!mcpSettingsJson}
                    className="hub-btn"
                  >
                    <Download size={16} />
                    {t('settings.downloadJson')}
                  </button>
                </div>
                {mcpSettingsJson && (
                  <div className="mt-3">
                    <pre className="p-4 rounded-md overflow-x-auto text-xs max-h-96" style={{ background: 'var(--hub-bg-2)', color: 'var(--hub-ink)' }}>
                      {mcpSettingsJson}
                    </pre>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </PermissionChecker>
  );
};
export default ExportConfigSection;
