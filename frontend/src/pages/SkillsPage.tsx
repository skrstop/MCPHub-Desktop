import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Skill, ScannedSkill, SkillAgent, ExportResultItem, Group } from '@/types';
import { useSkillData } from '@/hooks/useSkillData';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/contexts/ToastContext';
import {
  FolderOpen,
  FileText,
  Rocket,
  Plus,
  Search,
  X,
  Eye,
  ChevronDown,
  HelpCircle,
  Trash2,
  Loader2,
  Link2,
  Copy as CopyIcon,
  Upload,
  Folder,
  PackageCheck,
  AlertTriangle,
  FolderPlus,
  ListChecks,
  RefreshCw,
  Check,
  Globe,
  SlidersHorizontal,
  History,
  Info,
} from 'lucide-react';
import { createPortal } from 'react-dom';
import SkillRevisionHistory from '@/components/skills/SkillRevisionHistory';
import { Select } from '@/components/ui/Select';
import { apiGet, apiPut } from '@/utils/fetchInterceptor';
import Pagination from '@/components/ui/Pagination';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import DiscoverDialog from '@/components/skills/DiscoverDialog';
import SkillPublicationForm from '@/components/skills/SkillPublicationForm';
import VisibilityLabel from '@/components/ui/VisibilityLabel';
import { skillPublicationFeedbackKey } from '@/utils/skillPublication';
import {
  scanSkillsForImport,
  scanFolderForSkills,
  getSkill,
  listSkillAgents,
  openAgentPath,
  openSkillLibrary,
  pickDirectory,
  pickSkillArchive,
  importSkillArchive,
  createSkillAgent,
  deleteSkillAgent,
  updateSkillSharing,
  getSkillFiles,
  type SkillPublicationUpdate,
  importSkills,
  installRemoteSkill,
  cleanupRemoteSkill,
} from '@/services/skillService';
import { searchSkills } from '@/services/skillService';
import { getGroupTools } from '@/services/groupService';
import { useGroupData } from '@/hooks/useGroupData';
import { useServerData } from '@/hooks/useServerData';
import { usePermissionPoint } from '@/utils/domainAccess';

// ───────────────────────────────────────────────────────────────────────────
// Method help icon (?): click to toggle a popover explaining the difference
// and advantages of symlink vs file copy. Placed next to the "Target Agents"
// title in the install/export dialogs.
// ───────────────────────────────────────────────────────────────────────────
const MethodHelpIcon: React.FC = () => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelClose = () => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };
  const scheduleClose = () => {
    cancelClose();
    // Small delay bridges the gap between the button and the absolutely
    // positioned popover so the user can move the pointer into the popover
    // without it dismissing.
    closeTimer.current = setTimeout(() => setOpen(false), 150);
  };
  const handleEnter = () => {
    cancelClose();
    setOpen(true);
  };
  const handleLeave = () => {
    scheduleClose();
  };
  const handleClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    cancelClose();
    setOpen(true);
  };

  useEffect(() => () => cancelClose(), []);

  return (
    <span className="relative inline-flex">
      <button
        type="button"
        onClick={handleClick}
        onMouseEnter={handleEnter}
        onMouseLeave={handleLeave}
        className="hub-icon-btn sm"
        title={t('skills.exportMethodHelp')}
        style={{ color: 'var(--hub-ink-3)' }}
      >
        <HelpCircle size={13} />
      </button>
      {open && (
        <div
          className="absolute z-50 left-0 top-full mt-1 w-[280px] text-[12px] space-y-1.5 shadow-lg"
          style={{
            padding: '10px 12px',
            background: 'var(--hub-surface)',
            border: '1px solid var(--hub-line)',
            borderRadius: 8,
            color: 'var(--hub-ink-2)',
          }}
          onMouseEnter={handleEnter}
          onMouseLeave={handleLeave}
        >
          <div className="flex items-start gap-1.5">
            <Link2 size={12} className="mt-0.5 flex-shrink-0" style={{ color: 'var(--hub-accent)' }} />
            <div>
              <span className="font-medium" style={{ color: 'var(--hub-ink)' }}>
                {t('skills.symlink')}:
              </span>{' '}
              {t('skills.symlinkHelp')}
            </div>
          </div>
          <div className="flex items-start gap-1.5">
            <CopyIcon size={12} className="mt-0.5 flex-shrink-0" style={{ color: 'var(--hub-accent)' }} />
            <div>
              <span className="font-medium" style={{ color: 'var(--hub-ink)' }}>
                {t('skills.fileCopy')}:
              </span>{' '}
              {t('skills.fileCopyHelp')}
            </div>
          </div>
        </div>
      )}
    </span>
  );
};

// ───────────────────────────────────────────────────────────────────────────
// Import dialog: scan all agents, group by agent, allow selecting skills to
// import. Skills already in the library (matched by dir_name) are disabled.
// ───────────────────────────────────────────────────────────────────────────
interface ImportDialogProps {
  onImport: (
    items: Array<{ agentId: string; dirName: string; path?: string }>,
  ) => Promise<{ success: boolean; message?: string }>;
  onImported?: () => void;
  /** 同名冲突挂起（ask 模式）：交给父层三选弹层（B13 验收 #6：zip 归档导入同口径）。 */
  onConflict?: (items: Array<{ agentId: string; dirName: string }>) => void;
  onClose: () => void;
}

export const ImportDialog: React.FC<ImportDialogProps> = ({ onImport, onImported, onConflict, onClose }) => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [scanning, setScanning] = useState(true);
  const [scanned, setScanned] = useState<ScannedSkill[]>([]);
  const [agents, setAgents] = useState<SkillAgent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set()); // key = agentId::dirName
  // Default empty → all groups collapsed; user expands the ones they want.
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);
  // Manual folder selection (no source agent): skills found by scan-folder.
  const [manualSkills, setManualSkills] = useState<ScannedSkill[]>([]);
  const [manualFolderPath, setManualFolderPath] = useState('');
  // Frontend-only filtering: agent search (group rows) + skill search
  // (matches name / description / dirName within groups).
  const [agentSearch, setAgentSearch] = useState('');
  const [skillSearch, setSkillSearch] = useState('');
  // One-click filter: show only agents that have at least one scanned skill.
  // Default ON — empty agents are noise in the common import flow.
  const [hideEmptyAgents, setHideEmptyAgents] = useState(true);
  // 镜像上游 SkillImportDialog：顶部来源选择表单。本地目录进入第二步
  // （desktop 批量扫描+勾选优势保留）；URL 来源单输入框直接导入。
  const [source, setSource] = useState<'directory' | 'archive' | 'github' | 'skills-sh'>('directory');
  const [step, setStep] = useState<'form' | 'scan'>('form');
  const [url, setUrl] = useState('');
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  // T3.7：zip 归档导入（选中的 .zip 绝对路径）
  const [archivePath, setArchivePath] = useState<string | null>(null);

  useEffect(() => {
    if (step !== 'scan') return;
    let cancelled = false;
    (async () => {
      try {
        setScanning(true);
        // Fetch configured agents + scanned skills in parallel. All configured
        // agents are shown (even with 0 scanned skills), default collapsed.
        const [agentList, data] = await Promise.all([listSkillAgents(), scanSkillsForImport()]);
        if (cancelled) return;
        setAgents(agentList);
        setScanned(data);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : t('skills.scanError'));
      } finally {
        if (!cancelled) setScanning(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [t, step]);

  const handleRemoteImport = async () => {
    const trimmed = url.trim();
    if (!trimmed || remoteBusy) return;
    setRemoteBusy(true);
    setRemoteError(null);
    try {
      const scanned: ScannedSkill[] = await installRemoteSkill(trimmed);
      const importable = scanned.filter((s) => !s.isSymlink && !s.alreadyImported);
      if (importable.length === 0) {
        setRemoteError(t('skills.discoverNothingToInstall'));
        return;
      }
      const result = await importSkills(
        importable.map((s) => ({ agentId: '__manual__', dirName: s.dirName, path: s.path })),
      );
      // 与 DiscoverDialog 同口径：全部失败时 import_skills 不抛错而是回
      // failureCount/results——不能当成功关窗，要把逐条失败原因透出。
      const count = result?.successCount ?? 0;
      if (count > 0) {
        showToast(t('skills.importSuccess', { count }), 'success');
        // 部分失败：成功关窗前把失败条目数透出，不让失败原因静默丢失。
        const failed = (result?.results ?? []).filter((r) => !r.success).length;
        if (failed > 0) {
          showToast(t('skills.importPartialFailure', { count: failed }), 'error');
        }
        // 远程导入走的是 skillService 直连（不经 useSkillData.importSkills），
        // 必须显式刷新技能列表，否则对话框关闭后列表/计数停留在导入前。
        onImported?.();
        onClose();
      } else {
        const detail = (result?.results ?? [])
          .filter((r) => !r.success && r.message)
          .map((r) => r.message)
          .join('; ');
        setRemoteError(detail || t('skills.importError'));
      }
    } catch (err) {
      setRemoteError(err instanceof Error ? err.message : t('skills.importError'));
    } finally {
      void cleanupRemoteSkill().catch(() => undefined);
      setRemoteBusy(false);
    }
  };

  const handleSelectArchive = async () => {
    try {
      const picked = await pickSkillArchive();
      if (!picked) return; // cancelled
      setArchivePath(picked);
      setRemoteError(null);
    } catch (err) {
      setRemoteError(err instanceof Error ? err.message : t('skills.importError'));
    }
  };

  const handleArchiveImport = async () => {
    if (!archivePath) {
      setRemoteError(t('skills.invalidArchive'));
      return;
    }
    setRemoteBusy(true);
    setRemoteError(null);
    try {
      const result = await importSkillArchive(archivePath);
      // 同名冲突（ask 模式）：挂起条目交给父层三选弹层（与 scan 导入同口径），
      // 不再静默覆盖（#1720 L2 / B13 验收 #6）。
      const conflicts = (result?.results ?? []).filter((r) => r.conflict);
      if (conflicts.length > 0) {
        onConflict?.(conflicts.map((c) => ({ agentId: '__manual__', dirName: ('dirName' in c ? c.dirName : c.dir_name) ?? '' })));
        onClose();
        return;
      }
      const count = result?.successCount ?? 0;
      if (count > 0) {
        showToast(t('skills.importSuccess', { count }), 'success');
        onImported?.();
        onClose();
      } else {
        const detail = (result?.results ?? [])
          .filter((r) => !r.success && r.message)
          .map((r) => r.message)
          .join('; ');
        setRemoteError(detail || t('skills.importError'));
      }
    } catch (err) {
      // Rust 校验错误 message 直显（不落 i18n 键）。
      setRemoteError(err instanceof Error ? err.message : t('skills.importError'));
    } finally {
      setRemoteBusy(false);
    }
  };

  const handleSelectFolder = async () => {
    try {
      const folder = await pickDirectory();
      if (!folder) return; // cancelled
      const found = await scanFolderForSkills(folder);
      if (found.length === 0) {
        showToast(t('skills.noSkillFound'), 'info');
        return;
      }
      setManualFolderPath(folder);
      setManualSkills((prev) => {
        // Merge by path (avoid duplicates if the same folder re-picked).
        const byPath = new Map(prev.map((s) => [s.path, s]));
        for (const s of found) byPath.set(s.path, s);
        return Array.from(byPath.values());
      });
      // Default-select the importable manual skills (ignore symlinks +
      // already-imported). Keys: __manual__::<path>（path 唯一，避免不同
      // 手选文件夹中同名 dirName 的技能共享 selection key 互相串选）。
      const importable = found.filter((s) => !s.isSymlink && !s.alreadyImported);
      if (importable.length > 0) {
        setSelected((prev) => {
          const next = new Set(prev);
          for (const s of importable) next.add(`__manual__::${s.path}`);
          return next;
        });
      }
      setExpanded((prev) => new Set(prev).add('__manual__')); // auto-expand
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('skills.scanError'), 'error');
    }
  };

  // One group per configured agent (even if 0 skills), using the agent's
  // configured skillsPath (so empty agents still show their path + open btn).
  // The "__manual__" group (manual folder selection) is PREPENDED (pinned top).
  const groups = useMemo(() => {
    const agentGroups = agents.map((a) => ({
      agentId: a.id,
      agentName: a.name,
      agentPath: a.skillsPath,
      skills: scanned.filter((s) => s.agentId === a.id),
    }));
    if (manualSkills.length > 0) {
      agentGroups.unshift({
        agentId: '__manual__',
        agentName: t('skills.manualSelection'),
        agentPath: manualFolderPath,
        skills: manualSkills,
      });
    }
    return agentGroups;
  }, [agents, scanned, manualSkills, manualFolderPath, t]);

  // Frontend filtering: agent search narrows group rows (name/path); skill
  // search matches name/description/dirName, hides groups with no matches and
  // force-expands the remaining ones (so results are visible immediately).
  const filteredGroups = useMemo(() => {
    const aKey = agentSearch.trim().toLowerCase();
    const sKey = skillSearch.trim().toLowerCase();
    let result = groups;
    if (hideEmptyAgents || sKey) {
      result = result.filter((g) => g.skills.length > 0);
    }
    if (aKey) {
      result = result.filter(
        (g) =>
          g.agentName.toLowerCase().includes(aKey) ||
          g.agentPath.toLowerCase().includes(aKey),
      );
    }
    if (sKey) {
      result = result
        .map((g) => ({
          ...g,
          skills: g.skills.filter(
            (s) =>
              (s.name || '').toLowerCase().includes(sKey) ||
              (s.description || '').toLowerCase().includes(sKey) ||
              s.dirName.toLowerCase().includes(sKey),
          ),
        }))
        .filter((g) => g.skills.length > 0);
    }
    return result;
  }, [groups, agentSearch, skillSearch, hideEmptyAgents]);

  const handleOpenPath = async (path: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await openAgentPath(path);
      showToast(t('skills.openingPath', { path }), 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('skills.openPathError'), 'error');
    }
  };

  const toggleSelect = (key: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleGroup = (agentId: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(agentId)) next.delete(agentId);
      else next.add(agentId);
      return next;
    });
  };

  const handleSubmit = async () => {
    // Build a lookup key→skill so manual items can carry their `path`.
    const allSkills = [...scanned, ...manualSkills];
    const skillKey = (sk: ScannedSkill) =>
      sk.agentId === '__manual__' ? `__manual__::${sk.path}` : `${sk.agentId}::${sk.dirName}`;
    const byKey = new Map(allSkills.map((s) => [skillKey(s), s]));
    const items: Array<{ agentId: string; dirName: string; path?: string }> = [];
    for (const key of selected) {
      const sep = key.indexOf('::');
      const agentId = key.slice(0, sep);
      const dirName = key.slice(sep + 2);
      const skill = byKey.get(key);
      // Manual skills (agentId === '__manual__') send their `path` so the
      // backend imports from that folder with NO source-agent record.
      const path = agentId === '__manual__' ? skill?.path : undefined;
      items.push({ agentId, dirName, path });
    }
    setImporting(true);
    const result = await onImport(items);
    setImporting(false);
    if (result.success) {
      onClose();
    } else {
      setError(result.message || t('skills.importError'));
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-lg w-full mx-4 border border-gray-100 dark:border-gray-700 max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
          <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">
            {t('skills.importDialogTitle')}
          </h2>
          <button onClick={onClose} className="hub-icon-btn sm">
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {step === 'form' ? (
            /* 镜像上游 SkillImportDialog：来源选择表单（目录 / GitHub / skills.sh）。 */
            <div className="space-y-4" style={{ paddingTop: 4 }}>
              <label className="flex flex-col gap-1">
                <span className="hub-sect">{t('skills.importSource')}</span>
                <Select
                  className="w-full"
                  value={source}
                  onChange={(nextValue) => {
                    setSource(nextValue as 'directory' | 'archive' | 'github' | 'skills-sh');
                    setUrl('');
                    setRemoteError(null);
                    if (nextValue !== 'archive') setArchivePath(null);
                  }}
                  options={[
                    { value: 'directory', label: t('skills.importSourceLocal') },
                    { value: 'archive', label: t('skills.importSourceArchive') },
                    { value: 'github', label: 'GitHub' },
                    { value: 'skills-sh', label: 'skills.sh' },
                  ]}
                />
              </label>
              {source === 'directory' ? (
                <div className="text-[12.5px]" style={{ color: 'var(--hub-ink-3)' }}>
                  {t('skills.importSourceLocalHint')}
                </div>
              ) : source === 'archive' ? (
                <div className="space-y-2">
                  <button onClick={handleSelectArchive} className="hub-btn" disabled={remoteBusy}>
                    {t('skills.importSourceArchive')}
                  </button>
                  {archivePath && (
                    <div className="flex items-center gap-2 text-[12.5px]">
                      <span
                        className="hub-chip"
                        style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis' }}
                        title={archivePath}
                      >
                        {archivePath.split('/').pop()}
                      </span>
                    </div>
                  )}
                  <div className="text-[12.5px]" style={{ color: 'var(--hub-ink-3)' }}>
                    {t('skills.archiveHelp')}
                  </div>
                </div>
              ) : (
                <label className="flex flex-col gap-1">
                  <span className="hub-sect">
                    {source === 'github' ? t('skills.importSourceGithub') : t('skills.importSourceSkillsSh')}
                  </span>
                  <input
                    className="hub-input w-full"
                    type="url"
                    autoFocus
                    value={url}
                    placeholder={
                      source === 'github'
                        ? 'https://github.com/owner/repo/tree/main/skill-name'
                        : 'https://skills.sh/owner/repo/skill-name'
                    }
                    onChange={(e) => setUrl(e.target.value)}
                  />
                </label>
              )}
              {remoteError && (
                <div className="bg-red-50 border-l-4 border-red-500 text-red-700 p-3 rounded-md text-sm">
                  {remoteError}
                </div>
              )}
              <div className="flex justify-end gap-2">
                <button onClick={onClose} className="hub-btn" disabled={remoteBusy}>
                  {t('common.cancel')}
                </button>
                {source === 'directory' ? (
                  <button onClick={() => setStep('scan')} className="hub-btn primary">
                    {t('skills.importScanButton')}
                  </button>
                ) : source === 'archive' ? (
                  <button
                    onClick={handleArchiveImport}
                    className="hub-btn primary"
                    disabled={remoteBusy || !archivePath}
                  >
                    {remoteBusy ? t('skills.importRemoteImporting') : t('skills.import')}
                  </button>
                ) : (
                  <button
                    onClick={handleRemoteImport}
                    className="hub-btn primary"
                    disabled={remoteBusy || !url.trim()}
                  >
                    {remoteBusy ? t('skills.importRemoteImporting') : t('skills.import')}
                  </button>
                )}
              </div>
            </div>
          ) : scanning ? (
            <div className="flex items-center justify-center gap-2 py-10 text-[var(--hub-ink-3)]">
              <Loader2 size={16} className="animate-spin" />
              <span className="text-[13px]">{t('skills.scanLoading')}</span>
            </div>
          ) : error ? (
            <div className="bg-red-50 border-l-4 border-red-500 text-red-700 p-4 rounded-md text-sm">
              {error}
            </div>
          ) : groups.length === 0 ? (
            <div className="py-10 text-center text-[var(--hub-ink-3)] text-[13px]">
              {t('skills.noAgents')}
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex gap-2 items-center">
                <div className="relative flex-1">
                  <Search
                    size={14}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2"
                    style={{ color: 'var(--hub-ink-3)' }}
                  />
                  <input
                    value={agentSearch}
                    onChange={(e) => setAgentSearch(e.target.value)}
                    placeholder={t('skills.agentSearchPlaceholder')}
                    className="hub-input w-full"
                    style={{ paddingLeft: 30, fontSize: 12.5 }}
                  />
                </div>
                <div className="relative flex-1">
                  <Search
                    size={14}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2"
                    style={{ color: 'var(--hub-ink-3)' }}
                  />
                  <input
                    value={skillSearch}
                    onChange={(e) => setSkillSearch(e.target.value)}
                    placeholder={t('skills.skillSearchPlaceholder')}
                    className="hub-input w-full"
                    style={{ paddingLeft: 30, fontSize: 12.5 }}
                  />
                </div>
                <button
                  onClick={() => setHideEmptyAgents((v) => !v)}
                  className="hub-btn flex items-center gap-1.5 flex-shrink-0"
                  style={{
                    fontSize: 12,
                    padding: '0 10px',
                    height: 32,
                    ...(hideEmptyAgents
                      ? {
                          background: 'var(--hub-primary)',
                          color: '#fff',
                          borderColor: 'var(--hub-primary)',
                        }
                      : {}),
                  }}
                  title={t('skills.hideEmptyAgents')}
                >
                  <ListChecks size={13} />
                  {t('skills.hideEmptyAgents')}
                </button>
              </div>
              {filteredGroups.length === 0 ? (
                <div className="py-8 text-center text-[var(--hub-ink-3)] text-[13px]">
                  {t('skills.noSearchResults')}
                </div>
              ) : (
              filteredGroups.map((g) => {
                const isCollapsed = skillSearch.trim() ? false : !expanded.has(g.agentId);
                const selectableCount = g.skills.filter(
                  (s) => !s.alreadyImported && !s.isSymlink,
                ).length;
                return (
                <div key={g.agentId} className="hub-card overflow-hidden" style={{ background: 'var(--hub-surface)' }}>
                  <div
                    className="flex items-center justify-between cursor-pointer transition-colors hover:bg-[var(--hub-surface-hover)]"
                    style={{ padding: '10px 14px' }}
                    onClick={() => toggleGroup(g.agentId)}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <ChevronDown
                        size={13}
                        style={{
                          color: 'var(--hub-ink-3)',
                          transform: isCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)',
                          transition: 'transform 0.15s',
                          flexShrink: 0,
                        }}
                      />
                      <span
                        className="font-medium text-[13.5px] truncate"
                        style={{ color: 'var(--hub-ink)', maxWidth: 320 }}
                        title={g.agentName}
                      >
                        {g.agentName}
                      </span>
                      {g.skills.length > 0 ? (
                        // Prominent accent badge so agents with data stand out
                        // among the (many) empty collapsed agents.
                        <span
                          className="hub-tag accent"
                          style={{
                            fontSize: 10,
                            fontWeight: 600,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 3,
                          }}
                          title={`${selectableCount} selectable / ${g.skills.length} total`}
                        >
                          {selectableCount}/{g.skills.length}
                        </span>
                      ) : (
                        <span className="hub-mono" style={{ fontSize: 11, color: 'var(--hub-ink-3)' }}>
                          0
                        </span>
                      )}
                      <span
                        className="hub-mono truncate flex-1 min-w-0"
                        style={{ fontSize: 11, color: 'var(--hub-ink-3)' }}
                        title={g.agentPath}
                      >
                        {g.agentPath}
                      </span>
                    </div>
                    <button
                      onClick={(e) => handleOpenPath(g.agentPath, e)}
                      className="hub-icon-btn sm"
                      title={t('skills.openFolder')}
                      style={{ color: 'var(--hub-ink-3)' }}
                    >
                      <Folder size={13} />
                    </button>
                  </div>
                  {!isCollapsed && (
                      <div className="border-t border-[var(--hub-line-2)]">
                        {g.skills.length === 0 ? (
                          <div
                            className="text-[12px]"
                            style={{ padding: '9px 14px 9px 34px', color: 'var(--hub-ink-3)' }}
                          >
                            {t('skills.noSkillsInAgent')}
                          </div>
                        ) : (
                        g.skills.map((s) => {
                          const key =
                            s.agentId === '__manual__'
                              ? `__manual__::${s.path}`
                              : `${s.agentId}::${s.dirName}`;
                          const alreadyImported = s.alreadyImported;
                          const disabled = alreadyImported || s.isSymlink;
                          const checked = selected.has(key);
                          return (
                            <label
                              key={key}
                              className="flex items-center gap-2.5 cursor-pointer transition-colors hover:bg-[var(--hub-surface-hover)]"
                              style={{
                                padding: '9px 14px 9px 34px',
                                opacity: disabled ? 0.5 : 1,
                                cursor: disabled ? 'not-allowed' : 'pointer',
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={disabled}
                                onChange={() => toggleSelect(key)}
                                className="hub-checkbox"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2 flex-wrap min-w-0">
                                  <span className="font-medium text-[13px] truncate" style={{ color: 'var(--hub-ink)', maxWidth: 200 }} title={s.name}>
                                    {s.name}
                                  </span>
                                  <span className="hub-mono truncate" style={{ fontSize: 11, color: 'var(--hub-ink-3)', maxWidth: 150 }} title={s.dirName}>
                                    {s.dirName}
                                  </span>
                                  {s.isSymlink && (
                                    <span
                                      className="hub-tag"
                                      style={{
                                        fontSize: 10,
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: 3,
                                        background: 'var(--hub-bg-2)',
                                        color: 'var(--hub-ink-3)',
                                      }}
                                      title={t('skills.symlinkSkillHint')}
                                    >
                                      <Link2 size={10} />
                                      {t('skills.symlinkSkill')}
                                    </span>
                                  )}
                                  {alreadyImported && (
                                    <span
                                      className="hub-tag"
                                      style={{ fontSize: 10, background: 'var(--hub-bg-2)', color: 'var(--hub-ink-3)' }}
                                    >
                                      {t('skills.alreadyImported')}
                                    </span>
                                  )}
                                </div>
                                {s.description && (
                                  <div className="truncate mt-0.5" style={{ fontSize: 12, color: 'var(--hub-ink-3)' }}>
                                    {s.description}
                                  </div>
                                )}
                              </div>
                            </label>
                          );
                        })
                        )}
                      </div>
                    )}
                  </div>
                );
              })
              )}
            </div>
          )}
        </div>

        {step === 'scan' && (
        <div className="flex items-center justify-between gap-2 p-5 border-t border-[var(--hub-line-2)]">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setStep('form')}
              disabled={importing}
              className="hub-btn flex items-center gap-1.5"
              title={t('skills.importBackToSource')}
            >
              {t('skills.importBackToSource')}
            </button>
            <button
              onClick={handleSelectFolder}
              disabled={importing}
              className="hub-btn flex items-center gap-1.5"
              title={t('skills.manualSelectSkills')}
            >
              <FolderPlus size={13} />
              {t('skills.manualSelectSkills')}
            </button>
            <span className="text-[12px] hub-mono truncate" style={{ color: 'var(--hub-ink-3)' }}>
              {t('skills.importSelected', { count: selected.size })}
            </span>
          </div>
          <div className="flex gap-2 flex-shrink-0">
            <button onClick={onClose} className="hub-btn" disabled={importing}>
              {t('common.cancel')}
            </button>
            <button
              onClick={handleSubmit}
              disabled={importing || selected.size === 0}
              className="hub-btn primary"
            >
              {importing ? t('common.saving') : t('skills.import')}
            </button>
          </div>
        </div>
        )}
      </div>
    </div>
  );
};

// ───────────────────────────────────────────────────────────────────────────
// PublicationEditor (上游 SkillPublicationForm 全量镜像)：可见性
// (private|group|public) + 组共享候选 + 发布范围（全局端点/分组路由/投递
// 方式/暂停恢复）。仅 admin 或技能所有者可见（后端也强校验）。
// ───────────────────────────────────────────────────────────────────────────
const PublicationEditor: React.FC<{ skill: Skill; onSaved: (s: Skill) => void }> = ({ skill, onSaved }) => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const { auth } = useAuth();
  const isAdmin = !!auth.user?.isAdmin;
  const isOwner = !!skill.owner && skill.owner === auth.user?.username;
  const [groups, setGroups] = useState<Group[]>([]);
  const [groupsLoading, setGroupsLoading] = useState(true);
  const [groupsError, setGroupsError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    setGroupsLoading(true);
    apiGet<{ success: boolean; data?: Group[] } | Group[]>('/groups')
      .then((res) => {
        // tauri 模式下 apiGet 返回 {success, data} 包装；web 模式返回裸数组。
        const gs = Array.isArray(res) ? res : Array.isArray(res?.data) ? res.data : [];
        if (alive) setGroups(gs);
      })
      .catch(() => {
        if (alive) setGroupsError(t('skills.shareSaveError'));
      })
      .finally(() => {
        if (alive) setGroupsLoading(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!isAdmin && !isOwner) return null;

  const save = async (payload: SkillPublicationUpdate): Promise<boolean> => {
    setBusy(true);
    setError('');
    try {
      const updated = await updateSkillSharing(skill.id, payload);
      onSaved(updated);
      showToast(t(skillPublicationFeedbackKey(skill, updated)), 'success');
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : t('skills.shareSaveError'));
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="hub-card" style={{ padding: 16, background: 'var(--hub-surface)' }}>
      <SkillPublicationForm
        skill={skill}
        groups={groups}
        groupsLoading={groupsLoading}
        groupsError={groupsError}
        globalRoute
        isAdmin={isAdmin}
        currentUsername={auth.user?.username}
        busy={busy}
        error={error}
        onClose={() => undefined}
        onSave={save}
      />
    </div>
  );
};

// View dialog: show a skill's detail and the agents it has been exported to.
// ───────────────────────────────────────────────────────────────────────────
// 文件树形结构（只列路径，不展示内容；文件夹可折叠）。
type FileTreeNode = {
  name: string;
  path: string;
  isDir: boolean;
  children: Map<string, FileTreeNode>;
};

const FileTree: React.FC<{ files: string[] }> = ({ files }) => {
  const root: FileTreeNode = { name: '', path: '', isDir: true, children: new Map() };
  for (const f of files) {
    const isDir = f.endsWith('/');
    const parts = f.replace(/\/+$/, '').split('/').filter(Boolean);
    let cur = root;
    parts.forEach((part, i) => {
      const leaf = i === parts.length - 1;
      if (!cur.children.has(part)) {
        cur.children.set(part, {
          name: part,
          path: parts.slice(0, i + 1).join('/') + (leaf && isDir ? '/' : ''),
          isDir: leaf ? isDir : true,
          children: new Map(),
        });
      }
      cur = cur.children.get(part)!;
    });
  }
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const toggle = (path: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  const renderNodes = (nodes: Map<string, FileTreeNode>, depth: number): React.ReactNode =>
    [...nodes.values()]
      .sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1))
      .map((n) => (
        <React.Fragment key={n.path}>
          <div
            className="flex items-center gap-1.5 hub-mono truncate py-1 pr-2 hover:bg-[var(--hub-surface-hover)]"
            style={{
              paddingLeft: 8 + depth * 14,
              fontSize: 12,
              color: n.isDir ? 'var(--hub-ink)' : 'var(--hub-ink-2)',
              cursor: n.isDir ? 'pointer' : 'default',
            }}
            title={n.path}
            onClick={() => n.isDir && toggle(n.path)}
          >
            {n.isDir ? (
              collapsed.has(n.path) ? <Folder size={13} /> : <FolderOpen size={13} />
            ) : (
              <FileText size={13} />
            )}
            <span className="truncate">{n.name}</span>
          </div>
          {n.isDir && !collapsed.has(n.path) && renderNodes(n.children, depth + 1)}
        </React.Fragment>
      ));
  return (
    <div
      className="rounded border overflow-y-auto"
      style={{ borderColor: 'var(--hub-line)', background: 'var(--hub-bg-2)', maxHeight: '60vh' }}
    >
      {renderNodes(root.children, 0)}
    </div>
  );
};

interface ViewDialogProps {
  skillId: string;
  onUninstall: (
    skillId: string,
    agentId: string,
  ) => Promise<{ success: boolean; message?: string }>;
  onClose: () => void;
}

const ViewDialog: React.FC<ViewDialogProps> = ({ skillId, onUninstall, onClose }) => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [skill, setSkill] = useState<Skill | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [uninstallTarget, setUninstallTarget] = useState<{ agentId: string; agentName: string } | null>(null);
  // 文件清单（仅路径，不读内容）
  const [files, setFiles] = useState<string[]>([]);

  const refetch = async () => {
    try {
      const data = await getSkill(skillId);
      setSkill(data);
    } catch {
      // keep existing
    }
    void getSkillFiles(skillId).then(setFiles).catch(() => setFiles([]));
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setLoading(true);
        const data = await getSkill(skillId);
        if (cancelled) return;
        setSkill(data);
        void getSkillFiles(skillId)
          .then((f) => {
            if (!cancelled) setFiles(f);
          })
          .catch(() => undefined);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : t('skills.fetchError'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [skillId, t]);

  const handleUninstallConfirm = async () => {
    if (!uninstallTarget) return;
    const result = await onUninstall(skillId, uninstallTarget.agentId);
    if (result.success) {
      showToast(t('skills.uninstallSuccess'), 'success');
      setUninstallTarget(null);
      await refetch();
    } else {
      setError(result.message || t('skills.uninstallError'));
      setUninstallTarget(null);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-3xl w-full mx-4 border border-gray-100 dark:border-gray-700 max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
          <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">
            {t('skills.viewSkill')}
          </h2>
          <button onClick={onClose} className="hub-icon-btn sm">
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-[var(--hub-ink-3)]">
              <Loader2 size={16} className="animate-spin" />
            </div>
          ) : error ? (
            <div className="bg-red-50 border-l-4 border-red-500 text-red-700 p-4 rounded-md text-sm">{error}</div>
          ) : skill ? (
            <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_300px] gap-5">
              <div className="space-y-4 min-w-0">
              <div>
                <div className="flex items-center gap-2 flex-wrap min-w-0">
                  <span className="font-medium text-[15px] truncate" style={{ color: 'var(--hub-ink)', maxWidth: 250 }} title={skill.name}>
                    {skill.name}
                  </span>
                  <VisibilityLabel visibility={skill.visibility ?? 'private'} />
                  <span className="hub-mono truncate" style={{ fontSize: 12, color: 'var(--hub-ink-3)', maxWidth: 200 }} title={skill.dirName}>
                    {skill.dirName}
                  </span>
                </div>
                {skill.description && (
                  <p className="mt-1 text-[13px]" style={{ color: 'var(--hub-ink-2)' }}>
                    {skill.description}
                  </p>
                )}
              </div>


              <div>
                {skill.exports.length === 0 ? (
                  <div className="text-[13px]" style={{ color: 'var(--hub-ink-3)' }}>
                    {t('skills.emptyExports')}
                  </div>
                ) : (
                  <div>
                    <div className="hub-sect" style={{ marginBottom: 6 }}>
                      {t('skills.installedAgents')}
                    </div>
                    <div className="space-y-1.5">
                      {skill.exports.map((ex) => (
                        <div
                          key={ex.agentId}
                          className="hub-card flex items-center justify-between"
                          style={{ padding: '8px 12px', background: 'var(--hub-surface)' }}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-[13px] truncate" style={{ color: 'var(--hub-ink)', maxWidth: 400 }} title={ex.agentName}>
                              {ex.agentName}
                            </span>
                            <span
                              className="hub-tag"
                              style={{
                                fontSize: 10,
                                display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              background: 'var(--hub-bg-2)',
                              color: 'var(--hub-ink-2)',
                            }}
                          >
                            {ex.method === 'symlink' ? <Link2 size={10} /> : <CopyIcon size={10} />}
                            {ex.method === 'symlink' ? t('skills.symlink') : t('skills.fileCopy')}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          {ex.createdAt && (
                            <span className="hub-mono" style={{ fontSize: 11, color: 'var(--hub-ink-3)' }}>
                              {ex.createdAt}
                            </span>
                          )}
                          <button
                            onClick={() => setUninstallTarget({ agentId: ex.agentId, agentName: ex.agentName })}
                            className="hub-icon-btn sm"
                            title={t('skills.uninstall')}
                            style={{ color: 'var(--hub-err)' }}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                    ))}
                    </div>
                  </div>
                )}
              </div>
              </div>

              {/* 右列：文件树（仅路径，不展示内容） */}
              <div className="min-w-0">
                <div className="text-[13px] font-medium mb-1.5" style={{ color: 'var(--hub-ink-2)' }}>
                  {t('skills.fileList')}
                </div>
                {files.length === 0 ? (
                  <div className="text-[12.5px]" style={{ color: 'var(--hub-ink-3)' }}>
                    {t('skills.noFiles')}
                  </div>
                ) : (
                  <FileTree files={files} />
                )}
              </div>
            </div>
          ) : null}
        </div>

        <div className="flex justify-end p-5 border-t border-[var(--hub-line-2)]">
          <button onClick={onClose} className="hub-btn">
            {t('common.close')}
          </button>
        </div>

        <ConfirmDialog
          isOpen={!!uninstallTarget}
          onClose={() => setUninstallTarget(null)}
          onConfirm={handleUninstallConfirm}
          title={t('skills.uninstall')}
          message={t('skills.uninstallConfirm', { agent: uninstallTarget?.agentName ?? '' })}
          variant="danger"
        />
      </div>
    </div>
  );
};

// ───────────────────────────────────────────────────────────────────────────
// AgentMultiSelect: RAG page TagSearchSelect-style searchable multi-select —
// trigger button + portal dropdown with search input, selected chips and
// check-square option rows (same visual language as the RAG tag select).
// Optional extensions (used by InstallDialog):
// - `sections`: grouped option list (e.g. 已安装 / 未安装) with sticky headers;
//   the search query filters within each section.
// - `renderRowMeta`: inline badges after the agent name.
// - `renderRowExtra`: trailing per-row controls (method toggle / uninstall);
//   clicks there don't toggle selection (row-left click does).
// ───────────────────────────────────────────────────────────────────────────
interface AnchoredPos {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  placement: 'bottom' | 'top';
}

/** Grouped section rendered inside the dropdown when `sections` is provided. */
export interface AgentSelectSection {
  key: string;
  label: string;
  agents: SkillAgent[];
}

const useAnchoredPos = (
  anchorRef: React.RefObject<HTMLElement | null>,
  open: boolean,
  maxHeight: number,
  gap = 4
): AnchoredPos | null => {
  const [pos, setPos] = useState<AnchoredPos | null>(null);
  useEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const measure = () => {
      const el = anchorRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const vh = window.innerHeight;
      const below = vh - r.bottom;
      const placement: 'bottom' | 'top' = below >= Math.min(maxHeight, 160) || below >= r.top ? 'bottom' : 'top';
      setPos({
        left: r.left,
        width: r.width,
        placement,
        top: placement === 'bottom' ? r.bottom + gap : undefined,
        bottom: placement === 'top' ? vh - r.top + gap : undefined,
      });
    };
    measure();
    document.addEventListener('scroll', measure, true);
    window.addEventListener('resize', measure);
    return () => {
      document.removeEventListener('scroll', measure, true);
      window.removeEventListener('resize', measure);
    };
  }, [open, maxHeight, gap, anchorRef]);
  return pos;
};

const AgentMultiSelect: React.FC<{
  agents: SkillAgent[];
  loading: boolean;
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
  placeholder: string;
  sections?: AgentSelectSection[];
  renderRowMeta?: (agent: SkillAgent) => React.ReactNode;
  renderRowExtra?: (agent: SkillAgent) => React.ReactNode;
}> = ({ agents, loading, selected, onChange, placeholder, sections, renderRowMeta, renderRowExtra }) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const pos = useAnchoredPos(wrapRef, open, 310);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const tgt = e.target as Node;
      const inside =
        (wrapRef.current && wrapRef.current.contains(tgt)) ||
        (menuRef.current && menuRef.current.contains(tgt));
      if (!inside) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const filterList = useCallback(
    (list: SkillAgent[]) => {
      const q = query.trim().toLowerCase();
      if (!q) return list;
      return list.filter((a) => a.name.toLowerCase().includes(q) || a.id.toLowerCase().includes(q));
    },
    [query],
  );

  const filtered = useMemo(() => filterList(agents), [agents, filterList]);

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange(next);
  };

  const selectedList = Array.from(selected)
    .map((id) => agents.find((a) => a.id === id))
    .filter((a): a is SkillAgent => Boolean(a));

  const renderRow = (a: SkillAgent) => {
    const checked = selected.has(a.id);
    return (
      <div
        key={a.id}
        className="flex items-center gap-2 w-full text-left"
        style={{
          padding: '7px 10px',
          background: checked ? 'var(--hub-surface-hover, var(--hub-surface))' : 'transparent',
        }}
      >
        <button
          type="button"
          onClick={() => toggle(a.id)}
          className="flex items-center gap-2 flex-1 min-w-0 text-left"
          style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: 0 }}
        >
          <span
            style={{
              width: 14,
              height: 14,
              borderRadius: 3,
              flexShrink: 0,
              border: '1px solid var(--hub-line)',
              background: checked ? 'var(--hub-accent)' : 'transparent',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {checked && <Check size={10} style={{ color: '#fff' }} />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5 min-w-0">
              <span className="block truncate text-[12.5px]" style={{ color: 'var(--hub-ink)' }}>
                {a.name}
              </span>
              {renderRowMeta?.(a)}
            </span>
            <span
              className="block truncate hub-mono"
              style={{ fontSize: 10.5, color: 'var(--hub-ink-3)' }}
              title={a.skillsPath}
            >
              {a.skillsPath}
            </span>
          </span>
        </button>
        {renderRowExtra && (
          <div className="flex items-center gap-1.5 flex-shrink-0" onClick={(e) => e.stopPropagation()}>
            {renderRowExtra(a)}
          </div>
        )}
      </div>
    );
  };

  // Sectioned list: header rows are sticky so long lists keep context while
  // scrolling; sections that the current query empties out are hidden.
  const sectionNodes = (sections || []).map((sec) => {
    const visible = filterList(sec.agents);
    if (visible.length === 0) return null;
    return (
      <div key={sec.key}>
        <div
          className="hub-sect sticky top-0"
          style={{
            padding: '7px 10px 4px',
            fontSize: 11,
            color: 'var(--hub-ink-3)',
            borderBottom: '1px solid var(--hub-line-2)',
            background: 'var(--hub-surface)',
            zIndex: 1,
          }}
        >
          {sec.label} ({visible.length})
        </div>
        {visible.map(renderRow)}
      </div>
    );
  });
  const sectionsEmpty = sections !== undefined && sectionNodes.every((n) => n === null);

  return (
    <div className="relative" ref={wrapRef}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="hub-card flex items-center gap-1.5"
        style={{
          height: 30,
          background: 'var(--hub-surface)',
          padding: '0 8px',
          minWidth: 240,
          width: '100%',
          cursor: 'pointer',
          borderColor: open ? 'var(--hub-accent)' : undefined,
        }}
      >
        <ListChecks size={13} style={{ color: 'var(--hub-ink-3)' }} />
        <span
          className="truncate text-[13px]"
          style={{ color: selectedList.length > 0 ? 'var(--hub-ink)' : 'var(--hub-ink-3)' }}
        >
          {selectedList.length > 0
            ? t('skills.exportSelectedAgents', '{{count}} 个目标', { count: selectedList.length })
            : placeholder}
        </span>
        <ChevronDown size={12} style={{ marginLeft: 'auto', color: 'var(--hub-ink-3)', flexShrink: 0 }} />
      </button>

      {open &&
        pos &&
        createPortal(
          <div
            ref={menuRef}
            className="fixed z-[60] rounded-lg shadow-2xl border overflow-hidden"
            style={{
              top: pos.top,
              bottom: pos.bottom,
              left: pos.left,
              width: Math.max(pos.width, 220),
              background: 'var(--hub-surface)',
              borderColor: 'var(--hub-line-2)',
              maxHeight: pos.placement === 'top' ? 310 : undefined,
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            {/* 搜索输入 */}
            <div
              className="flex items-center gap-1.5 px-2.5"
              style={{ padding: '8px 10px', borderBottom: '1px solid var(--hub-line)' }}
            >
              <Search size={12} style={{ color: 'var(--hub-ink-3)' }} />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('skills.searchAgents')}
                className="flex-1 bg-transparent outline-none text-[12.5px]"
                style={{ color: 'var(--hub-ink)' }}
              />
              {query && (
                <button onClick={() => setQuery('')} className="hub-icon-btn sm">
                  <X size={10} />
                </button>
              )}
            </div>
            {/* 已选 chips */}
            {selectedList.length > 0 && (
              <div
                className="flex flex-wrap gap-1"
                style={{ padding: '8px 10px', borderBottom: '1px solid var(--hub-line)' }}
              >
                {selectedList.map((a) => (
                  <span
                    key={a.id}
                    className="hub-tag inline-flex items-center gap-1"
                    style={{ fontSize: 11, padding: '2px 6px', cursor: 'pointer' }}
                    onClick={() => toggle(a.id)}
                  >
                    {a.name}
                    <X size={10} />
                  </span>
                ))}
                <button
                  type="button"
                  onClick={() => onChange(new Set())}
                  className="text-[11px]"
                  style={{ color: 'var(--hub-ink-3)' }}
                >
                  {t('pages.rag.tagSearchClear', '清除')}
                </button>
              </div>
            )}
            {/* 选项列表 */}
            <div className="overflow-y-auto" style={{ maxHeight: 240, overscrollBehavior: 'contain' }}>
              {loading ? (
                <div
                  className="flex items-center justify-center gap-1.5 text-[12px]"
                  style={{ color: 'var(--hub-ink-3)', padding: '12px 0' }}
                >
                  <Loader2 size={12} className="animate-spin" />
                  {t('pages.rag.tagSearchLoading', '搜索中…')}
                </div>
              ) : sections ? (
                sectionsEmpty ? (
                  <div className="text-[12px] text-center" style={{ color: 'var(--hub-ink-3)', padding: '12px 0' }}>
                    {t('skills.noAgents')}
                  </div>
                ) : (
                  sectionNodes
                )
              ) : filtered.length === 0 ? (
                <div className="text-[12px] text-center" style={{ color: 'var(--hub-ink-3)', padding: '12px 0' }}>
                  {t('skills.noAgents')}
                </div>
              ) : (
                filtered.map(renderRow)
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};

// ───────────────────────────────────────────────────────────────────────────
// Export dialog: pick target agents (searchable multiselect) + method
// (symlink / copy) with a ? help popover. Exports selected skills.
// ───────────────────────────────────────────────────────────────────────────
interface ExportDialogProps {
  selectedCount: number;
  onExport: (
    agentIds: string[],
    method: 'symlink' | 'copy',
  ) => Promise<{ success: boolean; message?: string; data?: ExportResultItem[] }>;
  onPublish: (
    payload: { global: boolean; groupIds: string[] },
  ) => Promise<{ success: boolean; message?: string; updated: number }>;
  onClose: () => void;
}

const ExportDialog: React.FC<ExportDialogProps> = ({ selectedCount, onExport, onPublish, onClose }) => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [agents, setAgents] = useState<SkillAgent[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedAgents, setSelectedAgents] = useState<Set<string>>(new Set());
  const [method, setMethod] = useState<'symlink' | 'copy'>('symlink');
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 批量发布范围（可选执行）：勾选 global 或勾选组后提交才写发布配置；
  // 两组都空 = 跳过发布步骤（不影响纯安装流程）。
  const [pubGroups, setPubGroups] = useState<Group[]>([]);
  const [pubLoading, setPubLoading] = useState(true);
  const [pubGlobal, setPubGlobal] = useState(false);
  const [pubGroupIds, setPubGroupIds] = useState<Set<string>>(new Set());
  const [publishing, setPublishing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await listSkillAgents();
        if (!cancelled) setAgents(data);
      } catch {
        // ignore — leave empty
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    apiGet<{ success: boolean; data?: Group[] } | Group[]>('/groups')
      .then((res) => {
        if (!alive) return;
        const gs = Array.isArray(res) ? res : Array.isArray(res?.data) ? res.data : [];
        setPubGroups(gs);
      })
      .catch(() => undefined)
      .finally(() => {
        if (alive) setPubLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const toggleAgent = (id: string) => {
    setSelectedAgents((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const togglePubGroup = (id: string) => {
    setPubGroupIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSubmit = async () => {
    setExporting(true);
    setError(null);
    try {
      const result = await onExport(Array.from(selectedAgents), method);
      if (!result.success) {
        setError(result.message || t('skills.exportError'));
        return;
      }
      // 可选的批量发布范围：仅当选择了目标（global 或组）才执行。
      if (pubGlobal || pubGroupIds.size > 0) {
        setPublishing(true);
        try {
          const pubResult = await onPublish({ global: pubGlobal, groupIds: Array.from(pubGroupIds) });
          if (pubResult.success) {
            showToast(t('skills.bulkPublishSuccess', { count: pubResult.updated }), 'success');
          } else {
            // 安装已成功，发布失败只提示不回滚。
            showToast(pubResult.message || t('skills.bulkPublishFailed'), 'error');
          }
        } finally {
          setPublishing(false);
        }
      }
      onClose();
    } finally {
      setExporting(false);
    }
  };

  const busy = exporting || publishing;

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-3xl w-full mx-4 border border-gray-100 dark:border-gray-700 max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
          <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">
            {t('skills.bulkInstallTitle')}
          </h2>
          <button onClick={onClose} className="hub-icon-btn sm">
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {error && (
            <div className="bg-red-50 border-l-4 border-red-500 text-red-700 p-4 rounded-md text-sm">{error}</div>
          )}

          {/* Searchable agent multiselect (RAG TagSearchSelect style) */}
          <div>
            <div className="flex items-center gap-1.5 mb-2">
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                {t('skills.exportTargetAgents')}
              </label>
              <MethodHelpIcon />
            </div>
            <AgentMultiSelect
              agents={agents}
              loading={loading}
              selected={selectedAgents}
              onChange={setSelectedAgents}
              placeholder={t('skills.searchAgents')}
            />
          </div>

          {/* Method radio with ? help */}
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
              {t('skills.exportMethod')}
            </label>
            <div className="flex gap-4">
              <label className="flex items-center gap-2 text-[13px]" style={{ color: 'var(--hub-ink)' }}>
                <input
                  type="radio"
                  name="export-method"
                  checked={method === 'symlink'}
                  onChange={() => setMethod('symlink')}
                  className="h-4 w-4 text-blue-600 border-gray-300 focus:ring-blue-500"
                />
                <Link2 size={13} />
                {t('skills.symlink')}
              </label>
              <label className="flex items-center gap-2 text-[13px]" style={{ color: 'var(--hub-ink)' }}>
                <input
                  type="radio"
                  name="export-method"
                  checked={method === 'copy'}
                  onChange={() => setMethod('copy')}
                  className="h-4 w-4 text-blue-600 border-gray-300 focus:ring-blue-500"
                />
                <CopyIcon size={13} />
                {t('skills.fileCopy')}
              </label>
            </div>
          </div>

          {/* 批量发布范围（可选）：global 开关 + 用户组多选；两者皆空则跳过 */}
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
              {t('skills.bulkPublishScope')}
            </label>
            <div className="rounded-md border" style={{ borderColor: 'var(--hub-line)' }}>
              <label
                className="flex items-center gap-2.5 px-3 py-2.5 text-[13px] cursor-pointer"
                style={{ color: 'var(--hub-ink)', borderBottom: '1px solid var(--hub-line)' }}
              >
                <input
                  type="checkbox"
                  checked={pubGlobal}
                  onChange={(e) => setPubGlobal(e.target.checked)}
                  className="h-4 w-4"
                />
                <Globe size={13} /> {t('skills.publishGlobal')}
              </label>
              <div className="max-h-[140px] overflow-y-auto">
                {pubLoading ? (
                  <div className="px-3 py-2.5 text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
                    {t('app.loading')}
                  </div>
                ) : pubGroups.length === 0 ? (
                  <div className="px-3 py-2.5 text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
                    {t('skills.bulkPublishNoGroups')}
                  </div>
                ) : (
                  pubGroups.map((g) => (
                    <label
                      key={g.id}
                      className="flex items-center gap-2.5 px-3 py-2 text-[13px] cursor-pointer hover:bg-[var(--hub-surface-hover)]"
                      style={{ color: 'var(--hub-ink)' }}
                    >
                      <input
                        type="checkbox"
                        checked={pubGroupIds.has(g.id)}
                        onChange={() => togglePubGroup(g.id)}
                        className="h-4 w-4"
                      />
                      <span className="truncate">{g.name}</span>
                    </label>
                  ))
                )}
              </div>
            </div>
            <p className="mt-1.5 text-[11.5px]" style={{ color: 'var(--hub-ink-3)' }}>
              {t('skills.bulkPublishHint')}
            </p>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 p-5 border-t border-[var(--hub-line-2)]">
          <span className="text-[12px] hub-mono" style={{ color: 'var(--hub-ink-3)' }}>
            {t('skills.exportSummary', { skills: selectedCount, agents: selectedAgents.size })}
          </span>
          <div className="flex gap-2">
            <button onClick={onClose} className="hub-btn" disabled={busy}>
              {t('common.cancel')}
            </button>
            <button
              onClick={handleSubmit}
              disabled={busy || selectedAgents.size === 0}
              className="hub-btn primary"
            >
              {busy ? t('common.saving') : t('skills.bulkInstallConfirm')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

// ───────────────────────────────────────────────────────────────────────────
// Install dialog (per-row): install a single skill to multiple agents.
// Shows each agent's current install method (if already installed) and lets
// the user switch methods — the backend (Phase 2) deletes the previous
// symlink/file and reinstalls with the chosen method.
// ───────────────────────────────────────────────────────────────────────────
interface InstallDialogProps {
  skill: Skill;
  onInstall: (
    skillId: string,
    agentIds: string[],
    method: 'symlink' | 'copy',
  ) => Promise<{ success: boolean; message?: string }>;
  onUninstall: (
    skillId: string,
    agentId: string,
  ) => Promise<{ success: boolean; message?: string }>;
  onClose: () => void;
}

const InstallDialog: React.FC<InstallDialogProps> = ({ skill, onInstall, onUninstall, onClose }) => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [agents, setAgents] = useState<SkillAgent[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Per-agent chosen install method. Initialized from each agent's current
  // method (if already installed) once the agent list loads; defaults to
  // 'symlink' for agents that don't have the skill yet.
  const [agentMethod, setAgentMethod] = useState<Record<string, 'symlink' | 'copy'>>({});
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // current method per agent (from the skill's exports)
  const currentMethodByAgent = useMemo(() => {
    const m = new Map<string, 'symlink' | 'copy'>();
    for (const ex of skill.exports) m.set(ex.agentId, ex.method);
    return m;
  }, [skill]);

  // Live per-agent installed method. Initialized from the skill's exports
  // and mutated on uninstall so the UI updates without refetching.
  const [installedMethods, setInstalledMethods] = useState<Map<string, 'symlink' | 'copy'>>(
    () => new Map(currentMethodByAgent),
  );
  // Agent pending uninstall confirmation
  const [uninstallTarget, setUninstallTarget] = useState<{ agentId: string; agentName: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await listSkillAgents();
        if (cancelled) return;
        setAgents(data);
        // Seed each agent's chosen method: keep current method if installed,
        // else default to symlink.
        const init: Record<string, 'symlink' | 'copy'> = {};
        for (const a of data) {
          init[a.id] = currentMethodByAgent.get(a.id) ?? 'symlink';
        }
        setAgentMethod(init);
      } catch {
        // ignore
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [currentMethodByAgent]);

  // Split into already-installed vs not-yet-installed so installed agents are
  // displayed distinctly (with their current method), per requirement. The
  // search lives INSIDE AgentMultiSelect (filters within each section).
  const installedList = useMemo(
    () => agents.filter((a) => installedMethods.has(a.id)),
    [agents, installedMethods],
  );
  const availableList = useMemo(
    () => agents.filter((a) => !installedMethods.has(a.id)),
    [agents, installedMethods],
  );

  // Flat inline list: query filter (name or path/id substring), applied per
  // section; both sections empty renders a single no-results row.
  const [search, setSearch] = useState('');
  const qFiltered = useCallback(
    (list: SkillAgent[]) => {
      const q = search.trim().toLowerCase();
      if (!q) return list;
      return list.filter(
        (a) => a.name.toLowerCase().includes(q) || a.id.toLowerCase().includes(q),
      );
    },
    [search],
  );

  const toggleAgent = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const renderAgentRow = (a: SkillAgent) => {
    const checked = selected.has(a.id);
    return (
      <div
        key={a.id}
        className="flex items-center gap-2 w-full text-left"
        style={{
          padding: '7px 10px',
          background: checked ? 'var(--hub-surface-hover, var(--hub-surface))' : 'transparent',
        }}
      >
        <button
          type="button"
          onClick={() => toggleAgent(a.id)}
          className="flex items-center gap-2 flex-1 min-w-0 text-left"
          style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: 0 }}
        >
          <span
            style={{
              width: 14,
              height: 14,
              borderRadius: 3,
              flexShrink: 0,
              border: '1px solid var(--hub-line)',
              background: checked ? 'var(--hub-accent)' : 'transparent',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {checked && <Check size={10} style={{ color: '#fff' }} />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5 min-w-0">
              <span className="block truncate text-[12.5px]" style={{ color: 'var(--hub-ink)' }}>
                {a.name}
              </span>
              {rowMeta(a)}
            </span>
            <span
              className="block truncate hub-mono"
              style={{ fontSize: 10.5, color: 'var(--hub-ink-3)' }}
              title={a.skillsPath}
            >
              {a.skillsPath}
            </span>
          </span>
        </button>
        <div className="flex items-center gap-1.5 flex-shrink-0" onClick={(e) => e.stopPropagation()}>
          {rowExtra(a)}
        </div>
      </div>
    );
  };

  const renderSection = (label: string, list: SkillAgent[]) => {
    const visible = qFiltered(list);
    if (visible.length === 0) return null;
    return (
      <div key={label}>
        <div
          className="hub-sect"
          style={{
            padding: '7px 10px 4px',
            fontSize: 11,
            color: 'var(--hub-ink-3)',
            borderBottom: '1px solid var(--hub-line-2)',
            background: 'var(--hub-surface)',
            position: 'sticky',
            top: 0,
            zIndex: 1,
          }}
        >
          {label} ({visible.length})
        </div>
        {visible.map(renderAgentRow)}
      </div>
    );
  };

  // Row meta for AgentMultiSelect: current-method badge (已安装方式) plus a
  // "switching" accent badge when the chosen method differs from the current.
  const rowMeta = (a: SkillAgent) => {
    const current = installedMethods.get(a.id);
    const chosen = agentMethod[a.id] ?? 'symlink';
    const switching = current && current !== chosen;
    return (
      <>
        {current && (
          <span
            className="hub-tag"
            style={{
              fontSize: 10,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              background: 'var(--hub-bg-2)',
              color: 'var(--hub-ink-3)',
              flexShrink: 0,
            }}
          >
            {current === 'symlink' ? <Link2 size={10} /> : <CopyIcon size={10} />}
            {t('skills.currentMethod')} {current === 'symlink' ? t('skills.symlink') : t('skills.fileCopy')}
          </span>
        )}
        {switching && (
          <span className="hub-tag accent" style={{ fontSize: 10, flexShrink: 0 }}>
            {t('skills.switchTo')} {chosen === 'symlink' ? t('skills.symlink') : t('skills.fileCopy')}
          </span>
        )}
      </>
    );
  };

  // Row extras for AgentMultiSelect: per-agent method toggle (symlink/copy)
  // and, for installed agents, the uninstall button. Clicks land in the
  // isolated extra area — they never toggle row selection.
  const rowExtra = (a: SkillAgent) => {
    const current = installedMethods.get(a.id);
    const chosen = agentMethod[a.id] ?? 'symlink';
    return (
      <>
        <div
          className="flex items-center flex-shrink-0 rounded-md"
          style={{ border: '1px solid var(--hub-line)', background: 'var(--hub-bg-2)' }}
        >
          <button
            type="button"
            onClick={() => setMethodFor(a.id, 'symlink')}
            title={t('skills.symlink')}
            className="flex items-center gap-1 px-2 py-1 text-[11px] transition-colors"
            style={{
              borderRadius: 5,
              background: chosen === 'symlink' ? 'var(--hub-surface)' : 'transparent',
              color: chosen === 'symlink' ? 'var(--hub-ink)' : 'var(--hub-ink-3)',
              border: 'none',
              cursor: 'pointer',
            }}
          >
            <Link2 size={11} />
            {t('skills.symlink')}
          </button>
          <button
            type="button"
            onClick={() => setMethodFor(a.id, 'copy')}
            title={t('skills.fileCopy')}
            className="flex items-center gap-1 px-2 py-1 text-[11px] transition-colors"
            style={{
              borderRadius: 5,
              background: chosen === 'copy' ? 'var(--hub-surface)' : 'transparent',
              color: chosen === 'copy' ? 'var(--hub-ink)' : 'var(--hub-ink-3)',
              border: 'none',
              cursor: 'pointer',
            }}
          >
            <CopyIcon size={11} />
            {t('skills.fileCopy')}
          </button>
        </div>
        {current && (
          <button
            type="button"
            onClick={() => setUninstallTarget({ agentId: a.id, agentName: a.name })}
            className="hub-icon-btn sm flex-shrink-0"
            title={t('skills.uninstall')}
            style={{ color: 'var(--hub-err)' }}
          >
            <Trash2 size={13} />
          </button>
        )}
      </>
    );
  };

  const setMethodFor = (id: string, method: 'symlink' | 'copy') => {
    setAgentMethod((prev) => ({ ...prev, [id]: method }));
    // Switching the method implies intent to install/switch — auto-select the
    // agent so the user doesn't have to check it separately.
    setSelected((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  };

  const handleUninstallConfirm = async () => {
    if (!uninstallTarget) return;
    const result = await onUninstall(skill.id, uninstallTarget.agentId);
    if (result.success) {
      // Optimistically remove the install from local state.
      setInstalledMethods((prev) => {
        const next = new Map(prev);
        next.delete(uninstallTarget.agentId);
        return next;
      });
      setSelected((prev) => {
        const next = new Set(prev);
        next.delete(uninstallTarget.agentId);
        return next;
      });
      showToast(t('skills.uninstallSuccess'), 'success');
      setUninstallTarget(null);
    } else {
      setError(result.message || t('skills.uninstallError'));
      setUninstallTarget(null);
    }
  };

  const handleSubmit = async () => {
    setInstalling(true);
    // Group selected agents by their chosen method and install per group —
    // the backend export command takes one method per call, so per-agent
    // switching is achieved by splitting into one call per method.
    const byMethod: Record<'symlink' | 'copy', string[]> = { symlink: [], copy: [] };
    for (const id of selected) {
      const m = agentMethod[id] ?? 'symlink';
      byMethod[m].push(id);
    }
    let allOk = true;
    let lastError: string | undefined;
    for (const m of ['symlink', 'copy'] as const) {
      if (byMethod[m].length === 0) continue;
      const result = await onInstall(skill.id, byMethod[m], m);
      if (!result.success) {
        allOk = false;
        lastError = result.message;
      }
    }
    setInstalling(false);
    if (allOk) {
      showToast(t('skills.installSuccess'), 'success');
      onClose();
    } else {
      setError(lastError || t('skills.installError'));
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-3xl w-full mx-4 border border-gray-100 dark:border-gray-700 max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
          <div className="min-w-0">
            <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">
              {t('skills.installDialogTitle')}
            </h2>
            <div className="flex items-center gap-2 mt-1 min-w-0">
              <span className="font-medium text-[13px] truncate" style={{ color: 'var(--hub-ink)', maxWidth: 200 }} title={skill.name}>
                {skill.name}
              </span>
              <span className="hub-mono truncate" style={{ fontSize: 11, color: 'var(--hub-ink-3)', maxWidth: 150 }} title={skill.dirName}>
                {skill.dirName}
              </span>
            </div>
          </div>
          <button onClick={onClose} className="hub-icon-btn sm">
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {error && (
            <div className="bg-red-50 border-l-4 border-red-500 text-red-700 p-4 rounded-md text-sm">{error}</div>
          )}

          <div>
            <div className="flex items-center gap-1.5 mb-2">
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                {t('skills.installTargetAgents')}
              </label>
              <MethodHelpIcon />
            </div>
            {/* Flat searchable checkbox list rendered inline in the dialog body
                (search box + scrollable grouped rows) — restored per user
                feedback; ExportDialog keeps the AgentMultiSelect dropdown. */}
            <div
              className="rounded-lg"
              style={{ border: '1px solid var(--hub-line)', background: 'var(--hub-surface)' }}
            >
              <div
                className="flex items-center gap-2"
                style={{ padding: '6px 10px', borderBottom: '1px solid var(--hub-line-2)' }}
              >
                <Search size={13} style={{ color: 'var(--hub-ink-3)', flexShrink: 0 }} />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t('skills.searchAgents')}
                  className="flex-1 text-[13px]"
                  style={{
                    border: 'none',
                    outline: 'none',
                    background: 'transparent',
                    color: 'var(--hub-ink)',
                    padding: 0,
                  }}
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    className="hub-icon-btn sm"
                    aria-label="clear"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
              <div className="overflow-y-auto" style={{ maxHeight: 260 }}>
                {loading ? (
                  <div className="text-center text-[12.5px]" style={{ padding: 20, color: 'var(--hub-ink-3)' }}>
                    {t('app.loading')}
                  </div>
                ) : qFiltered(installedList).length === 0 && qFiltered(availableList).length === 0 ? (
                  <div className="text-center text-[12.5px]" style={{ padding: 20, color: 'var(--hub-ink-3)' }}>
                    {t('skills.noAgentsFound')}
                  </div>
                ) : (
                  <>
                    {renderSection(t('skills.installedSection'), installedList)}
                    {renderSection(t('skills.notInstalledSection'), availableList)}
                  </>
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 p-5 border-t border-[var(--hub-line-2)]">
          <span className="text-[12px] hub-mono" style={{ color: 'var(--hub-ink-3)' }}>
            {t('skills.exportSummary', { skills: 1, agents: selected.size })}
          </span>
          <div className="flex gap-2">
            <button onClick={onClose} className="hub-btn" disabled={installing}>
              {t('common.cancel')}
            </button>
            <button
              onClick={handleSubmit}
              disabled={installing || selected.size === 0}
              className="hub-btn primary"
            >
              {installing ? t('common.saving') : t('skills.install')}
            </button>
          </div>
        </div>

        <ConfirmDialog
          isOpen={!!uninstallTarget}
          onClose={() => setUninstallTarget(null)}
          onConfirm={handleUninstallConfirm}
          title={t('skills.uninstall')}
          message={t('skills.uninstallConfirm', { agent: uninstallTarget?.agentName ?? '' })}
          variant="danger"
        />
      </div>
    </div>
  );
};

// ───────────────────────────────────────────────────────────────────────────
// Delete dialog: removes the library copy. Symlink exports are removed
// mandatorily (dangling symlinks would point at the deleted library copy);
// file-copy exports are optional — the user chooses which copies to delete.
// ───────────────────────────────────────────────────────────────────────────
interface DeleteSkillDialogProps {
  skill: Skill;
  onDelete: (id: string, cleanupAgentIds: string[]) => Promise<{ success: boolean; message?: string }>;
  onClose: () => void;
}

const DeleteSkillDialog: React.FC<DeleteSkillDialogProps> = ({ skill, onDelete, onClose }) => {
  const { t } = useTranslation();
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // optional copy-export agent ids selected for cleanup
  const [copyCleanup, setCopyCleanup] = useState<Set<string>>(new Set());

  const symlinkExports = skill.exports.filter((e) => e.method === 'symlink');
  // Copy exports offered for optional file cleanup (including the source-agent
  // record — it's deletable like any other install).
  const copyExports = skill.exports.filter((e) => e.method === 'copy');

  const toggleCopy = (agentId: string) => {
    setCopyCleanup((prev) => {
      const next = new Set(prev);
      if (next.has(agentId)) next.delete(agentId);
      else next.add(agentId);
      return next;
    });
  };

  const handleConfirm = async () => {
    setDeleting(true);
    // Symlink agents are always cleaned up (mandatory); copy agents are optional.
    const cleanupAgentIds = [
      ...symlinkExports.map((e) => e.agentId),
      ...copyExports.filter((e) => copyCleanup.has(e.agentId)).map((e) => e.agentId),
    ];
    const result = await onDelete(skill.id, cleanupAgentIds);
    setDeleting(false);
    if (result.success) {
      onClose();
    } else {
      setError(result.message || t('skills.deleteError'));
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-2xl w-full mx-4 border border-gray-100 dark:border-gray-700 max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
          <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">
            {t('skills.deleteDialogTitle')}
          </h2>
          <button onClick={onClose} className="hub-icon-btn sm">
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="bg-red-50 border-l-4 border-red-500 text-red-700 p-4 rounded-md text-sm">{error}</div>
          )}

          <div className="flex items-start gap-2.5 p-3 rounded-md" style={{ background: 'var(--hub-bg-2)' }}>
            <AlertTriangle size={16} className="flex-shrink-0 mt-0.5" style={{ color: 'var(--hub-warn, #d97706)' }} />
            <div className="text-[13px]" style={{ color: 'var(--hub-ink-2)' }}>
              {t('skills.deleteLibraryCopy', { name: skill.dirName })}
            </div>
          </div>

          {skill.exports.length === 0 ? (
            <div className="text-[13px]" style={{ color: 'var(--hub-ink-3)' }}>
              {t('skills.deleteNoExports')}
            </div>
          ) : (
            <>
              {symlinkExports.length > 0 && (
                <div>
                  <div className="hub-sect" style={{ marginBottom: 6 }}>
                    {t('skills.deleteSymlinkMandatory')}
                  </div>
                  <div className="space-y-1.5">
                    {symlinkExports.map((ex) => (
                      <div
                        key={ex.agentId}
                        className="hub-card flex items-center gap-2"
                        style={{ padding: '8px 12px', background: 'var(--hub-surface)' }}
                      >
                        <Link2 size={12} style={{ color: 'var(--hub-ink-3)' }} />
                        <span className="text-[13px] truncate" style={{ color: 'var(--hub-ink)', maxWidth: 400 }} title={ex.agentName}>
                          {ex.agentName}
                        </span>
                        <span
                          className="hub-tag ml-auto"
                          style={{ fontSize: 10, background: 'var(--hub-bg-2)', color: 'var(--hub-ink-3)' }}
                        >
                          {t('skills.symlink')}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {copyExports.length > 0 && (
                <div>
                  <div className="hub-sect" style={{ marginBottom: 6 }}>
                    {t('skills.deleteCopyOptional')}
                  </div>
                  <div className="space-y-1.5">
                    {copyExports.map((ex) => {
                      const checked = copyCleanup.has(ex.agentId);
                      return (
                        <label
                          key={ex.agentId}
                          className="hub-card flex items-center gap-2 cursor-pointer"
                          style={{ padding: '8px 12px', background: 'var(--hub-surface)' }}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleCopy(ex.agentId)}
                            className="hub-checkbox"
                          />
                          <CopyIcon size={12} style={{ color: 'var(--hub-ink-3)' }} />
                          <span className="text-[13px] truncate" style={{ color: 'var(--hub-ink)', maxWidth: 400 }} title={ex.agentName}>
                            {ex.agentName}
                          </span>
                          <span
                            className="hub-tag ml-auto"
                            style={{ fontSize: 10, background: 'var(--hub-bg-2)', color: 'var(--hub-ink-3)' }}
                          >
                            {t('skills.fileCopy')}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div className="flex justify-end gap-2 p-5 border-t border-[var(--hub-line-2)]">
          <button onClick={onClose} className="hub-btn" disabled={deleting}>
            {t('common.cancel')}
          </button>
          <button
            onClick={handleConfirm}
            disabled={deleting}
            className="hub-btn"
            style={{ color: 'var(--hub-err)', borderColor: 'var(--hub-err)' }}
          >
            {deleting ? t('common.saving') : t('skills.confirmDeleteBtn')}
          </button>
        </div>
      </div>
    </div>
  );
};

// ───────────────────────────────────────────────────────────────────────────
// Agent management dialog: list all agents (built-in read-only, custom
// deletable) + create custom agent form.
// ───────────────────────────────────────────────────────────────────────────
interface AgentManagementDialogProps {
  onClose: () => void;
}

const AgentManagementDialog: React.FC<AgentManagementDialogProps> = ({ onClose }) => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [agents, setAgents] = useState<SkillAgent[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const [path, setPath] = useState('');
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState('');
  const [deleteId, setDeleteId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const data = await listSkillAgents();
      setAgents(data);
    } catch {
      setAgents([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const handlePick = async () => {
    try {
      const p = await pickDirectory();
      if (p) setPath(p);
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('skills.pickFolderError'), 'error');
    }
  };

  const handleCreate = async () => {
    const n = name.trim();
    const p = path.trim();
    if (!n) {
      showToast(t('skills.customAgentNameRequired'), 'error');
      return;
    }
    if (!p) {
      showToast(t('skills.customAgentPathRequired'), 'error');
      return;
    }
    setCreating(true);
    try {
      await createSkillAgent(n, p);
      showToast(t('skills.customAgentAdded'), 'success');
      setName('');
      setPath('');
      await refresh();
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('skills.customAgentAddError'), 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deleteId) return;
    try {
      await deleteSkillAgent(deleteId);
      showToast(t('skills.uninstallSuccess'), 'success');
      await refresh();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to delete agent', 'error');
    } finally {
      setDeleteId(null);
    }
  };

  const sorted = useMemo(
    () => [...agents].sort((a, b) => a.name.localeCompare(b.name)),
    [agents],
  );
  const customCount = agents.filter((a) => a.custom).length;
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return sorted;
    return sorted.filter((a) => a.name.toLowerCase().includes(q));
  }, [sorted, search]);

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-[40rem] w-full mx-4 border border-gray-100 dark:border-gray-700 max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
          <div className="min-w-0">
            <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">
              {t('skills.agentManagement')}
            </h2>
            <div className="text-[12px] hub-mono mt-1" style={{ color: 'var(--hub-ink-3)' }}>
              {agents.length} ({customCount} custom)
            </div>
          </div>
          <button onClick={onClose} className="hub-icon-btn sm">
            <X size={16} />
          </button>
        </div>

        {/* Fixed toolbar: create custom agent + search (does not scroll) */}
        <div className="p-5 border-b border-[var(--hub-line-2)] space-y-3">
          {/* Create custom agent */}
          <div>
            <div className="flex items-center gap-1.5 mb-2">
              <FolderPlus size={13} style={{ color: 'var(--hub-ink-3)' }} />
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                {t('skills.addCustomAgent')}
              </label>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('skills.customAgentNamePlaceholder')}
                className="block py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                style={{ width: 180 }}
              />
              <div className="flex items-center flex-1 min-w-[200px]">
                <input
                  type="text"
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                  placeholder={t('skills.customAgentPathPlaceholder')}
                  className="flex-1 block py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input font-mono rounded-r-none"
                />
                <button
                  type="button"
                  onClick={handlePick}
                  className="hub-btn ghost flex items-center gap-1"
                  style={{ height: 38, borderRadius: '0 6px 6px 0', border: '1px solid var(--hub-line)', borderLeft: 'none' }}
                  title={t('skills.pickFolder')}
                >
                  <Folder size={14} />
                </button>
              </div>
              <button type="button" onClick={handleCreate} disabled={creating} className="hub-btn primary flex items-center gap-1">
                {creating ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}
                {t('skills.addCustomAgent')}
              </button>
            </div>
          </div>

          {/* Search by name (below the add form) */}
          <div className="hub-card flex items-center gap-2 px-2.5" style={{ height: 32, background: 'var(--hub-surface)' }}>
            <Search size={13} style={{ color: 'var(--hub-ink-3)' }} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('skills.searchAgents') || t('common.searchPlaceholder') || 'Search…'}
              className="flex-1 bg-transparent outline-none text-[13px]"
              style={{ color: 'var(--hub-ink)' }}
            />
            {search && (
              <button onClick={() => setSearch('')} className="hub-icon-btn sm">
                <X size={11} />
              </button>
            )}
          </div>
        </div>

        {/* Scrollable agent list */}
        <div className="flex-1 overflow-y-auto p-5">
          {loading ? (
            <div className="flex items-center justify-center py-10 text-[var(--hub-ink-3)]">
              <Loader2 size={15} className="animate-spin" />
            </div>
          ) : filtered.length === 0 ? (
            <div className="hub-card p-8 text-center text-[13px]" style={{ color: 'var(--hub-ink-3)' }}>
              {search ? t('pages.rag.noResults') : t('skills.noAgents')}
            </div>
          ) : (
            <div className="hub-card overflow-hidden" style={{ background: 'var(--hub-surface)' }}>
              {filtered.map((a, idx) => (
                <div
                  key={a.id}
                  style={{
                    padding: '10px 14px',
                    borderTop: idx === 0 ? 0 : '1px solid var(--hub-line-2)',
                  }}
                >
                  <div className="flex items-center justify-between gap-3 w-full">
                    <div className="flex flex-col gap-0.5 min-w-0 flex-1">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="truncate text-[13px] font-medium" style={{ color: 'var(--hub-ink)' }} title={a.name}>
                          {a.name}
                        </span>
                        <span className="hub-tag whitespace-nowrap flex-shrink-0" style={{ fontSize: 10 }}>
                          {a.custom ? t('skills.customAgentTag') : t('skills.builtinAgentTag')}
                        </span>
                      </div>
                      <span className="hub-mono truncate" style={{ fontSize: 11, color: 'var(--hub-ink-3)' }} title={a.skillsPath}>
                        {a.skillsPath}
                      </span>
                    </div>
                    {a.custom && (
                      <button
                        className="hub-icon-btn sm flex-shrink-0"
                        onClick={() => setDeleteId(a.id)}
                        title={t('skills.uninstall')}
                        style={{ color: 'var(--hub-err)' }}
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 p-5 border-t border-[var(--hub-line-2)]">
          <button onClick={onClose} className="hub-btn">
            {t('skills.close')}
          </button>
        </div>
      </div>

      {deleteId && (
        <ConfirmDialog
          isOpen={!!deleteId}
          onClose={() => setDeleteId(null)}
          onConfirm={handleDeleteConfirm}
          title={t('skills.deleteAgent')}
          message={t('skills.deleteAgentConfirm')}
          variant="danger"
        />
      )}
    </div>
  );
};

// ───────────────────────────────────────────────────────────────────────────
// SkillsPage
// ───────────────────────────────────────────────────────────────────────────
const SkillsPage: React.FC = () => {
  const { t } = useTranslation();
  const { auth } = useAuth();
  const { showToast } = useToast();
  const { skills, loading, error, setError, importSkills, exportSkills, removeSkill, uninstallSkill, triggerRefresh: refreshSkills } = useSkillData();

  // 顶部「刷新」按钮（同服务器页）。
  const [isRefreshing, setIsRefreshing] = useState(false);
  const handleRefresh = () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    refreshSkills();
    setTimeout(() => setIsRefreshing(false), 600);
  };

  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const [showImport, setShowImport] = useState(false);
  const [showDiscover, setShowDiscover] = useState(false);
  const [showTools, setShowTools] = useState(false);
  const canManageSkillConfig = usePermissionPoint('settings.skillConfig');
  const [showAgentMgmt, setShowAgentMgmt] = useState(false);
  const [viewSkillId, setViewSkillId] = useState<string | null>(null);
  const [publicationSkill, setPublicationSkill] = useState<Skill | null>(null);
  const [showExport, setShowExport] = useState(false);
  // B13/T14.2：技能设置弹层（历史版本留存数）。
  const [showSkillSettings, setShowSkillSettings] = useState(false);
  // B13/T14.3：历史修订抽屉目标（id + 展示名）。
  const [historySkill, setHistorySkill] = useState<{ id: string; name: string } | null>(null);
  // B13/T14.2：技能设置弹层（历史版本留存数）。
  const [installSkill, setInstallSkill] = useState<Skill | null>(null);
  const [skillToDelete, setSkillToDelete] = useState<Skill | null>(null);

  const isAdmin = auth.user?.isAdmin;

  // ── 搜索/分页后端化 ──（同 PromptsPage/ResourcesPage：SQL LIKE + ORDER BY
  // dir_name + LIMIT/OFFSET，空搜索=后端全量分页；FS 存在性过滤在后端）
  const [pageItems, setPageItems] = useState<Skill[]>([]);
  const [pageTotal, setPageTotal] = useState(0);
  const [pageLoading, setPageLoading] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const reqIdRef = useRef(0);

  useEffect(() => {
    const id = ++reqIdRef.current;
    setPageLoading(true);
    const timer = setTimeout(async () => {
      try {
        // backend page is 0-based; the UI's `page` is 1-based
        const res = await searchSkills(search.trim(), page - 1, pageSize);
        if (id !== reqIdRef.current) return;
        setPageItems(res.items);
        setPageTotal(res.total);
        setPageError(null);
      } catch (e) {
        if (id !== reqIdRef.current) return;
        // 失败不再静默吞掉：未认证/无权限时呈现空态会误导用户。
        setPageItems([]);
        setPageTotal(0);
        setPageError(e instanceof Error ? e.message : String(e));
      } finally {
        if (id === reqIdRef.current) setPageLoading(false);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [search, page, pageSize, skills]);

  const visibleSkills = pageItems;
  const totalPages = Math.max(1, Math.ceil(pageTotal / pageSize));
  const safePage = Math.min(page, totalPages);
  useEffect(() => {
    if (safePage !== page) setPage(safePage);
  }, [safePage, page]);
  const pagination = {
    page: safePage,
    limit: pageSize,
    total: pageTotal,
    totalPages,
    hasNextPage: safePage < totalPages,
    hasPrevPage: safePage > 1,
  };

  // existingDirNames removed: "already imported" is now a filesystem check
  // (ScannedSkill.alreadyImported, set by the backend scanning the library dir),
  // not a DB-derived set.

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // 全选本页：一键勾选/取消当前页全部技能。选择集跨页持久（selectedIds 可含
  // 其他页的技能），本操作只影响当前页条目；已全选时按钮变「取消全选」。
  const allVisibleSkillsSelected =
    visibleSkills.length > 0 && visibleSkills.every((s) => selectedIds.has(s.id));
  const toggleSelectAllVisibleSkills = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const s of visibleSkills) {
        if (allVisibleSkillsSelected) next.delete(s.id);
        else next.add(s.id);
      }
      return next;
    });
  };

  // B13/T14.3：同名冲突待决条目（弹三选后带 import_mode 重提）。
  const [conflictItems, setConflictItems] = useState<Array<{ agentId: string; dirName: string }>>([]);

  const handleImport = async (items: Array<{ agentId: string; dirName: string }>) => {
    const result = await importSkills(items);
    if (result.success) {
      const conflicts = (result.data?.results ?? []).filter((r) => r.conflict);
      if (conflicts.length > 0) {
        // ask 模式（默认）：同名条目挂起，弹三选；其余条目按原样计。
        setConflictItems(
          items.filter((it) =>
            conflicts.some(
              (c) => ('dirName' in c ? c.dirName : (c as { dir_name?: string }).dir_name) === it.dirName,
            ),
          ),
        );
        const okCount = (result.data?.successCount ?? 0);
        if (okCount > 0) showToast(t('skills.importSuccess', { count: okCount }), 'success');
        return { success: false, data: result.data, conflict: true };
      }
      showToast(t('skills.importSuccess', { count: result.data?.successCount ?? 0 }), 'success');
    }
    return { success: result.success, data: result.data };
  };

  // 三选落定：overwrite（旧内容照常入史后覆盖）/ add（派生名共存）/ 取消。
  const resolveConflicts = async (mode: 'overwrite' | 'add' | 'cancel') => {
    const items = conflictItems;
    setConflictItems([]);
    if (mode === 'cancel' || items.length === 0) return;
    const result = await importSkills(items.map((it) => ({ ...it, importMode: mode })));
    if (result.success) {
      showToast(t('skills.importSuccess', { count: result.data?.successCount ?? 0 }), 'success');
      const failed = (result.data?.results ?? []).filter((r) => !r.success).length;
      if (failed > 0) showToast(t('skills.importPartialFailure', { count: failed }), 'error');
    }
  };

  const handleExport = async (agentIds: string[], method: 'symlink' | 'copy') => {
    const result = await exportSkills(Array.from(selectedIds), agentIds, method);
    if (result.success) {
      const ok = (result.data || []).filter((r) => r.success).length;
      showToast(t('skills.exportSuccess', { count: ok }), 'success');
      setSelectedIds(new Set());
    }
    return result;
  };

  // 批量发布范围（ExportDialog 可选步骤）：对勾选的技能逐个写发布范围。
  // enabled=true / visibility 按目标推导（global → 'public'，组 → 'group'）；
  // 共享字段保持各自现状（不批量清空）。逐个调用 updateSkillSharing，
  // 返回成功更新的数量；单个失败不中断其余。
  const handleBulkPublish = async (payload: { global: boolean; groupIds: string[] }) => {
    const targets = skills.filter((s) => selectedIds.has(s.id));
    let updated = 0;
    let firstError: string | null = null;
    for (const s of targets) {
      try {
        await updateSkillSharing(s.id, {
          enabled: true,
          global: payload.global,
          groupIds: payload.global ? (s.groupIds ?? []) : payload.groupIds,
          visibility: payload.global ? 'public' : 'group',
          sharedWithUsers: s.sharedWithUsers ?? [],
          sharedWithUserGroups: s.sharedWithUserGroups ?? [],
        });
        updated += 1;
      } catch (err) {
        firstError = firstError ?? (err instanceof Error ? err.message : null);
      }
    }
    if (updated > 0) refreshSkills();
    return { success: firstError === null || updated > 0, message: firstError ?? undefined, updated };
  };

  const handleInstall = async (
    skillId: string,
    agentIds: string[],
    method: 'symlink' | 'copy',
  ) => {
    // Install = export this single skill to the chosen agents with the chosen
    // method. The backend (Phase 2) deletes any previous install for the same
    // (skill, agent) and reinstalls — so switching symlink↔copy works.
    const result = await exportSkills([skillId], agentIds, method);
    return result;
  };

  const handleDelete = async (id: string, cleanupAgentIds: string[]) => {
    const result = await removeSkill(id, cleanupAgentIds);
    if (result.success) {
      showToast(t('skills.deleteSuccess'), 'success');
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
    return result;
  };

  const handleUninstall = async (skillId: string, agentId: string) => {
    const result = await uninstallSkill(skillId, agentId);
    if (result.success) {
      showToast(t('skills.uninstallSuccess'), 'success');
    }
    return result;
  };

  const handleOpenSkillLibrary = async (id: string) => {
    try {
      await openSkillLibrary(id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('skills.openPathError'), 'error');
    }
  };

  return (
    <div>
      <div className="flex items-end justify-between gap-4 mb-6">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="hub-h1">{t('pages.skills.title')}</h1>
            <button
              type="button"
              onClick={() => setShowTools(true)}
              className="hub-btn sm"
              title={t('groups.viewTools')}
            >
              {t('groups.viewTools')}
            </button>
          </div>
          <p className="hub-sub">
            <span className="hub-num">{skills.length}</span> {t('nav.skills').toLowerCase()}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={handleRefresh} className="hub-btn" disabled={isRefreshing} aria-label={t('common.refresh')}>
            <RefreshCw size={13} className={isRefreshing ? 'animate-spin' : ''} />
            {t('common.refresh')}
          </button>
          {isAdmin && (
            <>
              <button onClick={() => setShowAgentMgmt(true)} className="hub-btn">
                <FolderPlus size={13} /> {t('skills.agentManagement')}
              </button>
              <button onClick={() => setShowDiscover(true)} className="hub-btn">
                <Globe size={13} /> {t('skills.discoverTitle')}
              </button>
              {canManageSkillConfig && (
                <button onClick={() => setShowSkillSettings(true)} className="hub-btn">
                  <SlidersHorizontal size={13} /> {t('settings.skillConfig.title')}
                </button>
              )}
              <button onClick={() => setShowImport(true)} className="hub-btn primary">
                <Plus size={13} /> {t('skills.importExisting')}
              </button>
            </>
          )}
        </div>
      </div>

      {error && (
        <div
          className="hub-card flex items-center justify-between gap-3 mb-4"
          style={{
            padding: '10px 14px',
            borderColor: 'oklch(0.85 0.1 25)',
            background: 'oklch(0.97 0.03 25)',
            color: 'var(--hub-err)',
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <X size={14} className="flex-shrink-0" />
            <span className="truncate text-[13px]">{error}</span>
          </div>
          <button className="hub-icon-btn sm" onClick={() => setError(null)}>
            <X size={13} />
          </button>
        </div>
      )}

      {/* Toolbar */}
      {!loading && skills.length > 0 && (
        <div className="flex items-center gap-2 mb-4 flex-wrap">
          <div
            className="hub-card flex items-center gap-2 px-2.5 flex-1"
            style={{ height: 30, background: 'var(--hub-surface)', maxWidth: 360 }}
          >
            <Search size={13} style={{ color: 'var(--hub-ink-3)' }} />
            <input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1); // 搜索词变化回到第 1 页（钳制只防越界，不回首页）
              }}
              className="flex-1 bg-transparent outline-none text-[13px]"
              style={{ color: 'var(--hub-ink)' }}
              placeholder={t('common.searchPlaceholder') || 'Search…'}
            />
            {search && (
              <button onClick={() => setSearch('')} className="hub-icon-btn sm">
                <X size={11} />
              </button>
            )}
          </div>

          <div className="ml-auto flex items-center gap-2">
            {selectedIds.size > 0 && (
              <button onClick={() => setShowExport(true)} className="hub-btn primary">
                <Upload size={13} /> {t('skills.exportToAgent')}
                <span className="hub-mono" style={{ fontSize: 11, opacity: 0.8 }}>
                  {selectedIds.size}
                </span>
              </button>
            )}
          </div>
        </div>
      )}

      {loading ? (
        <div className="hub-card p-10 text-center" style={{ color: 'var(--hub-ink-3)' }}>
          {t('app.loading')}
        </div>
      ) : skills.length === 0 ? (
        <div className="hub-card p-10 text-center" style={{ color: 'var(--hub-ink-3)' }}>
          <div className="flex flex-col items-center gap-3">
            <div
              className="grid place-items-center"
              style={{
                width: 40,
                height: 40,
                borderRadius: 10,
                border: '1px solid var(--hub-line)',
                background: 'var(--hub-bg-2)',
              }}
            >
              <Eye size={18} />
            </div>
            <div className="font-medium" style={{ color: 'var(--hub-ink-2)', fontSize: 13 }}>
              {t('skills.empty')}
            </div>
            {isAdmin && (
              <button
                onClick={() => setShowImport(true)}
                className="hub-btn ghost sm"
                style={{ color: 'var(--hub-accent)' }}
              >
                <Plus size={12} /> {t('skills.importFirst')}
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          {pageError && (
            <div className="hub-card p-3 mb-3 text-[13px]" style={{ color: 'var(--hub-err)' }} role="alert">
              {pageError}
            </div>
          )}
          {visibleSkills.length === 0 ? (
            <div className="hub-card p-10 text-center" style={{ color: 'var(--hub-ink-3)' }}>
              {t('common.noResults')}
            </div>
          ) : (
            <div className="hub-card overflow-hidden">
              {visibleSkills.map((skill, idx) => {
                const checked = selectedIds.has(skill.id);
                return (
                  <div
                    key={skill.id}
                    className="flex items-center justify-between transition-colors hover:bg-[var(--hub-surface-hover)]"
                    style={{
                      padding: '12px 16px',
                      borderTop: idx === 0 ? 0 : '1px solid var(--hub-line-2)',
                      background: checked ? 'var(--hub-surface)' : undefined,
                    }}
                  >
                    <div className="flex items-center gap-2.5 flex-1 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSelect(skill.id)}
                        className="hub-checkbox flex-shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap min-w-0">
                          <span
                            className="font-medium truncate"
                            style={{ fontSize: 13.5, color: 'var(--hub-ink)', maxWidth: 250 }}
                            title={skill.name}
                          >
                            {skill.name}
                          </span>
                          <VisibilityLabel visibility={skill.visibility ?? 'private'} />
                          <span
                            className="hub-mono truncate"
                            style={{ fontSize: 11.5, color: 'var(--hub-ink-3)', maxWidth: 200 }}
                            title={skill.dirName}
                          >
                            {skill.dirName}
                          </span>
                        </div>
                        {skill.exports.length > 0 && (
                          <div className="flex items-center gap-1.5 flex-wrap mt-1">
                            <span
                              className="hub-mono"
                              style={{ fontSize: 10, color: 'var(--hub-ink-3)' }}
                            >
                              {t('skills.installedAgents')}:
                            </span>
                            {skill.exports.map((ex) => (
                              <span
                                key={ex.agentId}
                                className="hub-tag"
                                style={{
                                  fontSize: 10,
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 3,
                                  background: 'var(--hub-bg-2)',
                                  color: 'var(--hub-ink-2)',
                                }}
                                title={`${ex.agentName} (${ex.method === 'symlink' ? t('skills.symlink') : t('skills.fileCopy')})`}
                              >
                                {ex.method === 'symlink' ? <Link2 size={10} /> : <CopyIcon size={10} />}
                                {ex.agentName.length > 30 ? ex.agentName.slice(0, 30) + '…' : ex.agentName}
                              </span>
                            ))}
                          </div>
                        )}
                        {skill.description && (
                          <div className="truncate mt-0.5" style={{ fontSize: 12, color: 'var(--hub-ink-3)' }}>
                            {skill.description}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 ml-3">
                      {(isAdmin || (skill.owner && skill.owner === auth.user?.username)) && (
                        <button
                          onClick={() => setPublicationSkill(skill)}
                          className="hub-icon-btn sm"
                          title={t('skills.publication')}
                        >
                          <Rocket size={13} />
                        </button>
                      )}
                      {isAdmin && (
                        <button
                          onClick={() => setInstallSkill(skill)}
                          className="hub-icon-btn sm"
                          title={t('skills.install')}
                          style={{ color: 'var(--hub-accent)' }}
                        >
                          <PackageCheck size={13} />
                        </button>
                      )}
                      <button
                        onClick={() => setViewSkillId(skill.id)}
                        className="hub-icon-btn sm"
                        title={t('skills.view')}
                      >
                        <Eye size={13} />
                      </button>
                      {/* B13/T14.3：历史修订抽屉入口 */}
                      <button
                        onClick={() => setHistorySkill({ id: skill.id, name: skill.name || skill.dirName })}
                        className="hub-icon-btn sm"
                        title={t('skills.revisionHistory')}
                        style={{ color: 'var(--hub-ink-2)' }}
                      >
                        <History size={13} />
                      </button>
                      <button
                        onClick={() => handleOpenSkillLibrary(skill.id)}
                        className="hub-icon-btn sm"
                        title={t('skills.openSkillFolder')}
                        style={{ color: 'var(--hub-ink-3)' }}
                      >
                        <Folder size={13} />
                      </button>
                      {isAdmin && (
                        <button
                          onClick={() => setSkillToDelete(skill)}
                          className="hub-icon-btn sm"
                          title={t('skills.delete')}
                          style={{ color: 'var(--hub-err)' }}
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Pagination footer */}
          <div className="flex items-center mt-4 text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
            <div className="flex-[2] flex items-center gap-2">
              {visibleSkills.length > 0 && (
                <button
                  onClick={toggleSelectAllVisibleSkills}
                  className="hub-btn sm whitespace-nowrap"
                  style={{ flexShrink: 0 }}
                  title={allVisibleSkillsSelected ? t('skills.deselectAllPage') : t('skills.selectAllPage')}
                >
                  <ListChecks size={12} />
                  {allVisibleSkillsSelected ? t('skills.deselectAllPage') : t('skills.selectAllPage')}
                </button>
              )}
              <span>
                {t('common.showing', {
                  start: (pagination.page - 1) * pagination.limit + 1,
                  end: Math.min(pagination.page * pagination.limit, pagination.total),
                  total: pagination.total,
                })}
              </span>
            </div>
            <div className="flex-[4] flex justify-center">
              {pagination.totalPages > 1 && (
                <Pagination
                  currentPage={pagination.page}
                  totalPages={pagination.totalPages}
                  onPageChange={setPage}
                  disabled={loading}
                />
              )}
            </div>
            <div className="flex-[2] flex items-center justify-end gap-2">
              <label htmlFor="perPage">{t('common.itemsPerPage')}:</label>
              <Select
                id="perPage"
                value={String(pageSize)}
                onChange={(nextValue) => {
                  setPageSize(Number(nextValue));
                  setPage(1);
                }}
                disabled={loading}
                size="sm"
                style={{ width: 70 }}
                options={[
                  { value: '5', label: '5' },
                  { value: '10', label: '10' },
                  { value: '20', label: '20' },
                  { value: '50', label: '50' },
                ]}
              />
            </div>
          </div>
        </>
      )}

      {/* Agent management dialog */}
      {showAgentMgmt && <AgentManagementDialog onClose={() => setShowAgentMgmt(false)} />}

      {/* Discover dialog (P4-1: skills.sh search + remote install) */}
      {showDiscover && (
        <DiscoverDialog
          onClose={() => setShowDiscover(false)}
          onImported={(count) => {
            showToast(t('skills.importSuccess', { count }), 'success');
            refreshSkills();
          }}
        />
      )}

      {/* Import dialog */}
      {showImport && (
        <ImportDialog
          onImport={handleImport}
          onImported={refreshSkills}
          onConflict={(items) => setConflictItems(items)}
          onClose={() => setShowImport(false)}
        />
      )}

      {/* View dialog */}
      {viewSkillId && (
        <ViewDialog
          skillId={viewSkillId}
          onUninstall={handleUninstall}
          onClose={() => setViewSkillId(null)}
        />
      )}

      {publicationSkill && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: 'rgba(0,0,0,0.45)' }}
          onClick={() => setPublicationSkill(null)}
        >
          <div
            className="hub-card"
            style={{
              width: 640,
              maxWidth: '100%',
              maxHeight: '85vh',
              overflowY: 'auto',
              padding: 16,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <PublicationEditor
              skill={publicationSkill}
              onSaved={(updated) => {
                setPublicationSkill(updated);
                setPageItems((prev) =>
                  prev.map((it) => (it.id === updated.id ? updated : it)),
                );
                // 发布状态改变 skills.group_ids——共享技能库（GroupCard
                // 徽章/GroupsPage chips 的数据源）必须同步刷新，否则其他
                // 页面停留在保存前的关联状态。
                refreshSkills();
              }}
            />
            <div className="flex justify-end" style={{ marginTop: 12 }}>
              <button className="hub-btn sm" onClick={() => setPublicationSkill(null)}>
                {t('common.close')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Export dialog (bulk, multi-select)：批量安装技能 + 可选批量发布范围 */}
      {showExport && (
        <ExportDialog
          selectedCount={selectedIds.size}
          onExport={handleExport}
          onPublish={handleBulkPublish}
          onClose={() => setShowExport(false)}
        />
      )}

      {/* B13/T14.2：技能设置弹层（历史版本留存数） */}
      {showSkillSettings && (
        <SkillSettingsDialog onClose={() => setShowSkillSettings(false)} />
      )}

      {/* B13/T14.3：同名导入三选弹层 */}
      {conflictItems.length > 0 && (
        <div
          className="fixed inset-0 z-[68] flex items-center justify-center"
          style={{ background: 'rgba(0,0,0,0.45)' }}
        >
          <div
            className="rounded-lg shadow-2xl border w-[460px] max-w-[90vw]"
            style={{ background: 'var(--hub-surface)', borderColor: 'var(--hub-line-2)' }}
          >
            <div className="px-5 py-4">
              <h3 className="text-sm font-medium mb-2" style={{ color: 'var(--hub-ink)' }}>
                {t('skills.importConflictTitle', { count: conflictItems.length })}
              </h3>
              <p className="text-xs mb-1" style={{ color: 'var(--hub-ink-3)' }}>
                {t('skills.importConflictNames', { names: conflictItems.map((i) => i.dirName).join(', ') })}
              </p>
              <p className="text-xs" style={{ color: 'var(--hub-ink-3)' }}>
                {t('skills.importConflictHelp')}
              </p>
            </div>
            <div className="flex flex-wrap justify-end gap-2 px-5 pb-4">
              <button onClick={() => void resolveConflicts('cancel')} className="hub-btn">
                {t('common.cancel')}
              </button>
              <button
                onClick={() => void resolveConflicts('add')}
                className="hub-btn"
                title={t('skills.importConflictAddHelp')}
              >
                {t('skills.importConflictAdd')}
              </button>
              <button
                onClick={() => void resolveConflicts('overwrite')}
                className="hub-btn primary"
                title={t('skills.importConflictOverwriteHelp')}
              >
                {t('skills.importConflictOverwrite')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* B13/T14.3：历史修订抽屉 */}
      {historySkill && (
        <SkillRevisionHistory
          skillId={historySkill.id}
          skillName={historySkill.name}
          onClose={() => setHistorySkill(null)}
        />
      )}

      {/* Install dialog (per-row, single skill → multiple agents) */}
      {installSkill && (
        <InstallDialog
          skill={installSkill}
          onInstall={handleInstall}
          onUninstall={handleUninstall}
          onClose={() => setInstallSkill(null)}
        />
      )}

      {/* Delete dialog (with optional cleanup of exported copies) */}
      {skillToDelete && (
        <DeleteSkillDialog
          skill={skillToDelete}
          onDelete={handleDelete}
          onClose={() => setSkillToDelete(null)}
        />
      )}

      {/* 查看工具（同服务器/RAG/决策）：展示技能 MCP 工具目录 */}
      {showTools && <SkillToolsDialog onClose={() => setShowTools(false)} />}
    </div>
  );
};

/** 技能 MCP 工具（skill_list / skill_get / skill_get_file）
 *  查看弹窗：镜像 RAG / 决策页的 ToolsDialog。数据来自开启了技能投递
 *  （tools/both）的分组的 tools/list；未开启任何分组时给出提示。 */
export const SkillToolsDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { t } = useTranslation();
  const { allServers } = useServerData();
  // 技能工具现挂在内置 mcphub-desktop 服务器（库非空即暴露），直接取其
  // 实时目录中的 skill_list / skill_get / skill_get_file
  // 三个工具——与服务器卡片所见一致（名称与 skill_mcp_tools.rs SKILL_TOOL_NAMES 对齐）。
  const tools = useMemo(() => {
    const builtin = allServers.find((s) => s.name === 'mcphub-desktop');
    return (builtin?.tools ?? [])
      .filter((tool) =>
        ['skill_list', 'skill_get', 'skill_get_file'].includes(
          String(tool.name ?? ''),
        ),
      )
      .map((tool) => ({
        name: tool.name,
        description: tool.description ?? '',
        inputSchema: tool.inputSchema as unknown as Record<string, unknown> | undefined,
      }));
  }, [allServers]);
  const loading = false;
  const error = '';
  const noSource = tools.length === 0;

  return (
    <div
      className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t('groups.viewTools')}
    >
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-2xl w-full mx-4 border border-gray-100 dark:border-gray-700 max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
          <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">
            {t('groups.viewTools')} · {t('pages.skills.title')}
          </h2>
          <button onClick={onClose} className="hub-icon-btn sm" aria-label={t('common.close')}>
            <X size={16} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {loading ? (
            <div className="flex items-center gap-2 text-[13px]" style={{ color: 'var(--hub-ink-3)' }}>
              <Loader2 size={14} className="animate-spin" /> {t('common.loading')}
            </div>
          ) : noSource ? (
            <div className="text-[13px]" style={{ color: 'var(--hub-ink-3)' }}>
              {t('groups.skillsDeliveryHint')}
            </div>
          ) : error ? (
            <div className="text-[13px]" style={{ color: 'var(--hub-err)' }}>{error}</div>
          ) : tools.length === 0 ? (
            <div className="text-[13px]" style={{ color: 'var(--hub-ink-3)' }}>
              {t('groups.toolsEmpty')}
            </div>
          ) : (
            tools.map((tool, idx) => {
              const name = String(tool.name ?? '');
              const desc = String(tool.description ?? '');
              const schema = tool.inputSchema as unknown as Record<string, unknown> | undefined;
              const props = (schema?.properties ?? {}) as Record<string, Record<string, unknown>>;
              const required = (schema?.required ?? []) as string[];
              return (
                <div
                  key={`${name}-${idx}`}
                  className="hub-card"
                  style={{ padding: '12px 14px', background: 'var(--hub-surface)' }}
                >
                  <div className="flex items-center gap-2 mb-1.5">
                    <span className="hub-mono text-[13px] font-medium" style={{ color: 'var(--hub-ink)' }}>
                      {name}
                    </span>
                  </div>
                  <p className="text-[12.5px] mb-2" style={{ color: 'var(--hub-ink-2)' }}>{desc}</p>
                  {Object.keys(props).length > 0 && (
                    <div className="text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
                      {Object.entries(props).map(([key, prop]) => (
                        <div key={key} className="hub-mono">
                          {key}
                          {required.includes(key) && <span style={{ color: 'var(--hub-err)' }}> *</span>}
                          {prop?.type ? ` (${String(prop.type)})` : ''}
                          {prop?.description ? ` — ${String(prop.description)}` : ''}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};


/** B13/T14.2：技能设置弹层——历史版本留存数（skillRevisionRetention，
 *  clamp 1–100 缺省 5，写入 systemConfig；对齐 rag.historyRetention 同域）。 */
function SkillSettingsDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [retention, setRetention] = useState<number | null>(null);
  const [temp, setTemp] = useState<number>(5);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    apiGet('/system-config')
      .then((data) => {
        if (cancelled || !data?.success || !data.data) return;
        const v = Number(data.data.skillRevisionRetention);
        const loaded = Number.isFinite(v) && v >= 1 ? v : 5;
        setRetention(loaded);
        setTemp(loaded);
      })
      .catch(() => {
        if (!cancelled) setRetention(5);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const save = async () => {
    setSaving(true);
    try {
      const clamped = Math.max(1, Math.min(100, Math.floor(Number(temp) || 5)));
      const data = await apiPut('/system-config', { skillRevisionRetention: clamped });
      if (data?.success) {
        setRetention(clamped);
        setTemp(clamped);
        showToast(t('settings.systemConfigUpdated'), 'success');
        onClose();
      } else {
        showToast(data?.error || t('errors.failedToUpdateSystemConfig'), 'error');
      }
    } catch {
      showToast(t('errors.failedToUpdateSystemConfig'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const dirty = retention !== null && Number(temp) !== retention;

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center"
      style={{ background: 'rgba(0,0,0,0.45)' }}
      onClick={onClose}
    >
      <div
        className="rounded-lg shadow-2xl border w-[420px] max-w-[90vw]"
        style={{ background: 'var(--hub-surface)', borderColor: 'var(--hub-line-2)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3" style={{ borderBottom: '1px solid var(--hub-line-2)' }}>
          <h3 className="text-sm font-medium" style={{ color: 'var(--hub-ink)' }}>
            {t('pages.skills.skillSettings')}
          </h3>
          <button onClick={onClose} className="hub-icon-btn sm" aria-label="close">
            <X size={14} />
          </button>
        </div>
        <div className="px-5 py-4 space-y-3">
          {/* 与 RAG「文档历史留存数量」同款滑杆样式：label + 可编辑数值 + range。 */}
          <div>
            <div className="flex items-center justify-between mb-1 gap-2">
              <label htmlFor="skill-revision-retention" className="text-[13px] font-medium" style={{ color: 'var(--hub-ink)' }}>
                {t('settings.skillConfig.revisionRetention')}
              </label>
              <span className="hub-mono text-[12px] flex items-center gap-1.5" style={{ color: 'var(--hub-ink-3)' }}>
                <input
                  id="skill-revision-retention"
                  aria-describedby="skill-revision-retention-description"
                  type="number"
                  min={1}
                  max={100}
                  value={temp}
                  onChange={(e) => {
                    const v = parseInt(e.target.value, 10);
                    if (Number.isNaN(v)) return;
                    setTemp(Math.max(1, Math.min(100, v)));
                  }}
                  disabled={saving}
                  className="hub-mono text-[12px] text-right"
                  style={{ width: 56, background: 'var(--hub-bg-2)', color: 'var(--hub-ink)' }}
                />
                <span style={{ fontSize: 10 }}>(1–100)</span>
              </span>
            </div>
            <input
              type="range"
              min={1}
              max={100}
              step={1}
              value={Math.max(1, Math.min(temp, 100))}
              disabled={saving}
              onChange={(e) => {
                const v = parseInt(e.target.value, 10);
                if (Number.isNaN(v)) return;
                setTemp(v);
              }}
              className="w-full"
              style={{ accentColor: 'var(--hub-accent)' }}
            />
            <p id="skill-revision-retention-description" className="mt-1 text-[12px] flex items-start gap-1" style={{ color: 'var(--hub-ink-3)' }}>
              <Info size={12} className="flex-shrink-0 mt-0.5" />
              <span>{t('settings.skillConfig.revisionRetentionDescription')}</span>
            </p>
          </div>
        </div>
        <div className="flex justify-end gap-2 px-5 py-3" style={{ borderTop: '1px solid var(--hub-line-2)' }}>
          <button onClick={onClose} className="hub-btn">
            {t('common.cancel')}
          </button>
          <button onClick={() => void save()} disabled={saving || !dirty} className="hub-btn primary">
            {t('common.save')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default SkillsPage;
