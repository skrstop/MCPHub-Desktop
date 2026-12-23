import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
  Upload,
  SlidersHorizontal,
  Trash2,
  Eye,
  Layers,
  Info,
  X,
  Loader2,
  FileText,
  FolderOpen,
  Pencil,
  Search,
  Sparkles,
  Tag,
  Download,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code,
  Plus,
  Minus,
  RefreshCw,
  Link2,
  Copy as CopyIcon,
  HelpCircle,
  AlertTriangle,
  CircleHelp,
  ListChecks,
  FolderTree,
  List as ListIcon,
  Globe,
  Wrench,
  ChevronsDownUp,
  ChevronsUpDown,
  Ban,
  History,
  GitCompare,
  CornerUpLeft,
} from 'lucide-react';
import GitIcon from '@/components/icons/GitIcon';
import { Select } from '@/components/ui/Select';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { Switch } from '@/components/ui/ToggleGroup';
import Pagination from '@/components/ui/Pagination';
import FileTypeRenderer from '@/components/ui/FileTypeRenderer';
import { isExtractedSource } from '@/utils/fileType';
import { fileIcon } from '@/utils/fileIcon';
import { parseUnifiedDiff, type DiffSideKind } from '@/utils/diffParse';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { isTauri } from '@/utils/tauriClient';
import { useToast } from '@/contexts/ToastContext';

import { useRagData } from '@/hooks/useRagData';
import ReindexDialog from '@/components/ReindexDialog';
import { useSettingsData } from '@/hooks/useSettingsData';
import { useDomainAccess } from '@/utils/domainAccess';
import { getRagTools, ragDocSearchPaged, ragTagSearchPaged, getOcrStatus, pickRagGitRepo, cancelRagGitPick, getGitSourceErrors, listRagExcludedPaths, setRagExcludedPaths, refreshRagSource, previewRagSourceUpdate, getRagGitCloneDir, setRagSourceAlias, listRagDocHistory, getRagDocHistory, deleteRagDocHistory, diffRagDocHistory, openRagDocHistorySource, openRagDocHistoryLocation, restoreRagDocHistory } from '@/services/ragService';
import RagDocTree, { type RagDocTreeHandle } from '@/components/ui/RagDocTree';
import { RagDoc, RagDocHistoryVersion, RagDocInfo, RagModelInfo, RagFolderScan, RagScanFile, RagPickedFile, RagSettings, RagTagStat, RagUpdateCheck, RagOcrStatus, BatchPreview, DocSource, GitSourceError } from '@/types';

const formatSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};

// UTF-8 byte length of a string (matches the backend's byte-offset paging, so
// the "已加载 X / 全部 Y" hint stays consistent with the server's totals).
const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length;

// ─── 数据源 / 树形视图（需求1/2/3）───
// 评审 mock 已删除（P4 ⑤）：Git 拉取/文档列表全部走真实后端
// （pick_rag_git_repo / classify_source；数据源注册表已移除，凭证存 keyring）。
// 详见 doc/rag_data_source_tree_plan_20260909.md。

// 字节格式化（B/KB/MB/GB）——拉取进度显示用。
const formatBytes = (n: number): string => {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
};

// 秒 → m分s秒 / m分（导入浮层耗时显示用；负值/NaN 兜底为 0）。
const formatElapsed = (ms: number): string => {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `${m}m${s.toString().padStart(2, '0')}s` : `${s}s`;
};

// SSH 远程识别（与后端 git.rs::validate_url 同口径）：`ssh://[user@]host/...`
// 或 SCP 风格 `[user@]host:path`（显式 user@ 才算，避免误吞本地路径）。
// SSH 认证走本机 ssh key/agent，账密表单不适用。
const isSshGitUrl = (u: string): boolean => {
  const s = u.trim();
  if (s.startsWith('ssh://')) return true;
  const colon = s.indexOf(':');
  return colon > 0 && !s.slice(0, colon).includes('/') && s.slice(0, colon).includes('@');
};


// ─── 导入方式（软链接 / 文件拷贝）—— 已接真实后端 ───
// 阶段 0 UI 预览已完成并定稿，mock 开关置 false 后所有交互走真实后端。
// 详见 doc/rag_import_method_20260821.md。保留 `MockDocInfo`/`MockUpdateCheck`/
// `BatchProgress` 类型别名以复用阶段 0 的 dialog 组件签名（这些类型与真实后端
// 类型 RagDocInfo/RagUpdateCheck 一致或为其超集）。
const MOCK_IMPORT_METHOD: boolean = false;

type MockMethod = 'symlink' | 'copy';

// 真实 RagDocInfo 已含 method/originalPath/md5/lostOriginal（types/index.ts）。
// 这里仅保留一个供 dialog 组件签名使用的类型别名（阶段 0 遗留，无运行时影响）。
type MockDocInfo = RagDocInfo;

// 真实 RagUpdateCheck 已含 lostOriginal；保留别名供 UpdateDialog 复用。
type MockUpdateCheck = RagUpdateCheck;

/** 路径前缀判定：child == root 或 child 在 root 之下（与后端
    path_under_root 语义一致：忽略尾随斜杠 + 双侧 `\`→`/` 归一 +
    Windows/macOS 大小写折叠——后端 src/rag/service.rs:524 起同规则，
    缺归一化时 Windows 排除条目（`C:\dir` 形态）永不匹配）。 */
export const pathUnderRoot = (child: string, root: string): boolean => {
  if (!root || !child) return false;
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');
  // ASCII-only case fold, and ONLY on windows/macOS — parity with the
  // backend's `cfg!(windows) || cfg!(target_os = "macos")` branch in
  // service.rs path_under_root (Linux/ext4 is case-sensitive and must NOT
  // fold). Full Unicode toLowerCase() would also disagree with the backend
  // on non-ASCII paths (É vs é).
  const fold = (p: string) => {
    const plat = window.navigator.platform.toLowerCase();
    if (!(plat.startsWith('win') || plat.startsWith('mac'))) return p;
    return p.replace(/[A-Z]/g, (ch) => ch.toLowerCase());
  };
  const c = fold(norm(child));
  const r = fold(norm(root));
  return c === r || c.startsWith(r + '/');
};

type BatchProgress = {
  current: number;
  total: number;
  name: string;
  phase: 'checking' | 'sync' | 'reindexing' | 'done' | 'error';
};

// 假数据仅在 MOCK_IMPORT_METHOD=true（UI 预览）时使用；接后端后置 false，
// 真实数据走 useRagData().ragDocs。保留常量以便后续再开预览，不再渲染。
const MOCK_DOCS: MockDocInfo[] = [];

// 导入方式帮助按钮（悬浮/点击 popover 解释软链接 vs 文件拷贝），仿 SkillsPage MethodHelpIcon。
/* v8 ignore start — 组件已不再被渲染（设计稿 v9 移除导入方式切换器），死代码 */
const RagMethodHelpIcon: React.FC = () => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelClose = () => { if (closeTimer.current) { clearTimeout(closeTimer.current); closeTimer.current = null; } };
  const scheduleClose = () => { cancelClose(); closeTimer.current = setTimeout(() => setOpen(false), 150); };
  const handleEnter = () => { cancelClose(); setOpen(true); };
  const handleLeave = () => { scheduleClose(); };
  const handleClick = (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); cancelClose(); setOpen(true); };
  useEffect(() => () => cancelClose(), []);
  return (
    <span className="relative inline-flex">
      <button type="button" onClick={handleClick} onMouseEnter={handleEnter} onMouseLeave={handleLeave}
        className="hub-icon-btn sm" title={t('pages.rag.importMethodHelp', '查看导入方式说明')} style={{ color: 'var(--hub-ink-3)' }}>
        <HelpCircle size={13} />
      </button>
      {open && (
        <div className="absolute z-50 left-0 top-full mt-1 w-[300px] text-[12px] space-y-1.5 shadow-lg"
          style={{ padding: '10px 12px', background: 'var(--hub-surface)', border: '1px solid var(--hub-line)', borderRadius: 8, color: 'var(--hub-ink-2)' }}
          onMouseEnter={handleEnter} onMouseLeave={handleLeave}>
          <div className="flex items-start gap-1.5">
            <Link2 size={12} className="mt-0.5 flex-shrink-0" style={{ color: 'var(--hub-accent)' }} />
            <div><span className="font-medium" style={{ color: 'var(--hub-ink)' }}>{t('pages.rag.symlink', '软链接')}:</span> {t('pages.rag.symlinkHelp', '只记录文件原始地址，不拷贝实体文件；原始文件修改后可通过更新同步向量，删除不会动原始文件。')}</div>
          </div>
          <div className="flex items-start gap-1.5">
            <CopyIcon size={12} className="mt-0.5 flex-shrink-0" style={{ color: 'var(--hub-accent)' }} />
            <div><span className="font-medium" style={{ color: 'var(--hub-ink)' }}>{t('pages.rag.fileCopy', '文件拷贝')}:</span> {t('pages.rag.fileCopyHelp', '将文件复制一份到 RAG 目录，修改原始文件不影响已导入内容；删除会同时删除拷贝。')}</div>
          </div>
        </div>
      )}
    </span>
  );
};
/* v8 ignore stop */

// 「自动同步新增文件」帮助按钮（悬浮/点击 popover 详细说明），仿 RagMethodHelpIcon。
// OCR 引擎缺失弹框：Linux 无 tesseract（或语言包不全）时，导入图片/PDF/
// Office 的 OCR 环节会带 `OCR_MISSING:` 哨兵失败——此处按平台/发行版展示
// 具体安装命令（等宽块 + 一键复制）。macOS/Windows 理论不触发（系统内置），
// 兜底文案直接说明引擎不可用。
const OcrMissingDialog: React.FC<{
  status: RagOcrStatus;
  onClose: () => void;
}> = ({ status, onClose }) => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const distro = (status.distro || '').toLowerCase();
  const installCmd = distro.includes('ubuntu') || distro.includes('debian') || distro.includes('apt')
    ? t('pages.rag.ocrInstallApt')
    : distro.includes('fedora') || distro.includes('rhel') || distro.includes('centos') || distro.includes('dnf')
      ? t('pages.rag.ocrInstallDnf')
      : distro.includes('arch') || distro.includes('manjaro') || distro.includes('pacman')
        ? t('pages.rag.ocrInstallPacman')
        : t('pages.rag.ocrInstallOther');
  const [copied, setCopied] = useState(false);
  const copyCmd = async () => {
    try {
      await navigator.clipboard.writeText(installCmd);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      showToast(t('pages.rag.ocrInstallCopyFailed', '复制失败'), 'error');
    }
  };
  const missing = status.missingLangs.length > 0
    ? t('pages.rag.ocrMissingLangs', { langs: status.missingLangs.join(', ') })
    : null;
  return (
    <div className="fixed inset-0 bg-black/50 z-[70] flex items-center justify-center p-4">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-md w-full mx-4 border border-gray-100 dark:border-gray-700 max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
          <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">
            {t('pages.rag.ocrMissingTitle', 'OCR 引擎不可用')}
          </h2>
          <button onClick={onClose} className="hub-icon-btn sm">
            <X size={16} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          <p className="text-[13px]" style={{ color: 'var(--hub-ink-2)' }}>
            {t('pages.rag.ocrMissingBody', { platform: status.platform || 'linux' })}
          </p>
          {missing && (
            <p className="text-[13px]" style={{ color: 'var(--hub-ink-2)' }}>{missing}</p>
          )}
          {/* 等宽安装命令块 + 一键复制（Linux 按发行版择一展示） */}
          <div className="relative group">
            <pre
              className="hub-mono text-[12px] overflow-x-auto"
              style={{ padding: '10px 12px', background: 'var(--hub-bg-2)', border: '1px solid var(--hub-line)', borderRadius: 8, color: 'var(--hub-ink)', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}
            >
              {installCmd}
            </pre>
            <button
              onClick={copyCmd}
              className="hub-btn sm absolute top-1.5 right-1.5"
              title={t('pages.rag.ocrInstallCopy', '复制命令')}
            >
              {copied ? <Check size={12} /> : <CopyIcon size={12} />}
            </button>
          </div>
          <p className="text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
            {t('pages.rag.ocrInstallHint', '安装完成后重新导入即可。')}
          </p>
        </div>
        <div className="flex items-center justify-end p-5 border-t border-[var(--hub-line-2)] shrink-0">
          <button onClick={onClose} className="hub-btn primary">{t('common.ok', '知道了')}</button>
        </div>
      </div>
    </div>
  );
};

const RagPage: React.FC = () => {  const { t } = useTranslation();
  const { showToast } = useToast();
  const {
    ragDocs,
    enabled,
    statusKnown,
    initializing,
    togglingTo,
    switchingModel,
    settings,
    modelLimits,
    viewedDoc,
    viewLoading,
    loadMoreView,
    viewMoreLoading,
    searchResults,
    searching,
    uploading,
    uploadProgress,
    charProgress,
    updatingDoc,
    reindexConfirm,
    reindexMode,
    reindexScope,
    requestReload,
    startReindex,
    dismissReindex,
    pendingModel,
    currentModel,
    toggleEnabled,
    upload,
    updateDoc,
    remove,
    removeMany,
    view,
    closeView,
    chunksDoc,
    chunksList,
    chunksTotal,
    chunksLoading,
    chunksMoreLoading,
    viewChunks,
    loadMoreChunks,
    closeChunks,
    openLocation,
    openSourceFile,
    search,
    setTags,
    pickFiles,
    pickFolder,
    updateSettings,
    checkUpdate,
    getBatchPreview,
    batchUpdate,
    batchUpdateRunning,
    batchProgress,
    batchTiming,
    ocrMissing,
    dismissOcrMissing,
    reportOcrMissingIf,
    docsVersion,
    refresh: refreshDocs,
    setDocCountTotal,
  } = useRagData();
  const { smartRoutingConfig } = useSettingsData();
  // 多用户体系：rag 域只读用户隐藏写按钮（上传/删除/批量更新/设置等）。
  const { canWrite: canWriteRag } = useDomainAccess('rag.manage');

  // 顶部「刷新」按钮（同服务器页）：重新拉取文档列表，转圈提示。
  const [refreshingDocs, setRefreshingDocs] = useState(false);
  const handleRefreshDocs = async () => {
    /* v8 ignore next 1 — 按钮在 refreshingDocs 时已 disabled，重入不可达 */
    if (refreshingDocs) return;
    setRefreshingDocs(true);
    try {
      await refreshDocs();
    } finally {
      setRefreshingDocs(false);
    }
  };

  const [showUpload, setShowUpload] = useState(false);


  const [showSettings, setShowSettings] = useState(false);
  const [showVectorSearch, setShowVectorSearch] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<RagDocInfo | null>(null);
  // ─── 文档历史版本（HistoryDialog）───
  // historyDoc: 正在查看历史的文档；historyVersions: 倒序版本列表；
  // historySelected: 勾选待批量删除的版本号；historyViewDoc: 「查看详情」
  // 打开的历史快照（复用 ViewDialog 只读模式）。
  const [historyDoc, setHistoryDoc] = useState<RagDocInfo | null>(null);
  const [historyVersions, setHistoryVersions] = useState<RagDocHistoryVersion[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historySelected, setHistorySelected] = useState<Set<number>>(new Set());
  const [historyDeleting, setHistoryDeleting] = useState(false);
  const [historyViewDoc, setHistoryViewDoc] = useState<RagDoc | null>(null);
  // B13/T14.3 设为主版本：busy + 待确认目标。
  const [historyRestoring, setHistoryRestoring] = useState(false);
  const [historyRestoreTarget, setHistoryRestoreTarget] = useState<number | null>(null);
  // The history version currently open in the detail dialog — 查看源文件
  // opens THIS version's archived raw original (history/v{n}{raw_ext}),
  // never the current doc's source.
  const [historyViewVersion, setHistoryViewVersion] = useState<number | null>(null);
  const [historyViewLoading, setHistoryViewLoading] = useState(false);
  // 可视化差异弹框：{ title, diffText }（unified diff 文本，DiffDialog 逐行着色）。
  const [historyDiffView, setHistoryDiffView] = useState<{ title: string; diffText: string } | null>(null);
  const [historyDiffLoading, setHistoryDiffLoading] = useState(false);
  // ── 文件选择状态:分组结构(文件夹扫描或多选文件统一折叠为一组) ──
  // scan.groups 按子文件夹分组;scan.selectedPaths 是勾选集(默认全选)。
  // 上传时只取勾选的文件,flat 映射回 RagPickedFile 走原有 upload 管线。
  const [scan, setScan] = useState<RagFolderScan | null>(null);
  // 勾选状态用 Set<string>(文件绝对路径)表示,null = 未初始化(扫描后默认全选)。
  const [selectedPaths, setSelectedPaths] = useState<Set<string> | null>(null);
  // 与 state 同步的 ref：所有变更先从 ref 读「最新已提交值」计算出绝对新状态，
  // 再一次性写入（见 applySelected）。React dev 下 updater 可能被以不同 base
  // 重放执行，toggle 类 updater 重放两次会相互抵消导致更新丢失（实测踩坑）。
  const selectedRef = useRef<Set<string> | null>(null);
  // 「包含子文件夹」递归开关(默认关 = 现状行为),扫描「选择文件夹」时读取。
  const [folderRecursive, setFolderRecursive] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [uploadTags, setUploadTags] = useState<string[]>([]);
  // 数据源别名（folder/git 导入时的可选输入）：确认导入时持久化到别名
  // 注册表（identity = folder 根路径 / git URL），树形数据源节点显示别名。
  const [uploadSourceAlias, setUploadSourceAlias] = useState('');
  const [fileNameSearch, setFileNameSearch] = useState('');
  const [selectedTagFilter, setSelectedTagFilter] = useState<Set<string>>(new Set());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showBatchTags, setShowBatchTags] = useState(false);
  const [batchMode, setBatchMode] = useState<'add' | 'remove'>('add');
  const [showTools, setShowTools] = useState(false);
  const [showBatchDelete, setShowBatchDelete] = useState(false);
  const [batchDeleting, setBatchDeleting] = useState(false);

  // ── 导入方式 state（接真实后端） ──
  const [uploadMethod, setUploadMethod] = useState<MockMethod>('symlink'); // 默认软链接（需求1）
  const [updateTarget, setUpdateTarget] = useState<MockDocInfo | null>(null); // 单条更新弹框目标
  const [updateCheck, setUpdateCheck] = useState<MockUpdateCheck | null>(null); // 检查原始文件结果
  const [updateChecking, setUpdateChecking] = useState(false); // 检查中
  const [updateActionPhase, setUpdateActionPhase] = useState<'idle' | 'reindexing' | 'done' | 'error'>('idle'); // 执行更新阶段
  // 导入/更新统一进度弹框（ReindexDialog import 模式）的完成阶段：批次结束
  // （uploading 翻 false）后保持弹框打开显示 done，用户点「完成」关闭。
  const [importDone, setImportDone] = useState(false);
  // Mount latch: uploading flips false one render BEFORE importDone turns
  // true (the prevUploadingRef effect runs post-render), which unmounted the
  // dialog for a frame — remount reset every stat to 0/0 + 0s on completion.
  // The latch holds the dialog mounted across that gap until explicit close.
  const importLatchRef = useRef(false);
  if (uploading) importLatchRef.current = true;
  const prevUploadingRef = useRef(false);
  useEffect(() => {
    const was = prevUploadingRef.current;
    prevUploadingRef.current = uploading;
    if (uploading) {
      setImportDone(false);
      return;
    }
    // uploading 翻 false：模型重载流程（reindexConfirm）由 ReindexDialog 自身
    // 的 done 阶段负责，不弹导入完成；仅导入/单文档更新批次显示 done。
    if (was && !reindexConfirm) setImportDone(true);
  }, [uploading, reindexConfirm]);
  const [showBatchUpdateDialog, setShowBatchUpdateDialog] = useState(false); // 进度弹框（可关闭）
  const [batchConfirm, setBatchConfirm] = useState<BatchPreview | null>(null); // 批量更新前置确认弹框
  const [batchConfirmChecking, setBatchConfirmChecking] = useState(false); // 确认弹框「预扫描」中

  // ── 数据源 state（需求1：文件/文件夹/Git 统一为「数据源选择」） ──
  const [uploadDataSource, setUploadDataSource] = useState<'file' | 'folder' | 'git'>('file');
  // Git 表单 + 扫描状态。gitSourceMeta 记录成功扫描的仓库信息（构建 DocSource）。
  const [gitUrl, setGitUrl] = useState('');
  const [gitBranch, setGitBranch] = useState('');
  const [gitUsername, setGitUsername] = useState('');
  const [gitPassword, setGitPassword] = useState('');
  // 浅克隆深度（depth）：1 = 只取最新提交（默认，最省流量/时间）。
  const [gitDepth, setGitDepth] = useState(1);
  // Git 高级参数展开（默认收起，只露仓库地址；点「更多参数」展开 branch/depth/账密）。
  const [gitAdvancedOpen, setGitAdvancedOpen] = useState(false);
  const [gitScanning, setGitScanning] = useState(false);
  // 拉取进度（后端 rag://git-clone-progress 采样：字节/总字节/EMA 速度）。
  const [gitProgress, setGitProgress] = useState<{ received: number; total: number; speed: number } | null>(null);
  const [gitSourceMeta, setGitSourceMeta] = useState<{ url: string; branch?: string; commit?: string } | null>(null);
  // Git 表单内联错误（GIT_AUTH_REQUIRED / 其他失败）：就地显示、就地改凭证重试
  // —— Git 信息（账密/depth/branch）在选择数据源时即全部输入，不弹独立对话框。
  const [gitFormError, setGitFormError] = useState('');
  // 进行中的 pick 的 canonical URL（ref 而非 state：取消回调不需要重渲染）。
  const gitPickingUrlRef = useRef('');

  // ── 排除文件（导入弹框内勾选「排除」，更新检查忽略该文件） ──
  // excludedBase = 打开弹框时的注册表快照（持久化部分）；excludedLocal =
  // 弹框内新增的排除（未持久化）。确认导入时一次性 diff 持久化，取消即丢弃。
  // 仅文件夹/Git 数据源提供排除（file 数据源不参与数据源级同步）。
  const [excludedBase, setExcludedBase] = useState<Set<string>>(new Set());
  // 打开弹框时的注册表原始快照（不可变参照）：persistExclusionDiff 的
  // 「移除」必须对它 diff——excludedBase 在弹框内被原地取消（删元素），
  // 对 union ⊇ base 的差集恒空，取消排除永远无法持久化。
  const excludedOriginalRef = useRef<Set<string>>(new Set());
  const [excludedLocal, setExcludedLocal] = useState<Set<string>>(new Set());
  const excludedUnion = useMemo(
    () => new Set([...excludedBase, ...excludedLocal]),
    [excludedBase, excludedLocal],
  );
  const toggleExcluded = (matchPath: string) => {
    /* v8 ignore next 1 — 两处行内排除按钮都以 matchPath 非空为渲染前提 */
    if (!matchPath) return;
    if (excludedBase.has(matchPath)) {
      // 已持久化的排除：弹框内点击 = 取消排除（从基线移除，确认时持久化）。
      const next = new Set(excludedBase);
      next.delete(matchPath);
      setExcludedBase(next);
    } else if (excludedLocal.has(matchPath)) {
      const next = new Set(excludedLocal);
      next.delete(matchPath);
      setExcludedLocal(next);
    } else {
      setExcludedLocal((prev) => new Set(prev).add(matchPath));
    }
    // 排除的文件同时移出选择集：否则行渲染灰了、计数也减了，但
    // selectedPickedFiles 仍按 sel.has(path) 把它送进上传管线——
    // 用户明确标「不导入」的文件被静默导入。
    // ⚠️ 必须经 applySelected 写回：直接 setSelectedPaths 会让 selectedRef
    // 留在旧值，下一次 toggleFileSelected 从 ref 起算会把刚排除的文件
    // 重新选回来（ref/state 失步复活）。
    const cur = resolveSelected(selectedRef.current);
    if (cur.has(matchPath)) {
      const next = new Set(cur);
      next.delete(matchPath);
      applySelected(next);
    }
  };
  const toggleGroupExcluded = (files: RagScanFile[]) => {
    const paths = files.map((f) => f.matchPath || f.path).filter(Boolean);
    if (paths.length === 0) return;
    // 单快照批量计算：逐个调用 toggleExcluded 会在循环内读到渲染闭包的
    // 陈旧 Set——取消排除第 2 个文件时第 1 个的删除被旧快照覆盖（复活）。
    const allExcluded = paths.every((p) => excludedUnion.has(p));
    const nextBase = new Set(excludedBase);
    const nextLocal = new Set(excludedLocal);
    if (allExcluded) {
      // 方向语义：全部已排除 → 全部取消排除（与按钮「取消排除本组」一致）。
      for (const p of paths) {
        /* v8 ignore next 2 — allExcluded ⇒ 每个路径必在 base 或 local，
           「二者皆非」的兜底分支不可达 */
        if (nextBase.has(p)) nextBase.delete(p);
        else if (nextLocal.has(p)) nextLocal.delete(p);
      }
    } else {
      // 未全排除 → 全部排除（对齐 toggleGroupSelected 的方向式实现）。
      for (const p of paths) {
        if (nextBase.has(p)) continue;
        if (nextLocal.has(p)) continue;
        nextLocal.add(p);
      }
    }
    setExcludedBase(nextBase);
    setExcludedLocal(nextLocal);
    // 同步选择集（经 applySelected 保持 ref 一致）：排除动作把路径移出
    // 选择集；整组取消排除不动选择集（用户此前未选中的不应被选中）。
    if (!allExcluded) {
      const cur = resolveSelected(selectedRef.current);
      let changed = false;
      const next = new Set(cur);
      for (const p of paths) {
        if (next.has(p)) {
          next.delete(p);
          changed = true;
        }
      }
      if (changed) applySelected(next);
    }
  };
  // 打开弹框时拉取注册表快照；关闭时清空本地未持久化状态。
  useEffect(() => {
    if (!showUpload) return;
    let cancelled = false;
    listRagExcludedPaths()
      .then((paths) => {
        if (!cancelled) {
          const snap = new Set(paths);
          excludedOriginalRef.current = snap;
          setExcludedBase(new Set(snap));
        }
      })
      .catch(() => { if (!cancelled) { excludedOriginalRef.current = new Set(); setExcludedBase(new Set()); } });
    return () => {
      cancelled = true;
    };
  }, [showUpload]);
  // 确认导入后持久化排除 diff：基线中被移除的 + 本地新增的。
  const persistExclusionDiff = async () => {
    // 最终语义 = base ∪ local（base 已是「打开时注册表 − 弹框内取消的」）。
    // 「移除」对打开时的原始快照 diff：union ⊇ excludedBase（base 已被弹框
    // 内取消操作删过元素），对 base 差集恒空 → 取消排除永远无法持久化。
    const removed = [...excludedOriginalRef.current].filter((p) => !excludedUnion.has(p));
    const added = [...excludedLocal];
    if (removed.length === 0 && added.length === 0) return;
    try {
      const current = new Set(await listRagExcludedPaths());
      for (const p of removed) current.delete(p);
      for (const p of added) current.add(p);
      const stored = await setRagExcludedPaths([...current]);
      setExcludedBase(new Set(stored));
      setExcludedLocal(new Set());
    } catch (err) {
      // Silent drop = user's exclusions silently revert on the next update
      // check; surface a non-blocking warning (round 13 review).
      console.warn('[RAG] persist exclusion diff failed:', err);
      showToast(t('pages.rag.exclusionPersistFailed', 'Exclusions could not be saved'), 'error');
    }
  };

  // 拉取进度监听：事件在 git pick 进行期间由后端每 250ms 采样发射。
  useEffect(() => {
    if (!isTauri()) return;
    let un: UnlistenFn | undefined;
    let disposed = false;
    listen<{ received: number; total: number; speed: number }>('rag://git-clone-progress', (e) => {
      setGitProgress(e.payload);
    }).then((f) => {
      if (disposed) { f(); return; } // unmounted before listen resolved
      un = f;
    }).catch(() => {});
    return () => { disposed = true; un?.(); };
  }, []);

  // 更新检查（预扫描）进度监听：批量/数据源级 preview 在扫描期间发射
  // rag://preview-progress（metas → git → scan → checking 逐文档），
  // 确认弹框据此显示实时扫描进度（此前只有一行 spinner 文案）。
  const [previewProgress, setPreviewProgress] = useState<{ current: number; total: number; name: string; phase: string } | null>(null);
  useEffect(() => {
    if (!isTauri()) return;
    let un: UnlistenFn | undefined;
    let disposed = false;
    listen<{ current: number; total: number; name: string; phase: string }>('rag://preview-progress', (e) => {
      setPreviewProgress(e.payload);
    }).then((f) => {
      if (disposed) { f(); return; }
      un = f;
    }).catch(() => {});
    return () => { disposed = true; un?.(); };
  }, []);
  // 浅克隆深度（depth）：1 = 只取最新提交（默认，最省流量/时间）。
  // ── 列表视图切换（需求3：平铺 / 树形；树形仅 GUI 展示） ──
  const [listViewMode, setListViewMode] = useState<'flat' | 'tree'>('flat');
  // 一键展开/收起：状态由 RagDocTree 上报，按钮在工具栏（显眼 + 带文案）。
  const treeRef = useRef<RagDocTreeHandle>(null);
  const [treeAllCollapsed, setTreeAllCollapsed] = useState(false);

  // mock 列表：开启 mock 时用 MOCK_DOCS；数据源/树形评审 mock 时在真实列表
  // 顶部并入覆盖四种数据源的假文档；否则用真实 ragDocs。
  /* v8 ignore next 3 — MOCK_IMPORT_METHOD 恒为 false（mock 预览已下线），
   * 真分支不可达。 */
  const docs: MockDocInfo[] = MOCK_IMPORT_METHOD
    ? MOCK_DOCS
    : (ragDocs as MockDocInfo[]);

  // 批量更新运行状态来自 useRagData（监听 rag://batch-update-progress 事件）。
  const batchProgressTyped = batchProgress as unknown as BatchProgress | null;

  // disabled = OFF (default) OR initializing OR switching model. The switch
  // itself stays interactive (so the user can cancel a slow init by toggling
  // off) except during a model switch, where toggling would race the swap.
  const disabled = (!enabled && !initializing && !switchingModel) || initializing || switchingModel;

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  /** 文件夹级联勾选：子树内文档已全选则全部取消，否则全部选中。 */
  const toggleSelectDocs = (docs: { id: string }[]) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const allSel = docs.length > 0 && docs.every((d) => next.has(d.id));
      for (const d of docs) {
        if (allSel) next.delete(d.id);
        else next.add(d.id);
      }
      return next;
    });
  };

  const handleToggle = async (next: boolean) => {
    /* v8 ignore next 1 — Switch 在 initializing 时已 disabled */
    if (initializing) return;
    try {
      await toggleEnabled(next);
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('pages.rag.memoryInsufficient'), 'error');
    }
  };

  // ── 选中操作(分组树,无 checkbox:点行选中/取消) ──
  // null 哨兵(= 全选)物化为具体集合;所有增删都在物化后的集合上进行。
  // ⚠️ 已排除文件不可被选中：null 哨兵物化、组切换、全选、合并扫描都跳过
  // 排除路径（排除 = 不导入，勾选状态与排除状态互斥）。
  const isFileExcluded = (f: RagScanFile) => {
    const mp = f.matchPath || f.path;
    return !!mp && excludedUnion.has(mp);
  };
  const resolveSelected = (prev: Set<string> | null): Set<string> => {
    if (prev) return prev;
    if (!scan) return new Set();
    return new Set(
      scan.groups
        .flatMap((g) => g.files)
        .filter((f) => !isFileExcluded(f))
        .map((f) => f.path),
    );
  };
  // 当前选中集(selectedPaths 为 null 时 = 全选,即扫描结果中所有文件)。
  const currentSelected = (): Set<string> => resolveSelected(selectedPaths);
  // 统一的选中集写入入口:next 为 null 时表示恢复「全选」哨兵。
  // 绝对值写入,幂等,不受 React 重放 updater 影响。
  const applySelected = (next: Set<string> | null) => {
    selectedRef.current = next;
    setSelectedPaths(next);
  };
  // 重置为「全选」哨兵(新扫描/切换数据源/关闭弹框共用)。
  const resetSelectedPaths = () => applySelected(null);
  // 单个文件选中/取消。
  // ⚠️ 必须先复制再增删：resolveSelected 可能返回 state/ref 中的同一 Set 实例，
  // 原地突变会让 setState 的 action 与 React 内部 lastRenderedState 为同一对象，
  // Object.is 相等 → 更新被 React 判定为「无变化」直接吞掉（点第二次起全部失效）。
  const toggleFileSelected = (path: string) => {
    // 已排除文件不可选中（点击无效果）。
    const file = scan?.groups.flatMap((g) => g.files).find((f) => f.path === path);
    /* v8 ignore next 1 — 两类文件行的 onClick 都已拦截排除文件 */
    if (file && isFileExcluded(file)) return;
    const next = new Set(resolveSelected(selectedRef.current));
    if (next.has(path)) next.delete(path);
    else next.add(path);
    applySelected(next);
  };
  // 整组切换:组内(未排除)全选中 -> 清空;否则全选。(复制后变更，理由同上)
  const toggleGroupSelected = (files: RagScanFile[]) => {
    const selectable = files.filter((f) => !isFileExcluded(f));
    const next = new Set(resolveSelected(selectedRef.current));
    const all = selectable.length > 0 && selectable.every((f) => next.has(f.path));
    if (all) selectable.forEach((f) => next.delete(f.path));
    else selectable.forEach((f) => next.add(f.path));
    applySelected(next);
  };
  // 清除整组已选(部分选中状态下的组级「清除 M」)。(复制后变更，理由同上)
  /* v8 ignore start — onClearGroup/onSetAll 仅透传给弹框，UI 无触发入口（遗留） */
  const clearGroupSelected = (files: RagScanFile[]) => {
    const next = new Set(resolveSelected(selectedRef.current));
    files.forEach((f) => next.delete(f.path));
    applySelected(next);
  };
  // 全部选中 / 全部清除(底栏全局按钮)。「清除」必须物化为空集,
  // 不能保留 null 哨兵,否则 UI 仍显示全选。已排除文件不参与全选。
  const setAllSelected = (on: boolean) => {
    applySelected(
      on && scan
        ? new Set(
            scan.groups
              .flatMap((g) => g.files)
              .filter((f) => !isFileExcluded(f))
              .map((f) => f.path),
          )
        : new Set<string>()
    );
  };
  /* v8 ignore stop */

  // 多选文件:折叠成单组(根)分组结构,与文件夹扫描共用一套渲染/上传。
  const handlePick = async () => {
    const picked = await pickFiles();
    if (picked.length === 0) return;
    mergeIntoScan({
      root: '',
      skippedDirs: 0,
      skippedFiles: 0,
      truncated: false,
      groups: [{ relPath: '', files: picked.map((p) => ({ ...p, size: 0 })) }],
    });
  };

  // Pick a folder: backend scans per the recursive switch (flat = immediate
  // children as one root group — the pre-existing behavior; recursive = all
  // descendant dirs with folder_ignore.json + hidden + symlink skipping, cap
  // 500). Result replaces the tree (a folder pick is a fresh scan, not a
  // merge — mixing two roots' relative paths would be misleading).
  const handlePickFolder = async () => {
    setScanning(true);
    try {
      const result = await pickFolder(folderRecursive);
      if (result.groups.length === 0) return;
      setScan(result);
      resetSelectedPaths(); // 默认全选
    } finally {
      setScanning(false);
    }
  };

  // ── Git 数据源（需求2）：拉取仓库并扫描，复用文件夹扫描的分组树渲染。
  // Git 信息（账密/depth/branch）在选择数据源时即全部输入于表单，本函数
  // 只读表单 state；认证失败不弹独立对话框，表单内联报错、就地改凭证重试。 ──
  const handlePickGit = async () => {
    const u = gitUrl.trim();
    if (!u) {
      setGitFormError(t('pages.rag.gitUrlRequired', '请输入仓库地址'));
      return;
    }
    gitPickingUrlRef.current = u;
    setGitScanning(true);
    setGitProgress(null);
    setGitFormError('');
    // 重新拉取：清掉上一轮的扫描结果/勾选/仓库元信息，避免旧树的文件
    // （尤其是旧仓库的）残留在下方列表里误导确认导入。
    setScan(null);
    resetSelectedPaths();
    setGitSourceMeta(null);
    try {
      const result = await pickRagGitRepo(
        u,
        gitBranch.trim() || undefined,
        gitUsername.trim() || undefined,
        gitPassword || undefined,
        /* v8 ignore next 1 — depth 输入框 clamp 到 [1,100]，恒 >0 */
        gitDepth > 0 ? gitDepth : 1,
      );
      if (result.groups.length === 0) {
        showToast(t('pages.rag.gitScanEmpty', '仓库中没有可导入的文件'), 'error');
        return;
      }
      // 成功：记录仓库元信息（confirm 时构建 DocSource.git），展示分组树。
      setGitSourceMeta({ url: u, branch: gitBranch.trim() || undefined, commit: result.commit });
      setScan(result);
      resetSelectedPaths();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('PICK_CANCELLED')) {
        // user cancelled: silent — form state stays as-is for a retry
        return;
      }
      if (msg.startsWith('GIT_AUTH_REQUIRED')) {
        // 远端要求认证/凭证错误：表单内联报错 + 自动展开高级参数（账密区内），
        // 用户就地补账密后重试。SSH 同样适用——密码认证的服务器直接填用户名
        // 密码（askpass 桥接）；密钥登录的服务器按提示检查本机 SSH 配置。
        setGitAdvancedOpen(true);
        if (isSshGitUrl(u)) {
          setGitFormError(
            msg.replace('GIT_AUTH_REQUIRED', '').replace(/^:/, '').trim() ||
              t('pages.rag.gitSshAuthFailed', 'SSH 认证失败：密钥登录请检查本机 SSH key / known_hosts；也可改用密码认证——填写该仓库的用户名和密码后重试'),
          );
          return;
        }
        setGitFormError(
          msg.replace('GIT_AUTH_REQUIRED', '').replace(/^:/, '').trim() ||
            t('pages.rag.gitAuthFailed', '认证失败：请填写该数据源的用户名和密码（或 Token）后重试'),
        );
      } else {
        setGitFormError(`${t('pages.rag.gitFetchFailed', '拉取仓库失败')}: ${msg}`);
      }
    } finally {
      gitPickingUrlRef.current = '';
      setGitScanning(false);
      setGitProgress(null);
    }
  };

  // 取消拉取：放弃进行中的 clone（后端弃等 + 清临时目录），pending 的 pick
  // promise 以 PICK_CANCELLED 拒绝——catch 分支静默（不报错、不清账密）。
  const handleCancelGitPick = async () => {
    const u = gitPickingUrlRef.current;
    /* v8 ignore next 1 — 取消按钮仅在 pick 进行中（ref 非空）渲染 */
    if (!u) return;
    try {
      await cancelRagGitPick(u);
    } catch {
      // best-effort: pick promise will surface PICK_CANCELLED regardless
    }
  };

  // ── 上传时的 DocSource 构建（数据源 → 每文件的 provenance） ──
  // 文件夹/Git：root = scan.root，relPath = 文件所在分组（扫描时已带）；
  // 文件：root = 父目录，relPath = ""。Git 额外带 git{url,branch}。
  const buildDocSource = (scanRoot: string, relPath: string, git?: { url: string; branch?: string; commit?: string }): DocSource => {
    if (git) {
      return {
        kind: 'git',
        label: git.branch ? `${git.url} @ ${git.branch}` : git.url,
        root: scanRoot,
        relPath,
        git: { url: git.url, branch: git.branch, commit: git.commit },
      };
    }
    if (scanRoot) {
      return { kind: 'folder', label: scanRoot, root: scanRoot, relPath };
    }
    return { kind: 'file', label: '', root: '', relPath: '' };
  };

  // 把一次多选文件合并进现有树:按 path 去重。文件夹扫描是 replace
  // (handlePickFolder 里直接 setScan),只有多选文件走 merge(用户可以
  // 「选择文件」多次累加);合并保留原有 root/统计,skipped* 只累加新值。
  const mergeIntoScan = (next: RagFolderScan) => {
    setScan((prev) => {
      /* v8 ignore next 1 — 扫描结果经 UI 设置时 groups 恒非空 */
      if (!prev || prev.groups.length === 0) return next;
      const existing = new Set(prev.groups.flatMap((g) => g.files.map((f) => f.path)));
      const merged = [...prev.groups];
      for (const g of next.groups) {
        const idx = merged.findIndex((m) => m.relPath === g.relPath);
        const fresh = g.files.filter((f) => !existing.has(f.path));
        if (fresh.length === 0) continue;
        /* v8 ignore next 2 — 文件多选合并的分组 relPath 恒为 ''（idx>=0 恒真，
           不会追加新组） */
        if (idx >= 0) merged[idx] = { ...merged[idx], files: [...merged[idx].files, ...fresh] };
        else merged.push({ ...g, files: fresh });
      }
      return {
        ...prev,
        skippedFiles: prev.skippedFiles + next.skippedFiles,
        groups: merged,
      };
    });
    // 新合并进来的文件默认勾选(不改变已有勾选)。已排除文件不可选中。
    const base = resolveSelected(selectedRef.current);
    const nextSet = new Set(base);
    for (const g of next.groups)
      for (const f of g.files)
        if (!isFileExcluded(f)) nextSet.add(f.path);
    applySelected(nextSet);
  };

  // 选中文件的扁平列表(上传管线输入,按组序 + 组内排序保持展示顺序)。
  const selectedPickedFiles: RagPickedFile[] = useMemo(() => {
    const sel = currentSelected();
    if (!scan) return [];
    return scan.groups
      .flatMap((g) => g.files)
      .filter((f) => sel.has(f.path) && !excludedUnion.has(f.matchPath || f.path))
      .map((f) => ({
        path: f.path,
        name: f.name,
        // 文件大小（扫描结果自带）——导入浮层据此对大文件显示「耗时较长」提示。
        size: f.size,
        // 数据源 provenance：Git → git 信息；文件夹 → root + 分组目录链；
        // 文件 → kind=file（后端按 original_path 父目录派生 label）。
        source: buildDocSource(
          scan.root,
          f.relPath ?? '',
          uploadDataSource === 'git' && gitSourceMeta ? gitSourceMeta : undefined,
        ),
      }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scan, selectedPaths, uploadDataSource, gitSourceMeta, excludedUnion]);

  // 重置选择状态(切换数据源 tab / 关闭对话框 / 完成导入共用)。
  const resetPickState = () => {
    setScan(null);
    resetSelectedPaths();
    setGitSourceMeta(null);
  };

  // 关闭对话框：额外清掉 git 密码与表单错误——凭证已按数据源存入系统
  // 钥匙串（后续更新免输入），不应留在前端 state 里。
  const closeUploadDialog = () => {
    setGitPassword('');
    setGitFormError('');
    resetPickState();
    setUploadTags([]);
    setUploadSourceAlias('');
    // 排除状态：基线保留（下次打开作为快照起点会被重新拉取覆盖），本地未
    // 持久化的排除丢弃（取消 = 不生效）。
    setExcludedLocal(new Set());
    setShowUpload(false);
  };

  // 切换数据源：清空当前扫描树（不同源的扫描树混在一起会误导）。
  const handleDataSourceChange = (ds: 'file' | 'folder' | 'git') => {
    setUploadDataSource(ds);
    // 设计稿 v9 移除了「导入方式」切换器：Git 数据源后端强制 copy；
    // file/folder 恢复默认软链接（用户在旧弹框里切到 copy 后切数据源需复位）。
    setUploadMethod(ds === 'git' ? 'copy' : 'symlink');
    setUploadSourceAlias('');
    resetPickState();
  };

  const handleUploadConfirm = async () => {
    /* v8 ignore next 3 — 确认按钮在 selectedPaths 为空时已 disabled */
    if (selectedPickedFiles.length === 0) {
      showToast(t('pages.rag.noFileSelected'), 'error');
      return;
    }
    const { success, failed } = await upload(selectedPickedFiles, uploadTags, uploadMethod);
    // Failures are aggregated into a single summary toast inside upload()
    // (reasons + totals); only the all-success case toasts here.
    if (failed === 0 && success > 0) {
      showToast(t('pages.rag.uploadConfirm'), 'success');
    }
    // 持久化数据源别名（folder/git，best-effort——导入已成功，别名失败不回滚）。
    // 空别名不写（不影响已有别名）。
    const aliasIdentity = uploadDataSource === 'git'
      ? gitSourceMeta?.url
      : scan?.root;
    if ((uploadDataSource === 'folder' || uploadDataSource === 'git') && uploadSourceAlias.trim() && aliasIdentity) {
      try {
        await setRagSourceAlias(uploadDataSource, aliasIdentity, uploadSourceAlias.trim());
        // 别名在 doc_info_from_meta 的读路径生效——写入后必须重拉列表，
        // 否则导入后的树形数据源节点仍显示默认名（用户需手动刷新才可见）。
        await refreshDocs();
      } catch (err) {
        console.warn('[RAG] persist source alias failed:', err);
      }
    }
    // Persist the dialog's exclusion toggles (best-effort — import already
    // succeeded; a registry failure must not roll it back).
    await persistExclusionDiff();
    closeUploadDialog();
  };

  // Batch add/remove tags: for each selected doc, compute new tags and persist.
  const handleBatchTags = async (tags: string[]) => {
    const cleaned = tags.map((x) => x.trim()).filter((x) => x.length > 0);
    /* v8 ignore next 3 — BatchTagsDialog 确认按钮在 tags 为空时已 disabled */
    if (cleaned.length === 0) {
      showToast(t('pages.rag.tagPlaceholder'), 'error');
      return;
    }
    // Use the full hook list (`ragDocs`) so batch ops work across pages —
    // selectedIds can contain docs from pages other than the current one.
    let succeeded = 0;
    try {
      for (const doc of ragDocs.filter((d) => selectedIds.has(d.id))) {
        const set = new Set(doc.tags || []);
        if (batchMode === 'add') cleaned.forEach((x) => set.add(x));
        else cleaned.forEach((x) => set.delete(x));
        await setTags(doc.id, Array.from(set));
        succeeded += 1;
      }
    } catch (err) {
      // Loop aborts on first failure; docs before it are already mutated.
      // Without this catch the rejection is unhandled, no toast shows and
      // the dialog stays open as if nothing happened (round 13 review).
      showToast(
        t('pages.rag.batchTagsPartialFailed', 'Some tags could not be saved ({{n}} done)', { n: succeeded }),
        'error',
      );
      return;
    }
    showToast(t('pages.rag.tagsSaved'), 'success');
    setShowBatchTags(false);
  };

  const handleDeleteConfirm = async () => {
    /* v8 ignore next 1 — 删除弹框仅在 deleteTarget 非空时渲染 */
    if (!deleteTarget) return;
    try {
      await remove(deleteTarget.id);
      showToast(t('pages.rag.delete'), 'success');
      setDeleteTarget(null);
    } catch (err) {
      // remove 失败会 re-throw（useRagData）——必须反馈且保留弹窗
      // （review round 9，对齐 handleBatchDelete 的容错）。
      showToast(err instanceof Error ? err.message : t('common.operationFailed', '操作失败'), 'error');
    }
  };

  // Batch delete: remove every selected doc, then clear the selection.
  const handleBatchDelete = async () => {
    const ids = Array.from(selectedIds);
    /* v8 ignore next 3 — 批量删除弹框仅在选中集非空时打开，且打开后为模态 */
    if (ids.length === 0) {
      setShowBatchDelete(false);
      return;
    }
    setBatchDeleting(true);
    try {
      await removeMany(ids);
      showToast(t('pages.rag.delete'), 'success');
      setSelectedIds(new Set());
      setShowBatchDelete(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('pages.rag.delete'), 'error');
    } finally {
      setBatchDeleting(false);
    }
  };

  const handleOpenFolder = async (doc: RagDocInfo, target?: 'source' | 'content') => {
    // 软链接/拷贝打开地址，原始丢失时后端会报错（open_file_location 对 symlink
    // 找不到原始文件时返回 Err）。这里只兜底提示；真实打开由后端 reveal 处理。
    // target="source" 显式打开原始文件位置（二次解析类文档的两个选项之一）。
    try {
      await openLocation(doc.id, target);
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('pages.rag.openFolderNotReady'), 'error');
    }
  };

  // 二次解析类文档（PDF/Office/图片）的「打开文件夹」两选项菜单：
  // 源文件（original_path）/ 解析后的文件（rag/files 提取 Markdown）。
  const [folderMenuId, setFolderMenuId] = useState<string | null>(null);
  const handleFolderClick = (doc: RagDocInfo) => {
    const hasSource = !!doc.originalPath && doc.lostOriginal !== true;
    if (isExtractedSource(doc.name) && hasSource) {
      setFolderMenuId((cur) => (cur === doc.id ? null : doc.id));
      return;
    }
    // 非二次解析 / 无可用源文件：保持原行为（打开内容文件位置）。
    void handleOpenFolder(doc);
  };
  const handleViewSourceFile = async (doc: { id: string }) => {
    setFolderMenuId(null);
    try {
      await openSourceFile(doc.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('pages.rag.openFolderNotReady'), 'error');
    }
  };

  // 查看按钮：走真实 getRagDoc（useRagData.view）。contentAvailable=false 的文档
  // 按钮已置灰（symlink 原始丢失 / copy 拷贝被外部删除），此处兜底保护。
  const handleView = (doc: RagDocInfo) => {
    /* v8 ignore next 3 — contentAvailable=false 时查看按钮已 disabled */
    if (doc.contentAvailable === false) {
      showToast(t('pages.rag.contentUnavailableView', '无法读取文档内容'), 'error');
      return;
    }
    view(doc.id);
  };

  // ─── 文档历史版本 ───
  // 打开历史弹框：拉取版本列表（后端倒序返回；前端再按版本号倒序兜底排序）。
  const openHistory = async (doc: RagDocInfo) => {
    setHistoryDoc(doc);
    setHistoryVersions([]);
    setHistorySelected(new Set());
    setHistoryLoading(true);
    try {
      const list = await listRagDocHistory(doc.id);
      setHistoryVersions([...list].sort((a, b) => b.version - a.version));
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('pages.rag.historyLoadFailed', '加载历史版本失败'), 'error');
      setHistoryDoc(null);
    } finally {
      setHistoryLoading(false);
    }
  };

  const closeHistory = () => {
    setHistoryDoc(null);
    setHistoryVersions([]);
    setHistorySelected(new Set());
    setHistoryViewDoc(null);
    setHistoryViewVersion(null);
    setHistoryDiffView(null);
  };

  // 查看详情：读取历史快照内容，复用 ViewDialog（只读模式，无标签编辑）。
  const handleHistoryViewDetail = async (v: RagDocHistoryVersion) => {
    /* v8 ignore next 1 — 历史弹框仅在 historyDoc 非空时渲染 */
    if (!historyDoc) return;
    setHistoryViewLoading(true);
    try {
      const doc = await getRagDocHistory(historyDoc.id, v.version);
      setHistoryViewVersion(v.version);
      setHistoryViewDoc(doc);
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('pages.rag.historyLoadFailed', '加载历史版本失败'), 'error');
    } finally {
      setHistoryViewLoading(false);
    }
  };

  // 历史详情「查看源文件」：打开该历史版本归档的原始文件（history/v{n}{raw_ext}）。
  const handleHistoryViewSourceFile = async () => {
    /* v8 ignore next 1 — historyViewDoc 与 historyViewVersion 同步设置 */
    if (!historyDoc || historyViewVersion == null) return;
    try {
      await openRagDocHistorySource(historyDoc.id, historyViewVersion);
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('pages.rag.openFolderNotReady'), 'error');
    }
  };

  // 历史列表「文件跳转」：在文件管理器中显示该版本归档的文件（优先原始
  // 文件快照 v{n}{raw_ext}，否则文本快照）。
  const handleHistoryOpenLocation = async (v: RagDocHistoryVersion) => {
    /* v8 ignore next 1 — 历史弹框仅在 historyDoc 非空时渲染 */
    if (!historyDoc) return;
    try {
      await openRagDocHistoryLocation(historyDoc.id, v.version);
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('pages.rag.openFolderNotReady'), 'error');
    }
  };

  // 批量删除勾选的历史版本（单条删除 = 只勾选该条的批量删除）。
  const handleHistoryDelete = async (versions: number[]) => {
    /* v8 ignore next 1 — 删除按钮在无选中/无弹框时不可触发 */
    if (!historyDoc || versions.length === 0) return;
    setHistoryDeleting(true);
    try {
      await deleteRagDocHistory(historyDoc.id, versions);
      setHistoryVersions((prev) => prev.filter((v) => !versions.includes(v.version)));
      setHistorySelected(new Set());
      showToast(t('pages.rag.historyDeleteSuccess', '已删除 {{count}} 个历史版本', { count: versions.length }), 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('common.operationFailed', '操作失败'), 'error');
    } finally {
      setHistoryDeleting(false);
    }
  };

  const toggleHistorySelected = (version: number) => {
    setHistorySelected((prev) => {
      const next = new Set(prev);
      if (next.has(version)) next.delete(version);
      else next.add(version);
      return next;
    });
  };

  // 对比：入参 1 个版本 = 该版本 vs 当前文档（toVersion 缺省）；
  // 2 个版本 = 两个历史版本之间（旧 → 新）。结果在 DiffDialog 可视化着色。
  // B13/T14.3 设为主版本：当前入史 + 历史上台 + 重嵌；完成后刷新历史列表。
  const handleHistoryRestore = async (version: number) => {
    if (!historyDoc) return;
    setHistoryRestoring(true);
    try {
      await restoreRagDocHistory(historyDoc.id, version);
      showToast(t('pages.rag.historyRestored', { version }), 'success');
      setHistoryRestoreTarget(null);
      const versions = await listRagDocHistory(historyDoc.id);
      setHistoryVersions(versions);
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('pages.rag.historyRestoreFailed'), 'error');
    } finally {
      setHistoryRestoring(false);
    }
  };

  const handleHistoryCompare = async (versions: number[]) => {
    /* v8 ignore next 1 — 对比按钮在选中数 ≠2 时 disabled */
    if (!historyDoc || versions.length === 0 || versions.length > 2) return;
    const [fromVersion, toVersion] =
      versions.length === 2 ? [Math.min(...versions), Math.max(...versions)] : [versions[0], undefined];
    setHistoryDiffLoading(true);
    try {
      const diffText = await diffRagDocHistory(historyDoc.id, fromVersion, toVersion);
      const toLabel = toVersion === undefined ? t('pages.rag.historyDiffCurrent', '当前文档') : `v${toVersion}`;
      setHistoryDiffView({ title: `v${fromVersion} → ${toLabel}`, diffText });
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('common.operationFailed', '操作失败'), 'error');
    } finally {
      setHistoryDiffLoading(false);
    }
  };

  // 单条「更新」：弹出 UpdateDialog（先检查原始文件，再按分支执行），不再直接弹 OS picker。
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const handleUpdate = (doc: RagDocInfo) => {
    setUpdateTarget(doc as MockDocInfo);
    setUpdateCheck(null);
    setUpdateChecking(false);
    setUpdateActionPhase('idle');
    // 自动触发「检查原始文件」
    void runUpdateCheck(doc.id);
  };

  // 「检查原始文件」：调后端 check_rag_update（读 meta + md5 比对源文件）。
  // reqId 守卫：快速切换目标文档时，慢的旧响应不得覆盖新目标的检查结果
  // （review round 9）。
  const updateCheckReqRef = useRef(0);
  const runUpdateCheck = async (id: string) => {
    const reqId = ++updateCheckReqRef.current;
    setUpdateChecking(true);
    setUpdateCheck(null);
    try {
      const result = await checkUpdate(id);
      if (reqId !== updateCheckReqRef.current) return; // stale
      setUpdateCheck(result);
    } catch (err) {
      if (reqId !== updateCheckReqRef.current) return; // stale
      showToast(err instanceof Error ? err.message : t('pages.rag.updateFailed', '更新文档失败'), 'error');
    } finally {
      if (reqId === updateCheckReqRef.current) setUpdateChecking(false);
    }
  };

  // UpdateDialog 内「取消排除」：从注册表移除该文档的 original_path 后重查。
  const reincludeDoc = async (doc: MockDocInfo) => {
    try {
      const current = new Set(await listRagExcludedPaths());
      if (doc.originalPath) current.delete(doc.originalPath);
      await setRagExcludedPaths([...current]);
      showToast(t('pages.rag.excludeRemovedToast', '已取消排除，该文件恢复参与更新检查'), 'success');
      await refreshDocs();
      /* v8 ignore next 1 — onReinclude 恒传入当前 updateTarget（闭包同源） */
      if (updateTarget?.id === doc.id) void runUpdateCheck(doc.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('pages.rag.excludeToggleFailed', '排除状态更新失败'), 'error');
    }
  };

  // 执行更新（从原始 / 手动上传）：调后端 update_rag_doc，复用上传进度浮层。
  const runUpdateAction = async (doc: MockDocInfo, mode: 'original' | 'file') => {
    setUpdateActionPhase('reindexing');
    setUpdatingId(doc.id);
    try {
      if (mode === 'original') {
        await updateDoc(doc.id, doc.name, { mode: 'original' });
      } else {
        const picked = await pickFiles();
        if (picked.length === 0) {
          setUpdateActionPhase('idle');
          setUpdatingId(null);
          return;
        }
        await updateDoc(doc.id, picked[0].name, { mode: 'file', filePath: picked[0].path });
        // The update takes the NEW file's name — if it differs from the doc's
        // old name, call it out explicitly: the list auto-refreshes and the
        // row the user originally clicked now shows a different name (easy
        // to mistake for a different doc, e.g. with same-named coexists).
        if (picked[0].name !== doc.name) {
          showToast(t('pages.rag.updateDoneRenamed', '文档已更新，已更名为 {{name}}', { name: picked[0].name }), 'success');
        } else {
          showToast(t('pages.rag.updateDone', '文档已更新'), 'success');
        }
        setUpdateActionPhase('done');
        return;
      }
      setUpdateActionPhase('done');
      showToast(t('pages.rag.updateDone', '文档已更新'), 'success');
    } catch (err) {
      setUpdateActionPhase('error');
      // OCR 缺失（更新图片类文档时引擎不可用）→ 安装命令弹框，而非 toast。
      if (await reportOcrMissingIf(err)) {
        setUpdatingId(null);
        return;
      }
      showToast(err instanceof Error ? err.message : t('pages.rag.updateFailed', '更新文档失败'), 'error');
    } finally {
      setUpdatingId(null);
    }
  };

  // 列表右上「批量文件更新」：先调后端 preview_batch_update 弹确认框（展示统计），
  // 用户确认后再调 batch_update_rag_docs 启动后台任务。
  const handleBatchUpdate = () => {
    // 已 running 时再点 → 只重开进度弹框，不重启任务（需求6）
    /* v8 ignore next 3 — 顶栏按钮在 onClick 处已按 running 分流，此处不可达 */
    if (batchUpdateRunning) {
      setShowBatchUpdateDialog(true);
      return;
    }
    setBatchConfirmChecking(true);
    setBatchConfirm(null);
    void (async () => {
      try {
        const preview = await getBatchPreview();
        setBatchConfirm(preview);
      } catch (err) {
        showToast(err instanceof Error ? err.message : t('pages.rag.batchUpdate', '批量更新'), 'error');
      } finally {
        setBatchConfirmChecking(false);
      }
    })();
  };

  // 用户在确认框点「开始更新」后真正启动后台任务。
  const startBatchUpdate = async () => {
    setBatchConfirm(null);
    setShowBatchUpdateDialog(true);
    try {
      await batchUpdate();
    } catch (err) {
      setShowBatchUpdateDialog(false);
      showToast(err instanceof Error ? err.message : t('pages.rag.batchUpdate', '批量更新'), 'error');
    }
  };

  // ── 数据源级手动更新（树形视图数据源节点上的刷新按钮） ──
  // 与批量更新同流程：先弹**数据源范围**的确认框（preview_rag_source_update
  // 预扫描——git 先强制拉取远端，统计只算该数据源的文档/新增/移除），用户
  // 确认后执行 refresh_rag_source（git 强制拉取 + 范围同步 + 范围重索引）。
  // 与批量更新共用 BATCH_UPDATE_RUNNING 守卫与进度事件（batchUpdateRunning
  // 状态 + 进度弹框对两种更新通用）。命令内联执行（await），进度由
  // rag://batch-update-progress 事件驱动。
  const [refreshingSourceKey, setRefreshingSourceKey] = useState<string | null>(null);
  // 数据源级确认框状态：target = 待更新的数据源；preview = 预扫描结果；
  // checking = 预扫描中。null target = 关闭。
  const [sourceConfirmTarget, setSourceConfirmTarget] = useState<{ kind: 'git' | 'folder' | 'file'; url?: string; root?: string } | null>(null);
  const [sourceConfirmPreview, setSourceConfirmPreview] = useState<BatchPreview | null>(null);
  const [sourceConfirmChecking, setSourceConfirmChecking] = useState(false);
  const handleRefreshSource = async (target: { kind: 'git' | 'folder' | 'file'; url?: string; root?: string }) => {
    if (refreshingSourceKey || batchUpdateRunning) {
      // 已有更新在跑：只打开进度弹框（与批量按钮同语义）。
      setShowBatchUpdateDialog(true);
      return;
    }
    // 打开确认框并预扫描（数据源范围）。
    setSourceConfirmTarget(target);
    setSourceConfirmPreview(null);
    setSourceConfirmChecking(true);
    try {
      const preview = await previewRagSourceUpdate(target.kind, { url: target.url, root: target.root });
      setSourceConfirmPreview(preview);
    } catch (err) {
      setSourceConfirmTarget(null);
      showToast(err instanceof Error ? err.message : t('pages.rag.refreshSource', '更新该数据源'), 'error');
    } finally {
      setSourceConfirmChecking(false);
    }
  };

  // 确认框「开始更新」：执行数据源级更新（进度弹框复用批量更新的）。
  const startSourceUpdate = async () => {
    const target = sourceConfirmTarget;
    /* v8 ignore next 1 — 确认弹框仅在 target 非空时渲染 */
    if (!target) return;
    const srcKey = target.kind === 'git'
      ? target.root
        ? `git\n${target.url}\n${target.root}`
        : `git\n${target.url}`
      : target.kind === 'file'
        ? 'file\n'
        : `folder\n${target.root}`;
    setSourceConfirmTarget(null);
    setSourceConfirmPreview(null);
    setRefreshingSourceKey(srcKey);
    setShowBatchUpdateDialog(true);
    try {
      const { added, removed, updated } = await refreshRagSource(target.kind, {
        url: target.url,
        root: target.root,
      });
      showToast(
        t('pages.rag.refreshSourceDone', '数据源更新完成：导入 {{added}}，移除 {{removed}}，更新 {{updated}}', { added, removed, updated }),
        'success',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes('another update is already running')) {
        showToast(msg, 'error');
      }
    } finally {
      setRefreshingSourceKey(null);
      await refreshDocs();
    }
  };

  // ── 文件列表后端分页 ──
  // 列表始终走后端 SQL 分页（`ragDocSearchPaged`：name LIKE + 标签 ANY 过滤，
  // uploaded_at DESC，LIMIT/OFFSET，total 同步返回）。防抖 250ms + reqId 竞态守卫
  // （同标签下拉模式）。搜索词/标签/页码/每页数任一变化都重取当前页。后端 page 0-based，
  // UI page 1-based，调用时传 `page - 1`。
  const [pageDocs, setPageDocs] = useState<RagDocInfo[]>([]);
  const [pageTotal, setPageTotal] = useState(0);
  // Feed the paged total to the shared RAG store: the global ReindexDialog
  // (mounted at the Provider level) reports the true doc count, not just the
  // current page (ragDocs.length). Only synced while NO search/tag filter is
  // active — a filtered total would understate the real doc count in the
  // dialog's confirm phase. Reset on unmount so a stale value never lingers.
  const [pageLoading, setPageLoading] = useState(false);
  const [docPage, setDocPage] = useState(1);
  const [docPageSize, setDocPageSize] = useState(10);
  const docReqId = useRef(0);

  const searchKey = fileNameSearch.trim();
  // 标签集合的稳定序列化（排序后拼接），用作 effect 依赖以监听标签变化。
  const searchTagsKey = useMemo(
    () => [...selectedTagFilter].sort().join(''),
    [selectedTagFilter],
  );

  useEffect(() => {
    if (searchKey.trim() === '' && selectedTagFilter.size === 0) {
      setDocCountTotal(pageTotal);
    }
  }, [pageTotal, searchKey, selectedTagFilter, setDocCountTotal]);
  useEffect(() => {
    return () => setDocCountTotal(null);
  }, [setDocCountTotal]);

  useEffect(() => {
    const id = ++docReqId.current;
    setPageLoading(true);
    const timer = setTimeout(async () => {
      try {
        const res = await ragDocSearchPaged(
          searchKey,
          selectedTagFilter.size > 0 ? [...selectedTagFilter] : [],
          docPage - 1,
          docPageSize,
        );
        if (id !== docReqId.current) return;
        setPageDocs(res.items);
        setPageTotal(res.total);
      } catch {
        if (id !== docReqId.current) return;
        setPageDocs([]);
        setPageTotal(0);
      } finally {
        if (id === docReqId.current) setPageLoading(false);
      }
    }, 250);
    return () => clearTimeout(timer);
    // docsVersion:导入/删除/更新/批量更新完成后 fetchDocs 会自增它,这里
    // 联动重取当前页(否则变更后的列表停留旧数据,需手动刷新)。requestId
    // 竞态守卫保证乱序响应不会覆盖较新的结果。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchKey, searchTagsKey, docPage, docPageSize, docsVersion]);

  // 过滤条件变化 → 回到第一页（避免停在越界的页码）。每页数变化单独处理。
  useEffect(() => {
    setDocPage(1);
  }, [searchKey, searchTagsKey]);
  const handleDocPageSizeChange = (next: number) => {
    setDocPageSize(next);
    setDocPage(1);
  };

  // mock 模式用客户端过滤，真实模式用后端分页结果。
  const filteredDocs = useMemo(() => {
    const q = fileNameSearch.trim().toLowerCase();
    const tags = selectedTagFilter;
    return docs.filter((d) => {
      const nameOk = !q || d.name.toLowerCase().includes(q);
      const tagOk = tags.size === 0 || (d.tags || []).some((t) => tags.has(t));
      return nameOk && tagOk;
    });
  }, [docs, fileNameSearch, selectedTagFilter]);
  // 树形视图数据源（需求3）：全量列表做同样的前端过滤。树形仅是
  // GUI 展示层，不走后端分页（列表量级几十~几百，一次渲染可接受）。
  // 基于合并后的 docs（含数据源评审 mock），与平铺列表同源。
  const treeDocs = useMemo(() => {
    const q = fileNameSearch.trim().toLowerCase();
    return docs.filter((d) => {
      const nameOk = !q || d.name.toLowerCase().includes(q);
      const tagOk = selectedTagFilter.size === 0 || (d.tags || []).some((t) => selectedTagFilter.has(t));
      return nameOk && tagOk;
    });
  }, [docs, fileNameSearch, selectedTagFilter]);
  // mock 评审模式下平铺列表也走客户端过滤（否则假文档不显示）；正常模式走
  // 后端分页结果。
  /* v8 ignore next — MOCK_IMPORT_METHOD 恒为 false，真分支不可达。 */
  const visibleDocs: RagDocInfo[] = MOCK_IMPORT_METHOD ? (filteredDocs as RagDocInfo[]) : pageDocs;

  const totalPages = Math.max(1, Math.ceil(pageTotal / docPageSize));
  const safePage = Math.min(docPage, totalPages);
  useEffect(() => {
    if (safePage !== docPage) setDocPage(safePage);
  }, [safePage, docPage]);
  const docPagination = {
    page: safePage,
    limit: docPageSize,
    total: pageTotal,
    totalPages,
  };

  // 全选本页：一键勾选/取消当前页全部文档。选择集跨页持久（selectedIds 可含
  // 其他页的文档），本操作只影响当前页条目；已全选时按钮变「取消全选」。
  const allVisibleDocsSelected =
    visibleDocs.length > 0 && visibleDocs.every((d) => selectedIds.has(d.id));
  const toggleSelectAllVisibleDocs = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const d of visibleDocs) {
        if (allVisibleDocsSelected) next.delete(d.id);
        else next.add(d.id);
      }
      return next;
    });
  };

  // Paths already imported — uploads record `originalPath`, so a file already
  // in the library (by path, not name) is flagged in the upload dialog. Name
  // collisions are NOT flagged: uploads never overwrite (fresh uuid per file),
  // same-named docs coexist as separate documents. Uses the full hook list
  // (`ragDocs`) so the flag works across pages, not just the current page.
  const existingPaths = useMemo(
    () => new Set(ragDocs.map((d) => (d as MockDocInfo).originalPath || '').filter(Boolean)),
    [ragDocs],
  );

  // ── 文档列表的排除切换（单条 + 批量） ──
  // 直接读写注册表（无弹框本地态）：切换后 refreshDocs 让列表徽章即时更新。
  const [excludeToggling, setExcludeToggling] = useState(false);
  const toggleDocExcluded = async (doc: RagDocInfo) => {
    /* v8 ignore next 1 — 行内/批量排除按钮在 excludeToggling 时均已 disabled */
    if (excludeToggling) return;
    const p = doc.originalPath;
    if (!p) {
      showToast(t('pages.rag.excludeNoPath', '该文档没有记录原始地址，无法排除'), 'error');
      return;
    }
    setExcludeToggling(true);
    try {
      const current = new Set(await listRagExcludedPaths());
      if (current.has(p)) {
        current.delete(p);
      }
      // 祖先覆盖处理：文件当前已排除（doc.excluded，由后端按注册表前缀匹
      // 配计算——祖先目录/数据源条目覆盖时 exact-path 检查恒 false）。
      // ⚠️ 只删祖先条目会把整个目录都解除排除（siblings 也恢复）——正确的
      // 「单文件取消」语义 = 祖先条目替换为「其余文件的排除条目」：从全量
      // 文档列表（ragDocs）枚举同被覆盖、非本文件的文档路径，逐个加入排
      // 除；祖先条目删除；本文件不进注册表（恢复参与更新检查）。
      if (doc.excluded) {
        const covering = [...current].filter((e) => pathUnderRoot(p, e));
        if (covering.length > 0) {
          // 祖先条目（目录/数据源排除）→「单文件取消」语义 = 祖先条目替换
          // 为其余被覆盖文档的逐文件条目：从全量文档列表枚举同被覆盖、非
          // 本文件的文档路径，逐个加入排除；祖先条目删除；本文件不进注册
          // 表（恢复）。无法枚举文档列表时退回删祖先条目。
          /* v8 ignore next 2 — ragDocs 由 hook 恒提供数组 */
          const coveredOthers = (ragDocs || [])
            .filter((d) => {
              const op = d.originalPath;
              return !!op && op !== p && covering.some((e) => pathUnderRoot(op, e));
            })
            .map((d) => d.originalPath as string);
          for (const e of covering) current.delete(e);
          for (const s of coveredOthers) current.add(s);
          current.delete(p);
        }
      }
      const stored = await setRagExcludedPaths([...current]);
      setExcludedRegistry(new Set(stored));
      await refreshDocs();
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('pages.rag.excludeToggleFailed', '排除状态更新失败'), 'error');
    } finally {
      setExcludeToggling(false);
    }
  };
  const toggleDocsExcluded = async (docs: RagDocInfo[]) => {
    const paths = docs.map((d) => d.originalPath).filter((p): p is string => !!p);
    if (paths.length === 0) {
      showToast(t('pages.rag.excludeNoPath', '该文档没有记录原始地址，无法排除'), 'error');
      return;
    }
    if (excludeToggling) return;
    setExcludeToggling(true);
    try {
      const current = new Set(await listRagExcludedPaths());
      // 方向以文档当前状态为准（doc.excluded 由后端按注册表前缀匹配计算
      // ——祖先目录条目覆盖时 exact-path 检查会误判）。取消时同样清理覆盖
      // 的祖先条目（同 toggleDocExcluded）。
      const allExcluded = docs.every((d) => !d.originalPath || d.excluded);
      for (const p of paths) {
        if (allExcluded) current.delete(p);
        else current.add(p);
      }
      if (allExcluded) {
        for (const p of paths) {
          const covering = [...current].filter((e) => pathUnderRoot(p, e));
          if (covering.length === 0) continue;
          // 与单文件路径同语义：删除祖先条目前，为「同被覆盖、但不在本次
          // 批量取消名单里」的文档补 per-file 条目——否则这些兄弟文件被
          // 一并解除排除（用户只勾选了子集）。
          const selected = new Set(paths);
          /* v8 ignore next 2 — ragDocs 由 hook 恒提供数组 */
          const coveredOthers = (ragDocs || [])
            .filter((d) => {
              const op = d.originalPath;
              return (
                !!op && !selected.has(op) && covering.some((e) => pathUnderRoot(op, e))
              );
            })
            .map((d) => d.originalPath as string);
          for (const e of covering) current.delete(e);
          for (const s of coveredOthers) current.add(s);
        }
      }
      const stored = await setRagExcludedPaths([...current]);
      setExcludedRegistry(new Set(stored));
      await refreshDocs();
      setSelectedIds(new Set());
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('pages.rag.excludeToggleFailed', '排除状态更新失败'), 'error');
    } finally {
      setExcludeToggling(false);
    }
  };

  // ── 目录行的排除切换（树形视图文件夹行） ──
  // 注册表是路径集合，目录条目按前缀覆盖其下全部文件（后端
  // is_excluded_sync 的 path_under_root 语义）。已排除 = 注册表里有该
  // 目录自身或覆盖它的祖先条目；取消时一并移除覆盖它的祖先（否则
  // 取消不生效）。切换后 refreshDocs 让子文件行的「已排除」徽章即时更新。
  const [excludedRegistry, setExcludedRegistry] = useState<Set<string>>(new Set());
  useEffect(() => {
    listRagExcludedPaths()
      .then((s) => setExcludedRegistry(new Set(s)))
      .catch(() => {});
  }, []);
  const toggleDirExcluded = async (dirPath: string, scopeDocs?: RagDocInfo[]) => {
    if (excludeToggling) return;
    setExcludeToggling(true);
    try {
      const current = new Set(await listRagExcludedPaths());
      const covering = [...current].filter((e) => pathUnderRoot(dirPath, e));
      // 切换方向与按钮状态同源：scopeDocs（该数据源/目录子树的文档）全部
      // 已排除 = 当前是排除态，这次是取消——否则是排除。scopeDocs 缺省时
      // 回退到「有覆盖条目即取消」的旧语义（防御）。
      const currentlyExcluded = scopeDocs
        ? scopeDocs.some((d) => d.originalPath) && scopeDocs.filter((d) => d.originalPath).every((d) => d.excluded)
        : covering.length > 0;
      if (currentlyExcluded) {
        // 取消：移除覆盖该路径的条目（目录/祖先条目）+ 该路径之下的所有
        // 条目（批量「排除更新」留下的逐文件条目）。
        for (const e of covering) current.delete(e);
        for (const e of [...current]) {
          if (pathUnderRoot(e, dirPath)) current.delete(e);
        }
      } else if (covering.length === 0) {
        current.add(dirPath);
      }
      const stored = await setRagExcludedPaths([...current]);
      setExcludedRegistry(new Set(stored));
      await refreshDocs();
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('pages.rag.excludeToggleFailed', '排除状态更新失败'), 'error');
    } finally {
      setExcludeToggling(false);
    }
  };

  // ── 数据源节点的排除切换（树形视图，git/folder） ──
  // folder：注册表加数据源根目录条目（前缀覆盖其下全部文件/子目录）。
  // git：逻辑分组无单一用户路径，单独处理——注册表加该仓库的持久 clone
  // 目录（get_rag_git_clone_dir），其下所有文档的 original_path 都在 clone
  // 内，一条目录条目即覆盖整个仓库。子文件/子文件夹行的排除状态由后端
  // is_excluded_sync（前缀匹配）+ 前端 dirExcluded 的祖先检查同步生效。
  // ⚠️ 切换方向不能只看「注册表里有无覆盖该路径的条目」：文件若是经批量
  // 「排除更新」（逐文件条目）排除的，注册表里没有目录条目，取消时会走
  // 错分支把目录再加进排除（用户实测：取消后子文件未恢复）。方向与按钮
  // 状态同源：看该路径下的文档是否全部已排除；取消时把覆盖该路径的条目
  // **和该路径之下的所有条目**（批量排除留下的逐文件条目）一并移除。
  const toggleSourceExcluded = async (target: { kind: 'git' | 'folder' | 'file'; url?: string; root?: string }, scopeDocs?: RagDocInfo[]) => {
    if (excludeToggling) return;
    if (target.kind === 'git') {
      /* v8 ignore next 1 — git 数据源目标恒带 url */
      const cloneDir = await getRagGitCloneDir(target.url || '');
      if (!cloneDir) {
        showToast(t('pages.rag.excludeNoPath', '该文档没有记录原始地址，无法排除'), 'error');
        return;
      }
      await toggleDirExcluded(cloneDir, scopeDocs);
      return;
    }
    if (target.kind === 'folder') {
      await toggleDirExcluded(target.root || '', scopeDocs);
    }
  };

  // ── 数据源别名（folder/git 的修改别名按钮） ──
  // 别名持久化在后端注册表（config_json.rag.sourceAliases，identity =
  // folder 根路径 / git URL），读路径在 doc_info_from_meta 里覆盖默认标签
  // —— refreshDocs 后树形数据源节点即显示别名。空别名 = 清除（回退默认名）。
  const [aliasTarget, setAliasTarget] = useState<{ kind: 'git' | 'folder'; url?: string; root?: string; currentLabel: string } | null>(null);
  const handleRenameSource = (target: { kind: 'git' | 'folder'; url?: string; root?: string; currentLabel: string }) => {
    setAliasTarget(target);
  };
  const saveSourceAlias = async (alias: string) => {
    const target = aliasTarget;
    /* v8 ignore next 1 — 别名弹框仅在 aliasTarget 非空时渲染 */
    if (!target) return;
    try {
      await setRagSourceAlias(target.kind, (target.url || target.root || ''), alias);
      setAliasTarget(null);
      await refreshDocs();
      showToast(t('pages.rag.renameSourceDone', '别名已更新'), 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('pages.rag.renameSourceFailed', '别名保存失败'), 'error');
    }
  };

  // ── 单行渲染：平铺列表与树形视图共用同一行 JSX（数据源徽章 + 操作按钮
  // 完全一致；需求3 树形仅是 GUI 展示层）。borderTop 平铺时按 idx==0，
  // 树形行恒为 true（树节点自带分隔线）。 ──
  const renderDocRow = (doc: RagDocInfo, borderTop: boolean) => {
            const checked = selectedIds.has(doc.id);
            const mDoc = doc as MockDocInfo;
            const lost = !!mDoc.lostOriginal;
            // contentAvailable gates the view/open-location buttons (copy docs
            // whose original vanished still have their copy -> view works).
            // lost gates only the ⚠️ badge + (via the update dialog) auto-update.
            const noContent = mDoc.contentAvailable === false;
            return (
            <div
              key={doc.id}
              className="flex items-center gap-4 transition-colors hover:bg-[var(--hub-surface-hover)]"
              style={{
                padding: '10px 16px',
                borderTop: borderTop ? 0 : '1px solid var(--hub-line-2)',
                background: checked ? 'var(--hub-surface)' : undefined,
              }}
            >
              <div className="flex flex-col gap-1.5 flex-1 min-w-0">
                <div className="flex items-center gap-2.5 min-w-0">
                  <input                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleSelect(doc.id)}
                    className="hub-checkbox"
                  />
                  {fileIcon(doc.name)}
                  <span className="truncate text-[13px]" style={{ color: 'var(--hub-ink)' }} title={doc.name}>
                    {doc.name}
                  </span>
                  {doc.fileType && (
                    <span className="hub-tag flex-shrink-0" style={{ fontSize: 10 }}>
                      {doc.fileType}
                    </span>
                  )}
                  {doc.version > 1 && (
                    <span className="hub-tag flex-shrink-0" title={t('pages.rag.versionTitle', { v: doc.version })} style={{ fontSize: 10 }}>
                      v{doc.version}
                    </span>
                  )}
                  {/* 文件行不显示数据源徽章（用户反馈）：树形/分组视图已按数据源组织，
                      行内标识冗余。 */}
                  {/* 文件夹数据源不显示徽章：树形/分组视图已按目录组织，
                      行内再标一次文件夹名是冗余（用户反馈）。 */}
                  {mDoc.sourceKind === 'tool' && (
                    <span
                      className="hub-tag flex-shrink-0 inline-flex items-center gap-0.5"
                      title={t('pages.rag.dataSourceTool', 'MCP 工具')}
                      style={{ fontSize: 10, color: 'var(--hub-ink-3)' }}
                    >
                      <Wrench size={10} />
                      {t('pages.rag.dataSourceTool', 'MCP 工具')}
                    </span>
                  )}
                  {/* 导入方式徽章（软链接 Link / 文件拷贝 Copy），hover 显示原始地址（需求3徽章） */}
                  {mDoc.method && (
                    <span
                      className="hub-tag flex-shrink-0 inline-flex items-center gap-0.5"
                      title={
                        mDoc.method === 'symlink'
                          ? t('pages.rag.methodSymlinkTip', '软链接 · 原始地址：{{path}}', { path: mDoc.originalPath || '-' })
                          : t('pages.rag.methodFileCopyTip', '文件拷贝 · 原始地址：{{path}}', { path: mDoc.originalPath || '-' })
                      }
                      style={{ fontSize: 10, color: 'var(--hub-ink-3)' }}
                    >
                      {mDoc.method === 'symlink' ? <Link2 size={10} /> : <CopyIcon size={10} />}
                      {mDoc.method === 'symlink' ? t('pages.rag.methodSymlink', '软链接') : t('pages.rag.methodFileCopy', '拷贝')}
                    </span>
                  )}
                  {/* 原始文件丢失标记 —— 不影响查看/分片/向量，仅无法自动更新 */}
                  {lost && (
                    <span
                      className="flex-shrink-0 inline-flex items-center gap-0.5"
                      title={t('pages.rag.originalLost', '原始文件不存在，无法自动更新（可手动上传覆盖）')}
                      style={{ color: 'var(--hub-err)', fontSize: 10 }}
                    >
                      <AlertTriangle size={11} />
                      {t('pages.rag.originalLostTag', '原始丢失')}
                    </span>
                  )}
                  {/* 排除标记：更新检查（批量/自动/单条 + 数据源同步）忽略该文档 */}
                  {mDoc.excluded && (
                    <span
                      className="flex-shrink-0 inline-flex items-center gap-0.5"
                      title={t('pages.rag.excludedBadgeTip', '已排除：更新检查将忽略该文件')}
                      style={{ color: 'var(--hub-ink-3)', fontSize: 10 }}
                    >
                      <Ban size={11} />
                      {t('pages.rag.excludedBadge', '已排除')}
                    </span>
                  )}
                </div>
                {/* doc.tags 类型上恒为数组（运行时可能 undefined），此处用真值
                    判断替代 || 兜底：undefined 时两个表达式都不会求值。 */}
                {doc.tags && doc.tags.length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap" style={{ paddingLeft: 26 }}>
                    {doc.tags.map((tag) => (
                      <span key={tag} className="hub-tag" style={{ fontSize: 10 }}>
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
                {doc.fileName && doc.fileName !== doc.name && (
                  <div
                    className="hub-mono truncate"
                    style={{ paddingLeft: 26, fontSize: 10, color: 'var(--hub-ink-3)' }}
                    title={doc.fileName}
                  >
                    {doc.fileName}
                  </div>
                )}
              </div>
              {/* 列结构（大小/分块/时间/操作）：固定宽度 + flex-shrink-0；
                  窄窗口按 时间→大小→分块 顺序经 rag-col-* 类逐级隐藏（见
                  index.css 的 media query），保证名称 + 操作列始终可见不重叠。 */}
              <span className="hub-mono text-[12px] rag-col-size flex-shrink-0" style={{ width: 90, color: 'var(--hub-ink-3)' }}>
                {formatSize(doc.size)}
              </span>
              <span className="hub-mono text-[12px] rag-col-chunks flex-shrink-0" style={{ width: 64, color: 'var(--hub-ink-3)' }}>
                {doc.chunkCount ?? 0}
              </span>
              <span className="hub-mono text-[12px] rag-col-time flex-shrink-0" style={{ width: 160, color: 'var(--hub-ink-3)' }}>
                {doc.uploadedAt || '-'}
              </span>
              <div className="flex items-center gap-1 flex-shrink-0" style={{ width: 200 }}>
                <button
                  className="hub-icon-btn sm"
                  onClick={() => handleView(doc)}
                  title={noContent ? t('pages.rag.contentUnavailableView', '无法读取文档内容') : t('pages.rag.view')}
                  disabled={disabled || noContent}
                >
                  {viewLoading ? <Loader2 size={13} className="animate-spin" /> : <Eye size={13} />}
                </button>
                <button
                  className="hub-icon-btn sm"
                  onClick={() => viewChunks(doc)}
                  title={t('pages.rag.viewChunks')}
                  disabled={disabled || (doc.chunkCount ?? 0) === 0}
                >
                  <Layers size={13} />
                </button>
                <button
                  className="hub-icon-btn sm"
                  onClick={() => handleUpdate(doc)}
                  title={t('pages.rag.update')}
                  disabled={disabled || updatingId === doc.id}
                >
                  {updatingId === doc.id ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
                </button>
                <button
                  className="hub-icon-btn sm"
                  onClick={() => void openHistory(doc)}
                  title={t('pages.rag.historyButton', '历史版本')}
                  disabled={disabled || (historyLoading && historyDoc?.id === doc.id)}
                >
                  {historyLoading && historyDoc?.id === doc.id ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <History size={13} />
                  )}
                </button>
                <div className="relative">
                  <button
                    className="hub-icon-btn sm"
                    onClick={() => handleFolderClick(doc)}
                    title={noContent ? t('pages.rag.contentUnavailableOpen', '无法打开文件位置') : t('pages.rag.openFolder')}
                    disabled={disabled || noContent}
                  >
                    <FolderOpen size={13} />
                  </button>
                  {folderMenuId === doc.id && (
                    <>
                      {/* 透明遮罩：点击任意处关闭菜单 */}
                      <div className="fixed inset-0 z-20" onClick={() => setFolderMenuId(null)} />
                      <div
                        className="absolute right-0 top-full z-30 mt-1 rounded-lg border py-1 min-w-[140px]"
                        style={{
                          borderColor: 'var(--hub-line-2)',
                          background: 'var(--hub-surface, #fff)',
                          boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
                        }}
                      >
                        <button
                          className="w-full text-left px-3 py-1.5 text-[12px] hover:bg-black/5 dark:hover:bg-white/10"
                          style={{ color: 'var(--hub-ink)' }}
                          onClick={() => { setFolderMenuId(null); void handleOpenFolder(doc, 'source'); }}
                        >
                          {t('pages.rag.openFolderSource')}
                        </button>
                        <button
                          className="w-full text-left px-3 py-1.5 text-[12px] hover:bg-black/5 dark:hover:bg-white/10"
                          style={{ color: 'var(--hub-ink)' }}
                          onClick={() => { setFolderMenuId(null); void handleOpenFolder(doc); }}
                        >
                          {t('pages.rag.openFolderExtracted')}
                        </button>
                      </div>
                    </>
                  )}
                </div>
                <button
                  className="hub-icon-btn sm"
                  onClick={() => void toggleDocExcluded(doc)}
                  title={mDoc.excluded
                    ? t('pages.rag.excludeRemove', '取消排除（恢复参与更新检查）')
                    : t('pages.rag.excludeAdd', '排除该文件（更新检查忽略）')}
                  disabled={disabled || excludeToggling}
                  style={mDoc.excluded ? { color: 'var(--hub-accent)' } : undefined}
                >
                  {mDoc.excluded ? <Eye size={13} /> : <Ban size={13} />}
                </button>
                {canWriteRag && (
                <button
                  className="hub-icon-btn sm"
                  onClick={() => setDeleteTarget(doc)}
                  title={t('pages.rag.delete')}
                  disabled={disabled}
                  style={{ color: 'var(--hub-err)' }}
                >
                  <Trash2 size={13} />
                </button>
                )}
              </div>
            </div>
          );
  };

  return (
    <>
    <div className={disabled ? 'opacity-60 pointer-events-none' : ''}>
      {/* Header: title + switch + memory warning on the right of the title（单行）。
          文档数副标题独立成行放在 header 下方——不参与右侧控件的对齐，避免右组被两行块挤动。 */}
      <div className="flex items-center justify-between gap-4 mb-1 flex-wrap">
        <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
          <h1 className="hub-h1 flex items-center gap-2">
            {t('pages.rag.title')}
            <span className="ml-1 inline-flex flex-shrink-0 items-center rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-700 dark:border-amber-700/60 dark:bg-amber-900/20 dark:text-amber-300">
              {t('nav.beta')}
            </span>
          </h1>
          {/* Switch group — always interactive even when page is disabled */}
          <div className="flex items-center gap-1.5" style={{ pointerEvents: 'auto' }}>
            <Switch
              checked={enabled}
              onCheckedChange={handleToggle}
              disabled={initializing || switchingModel}
              aria-label={t('pages.rag.title')}
            />
            <span className="text-[12px] hub-mono" style={{ color: 'var(--hub-ink-3)' }}>
              {switchingModel ? t('pages.rag.switchingModel') : initializing ? (togglingTo === 'off' ? t('pages.rag.closing') : t('pages.rag.opening')) : enabled ? t('pages.rag.enabled') : t('pages.rag.disabled')}
            </span>
            <span
              className="inline-flex items-center justify-center cursor-help"
              style={{ color: 'var(--hub-err)' }}
              title={t('pages.rag.memoryWarn')}
            >
              <Info size={15} />
            </span>
            <button
              type="button"
              onClick={() => setShowTools(true)}
              className="hub-btn sm"
              style={{ pointerEvents: 'auto' }}
              title={t('pages.rag.viewToolsHint')}
            >
              {t('pages.rag.viewTools')}
            </button>
            {/* Model switching moved to Settings → 【模型和向量】 (single entry point) */}
          </div>
        </div>

        {/* Top-right action buttons（flex-wrap：窄窗口换行不压缩文字） */}
        <div className="flex items-center gap-2 flex-wrap" style={{ pointerEvents: 'auto' }}>
          <button onClick={() => setShowVectorSearch(true)} className="hub-btn primary" disabled={disabled}>
            <Sparkles size={13} /> {t('pages.rag.vectorSearch')}
          </button>
          {canWriteRag && (
          <button onClick={() => setShowUpload(true)} className="hub-btn primary" disabled={disabled}>
            <Upload size={13} /> {t('pages.rag.upload')}
          </button>
          )}
          {/* 批量文件更新按钮（需求6）——运行时文字变「查看进度」+ loading，点它开/重开进度弹框 */}
          {canWriteRag && (
          <button
            onClick={() => (batchUpdateRunning ? setShowBatchUpdateDialog(true) : handleBatchUpdate())}
            className="hub-btn primary"
            disabled={disabled}
            title={
              batchUpdateRunning
                ? t('pages.rag.batchViewProgressHint', '查看批量更新进度')
                : t('pages.rag.batchUpdateHint', '扫描全部文档，对有更新的自动从原始文件重新索引')
            }
          >
            {batchUpdateRunning ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
            {batchUpdateRunning ? t('pages.rag.batchViewProgress', '查看进度') : t('pages.rag.batchUpdate', '批量更新')}
          </button>
          )}
          {/* 重新载入：用当前模型重建全部文档向量（复用模型切换弹框，reload 模式，仅 RAG 行） */}
          {canWriteRag && (
          <button onClick={() => requestReload('rag')} className="hub-btn" disabled={disabled} title={t('pages.rag.reloadButtonHint')}>
            <RefreshCw size={13} /> {t('pages.rag.reloadButton')}
          </button>
          )}
          {canWriteRag && (
          <button onClick={() => setShowSettings(true)} className="hub-btn" disabled={disabled}>
            <SlidersHorizontal size={13} /> {t('pages.rag.searchSettings')}
          </button>
          )}
          <button
            onClick={handleRefreshDocs}
            disabled={disabled || refreshingDocs}
            className="hub-btn"
            aria-label={t('common.refresh')}
          >
            <RefreshCw size={13} className={refreshingDocs ? 'animate-spin' : ''} />
            {t('common.refresh')}
          </button>
        </div>
      </div>
      <p className="hub-sub" style={{ marginBottom: 18 }}>
        <span className="hub-num">{docPagination.total}</span> {t('pages.rag.docCount')}
      </p>

      {/* Toolbar: filename fuzzy search + tag multi-select search。
          flex-wrap：勾选批量条/树形按钮出现时宽度不足则整体换行，不压缩按钮文字。 */}
      <div className="flex items-center gap-2 mb-4 flex-wrap" style={{ pointerEvents: 'auto' }}>
        <div
          className="hub-card flex items-center gap-2 px-2.5 flex-1 min-w-[160px]"
          style={{ height: 30, background: 'var(--hub-surface)', maxWidth: 360 }}
        >
          <Search size={13} style={{ color: 'var(--hub-ink-3)' }} />
          <input
            value={fileNameSearch}
            onChange={(e) => setFileNameSearch(e.target.value)}
            placeholder={t('pages.rag.searchPlaceholder')}
            className="flex-1 bg-transparent outline-none text-[13px]"
            style={{ color: 'var(--hub-ink)' }}
          />
          {fileNameSearch && (
            <button onClick={() => setFileNameSearch('')} className="hub-icon-btn sm">
              <X size={11} />
            </button>
          )}
        </div>
        {/* 标签搜索：可搜索 + 分页查询后端的多选下拉框 */}
        <TagSearchSelect
          selected={selectedTagFilter}
          onChange={setSelectedTagFilter}
          placeholder={t('pages.rag.tagSearchPlaceholder', '按标签筛选…')}
        />
        <div className="ml-auto flex items-center gap-2 flex-shrink-0">
          {/* 视图切换（需求3）：平铺 / 树形。树形仅是 GUI 展示层——分组、搜索、
              批量操作仍作用于平铺全集；切换不改数据契约。 */}
          <div
            className="inline-flex items-center rounded-md"
            style={{ border: '1px solid var(--hub-line)', background: 'var(--hub-bg-2)' }}
          >
            <button
              type="button"
              onClick={() => setListViewMode('flat')}
              title={t('pages.rag.viewFlat', '平铺视图')}
              className="flex items-center gap-1 px-2 py-1.5 text-[12px] transition-colors"
              style={{
                borderRadius: 5,
                background: listViewMode === 'flat' ? 'var(--hub-surface)' : 'transparent',
                color: listViewMode === 'flat' ? 'var(--hub-ink)' : 'var(--hub-ink-3)',
                border: 'none',
                cursor: 'pointer',
                fontWeight: listViewMode === 'flat' ? 600 : 400,
              }}
            >
              <ListIcon size={12} />
              {t('pages.rag.viewFlat', '平铺')}
            </button>
            <button
              type="button"
              onClick={() => setListViewMode('tree')}
              title={t('pages.rag.viewTree', '按数据源/目录树形展示')}
              className="flex items-center gap-1 px-2 py-1.5 text-[12px] transition-colors"
              style={{
                borderRadius: 5,
                background: listViewMode === 'tree' ? 'var(--hub-surface)' : 'transparent',
                color: listViewMode === 'tree' ? 'var(--hub-ink)' : 'var(--hub-ink-3)',
                border: 'none',
                cursor: 'pointer',
                fontWeight: listViewMode === 'tree' ? 600 : 400,
              }}
            >
              <FolderTree size={12} />
              {t('pages.rag.viewTree', '树形')}
            </button>
          </div>
          {/* 一键展开/收起（树形模式下显示）：hub-btn + 文案，显眼位置 */}
          {listViewMode === 'tree' && (
            <button
              type="button"
              className="hub-btn sm flex-shrink-0"
              onClick={() => (treeAllCollapsed ? treeRef.current?.expandAll() : treeRef.current?.collapseAll())}
              title={treeAllCollapsed ? t('pages.rag.expandAll', '全部展开') : t('pages.rag.collapseAll', '全部收起')}
            >
              {treeAllCollapsed ? <ChevronsUpDown size={13} /> : <ChevronsDownUp size={13} />}
              {treeAllCollapsed ? t('pages.rag.expandAll', '全部展开') : t('pages.rag.collapseAll', '全部收起')}
            </button>
          )}
        </div>
        {selectedIds.size > 0 && (
          <div className="flex items-center gap-2 flex-shrink-0">
            <button
              className="hub-btn"
              disabled={disabled}
              onClick={() => {
                setBatchMode('add');
                setShowBatchTags(true);
              }}
            >
              <Tag size={13} /> {t('pages.rag.batchAddTags')}
            </button>
            <button
              className="hub-btn"
              disabled={disabled}
              onClick={() => {
                setBatchMode('remove');
                setShowBatchTags(true);
              }}
            >
              <Tag size={13} /> {t('pages.rag.batchRemoveTags')}
            </button>
            {canWriteRag && (
            <button
              className="hub-btn"
              disabled={disabled}
              onClick={() => setShowBatchDelete(true)}
              style={{ color: 'var(--hub-err)' }}
            >
              <Trash2 size={13} /> {t('pages.rag.batchDelete')}
            </button>
            )}
            <button
              className="hub-btn"
              disabled={disabled || excludeToggling}
              onClick={() => {
                const sel = ragDocs.filter((d) => selectedIds.has(d.id));
                void toggleDocsExcluded(sel);
              }}
              title={t('pages.rag.batchExcludeHint', '选中文件全部排除 / 全部取消排除（更新检查忽略）')}
            >
              <Ban size={13} /> {t('pages.rag.batchExclude', '排除更新')}
            </button>
            <button className="hub-icon-btn sm" onClick={() => setSelectedIds(new Set())} title={t('pages.rag.cancel')}>
              <X size={13} />
            </button>
          </div>
        )}
      </div>
      {listViewMode === 'tree' ? (
        /* 树形视图（需求3）：数据源 → 目录链 → 文档。叶子行复用平铺的
            renderDocRow（徽章/按钮/勾选完全一致）；搜索激活时自动全展开。 */
        <RagDocTree
          ref={treeRef}
          docs={treeDocs}
          renderRow={(doc) => renderDocRow(doc, true)}
          selectedIds={selectedIds}
          onToggleDocs={toggleSelectDocs}
          forceExpanded={!!fileNameSearch.trim() || selectedTagFilter.size > 0}
          onAllCollapsedChange={setTreeAllCollapsed}
          onRefreshSource={handleRefreshSource}
          refreshingSourceKey={refreshingSourceKey}
          excludedPaths={excludedRegistry}
          excludeToggling={excludeToggling}
          onToggleDirExcluded={toggleDirExcluded}
          onToggleDocsExcluded={toggleDocsExcluded}
          onToggleSourceExcluded={toggleSourceExcluded}
          onRenameSource={handleRenameSource}
        />
      ) : visibleDocs.length === 0 ? (
        <div className="hub-card p-10 text-center" style={{ color: 'var(--hub-ink-3)' }}>
          <FileText size={20} className="mx-auto mb-2" />
          {pageLoading ? (
            <Loader2 size={16} className="mx-auto mb-2 animate-spin" />
          ) : null}
          <div>{docPagination.total === 0 ? t('pages.rag.empty') : t('pages.rag.noResults')}</div>
        </div>
      ) : (
        <div className="hub-card overflow-hidden">
          {/* Column header（gap-4 与数据行一致，否则列错位——数据行 flex 间隙
              会把列往左推，表头必须同 gap 才能对齐） */}
          <div
            className="flex items-center gap-4"
            style={{
              padding: '8px 16px',
              borderBottom: '1px solid var(--hub-line-2)',
              fontSize: 11,
              color: 'var(--hub-ink-3)',
            }}
          >
            <span className="flex-1">{t('pages.rag.columnName')}</span>
            <span className="rag-col-size flex-shrink-0" style={{ width: 90 }}>{t('pages.rag.columnSize')}</span>
            <span className="rag-col-chunks flex-shrink-0" style={{ width: 64 }}>{t('pages.rag.columnChunks')}</span>
            <span className="rag-col-time flex-shrink-0" style={{ width: 160 }}>{t('pages.rag.columnTime')}</span>
            <span className="flex-shrink-0" style={{ width: 170 }} />
          </div>
          {visibleDocs.map((doc, idx) => renderDocRow(doc, idx === 0))}
          {/* 分页页脚：显示区间 + 翻页 + 每页数。flex-wrap：窄窗口时各区
              换行；分页按钮组 whitespace-nowrap 恒为单行，「显示 x-x 条」
              文案允许折行（不截断——数字信息完整可读）。 */}
          <div className="flex items-center flex-wrap gap-y-1 mt-2 text-[12px]" style={{ color: 'var(--hub-ink-3)', borderTop: '1px solid var(--hub-line-2)', padding: '8px 16px' }}>
            <div className="flex-[2] flex items-center gap-2 min-w-[200px]">
              {visibleDocs.length > 0 && (
                <button
                  className="hub-btn sm whitespace-nowrap"
                  style={{ flexShrink: 0 }}
                  disabled={disabled}
                  onClick={toggleSelectAllVisibleDocs}
                  title={allVisibleDocsSelected ? t('pages.rag.deselectAllPage') : t('pages.rag.selectAllPage')}
                >
                  <ListChecks size={12} />
                  {allVisibleDocsSelected ? t('pages.rag.deselectAllPage') : t('pages.rag.selectAllPage')}
                </button>
              )}
              <span className="min-w-0">
                {t('common.showing', {
                  start: docPagination.total === 0 ? 0 : (docPagination.page - 1) * docPagination.limit + 1,
                  end: Math.min(docPagination.page * docPagination.limit, docPagination.total),
                  total: docPagination.total,
                })}
              </span>
            </div>
            <div className="flex-[4] flex justify-center min-w-0">
              {docPagination.totalPages > 1 && (
                <Pagination
                  currentPage={docPagination.page}
                  totalPages={docPagination.totalPages}
                  onPageChange={setDocPage}
                  disabled={pageLoading}
                />
              )}
            </div>
            <div className="flex-[2] flex items-center justify-end gap-2 flex-shrink-0">
              <label htmlFor="ragPerPage">{t('common.itemsPerPage')}:</label>
              <Select
                id="ragPerPage"
                value={String(docPageSize)}
                onChange={(nextValue) => handleDocPageSizeChange(Number(nextValue))}
                disabled={pageLoading}
                size="sm"
                style={{ width: 70 }}
                options={[
                  { value: '10', label: '10' },
                  { value: '20', label: '20' },
                  { value: '50', label: '50' },
                  { value: '100', label: '100' },
                ]}
              />
            </div>
          </div>
        </div>
      )}

      {/* Upload dialog */}
      {showUpload && (
        <UploadDialog
          onClose={closeUploadDialog}
          scan={scan}
          selectedPaths={currentSelected()}
          scanning={scanning}
          recursive={folderRecursive}
          onRecursiveChange={setFolderRecursive}
          onPick={handlePick}
          onPickFolder={handlePickFolder}
          dataSource={uploadDataSource}
          onDataSourceChange={handleDataSourceChange}
          gitUrl={gitUrl}
          onGitUrlChange={setGitUrl}
          gitBranch={gitBranch}
          onGitBranchChange={setGitBranch}
          gitUsername={gitUsername}
          onGitUsernameChange={setGitUsername}
          gitPassword={gitPassword}
          onGitPasswordChange={setGitPassword}
          gitDepth={gitDepth}
          onGitDepthChange={setGitDepth}
          gitAdvancedOpen={gitAdvancedOpen}
          onGitAdvancedOpenChange={setGitAdvancedOpen}
          gitScanning={gitScanning}
          gitProgress={gitProgress}
          onPickGit={handlePickGit}
          onCancelGitPick={handleCancelGitPick}
          gitFormError={gitFormError}
          gitSourceMeta={gitSourceMeta}
          sourceAlias={uploadSourceAlias}
          onSourceAliasChange={setUploadSourceAlias}
          onToggleFile={toggleFileSelected}
          onToggleGroup={toggleGroupSelected}
          onClearGroup={clearGroupSelected}
          onSetAll={setAllSelected}
          sourceSyncAddEnabled={settings.sourceSyncAddEnabled}
          onSourceSyncAddChange={(on) => updateSettings({ ...settings, sourceSyncAddEnabled: on })}
          sourceSyncRemoveEnabled={settings.sourceSyncRemoveEnabled}
          onSourceSyncRemoveChange={(on) => updateSettings({ ...settings, sourceSyncRemoveEnabled: on })}
          onConfirm={handleUploadConfirm}
          tags={uploadTags}
          onTagsChange={setUploadTags}
          method={uploadMethod}
          onMethodChange={setUploadMethod}
          existingPaths={existingPaths}
          excludedPaths={uploadDataSource === 'file' ? undefined : excludedUnion}
          onToggleExcluded={toggleExcluded}
          onToggleGroupExcluded={toggleGroupExcluded}
        />
      )}

      {updateTarget && (
        <UpdateDialog
          doc={updateTarget}
          check={updateCheck}
          checking={updateChecking}
          actionPhase={updateActionPhase}
          onRetryCheck={() => runUpdateCheck(updateTarget.id)}
          onFromOriginal={() => runUpdateAction(updateTarget, 'original')}
          onManualUpload={async () => {
            await runUpdateAction(updateTarget, 'file');
          }}
          onReinclude={() => void reincludeDoc(updateTarget)}
          onClose={() => {
            setUpdateTarget(null);
            setUpdateCheck(null);
            setUpdateChecking(false);
            setUpdateActionPhase('idle');
          }}
        />
      )}

      {/* 批量更新前置确认弹框（展示文件更新数量等信息，用户确认后再执行） */}
      {(batchConfirmChecking || batchConfirm) && (
        <BatchUpdateConfirmDialog
          preview={batchConfirm}
          checking={batchConfirmChecking}
          scanProgress={previewProgress}
          onCancel={() => { setBatchConfirm(null); setBatchConfirmChecking(false); }}
          onConfirm={startBatchUpdate}
        />
      )}

      {/* 数据源级更新确认弹框（树形视图数据源刷新按钮）：范围限定单个数据源，
          统计/确认/进度能力与批量更新完全复用。 */}
      {(sourceConfirmChecking || sourceConfirmTarget) && (
        <BatchUpdateConfirmDialog
          preview={sourceConfirmPreview}
          checking={sourceConfirmChecking}
          scanProgress={previewProgress}
          title={t('pages.rag.refreshSourceTitle', '数据源更新')}
          /* v8 ignore next 10 — 弹框仅在 sourceConfirmTarget 非空时打开，
             末尾 undefined 兜底分支不可达 */
          subtitle={
            sourceConfirmTarget
              ? sourceConfirmTarget.kind === 'git'
                ? sourceConfirmTarget.root
                  ? `${sourceConfirmTarget.url} · ${sourceConfirmTarget.root}`
                  : sourceConfirmTarget.url
                : sourceConfirmTarget.kind === 'file'
                  ? t('pages.rag.refreshFileGroupScope', '「文件」分组（单文件导入 + 未记录来源的文档）')
                  : sourceConfirmTarget.root
              : undefined
          }
          onCancel={() => { setSourceConfirmTarget(null); setSourceConfirmPreview(null); setSourceConfirmChecking(false); }}
          onConfirm={startSourceUpdate}
        />
      )}

      {/* 批量更新进度弹框（需求6：可关闭，再点按钮重开；上传同款双进度条）。
          batchTiming 由 hook 层维护（跨弹框开关存活），重开不重置计时。 */}
      {showBatchUpdateDialog && batchProgressTyped && (
        <BatchUpdateDialog
          progress={batchProgressTyped}
          charProgress={charProgress}
          timing={batchTiming}
          onClose={() => setShowBatchUpdateDialog(false)}
        />
      )}

      {/* OCR 引擎缺失弹框（导入图片/PDF/Office 时 Linux 无 tesseract） */}
      {ocrMissing && <OcrMissingDialog status={ocrMissing} onClose={dismissOcrMissing} />}

      {/* 数据源修改别名弹框（树形视图 folder/git 数据源行的铅笔按钮） */}
      {aliasTarget && (
        <SourceAliasDialog
          target={aliasTarget}
          onClose={() => setAliasTarget(null)}
          onSave={saveSourceAlias}
        />
      )}

      {/* Search settings dialog */}
      {showSettings && (
        <SearchSettingsDialog
          initial={settings}
          maxContext={modelLimits.maxContext}
          recommendedChunkSize={modelLimits.chunkSize}
          recommendedChunkOverlap={modelLimits.chunkOverlap}
          onClose={() => setShowSettings(false)}
          onSave={(s) => {
            updateSettings(s);
            showToast(t('pages.rag.save'), 'success');
            setShowSettings(false);
          }}
        />
      )}

      {/* Vector search dialog */}
      {showVectorSearch && (
        <VectorSearchDialog
          onClose={() => setShowVectorSearch(false)}
          onSearch={search}
          results={searchResults}
          searching={searching}
        />
      )}

      {/* Batch tags dialog */}
      {showBatchTags && (
        <BatchTagsDialog
          mode={batchMode}
          count={selectedIds.size}
          onClose={() => setShowBatchTags(false)}
          onConfirm={async (tags) => {
            await handleBatchTags(tags);
          }}
        />
      )}

      {/* View dialog */}
      {viewedDoc && (
        <ViewDialog
          doc={viewedDoc}
          moreLoading={viewMoreLoading}
          onLoadMore={loadMoreView}
          onClose={closeView}
          onSaveTags={async (tags) => {
            await setTags(viewedDoc.id, tags);
            await view(viewedDoc.id);
          }}
          onOpenSourceFile={() => handleViewSourceFile(viewedDoc)}
        />
      )}

      {/* History dialog: version list + batch delete + compare */}
      {historyDoc && (
        <HistoryDialog
          doc={historyDoc}
          versions={historyVersions}
          loading={historyLoading}
          selected={historySelected}
          deleting={historyDeleting}
          diffLoading={historyDiffLoading}
          onToggle={toggleHistorySelected}
          onClose={closeHistory}
          onViewDetail={(v) => void handleHistoryViewDetail(v)}
          onOpenLocation={(v) => void handleHistoryOpenLocation(v)}
          onDelete={(versions) => void handleHistoryDelete(versions)}
          onCompare={(versions) => void handleHistoryCompare(versions)}
          onRestore={(v) => setHistoryRestoreTarget(v)}
          restoring={historyRestoring}
        />
      )}

      {/* B13/T14.3 设为主版本确认：当前内容将存为新历史版本（历史只增不改）。 */}
      {historyRestoreTarget !== null && (
        <ConfirmDialog
          isOpen
          onClose={() => setHistoryRestoreTarget(null)}
          onConfirm={() => void handleHistoryRestore(historyRestoreTarget)}
          title={t('pages.rag.historySetCurrent')}
          message={t('pages.rag.historySetCurrentConfirm', { version: historyRestoreTarget })}
          confirmDisabled={historyRestoring}
          variant="info"
        />
      )}

      {/* Visual diff dialog (unified diff, per-line coloring) */}
      {historyDiffView && (
        <DiffDialog
          title={historyDiffView.title}
          diffText={historyDiffView.diffText}
          onClose={() => setHistoryDiffView(null)}
        />
      )}

      {/* History detail: reuse ViewDialog in readonly mode (no tags editor) */}
      {historyViewDoc && (
        <ViewDialog
          doc={historyViewDoc}
          moreLoading={false}
          onLoadMore={() => {}}
          onClose={() => setHistoryViewDoc(null)}
          onOpenSourceFile={() => void handleHistoryViewSourceFile()}
        />
      )}

      {/* View chunks dialog - lists chunks (index + text) of a doc, paginated:
          5 chunks per page, the next page auto-loads on scroll-to-bottom. */}
      {chunksDoc && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-2xl w-full mx-4 border border-gray-100 dark:border-gray-700 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
              <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">
                {t('pages.rag.chunksTitle', { name: chunksDoc.name })}
              </h2>
              <button onClick={closeChunks} className="hub-icon-btn sm">
                <X size={16} />
              </button>
            </div>
            <ChunksScrollList
              chunks={chunksList}
              total={chunksTotal}
              loading={chunksLoading}
              moreLoading={chunksMoreLoading}
              onLoadMore={loadMoreChunks}
            />
            <div className="flex items-center justify-between p-5 border-t border-[var(--hub-line-2)]">
              <span className="text-[12px] hub-mono" style={{ color: 'var(--hub-ink-3)' }}>
                {t('pages.rag.chunksShownCount', { shown: chunksList.length, total: chunksTotal })}
              </span>
              <button onClick={closeChunks} className="hub-btn">
                {t('pages.rag.close')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete confirm dialog */}
      {deleteTarget && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-md w-full mx-4 border border-gray-100 dark:border-gray-700">
            <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
              <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">{t('pages.rag.delete')}</h2>
              <button onClick={() => setDeleteTarget(null)} className="hub-icon-btn sm">
                <X size={16} />
              </button>
            </div>
            <div className="p-5">
              <p className="text-[13px]" style={{ color: 'var(--hub-ink-2)' }}>
                {t('pages.rag.deleteConfirm')}
              </p>
              <div className="mt-3 hub-card flex items-center gap-2" style={{ padding: '8px 12px', background: 'var(--hub-surface)' }}>
                {fileIcon(deleteTarget.name)}
                <span className="truncate text-[13px]" style={{ color: 'var(--hub-ink)' }} title={deleteTarget.name}>
                  {deleteTarget.name}
                </span>
              </div>
              {/* 按导入方式区分后果:软链接只删索引/元数据(原始文件不动);
                  拷贝会连 rag/files 里的拷贝文件一起实际删除。 */}
              {(deleteTarget.method === 'symlink' || deleteTarget.method === 'copy') && (
                <div
                  className="mt-2 flex items-start gap-1.5"
                  style={{ fontSize: 12, color: deleteTarget.method === 'copy' ? 'var(--hub-warn)' : 'var(--hub-ink-3)' }}
                >
                  {deleteTarget.method === 'symlink' ? (
                    <>
                      <Link2 size={13} style={{ marginTop: 1, flexShrink: 0 }} />
                      <span>{t('pages.rag.deleteConfirmSymlink')}</span>
                    </>
                  ) : (
                    <>
                      <CopyIcon size={13} style={{ marginTop: 1, flexShrink: 0 }} />
                      <span>{t('pages.rag.deleteConfirmCopy')}</span>
                    </>
                  )}
                </div>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 p-5 border-t border-[var(--hub-line-2)]">
              <button onClick={() => setDeleteTarget(null)} className="hub-btn">
                {t('pages.rag.cancel')}
              </button>
              <button onClick={handleDeleteConfirm} className="hub-btn danger">
                {t('pages.rag.delete')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Batch delete confirm dialog */}
      {showBatchDelete && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-md w-full mx-4 border border-gray-100 dark:border-gray-700">
            <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
              <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">{t('pages.rag.batchDelete')}</h2>
              <button onClick={() => setShowBatchDelete(false)} className="hub-icon-btn sm">
                <X size={16} />
              </button>
            </div>
            <div className="p-5">
              <p className="text-[13px]" style={{ color: 'var(--hub-ink-2)' }}>
                {t('pages.rag.batchDeleteConfirm', { count: selectedIds.size })}
              </p>
              {/* 批量删除按选中集里两种导入方式的数量分别说明后果(legacy 无
                  method 字段的文档按拷贝处理,后端删除分支同样如此)。 */}
              {(() => {
                const picked = docs.filter((d) => selectedIds.has(d.id));
                const nSymlink = picked.filter((d) => d.method === 'symlink').length;
                const nCopy = picked.length - nSymlink;
                return (
                  <div className="mt-2 space-y-1">
                    {nSymlink > 0 && (
                      <div className="flex items-start gap-1.5" style={{ fontSize: 12, color: 'var(--hub-ink-3)' }}>
                        <Link2 size={13} style={{ marginTop: 1, flexShrink: 0 }} />
                        <span>{t('pages.rag.deleteConfirmSymlinkCount', { count: nSymlink })}</span>
                      </div>
                    )}
                    {nCopy > 0 && (
                      <div className="flex items-start gap-1.5" style={{ fontSize: 12, color: 'var(--hub-warn)' }}>
                        <CopyIcon size={13} style={{ marginTop: 1, flexShrink: 0 }} />
                        <span>{t('pages.rag.deleteConfirmCopyCount', { count: nCopy })}</span>
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
            <div className="flex items-center justify-end gap-2 p-5 border-t border-[var(--hub-line-2)]">
              <button onClick={() => setShowBatchDelete(false)} className="hub-btn" disabled={batchDeleting}>
                {t('pages.rag.cancel')}
              </button>
              <button onClick={handleBatchDelete} className="hub-btn danger" disabled={batchDeleting}>
                {batchDeleting ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />} {t('pages.rag.delete')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* View RAG tools dialog — shows the MCP tools RAG exposes (rag_search /
          rag_get / rag_tag_search) with their description + input schema. */}
      {showTools && (
        <ToolsDialog
          onClose={() => setShowTools(false)}
          enabled={statusKnown ? enabled : null}
        />
      )}

      {/* Reindex dialog moved to RagDataProvider (global) — the startup
          model-mismatch check must pop it on any page, so RagPage no longer
          renders its own copy (would double-render with the provider's). */}

      {/* Import / single-doc update progress — unified with the model-reload
          dialog UI (ReindexDialog import mode): same running/done phases and
          sub-bars, import-specific texts. Replaces the legacy two-bar overlay.
          Suppressed while the model-swap ReindexDialog owns the flow. */}
      {(uploading || importDone || importLatchRef.current) && !reindexConfirm && (
        <ReindexDialog
          open
          mode="import"
          targetModel=""
          smartEnabled={false}
          importRowLabel={updatingDoc ? t('pages.rag.update') : t('pages.rag.importRowDocs', '导入文档')}
          importProgress={uploadProgress}
          importFinished={!uploading && importDone}
          onClose={() => { setImportDone(false); importLatchRef.current = false; }}
        />
      )}

    </div>

      {/* Model loading overlay. A sibling of the `opacity-60` disabled
          wrapper (NOT a child) so it isn't dimmed by the parent's opacity —
          `opacity` creates a stacking context, so a dimmed child can't escape
          via z-index. Rendered at z-[60] with its own bg-black/40 scrim, full
          screen, matching the upload overlay's style. Shows a large spinning
          Loader2 + "switching"/"opening" label while the backend loads a model
          (toggle on) or swaps models (selectModel). */}
      {(initializing || switchingModel) && (
        <div className="fixed inset-0 bg-black/40 z-[60] flex items-center justify-center p-4">
          <div
            className="hub-card w-full max-w-sm p-6 flex flex-col items-center gap-4 shadow-2xl"
            style={{ background: 'var(--hub-surface)' }}
          >
            <Loader2 size={26} className="animate-spin" style={{ color: 'var(--hub-ink-2)' }} />
            <div className="text-[13px] text-center" style={{ color: 'var(--hub-ink)' }}>
              {switchingModel ? t('pages.rag.switchingModel') : togglingTo === 'off' ? t('pages.rag.closing') : t('pages.rag.opening')}
            </div>
          </div>
        </div>
      )}
    </>
  );
};

/** Upload dialog: 数据源选择（文件/文件夹/Git）+ 分组候选树。Each group
 *  is a sub-folder (root files form the '' group). Selection is checkbox-free:
 *  clicking a row selects it (left accent bar + highlight + CheckCircle icon),
 *  group headers carry 全选 N / 清除 text buttons; the chevron collapses/
 *  expands independently. Only selected files upload; the footer shows the
 *  selected/total count and the confirm button carries a live count badge.
 *  Already-imported paths are flagged in red (existing logic). */
/* v8 ignore start — 遗留桩组件，已无引用 */
const UploadDialogStub: React.FC<{ selectedPaths: Set<string> }> = ({ selectedPaths }) => {
  return null;
};
/* v8 ignore stop */

const UploadDialog: React.FC<{
  onClose: () => void;
  scan: RagFolderScan | null;
  /** Currently-checked file paths (null-semantics already resolved by the
   *  parent — this is always a concrete set). */
  selectedPaths: Set<string>;
  scanning: boolean;
  recursive: boolean;
  onRecursiveChange: (v: boolean) => void;
  onPick: () => void;
  onPickFolder: () => void;
  /** 数据源（需求1）：文件 | 文件夹 | Git 三选一。 */
  dataSource: 'file' | 'folder' | 'git';
  onDataSourceChange: (ds: 'file' | 'folder' | 'git') => void;
  gitUrl: string;
  onGitUrlChange: (v: string) => void;
  gitBranch: string;
  onGitBranchChange: (v: string) => void;
  gitUsername: string;
  onGitUsernameChange: (v: string) => void;
  gitPassword: string;
  onGitPasswordChange: (v: string) => void;
  /** 浅克隆深度（depth，默认 1）。 */
  gitDepth: number;
  onGitDepthChange: (v: number) => void;
  /** 高级参数（分支/depth/账密）展开态：默认收起只露地址。 */
  gitAdvancedOpen: boolean;
  onGitAdvancedOpenChange: (v: boolean) => void;
  gitScanning: boolean;
  /** Git 信息在选择数据源时即全部输入；失败内联报错、就地重试。 */
  onPickGit: () => void;
  /** 取消进行中的拉取（gitScanning 时「取消」按钮调用）。 */
  onCancelGitPick: () => void;
  /** 拉取进度（received/total/speed，total=0 表示未知 → indeterminate）。 */
  gitProgress?: { received: number; total: number; speed: number } | null;
  gitFormError: string;
  /** 拉取成功的仓库元信息（写入 doc 的 DocSource.git）。 */
  gitSourceMeta?: { url: string; branch?: string; commit?: string } | null;
  /** 数据源别名（folder/git）：确认导入时持久化到别名注册表，树形数据源
   *  节点显示别名。folder 需要 scan.root、git 需要 gitSourceMeta.url 才能
   *  确定身份——未扫描/未拉取前置灰。 */
  sourceAlias?: string;
  onSourceAliasChange?: (v: string) => void;
  onToggleFile: (path: string) => void;
  onToggleGroup: (files: RagScanFile[]) => void;
  onClearGroup: (files: RagScanFile[]) => void;
  onSetAll: (on: boolean) => void;
  /** 是否自动同步数据源新增文件（更新检查时自动导入新文件）。 */
  sourceSyncAddEnabled: boolean;
  sourceSyncRemoveEnabled: boolean;
  onSourceSyncRemoveChange: (on: boolean) => void;
  onSourceSyncAddChange: (on: boolean) => void;
  onConfirm: () => void;
  tags: string[];
  onTagsChange: (tags: string[]) => void;
  // 导入方式(软链接/文件拷贝)。
  method?: MockMethod;
  onMethodChange?: (m: MockMethod) => void;
  existingPaths: Set<string>;
  /** 排除注册表（当前生效集 = 基线 ∪ 弹框本地）。undefined = 该数据源不提供
   *  排除（file 数据源不参与数据源级同步）。 */
  excludedPaths?: Set<string>;
  onToggleExcluded: (matchPath: string) => void;
  onToggleGroupExcluded: (files: RagScanFile[]) => void;
}> = ({
  onClose, scan, selectedPaths, scanning, recursive, onRecursiveChange,
  onPick, onPickFolder, dataSource, onDataSourceChange,
  gitUrl, onGitUrlChange, gitBranch, onGitBranchChange,
  gitUsername, onGitUsernameChange, gitPassword, onGitPasswordChange,
  gitDepth, onGitDepthChange, gitAdvancedOpen, onGitAdvancedOpenChange,
  gitScanning, onPickGit, onCancelGitPick, gitProgress, gitFormError, gitSourceMeta,
  sourceAlias, onSourceAliasChange,
  onToggleFile, onToggleGroup, onClearGroup, onSetAll,
  onConfirm, sourceSyncAddEnabled, onSourceSyncAddChange, sourceSyncRemoveEnabled, onSourceSyncRemoveChange,
  tags, onTagsChange, method, onMethodChange, existingPaths,
  excludedPaths, onToggleExcluded, onToggleGroupExcluded,
}) => {
  const { t } = useTranslation();
  /* v8 ignore next 1 — 父组件恒同时传 method 与 onMethodChange */
  const showMethod = method !== undefined && onMethodChange !== undefined;
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  // OCR pre-flight: when the dialog opens, probe the platform's OCR engine —
  // image/PDF/Office imports route through OCR for (parts of) their content,
  // so warn early on Linux boxes without tesseract instead of failing per
  // file during the upload.
  const [ocrStatus, setOcrStatus] = useState<RagOcrStatus | null>(null);
  useEffect(() => {
    let cancelled = false;
    getOcrStatus()
      .then((s) => { if (!cancelled) setOcrStatus(s); })
      .catch(() => { /* probe failure is non-fatal — skip the hint */ });
    return () => { cancelled = true; };
  }, []);
  const totalFiles = scan ? scan.groups.reduce((n, g) => n + g.files.length, 0) : 0;
  const totalSize = scan
    ? scan.groups.reduce((n, g) => n + g.files.reduce((s, f) => s + (f.size || 0), 0), 0)
    : 0;
  // 递归扫描分组多时对话框加宽,扁平/单组保持原宽度。
  // 已排除文件不可选中，不参与「已选分组」统计。
  const groupCount = scan?.groups.filter((g) => g.files.some((f) => selectedPaths.has(f.path) && !isExcludedFile(f))).length ?? 0;
  const wide = (scan?.groups.length ?? 0) > 1;

  // 排除判定（弹框内共用）：matchPath（无则 path）在注册表中即已排除。
  function isExcludedFile(f: RagScanFile) {
    const mp = f.matchPath || f.path;
    return !!mp && !!excludedPaths && excludedPaths.has(mp);
  }

  // 列表形态：树形（默认）/ 平铺（按分组一行一组）。
  const [scanViewMode, setScanViewMode] = useState<'tree' | 'flat'>('tree');

  const toggleCollapse = (key: string) => {
    // 绝对值写入（不使用 updater 形式）：dev 下 updater 可能被重放导致
    // toggle 自我抵消（与勾选状态同源问题，见 applySelected 注释）。
    const next = new Set(collapsed);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setCollapsed(next);
  };

  // ── 目录树构建：把扫描分组的文件按 relPath 的目录链聚合成树 ──
  // 仅当目录下有已勾选文件时该目录分支才展示（空分组/空目录不导入也不显示）。
  interface ScanTreeNode {
    name: string;
    key: string;
    /** 目录下全部文件（含子目录，用于全选/清除/计数）。 */
    files: RagScanFile[];
    children: ScanTreeNode[];
    rootFiles: RagScanFile[];
  }
  const scanTreeNodes = useMemo<ScanTreeNode[]>(() => {
    if (!scan) return [];
    const root: ScanTreeNode = { name: '', key: '', files: [], children: [], rootFiles: [] };
    for (const g of scan.groups) {
      const dirSegs = (g.relPath || '').split('/').filter(Boolean);
      let cur = root;
      let acc = '';
      for (const seg of dirSegs) {
        acc = acc ? `${acc}/${seg}` : seg;
        let child = cur.children.find((c) => c.name === seg);
        if (!child) {
          child = { name: seg, key: acc, files: [], children: [], rootFiles: [] };
          cur.children.push(child);
        }
        cur = child;
      }
      cur.rootFiles.push(...g.files);
    }
    const fill = (n: ScanTreeNode) => {
      n.files = [...n.rootFiles, ...n.children.flatMap((c) => { fill(c); return c.files; })];
      n.children.sort((a, b) => a.name.localeCompare(b.name));
    };
    root.children.forEach(fill);
    // ⚠️ 不做「未勾选即隐藏分支」的 prune：取消勾选后行从 DOM 消失，用户
    // 无法再点击重新勾选（表现为「点击无效果」）。未勾选行以弱化态展示。
    // 根层级文件（relPath='' 的分组）挂到虚拟「(根目录)」节点——否则选择的
    // 文件夹没有子目录时 children 为空，树形视图整体为空（实测踩坑）。
    if (root.rootFiles.length > 0) {
      const rootNode: ScanTreeNode = {
        name: t('pages.rag.scanRootGroup', '(根目录)'),
        key: '__root__',
        files: root.rootFiles,
        children: [],
        rootFiles: root.rootFiles,
      };
      return [rootNode, ...root.children];
    }
    return root.children;
  }, [scan, selectedPaths]);

  // 一键展开/收起整棵树：默认全部收起（新扫描结果到达时初始化）。
  const collectTreeKeys = (nodes: ScanTreeNode[], out: Set<string>): Set<string> => {
    for (const n of nodes) {
      out.add(n.key);
      collectTreeKeys(n.children, out);
    }
    return out;
  };
  const allTreeKeys = useMemo(() => collectTreeKeys(scanTreeNodes, new Set<string>()), [scanTreeNodes]);
  const allCollapsed =
    allTreeKeys.size > 0 && [...allTreeKeys].every((k) => collapsed.has(k));
  const toggleAllGroups = () => {
    if (allCollapsed) setCollapsed(new Set());
    else setCollapsed(new Set(allTreeKeys));
  };
  // 新扫描结果：默认全部收起。
  useEffect(() => {
    if (scan) {
      const keys = new Set<string>();
      for (const g of scan.groups) {
        const segs = (g.relPath || '').split('/').filter(Boolean);
        let acc = '';
        for (const seg of segs) {
          acc = acc ? `${acc}/${seg}` : seg;
          keys.add(acc);
        }
      }
      // 根层级文件挂在虚拟「(根目录)」节点（key='__root__'），同样默认收起。
      if (scan.groups.some((g) => !g.relPath)) keys.add('__root__');
      setCollapsed(keys);
    }
  }, [scan]);

  return (
    <>
    {/* 模态框必须自带 pointer-events:auto：RAG 禁用时页面根容器有
        pointer-events-none，模态会被连坐导致整体不可点击。 */}
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" style={{ pointerEvents: 'auto' }}>
      <div
        className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl w-full mx-4 border border-gray-100 dark:border-gray-700 max-h-[90vh] flex flex-col"
        style={{ maxWidth: wide ? 640 : 512, pointerEvents: 'auto' }}
      >
        <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
          <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">{t('pages.rag.uploadDialogTitle')}</h2>
          <button onClick={onClose} className="hub-icon-btn sm">
            <X size={16} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {/* 导入配置区（设计稿 v9）：数据源三选卡片 → 自动同步卡片（新增/删除
              子卡片）→ 选择入口行 → 说明文字。切换数据源由父级清空扫描树。 */}
          <div className="grid" style={{ gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
            {([
              { id: 'file' as const, icon: <span style={{ fontSize: 22, lineHeight: 1 }}>📄</span>, label: t('pages.rag.dataSourceFile', '文件'), title: t('pages.rag.dataSourceFileHint', '从本机选择一个或多个文件') },
              { id: 'folder' as const, icon: <span style={{ fontSize: 22, lineHeight: 1 }}>📁</span>, label: t('pages.rag.dataSourceFolder', '文件夹'), title: t('pages.rag.dataSourceFolderHint', '从本机选择文件夹，可递归扫描子目录') },
              { id: 'git' as const, icon: <GitIcon width={22} height={22} />, label: t('pages.rag.dataSourceGit', 'Git'), title: t('pages.rag.dataSourceGitHint', '通过 Git 拉取远程仓库文件') },
            ]).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onDataSourceChange(opt.id)}
                title={opt.title}
                className="flex flex-col items-center cursor-pointer transition-colors"
                style={{
                  borderRadius: 10,
                  padding: '14px 10px',
                  border: `1px solid ${dataSource === opt.id ? 'var(--hub-accent, #316dca)' : 'var(--hub-line)'}`,
                  background: dataSource === opt.id ? 'var(--hub-bg-3, rgba(49,109,202,0.10))' : 'transparent',
                  color: dataSource === opt.id ? 'var(--hub-ink)' : 'var(--hub-ink-3)',
                }}
              >
                {opt.icon}
                <span className="font-semibold" style={{ fontSize: 12.5, marginTop: 6 }}>{opt.label}</span>
                <span style={{ fontSize: 10.5, marginTop: 4, lineHeight: 1.4, color: 'var(--hub-ink-3)' }}>
                  {t(
                    opt.id === 'file'
                      ? 'pages.rag.dataSourceFileDesc'
                      : opt.id === 'folder'
                      ? 'pages.rag.dataSourceFolderDesc'
                      : 'pages.rag.dataSourceGitDesc',
                    opt.id === 'file'
                      ? '选择一个或多个本地文件'
                      : opt.id === 'folder'
                      ? '可递归扫描子目录'
                      : '拉取远程仓库文件'
                  )}
                </span>
              </button>
            ))}
          </div>
          {/* 自动同步卡片：子卡片可整卡点击切换开关；子卡片 flex:1 同行等分 */}
          <div
            style={{
              borderRadius: 10, padding: '12px 14px',
              border: '1px solid var(--hub-line)', background: 'var(--hub-bg-2)',
            }}
          >
            <div className="hub-sect" style={{ marginBottom: 10 }}>
              {t('pages.rag.sourceSyncTitle', '自动同步')}
              <span style={{ textTransform: 'none', letterSpacing: 0, marginLeft: 6 }}>
                {t('pages.rag.sourceSyncSub', '更新检查时执行')}
              </span>
            </div>
            <div className="flex items-stretch" style={{ gap: 10 }}>
              {dataSource !== 'file' && (
                <button
                  type="button"
                  className="flex flex-col items-stretch cursor-pointer text-left"
                  style={{
                    flex: 1, borderRadius: 8, padding: '10px 12px',
                    border: `1px solid ${sourceSyncAddEnabled ? 'var(--hub-accent, #316dca)' : 'var(--hub-line)'}`,
                    background: 'var(--hub-surface)',
                  }}
                  onClick={() => onSourceSyncAddChange(!sourceSyncAddEnabled)}
                >
                  <span className="flex items-center" style={{ gap: 8 }}>
                    <Switch checked={sourceSyncAddEnabled} onCheckedChange={onSourceSyncAddChange} size="compact" />
                    <b style={{ fontSize: 12.5, color: 'var(--hub-ink)' }}>{t('pages.rag.sourceSyncAddShort', '同步新增文件')}</b>
                  </span>
                  <span style={{ fontSize: 11, color: 'var(--hub-ink-3)', marginTop: 5, lineHeight: 1.4 }}>
                    {t('pages.rag.sourceSyncAddDesc', '数据源里出现新文件时自动导入')}
                  </span>
                </button>
              )}
              <button
                type="button"
                className="flex flex-col items-stretch cursor-pointer text-left"
                style={{
                  flex: 1, borderRadius: 8, padding: '10px 12px',
                  border: `1px solid ${sourceSyncRemoveEnabled ? 'var(--hub-accent, #316dca)' : 'var(--hub-line)'}`,
                  background: 'var(--hub-surface)',
                }}
                onClick={() => onSourceSyncRemoveChange(!sourceSyncRemoveEnabled)}
              >
                <span className="flex items-center" style={{ gap: 8 }}>
                  <Switch checked={sourceSyncRemoveEnabled} onCheckedChange={onSourceSyncRemoveChange} size="compact" />
                  <b style={{ fontSize: 12.5, color: 'var(--hub-ink)' }}>{t('pages.rag.sourceSyncRemoveShort', '同步删除文件')}</b>
                </span>
                <span style={{ fontSize: 11, color: 'var(--hub-ink-3)', marginTop: 5, lineHeight: 1.4 }}>
                  {t('pages.rag.sourceSyncRemoveDesc', '源文件被删时同步移除文档')}
                </span>
              </button>
            </div>
          </div>
          {/* 选择入口（Tauri dialog）：file → 多选文件；folder → 文件夹 + 递归。 */}
          {dataSource === 'file' && (
            <div className="flex items-center gap-2 flex-wrap">
              <button type="button" onClick={onPick} className="hub-btn primary">
                <Upload size={13} /> {t('pages.rag.uploadSelect')}
              </button>
            </div>
          )}
          {dataSource === 'folder' && (
            <div className="flex items-center gap-2 flex-wrap">
              <button type="button" onClick={onPickFolder} className="hub-btn primary" disabled={scanning}>
                {scanning ? <Loader2 size={13} className="animate-spin" /> : <FolderOpen size={13} />}{' '}
                {t('pages.rag.uploadSelectFolder')}
              </button>
              <span
                className="flex items-center gap-1.5 text-[12px] cursor-pointer select-none"
                style={{ color: 'var(--hub-ink-2)' }}
                title={t('pages.rag.recursiveHint', '开启后递归扫描所选文件夹的全部子目录;关闭只导入一级文件')}
                onClick={() => onRecursiveChange(!recursive)}
              >
                <Switch checked={recursive} onCheckedChange={onRecursiveChange} size="compact" />
                {t('pages.rag.recursive', '包含子文件夹')}
              </span>
            </div>
          )}
          {/* Import method (symlink / copy) — applies to every file in this
              batch. Hidden for git (clone dir is already a copy → forced
              copy) and when the parent doesn't pass a method (legacy). */}
          {showMethod && dataSource !== 'git' && (
            <div>
              <div className="flex items-center gap-1.5 mb-1.5">
                <Link2 size={13} style={{ color: 'var(--hub-ink-3)' }} />
                <label className="text-[13px] font-medium" style={{ color: 'var(--hub-ink)' }}>
                  {t('pages.rag.importMethod', '导入方式')}
                </label>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => onMethodChange('symlink')}
                  className="hub-btn flex-1 flex items-center justify-center gap-1.5"
                  style={method === 'symlink' ? { borderColor: 'var(--hub-accent)', color: 'var(--hub-accent)' } : undefined}
                  title={t('pages.rag.symlinkHelp', '只记录文件原始地址，不拷贝实体文件；原始文件修改后可通过更新同步向量，删除不会动原始文件。')}
                >
                  <Link2 size={13} />
                  {t('pages.rag.symlink', '软链接')}
                </button>
                <button
                  type="button"
                  onClick={() => onMethodChange('copy')}
                  className="hub-btn flex-1 flex items-center justify-center gap-1.5"
                  style={method === 'copy' ? { borderColor: 'var(--hub-accent)', color: 'var(--hub-accent)' } : undefined}
                >
                  <CopyIcon size={13} />
                  {t('pages.rag.methodFileCopy', '拷贝')}
                </button>
              </div>
            </div>
          )}
          {/* Git 表单（数据源 = Git 时显示）：仓库地址/分支 + 可选账密。
              「导入方式（软链接/拷贝）」切换隐藏 —— clone 目录本身是仓库的
              拷贝，强制 copy 语义。 */}
          {dataSource === 'git' && (
            <div className="space-y-2">
              {/* Git 参数默认只露地址；分支/depth/账密收进「更多参数」展开区 */}
              <div className="flex items-center gap-2">
                <input
                  value={gitUrl}
                  onChange={(e) => onGitUrlChange(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !gitScanning) onPickGit(); }}
                  placeholder={t('pages.rag.gitRepoUrl', 'https://github.com/user/repo.git')}
                  className="hub-input flex-1 hub-mono"
                  style={{ fontSize: 12 }}
                />
                <button
                  type="button"
                  onClick={() => onGitAdvancedOpenChange(!gitAdvancedOpen)}
                  className="flex items-center gap-1 text-[12px] cursor-pointer bg-transparent border-0 transition-colors flex-shrink-0"
                  style={{ color: gitAdvancedOpen ? 'var(--hub-ink)' : 'var(--hub-ink-3)', padding: '4px 6px' }}
                  title={gitAdvancedOpen ? t('pages.rag.gitAdvancedHide', '收起高级参数') : t('pages.rag.gitAdvancedShow', '展开分支 / 克隆深度 / 认证参数')}
                >
                  <ChevronDown size={13} style={{ transform: gitAdvancedOpen ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform 0.15s ease' }} />
                  {t('pages.rag.gitAdvanced', '更多参数')}
                </button>
              </div>
              {gitAdvancedOpen && (
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <input
                      value={gitBranch}
                      onChange={(e) => onGitBranchChange(e.target.value)}
                      placeholder={t('pages.rag.gitBranch', '分支(可选)')}
                      className="hub-input"
                      style={{ height: 30, flex: 1, minWidth: 260, fontSize: 12 }}
                    />
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={gitDepth}
                      onChange={(e) => onGitDepthChange(Math.max(1, Math.min(100, Number(e.target.value) || 1)))}
                      title={t('pages.rag.gitDepthHint', '克隆深度：1=只取最新提交（默认，最快）；越大历史越全，耗时越久')}
                      className="hub-input"
                      style={{ height: 30, width: 64, fontSize: 12 }}
                    />
                    <span className="text-[11px] flex-shrink-0" style={{ color: 'var(--hub-ink-3)' }}>
                      {t('pages.rag.gitDepth', 'depth')}
                    </span>
                  </div>
                  {/* SSH 也显示账密：密码认证的服务器走 askpass 桥接（见后端
                      ensure_ssh_wrapper）；密钥登录的服务器留空即可。 */}
                  <div className="flex items-center gap-2">
                    <input
                      value={gitUsername}
                      onChange={(e) => onGitUsernameChange(e.target.value)}
                      placeholder={t('pages.rag.gitUsername', '用户名(认证仓库必填)')}
                      className="hub-input"
                      style={{ height: 30, flex: 1, fontSize: 12 }}
                    />
                    <input
                      type="password"
                      value={gitPassword}
                      onChange={(e) => onGitPasswordChange(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter' && !gitScanning) onPickGit(); }}
                      placeholder={t('pages.rag.gitPassword', '密码 / Token(可选)')}
                      className="hub-input"
                      style={{ height: 30, flex: 1, fontSize: 12 }}
                    />
                  </div>
                </div>
              )}
              {/* 内联错误（认证失败/网络失败）：就地显示、就地改后重拉，不弹独立对话框 */}
              {gitFormError && (
                <p className="text-[12px] flex items-start gap-1.5" style={{ color: 'var(--hub-err)' }}>
                  <AlertTriangle size={12} className="mt-0.5 flex-shrink-0" />
                  {gitFormError}
                </p>
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="hub-btn primary whitespace-nowrap"
                  style={{ flexShrink: 0 }}
                  disabled={gitScanning || !gitUrl.trim()}
                  onClick={() => onPickGit()}
                >
                  {gitScanning ? <Loader2 size={13} className="animate-spin" /> : <GitIcon width={13} height={13} />}{' '}
                  {gitScanning ? t('pages.rag.gitCloning', '正在拉取仓库…') : t('pages.rag.gitFetchAndScan', '拉取并扫描')}
                </button>
                {gitScanning && (
                  <button
                    type="button"
                    className="hub-btn whitespace-nowrap"
                    style={{ flexShrink: 0 }}
                    onClick={onCancelGitPick}
                  >
                    {t('pages.rag.gitCancelFetch', '取消')}
                  </button>
                )}
                <span className="text-[11.5px] min-w-0 flex-1" style={{ color: 'var(--hub-ink-3)', wordBreak: 'break-word' }}>
                  {isSshGitUrl(gitUrl)
                    ? t('pages.rag.gitSshHint', 'SSH 地址优先使用本机 SSH key；密码认证的服务器可直接填写用户名和密码')
                    : t('pages.rag.gitAuthHint', '公共仓库无需填写；认证仓库填写用户名 + 密码或 Token')}
                </span>
              </div>
            </div>
          )}
          <p className="text-[13px]" style={{ color: 'var(--hub-ink-3)' }}>
            {t('pages.rag.uploadHint')}
          </p>
          {/* OCR 预检提示：Linux 无 tesseract 时提前告知（图片/PDF/Office 依赖） */}
          {ocrStatus && !ocrStatus.available && (
            <p className="text-[12px] flex items-start gap-1.5" style={{ color: 'var(--hub-ink-3)' }}>
              <AlertTriangle size={12} className="mt-0.5 flex-shrink-0" style={{ color: '#d97706' }} />
              {t('pages.rag.ocrPreflightHint')}
            </p>
          )}
          {/* 扫描中占位(大目录递归扫描/Git 拉取可能 >1s)。
              Git 拉取时 spinner 下方追加下载进度条 + 字节量 + 速度。 */}
          {(scanning || (dataSource === 'git' && gitScanning)) && (
            <div className="hub-card flex flex-col items-center gap-2" style={{ padding: 24 }}>
              <Loader2 size={18} className="animate-spin" style={{ color: 'var(--hub-ink-2)' }} />
              <span className="text-[12.5px]" style={{ color: 'var(--hub-ink-2)' }}>
                {dataSource === 'git'
                  ? t('pages.rag.gitCloning', '正在拉取仓库…')
                  : t('pages.rag.scanningFolder', '正在扫描文件夹…')}
              </span>
              {dataSource === 'git' && gitProgress && gitProgress.received > 0 && (
                <div className="flex items-center gap-2 w-full" style={{ maxWidth: 360 }}>
                  <div
                    className="flex-1 h-[6px] rounded-full overflow-hidden"
                    style={{ background: 'var(--hub-bg-3, rgba(0,0,0,0.08))' }}
                  >
                    {gitProgress.total > 0 ? (
                      <div
                        className="h-full rounded-full transition-[width] duration-150"
                        style={{
                          width: `${Math.min(100, (gitProgress.received / gitProgress.total) * 100)}%`,
                          background: 'var(--hub-accent, var(--hub-primary, #4f7cff))',
                        }}
                      />
                    ) : (
                      <div className="h-full w-1/3 rounded-full animate-pulse" style={{ background: 'var(--hub-accent, var(--hub-primary, #4f7cff))' }} />
                    )}
                  </div>
                  <span className="text-[11px] tabular-nums whitespace-nowrap" style={{ color: 'var(--hub-ink-3)' }}>
                    {formatBytes(gitProgress.received)}
                    {gitProgress.total > 0 ? ` / ${formatBytes(gitProgress.total)}` : ''} · {formatBytes(gitProgress.speed)}/s
                  </span>
                </div>
              )}
            </div>
          )}
          {/* 数据源别名（folder/git）：放在「文件夹/Git 信息提示条」上方。
              identity = 文件夹根路径 / git URL，需先选择文件夹 / 成功拉取
              仓库；未确定前置灰。确认导入时持久化，树形数据源节点显示别名。
              标题样式与「标签」一致（图标 + 13px medium）。 */}
          {dataSource !== 'file' && onSourceAliasChange !== undefined && scan && (
            <div>
              <div className="flex items-center gap-1.5 mb-1.5">
                <Pencil size={13} style={{ color: 'var(--hub-ink-3)' }} />
                <label className="text-[13px] font-medium" style={{ color: 'var(--hub-ink)' }}>
                  {t('pages.rag.sourceAliasTitle', '数据源别名')}
                </label>
                <span
                  title={t('pages.rag.renameSourceHint', '别名仅用于展示；清空后恢复默认名称。')}
                  className="cursor-help"
                  style={{ fontSize: 11, color: 'var(--hub-ink-3)' }}
                >
                  ⓘ
                </span>
              </div>
              <input
                className="hub-input w-full"
                style={{ height: 30, fontSize: 12 }}
                /* v8 ignore next 1 — 父组件恒传字符串别名 */
                value={sourceAlias ?? ''}
                disabled={dataSource === 'folder' ? !scan.root : !gitSourceMeta?.url}
                /* v8 ignore next 8 — git 兜底占位不可达（scan 与 meta 同步设置） */
                placeholder={
                  dataSource === 'folder'
                    ? (scan.root
                        ? t('pages.rag.importAliasPlaceholder', '数据源别名（可选，留空使用默认名称）')
                        : t('pages.rag.importAliasPickFirst', '选择文件夹后可填写'))
                    : (gitSourceMeta?.url
                        ? t('pages.rag.importAliasPlaceholder', '数据源别名（可选，留空使用默认名称）')
                        : t('pages.rag.importAliasPickFirstGit', '拉取仓库成功后可填写'))
                }
                onChange={(e) => onSourceAliasChange(e.target.value)}
              />
            </div>
          )}
          {/* 分组树:统计条 + 每个子文件夹一组 */}
          {!scanning && scan && totalFiles > 0 && (
            <div className="space-y-2">
              {/* 统计条:根路径 + 文件夹/文件/大小 */}
              <div
                className="hub-card flex items-center gap-2 flex-wrap"
                style={{ padding: '8px 12px', background: 'var(--hub-bg-2)' }}
              >
                <FolderOpen size={13} style={{ color: 'var(--hub-ink-3)' }} />
                {dataSource === 'git' && gitSourceMeta && (
                  <span
                    className="hub-tag inline-flex items-center gap-0.5 flex-shrink-0"
                    style={{ fontSize: 10 }}
                    title={gitSourceMeta.branch ? `${gitSourceMeta.url} @ ${gitSourceMeta.branch}` : gitSourceMeta.url}
                  >
                    <GitIcon width={10} height={10} />
                    {gitSourceMeta.branch ? `${gitSourceMeta.url} @ ${gitSourceMeta.branch}` : gitSourceMeta.url}
                  </span>
                )}
                {scan.root && (
                  <span className="hub-mono text-[12px] truncate" style={{ color: 'var(--hub-ink)', maxWidth: 220 }} title={scan.root}>
                    {scan.root}
                  </span>
                )}
                <span className="hub-tag" style={{ fontSize: 10 }}>
                  {t('pages.rag.scanGroupsCount', { count: groupCount })}
                </span>
                <span className="hub-tag" style={{ fontSize: 10 }}>
                  {t('pages.rag.filesSelected', { count: totalFiles })}
                </span>
                {totalSize > 0 && (
                  <span className="hub-tag" style={{ fontSize: 10 }}>
                    {formatSize(totalSize)}
                  </span>
                )}
              </div>
              {scan.truncated && (
                <div
                  className="flex items-start gap-2 hub-card"
                  style={{ padding: '8px 12px', borderColor: 'var(--hub-warn)' }}
                >
                  <AlertTriangle size={14} style={{ color: 'var(--hub-warn)', marginTop: 2, flexShrink: 0 }} />
                  <span className="text-[12px]" style={{ color: 'var(--hub-ink-2)' }}>
                    {t('pages.rag.scanTruncated', {
                      kept: totalFiles,
                      cap: 500,
                    })}
                  </span>
                </div>
              )}
              {(scan.skippedDirs > 0 || scan.skippedFiles > 0) && !scan.truncated && (
                <div className="flex items-center gap-1.5 flex-wrap" style={{ fontSize: 11, color: 'var(--hub-ink-3)' }}>
                  <Info size={11} />
                  {scan.skippedDirs > 0 && (
                    <span>
                      {t('pages.rag.scanSkippedDirs', { count: scan.skippedDirs })}
                    </span>
                  )}
                  {scan.skippedDirs > 0 && scan.skippedFiles > 0 && '·'}
                  {scan.skippedFiles > 0 && (
                    <span>{t('pages.rag.scanSkippedFiles', { count: scan.skippedFiles })}</span>
                  )}
                </div>
              )}
              {/* 列表工具行：一键展开/收起 + 平铺/树形切换（展开按钮在左，
                  切换器在其右侧；两种视图共用）。 */}
              <div className="flex items-center gap-2 justify-end">
                <button
                  type="button"
                  className="hub-btn"
                  style={{ height: 22, padding: '0 8px', fontSize: 11, flexShrink: 0 }}
                  onClick={toggleAllGroups}
                  title={allCollapsed ? t('pages.rag.expandAll', '全部展开') : t('pages.rag.collapseAll', '全部收起')}
                >
                  {/* 图标与 RAG 列表的全部展开/收起一致（ChevronsUpDown/DownUp） */}
                  {allCollapsed ? <ChevronsUpDown size={12} /> : <ChevronsDownUp size={12} />}
                  {allCollapsed ? t('pages.rag.expandAll', '全部展开') : t('pages.rag.collapseAll', '全部收起')}
                </button>
                <div
                  className="inline-flex items-center flex-shrink-0"
                  style={{ border: '1px solid var(--hub-line)', background: 'var(--hub-bg-2)', borderRadius: 6 }}
                >
                  <button
                    type="button"
                    onClick={() => setScanViewMode('flat')}
                    title={t('pages.rag.viewFlat', '平铺视图')}
                    className="flex items-center gap-1 px-2 py-1 text-[11px] transition-colors"
                    style={{
                      borderRadius: 5,
                      background: scanViewMode === 'flat' ? 'var(--hub-surface)' : 'transparent',
                      color: scanViewMode === 'flat' ? 'var(--hub-ink)' : 'var(--hub-ink-3)',
                      border: 'none',
                      cursor: 'pointer',
                      fontWeight: scanViewMode === 'flat' ? 600 : 400,
                    }}
                  >
                    <ListIcon size={11} />
                    {t('pages.rag.viewFlat', '平铺')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setScanViewMode('tree')}
                    title={t('pages.rag.viewTree', '按目录树形展示')}
                    className="flex items-center gap-1 px-2 py-1 text-[11px] transition-colors"
                    style={{
                      borderRadius: 5,
                      background: scanViewMode === 'tree' ? 'var(--hub-surface)' : 'transparent',
                      color: scanViewMode === 'tree' ? 'var(--hub-ink)' : 'var(--hub-ink-3)',
                      border: 'none',
                      cursor: 'pointer',
                      fontWeight: scanViewMode === 'tree' ? 600 : 400,
                    }}
                  >
                    <FolderTree size={11} />
                    {t('pages.rag.viewTree', '树形')}
                  </button>
                </div>
              </div>
              {scanViewMode === 'flat' && (
                <div className="hub-card overflow-hidden">
                  {scan.groups.map((g) => {
                    // 折叠 key 归一化：根分组 relPath='' 统一映射为 '__root__'
                    // （与 collapsed 集合/树形节点 key 对齐，否则「全部收起」
                    // 对根分组不生效——实测踩坑）。
                    const gKey = g.relPath || '__root__';
                    // 已排除文件不参与勾选统计（排除 = 不可选中）。
                    const gSelectable = excludedPaths
                      ? g.files.filter((f) => {
                          const mp = f.matchPath || f.path;
                          return !mp || !excludedPaths.has(mp);
                        })
                      : g.files;
                    const sel = gSelectable.filter((f) => selectedPaths.has(f.path));
                    // 分组始终展示（未勾选文件弱化态），隐藏会让用户无法重新勾选
                    const gCollapsed = collapsed.has(gKey);
                    return (
                      <div key={g.relPath || '__root__'} className="border-b last:border-b-0" style={{ borderColor: 'var(--hub-line-2)' }}>
                        <div
                          className="flex items-center gap-2 select-none cursor-pointer hover:opacity-90 transition-opacity"
                          style={{ padding: '5px 10px', background: 'var(--hub-bg-2)' }}
                          onClick={() => toggleCollapse(gKey)}
                          title={gCollapsed ? t('pages.rag.expandGroup', '展开') : t('pages.rag.collapseGroup', '收起')}
                        >
                          {/* 分组勾选框：勾选 = 选中本组全部未排除文件；部分选中显示半选态。 */}
                          <ScanDirCheckbox
                            checked={sel.length === gSelectable.length && gSelectable.length > 0}
                            indeterminate={sel.length > 0 && sel.length < gSelectable.length}
                            onChange={() => onToggleGroup(g.files)}
                          />
                          <ChevronDown
                            size={13}
                            style={{
                              color: 'var(--hub-ink-3)',
                              flexShrink: 0,
                              transform: gCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)',
                              transition: 'transform 0.15s ease',
                            }}
                          />
                          <FolderOpen size={13} style={{ color: 'var(--hub-ink)', flexShrink: 0 }} />
                          <span className="hub-mono text-[12px] font-medium truncate" style={{ color: 'var(--hub-ink)' }} title={g.relPath || scan.root}>
                            {g.relPath || t('pages.rag.scanRootGroup', '(根目录)')}
                          </span>
                          <span className="hub-mono text-[10.5px] flex-shrink-0" style={{ color: 'var(--hub-ink-3)' }}>
                            {sel.length}/{gSelectable.length}
                          </span>
                          {/* 分组级排除切换（文件夹/Git 数据源）：全部已排除 →
                              点击全部取消；否则排除本组全部文件。 */}
                          {excludedPaths !== undefined && (
                            <button
                              type="button"
                              className="hub-icon-btn sm flex-shrink-0"
                              style={{ height: 20, width: 20, color: g.files.every((f) => excludedPaths.has(f.matchPath || f.path)) ? 'var(--hub-accent)' : undefined }}
                              title={g.files.every((f) => excludedPaths.has(f.matchPath || f.path))
                                ? t('pages.rag.excludeRemoveDir', '取消排除本目录全部文件')
                                : t('pages.rag.excludeAddDir', '排除本目录全部文件（更新检查忽略）')}
                              onClick={(e) => { e.stopPropagation(); onToggleGroupExcluded(g.files); }}
                            >
                              {g.files.every((f) => excludedPaths.has(f.matchPath || f.path)) ? <Eye size={11} /> : <Ban size={11} />}
                            </button>
                          )}
                        </div>
                        {!gCollapsed && g.files.map((file) => (
                          <FlatScanFileRow
                            key={file.path}
                            file={file}
                            selectedPaths={selectedPaths}
                            onToggleFile={onToggleFile}
                            existingPaths={existingPaths}
                            excludedPaths={excludedPaths}
                            onToggleExcluded={onToggleExcluded}
                            formatSize={formatSize}
                            t={t}
                          />
                        ))}
                        {gCollapsed && (
                          <div className="text-[10.5px]" style={{ padding: '4px 10px 6px 34px', color: 'var(--hub-ink-3)' }}>
                            {t('pages.rag.scanCollapsedHint', '{{count}} 个文件（已选 {{sel}}）', { count: gSelectable.length, sel: sel.length })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              {/* 树形（默认） */}
              {scanViewMode === 'tree' && (
              <div className="hub-card overflow-hidden" style={{ position: 'relative' }}>
                {scanTreeNodes.map((n) => (
                  <ScanDirNode
                    key={n.key}
                    node={n}
                    depth={0}
                    collapsed={collapsed}
                    onToggle={toggleCollapse}
                    selectedPaths={selectedPaths}
                    onToggleFile={onToggleFile}
                    onToggleGroup={onToggleGroup}
                    onClearGroup={onClearGroup}
                    existingPaths={existingPaths}
                    excludedPaths={excludedPaths}
                    onToggleExcluded={onToggleExcluded}
                    onToggleGroupExcluded={onToggleGroupExcluded}
                    formatSize={formatSize}
                    t={t}
                  />
                ))}
              </div>
              )}
            </div>
          )}
          {/* Tags applied to every uploaded document in this batch */}
          <div>
            <div className="flex items-center gap-1.5 mb-1.5">
              <Tag size={13} style={{ color: 'var(--hub-ink-3)' }} />
              <label className="text-[13px] font-medium" style={{ color: 'var(--hub-ink)' }}>
                {t('pages.rag.tags')}
              </label>
            </div>
            <div className="hub-card" style={{ padding: '6px 10px', background: 'var(--hub-surface)' }}>
              <TagEditor tags={tags} onChange={onTagsChange} />
            </div>
          </div>
        </div>
        <div className="flex items-center justify-end gap-2 p-5 border-t border-[var(--hub-line-2)]">
          {totalFiles > 0 && (
            <>
              <span className="hub-mono text-[12px] mr-auto" style={{ color: 'var(--hub-ink-3)' }}>
                {t('pages.rag.scanSelectedCount', { selected: selectedPaths.size, total: totalFiles })}
              </span>
            </>
          )}
          <button onClick={onClose} className="hub-btn">
            {t('pages.rag.cancel')}
          </button>
          <button onClick={onConfirm} className="hub-btn primary" disabled={selectedPaths.size === 0}>
            {t('pages.rag.uploadConfirm')}
            {selectedPaths.size > 0 && (
              <span
                className="hub-mono"
                style={{
                  fontSize: 11,
                  background: 'rgba(255,255,255,0.22)',
                  borderRadius: 9,
                  padding: '0 7px',
                  height: 17,
                  display: 'inline-flex',
                  alignItems: 'center',
                }}
              >
                {selectedPaths.size}
              </span>
            )}
          </button>
        </div>
      </div>
    </div>
    </>
  );
};

/** Vector search dialog: a large text input + a search button. Results
 *  (document name, snippet, similarity score) are shown below after search. */
const VectorSearchDialog: React.FC<{
  onClose: () => void;
  onSearch: (query: string, tags: string[]) => Promise<void>;
  results: { docId: string; docName: string; title: string; snippet: string; score: number }[];
  searching: boolean;
}> = ({ onClose, onSearch, results, searching }) => {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  // Snippet is hidden by default in the result list (cluttered the overview);
  // a per-result button opens a modal showing the full snippet rendered.
  const [viewSnippet, setViewSnippet] = useState<{ docName: string; snippet: string } | null>(null);

  const handleSearch = async () => {
    /* v8 ignore next 1 — 搜索按钮在 query 为空时已 disabled */
    if (!query.trim()) return;
    setHasSearched(true);
    await onSearch(query, tags);
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-2xl w-full mx-4 border border-gray-100 dark:border-gray-700 max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
          <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">
            {t('pages.rag.vectorSearchDialogTitle')}
          </h2>
          <button onClick={onClose} className="hub-icon-btn sm">
            <X size={16} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          <p className="text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
            {t('pages.rag.vectorSearchHint')}
          </p>
          <textarea
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('pages.rag.searchQueryPlaceholder')}
            rows={5}
            className="hub-input w-full resize-y"
            style={{ background: 'var(--hub-bg-2)', height: 'auto', minHeight: 107 }}
          />
          {/* Optional tag filter */}
          <div>
            <div className="flex items-center gap-1.5 mb-1">
              <Tag size={13} style={{ color: 'var(--hub-ink-3)' }} />
              <label className="text-[13px] font-medium" style={{ color: 'var(--hub-ink)' }}>
                {t('pages.rag.filterByTags')}
              </label>
            </div>
            <p className="text-[11px] mb-1.5" style={{ color: 'var(--hub-ink-3)' }}>
              {t('pages.rag.filterByTagsHint')}
            </p>
            <div className="hub-card" style={{ padding: '6px 10px', background: 'var(--hub-surface)' }}>
              <TagEditor tags={tags} onChange={setTags} />
            </div>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button onClick={handleSearch} className="hub-btn primary" disabled={searching || !query.trim()}>
              {searching ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />} {t('pages.rag.searchBtn')}
            </button>
          </div>
          {/* Results */}
          {hasSearched && !searching && (
            <div className="space-y-2">
              <div className="hub-sect" style={{ color: 'var(--hub-ink-3)', fontSize: 11 }}>
                {t('pages.rag.searchResults')} ({results.length})
              </div>
              {results.length === 0 ? (
                <div className="hub-card p-6 text-center text-[13px]" style={{ color: 'var(--hub-ink-3)' }}>
                  {t('pages.rag.noResults')}
                </div>
              ) : (
                results.map((r, idx) => (
                  <div
                    key={`${r.docId}-${idx}`}
                    className="hub-card"
                    style={{ padding: '10px 14px', background: 'var(--hub-surface)' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <FileText size={13} style={{ color: 'var(--hub-ink-3)', flexShrink: 0 }} />
                        <span className="truncate text-[13px] font-medium" style={{ color: 'var(--hub-ink)' }} title={r.title}>
                          {r.title}
                        </span>
                        {r.title !== r.docName && (
                          <span className="hub-mono truncate" style={{ fontSize: 11, color: 'var(--hub-ink-3)' }} title={r.docName}>
                            {r.docName}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        <span className="hub-tag accent hub-mono whitespace-nowrap" style={{ fontSize: 11 }}>
                          {t('pages.rag.resultScore')}: {r.score.toFixed(2)}
                        </span>
                        <button
                          type="button"
                          onClick={() => setViewSnippet({ docName: r.docName, snippet: r.snippet })}
                          className="hub-btn sm inline-flex items-center gap-1"
                          title={t('pages.rag.viewSnippet')}
                        >
                          <Eye size={12} />
                        </button>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 p-5 border-t border-[var(--hub-line-2)]">
          <button onClick={onClose} className="hub-btn">
            {t('pages.rag.close')}
          </button>
        </div>
      </div>
      {/* Snippet detail modal - rendered on top of the search dialog (z-[60])
          so the user can read the full snippet without it cluttering the list. */}
      {viewSnippet && (
        <div className="fixed inset-0 bg-black/60 z-[60] flex items-center justify-center p-4">
          <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-3xl w-full mx-4 border border-gray-100 dark:border-gray-700 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
              <h2 className="text-base font-bold text-gray-900 dark:text-gray-100 truncate" title={viewSnippet.docName}>
                {viewSnippet.docName}
              </h2>
              <button onClick={() => setViewSnippet(null)} className="hub-icon-btn sm">
                <X size={16} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-5">
              <FileTypeRenderer content={viewSnippet.snippet} fileName={viewSnippet.docName} />
            </div>
            <div className="flex items-center justify-end gap-2 p-5 border-t border-[var(--hub-line-2)]">
              <button onClick={() => setViewSnippet(null)} className="hub-btn">
                {t('pages.rag.close')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

/** 导入弹框平铺模式的文件行（与树形行同一交互：整行点击 = 取消勾选，
 *  行尾「− 取消勾选」；只渲染已勾选的文件）。 */
const FlatScanFileRow: React.FC<{
  file: RagScanFile;
  selectedPaths: Set<string>;
  onToggleFile: (path: string) => void;
  existingPaths: Set<string>;
  /** 排除注册表（当前生效集）；undefined = 数据源不提供排除。 */
  excludedPaths?: Set<string>;
  onToggleExcluded: (matchPath: string) => void;
  formatSize: (n: number) => string;
  t: ReturnType<typeof useTranslation>['t'];
}> = ({ file, selectedPaths, onToggleFile, existingPaths, excludedPaths, onToggleExcluded, formatSize, t }) => {

  const exists = existingPaths.has(file.path);
  const matchPath = file.matchPath || file.path;
  const excluded = !!excludedPaths && !!matchPath && excludedPaths.has(matchPath);
  // 已排除文件强制未选中且不可选中（勾选与排除互斥：排除 = 不导入）。
  const checked = selectedPaths.has(file.path) && !excluded;
  return (
    <div
      className="group/file relative flex items-center gap-2 select-none cursor-pointer transition-colors"
      style={{
        // 缩进对齐：分组头 = 10px padding + checkbox(13) + gap(8) + chevron(17)
        // + gap(8) → folder 图标起点 x≈56。文件行 padding-left 取同值，使文件
        // 图标落在分组头 folder 图标列之下（此前 14px 使文件内容比分组头名字
        // 还靠左，视觉上「文件顶到头」、与分组头平级——用户实测截图）。
        padding: '5px 10px 5px 56px',
        background: checked ? 'var(--hub-surface-hover)' : undefined,
        opacity: excluded ? 0.55 : undefined,
        cursor: excluded ? 'not-allowed' : undefined,
      }}
      onClick={() => { if (!excluded) onToggleFile(file.path); }}
      role="option"
      aria-selected={checked}
    >
      {checked && (
        <span
          className="absolute left-0 top-0 bottom-0"
          style={{ width: 2.5, background: 'var(--hub-ink)', borderRadius: '0 2px 2px 0' }}
        />
      )}
      {checked ? (
        <CheckCircle2 size={13} style={{ color: 'var(--hub-ink)', flexShrink: 0 }} />
      ) : (
        <FileText size={13} style={{ color: 'var(--hub-ink-3)', flexShrink: 0 }} className="opacity-60" />
      )}
      <span className="truncate text-[12.5px]" style={{ color: checked ? 'var(--hub-ink)' : 'var(--hub-ink-2)' }} title={file.path}>
        {file.name}
      </span>
      {exists && (
        <span className="text-[11px] flex-shrink-0" style={{ color: 'var(--hub-err)' }}>
          {t('pages.rag.pathExists')}
        </span>
      )}
      {excluded && (
        <span
          className="text-[11px] flex-shrink-0 inline-flex items-center gap-0.5"
          style={{ color: 'var(--hub-ink-3)' }}
          title={t('pages.rag.excludedBadgeTip', '已排除：更新检查将忽略该文件')}
        >
          <Ban size={10} />
          {t('pages.rag.excludedBadge', '已排除')}
        </span>
      )}
      <span className="hub-mono text-[11px] ml-auto flex-shrink-0" style={{ color: 'var(--hub-ink-3)' }}>
        {file.size > 0 ? formatSize(file.size) : ''}
      </span>
      {/* 排除开关（文件夹/Git 数据源）：点行内按钮不触发行的勾选切换。 */}
      {excludedPaths !== undefined && matchPath && (
        <button
          type="button"
          className="hub-icon-btn sm flex-shrink-0"
          style={{ height: 20, width: 20 }}
          title={excluded
            ? t('pages.rag.excludeRemove', '取消排除（恢复参与更新检查）')
            : t('pages.rag.excludeAdd', '排除该文件（更新检查忽略）')}
          onClick={(e) => { e.stopPropagation(); onToggleExcluded(matchPath); }}
        >
          {excluded ? <Eye size={11} /> : <Ban size={11} />}
        </button>
      )}
    </div>
  );
};

/** 目录/分组勾选框：支持半选态（部分文件已勾选）。点击 stopPropagation 由
 *  外层 onChange 处理，避免触发整行的折叠/展开。 */
const ScanDirCheckbox: React.FC<{
  checked: boolean;
  indeterminate: boolean;
  onChange: () => void;
}> = ({ checked, indeterminate, onChange }) => {
  const { t } = useTranslation();
  return (
  <input
    type="checkbox"
    className="hub-checkbox flex-shrink-0"
    checked={checked}
    ref={(el) => { if (el) el.indeterminate = indeterminate; }}
    onChange={onChange}
    onClick={(e) => e.stopPropagation()}
    title={indeterminate ? t('pages.rag.partialSelected') : undefined}
  />
  );
};

/** 导入弹框的扫描结果目录节点：按 relPath 目录链递归渲染；文件行内联
 *  （整行点击 = 勾选/取消，选中态左侧 accent 竖条 + CheckCircle；行尾
 *  「− 取消勾选」与「✕ 删除」常显按钮）。目录头整行点击 = 折叠/展开；
 *  右侧「全选 N / 清除」文本按钮作用于本目录全部文件（含子目录）。 */
const ScanDirNode: React.FC<{
  node: { name: string; key: string; files: RagScanFile[]; children: { name: string; key: string; files: RagScanFile[]; children: unknown[]; rootFiles: RagScanFile[] }[]; rootFiles: RagScanFile[] };
  depth: number;
  collapsed: Set<string>;
  onToggle: (key: string) => void;
  selectedPaths: Set<string>;
  onToggleFile: (path: string) => void;
  onToggleGroup: (files: RagScanFile[]) => void;
  onClearGroup: (files: RagScanFile[]) => void;
  existingPaths: Set<string>;
  /** 排除注册表（当前生效集）；undefined = 数据源不提供排除。 */
  excludedPaths?: Set<string>;
  onToggleExcluded: (matchPath: string) => void;
  onToggleGroupExcluded: (files: RagScanFile[]) => void;
  formatSize: (n: number) => string;
  t: ReturnType<typeof useTranslation>['t'];
}> = ({ node, depth, collapsed, onToggle, selectedPaths, onToggleFile, onToggleGroup, onClearGroup, existingPaths, excludedPaths, onToggleExcluded, onToggleGroupExcluded, formatSize, t }) => {

  const isCollapsed = collapsed.has(node.key);
  // 已排除文件不参与勾选统计（排除 = 不可选中）：selCount / allChecked /
  // indeterminate 都只统计未排除文件；计数显示「已选 X / 可选 Y」。
  const selectableFiles = excludedPaths
    ? node.files.filter((f) => {
        const mp = f.matchPath || f.path;
        return !mp || !excludedPaths.has(mp);
      })
    : node.files;
  const selCount = selectableFiles.filter((f) => selectedPaths.has(f.path)).length;
  const allChecked = selCount === selectableFiles.length && selectableFiles.length > 0;
  // 目录级排除：子树全部文件已排除 → 全排他态（供标题按钮高亮/取消）。
  const exPaths = node.files.map((f) => f.matchPath || f.path).filter(Boolean);
  const allExcluded =
    excludedPaths !== undefined &&
    exPaths.length > 0 &&
    exPaths.every((p) => excludedPaths.has(p));
  return (
    <div className={depth === 0 ? 'border-b last:border-b-0' : ''} style={{ borderColor: 'var(--hub-line-2)' }}>
      <div
        className="flex items-center gap-1.5 select-none cursor-pointer hover:opacity-90 transition-opacity"
        style={{
          padding: '5px 10px',
          paddingLeft: 10 + depth * 14,
          background: depth === 0 ? 'var(--hub-bg-2)' : undefined,
        }}
        onClick={() => onToggle(node.key)}
        title={isCollapsed ? t('pages.rag.expandGroup', '展开') : t('pages.rag.collapseGroup', '收起')}
      >
        {/* 文件夹勾选框：勾选 = 选中子树全部未排除文件（含子文件夹）；部分选中
            显示半选态。点击需 stopPropagation，避免触发整行的折叠/展开。 */}
        <ScanDirCheckbox
          checked={allChecked}
          indeterminate={selCount > 0 && selCount < selectableFiles.length}
          onChange={() => onToggleGroup(node.files)}
        />
        <span
          onClick={(e) => { e.stopPropagation(); onToggle(node.key); }}
          title={isCollapsed ? t('pages.rag.expandGroup', '展开') : t('pages.rag.collapseGroup', '收起')}
          className="cursor-pointer hover:opacity-70 transition-opacity inline-flex items-center"
          style={{ padding: 2 }}
        >
          <ChevronDown
            size={13}
            style={{
              color: 'var(--hub-ink-3)',
              flexShrink: 0,
              transform: isCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)',
              transition: 'transform 0.15s ease',
            }}
          />
        </span>
        <FolderOpen
          size={13}
          style={{ color: selCount > 0 ? 'var(--hub-ink)' : 'var(--hub-ink-3)', flexShrink: 0 }}
        />
        <span
          className="hub-mono truncate font-medium"
          style={{ color: 'var(--hub-ink)', fontSize: depth === 0 ? 12 : 12 }}
          title={node.name}
        >
          {node.name}
        </span>
        <span className="hub-mono text-[10.5px] flex-shrink-0" style={{ color: 'var(--hub-ink-3)' }}>
          {selCount}/{selectableFiles.length}
        </span>
        {/* 目录级排除切换（文件夹/Git 数据源）：全部已排除 → 点击全部取消；
            否则点击排除子树全部文件。stopPropagation 防触发折叠。 */}
        {excludedPaths !== undefined && exPaths.length > 0 && (
          <button
            type="button"
            className="hub-icon-btn sm flex-shrink-0"
            style={{ height: 20, width: 20, color: allExcluded ? 'var(--hub-accent)' : undefined }}
            title={allExcluded
              ? t('pages.rag.excludeRemoveDir', '取消排除本目录全部文件')
              : t('pages.rag.excludeAddDir', '排除本目录全部文件（更新检查忽略）')}
            onClick={(e) => { e.stopPropagation(); onToggleGroupExcluded(node.files); }}
          >
            {allExcluded ? <Eye size={11} /> : <Ban size={11} />}
          </button>
        )}
        <span className="ml-auto flex-shrink-0" />
      </div>
      {!isCollapsed && (
        <>
          {/* 本目录直属文件在前、子目录在后（文件管理器惯例）：此前先渲染
              children 再渲染 rootFiles，直属文件被推到子目录内容之后，视觉上
              「文件比目录还靠前」且脱离父级缩进层级（用户实测截图）。 */}
          {node.rootFiles.map((file) => {
            const exists = existingPaths.has(file.path);
            const fMatchPath = file.matchPath || file.path;
            const fExcluded = !!excludedPaths && !!fMatchPath && excludedPaths.has(fMatchPath);
            // 已排除文件强制未选中且不可选中（勾选与排除互斥：排除 = 不导入）。
            const checked = selectedPaths.has(file.path) && !fExcluded;
            return (
              <div
                key={file.path}
                className="group/file relative flex items-center gap-2 select-none cursor-pointer transition-colors"
                style={{
                  // 对齐分组头 folder 图标列（10 + checkbox13 + gap6 + chevron17
                  // + gap6 = 52），文件图标落在 folder 列之下。
                  paddingLeft: 52 + depth * 14,
                  paddingRight: 10,
                  paddingTop: 5,
                  paddingBottom: 5,
                  background: checked ? 'var(--hub-surface-hover)' : undefined,
                  opacity: fExcluded ? 0.55 : undefined,
                  cursor: fExcluded ? 'not-allowed' : undefined,
                }}
                onClick={() => { if (!fExcluded) onToggleFile(file.path); }}
                role="option"
                aria-selected={checked}
              >
                {checked && (
                  <span
                    className="absolute left-0 top-0 bottom-0"
                    style={{ width: 2.5, background: 'var(--hub-ink)', borderRadius: '0 2px 2px 0', left: 10 + depth * 14 }}
                  />
                )}
                {checked ? (
                  <CheckCircle2 size={13} style={{ color: 'var(--hub-ink)', flexShrink: 0 }} />
                ) : (
                  <FileText size={13} style={{ color: 'var(--hub-ink-3)', flexShrink: 0 }} className="opacity-60" />
                )}
                <span
                  className="truncate text-[12.5px]"
                  style={{ color: checked ? 'var(--hub-ink)' : 'var(--hub-ink-2)' }}
                  title={file.path}
                >
                  {file.name}
                </span>
                {exists && (
                  <span className="text-[11px] flex-shrink-0" style={{ color: 'var(--hub-err)' }}>
                    {t('pages.rag.pathExists')}
                  </span>
                )}
                {fExcluded && (
                  <span
                    className="text-[11px] flex-shrink-0 inline-flex items-center gap-0.5"
                    style={{ color: 'var(--hub-ink-3)' }}
                    title={t('pages.rag.excludedBadgeTip', '已排除：更新检查将忽略该文件')}
                  >
                    <Ban size={10} />
                    {t('pages.rag.excludedBadge', '已排除')}
                  </span>
                )}
                <span className="hub-mono text-[11px] ml-auto flex-shrink-0" style={{ color: 'var(--hub-ink-3)' }}>
                  {file.size > 0 ? formatSize(file.size) : ''}
                </span>
                {/* 排除开关（文件夹/Git 数据源）：点行内按钮不触发行勾选。 */}
                {excludedPaths !== undefined && fMatchPath && (
                  <button
                    type="button"
                    className="hub-icon-btn sm flex-shrink-0"
                    style={{ height: 20, width: 20 }}
                    title={fExcluded
                      ? t('pages.rag.excludeRemove', '取消排除（恢复参与更新检查）')
                      : t('pages.rag.excludeAdd', '排除该文件（更新检查忽略）')}
                    onClick={(e) => { e.stopPropagation(); onToggleExcluded(fMatchPath); }}
                  >
                    {fExcluded ? <Eye size={11} /> : <Ban size={11} />}
                  </button>
                )}
              </div>
            );
          })}
          {/* 子目录在本目录直属文件之后渲染（文件管理器惯例，见上）。 */}
          {node.children.map((c) => (
            <ScanDirNode
              key={c.key}
              node={c as never}
              depth={depth + 1}
              collapsed={collapsed}
              onToggle={onToggle}
              selectedPaths={selectedPaths}
              onToggleFile={onToggleFile}
              onToggleGroup={onToggleGroup}
              onClearGroup={onClearGroup}
              existingPaths={existingPaths}
              excludedPaths={excludedPaths}
              onToggleExcluded={onToggleExcluded}
              onToggleGroupExcluded={onToggleGroupExcluded}
              formatSize={formatSize}
              t={t}
            />
          ))}
        </>
      )}
      {isCollapsed && (
        <div className="text-[10.5px]" style={{ paddingLeft: 34 + depth * 14, paddingBottom: 4, color: 'var(--hub-ink-3)' }}>
          {t('pages.rag.scanCollapsedHint', '{{count}} 个文件（已选 {{sel}}）', { count: selectableFiles.length, sel: selCount })}
        </div>
      )}
    </div>
  );
};

/** Search settings dialog with linked vector/keyword weight sliders + max
 *  results. The two weights are linked: their sum cannot exceed 1.0. */
const SearchSettingsDialog: React.FC<{
  initial: RagSettings;
  maxContext: number;
  recommendedChunkSize?: number;
  recommendedChunkOverlap?: number;
  onClose: () => void;
  onSave: (s: RagSettings) => void;
}> = ({ initial, maxContext, recommendedChunkSize, recommendedChunkOverlap, onClose, onSave }) => {
  const { t } = useTranslation();
  const [vectorWeight, setVectorWeight] = useState(initial.vectorWeight);
  const [keywordWeight, setKeywordWeight] = useState(initial.keywordWeight);
  const [maxResults, setMaxResults] = useState(initial.maxResults);
  const [scoreThreshold, setScoreThreshold] = useState(initial.scoreThreshold);
  // chunk_size / chunk_overlap: `0` = "auto" (use the loaded model's
  // deploy.json-recommended values; the backend caps by max_context). A positive
  // value is an explicit override. `resolvedSize`/`resolvedOverlap` are the
  // defaults the backend applies when auto is on (deploy.json `chunkSize`/
  // `chunkOverlap`, else 1024/100, capped by max_context): shown in the
  // disabled sliders so the user sees what Auto does, and used to seed the
  // sliders when switching to manual.
  const resolvedSize = Math.max(1, Math.min(maxContext, recommendedChunkSize ?? 1024));
  const resolvedOverlap = recommendedChunkOverlap ?? 100;
  const [chunkSize, setChunkSize] = useState(initial.chunkSize === 0 ? resolvedSize : initial.chunkSize);
  const [chunkOverlap, setChunkOverlap] = useState(initial.chunkOverlap === 0 ? resolvedOverlap : initial.chunkOverlap);
  const [chunkAuto, setChunkAuto] = useState(initial.chunkSize === 0);
  // 分块策略（策略模式）：auto = 本地静态语义分派（当前唯一注册策略）。
  const [chunkStrategy, setChunkStrategy] = useState(initial.chunkStrategy || 'auto');
  // Auto doc update (timed batch re-index): on/off + interval (minutes).
  // Backend clamps the interval to [60s, 86400s]; the slider works in minutes
  // ([1, 1440]) for readability and converts on save. `?? fallbacks` cover a
  // settings fetch that hasn't landed yet (backend defaults: on / 5 min).
  const [autoUpdateEnabled, setAutoUpdateEnabled] = useState(initial.autoUpdateEnabled ?? true);
  const [autoUpdateIntervalMin, setAutoUpdateIntervalMin] = useState(
    Math.max(1, Math.round((initial.autoUpdateIntervalSecs ?? 300) / 60)),
  );
  // Doc-detail page size (KiB): how much content the View dialog loads per
  // page. Backend clamps to [10, 65536].
  const [docLoadChunkKb, setDocLoadChunkKb] = useState(initial.docLoadChunkKb || 200);
  // Doc history retention count: how many historical versions to keep per doc.
  // Changing it does NOT delete existing history — pruning happens lazily on
  // each doc's next update (backend clamps to [1, 100]).
  const [historyRetention, setHistoryRetention] = useState(initial.historyRetention || 3);
  const sum = vectorWeight + keywordWeight;

  const handleVectorChange = (v: number) => {
    setVectorWeight(v);
    setKeywordWeight(Math.max(0, Math.min(1, 1 - v)));
  };
  const handleKeywordChange = (v: number) => {
    setKeywordWeight(v);
    setVectorWeight(Math.max(0, Math.min(1, 1 - v)));
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-md w-full mx-4 border border-gray-100 dark:border-gray-700 max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
          <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">{t('pages.rag.searchDialogTitle')}</h2>
          <button onClick={onClose} className="hub-icon-btn sm">
            <X size={16} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          <p className="text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
            {t('pages.rag.searchHint')}
          </p>
          <WeightSlider label={t('pages.rag.vectorWeight')} value={vectorWeight} onChange={handleVectorChange} />
          <WeightSlider label={t('pages.rag.keywordWeight')} value={keywordWeight} onChange={handleKeywordChange} />
          <div className="text-[12px] hub-mono" style={{ color: 'var(--hub-ink-3)' }}>
            {t('pages.rag.weightSumHint', { sum: sum.toFixed(2) })}
          </div>
          <div>
            <NumericSlider
              label={t('pages.rag.maxResults')}
              value={maxResults}
              min={1}
              max={100}
              onChange={setMaxResults}
            />
            <p className="mt-1 text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
              {t('pages.rag.maxResultsHint')}
            </p>
          </div>
          <div>
            <WeightSlider label={t('pages.rag.scoreThreshold')} value={scoreThreshold} onChange={setScoreThreshold} />
            <p className="mt-1 text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
              {t('pages.rag.scoreThresholdHint')}
            </p>
          </div>
          <div className="border-t border-[var(--hub-line-2)] pt-4 space-y-4">
            <p className="text-[12px] font-medium" style={{ color: 'var(--hub-ink-2)' }}>
              {t('pages.rag.chunkingSection')}
            </p>
            {/* 分块策略（策略模式）：当前仅本地静态（auto）；后续模型分块等
                新策略注册后在此下拉扩展。 */}
            <div>
              <p className="text-[13px] mb-1" style={{ color: 'var(--hub-ink)' }}>
                {t('pages.rag.chunkStrategy')}
              </p>
              <Select
                value={chunkStrategy}
                onChange={(v) => setChunkStrategy(v || 'auto')}
                options={[{ value: 'auto', label: t('pages.rag.chunkStrategyAuto') }]}
                aria-label={t('pages.rag.chunkStrategy')}
              />
              <p className="mt-1 text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
                {t('pages.rag.chunkStrategyHint')}
              </p>
            </div>
            <label className="flex items-center gap-2 text-[13px] cursor-pointer" style={{ color: 'var(--hub-ink)' }}>
              <input
                type="checkbox"
                checked={chunkAuto}
                onChange={(e) => {
                  const auto = e.target.checked;
                  setChunkAuto(auto);
                  if (!auto) {
                    // Switching to manual: seed the sliders from the model's
                    // recommended values (clamped to maxContext; overlap capped at
                    // size-1) so the user starts from a sensible base.
                    const size = Math.max(1, Math.min(maxContext, resolvedSize));
                    setChunkSize(size);
                    setChunkOverlap(Math.max(0, Math.min(size - 1, resolvedOverlap)));
                  }
                }}
              />
              {t('pages.rag.chunkAuto')}
            </label>
            <p className="text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
              {chunkAuto ? t('pages.rag.chunkAutoHint') : t('pages.rag.chunkManualHint')}
            </p>
            <div>
              <NumericSlider
                label={t('pages.rag.chunkSize')}
                value={chunkAuto ? resolvedSize : chunkSize}
                min={1}
                max={maxContext}
                unit={t('pages.rag.unitChars')}
                disabled={chunkAuto}
                onChange={(v) => {
                  setChunkSize(v);
                  // Pull overlap back only if it now exceeds the (smaller) chunk size.
                  setChunkOverlap((prev) => (prev > v - 1 ? Math.max(0, v - 1) : prev));
                }}
              />
              <p className="mt-1 text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
                {t('pages.rag.chunkSizeHint', { max: maxContext })}
              </p>
            </div>
            <div>
              <NumericSlider
                label={t('pages.rag.chunkOverlap')}
                value={chunkAuto ? resolvedOverlap : chunkOverlap}
                min={0}
                max={Math.max(0, (chunkAuto ? resolvedSize : chunkSize) - 1)}
                unit={t('pages.rag.unitChars')}
                disabled={chunkAuto}
                onChange={setChunkOverlap}
              />
              <p className="mt-1 text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
                {t('pages.rag.chunkOverlapHint')}
              </p>
            </div>
          </div>
          {/* ── Document update / loading settings ── */}
          <div className="border-t border-[var(--hub-line-2)] pt-4 space-y-4">
            <p className="text-[12px] font-medium" style={{ color: 'var(--hub-ink-2)' }}>
              {t('pages.rag.docUpdateSection')}
            </p>
            {/* Auto doc update toggle */}
            <div>
              <label className="flex items-center gap-2 text-[13px] cursor-pointer" style={{ color: 'var(--hub-ink)' }}>
                <input
                  type="checkbox"
                  checked={autoUpdateEnabled}
                  onChange={(e) => setAutoUpdateEnabled(e.target.checked)}
                  style={{ accentColor: 'var(--hub-accent)' }}
                />
                {t('pages.rag.autoUpdateEnabled')}
              </label>
              <p className="mt-1 text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
                {t('pages.rag.autoUpdateHint')}
              </p>
            </div>
            {/* Interval (minutes) — only meaningful while enabled */}
            <div style={autoUpdateEnabled ? {} : { opacity: 0.5, pointerEvents: 'none' }}>
              <NumericSlider
                label={t('pages.rag.autoUpdateInterval')}
                value={autoUpdateIntervalMin}
                min={1}
                max={1440}
                step={1}
                unit={t('pages.rag.unitMinutes')}
                onChange={setAutoUpdateIntervalMin}
              />
              <p className="mt-1 text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
                {t('pages.rag.autoUpdateIntervalHint')}
              </p>
            </div>
            {/* Doc-detail page size */}
            <div>
              <NumericSlider
                label={t('pages.rag.docLoadChunkKb')}
                value={docLoadChunkKb}
                min={10}
                max={65_536}
                step={10}
                unit="KB"
                onChange={(v) => setDocLoadChunkKb(Math.max(10, Math.min(65_536, v)))}
              />
              <p className="mt-1 text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
                {t('pages.rag.docLoadChunkKbHint')}
              </p>
            </div>
            {/* Doc history retention count + lazy-effect tips */}
            <div>
              <NumericSlider
                label={t('pages.rag.historyRetention', '文档历史留存数量')}
                value={historyRetention}
                min={1}
                max={100}
                step={1}
                onChange={(v) => setHistoryRetention(Math.max(1, Math.min(100, v)))}
              />
              <p className="mt-1 text-[12px] flex items-start gap-1" style={{ color: 'var(--hub-ink-3)' }}>
                <Info size={12} className="flex-shrink-0 mt-0.5" />
                <span>{t('pages.rag.historyRetentionHint', '修改留存数量不会实时生效，也不会立即删除已有历史；将在文档下次更新时按新数量统一清理。')}</span>
              </p>
            </div>
          </div>
        </div>
        <div className="flex items-center justify-end gap-2 p-5 border-t border-[var(--hub-line-2)]">
          <button onClick={onClose} className="hub-btn">
            {t('pages.rag.cancel')}
          </button>
          <button
            onClick={() =>
              onSave({
                vectorWeight,
                keywordWeight,
                maxResults,
                scoreThreshold,
                // Auto: send 0 so the backend resolves per loaded model.
                chunkSize: chunkAuto ? 0 : chunkSize,
                chunkOverlap: chunkAuto ? 0 : chunkOverlap,
                chunkStrategy,
                autoUpdateEnabled,
                autoUpdateIntervalSecs: autoUpdateIntervalMin * 60,
                docLoadChunkKb,
                historyRetention,
                sourceSyncAddEnabled: initial.sourceSyncAddEnabled,
                sourceSyncRemoveEnabled: initial.sourceSyncRemoveEnabled,
              })
            }
            className="hub-btn primary"
          >
            {t('pages.rag.save')}
          </button>
        </div>
      </div>
    </div>
  );
};

const WeightSlider: React.FC<{ label: string; value: number; onChange: (v: number) => void }> = ({
  label,
  value,
  onChange,
}) => {
  // 编辑期草稿：受控 toFixed 回写会吞掉正在键入的小数点（"0." → "0.00"）。
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div>
      <div className="flex items-center justify-between mb-1 gap-2">
        <label className="text-[13px] font-medium" style={{ color: 'var(--hub-ink)' }}>
          {label}
        </label>
        {/* Editable value - a slider alone is hard to set precisely. The field
         * clamps to [0,1] and keeps two decimals, matching the slider step. */}
        <input
          type="number"
          min={0}
          max={1}
          step={0.01}
          value={draft ?? value.toFixed(2)}
          onChange={(e) => {
            setDraft(e.target.value);
            const v = parseFloat(e.target.value);
            if (!Number.isNaN(v)) onChange(Math.max(0, Math.min(1, v)));
          }}
          onBlur={() => setDraft(null)}
          className="hub-mono text-[12px] text-right"
          style={{ width: 56, background: 'var(--hub-bg-2)', color: 'var(--hub-ink)' }}
        />
      </div>
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="w-full"
        style={{ accentColor: 'var(--hub-accent)' }}
      />
    </div>
  );
};

/** Generic integer range slider (label + editable value + native range). Used
 *  for chunk_size / chunk_overlap / max_results. `unit` is shown next to the
 *  range bounds (e.g. "字" for chunk params). */
const NumericSlider: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  disabled?: boolean;
  onChange: (v: number) => void;
}> = ({ label, value, min, max, step = 1, unit, disabled = false, onChange }) => {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  const unitSuffix = unit ? ` ${unit}` : '';
  const disabledStyle = disabled ? { opacity: 0.5, cursor: 'not-allowed' } : {};
  return (
    <div style={disabledStyle}>
      <div className="flex items-center justify-between mb-1 gap-2">
        <label className="text-[13px] font-medium" style={{ color: 'var(--hub-ink)' }}>
          {label}
        </label>
        <span className="hub-mono text-[12px] flex items-center gap-1.5" style={{ color: 'var(--hub-ink-3)' }}>
          {/* Editable value - clamp to [lo,hi] on blur/enter so the slider and
           * value stay consistent; NaN (mid-typing) is ignored. */}
          <input
            type="number"
            min={lo}
            max={hi}
            step={step}
            value={value}
            disabled={disabled}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10);
              if (Number.isNaN(v)) return;
              onChange(Math.max(lo, Math.min(hi, v)));
            }}
            className="hub-mono text-[12px] text-right"
            style={{ width: 56, background: 'var(--hub-bg-2)', color: 'var(--hub-ink)' }}
          />
          <span style={{ fontSize: 10 }}>
            ({lo}–{hi}{unitSuffix})
          </span>
        </span>
      </div>
      <input
        type="range"
        min={lo}
        max={hi}
        step={step}
        value={Math.max(lo, Math.min(value, hi))}
        disabled={disabled}
        onChange={(e) => {
          const v = parseInt(e.target.value, 10);
          /* v8 ignore next 1 — range 输入的 value 恒为数值字符串 */
          if (Number.isNaN(v)) return;
          onChange(v);
        }}
        className="w-full"
        style={{ accentColor: 'var(--hub-accent)' }}
      />
    </div>
  );
};

/** Dialog showing the MCP tools RAG exposes (rag_search / rag_get /
 *  rag_tag_search) - name, description, and input schema. Read-only. */
/** Exported for tests. `enabled` mirrors the page switch: only a KNOWN-off
 *  flag (`false`) shows the "not exposed to MCP clients" hint — `null`
 *  (status not loaded yet) must not claim off. The catalog is always
 *  viewable: `rag_tools` returns it regardless of the enable flag. */
export const ToolsDialog: React.FC<{ onClose: () => void; enabled?: boolean | null }> = ({
  onClose,
  enabled,
}) => {
  const { t } = useTranslation();
  const [tools, setTools] = useState<Record<string, unknown>[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    getRagTools()
      .then((ts) => {
        if (alive) setTools(ts);
      })
      .catch((e) => {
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
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={t('pages.rag.viewTools')}>
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-2xl w-full mx-4 border border-gray-100 dark:border-gray-700 max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
          <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">{t('pages.rag.viewTools')}</h2>
          <button onClick={onClose} className="hub-icon-btn sm">
            <X size={16} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {enabled === false && (
            <p
              className="text-[12px] font-medium"
              style={{ color: 'var(--hub-warn, #d97706)' }}
            >
              {t('pages.rag.toolsDisabledHint')}
            </p>
          )}
          {loading ? (
            <div className="flex items-center gap-2 text-[13px]" style={{ color: 'var(--hub-ink-3)' }}>
              <Loader2 size={14} className="animate-spin" /> {t('pages.rag.opening')}
            </div>
          ) : error ? (
            <div className="text-[13px]" style={{ color: 'var(--hub-err)' }}>
              {error}
            </div>
          ) : tools.length === 0 ? (
            <div className="text-[13px]" style={{ color: 'var(--hub-ink-3)' }}>
              {t('pages.rag.toolsEmpty')}
            </div>
          ) : (
            tools.map((tool, idx) => {
              const name = String(tool.name ?? '');
              const desc = String(tool.description ?? '');
              const schema = tool.inputSchema as Record<string, unknown> | undefined;
              const props = (schema?.properties ?? {}) as Record<string, Record<string, unknown>>;
              const required = (schema?.required ?? []) as string[];
              return (
                <div key={`${name}-${idx}`} className="hub-card" style={{ padding: '12px 14px', background: 'var(--hub-surface)' }}>
                  <div className="flex items-center gap-2 mb-1.5">
                    <Sparkles size={14} style={{ color: 'var(--hub-accent)' }} />
                    <span className="hub-mono text-[13px] font-medium" style={{ color: 'var(--hub-ink)' }}>
                      {name}
                    </span>
                  </div>
                  <p className="text-[12.5px] mb-2" style={{ color: 'var(--hub-ink-2)' }}>
                    {desc}
                  </p>
                  {Object.keys(props).length > 0 && (
                    <div className="space-y-1">
                      {Object.entries(props).map(([k, v]) => (
                        <div key={k} className="flex items-center gap-2 text-[11.5px]">
                          <span className="hub-mono" style={{ color: 'var(--hub-ink)' }}>
                            {k}
                            {required.includes(k) && <span style={{ color: 'var(--hub-err)' }}>*</span>}
                          </span>
                          <span style={{ color: 'var(--hub-ink-3)' }}>
                            ({String(v.type ?? 'any')}) {String(v.description ?? '')}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
        <div className="flex items-center justify-end gap-2 p-5 border-t border-[var(--hub-line-2)]">
          <button onClick={onClose} className="hub-btn">
            {t('pages.rag.close')}
          </button>
        </div>
      </div>
    </div>
  );
};

/** Position for a portal-rendered (fixed) dropdown anchored to an element. */
interface AnchoredPos {
  /** viewport top for the dropdown's top edge (bottom placement). */
  top?: number;
  /** CSS `bottom` value for the dropdown's bottom edge (top placement). */
  bottom?: number;
  left: number;
  width: number;
  placement: 'bottom' | 'top';
}

/**
 * Fixed positioning for dropdowns rendered via createPortal to document.body.
 * Dialog bodies use overflow-y-auto, which clips absolutely-positioned
 * children (the original "tag dropdown hidden in the import dialog" bug);
 * portalling to body + fixed coords escapes any scroll container. Recomputes
 * on open, scroll (any ancestor, including the dialog body), and resize.
 * Flips above the anchor (anchored by its bottom edge, so short lists hug
 * the input) when there isn't room below.
 */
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
      /* v8 ignore next 1 — open 时锚点元素必已挂载 */
      if (!el) return;
      const r = el.getBoundingClientRect();
      const vh = window.innerHeight;
      const below = vh - r.bottom;
      // Flip above only when the space below is clearly too short AND there
      // is more room above.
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
    // capture: catch scrolls of any ancestor (dialog body) on the way down.
    document.addEventListener('scroll', measure, true);
    window.addEventListener('resize', measure);
    return () => {
      document.removeEventListener('scroll', measure, true);
      window.removeEventListener('resize', measure);
    };
  }, [open, maxHeight, gap, anchorRef]);

  return pos;
};

/** Reusable tag editor: chips with remove + a searchable, paginated dropdown
 *  that queries the backend (so picking from a large tag library never shows
 *  the wrong tag). Typing searches the backend (debounced); scrolling to the
 *  bottom loads the next page. A brand-new tag can still be typed + Enter'd
 *  even if it isn't in the library yet. */
const TagEditor: React.FC<{ tags: string[]; onChange: (tags: string[]) => void }> = ({
  tags,
  onChange,
}) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<RagTagStat[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Portal-rendered dropdown lives at document.body, so the outside-click
  // check must include it (contains() only sees the DOM subtree).
  const menuRef = useRef<HTMLDivElement>(null);
  const reqId = useRef(0);
  const PAGE_SIZE = 50;
  // max dropdown height: 220px list + ~34px "add new" row ≈ 254. Anchor to the
  // WRAPPER (chips row + input, i.e. the full tag editor row) so the dropdown
  // spans the tag bar's full width instead of just the trailing input box.
  const pos = useAnchoredPos(wrapRef, open, 254);

  // Debounced backend search. Resets the list whenever the query changes.
  useEffect(() => {
    if (!open) return;
    const id = ++reqId.current;
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const res = await ragTagSearchPaged(query.trim(), 0, PAGE_SIZE);
        if (id !== reqId.current) return; // a newer request superseded us
        setItems(res.items);
        setTotal(res.total);
        setPage(0);
      } catch {
        if (id === reqId.current) {
          setItems([]);
          setTotal(0);
          setPage(0);
        }
      } finally {
        if (id === reqId.current) setLoading(false);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [open, query]);

  // Close on outside click.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      const inside = (wrapRef.current && wrapRef.current.contains(t)) || (menuRef.current && menuRef.current.contains(t));
      if (!inside) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const hasMore = items.length < total;

  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMore) return;
    const id = ++reqId.current;
    setLoadingMore(true);
    const next = page + 1;
    try {
      const res = await ragTagSearchPaged(query.trim(), next, PAGE_SIZE);
      if (id !== reqId.current) return;
      setItems((prev) => {
        const seen = new Set(prev.map((p) => p.tag));
        const merged = [...prev];
        for (const it of res.items) if (!seen.has(it.tag)) merged.push(it);
        return merged;
      });
      setTotal(res.total);
      setPage(next);
    } catch {
      // ignore — user can scroll again to retry
    } finally {
      if (id === reqId.current) setLoadingMore(false);
    }
  }, [loadingMore, hasMore, page, query]);

  const onListScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 24) loadMore();
  };

  // Case-insensitive check: a tag already attached (any spelling) is filtered
  // out of the dropdown and can't be re-added.
  const hasTagCI = (v: string) => tags.some((x) => x.toLowerCase() === v.toLowerCase());

  const add = (tag: string) => {
    const v = tag.trim();
    /* v8 ignore next 1 — 所有调用点（下拉项/新增行/commitDraft）均已过滤空值与重复 */
    if (!v || hasTagCI(v)) return;
    onChange([...tags, v]);
    setQuery('');
  };

  const remove = (tag: string) => onChange(tags.filter((x) => x !== tag));

  const commitDraft = () => {
    const parts = query
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && !hasTagCI(s));
    if (parts.length > 0) onChange([...tags, ...parts]);
    setQuery('');
  };

  // Exact-match (case-insensitive) against the LIBRARY items for the "add new
  // tag" row; the list itself additionally hides tags already attached.
  const exactInList = items.some((it) => it.tag.toLowerCase() === query.trim().toLowerCase());
  // Dropdown list: hide tags already on this doc (they're shown as chips above).
  const selectableItems = items.filter((it) => !hasTagCI(it.tag));

  return (
    <div className="flex items-center gap-1.5 flex-wrap" ref={wrapRef} style={{ minHeight: 30 }}>
      {tags.map((tag) => (
        <span
          key={tag}
          className="hub-tag flex items-center gap-1"
          style={{ fontSize: 11, padding: '2px 6px' }}
        >
          {tag}
          <button
            type="button"
            onClick={() => remove(tag)}
            className="inline-flex"
            style={{ lineHeight: 1 }}
            title={t('pages.rag.removeFile')}
          >
            <X size={11} />
          </button>
        </span>
      ))}
      <div className="relative flex-1" style={{ minWidth: 120 }}>
        <input
          type="text"
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',') {
              e.preventDefault();
              commitDraft();
            } else if (e.key === 'Backspace' && query === '' && tags.length > 0) {
              remove(tags[tags.length - 1]);
            }
          }}
          onBlur={() => {
            // Defer so a click on a dropdown item registers first.
            setTimeout(() => setOpen(false), 150);
            commitDraft();
          }}
          placeholder={t('pages.rag.tagPlaceholder')}
          className="w-full bg-transparent outline-none text-[12.5px]"
          style={{ color: 'var(--hub-ink)' }}
        />
        {open && pos && createPortal(
          <div
            ref={menuRef}
            className="fixed z-[60] rounded-lg shadow-2xl border overflow-hidden"
            style={{
              top: pos.top,
              bottom: pos.bottom,
              left: pos.left,
              width: pos.width,
              background: 'var(--hub-surface)',
              borderColor: 'var(--hub-line-2)',
              maxHeight: pos.placement === 'top' ? 254 : undefined,
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <div
              ref={listRef}
              onScroll={onListScroll}
              className="overflow-y-auto"
              style={{ maxHeight: 220, overscrollBehavior: 'contain' }}
            >
              {loading ? (
                <div className="flex items-center justify-center gap-1.5 text-[12px]" style={{ color: 'var(--hub-ink-3)', padding: '12px 0' }}>
                  <Loader2 size={12} className="animate-spin" />
                  {t('pages.rag.tagSearchLoading', '搜索中…')}
                </div>
              ) : selectableItems.length === 0 ? (
                <div className="text-[12px] text-center" style={{ color: 'var(--hub-ink-3)', padding: '12px 0' }}>
                  {query.trim()
                    ? t('pages.rag.tagSearchEmpty', '无匹配标签')
                    : t('pages.rag.tagSearchEmptyAll', '暂无标签')}
                </div>
              ) : (
                selectableItems.map((it) => {
                  const checked = tags.includes(it.tag);
                  return (
                    /* v8 ignore next 12 — selectableItems 已过滤已附加标签，
                       checked 恒为 false（勾选态分支不可达） */
                    <button
                      key={it.tag}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => (checked ? remove(it.tag) : add(it.tag))}
                      className="flex items-center gap-2 w-full text-left"
                      style={{ padding: '6px 10px', background: checked ? 'var(--hub-surface)' : 'transparent', border: 'none', cursor: 'pointer' }}
                    >
                      <span
                        style={{
                          width: 14, height: 14, borderRadius: 3, flexShrink: 0,
                          border: '1px solid var(--hub-line)',
                          background: checked ? 'var(--hub-accent)' : 'transparent',
                          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                        }}
                      >
                        {checked && <Check size={10} style={{ color: '#fff' }} />}
                      </span>
                      <span className="truncate text-[12.5px] flex-1" style={{ color: 'var(--hub-ink)' }}>{it.tag}</span>
                      <span className="text-[10.5px] hub-mono" style={{ color: 'var(--hub-ink-3)' }}>{it.fileCount}</span>
                    </button>
                  );
                })
              )}
              {!loading && hasMore && (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={loadMore}
                  className="flex items-center justify-center gap-1.5 w-full text-[11.5px]"
                  style={{ padding: '8px 0', color: 'var(--hub-ink-3)', border: 'none', cursor: 'pointer', borderTop: '1px solid var(--hub-line)' }}
                >
                  {loadingMore ? <Loader2 size={11} className="animate-spin" /> : <ChevronDown size={11} />}
                  {loadingMore ? t('pages.rag.tagSearchLoadingMore', '加载中…') : t('pages.rag.tagSearchLoadMore', '加载更多')}
                </button>
              )}
            </div>
            {/* Offer the typed string as a brand-new tag (not in library yet). */}
            {query.trim() && !exactInList && !hasTagCI(query.trim()) && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => add(query.trim())}
                className="flex items-center gap-2 w-full text-left"
                style={{ padding: '7px 10px', borderTop: '1px solid var(--hub-line)', color: 'var(--hub-accent)', border: 'none', cursor: 'pointer', background: 'transparent' }}
              >
                <Plus size={12} />
                <span className="text-[12.5px]">{t('pages.rag.tagAddNew', '添加 "{{tag}}"', { tag: query.trim() })}</span>
              </button>
            )}
          </div>,
          document.body
        )}
      </div>
    </div>
  );
};

/** Diff dialog: side-by-side (left = old, right = new) visualization of a
 *  unified diff. Deletions (red) align row-by-row against additions (green)
 *  within each hunk; context lines render on both sides. A change = any row
 *  with an add or del; prev/next buttons jump between changes. */
const DiffDialog: React.FC<{
  title: string;
  diffText: string;
  onClose: () => void;
}> = ({ title, diffText, onClose }) => {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [changeIdx, setChangeIdx] = useState(0);

  // Unified diff -> aligned side-by-side rows (pure parser, unit-tested in
  // utils/diffParse.test.ts).
  const rows = useMemo(() => parseUnifiedDiff(diffText), [diffText]);

  const changeRows = useMemo(() => rows.map((r, idx) => (r.isChange ? idx : -1)).filter((idx) => idx >= 0), [rows]);

  const jumpTo = (idx: number) => {
    /* v8 ignore next 1 — 导航按钮在无差异时已 disabled */
    if (changeRows.length === 0) return;
    const next = ((idx % changeRows.length) + changeRows.length) % changeRows.length;
    setChangeIdx(next);
    const el = scrollRef.current?.querySelector<HTMLElement>(`[data-change-row="${changeRows[next]}"]`);
    el?.scrollIntoView({ block: 'center' });
  };

  const sideStyle = (kind: DiffSideKind): React.CSSProperties => {
    switch (kind) {
      case 'del':
        return { color: 'var(--hub-err, #dc2626)', background: 'rgba(220, 38, 38, 0.08)' };
      case 'add':
        return { color: 'var(--hub-ok, #16a34a)', background: 'rgba(22, 163, 74, 0.08)' };
      case 'hunk':
        return { color: 'var(--hub-accent)', background: 'color-mix(in srgb, var(--hub-accent) 8%, transparent)' };
      default:
        return { color: 'var(--hub-ink-2)' };
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-6xl w-full mx-4 border border-gray-100 dark:border-gray-700 max-h-[85vh] flex flex-col">
        <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
          <div className="flex items-center gap-2 min-w-0">
            <GitCompare size={16} style={{ color: 'var(--hub-ink-2)' }} />
            <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100 truncate">
              {t('pages.rag.diffTitle', '差异对比')}
            </h2>
            <span className="hub-mono text-[12px] flex-shrink-0" style={{ color: 'var(--hub-accent)' }}>
              {title}
            </span>
          </div>
          <button onClick={onClose} className="hub-icon-btn sm">
            <X size={16} />
          </button>
        </div>
        {/* Change navigation toolbar: prev/next jump between changed rows */}
        <div className="flex items-center justify-between px-5 py-2 border-b border-[var(--hub-line-2)]">
          <div className="flex items-center gap-2">
            <button
              className="hub-btn sm inline-flex items-center gap-1"
              onClick={() => jumpTo(changeIdx - 1)}
              disabled={changeRows.length === 0}
              title={t('pages.rag.diffPrevChange', '上一处差异')}
            >
              <ChevronUp size={13} />
              <span>{t('pages.rag.diffPrevChange', '上一处')}</span>
            </button>
            <button
              className="hub-btn sm inline-flex items-center gap-1"
              onClick={() => jumpTo(changeIdx + 1)}
              disabled={changeRows.length === 0}
              title={t('pages.rag.diffNextChange', '下一处差异')}
            >
              <ChevronDown size={13} />
              <span>{t('pages.rag.diffNextChange', '下一处')}</span>
            </button>
          </div>
          <span className="hub-mono text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
            {changeRows.length === 0
              ? t('pages.rag.diffNoChanges', '无差异')
              : t('pages.rag.diffChangePos', '{{current}} / {{total}} 处差异', {
                  current: changeIdx + 1,
                  total: changeRows.length,
                })}
          </span>
        </div>
        {/* Side-by-side body: left = old, right = new. Column headers sticky. */}
        <div ref={scrollRef} className="flex-1 overflow-auto">
          <div className="grid sticky top-0 z-10" style={{ gridTemplateColumns: '1fr 1fr', background: 'var(--hub-surface)' }}>
            <div className="px-3 py-1.5 text-[12px] font-medium border-r border-[var(--hub-line-2)]" style={{ color: 'var(--hub-ink-2)' }}>
              {t('pages.rag.diffOldSide', '旧')}
            </div>
            <div className="px-3 py-1.5 text-[12px] font-medium" style={{ color: 'var(--hub-ink-2)' }}>
              {t('pages.rag.diffNewSide', '新')}
            </div>
          </div>
          <div className="grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
            {rows.map((row, idx) => (
              <React.Fragment key={idx}>
                <div
                  {...(row.isChange ? { 'data-change-row': idx } : {})}
                  className={`hub-mono text-[12px] leading-5 whitespace-pre-wrap break-all px-3 ${idx % 2 === 0 ? '' : ''}`}
                  style={{
                    ...sideStyle(row.left.kind),
                    borderRight: '1px solid var(--hub-line-2)',
                    outline: row.isChange ? '1px solid color-mix(in srgb, var(--hub-accent) 35%, transparent)' : undefined,
                    outlineOffset: -1,
                  }}
                >
                  {row.left.text || ' '}
                </div>
                <div
                  className="hub-mono text-[12px] leading-5 whitespace-pre-wrap break-all px-3"
                  style={{
                    ...sideStyle(row.right.kind),
                    outline: row.isChange ? '1px solid color-mix(in srgb, var(--hub-accent) 35%, transparent)' : undefined,
                    outlineOffset: -1,
                  }}
                >
                  {row.right.text || ' '}
                </div>
              </React.Fragment>
            ))}
          </div>
        </div>
        <div className="flex items-center justify-end gap-2 p-5 border-t border-[var(--hub-line-2)]">
          <button onClick={onClose} className="hub-btn primary">
            {t('common.ok', '确定')}
          </button>
        </div>
      </div>
    </div>
  );
};

/** History dialog: list a doc's historical versions (newest first) with
 *  multi-select batch delete + per-version "view detail" (opens ViewDialog in
 *  readonly mode). Snapshots are immutable — no tag editing / source opening. */
const HistoryDialog: React.FC<{
  doc: RagDocInfo;
  versions: RagDocHistoryVersion[];
  loading: boolean;
  selected: Set<number>;
  deleting: boolean;
  diffLoading: boolean;
  onToggle: (version: number) => void;
  onClose: () => void;
  onViewDetail: (v: RagDocHistoryVersion) => void;
  /** Reveal this version's archived files in the OS file manager. */
  onOpenLocation: (v: RagDocHistoryVersion) => void;
  onDelete: (versions: number[]) => void;
  /** Compare: 1 version = vs current doc; 2 versions = between the two. */
  onCompare: (versions: number[]) => void;
  /** B13/T14.3 设为主版本：当前入史 + 该历史上台（历史只增不改）。 */
  onRestore: (version: number) => void;
  restoring: boolean;
}> = ({ doc, versions, loading, selected, deleting, diffLoading, onToggle, onClose, onViewDetail, onOpenLocation, onDelete, onCompare, onRestore, restoring }) => {
  const { t } = useTranslation();
  const allSelected = versions.length > 0 && versions.every((v) => selected.has(v.version));
  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-2xl w-full mx-4 border border-gray-100 dark:border-gray-700 max-h-[80vh] flex flex-col">
        <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
          <div className="flex items-center gap-2 min-w-0">
            <History size={16} style={{ color: 'var(--hub-ink-2)' }} />
            <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100 truncate" title={doc.name}>
              {t('pages.rag.historyTitle', '历史版本')}
            </h2>
            <span className="text-[12px] truncate" style={{ color: 'var(--hub-ink-3)' }} title={doc.name}>
              {doc.name}
            </span>
          </div>
          <button onClick={onClose} className="hub-icon-btn sm">
            <X size={16} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5 space-y-2">
          {loading ? (
            <div className="flex items-center justify-center py-10">
              <Loader2 size={18} className="animate-spin" style={{ color: 'var(--hub-ink-3)' }} />
            </div>
          ) : versions.length === 0 ? (
            <p className="text-center text-[13px] py-10" style={{ color: 'var(--hub-ink-3)' }}>
              {t('pages.rag.historyEmpty', '暂无历史版本')}
            </p>
          ) : (
            <>
              {/* 全选行 */}
              <label className="flex items-center gap-2 text-[12px] cursor-pointer select-none" style={{ color: 'var(--hub-ink-2)' }}>
                <input
                  type="checkbox"
                  className="hub-checkbox"
                  checked={allSelected}
                  onChange={() => {
                    if (allSelected) versions.forEach((v) => selected.has(v.version) && onToggle(v.version));
                    else versions.forEach((v) => !selected.has(v.version) && onToggle(v.version));
                  }}
                />
                {t('pages.rag.historySelectAll', '全选')}
              </label>
              {versions.map((v) => (
                <div
                  key={v.version}
                  className="hub-card flex items-center gap-2"
                  style={{ padding: '8px 12px', background: 'var(--hub-surface)' }}
                >
                  <input
                    type="checkbox"
                    className="hub-checkbox"
                    checked={selected.has(v.version)}
                    onChange={() => onToggle(v.version)}
                  />
                  <span className="hub-mono text-[12px] flex-shrink-0" style={{ color: 'var(--hub-accent)' }}>
                    v{v.version}
                  </span>
                  <span className="text-[12px] truncate flex-1" style={{ color: 'var(--hub-ink)' }} title={v.name}>
                    {v.name}
                  </span>
                  <span className="hub-mono text-[12px] flex-shrink-0" style={{ color: 'var(--hub-ink-3)' }}>
                    {formatSize(v.size)}
                  </span>
                  <span className="hub-mono text-[12px] flex-shrink-0 hidden sm:inline" style={{ color: 'var(--hub-ink-3)' }}>
                    {v.savedAt}
                  </span>
                  <button
                    className="hub-icon-btn sm flex-shrink-0"
                    onClick={() => onViewDetail(v)}
                    title={t('pages.rag.historyView', '查看详情')}
                    disabled={deleting}
                  >
                    <Eye size={13} />
                  </button>
                  <button
                    className="hub-icon-btn sm flex-shrink-0"
                    onClick={() => onOpenLocation(v)}
                    title={t('pages.rag.historyOpenLocation', '打开文件位置')}
                    disabled={deleting}
                  >
                    <FolderOpen size={13} />
                  </button>
                  <button
                    className="hub-icon-btn sm flex-shrink-0"
                    onClick={() => onCompare([v.version])}
                    title={t('pages.rag.historyCompare', '与当前文档对比')}
                    disabled={deleting || diffLoading}
                  >
                    {diffLoading ? <Loader2 size={13} className="animate-spin" /> : <GitCompare size={13} />}
                  </button>
                  <button
                    className="hub-icon-btn sm flex-shrink-0"
                    onClick={() => onRestore(v.version)}
                    title={t('pages.rag.historySetCurrent', '设为主版本')}
                    disabled={deleting || restoring}
                    style={{ color: 'var(--hub-accent)' }}
                  >
                    {restoring ? <Loader2 size={13} className="animate-spin" /> : <CornerUpLeft size={13} />}
                  </button>
                  <button
                    className="hub-icon-btn sm flex-shrink-0"
                    onClick={() => onDelete([v.version])}
                    title={t('pages.rag.historyDelete', '删除历史')}
                    disabled={deleting}
                    style={{ color: 'var(--hub-err)' }}
                  >
                    {deleting ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
                  </button>
                </div>
              ))}
            </>
          )}
        </div>
        <div className="flex items-center justify-between p-5 border-t border-[var(--hub-line-2)]">
          <span className="text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
            {t('pages.rag.historySelected', '已选 {{count}} 项', { count: selected.size })}
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => onCompare(Array.from(selected))}
              className="hub-btn sm inline-flex items-center gap-1"
              disabled={diffLoading || selected.size !== 2}
              title={
                selected.size === 2
                  ? t('pages.rag.historyCompareSelected', '对比选中的两个版本')
                  : t('pages.rag.historyCompareSelectTwo', '请勾选两个版本进行对比')
              }
            >
              {diffLoading ? <Loader2 size={13} className="animate-spin" /> : <GitCompare size={13} />}
              <span>{t('pages.rag.historyCompareSelected', '对比选中版本')}</span>
            </button>
            <button onClick={onClose} className="hub-btn">
              {t('pages.rag.cancel')}
            </button>
            <button
              onClick={() => onDelete(Array.from(selected))}
              className="hub-btn"
              disabled={deleting || selected.size === 0}
              style={selected.size > 0 ? { color: 'var(--hub-err)', borderColor: 'var(--hub-err)' } : undefined}
            >
              {deleting ? <Loader2 size={13} className="animate-spin" /> : t('pages.rag.historyBatchDelete', '删除选中')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

/** View dialog: show doc content + editable tags. Tags are persisted in real
 *  time on each add/remove (no Save button) — `onSaveTags(next)` is called
 *  with the full new list on every change. */
const ViewDialog: React.FC<{
  doc: RagDoc;
  moreLoading: boolean;
  onLoadMore: () => void;
  onClose: () => void;
  /** Real-time tag saving. Omitted in history-readonly mode — the tags editor
   *  is hidden entirely (historical snapshots are immutable). */
  onSaveTags?: (tags: string[]) => Promise<void>;
  /** Open the doc's ORIGINAL source file with the OS default app. Only
   *  provided for extractable-source docs (PDF/Office/image); the button is
   *  hidden when absent or when the source is lost/unknown. */
  onOpenSourceFile?: () => void;
}> = ({ doc, moreLoading, onLoadMore, onClose, onSaveTags, onOpenSourceFile }) => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [tags, setTags] = useState<string[]>(doc.tags || []);
  const [busy, setBusy] = useState(false);
  // Render vs source view + zoom level. Zoom is gesture-driven (Ctrl/Cmd +
  // wheel, or trackpad pinch which the WebView synthesizes as ctrl+wheel) -
  // no buttons.
  const [mode, setMode] = useState<'render' | 'source'>('render');
  const [zoom, setZoom] = useState(1);
  const contentRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // Mirror zoom into a ref so the gesture handlers (bound once) read the
  // latest value without re-binding on every zoom change.
  const zoomRef = useRef(1);
  zoomRef.current = zoom;
  // Apply zoom via CSS `zoom` (NOT transform: scale). `zoom` affects layout -
  // the content reflows and the parent's overflow-y-auto scrolls naturally,
  // with no visual overflow / draggable artefact (transform: scale left the
  // scaled content overflowing the wrapper, which the WebView let the user
  // drag around). Set via setProperty because CSSProperties doesn't type the
  // (non-standard but Safari+Chromium-supported) `zoom` property.
  useEffect(() => {
    contentRef.current?.style.setProperty('zoom', String(zoom));
  }, [zoom]);
  // Gesture zoom: Ctrl/Cmd + wheel (Chromium WebView2 + Safari ctrl+wheel),
  // AND Mac trackpad pinch (WKWebView fires Safari's gesturestart/gesturechange
  // with e.scale = cumulative scale since gesturestart). preventDefault stops
  // browser page zoom; needs non-passive listeners.
  useEffect(() => {
    const el = scrollRef.current;
    /* v8 ignore next 1 — effect 在挂载后运行，滚动容器必已存在 */
    if (!el) return;
    const clamp = (n: number) => Math.min(3, Math.max(0.5, +n.toFixed(3)));
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setZoom(clamp(zoomRef.current - e.deltaY * 0.005));
    };
    let startZoom = 1;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      startZoom = zoomRef.current;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      const scale = (e as unknown as { scale?: number }).scale ?? 1;
      setZoom(clamp(startZoom * scale));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('gesturestart', onGestureStart as EventListener);
    el.addEventListener('gesturechange', onGestureChange as EventListener);
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('gesturestart', onGestureStart as EventListener);
      el.removeEventListener('gesturechange', onGestureChange as EventListener);
    };
  }, []);

  // Sync from the (re-fetched) doc prop after each save completes.
  useEffect(() => {
    setTags(doc.tags || []);
  }, [doc]);

  const handleChange = async (next: string[]) => {
    /* v8 ignore next 1 — 只读模式不渲染 TagEditor */
    if (!onSaveTags) return;
    const prev = tags;
    setTags(next); // optimistic
    setBusy(true);
    try {
      await onSaveTags(next);
    } catch (err) {
      // 保存失败回滚乐观更新并反馈（review round 10）。
      setTags(prev);
      showToast(err instanceof Error ? err.message : t('common.operationFailed', '操作失败'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-5xl w-full mx-4 border border-gray-100 dark:border-gray-700 max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
          <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100 truncate" title={doc.name}>
            {doc.name}
          </h2>
          <button onClick={onClose} className="hub-icon-btn sm">
            <X size={16} />
          </button>
        </div>
        <div ref={scrollRef} className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Tags editor (real-time) — hidden in history-readonly mode */}
          {onSaveTags && (
          <div>
            <div className="flex items-center gap-1.5 mb-1.5">
              <Tag size={13} style={{ color: 'var(--hub-ink-3)' }} />
              <label className="text-[13px] font-medium" style={{ color: 'var(--hub-ink)' }}>
                {t('pages.rag.tags')}
              </label>
              {busy && <Loader2 size={12} className="animate-spin" style={{ color: 'var(--hub-ink-3)' }} />}
            </div>
            <div className="hub-card" style={{ padding: '6px 10px', background: 'var(--hub-surface)' }}>
              <TagEditor tags={tags} onChange={handleChange} />
            </div>
          </div>
          )}
          {/* Content toolbar: render/source toggle + view-original-file
              button (extractable sources only). Zoom is gesture-only
              (Ctrl/Cmd + wheel or pinch) - show the level as a hint. */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setMode((m) => (m === 'render' ? 'source' : 'render'))}
                className="hub-btn sm inline-flex items-center gap-1"
                title={mode === 'render' ? t('pages.rag.viewSource') : t('pages.rag.viewRender')}
              >
                {mode === 'render' ? <Code size={13} /> : <Eye size={13} />}
                <span>{mode === 'render' ? t('pages.rag.viewSource') : t('pages.rag.viewRender')}</span>
              </button>
              {/* 查看源文件：二次解析类文档（PDF/Office/图片）默认展示的是
                  提取后的 Markdown/OCR 文本；此按钮用系统默认程序打开原始
                  文件。原始丢失/未知时隐藏。 */}
              {onOpenSourceFile && doc.originalPath && doc.lostOriginal !== true && (isExtractedSource(doc.name) || isExtractedSource(doc.originalPath)) && (
                <button
                  type="button"
                  onClick={onOpenSourceFile}
                  className="hub-btn sm inline-flex items-center gap-1"
                  title={t('pages.rag.openOriginalFile')}
                >
                  <FileText size={13} />
                  <span>{t('pages.rag.openOriginalFile')}</span>
                </button>
              )}
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.1).toFixed(2)))}
                className="hub-icon-btn sm"
                title={t('pages.rag.zoomOut')}
              >
                <Minus size={13} />
              </button>
              <span
                className="text-[11px] hub-mono"
                style={{ minWidth: 40, textAlign: 'center', color: 'var(--hub-ink-3)' }}
                title={t('pages.rag.zoomHint')}
              >
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(3, +(z + 0.1).toFixed(2)))}
                className="hub-icon-btn sm"
                title={t('pages.rag.zoomIn')}
              >
                <Plus size={13} />
              </button>
              {zoom !== 1 && (
                <button
                  type="button"
                  onClick={() => setZoom(1)}
                  className="hub-btn sm"
                  title={t('pages.rag.zoomReset')}
                >
                  {t('pages.rag.zoomReset')}
                </button>
              )}
            </div>
          </div>
          {/* Content - rendered by file type. Zoom is applied via CSS `zoom`
              on this div (layout-affecting, so no overflow/drag artefact).
              Background + padding + radius give the content a clear card edge
              so zoom looks intentional (not floating text on the dialog). */}
          <div
            ref={contentRef}
            style={{ background: 'var(--hub-bg)', padding: 12, borderRadius: 6 }}
          >
            <FileTypeRenderer
              content={doc.content}
              fileName={doc.name}
              fileType={doc.fileType}
              raw={mode === 'source'}
            />
          </div>
          {/* Paged-content footer: only when the doc was truncated (only part
              of it loaded). Shows how much is loaded out of the total and the
              "load more" button that fetches the next docLoadChunkKb slice.
              Each click APPENDS (see loadMoreView) until truncated=false. */}
          {doc.truncated && (
            <div
              className="flex items-center justify-between gap-2 rounded-lg border px-3"
              style={{ borderColor: 'var(--hub-line-2)', background: 'var(--hub-surface)', padding: '8px 12px' }}
            >
              <span className="text-[12px] hub-mono" style={{ color: 'var(--hub-ink-3)' }}>
                {t('pages.rag.viewLoadedHint', {
                  loaded: formatSize(utf8Bytes(doc.content)),
                  total: formatSize(doc.contentTotalBytes ?? 0),
                })}
              </span>
              <button
                type="button"
                onClick={onLoadMore}
                disabled={moreLoading}
                className="hub-btn sm inline-flex items-center gap-1"
                title={t('pages.rag.viewLoadMoreHint')}
              >
                {moreLoading ? <Loader2 size={13} className="animate-spin" /> : <ChevronDown size={13} />}
                {t('pages.rag.viewLoadMore')}
              </button>
            </div>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 p-5 border-t border-[var(--hub-line-2)]">
          <button onClick={onClose} className="hub-btn">
            {t('pages.rag.close')}
          </button>
        </div>
      </div>
    </div>
  );
};

/** Scrollable chunks list with scroll-to-bottom auto-load. Shows the loaded
 *  pages (5 chunks each); when the user scrolls to (near) the bottom and more
 *  pages remain, `onLoadMore` fires to fetch the next page. A manual "load
 *  more" button sits at the tail as a fallback for scroll-jitter edge cases. */
const ChunksScrollList: React.FC<{
  chunks: { chunkIndex: number; chunkText: string }[];
  total: number;
  loading: boolean;
  moreLoading: boolean;
  onLoadMore: () => void;
}> = ({ chunks, total, loading, moreLoading, onLoadMore }) => {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement>(null);
  const hasMore = chunks.length < total;

  // Scroll-to-bottom detection: fire when within 40px of the bottom (a small
  // threshold so it triggers reliably even with fractional scroll positions /
  // zoom). Guarded by `moreLoading` upstream (loadMoreChunks no-ops while a
  // fetch is in flight), so repeated scroll events don't stack requests.
  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el || loading || moreLoading || !hasMore) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    if (nearBottom) onLoadMore();
  }, [loading, moreLoading, hasMore, onLoadMore]);

  return (
    <div
      ref={scrollRef}
      onScroll={handleScroll}
      className="flex-1 overflow-y-auto p-5 space-y-3"
    >
      {loading ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 size={22} className="animate-spin" style={{ color: 'var(--hub-ink-3)' }} />
        </div>
      ) : chunks.length === 0 ? (
        <p className="text-[13px] text-center py-12" style={{ color: 'var(--hub-ink-3)' }}>
          {t('pages.rag.chunksEmpty')}
        </p>
      ) : (
        <>
          {chunks.map((c) => (
            <div
              key={c.chunkIndex}
              className="rounded-lg border p-3"
              style={{ borderColor: 'var(--hub-line-2)', background: 'var(--hub-bg-2)' }}
            >
              <div className="flex items-center justify-between mb-2">
                <span
                  className="hub-mono text-[11px] px-2 py-0.5 rounded"
                  style={{ background: 'var(--hub-line)', color: 'var(--hub-ink-2)' }}
                >
                  #{c.chunkIndex + 1}
                </span>
                <span className="hub-mono text-[11px]" style={{ color: 'var(--hub-ink-3)' }}>
                  {t('pages.rag.chunkTokens', { count: c.chunkText.length })}
                </span>
              </div>
              <pre
                className="text-[12px] whitespace-pre-wrap break-words"
                style={{ color: 'var(--hub-ink)', fontFamily: 'inherit', margin: 0 }}
              >
                {c.chunkText}
              </pre>
            </div>
          ))}
          {/* Tail: next-page spinner / manual load-more / all-loaded hint. */}
          {hasMore ? (
            <div className="flex items-center justify-center py-3">
              {moreLoading ? (
                <Loader2 size={16} className="animate-spin" style={{ color: 'var(--hub-ink-3)' }} />
              ) : (
                <button type="button" className="hub-btn sm" onClick={onLoadMore}>
                  <ChevronDown size={13} />
                  {t('pages.rag.chunksLoadMore', { count: Math.min(5, total - chunks.length) })}
                </button>
              )}
            </div>
          ) : (
            <div
              className="flex items-center justify-center gap-1.5 text-[11px] py-3"
              style={{ color: 'var(--hub-ink-3)' }}
            >
              <Check size={12} />
              {t('pages.rag.chunksAllLoaded')}
            </div>
          )}
        </>
      )}
    </div>
  );
};

/** Batch tags dialog: add or remove a comma-separated tag list for the
 *  currently selected documents. */
const BatchTagsDialog: React.FC<{
  mode: 'add' | 'remove';
  count: number;
  onClose: () => void;
  onConfirm: (tags: string[]) => Promise<void>;
}> = ({ mode, count, onClose, onConfirm }) => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [tags, setTags] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const handleConfirm = async () => {
    setBusy(true);
    try {
      await onConfirm(tags);
    } catch (err) {
      // 部分失败的批量标签写入必须反馈（review round 9）：吞错会让弹窗
      // 停留在打开态且用户不知道哪些文档已改/未改。
      /* v8 ignore next 1 — onConfirm(handleBatchTags) 内部已兜底，不会 reject */
      showToast(err instanceof Error ? err.message : t('common.operationFailed', '操作失败'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-md w-full mx-4 border border-gray-100 dark:border-gray-700">
        <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
          <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">
            {mode === 'add' ? t('pages.rag.batchAddTags') : t('pages.rag.batchRemoveTags')}
          </h2>
          <button onClick={onClose} className="hub-icon-btn sm">
            <X size={16} />
          </button>
        </div>
        <div className="p-5 space-y-3">
          <p className="text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
            {t('pages.rag.batchTagsHint')}
          </p>
          <div className="hub-mono text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
            {t('pages.rag.selectedCount', { count })}
          </div>
          <div className="hub-card" style={{ padding: '6px 10px', background: 'var(--hub-surface)' }}>
            <TagEditor tags={tags} onChange={setTags} />
          </div>
        </div>
        <div className="flex items-center justify-end gap-2 p-5 border-t border-[var(--hub-line-2)]">
          <button onClick={onClose} className="hub-btn">
            {t('pages.rag.cancel')}
          </button>
          <button onClick={handleConfirm} className="hub-btn primary" disabled={busy || tags.length === 0}>
            {busy ? <Loader2 size={13} className="animate-spin" /> : <Tag size={13} />}{' '}
            {mode === 'add' ? t('pages.rag.saveTags') : t('pages.rag.removeTags')}
          </button>
        </div>
      </div>
    </div>
  );
};

// ── 单条更新弹框（需求5：软链接/拷贝/老版本/丢失分支） ──
const UpdateDialog: React.FC<{
  doc: MockDocInfo;
  check: MockUpdateCheck | null;
  checking: boolean;
  actionPhase: 'idle' | 'reindexing' | 'done' | 'error';
  onRetryCheck: () => void;
  onFromOriginal: () => void;
  onManualUpload: () => Promise<void>;
  /** 「取消排除」：从注册表移除该文档 original_path 后重查（可选——无则不渲染按钮）。 */
  onReinclude?: () => void;
  onClose: () => void;
}> = ({ doc, check, checking, actionPhase, onRetryCheck, onFromOriginal, onManualUpload, onReinclude, onClose }) => {
  const { t } = useTranslation();
  const method = check?.method ?? (doc.method || 'copy');
  const reindexing = actionPhase === 'reindexing';
  const done = actionPhase === 'done';

  // 检查完成后的分支判定：
  //  - 原始丢失（hasOriginalPath && !originalExists，或 lostOriginal）→ 提示 + 强制手动上传
  //  - 原始存在有更新 → 「从原始文件更新」+「手动上传」次按钮
  //  - 原始存在无更新 → 「无更新」+「手动上传」次按钮
  //  - 无 original_path（老版本）→ 仅「手动上传」+ 兼容提示
  const lostOriginal = check ? check.lostOriginal : !!doc.lostOriginal;
  const originalLost = lostOriginal || (check?.hasOriginalPath && !check.originalExists);
  const noOriginalPath = check ? !check.hasOriginalPath : !doc.originalPath;

  return (
    <div className="fixed inset-0 bg-black/50 z-[60] flex items-center justify-center p-4">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-md w-full mx-4 border border-gray-100 dark:border-gray-700 max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
          <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">
            {t('pages.rag.updateDialogTitle', '更新文档')}
          </h2>
          <button onClick={onClose} className="hub-icon-btn sm" disabled={reindexing}>
            <X size={16} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {/* 文档信息 */}
          <div className="hub-card flex items-center gap-2" style={{ padding: '8px 12px', background: 'var(--hub-surface)' }}>
            {fileIcon(doc.name)}
            <span className="truncate text-[13px]" style={{ color: 'var(--hub-ink)' }} title={doc.name}>{doc.name}</span>
            <span className="hub-tag flex-shrink-0" style={{ fontSize: 10 }}>
              {method === 'symlink' ? (
                <span className="inline-flex items-center gap-0.5"><Link2 size={9} />{t('pages.rag.methodSymlink', '软链接')}</span>
              ) : (
                <span className="inline-flex items-center gap-0.5"><CopyIcon size={9} />{t('pages.rag.methodFileCopy', '拷贝')}</span>
              )}
            </span>
          </div>
          {doc.originalPath && (
            <div className="hub-mono text-[11px] truncate" style={{ color: 'var(--hub-ink-3)' }} title={doc.originalPath}>
              {t('pages.rag.originalPath', '原始地址')}: {doc.originalPath}
            </div>
          )}

          {/* 检查中 */}
          {checking && (
            <div className="flex items-center gap-2 text-[13px]" style={{ color: 'var(--hub-ink-2)' }}>
              <Loader2 size={14} className="animate-spin" style={{ color: 'var(--hub-ink-3)' }} />
              {t('pages.rag.updateChecking', '正在检查原始文件…')}
            </div>
          )}

          {/* Git 数据源刷新失败（账密失效/地址变更）：本次检查可能基于旧克隆 */}
          {!checking && check?.gitError && (
            <div className="flex items-start gap-2 text-[13px]" style={{ color: '#d97706' }}>
              <AlertTriangle size={15} className="mt-0.5 flex-shrink-0" />
              <div>
                {check.gitError.auth
                  ? t('pages.rag.updateGitAuthError', 'Git 仓库认证失败（账密可能已修改），本次检查基于旧克隆。请到「导入文档」的 Git 数据源中重新选择该仓库并输入新账密。')
                  : t('pages.rag.updateGitOtherError', 'Git 仓库拉取失败（地址可能已变更或网络不可达），本次检查基于旧克隆：{{message}}', { message: check.gitError.message })}
              </div>
            </div>
          )}

          {/* 已排除：批量/自动更新与数据源同步都会忽略该文档；提供取消排除入口 */}
          {!checking && check?.excluded && (
            <div className="flex items-start gap-2 text-[13px]" style={{ color: 'var(--hub-ink-2)' }}>
              <Ban size={15} className="mt-0.5 flex-shrink-0" style={{ color: 'var(--hub-ink-3)' }} />
              <div className="space-y-1.5">
                <div>{t('pages.rag.updateExcludedHint', '该文件已被排除：批量更新、自动更新与数据源同步都会忽略它（手动上传仍可用）。')}</div>
                {onReinclude && (
                  <button onClick={onReinclude} className="hub-btn sm">
                    <Eye size={12} /> {t('pages.rag.updateReinclude', '取消排除')}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* 原始文件不存在（软链接/拷贝丢失）→ 不禁用，提示 + 强制手动上传（需求更正：丢失仅无法自动更新） */}
          {!checking && originalLost && (
            <div className="flex items-start gap-2 text-[13px]" style={{ color: 'var(--hub-err)' }}>
              <AlertTriangle size={15} className="mt-0.5 flex-shrink-0" />
              <div>{t('pages.rag.updateOriginalLost', '原始文件不存在，无法从原始文件更新。可手动上传文件覆盖。')}</div>
            </div>
          )}

          {/* 原始存在有更新 */}
          {!checking && check?.originalExists && check.originalChanged && (
            <div className="space-y-2">
              <div className="flex items-start gap-2 text-[13px]" style={{ color: 'var(--hub-ink-2)' }}>
                <RefreshCw size={14} className="mt-0.5 flex-shrink-0" style={{ color: 'var(--hub-accent)' }} />
                <div>{t('pages.rag.updateOriginalChanged', '检测到原始文件有更新，可从原始文件一键更新。')}</div>
              </div>
            </div>
          )}

          {/* 原始存在无更新 */}
          {!checking && check?.originalExists && !check.originalChanged && (
            <div className="flex items-start gap-2 text-[13px]" style={{ color: 'var(--hub-ink-3)' }}>
              <Check size={14} className="mt-0.5 flex-shrink-0" />
              <div>{t('pages.rag.updateNoChange', '原始文件无更新。仍可手动上传文件覆盖。')}</div>
            </div>
          )}

          {/* 老版本无 original_path（拷贝）→ 手动上传兼容分支 */}
          {!checking && !check?.originalExists && noOriginalPath && (
            <div className="flex items-start gap-2 text-[13px]" style={{ color: 'var(--hub-ink-2)' }}>
              <Info size={14} className="mt-0.5 flex-shrink-0" />
              <div>
                {t('pages.rag.updateManualUploadLegacyHint', '该文档为老版本（无原始地址记录），请手动选择文件更新。新文件将记录原始地址以便后续更新检测。')}
              </div>
            </div>
          )}

          {/* 执行更新进度（reindexing / done） */}
          {reindexing && (
            <div className="space-y-2" style={{ marginTop: 4 }}>
              <div className="flex items-center gap-2 text-[13px]" style={{ color: 'var(--hub-ink-2)' }}>
                <Loader2 size={14} className="animate-spin" /> {t('pages.rag.updatingFile', { name: doc.name })}
              </div>
              <div style={{ height: 6, borderRadius: 3, background: 'var(--hub-line)', overflow: 'hidden' }}>
                <div style={{ width: '60%', height: '100%', background: 'var(--hub-ink)', transition: 'width 0.2s' }} />
              </div>
            </div>
          )}
          {done && (
            <div className="flex items-center gap-2 text-[13px]" style={{ color: 'var(--hub-accent)' }}>
              <Check size={14} /> {t('pages.rag.updateDone', '文档已更新')}
            </div>
          )}
        </div>

        {/* 底部按钮区：按分支渲染 */}
        <div className="flex items-center justify-end gap-2 p-5 border-t border-[var(--hub-line-2)]">
          {reindexing || done ? (
            <button onClick={onClose} className="hub-btn">{t('pages.rag.close', '关闭')}</button>
          ) : (
            <>
              <button onClick={onClose} className="hub-btn" disabled={reindexing}>
                {t('pages.rag.cancel')}
              </button>
              {/* 原始存在 → 「从原始文件更新」（软链接/拷贝通用）；丢失/无 original_path 则不显示此按钮 */}
              {check?.originalExists && (
                <button onClick={onFromOriginal} className="hub-btn primary" disabled={reindexing || checking}>
                  <RefreshCw size={13} /> {t('pages.rag.updateFromOriginal', '从原始文件更新')}
                </button>
              )}
              {/* 手动上传：原始丢失或老版本无 original_path 时为主按钮，否则为次按钮 */}
              <button
                onClick={onManualUpload}
                className={originalLost || noOriginalPath ? 'hub-btn primary' : 'hub-btn'}
                disabled={reindexing || checking}
              >
                <Upload size={13} /> {t('pages.rag.updateManualUpload', '手动上传文件更新')}
              </button>
              {!checking && (
                <button onClick={onRetryCheck} className="hub-icon-btn sm" title={t('pages.rag.updateRecheck', '重新检查')}>
                  <RefreshCw size={12} />
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};

// ── 标签搜索——可搜索 + 分页查询后端的多选下拉框（输入过滤 + 复选 + 已选 chip + 滚动加载更多） ──
const TagSearchSelect: React.FC<{
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
  placeholder: string;
}> = ({ selected, onChange, placeholder }) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<RagTagStat[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const reqId = useRef(0);
  const PAGE_SIZE = 50;
  // max dropdown height: search 38 + chips ~40 + list 200 + load-more 32 ≈ 310
  const pos = useAnchoredPos(wrapRef, open, 310);

  useEffect(() => {
    if (!open) return;
    const id = ++reqId.current;
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const res = await ragTagSearchPaged(query.trim(), 0, PAGE_SIZE);
        if (id !== reqId.current) return;
        setItems(res.items);
        setTotal(res.total);
        setPage(0);
      } catch {
        if (id === reqId.current) {
          setItems([]);
          setTotal(0);
          setPage(0);
        }
      } finally {
        if (id === reqId.current) setLoading(false);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [open, query]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      const inside = (wrapRef.current && wrapRef.current.contains(t)) || (menuRef.current && menuRef.current.contains(t));
      if (!inside) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const toggle = (tag: string) => {
    const next = new Set(selected);
    if (next.has(tag)) next.delete(tag);
    else next.add(tag);
    onChange(next);
  };

  const hasMore = items.length < total;

  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMore) return;
    const id = ++reqId.current;
    setLoadingMore(true);
    const next = page + 1;
    try {
      const res = await ragTagSearchPaged(query.trim(), next, PAGE_SIZE);
      if (id !== reqId.current) return;
      setItems((prev) => {
        const seen = new Set(prev.map((p) => p.tag));
        const merged = [...prev];
        for (const it of res.items) if (!seen.has(it.tag)) merged.push(it);
        return merged;
      });
      setTotal(res.total);
      setPage(next);
    } catch {
      // ignore
    } finally {
      if (id === reqId.current) setLoadingMore(false);
    }
  }, [loadingMore, hasMore, page, query]);

  const onListScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 24) loadMore();
  };

  const selectedList = Array.from(selected);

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
          cursor: 'pointer',
          borderColor: open ? 'var(--hub-accent)' : undefined,
        }}
      >
        <Tag size={13} style={{ color: 'var(--hub-ink-3)' }} />
        <span className="truncate text-[13px]" style={{ color: selectedList.length > 0 ? 'var(--hub-ink)' : 'var(--hub-ink-3)' }}>
          {selectedList.length > 0
            ? t('pages.rag.tagSearchCount', '{{count}} 个标签', { count: selectedList.length })
            : placeholder}
        </span>
        <ChevronDown size={12} style={{ marginLeft: 'auto', color: 'var(--hub-ink-3)', flexShrink: 0 }} />
      </button>

      {open && pos && createPortal(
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
          <div className="flex items-center gap-1.5 px-2.5" style={{ padding: '8px 10px', borderBottom: '1px solid var(--hub-line)' }}>
            <Search size={12} style={{ color: 'var(--hub-ink-3)' }} />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('pages.rag.tagSearchInputPlaceholder', '搜索标签…')}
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
            <div className="flex flex-wrap gap-1" style={{ padding: '8px 10px', borderBottom: '1px solid var(--hub-line)' }}>
              {selectedList.map((tag) => (
                <span
                  key={tag}
                  className="hub-tag inline-flex items-center gap-1"
                  style={{ fontSize: 11, padding: '2px 6px', cursor: 'pointer' }}
                  onClick={() => toggle(tag)}
                >
                  {tag}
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
          {/* 选项列表 —— 后端分页查询，滚动到底自动加载下一页 */}
          <div className="overflow-y-auto" style={{ maxHeight: 200, overscrollBehavior: 'contain' }} onScroll={onListScroll}>
            {loading ? (
              <div className="flex items-center justify-center gap-1.5 text-[12px]" style={{ color: 'var(--hub-ink-3)', padding: '12px 0' }}>
                <Loader2 size={12} className="animate-spin" />
                {t('pages.rag.tagSearchLoading', '搜索中…')}
              </div>
            ) : items.length === 0 ? (
              <div className="text-[12px] text-center" style={{ color: 'var(--hub-ink-3)', padding: '12px 0' }}>
                {query.trim()
                  ? t('pages.rag.tagSearchEmpty', '无匹配标签')
                  : t('pages.rag.tagSearchEmptyAll', '暂无标签')}
              </div>
            ) : (
              items.map((it) => {
                const checked = selected.has(it.tag);
                return (
                  <button
                    key={it.tag}
                    type="button"
                    onClick={() => toggle(it.tag)}
                    className="flex items-center gap-2 w-full text-left"
                    style={{ padding: '6px 10px', background: checked ? 'var(--hub-surface)' : 'transparent', border: 'none', cursor: 'pointer' }}
                  >
                    <span
                      style={{
                        width: 14, height: 14, borderRadius: 3, flexShrink: 0,
                        border: '1px solid var(--hub-line)',
                        background: checked ? 'var(--hub-accent)' : 'transparent',
                        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                      }}
                    >
                      {checked && <Check size={10} style={{ color: '#fff' }} />}
                    </span>
                    <span className="truncate text-[12.5px] flex-1" style={{ color: 'var(--hub-ink)' }}>{it.tag}</span>
                    <span className="text-[10.5px] hub-mono" style={{ color: 'var(--hub-ink-3)' }}>{it.fileCount}</span>
                  </button>
                );
              })
            )}
            {!loading && hasMore && (
              <button
                type="button"
                onClick={loadMore}
                className="flex items-center justify-center gap-1.5 w-full text-[11.5px]"
                style={{ padding: '8px 0', color: 'var(--hub-ink-3)', border: 'none', cursor: 'pointer', borderTop: '1px solid var(--hub-line)' }}
              >
                {loadingMore ? <Loader2 size={11} className="animate-spin" /> : <ChevronDown size={11} />}
                {loadingMore ? t('pages.rag.tagSearchLoadingMore', '加载中…') : t('pages.rag.tagSearchLoadMore', '加载更多')}
              </button>
            )}
          </div>
        </div>,
        document.body
      )}
    </div>
  );
};

// ── 批量更新前置确认弹框（预扫描后展示文件更新数量等信息，用户确认后再执行） ──
// ── 数据源修改别名弹框（树形视图 folder/git 数据源行的铅笔按钮）：
//    预填当前展示名（别名或默认名），空值提交 = 清除别名回退默认名。 ──
const SourceAliasDialog: React.FC<{
  target: { kind: 'git' | 'folder'; url?: string; root?: string; currentLabel: string };
  onClose: () => void;
  onSave: (alias: string) => Promise<void>;
}> = ({ target, onClose, onSave }) => {
  const { t } = useTranslation();
  const [alias, setAlias] = useState(target.currentLabel);
  const [saving, setSaving] = useState(false);
  const identity = target.kind === 'git' ? target.url || '' : target.root || '';
  const submit = async () => {
    setSaving(true);
    try {
      await onSave(alias.trim());
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="fixed inset-0 bg-black/50 z-[60] flex items-center justify-center p-4" style={{ pointerEvents: 'auto' }}>
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-md w-full mx-4 border border-gray-100 dark:border-gray-700">
        <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
          <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">
            {t('pages.rag.renameSource', '修改别名')}
          </h2>
          <button onClick={onClose} className="hub-icon-btn sm">
            <X size={16} />
          </button>
        </div>
        <div className="p-5 space-y-3">
          <p className="text-[12px] hub-mono truncate" style={{ color: 'var(--hub-ink-3)' }} title={identity}>
            {identity}
          </p>
          <input
            className="hub-input w-full"
            style={{ height: 32 }}
            value={alias}
            autoFocus
            placeholder={t('pages.rag.renameSourcePlaceholder', '输入别名（留空恢复默认名称）')}
            onChange={(e) => setAlias(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void submit();
              if (e.key === 'Escape') onClose();
            }}
          />
          <p className="text-[11px]" style={{ color: 'var(--hub-ink-3)' }}>
            {t('pages.rag.renameSourceHint', '别名仅用于展示；清空后恢复默认名称。')}
          </p>
        </div>
        <div className="flex items-center justify-end gap-2 p-5 border-t border-[var(--hub-line-2)]">
          <button onClick={onClose} className="hub-btn">
            {t('pages.rag.cancel')}
          </button>
          <button onClick={() => void submit()} className="hub-btn primary" disabled={saving}>
            {saving ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
            {t('common.save')}
          </button>
        </div>
      </div>
    </div>
  );
};

const BatchUpdateConfirmDialog: React.FC<{
  preview: BatchPreview | null;
  checking: boolean;
  /** 预扫描实时进度（rag://preview-progress 事件）：metas → git → scan →
   *  checking 逐文档。null = 无事件（web 端/尚未开始）。 */
  scanProgress?: { current: number; total: number; name: string; phase: string } | null;
  /** 弹框标题（默认「批量更新」；数据源级更新传数据源名）。 */
  title?: string;
  /** 副标题说明（数据源级更新传范围说明）。 */
  subtitle?: string;
  onCancel: () => void;
  onConfirm: () => void;
}> = ({ preview, checking, scanProgress, title, subtitle, onCancel, onConfirm }) => {
  const { t } = useTranslation();
  const none =
    preview !== null && preview.toUpdate === 0 && preview.added === 0 && preview.removed === 0;
  return (
    <div className="fixed inset-0 bg-black/50 z-[60] flex items-center justify-center p-4">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-md w-full mx-4 border border-gray-100 dark:border-gray-700">
        <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
          <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">
            {title ?? t('pages.rag.batchUpdate', '批量更新')}
          </h2>
          <button onClick={onCancel} className="hub-icon-btn sm">
            <X size={16} />
          </button>
        </div>
        <div className="p-5 space-y-3">
          {checking ? (
            <>
              <div className="flex items-center gap-2 text-[13px]" style={{ color: 'var(--hub-ink-2)' }}>
                <Loader2 size={14} className="animate-spin" style={{ color: 'var(--hub-ink-3)' }} />
                {t('pages.rag.batchScanChecking', '正在扫描文档更新状态…')}
              </div>
              {/* 实时扫描进度（rag://preview-progress）：阶段文案 + 进度条 +
                  计数。阶段：metas 读元数据 → git 拉取远端仓库 → scan 扫描
                  数据源目录 → checking 逐文档 md5 比对。 */}
              {scanProgress && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--hub-ink-3)' }}>
                    <span>
                      {scanProgress.phase === 'metas'
                        ? t('pages.rag.scanPhaseMetas', '读取文档元数据…')
                        : scanProgress.phase === 'git'
                        ? t('pages.rag.scanPhaseGit', '拉取 Git 数据源远端… ({{current}}/{{total}})', { current: scanProgress.current, total: scanProgress.total })
                        : scanProgress.phase === 'scan'
                        ? t('pages.rag.scanPhaseScan', '扫描数据源目录（检测新增/删除）…')
                        : scanProgress.name
                        ? t('pages.rag.scanPhaseChecking', '比对文件变更 ({{current}}/{{total}})：{{name}}', { current: scanProgress.current, total: scanProgress.total, name: scanProgress.name })
                        : t('pages.rag.scanPhaseCheckingCount', '比对文件变更 ({{current}}/{{total}})', { current: scanProgress.current, total: scanProgress.total })}
                    </span>
                    {scanProgress.phase === 'checking' && scanProgress.total > 0 && (
                      <span className="hub-mono">{scanProgress.current}/{scanProgress.total}</span>
                    )}
                  </div>
                  <div style={{ height: 4, borderRadius: 2, background: 'var(--hub-line)', overflow: 'hidden' }}>
                    <div
                      style={{
                        width: scanProgress.phase === 'checking' && scanProgress.total > 0
                          ? `${Math.round((scanProgress.current / scanProgress.total) * 100)}%`
                          : '100%',
                        height: '100%',
                        background: 'var(--hub-ink-3)',
                        opacity: 0.5,
                        transition: 'width 0.15s ease',
                        animation: scanProgress.phase === 'checking' && scanProgress.total > 0 ? undefined : 'hub-indeterminate 1.2s ease-in-out infinite',
                      }}
                    />
                  </div>
                </div>
              )}
            </>
          ) : preview && (
            <>
              {subtitle && (
                <p className="text-[12px] hub-mono truncate" style={{ color: 'var(--hub-ink-3)' }} title={subtitle}>
                  {subtitle}
                </p>
              )}
              <p className="text-[13px]" style={{ color: 'var(--hub-ink-2)' }}>
                {t('pages.rag.batchConfirmSummary', '将扫描全部文档并自动重新索引有更新的文件。以下是预扫描结果：')}
              </p>
              <div className="grid grid-cols-2 gap-2 text-[12px]">
                <div className="hub-card flex items-center justify-between" style={{ padding: '8px 12px', background: 'var(--hub-surface)' }}>
                  <span style={{ color: 'var(--hub-ink-3)' }}>{t('pages.rag.batchScanTotal', '文档总数')}</span>
                  <span className="hub-mono" style={{ color: 'var(--hub-ink)' }}>{preview.total}</span>
                </div>
                <div className="hub-card flex items-center justify-between" style={{ padding: '8px 12px', background: 'var(--hub-surface)' }}>
                  <span style={{ color: 'var(--hub-ink-3)' }}>{t('pages.rag.batchScanToUpdate', '待更新')}</span>
                  <span className="hub-mono" style={{ color: 'var(--hub-accent)' }}>{preview.toUpdate}</span>
                </div>
                <div className="hub-card flex items-center justify-between" style={{ padding: '8px 12px', background: 'var(--hub-surface)' }}>
                  <span style={{ color: 'var(--hub-ink-3)' }}>{t('pages.rag.batchScanSkipped', '无需更新')}</span>
                  <span className="hub-mono" style={{ color: 'var(--hub-ink-3)' }}>{preview.skipped}</span>
                </div>
                <div className="hub-card flex items-center justify-between" style={{ padding: '8px 12px', background: 'var(--hub-surface)' }}>
                  <span style={{ color: 'var(--hub-ink-3)' }}>{t('pages.rag.batchScanLost', '原始丢失')}</span>
                  <span className="hub-mono" style={{ color: preview.lost > 0 ? 'var(--hub-err)' : 'var(--hub-ink-3)' }}>{preview.lost}</span>
                </div>
                <div className="hub-card flex items-center justify-between" style={{ padding: '8px 12px', background: 'var(--hub-surface)' }}>
                  <span style={{ color: 'var(--hub-ink-3)' }}>{t('pages.rag.batchScanAdded', '数据源新增文件')}</span>
                  <span className="hub-mono" style={{ color: preview.added > 0 ? 'var(--hub-accent)' : 'var(--hub-ink-3)' }}>{preview.added}</span>
                </div>
                <div className="hub-card flex items-center justify-between" style={{ padding: '8px 12px', background: 'var(--hub-surface)' }}>
                  <span style={{ color: 'var(--hub-ink-3)' }}>{t('pages.rag.batchScanRemoved', '数据源已删除文件')}</span>
                  <span className="hub-mono" style={{ color: preview.removed > 0 ? 'var(--hub-err)' : 'var(--hub-ink-3)' }}>{preview.removed}</span>
                </div>
                <div className="hub-card flex items-center justify-between" style={{ padding: '8px 12px', background: 'var(--hub-surface)' }}>
                  <span style={{ color: 'var(--hub-ink-3)' }}>{t('pages.rag.batchScanExcluded', '已排除（忽略）')}</span>
                  <span className="hub-mono" style={{ color: 'var(--hub-ink-3)' }}>{preview.excluded ?? 0}</span>
                </div>
              </div>
              {none && (
                <div className="flex items-center gap-2 text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
                  <Check size={13} /> {t('pages.rag.batchScanNone', '没有需要更新的文档。')}
                </div>
              )}
              {(preview.added > 0 || preview.removed > 0) && (
                <div className="flex items-start gap-2 text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
                  <AlertTriangle size={13} className="mt-0.5 flex-shrink-0" style={{ color: '#d97706' }} />
                  <div>
                    {t('pages.rag.batchScanSyncHint', '将同步文件夹/Git 数据源：导入 {{added}} 个新增文件，删除 {{removed}} 个源文件已不存在的文档。', { added: preview.added, removed: preview.removed })}
                  </div>
                </div>
              )}
              {(preview.gitErrors?.length ?? 0) > 0 && (
                <div className="space-y-1.5 text-[12px]" style={{ color: 'var(--hub-err)' }}>
                  {preview.gitErrors!.map((e) => (
                    <div key={e.url} className="flex items-start gap-2">
                      <AlertTriangle size={13} className="mt-0.5 flex-shrink-0" />
                      <div>
                        {e.auth
                          ? t('pages.rag.batchGitAuthError', 'Git 仓库 {{repo}} 认证失败（账密可能已修改），本次更新基于旧克隆——请在「导入文档」的 Git 数据源中重新选择该仓库并输入新账密。', { repo: e.url })
                          : t('pages.rag.batchGitOtherError', 'Git 仓库 {{repo}} 拉取失败（地址可能已变更或网络不可达），本次更新基于旧克隆：{{message}}', { repo: e.url, message: e.message })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {preview.lost > 0 && (
                <div className="flex items-start gap-2 text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
                  <AlertTriangle size={13} className="mt-0.5 flex-shrink-0" style={{ color: 'var(--hub-err)' }} />
                  <div>{t('pages.rag.batchScanLostHint', '{{lost}} 个文档原始文件丢失，将跳过自动更新（可单独手动上传覆盖）。', { lost: preview.lost })}</div>
                </div>
              )}
            </>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 p-5 border-t border-[var(--hub-line-2)]">
          <button onClick={onCancel} className="hub-btn">
            {t('pages.rag.cancel')}
          </button>
          <button onClick={onConfirm} className="hub-btn primary" disabled={checking || none}>
            {!checking && none ? <Check size={13} /> : <RefreshCw size={13} />}
            {t('pages.rag.batchConfirmStart', '开始更新')}
          </button>
        </div>
      </div>
    </div>
  );
};

// ── 批量更新进度弹框（需求6：可关闭，再点按钮重开；使用上传浮层同款样式，只显示文件进度 + 向量进度，不逐条列出） ──
// 向量进度条复用 charProgress（rag://upload-progress 事件，reindex_doc 内发出），
// 与上传浮层同范式：按 name 匹配当前文档，用 charsDone/charsTotal 算百分比。
const BatchUpdateDialog: React.FC<{
  progress: BatchProgress;
  charProgress: { name: string; charsDone: number; charsTotal: number; chunksDone: number; chunksTotal: number; chunkingDone: number; chunkingTotal: number } | null;
  /** Elapsed timing from the hook (batch start + per-doc start). Lives at hook
   *  level so closing/reopening the dialog does NOT reset the clock. */
  timing: { startedAt: number; fileStartedAt: number; tick: number } | null;
  onClose: () => void;
}> = ({ progress, charProgress, timing, onClose }) => {
  const { t } = useTranslation();
  const pct = progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0;
  const done = progress.phase === 'done' && progress.current >= progress.total;
  const errored = progress.phase === 'error';
  const reindexing = progress.phase === 'reindexing';
  // Git 数据源健康：警告图标（有失败时显示）+ 点击展开错误列表。点开时才
  // 拉取（get_git_source_errors 无网络 I/O，读后端记录的最近刷新失败）。
  const [gitErrors, setGitErrors] = useState<GitSourceError[] | null>(null);
  const [gitErrorsOpen, setGitErrorsOpen] = useState(false);
  const [gitErrorsLoading, setGitErrorsLoading] = useState(false);
  const loadGitErrors = async () => {
    if (gitErrors !== null) return;
    setGitErrorsLoading(true);
    try {
      setGitErrors(await getGitSourceErrors());
    } catch {
      setGitErrors([]);
    } finally {
      setGitErrorsLoading(false);
    }
  };
  // 打开弹框即查询（读后端缓存，无网络 I/O）：仅在确有 Git 刷新失败时显示 ⚠ 按钮，
  // 无失败/无 Git 数据源则完全不渲染图标（用户反馈：? 图标像帮助按钮，易困惑）。
  useEffect(() => {
    void loadGitErrors();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // 向量进度：charProgress 与当前文档 name 匹配时取 charsDone/charsTotal。
  const matches = charProgress && charProgress.name === progress.name;
  const charsDone = matches ? charProgress!.charsDone : 0;
  const charsTotal = matches ? charProgress!.charsTotal : 0;
  const docPct = charsTotal > 0 ? Math.min(100, Math.round((charsDone / charsTotal) * 100)) : 0;
  // Chunk-level progress (third bar in the batch dialog too) + the
  // chunking-phase fill ("分片中… N%" while the chunker scans partitions).
  const chunksDone = matches ? charProgress!.chunksDone : 0;
  const chunksTotal = matches ? charProgress!.chunksTotal : 0;
  const chunkPct = chunksTotal > 0 ? Math.min(100, Math.round((chunksDone / chunksTotal) * 100)) : 0;
  const chunkingDone = matches ? charProgress!.chunkingDone : 0;
  const chunkingTotal = matches ? charProgress!.chunkingTotal : 0;
  const chunkingPct = chunkingTotal > 0 ? Math.min(100, Math.round((chunkingDone / chunkingTotal) * 100)) : 0;
  return (
    <div className="fixed inset-0 bg-black/40 z-[60] flex items-center justify-center p-4">
      <div
        className="hub-card w-full max-w-sm p-6 flex flex-col items-center gap-4 shadow-2xl relative"
        style={{ background: 'var(--hub-surface)' }}
      >
        {/* 关闭按钮：只关弹框，不中断后台任务 */}
        <button
          onClick={onClose}
          className="hub-icon-btn sm"
          style={{ position: 'absolute', top: 8, right: 8 }}
          title={t('pages.rag.batchCloseDialog', '关闭（后台任务继续运行）')}
        >
          <X size={14} />
        </button>
        {/* Git 数据源警告图标：仅在确有记录的刷新失败时渲染（打开弹框即查询）。
            无失败/无 Git 数据源完全不显示——避免 ？ 图标被误认为帮助按钮。 */}
        {gitErrors !== null && gitErrors.length > 0 && (
          <button
            onClick={() => {
              const next = !gitErrorsOpen;
              setGitErrorsOpen(next);
              if (next) void loadGitErrors();
            }}
            className="hub-icon-btn sm"
            style={{ position: 'absolute', top: 8, right: 38, color: '#d97706' }}
            title={t('pages.rag.batchGitWarningsTitle', 'Git 数据源状态（点击查看）')}
          >
            <AlertTriangle size={14} />
          </button>
        )}
        {errored ? (
          <AlertTriangle size={22} style={{ color: 'var(--hub-err)' }} />
        ) : done ? (
          <Check size={22} style={{ color: 'var(--hub-accent)' }} />
        ) : (
          <Loader2 size={22} className="animate-spin" style={{ color: 'var(--hub-ink-2)' }} />
        )}
        <div className="text-[13px] text-center" style={{ color: errored ? 'var(--hub-err)' : 'var(--hub-ink)' }}>
          {errored
            ? t('pages.rag.batchUpdateFailed', '批量更新失败，请查看日志')
            : done
            ? t('pages.rag.batchUpdateDone', '批量更新完成')
            : progress.phase === 'sync'
            ? t('pages.rag.batchSyncingSources', '正在同步数据源（导入新增 / 删除失效文档）…')
            : reindexing
            ? t('pages.rag.reindexingFile', { current: progress.current + 1, total: progress.total, name: progress.name })
            : progress.name
            ? t('pages.rag.batchCheckingFile', { name: progress.name })
            : t('pages.rag.batchProgressTitle', '批量更新进度')}
        </div>
        {/* Git 数据源错误面板（点警告图标展开） */}
        {gitErrorsOpen && (
          <div className="w-full text-[12px]" style={{ maxHeight: 160, overflowY: 'auto' }}>
            {/* v8 ignore start — 面板仅在 gitErrors 已加载且非空时可达（图标门控），
                loading/空列表分支不可达 */}
            {gitErrorsLoading ? (
              <div className="flex items-center gap-2 justify-center" style={{ color: 'var(--hub-ink-3)' }}>
                <Loader2 size={13} className="animate-spin" />
                {t('pages.rag.batchGitWarningsLoading', '正在查询 Git 数据源状态…')}
              </div>
            ) : (gitErrors?.length ?? 0) === 0 ? (
              <div className="flex items-center gap-2 justify-center" style={{ color: 'var(--hub-accent)' }}>
                <Check size={13} />
                {t('pages.rag.batchGitWarningsNone', '所有 Git 数据源状态正常')}
              </div>
            ) : (
              /* v8 ignore stop */
              <div className="space-y-2">
                {gitErrors!.map((e) => (
                  <div key={e.url} className="hub-card" style={{ padding: '8px 10px', background: 'var(--hub-surface)' }}>
                    <div className="flex items-start gap-1.5" style={{ color: '#d97706' }}>
                      <AlertTriangle size={12} className="mt-0.5 flex-shrink-0" />
                      <div className="hub-mono text-[11px] break-all" style={{ color: 'var(--hub-ink)' }}>
                        {e.branch ? `${e.url} @ ${e.branch}` : e.url}
                      </div>
                    </div>
                    <div className="mt-1" style={{ color: e.auth ? '#d97706' : 'var(--hub-err)' }}>
                      {e.auth
                        ? t('pages.rag.batchGitAuthError', '认证失败（账密可能已修改），基于旧克隆更新——请在「导入文档」的 Git 数据源中重新选择该仓库并输入新账密。')
                        : t('pages.rag.batchGitOtherError', '拉取失败（地址可能已变更或网络不可达），基于旧克隆更新：{{message}}', { message: e.message })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        {/* 文件进度条（current/total）——同上传浮层文件级进度样式 */}
        <div className="w-full" style={{ height: 6, borderRadius: 3, background: 'var(--hub-line)', overflow: 'hidden' }}>
          <div
            style={{ width: `${pct}%`, height: '100%', background: 'var(--hub-ink)', transition: 'width 0.2s ease' }}
          />
        </div>
        <div className="hub-mono text-[11px]" style={{ color: 'var(--hub-ink-3)' }}>
          {progress.current}/{progress.total}
        </div>
        {/* 耗时行：总耗时（本轮开始至今）+ 单文档耗时（当前文档开始至今）。
            timing 由 hook 层维护——弹框关闭再重开不会重置计时（用户需求）。
            done/error 后 timing 为 null，终态不再显示时间。 */}
        {timing &&
          !done &&
          !errored &&
          (() => {
            const now = Date.now();
            return (
              <div className="flex items-center justify-center gap-3 hub-mono text-[11px]" style={{ color: 'var(--hub-ink-3)' }}>
                <span>
                  {t('pages.rag.totalElapsed', '总耗时')} {formatElapsed(now - timing.startedAt)}
                </span>
                <span style={{ color: 'var(--hub-line-2, var(--hub-line))' }}>|</span>
                <span>
                  {t('pages.rag.fileElapsed', '单文件')} {formatElapsed(now - timing.fileStartedAt)}
                </span>
              </div>
            );
          })()}
        {/* 向量进度条（当前文档 char 级子进度，复用 charProgress）——同上传浮层单文档进度样式 */}
        {reindexing && (
          <div className="w-full flex flex-col gap-1" style={{ marginTop: 2 }}>
            <div className="flex items-center justify-between">
              <span className="text-[11px]" style={{ color: 'var(--hub-ink-3)' }}>
                {t('pages.rag.docProgress', '单文档进度')}
              </span>
              <span className="hub-mono text-[11px]" style={{ color: 'var(--hub-ink-3)' }}>
                {docPct}%
              </span>
            </div>
            <div style={{ height: 6, borderRadius: 3, background: 'var(--hub-line)', overflow: 'hidden' }}>
              <div
                style={{ width: `${docPct}%`, height: '100%', background: 'var(--hub-accent, var(--hub-ink))', transition: 'width 0.15s ease' }}
              />
            </div>
            <div className="hub-mono text-[10px]" style={{ color: 'var(--hub-ink-3)' }}>
              {charsTotal > 0
                ? `${charsDone.toLocaleString()} / ${charsTotal.toLocaleString()} ${t('pages.rag.chars', '字符')}`
                : t('pages.rag.docProgressPreparing', '准备中…')}
            </div>
            {/* 分片进度（第三条）：分片完成后显示计数；仍在分片时显示
                 「分片中… N%」（chunkingPct 逐分区上报）。填充条贯穿两阶段。 */}
            <div className="flex items-center justify-between" style={{ marginTop: 2 }}>
              <span className="text-[11px]" style={{ color: 'var(--hub-ink-3)' }}>
                {t('pages.rag.chunkProgress', '分片进度')}
              </span>
              <span className="hub-mono text-[10px]" style={{ color: 'var(--hub-ink-3)' }}>
                {chunksTotal > 0
                  ? `${chunksDone.toLocaleString()} / ${chunksTotal.toLocaleString()} · ${chunkPct}%`
                  : chunkingTotal > 0
                  ? `${t('pages.rag.chunkingInProgress', '分片中…')} ${chunkingPct}%`
                  : t('pages.rag.chunkingInProgress', '分片中…')}
              </span>
            </div>
            <div style={{ height: 6, borderRadius: 3, background: 'var(--hub-line)', overflow: 'hidden' }}>
              <div
                style={{
                  width: `${chunksTotal > 0 ? chunkPct : chunkingPct}%`,
                  height: '100%',
                  background: 'var(--hub-accent, var(--hub-ink))',
                  transition: 'width 0.15s ease',
                }}
              />
            </div>
          </div>
        )}
        <div className="text-[11px] text-center" style={{ color: 'var(--hub-ink-3)' }}>
          {t('pages.rag.batchCloseHint', '关闭弹框不会中断后台任务，可点击「查看进度」重新打开。')}
        </div>
      </div>
    </div>
  );
};

export default RagPage;
