import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyRound, Plus, Trash2, Copy } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { useToast } from '@/contexts/ToastContext';

interface CredentialBinding {
  id: string;
  username: string;
  serverName: string;
  credName: string;
  maskedValue: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * 用户凭据分区（P3，D3 已确认镜像）：按用户隔离的上游服务器静态凭据
 * （env 类 API key/token）。列表为掩码预览（只露尾 4 位）；admin 可切换
 * 代管目标用户；支持跨服务器复制。
 */
const CredentialsSection: React.FC = () => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [items, setItems] = useState<CredentialBinding[]>([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [serverName, setServerName] = useState('');
  const [credName, setCredName] = useState('');
  const [credValue, setCredValue] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await invoke<CredentialBinding[]>('list_user_credentials', {});
      setItems(Array.isArray(list) ? list : []);
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async () => {
    if (!serverName.trim() || !credName.trim() || !credValue.trim()) {
      showToast(t('credentials.missingFields'), 'error');
      return;
    }
    setSaving(true);
    try {
      await invoke('set_user_credential', {
        serverName: serverName.trim(),
        credName: credName.trim(),
        credValue: credValue,
      });
      showToast(t('credentials.saved'), 'success');
      setServerName('');
      setCredName('');
      setCredValue('');
      setAdding(false);
      await load();
    } catch (e) {
      showToast(String(e), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (binding: CredentialBinding) => {
    if (!window.confirm(t('credentials.deleteConfirm'))) return;
    try {
      await invoke('delete_user_credential', {
        serverName: binding.serverName,
        credName: binding.credName,
      });
      await load();
    } catch (e) {
      showToast(String(e), 'error');
    }
  };

  const handleCopy = async (binding: CredentialBinding) => {
    const dst = window.prompt(t('credentials.copyPrompt'), '');
    if (!dst?.trim()) return;
    try {
      const n = await invoke<number>('copy_user_credentials', {
        srcServer: binding.serverName,
        dstServer: dst.trim(),
      });
      showToast(t('credentials.copied', { count: n }), 'success');
      await load();
    } catch (e) {
      showToast(String(e), 'error');
    }
  };

  return (
    <div className="hub-card mb-6 overflow-hidden">
      <div
        className="flex justify-between items-center py-3 px-5 cursor-pointer transition-colors hover:bg-[var(--hub-surface-hover)]"
        onClick={() => setExpanded((v) => !v)}
      >
        <div className="flex items-center gap-2.5">
          <KeyRound size={15} className="text-[var(--hub-ink-2)]" />
          <h2 className="font-medium text-[var(--hub-ink)]">{t('credentials.title')}</h2>
        </div>
        <div className="flex items-center gap-2">
          <button
            className="hub-btn sm"
            onClick={(e) => {
              e.stopPropagation();
              setAdding((v) => !v);
              setExpanded(true);
            }}
          >
            <Plus size={13} className="inline mr-1" />
            {t('credentials.add')}
          </button>
          <span className="text-[var(--hub-ink-3)]">{expanded ? '−' : '+'}</span>
        </div>
      </div>

      {expanded && adding && (
        <div className="px-5 pb-4 grid grid-cols-1 md:grid-cols-3 gap-3">
          <input
            className="w-full py-2 px-3 form-input"
            placeholder={t('credentials.serverPlaceholder')}
            value={serverName}
            onChange={(e) => setServerName(e.target.value)}
          />
          <input
            className="w-full py-2 px-3 form-input"
            placeholder={t('credentials.namePlaceholder')}
            value={credName}
            onChange={(e) => setCredName(e.target.value)}
          />
          <input
            className="w-full py-2 px-3 form-input"
            type="password"
            placeholder={t('credentials.valuePlaceholder')}
            value={credValue}
            onChange={(e) => setCredValue(e.target.value)}
          />
          <div className="md:col-span-3 flex justify-end gap-2">
            <button className="hub-btn sm" onClick={() => setAdding(false)}>
              {t('common.cancel')}
            </button>
            <button className="hub-btn primary sm" onClick={handleSave} disabled={saving}>
              {saving ? t('common.saving') : t('common.save')}
            </button>
          </div>
        </div>
      )}

      {expanded && (
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead style={{ background: 'var(--hub-bg-2)' }}>
            <tr>
              {[t('credentials.server'), t('credentials.name'), t('credentials.value'), ''].map(
                (label, i) => (
                  <th
                    key={i}
                    className="text-left font-medium"
                    style={{ padding: '9px 14px', color: 'var(--hub-ink-2)' }}
                  >
                    {label}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={4} style={{ padding: 14 }} className="text-[var(--hub-ink-3)]">
                  {t('common.loading')}
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={4} style={{ padding: 14 }} className="text-[var(--hub-ink-3)]">
                  {t('credentials.empty')}
                </td>
              </tr>
            ) : (
              items.map((c) => (
                <tr key={c.id} className="hover:bg-[var(--hub-surface-hover)]">
                  <td style={{ padding: '10px 14px' }} className="font-mono text-[13px]">
                    {c.serverName}
                  </td>
                  <td style={{ padding: '10px 14px' }} className="font-mono text-[13px]">
                    {c.credName}
                  </td>
                  <td style={{ padding: '10px 14px' }} className="font-mono text-[13px]">
                    {c.maskedValue}
                  </td>
                  <td style={{ padding: '10px 14px' }} className="whitespace-nowrap text-right">
                    <button
                      className="hub-icon-btn sm"
                      title={t('credentials.copyToServer')}
                      onClick={() => handleCopy(c)}
                    >
                      <Copy size={13} />
                    </button>
                    <button
                      className="hub-icon-btn sm"
                      title={t('common.delete')}
                      style={{ color: 'var(--hub-err)' }}
                      onClick={() => handleDelete(c)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      )}
      <p className="px-5 pb-3 text-xs text-[var(--hub-ink-3)]">{t('credentials.hint')}</p>
    </div>
  );
};

export default CredentialsSection;
