import { Fragment, useState, useEffect, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyRound, Plus, Trash2, Copy, Pencil } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { useToast } from '@/contexts/ToastContext';
import { useServerData } from '@/hooks/useServerData';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import InputDialog from '@/components/ui/InputDialog';

interface CredentialBinding {
  id: string;
  username: string;
  serverName: string;
  credName: string;
  value: string;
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
  const [editing, setEditing] = useState<CredentialBinding | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CredentialBinding | null>(null);
  const [copySrc, setCopySrc] = useState<CredentialBinding | null>(null);

  // 上游 credentialTemplate 模型：服务器声明槽位（admin 在服务器表单配置），
  // 用户在此按槽位绑定值。字段名由服务器决定，不是自由填写。
  const { servers } = useServerData({ refreshOnMount: true });
  const serverOptions = useMemo(
    () => (servers ?? []).map((s) => s.name).filter(Boolean),
    [servers],
  );
  // 选中服务器的槽位声明（从服务器列表配置里取）
  const selectedServer = useMemo(
    () => (servers ?? []).find((s) => s.name === serverName),
    [servers, serverName],
  );
  const slots = useMemo(
    () => selectedServer?.config?.credentialTemplate ?? [],
    [selectedServer],
  );
  // 双向提示：服务器声明的槽位 key + 该服务器已保存的绑定 key，
  // 点击填入自定义字段名（也支持自由输入）。
  const serverKeyHints = useMemo(
    () => [...new Set(slots.map((sl) => sl.name).filter(Boolean))],
    [slots],
  );
  // 标签展示：有中文备注优先「备注 (字段名)」
  const slotLabelByName = useMemo(
    () => new Map(slots.map((sl) => [sl.name, sl.label] as const)),
    [slots],
  );
  const hintLabel = (k: string) => {
    const label = slotLabelByName.get(k);
    return label ? `${label} (${k})` : k;
  };
  const [serverFocus, setServerFocus] = useState(false);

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
    // 编辑改名/换服务器时，目标键若已属于另一条绑定，upsert 会覆盖其值
    //（两条绑定塌缩成一条，原值不可恢复）——先拦截。
    const targetServer = serverName.trim();
    const targetKey = credName.trim();
    if (
      editing &&
      (editing.serverName !== targetServer || editing.credName !== targetKey) &&
      items.some((c) => c.serverName === targetServer && c.credName === targetKey)
    ) {
      showToast(t('credentials.duplicateTarget', 'A credential with this name already exists for this server'), 'error');
      return;
    }
    setSaving(true);
    try {
      await invoke('set_user_credential', {
        serverName: serverName.trim(),
        credName: credName.trim(),
        credValue: credValue,
      });
      // 编辑改名/换服务器：set_user_credential 按 (serverName, credName) upsert，
      // 不删旧键会留下两条同时注入的凭据（「编辑」语义 = 重命名/替换）。
      // 先写新值成功后再删旧键，失败不丢值。
      if (
        editing &&
        (editing.serverName !== serverName.trim() || editing.credName !== credName.trim())
      ) {
        await invoke('delete_user_credential', {
          serverName: editing.serverName,
          credName: editing.credName,
        });
      }
      showToast(t('credentials.saved'), 'success');
      setServerName('');
      setCredName('');
      setCredValue('');
      setAdding(false);
      setEditing(null);
      await load();
    } catch (e) {
      showToast(String(e), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (binding: CredentialBinding) => {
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

  // 编辑回显：服务器名/字段名/值（明文）填回。
  const startEdit = (c: CredentialBinding) => {
    setEditing(c);
    setServerName(c.serverName);
    setCredName(c.credName);
    setCredValue(c.value || '');
    setAdding(true);
    setExpanded(true);
  };

  const handleCopy = async (binding: CredentialBinding, dst: string) => {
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

  const PAGE_SIZE = 10;
  const [page, setPage] = useState(0);
  const sorted = [...items].sort((a, b) =>
    (b.createdAt || '').localeCompare(a.createdAt || ''),
  );
  const pageCount = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const paged = sorted.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);
  const formatTime = (v?: string) => {
    if (!v) return '—';
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? v : d.toLocaleString();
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
          <span className="text-[var(--hub-ink-3)]">{expanded ? '−' : '+'}</span>
        </div>
      </div>

      {expanded && (
      <>
      <div className="px-5 flex items-center justify-between" style={{ paddingTop: 12, paddingBottom: 12 }}>
        <button
          className="hub-btn sm"
          onClick={() => {
            setAdding((v) => !v);
            setExpanded(true);
          }}
        >
          <Plus size={13} className="inline mr-1" />
          {t('credentials.add')}
        </button>
      </div>
      {adding && (
        <div className="px-5 pb-4 grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="relative">
            <input
              className="w-full py-2 px-3 form-input"
              placeholder={t('credentials.serverPlaceholder')}
              value={serverName}
              onChange={(e) => setServerName(e.target.value)}
              onFocus={() => setServerFocus(true)}
              onBlur={() => setTimeout(() => setServerFocus(false), 150)}
            />
            {serverFocus && serverOptions.length > 0 && (
              <ul className="absolute z-20 mt-1 w-full max-h-48 overflow-y-auto border border-[var(--hub-line)] bg-[var(--hub-surface)] rounded-md shadow-lg">
                {serverOptions
                  .filter((n) => !serverName || n.toLowerCase().includes(serverName.toLowerCase()))
                  .map((n) => (
                    <li
                      key={n}
                      onMouseDown={() => {
                        setServerName(n);
                        setServerFocus(false);
                      }}
                      className="px-3 py-1.5 text-sm cursor-pointer hover:bg-[var(--hub-bg-2)] text-[var(--hub-ink)]"
                    >
                      {n}
                    </li>
                  ))}
              </ul>
            )}
          </div>

          <div className="md:col-span-3">
              {
                <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
                  <span className="text-[11px] text-[var(--hub-ink-3)]">
                    {t('credentials.customFieldHint')}
                  </span>
                  {serverKeyHints.length === 0 && (
                    <span className="text-[11px] text-[var(--hub-ink-3)]">
                      {t('credentials.noServerKeys')}
                    </span>
                  )}
                  {serverKeyHints.map((k) => {
                    const prefix = slots.find((sl) => sl.name === k)?.prefix;
                    return (
                      <Fragment key={k}>
                        <button
                          type="button"
                          title={k}
                          className="hub-tag text-[11px] cursor-pointer hover:border-[var(--hub-ink-3)]"
                          onClick={() => setCredName(k)}
                        >
                          {hintLabel(k)}
                        </button>
                        {prefix ? (
                          <span className="text-[11px] text-[var(--hub-ink-3)]">
                            {t('credentials.prefixApplied', { prefix: prefix.trimEnd() })}
                          </span>
                        ) : null}
                      </Fragment>
                    );
                  })}
                </div>
              }
              <div className="flex items-center gap-2">
                <input
                  className="flex-1 py-2 px-3 form-input"
                  placeholder={t('credentials.namePlaceholder')}
                  value={credName}
                  onChange={(e) => setCredName(e.target.value)}
                />
                <input
                  className="flex-1 py-2 px-3 form-input"
                  type="text"
                  placeholder={t('credentials.valuePlaceholder')}
                  value={credValue}
                  onChange={(e) => setCredValue(e.target.value)}
                />
              </div>
            </div>
          <div className="md:col-span-3 flex justify-end gap-2">
            <button
              className="hub-btn sm"
              onClick={() => {
                setAdding(false);
                setEditing(null);
              }}
            >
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
              {[
                t('credentials.server'),
                t('credentials.name'),
                t('credentials.value'),
                t('credentials.createdAt'),
                '',
              ].map((label, i) => (
                  <th
                    key={i}
                    className="text-left font-medium"
                    style={{ padding: '9px 14px', color: 'var(--hub-ink-2)' }}
                  >
                    {label}
                  </th>
                ))}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={5} style={{ padding: 14 }} className="text-[var(--hub-ink-3)]">
                  {t('common.loading')}
                </td>
              </tr>
            ) : sorted.length === 0 ? (
              <tr>
                <td colSpan={5} style={{ padding: 14 }} className="text-[var(--hub-ink-3)]">
                  {t('credentials.empty')}
                </td>
              </tr>
            ) : (
              paged.map((c) => (
                <tr key={c.id} className="hover:bg-[var(--hub-surface-hover)]">
                  <td style={{ padding: '10px 14px' }} className="font-mono text-[13px]">
                    {c.serverName}
                  </td>
                  <td style={{ padding: '10px 14px' }} className="font-mono text-[13px]">
                    {c.credName}
                  </td>
                  <td style={{ padding: '10px 14px' }} className="font-mono text-[13px]">
                    {c.value}
                  </td>
                  <td style={{ padding: '10px 14px' }} className="whitespace-nowrap text-[12px] text-[var(--hub-ink-3)]">
                    {formatTime(c.createdAt)}
                  </td>
                  <td style={{ padding: '10px 14px' }} className="whitespace-nowrap text-right">
                    <button
                      className="hub-icon-btn sm"
                      title={t('common.edit')}
                      onClick={() => startEdit(c)}
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      className="hub-icon-btn sm"
                      title={t('credentials.copyToServer')}
                      onClick={() => setCopySrc(c)}
                    >
                      <Copy size={13} />
                    </button>
                    <button
                      className="hub-icon-btn sm"
                      title={t('common.delete')}
                      style={{ color: 'var(--hub-err)' }}
                      onClick={() => setDeleteTarget(c)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
        {pageCount > 1 && (
          <div className="flex items-center justify-end gap-2 px-5 pb-3 text-[12px] text-[var(--hub-ink-3)]">
            <button
              className="hub-btn sm"
              disabled={safePage === 0}
              onClick={() => setPage(safePage - 1)}
              aria-label={t('common.previous')}
            >
              ‹
            </button>
            <span className="hub-num">
              {safePage + 1} / {pageCount}
            </span>
            <button
              className="hub-btn sm"
              disabled={safePage >= pageCount - 1}
              onClick={() => setPage(safePage + 1)}
              aria-label={t('common.next')}
            >
              ›
            </button>
          </div>
        )}
      </div>
      )}
      </>
      )}
      {expanded && (
        <p className="px-5 pb-3 text-xs text-[var(--hub-ink-3)]">{t('credentials.hint')}</p>
      )}
      <ConfirmDialog
        isOpen={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (deleteTarget) void handleDelete(deleteTarget);
          setDeleteTarget(null);
        }}
        title={t('common.delete')}
        message={t('credentials.deleteConfirm')}
        variant="danger"
      />
      <InputDialog
        isOpen={copySrc !== null}
        title={t('credentials.copyPrompt')}
        onConfirm={(dst) => {
          if (copySrc) void handleCopy(copySrc, dst);
          setCopySrc(null);
        }}
        onClose={() => setCopySrc(null)}
      />
    </div>
  );
};

export default CredentialsSection;
