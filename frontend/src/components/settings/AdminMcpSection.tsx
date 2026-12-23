import { useState } from 'react';
import { Switch } from '@/components/ui/ToggleGroup';
import { useTranslation } from 'react-i18next';
import { SectionCard } from '@/components/server-form/FormPrimitives';
import { useSettings } from '@/contexts/SettingsContext';
import { useToast } from '@/contexts/ToastContext';
import { copyText } from '@/utils/clipboard';

/** 设置页 Admin MCP 端点分区（注册表驱动；文档性只读 + 开关联动保存）。 */
export const AdminMcpSection: React.FC = () => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const settings = useSettings();
  const { routingConfig } = settings;
  // 测试/部分 mock 下 context 可能缺 adminMcp 字段：解构兜底默认值。
  const { enabled = false, readOnly = true, envOverridden = false } = settings.adminMcpConfig ?? {};
  const updateAdminMcpConfig =
    settings.updateAdminMcpConfig ?? (async () => false);
  const { httpPort, skipAuth } = routingConfig;
  const [saving, setSaving] = useState(false);
  const endpoint = `http://127.0.0.1:${httpPort}/mcp-admin`;

  const handleCopy = async () => {
    const ok = await copyText(endpoint);
    showToast(ok ? t('common.copied') : t('common.copyFailed'));
  };

  const handleToggle = async (patch: { enabled?: boolean; readOnly?: boolean }) => {
    setSaving(true);
    try {
      await updateAdminMcpConfig(patch);
    } finally {
      setSaving(false);
    }
  };

  return (
    <SectionCard
      title={t('settings.adminMcp.title')}
      description={t('settings.adminMcp.description')}
    >
      {skipAuth && (
        <div
          className="rounded-md p-3 text-xs"
          style={{ border: '1px solid var(--hub-warn, #b45309)', color: 'var(--hub-warn, #b45309)' }}
        >
          {t('settings.adminMcp.skipAuthWarning')}
        </div>
      )}
      <div className="flex items-center justify-between gap-4">
        <div>
          <div className="text-sm font-medium">{t('settings.adminMcp.enabled')}</div>
          <div className="hub-sub text-xs">{t('settings.adminMcp.enabledDescription')}</div>
        </div>
        <Switch
          disabled={saving || envOverridden === true}
          checked={enabled}
          onCheckedChange={(checked) => void handleToggle({ enabled: checked })}
        />
      </div>
      <div className="flex items-center justify-between gap-4">
        <div>
          <div className="text-sm font-medium">{t('settings.adminMcp.readOnly')}</div>
          <div className="hub-sub text-xs">{t('settings.adminMcp.readOnlyDescription')}</div>
        </div>
        <Switch
          disabled={saving || !enabled}
          checked={readOnly}
          onCheckedChange={(checked) => void handleToggle({ readOnly: checked })}
        />
      </div>
      <div className="flex items-center gap-2">
        <span className="text-sm">{t('settings.adminMcp.endpoint')}</span>
        <input className="hub-input flex-1" readOnly value={endpoint} />
        <button className="hub-btn sm" onClick={() => void handleCopy()}>
          {t('settings.adminMcp.copyEndpoint')}
        </button>
      </div>
      {envOverridden === true && (
        <div className="hub-sub text-xs">{t('settings.adminMcp.envOverridden')}</div>
      )}
      <div className="hub-sub text-xs">{t('settings.adminMcp.isolation')}</div>
      <div className="hub-sub text-xs">{t('settings.adminMcp.credentials')}</div>
    </SectionCard>
  );
};

export default AdminMcpSection;
