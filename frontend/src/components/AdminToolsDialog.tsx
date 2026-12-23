import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getAdminToolsDocs, type AdminToolDoc, type AdminToolsDocs } from '@/services/adminService';

/** 徽章描述符表：顺序渲染，禁止逐工具 if-else 拼徽章。 */
const BADGES: { key: string; when: (doc: AdminToolDoc) => boolean }[] = [
  { key: 'pages.dashboard.adminToolBadgeReadOnly', when: (doc) => doc.readOnlyHint },
  { key: 'pages.dashboard.adminToolBadgeWrite', when: (doc) => doc.write },
  {
    key: 'pages.dashboard.adminToolBadgeConfirm',
    when: (doc) => doc.confirm !== 'never',
  },
];

/** Dashboard「查看工具」弹窗：admin MCP 工具目录（文档性只读）。 */
export const AdminToolsDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { t } = useTranslation();
  const [docs, setDocs] = useState<AdminToolsDocs | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    getAdminToolsDocs()
      .then((d) => {
        if (alive) setDocs(d);
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('pages.dashboard.viewTools')}
        className="hub-card max-h-[80vh] w-[min(720px,92vw)] overflow-y-auto p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold">{t('pages.dashboard.viewTools')}</h2>
          <button className="hub-icon-btn sm" aria-label={t('common.close')} onClick={onClose}>
            ✕
          </button>
        </div>
        {loading && <div className="hub-sub py-8 text-center">{t('common.loading')}</div>}
        {!loading && error && <div className="py-8 text-center text-sm text-red-500">{error}</div>}
        {!loading && !error && docs && (
          <>
            {docs.readOnly && (
              <div className="hub-sub mb-3 rounded-md p-2 text-xs" style={{ border: '1px solid var(--hub-line)' }}>
                {t('settings.adminMcp.readOnlyDescription')}
              </div>
            )}
            {docs.tools.length === 0 && (
              <div className="hub-sub py-8 text-center">{t('pages.dashboard.viewToolsHint')}</div>
            )}
            <div className="space-y-2">
              {docs.tools.map((doc) => (
                <div key={doc.name} className="rounded-md p-3" style={{ border: '1px solid var(--hub-line)' }}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="hub-mono text-xs">{doc.name}</span>
                    {BADGES.filter((b) => b.when(doc)).map((b) => (
                      <span key={b.key} className="hub-tag text-[11px]">
                        {t(b.key)}
                      </span>
                    ))}
                  </div>
                  <p className="hub-sub mt-1 text-xs">{doc.description}</p>
                  {doc.inputSchema.properties && (
                    <ul className="mt-2 space-y-1">
                      {Object.entries(doc.inputSchema.properties).map(([name, schema]) => (
                        <li key={name} className="hub-mono text-[11px]">
                          {name}
                          {schema.type ? <span className="hub-sub"> : {String(schema.type)}</span> : null}
                          {doc.inputSchema.required?.includes(name) && (
                            <span className="hub-sub"> · required</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export default AdminToolsDialog;
