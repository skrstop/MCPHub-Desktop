import React, { useEffect, useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { createPortal } from 'react-dom';
import { History, X, Eye, GitCompare, CornerUpLeft, Trash2, Loader2, FileText, FolderOpen } from 'lucide-react';
import {
  listSkillRevisions,
  readSkillRevisionFile,
  restoreSkillRevision,
  deleteSkillRevision,
  listSkillFileDigests,
  openSkillRevisionDir,
  type SkillRevisionEntry,
} from '@/services/skillService';
import {
  compareRevisionFiles,
  createLatestRequest,
  formatRevisionDate,
  type SkillFileChange,
} from '@/utils/skillRevision';
import { useToast } from '@/contexts/ToastContext';
import ConfirmDialog from '@/components/ui/ConfirmDialog';

interface SkillRevisionHistoryProps {
  skillId: string;
  skillName: string;
  onClose: () => void;
}

const formatSize = (bytes: number) => {
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(2)} KB`;
  return `${bytes} B`;
};

const changeBadgeStyle = (kind: SkillFileChange | 'added') =>
  kind === 'changed'
    ? { background: 'var(--hub-warn-bg, #fff7ed)', color: 'var(--hub-warn, #c2410c)' }
    : kind === 'notCurrent'
      ? { background: 'var(--hub-err-bg, #fef2f2)', color: 'var(--hub-err, #dc2626)' }
      : { background: 'var(--hub-ok-bg, #f0fdf4)', color: 'var(--hub-ok, #16a34a)' };

/** B13/T14.3：技能历史修订抽屉——列表 / 查看 / 与当前版本比对 / 设为主版本 / 删除。 */
const SkillRevisionHistory: React.FC<SkillRevisionHistoryProps> = ({
  skillId,
  skillName,
  onClose,
}) => {
  const { t, i18n } = useTranslation();
  const { showToast } = useToast();
  const [revisions, setRevisions] = useState<SkillRevisionEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [fileContent, setFileContent] = useState<string | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [currentFiles, setCurrentFiles] = useState<{ path: string; digest: string }[]>([]);
  const [revisionFiles, setRevisionFiles] = useState<{ path: string; digest: string }[]>([]);
  const [diffLoading, setDiffLoading] = useState(false);
  const [confirmRestore, setConfirmRestore] = useState<number | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [viewRequests] = useState(createLatestRequest);

  const refresh = async () => {
    try {
      const list = await listSkillRevisions(skillId);
      setRevisions(list);
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('skills.revisionLoadFailed'), 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
    return () => viewRequests.cancel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [skillId]);

  const closeRevision = () => {
    viewRequests.cancel();
    setExpanded(null);
    setFileContent(null);
    setRevisionFiles([]);
    setCurrentFiles([]);
    setDiffLoading(false);
  };

  const openRevision = async (rev: SkillRevisionEntry) => {
    const isCurrent = expanded === rev.revision && fileContent !== null;
    if (isCurrent) {
      closeRevision();
      return;
    }
    const stillWanted = viewRequests.start();
    setExpanded(rev.revision);
    setFileContent(null);
    setFileLoading(true);
    setDiffLoading(true);
    // 比对数据（T14.3 修复：真实逐文件指纹，修订快照 vs 当前版本）并行拉取，
    // 失败不影响预览主流程（比对徽标隐藏）。
    void (async () => {
      try {
        const [viewed, current] = await Promise.all([
          listSkillFileDigests(skillId, 'revision', rev.revision),
          listSkillFileDigests(skillId, 'live'),
        ]);
        if (stillWanted()) {
          setRevisionFiles(viewed);
          setCurrentFiles(current);
        }
      } catch {
        if (stillWanted()) {
          setRevisionFiles([]);
          setCurrentFiles([]);
        }
      } finally {
        if (stillWanted()) setDiffLoading(false);
      }
    })();
    try {
      // 修订目录文件清单未知 → 先读 SKILL.md（约定入口）；其余文件按需展开。
      const content = await readSkillRevisionFile(skillId, rev.revision, 'SKILL.md');
      if (stillWanted()) setFileContent(content);
    } catch {
      if (stillWanted()) {
        setFileContent(null);
        showToast(t('skills.revisionReadFailed'), 'error');
      }
    } finally {
      if (stillWanted()) setFileLoading(false);
    }
  };

  const handleOpenFolder = async (revision: number) => {
    try {
      await openSkillRevisionDir(skillId, revision);
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('skills.revisionOpenDirFailed'), 'error');
    }
  };

  const diff = useMemo(
    () => compareRevisionFiles(revisionFiles, currentFiles),
    [revisionFiles, currentFiles],
  );

  const handleRestore = async (revision: number) => {
    setBusy(true);
    try {
      await restoreSkillRevision(skillId, revision);
      showToast(t('skills.revisionRestored', { revision }), 'success');
      setConfirmRestore(null);
      closeRevision();
      await refresh();
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('skills.revisionRestoreFailed'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (revision: number) => {
    setBusy(true);
    try {
      await deleteSkillRevision(skillId, revision);
      showToast(t('skills.revisionDeleted'), 'success');
      setConfirmDelete(null);
      if (expanded === revision) closeRevision();
      await refresh();
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('skills.revisionDeleteFailed'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[65] flex justify-end"
      style={{ background: 'rgba(0,0,0,0.45)' }}
      onClick={onClose}
    >
      <div
        className="w-[520px] max-w-[92vw] h-full flex flex-col border-l shadow-2xl"
        style={{ background: 'var(--hub-surface)', borderColor: 'var(--hub-line-2)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-5 py-3 flex-shrink-0"
          style={{ borderBottom: '1px solid var(--hub-line-2)' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <History size={15} style={{ color: 'var(--hub-ink-2)' }} />
            <h3 className="text-sm font-medium truncate" style={{ color: 'var(--hub-ink)' }}>
              {t('skills.revisionHistoryTitle', { name: skillName })}
            </h3>
          </div>
          <button onClick={onClose} className="hub-icon-btn sm" aria-label="close">
            <X size={14} />
          </button>
        </div>

        {/* List */}
        <div className="flex-1 overflow-y-auto">
          {loading ? (
            <div className="flex items-center justify-center py-10 gap-2 text-sm" style={{ color: 'var(--hub-ink-3)' }}>
              <Loader2 size={14} className="animate-spin" /> {t('app.loading')}
            </div>
          ) : revisions.length === 0 ? (
            <div className="text-center py-10 text-sm" style={{ color: 'var(--hub-ink-3)' }}>
              {t('skills.revisionEmpty')}
            </div>
          ) : (
            revisions.map((rev) => (
              <div key={rev.revision} style={{ borderBottom: '1px solid var(--hub-line-2)' }}>
                <div className="flex items-center gap-2 px-4 py-2.5">
                  <span className="hub-mono text-[13px] font-medium" style={{ color: 'var(--hub-ink)' }}>
                    v{rev.revision}
                  </span>
                  {rev.current && (
                    <span className="hub-tag accent" style={{ fontSize: 10 }}>
                      {t('skills.revisionCurrent')}
                    </span>
                  )}
                  {rev.restoredFrom != null && (
                    <span className="hub-tag" style={{ fontSize: 10 }}>
                      {t('skills.revisionRestoredFrom', { revision: rev.restoredFrom })}
                    </span>
                  )}
                  <span className="text-[11px]" style={{ color: 'var(--hub-ink-3)' }}>
                    {formatRevisionDate(rev.createdAt, i18n.language) ?? rev.createdAt}
                  </span>
                  <span className="text-[11px] ml-auto" style={{ color: 'var(--hub-ink-3)' }}>
                    {rev.fileCount} · {formatSize(rev.size)}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 px-4 pb-2.5 flex-wrap">
                  <button
                    type="button"
                    className="hub-btn sm flex items-center gap-1"
                    onClick={() => void openRevision(rev)}
                    disabled={fileLoading}
                    title={t('skills.revisionView')}
                  >
                    <Eye size={12} /> {t('skills.revisionView')}
                  </button>
                  <button
                    type="button"
                    className="hub-btn sm flex items-center gap-1"
                    onClick={() => setConfirmRestore(rev.revision)}
                    disabled={busy || rev.current}
                    title={t('skills.revisionSetCurrent')}
                  >
                    <CornerUpLeft size={12} /> {t('skills.revisionSetCurrent')}
                  </button>
                  <button
                    type="button"
                    className="hub-btn sm flex items-center gap-1"
                    onClick={() => setConfirmDelete(rev.revision)}
                    disabled={busy}
                    title={t('skills.revisionDelete')}
                  >
                    <Trash2 size={12} /> {t('skills.revisionDelete')}
                  </button>
                  <button
                    type="button"
                    className="hub-icon-btn sm flex-shrink-0"
                    onClick={() => void handleOpenFolder(rev.revision)}
                    title={t('skills.revisionOpenDir')}
                  >
                    <FolderOpen size={12} />
                  </button>
                </div>

                {/* Expanded revision preview */}
                {expanded === rev.revision && (
                  <div className="px-4 pb-4">
                    <div className="flex items-center gap-1.5 mb-1.5">
                      <FileText size={12} style={{ color: 'var(--hub-ink-3)' }} />
                      <span className="text-[11px] font-medium" style={{ color: 'var(--hub-ink-2)' }}>
                        SKILL.md
                      </span>
                    </div>
                    {fileLoading ? (
                      <div className="flex items-center gap-2 py-4 text-xs" style={{ color: 'var(--hub-ink-3)' }}>
                        <Loader2 size={12} className="animate-spin" /> {t('app.loading')}
                      </div>
                    ) : fileContent !== null ? (
                      <pre
                        className="text-[11.5px] overflow-auto rounded-md"
                        style={{
                          background: 'var(--hub-bg-2)',
                          border: '1px solid var(--hub-line)',
                          padding: 10,
                          maxHeight: 280,
                          color: 'var(--hub-ink)',
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-word',
                        }}
                      >
                        {fileContent}
                      </pre>
                    ) : (
                      <div className="text-xs py-2" style={{ color: 'var(--hub-err)' }}>
                        {t('skills.revisionReadFailed')}
                      </div>
                    )}

                    {/* 与当前版本比对：逐文件指纹 diff（changed / notCurrent / added 三态） */}
                    <div className="mt-2">
                      <div className="flex items-center gap-1.5 mb-1.5">
                        <GitCompare size={12} style={{ color: 'var(--hub-ink-3)' }} />
                        <span className="text-[11px] font-medium" style={{ color: 'var(--hub-ink-2)' }}>
                          {t('skills.revisionCompare')}
                        </span>
                        <span
                          className="hub-tag"
                          style={{ fontSize: 10 }}
                          title={t('skills.revisionCompareHelp')}
                        >
                          {t('skills.revisionCompareHelp')}
                        </span>
                      </div>
                      {diffLoading ? (
                        <div className="flex items-center gap-2 py-2 text-xs" style={{ color: 'var(--hub-ink-3)' }}>
                          <Loader2 size={12} className="animate-spin" /> {t('app.loading')}
                        </div>
                      ) : revisionFiles.length === 0 && currentFiles.length === 0 ? null : (
                        <div className="rounded-md overflow-hidden" style={{ border: '1px solid var(--hub-line)' }}>
                          {[...diff.changes.entries()].map(([path, kind]) => (
                            <div
                              key={path}
                              className="flex items-center gap-2 px-2.5 py-1.5"
                              style={{ borderBottom: '1px solid var(--hub-line)' }}
                            >
                              <FileText size={11} style={{ color: 'var(--hub-ink-3)' }} className="flex-shrink-0" />
                              <span className="hub-mono text-[11px] truncate" style={{ color: 'var(--hub-ink-2)' }} title={path}>
                                {path}
                              </span>
                              <span className="hub-tag ml-auto flex-shrink-0" style={{ fontSize: 10, ...changeBadgeStyle(kind) }}>
                                {t(kind === 'changed' ? 'skills.revisionDiffChanged' : 'skills.revisionDiffNotCurrent')}
                              </span>
                            </div>
                          ))}
                          {diff.added.map((path) => (
                            <div
                              key={`added-${path}`}
                              className="flex items-center gap-2 px-2.5 py-1.5"
                              style={{ borderBottom: '1px solid var(--hub-line)' }}
                            >
                              <FileText size={11} style={{ color: 'var(--hub-ink-3)' }} className="flex-shrink-0" />
                              <span className="hub-mono text-[11px] truncate" style={{ color: 'var(--hub-ink-2)' }} title={path}>
                                {path}
                              </span>
                              <span className="hub-tag ml-auto flex-shrink-0" style={{ fontSize: 10, ...changeBadgeStyle('added') }}>
                                {t('skills.revisionDiffAdded')}
                              </span>
                            </div>
                          ))}
                          {diff.changes.size === 0 && diff.added.length === 0 && (
                            <div className="px-2.5 py-2 text-[11px]" style={{ color: 'var(--hub-ok)' }}>
                              {t('skills.revisionIdentical')}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            ))
          )}
        </div>

        {/* Restore confirm */}
        {confirmRestore !== null && (
          <ConfirmDialog
            isOpen
            onClose={() => setConfirmRestore(null)}
            onConfirm={() => void handleRestore(confirmRestore)}
            title={t('skills.revisionSetCurrent')}
            message={t('skills.revisionSetCurrentConfirm', { revision: confirmRestore })}
            confirmDisabled={busy}
            variant="info"
          />
        )}
        {/* Delete confirm */}
        {confirmDelete !== null && (
          <ConfirmDialog
            isOpen
            onClose={() => setConfirmDelete(null)}
            onConfirm={() => void handleDelete(confirmDelete)}
            title={t('skills.revisionDelete')}
            message={t('skills.revisionDeleteConfirm', { revision: confirmDelete })}
            confirmDisabled={busy}
            variant="danger"
          />
        )}
      </div>
    </div>,
    document.body,
  );
};

export default SkillRevisionHistory;
