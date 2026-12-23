import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Boxes, BrainCircuit, Check, ChevronDown, Database, Languages, Loader2, RefreshCw } from 'lucide-react';
import { listen } from '@tauri-apps/api/event';
import ModelSelector, { type ModelDownloadProgress } from '@/components/ui/ModelSelector';
import { SimpleSelect } from '@/components/ui/SimpleSelect';
import { Switch } from '@/components/ui/ToggleGroup';
import ReindexDialog from '@/components/ReindexDialog';
import { reindexSmartRouting } from '@/services/smartRoutingService';
import { useSettings } from '@/contexts/SettingsContext';
import { useToast } from '@/contexts/ToastContext';
import {
  getMvMasterStatus,
  setVectorMaster as setVectorMasterApi,
  setDecisionMaster as setDecisionMasterApi,
} from '@/services/modelMasterService';
import {
  ragStatus,
  listRagModels,
  currentRagModel,
  selectRagModel,
  downloadRagModel,
  modelDownloadStatus,
  cancelModelDownload,
  reindexAllRag,
  openModelDir,
} from '@/services/ragService';
import {
  cancelDecisionModelDownload,
  decisionModelDownloadStatus,
  decisionStatus,
  downloadDecisionModel,
  listDecisionModels,
  selectDecisionModel,
  type DecisionStatus,
} from '@/services/decisionService';
import { decisionStatusKey } from '@/utils/decisionFormat';
import { apiGet, apiPut } from '@/utils/fetchInterceptor';
import { emitQueryCacheChange, onQueryCacheChange } from '@/utils/queryCacheSync';
import type { RagModelInfo, RagStatus } from '@/types';
import { SectionTitle, SearchText } from '@/components/settings/SearchHighlight';

type MvDevice = 'auto' | 'gpu' | 'cpu';
const DEVICES: MvDevice[] = ['auto', 'gpu', 'cpu'];

/** MCP 内置工具描述语言选项（'auto' 跟随界面语言）。语言名按惯例用本语言
 *  书写，不参与翻译。 */
const MCP_TOOL_LANGUAGES: { value: string; label: string }[] = [
  { value: 'auto', label: '' }, // label = t('settings.mcpToolLanguageAuto') at render
  { value: 'en', label: 'English' },
  { value: 'zh', label: '中文' },
  { value: 'fr', label: 'Français' },
  { value: 'tr', label: 'Türkçe' },
  { value: 'vi', label: 'Tiếng Việt' },
  { value: 'es', label: 'Español' },
  { value: 'ru', label: 'Русский' },
];

/** 设置页【本地模型】分区（桌面端专属），按 part 拆成三张卡：
 *  - general（本地模型设置）：MCP 工具语言 + 消费方徽章（SmartRouting/RAG/决策）。
 *  - vector（向量模型）：embedding 运行状态/模型切换/查询缓存/运行设备。
 *  - decision（决策模型）：决策运行状态/模型切换/决策设备。
 *  三张卡共享同一套状态与命令（单一组件实例树按 part 取用所需部分），
 *  RAG 与 Smart Routing 是向量运行时的两个消费方——任一开启即自动加载
 *  模型（全局单实例），全部关闭后释放。 */
export interface MvSectionProps {
  expanded: boolean;
  onToggle: () => void;
}

interface ModelVectorSettingsProps extends MvSectionProps {
  part: 'general' | 'vector' | 'decision';
}

const ModelVectorSettings: React.FC<ModelVectorSettingsProps> = ({ part, expanded, onToggle }) => {
  const { t, i18n: i18nInst } = useTranslation();
  // UI 语言主子标签（zh-CN → zh），随写 mcp.uiLanguage 供 "auto" 解析。
  const uiLangPrimary = () => (i18nInst.language || 'en').split('-')[0].toLowerCase();
  const { showToast } = useToast();
  const { smartRoutingConfig } = useSettings();

  const [models, setModels] = useState<RagModelInfo[]>([]);
  const [currentModel, setCurrentModel] = useState<string | null>(null);
  const [modelDownload, setModelDownload] = useState<ModelDownloadProgress | null>(null);
  const [status, setStatus] = useState<RagStatus | null>(null);
  const [device, setDevice] = useState<MvDevice>('auto');
  // 决策运行设备（decision.device）：与向量模型设备相互独立（两份资源实例）。
  const [decisionDevice, setDecisionDevice] = useState<MvDevice>('auto');
  const [decisionDeviceOpen, setDecisionDeviceOpen] = useState(false);
  const [deviceDirty, setDeviceDirty] = useState(false);
  const [deviceOpen, setDeviceOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [reindexConfirmOpen, setReindexConfirmOpen] = useState(false);
  // Model picked in the selector: parked until 开始重载 (no switch happens
  // on pick; cancel just drops the parked choice with zero side effects).
  const [pendingModel, setPendingModel] = useState<string | null>(null);
  // Dialog copy mode: 'switch' (model swap) vs 'reload' (plain re-embed with
  // the current model) — same shared ReindexDialog, different lead/done text.
  const [reindexMode, setReindexMode] = useState<'switch' | 'reload'>('switch');
  // MCP 内置工具描述语言（system_config.mcp.toolLanguage，默认 en）。
  const [toolLanguage, setToolLanguage] = useState<string>('en');
  // #1619 查询 embedding 缓存（systemConfig.mv.queryEmbeddingCache，默认关）。
  const [qCacheEnabled, setQCacheEnabled] = useState<boolean>(false);
  const [qCacheTtl, setQCacheTtl] = useState<number>(300);
  const [qCacheSaving, setQCacheSaving] = useState(false);
  // ── 决策支持（合并自原独立【决策模型】卡片）──
  const [decision, setDecision] = useState<DecisionStatus | null>(null);
  const [decisionModels, setDecisionModels] = useState<RagModelInfo[]>([]);
  const [decisionDownload, setDecisionDownload] = useState<ModelDownloadProgress | null>(null);
  const [decisionSelecting, setDecisionSelecting] = useState(false);
  // ── 模型总开关（用户直接指令 2026-12-21）──
  const [vectorMaster, setVectorMaster] = useState(false);
  const [decisionMaster, setDecisionMaster] = useState(false);
  const [masterBusy, setMasterBusy] = useState<'vector' | 'decision' | null>(null);
  const deviceWrapRef = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  // Generation for decision status fetches: a successful select bumps it so
  // an in-flight fetch (started earlier, resolved later) cannot clobber the
  // optimistic post-select state with stale selectionLost data.
  const decisionGenRef = useRef(0);

  // RAG feature toggle (server-side is_enabled) — distinct from the mv
  // runtime running state; the RAG tag reflects the switch, not the model.
  const mvRunning = status?.mvRunning ?? !!status?.enabled;
  const ragEnabled = status?.enabled ?? mvRunning;
  const decisionEnabled = decision?.enabled ?? false;

  // ── 决策支持：状态/模型列表加载（与向量模型同构，独立命名空间）──
  const fetchDecision = async () => {
    const gen = ++decisionGenRef.current;
    try {
      const [st, m] = await Promise.all([decisionStatus(), listDecisionModels()]);
      if (!mounted.current || gen !== decisionGenRef.current) return;
      setDecision(st);
      setDecisionModels(m);
      // Restore-on-mount guard: never overwrite a terminal snapshot with a
      // stale "downloading" read (the bar would stick forever). The single
      // download slot can belong to ANY size — including the lost selection
      // being re-downloaded (which is NOT st.model, the effective fallback),
      // so probe every candidate until the in-flight one is found.
      const candidates = [
        ...new Set([st.model, st.selectionLost, ...m.map((x) => x.size)].filter(Boolean)),
      ] as string[];
      for (const size of candidates) {
        const p = await decisionModelDownloadStatus(size);
        if (!mounted.current || gen !== decisionGenRef.current) return;
        if (p && p.phase === 'downloading') {
          setDecisionDownload((c) => (c && c.phase !== 'downloading' ? c : p));
          break;
        }
      }
    } catch (e) {
      // A superseded fetch's failure must not toast: the newer fetch already
      // landed fresh state — the error channel is reserved for the latest.
      if (!mounted.current || gen !== decisionGenRef.current) return;
      console.warn('[mv] failed to load decision status', e);
      // A silent failure would dim the 决策支持 tag while decision support
      // may actually be ON — surface the failure loudly instead.
      showToast(t('common.operationFailed'), 'error');
    }
  };

  const handleDecisionSelect = async (model: string) => {
    if (decisionSelecting) return;
    setDecisionSelecting(true);
    try {
      await selectDecisionModel(model);
      if (mounted.current) {
        // Invalidate in-flight status fetches: one started before this select
        // would otherwise land later and resurrect the stale selectionLost.
        decisionGenRef.current += 1;
        // selectionLost: null — the new selection is ready (the Rust command
        // validates readiness before persisting); keeping the old lost name
        // would leave a stale warning contradicting the dropdown.
        setDecision((s) => (s ? { ...s, model, modelReady: true, selectionLost: null } : s));
        showToast(t('settings.decisionModelSwitched'), 'success');
      }
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      if (mounted.current) setDecisionSelecting(false);
    }
  };

  const handleToolLanguageChange = async (v: string) => {
    try {
      // apiRequest 不抛错——失败返回 { success:false }，必须显式检查
      // （同 handleDeviceChange 模式）；SimpleSelect 受控，保存失败时值
      // 不前进，下拉保持旧值并报错。
      // 随写 uiLanguage：登录后首次设置（auth 模式下启动同步会失败）或
      // 选择「跟随界面语言」时，解析基准必须是当前真实 UI 语言。
      const res = await apiPut('system-config', {
        mcp: { toolLanguage: v, uiLanguage: uiLangPrimary() },
      });
      if (!res?.success) throw new Error(res?.message || 'Failed to save tool language');
      // 后端在 update_system_config 里刷新缓存并按需重建 builtin 索引
      // （描述参与 smart 索引嵌入）。
      if (mounted.current) setToolLanguage(v);
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  // #1619：保存查询 embedding 缓存配置（开关 + TTL 秒）。
  const handleQCacheSave = async (enabled: boolean, ttlSecs: number) => {
    setQCacheSaving(true);
    try {
      const res = await apiPut('system-config', {
        mv: { queryEmbeddingCache: { enabled, ttlSecs } },
      });
      if (!res?.success) throw new Error(res?.message || 'Failed to save cache settings');
      if (mounted.current) {
        setQCacheEnabled(enabled);
        setQCacheTtl(ttlSecs);
      }
      // 与【数据清理】的冗余入口实时联动（同一 mv.queryEmbeddingCache 配置）。
      emitQueryCacheChange({ enabled, ttlSecs });
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      if (mounted.current) setQCacheSaving(false);
    }
  };

  // 与【数据清理】冗余入口的双向联动：对方改动同一配置时同步本卡显示。
  useEffect(() => onQueryCacheChange((d) => {
    if (!mounted.current) return;
    setQCacheEnabled(d.enabled);
    setQCacheTtl(d.ttlSecs);
  }), []);

  // 设备自定义下拉的点击外部关闭。
  useEffect(() => {
    if (!deviceOpen) return;
    const onDown = (e: MouseEvent) => {
      if (deviceWrapRef.current && !deviceWrapRef.current.contains(e.target as Node)) {
        setDeviceOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [deviceOpen]);

  const fetchAll = async () => {
    try {
      const [m, cur, st, master] = await Promise.all([
        listRagModels(),
        currentRagModel(),
        ragStatus(),
        getMvMasterStatus(),
      ]);
      if (!mounted.current) return;
      setModels(m);
      setCurrentModel(cur);
      setStatus(st);
      if (master) {
        setVectorMaster(master.vectorMaster);
        setDecisionMaster(master.decisionMaster);
      }
      // 恢复后台下载进度（下载在后台进行，设置页可被切走；进度缓存在
      // 后端内存中，切回来时查询恢复）。
      if (cur) {
        const p = await modelDownloadStatus(cur);
        if (!mounted.current) return;
        // Same stale-restore guard as DecisionModelSettings: never overwrite
        // a terminal snapshot with an in-flight "downloading" read.
        if (p && p.phase === 'downloading') {
          setModelDownload((c) => (c && c.phase !== 'downloading' ? c : p));
        }
      }
    } catch (e) {
      console.warn('[mv] failed to load model/vector status', e);
    }
  };

  useEffect(() => {
    mounted.current = true;
    void fetchAll();
    void fetchDecision();    // 运行设备：读共享配置 mv.device（deep-merge 持久化）。
    apiGet<Record<string, any>>('config')
      .then((res) => {
        if (!mounted.current) return;
        const d = res?.data?.systemConfig?.mv?.device;
        if (d === 'gpu' || d === 'cpu' || d === 'auto') setDevice(d);
        const dd = res?.data?.systemConfig?.decision?.device;
        if (dd === 'gpu' || dd === 'cpu' || dd === 'auto') setDecisionDevice(dd);
        const qc = res?.data?.systemConfig?.mv?.queryEmbeddingCache;
        if (qc && typeof qc === 'object') {
          setQCacheEnabled(qc.enabled === true);
          if (typeof qc.ttlSecs === 'number' && qc.ttlSecs > 0) setQCacheTtl(qc.ttlSecs);
        }
        const tl = res?.data?.systemConfig?.mcp?.toolLanguage;
        if (typeof tl === 'string' && MCP_TOOL_LANGUAGES.some((o) => o.value === tl)) {
          setToolLanguage(tl);
          if (tl === 'auto') {
            // 自愈：auth 模式下启动期 uiLanguage 同步被 401 拒绝、且用户不
            // 再改动下拉时，auto 会一直解析到英文——设置页打开即补写一次。
            void apiPut('system-config', { mcp: { uiLanguage: uiLangPrimary() } });
          }
        }
      })
      .catch(() => undefined);
    // 模型下载进度（与 RagPage 同一事件源；两处监听互不影响）。事件按
    // kind 分流：embedding 进度进向量模型状态，decision 进度进决策模型
    // 状态（absent kind = legacy embedding-era payload）。
    const unlistenP = listen<ModelDownloadProgress>('rag://model-download', (event) => {
      const p = event.payload;
      if (!p || !mounted.current) return;
      if (p.kind === 'decision') {
        setDecisionDownload({ ...p });
        if (p.phase === 'done' || p.phase === 'error' || p.phase === 'cancelled') {
          void fetchDecision();
          if (p.phase === 'done') {
            // Identity-guarded clear: a new download within the window keeps
            // its own progress bar. The sentinel must be the SAME object put
            // into state (a copy of p, not p itself).
            const snapshot = { ...p };
            setDecisionDownload(snapshot);
            setTimeout(() => {
              if (!mounted.current) return;
              setDecisionDownload((c) => (c === snapshot ? null : c));
            }, 1500);
          }
        }
        return;
      }
      if (p.phase === 'done' || p.phase === 'error' || p.phase === 'cancelled') {
        // Terminal phases MUST reach state (the render shows the error/
        // cancelled message and ModelSelector's bar keys off phase) — set
        // the snapshot for all three, with the identity-guarded timer only
        // for done.
        const snapshot = { ...p };
        setModelDownload(snapshot);
        void fetchAll();
        if (p.phase === 'done') {
          // Identity-guarded clear: a new download within the window keeps
          // its own progress bar. The sentinel must be the SAME object put
          // into state (a copy of p, not p itself).
          setTimeout(() => {
            if (!mounted.current) return;
            setModelDownload((c) => (c === snapshot ? null : c));
          }, 1500);
        }
        return;
      }
      setModelDownload({ ...p });
    });
    return () => {
      mounted.current = false;
      unlistenP.then((un) => un());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── 模型总开关切换（用户直接指令 2026-12-21）──
  // 向量 ON：仅加载模型（manual 消费者），依赖功能开关不动；
  // 向量 OFF：后端先关 RAG + Smart Routing 再卸载模型；
  // 决策 ON：仅预热模型；OFF：关 decision.enabled + 清缓存。
  // 依赖功能开启会自动置位总开关（后端持久化），此处完成后回读刷新。
  const handleVectorMaster = async (on: boolean) => {
    setMasterBusy('vector');
    try {
      const ok = await setVectorMasterApi(on);
      if (ok) {
        setVectorMaster(on);
        showToast(on ? t('settings.mvVectorMasterOn') : t('settings.mvVectorMasterOff'), 'success');
        // OFF 会连带关闭 RAG/Smart Routing——回读全部状态刷新徽章。
        await Promise.all([fetchAll(), fetchDecision()]);
      } else {
        showToast(t('settings.mvMasterFailed'), 'error');
      }
    } catch (e) {
      showToast(String(e), 'error');
    } finally {
      if (mounted.current) setMasterBusy(null);
    }
  };

  const handleDecisionMaster = async (on: boolean) => {
    setMasterBusy('decision');
    try {
      const ok = await setDecisionMasterApi(on);
      if (ok) {
        setDecisionMaster(on);
        showToast(on ? t('settings.mvDecisionMasterOn') : t('settings.mvDecisionMasterOff'), 'success');
        await Promise.all([fetchAll(), fetchDecision()]);
      } else {
        showToast(t('settings.mvMasterFailed'), 'error');
      }
    } catch (e) {
      showToast(String(e), 'error');
    } finally {
      if (mounted.current) setMasterBusy(null);
    }
  };

  const handleSelectModel = async (size: string) => {
    if (size === currentModel) return;
    setPendingModel(size);
    setReindexMode('switch');
    setReindexConfirmOpen(true);
  };

  // 重新载入 button: same dialog, 'reload' mode — no model switch, the
  // current model re-embeds everything (pendingModel stays null so
  // handleStartReindex skips the switch block).
  const handleReloadClick = () => {
    setPendingModel(null);
    setReindexMode('reload');
    setReindexConfirmOpen(true);
  };

  const handleStartReindex = async (): Promise<'clean' | 'reindexed'> => {
    const target = pendingModel;
    setPendingModel(null);
    setSwitching(true);
    try {
      if (target) {
        const st = await selectRagModel(target);
        if (!mounted.current) return 'clean';
        setCurrentModel(target);
        setStatus(st);
        if (!st.needsReindex) {
          setReindexConfirmOpen(false);
          showToast(t('settings.mvModelSwitched'), 'success');
          void fetchAll();
          return 'clean';
        }
      }
      await reindexAllRag();
      if (smartRoutingConfig.enabled) await reindexSmartRouting();
      if (mounted.current) {
        showToast(t('settings.mvReindexDone'), 'success');
        void fetchAll();
      }
      return 'reindexed';
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), 'error');
      setReindexConfirmOpen(false);
      return 'clean';
    } finally {
      if (mounted.current) setSwitching(false);
    }
  };

  const handleReindexCancel = () => {
    setReindexConfirmOpen(false);
    setPendingModel(null);
    setReindexMode('switch');
  };

  const handleDeviceChange = async (d: MvDevice) => {
    const prev = device;
    setDevice(d);
    try {
      const res = await apiPut('system-config', { mv: { device: d } });
      if (!res?.success) throw new Error(res?.message || 'Failed to save device');
      if (mounted.current) setDeviceDirty(mvRunning && d !== 'auto');
      showToast(t('settings.mvDeviceSaved'), 'success');
    } catch (e) {
      // 保存失败回滚 UI（与 handleToolLanguageChange 悲观更新语义一致）
      if (mounted.current) setDevice(prev);
      showToast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const handleDecisionDeviceChange = async (d: MvDevice) => {
    const prev = decisionDevice;
    setDecisionDevice(d);
    try {
      const res = await apiPut('system-config', { decision: { device: d } });
      if (!res?.success) throw new Error(res?.message || 'Failed to save device');
      showToast(t('settings.decisionDeviceSaved'), 'success');
    } catch (e) {
      // 保存失败回滚 UI（与 handleDeviceChange 悲观更新语义一致）
      if (mounted.current) setDecisionDevice(prev);
      showToast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const currentInfo = models.find(
    (m) => (m.key || m.size) === currentModel || m.size === currentModel,
  );
  // 维度来自后端真实值（模型加载时读 GGUF embed_dim；未加载时无）。
  const statusText = mvRunning
    ? t('settings.mvStatusRunning', {
        model: currentInfo?.label || currentModel || '—',
        dim: status?.embedDim ?? '—',
        device: t(`settings.mvDevice${device.charAt(0).toUpperCase()}${device.slice(1)}`),
      })
    : t('settings.mvStatusStopped');

  // 决策模型运行状态行（与 RAG 的 statusText 同构）：运行中显示模型名，
  // 启用但模型丢失/未运行分别给可操作文案（纯函数映射，单测覆盖）。
  // decision === null = 状态未加载/加载失败——显示「—」不得断言「未运行」
  // （flag 可能实际是开的，与 DecisionPage 的三态处理一致）。
  const decisionCurrentInfo = decisionModels.find(
    (m) => (m.key || m.size) === decision?.model || m.size === decision?.model,
  );
  const decisionModelLabel = decisionCurrentInfo?.label || decision?.model || '—';
  // 丢失模型用显示名（label）而非原始 size 名（"1"），与状态行/列表一致。
  // 「重新下载」承诺的可达性门：目录里有该 size 且真的渲染下载动作
  // （downloadable——deploy.json 无 downloadUrls 的条目在列表中无任何按钮，
  // ready 条目也不需要下载）。不满足时走 Gone 变体文案，只承诺可达出路。
  const decisionLostInCatalog = !!(
    decision?.selectionLost &&
    decisionModels.some(
      (m) => m.size === decision.selectionLost && (m.ready || m.downloadable),
    )
  );
  const decisionLostLabel = decision?.selectionLost
    ? decisionModels.find((m) => m.size === decision.selectionLost)?.label || decision.selectionLost
    : '';
  const decisionRunning = decisionEnabled && (decision?.modelReady ?? false);
  const decisionStatusText =
    decision === null
      ? '—'
      : t(decisionStatusKey(decisionEnabled, decision?.modelReady ?? false), {
          model: decisionModelLabel,
        });

  const headerTitleKey =
    part === 'general'
      ? 'settings.localModelSettings'
      : part === 'vector'
        ? 'settings.vectorModelTitle'
        : 'settings.decisionTitle';

  return (
    <div className="hub-card mb-6 overflow-visible" data-section={part}>
      {/* 可折叠头部（与其他设置区一致的交互） */}
      <div
        className="flex justify-between items-center cursor-pointer transition-colors hover:bg-[var(--hub-surface-hover)] py-3 px-5"
        onClick={onToggle}
      >
        <div className="flex items-center gap-2.5">
          {part === 'general' ? (
            <Boxes size={15} className="text-[var(--hub-ink-2)]" />
          ) : part === 'vector' ? (
            <Database size={15} className="text-[var(--hub-ink-2)]" />
          ) : (
            <BrainCircuit size={15} className="text-[var(--hub-ink-2)]" />
          )}
          <h2 className="font-medium text-[var(--hub-ink)]"><SectionTitle text={t(headerTitleKey)} /></h2>
          {/* 消费方徽章挂在【向量模型】卡（共享 embedding 运行时的管理入口） */}
          {part === 'vector' && (
            <>
          <span
            className="hub-tag"
            title={t('settings.mvSourceSmartRouting')}
            style={smartRoutingConfig.enabled
              ? { background: 'oklch(0.66 0.15 145 / 0.15)', color: 'var(--hub-ok)', borderColor: 'transparent' }
              : { opacity: 0.45 }}
          >
            {t('settings.mvSourceSmartRouting')}
          </span>
          <span
            className="hub-tag"
            title={t('settings.mvSourceRag')}
            style={ragEnabled
              ? { background: 'oklch(0.66 0.15 145 / 0.15)', color: 'var(--hub-ok)', borderColor: 'transparent' }
              : { opacity: 0.45 }}
          >
            {t('settings.mvSourceRag')}
          </span>
            </>
          )}
          {/* 决策模型卡：标题行直接显示激活态（替代原「决策」徽章） */}
          {part === 'decision' && (
            <span
              className="hub-tag"
              title={t('settings.decisionTitle')}
              style={decisionEnabled
                ? { background: 'oklch(0.66 0.15 145 / 0.15)', color: 'var(--hub-ok)', borderColor: 'transparent' }
                : { opacity: 0.45 }}
            >
              {decisionEnabled ? t('settings.decisionActive') : t('settings.decisionInactive')}
            </span>
          )}
          {/* 模型总开关（标题尾部）：向量=加载/卸载共享 embedding 运行时
              （OFF 连带关闭 RAG + Smart Routing）；决策=预热/清缓存
              （OFF 连带关闭决策支持）。依赖功能开启会自动置位总开关。 */}
          {part === 'vector' && (
            <span title={t('settings.mvVectorMasterHint')}>
              <Switch
                checked={vectorMaster}
                disabled={masterBusy === 'vector'}
                size="compact"
                aria-label={t('settings.mvVectorMaster')}
                onCheckedChange={(on) => void handleVectorMaster(on)}
              />
            </span>
          )}
          {part === 'decision' && (
            <span title={t('settings.mvDecisionMasterHint')}>
              <Switch
                checked={decisionMaster}
                disabled={masterBusy === 'decision'}
                size="compact"
                aria-label={t('settings.mvDecisionMaster')}
                onCheckedChange={(on) => void handleDecisionMaster(on)}
              />
            </span>
          )}
        </div>
        <span className="text-[var(--hub-ink-3)]">{expanded ? '−' : '+'}</span>
      </div>

      {expanded && (
      <div className="px-5 py-4 border-t space-y-4" style={{ borderColor: 'var(--hub-line-2)' }}>
        {part === 'general' && (
          <>
        {/* MCP 工具语言——【本地模型】卡的顶层配置（不属于向量模型、也不属于
            决策模型），置于卡体最上方：内置工具（rag_*、decision_decide、
            smart_route_* 等）的描述语言；默认英文，「跟随界面语言」时由前端同步
            的 uiLanguage 解析。作用于 tools/list 与两个「查看工具」弹框。 */}
        <div className="rounded-lg p-4 bg-gray-50 dark:bg-[var(--hub-item)]">
          <div className="flex items-center gap-2 mb-2">
            <Languages size={13} className="text-[var(--hub-ink-3)]" />
            <h3 className="text-[13px] font-medium flex-1" style={{ color: 'var(--hub-ink)' }}>
              <SearchText text={t('settings.mcpToolLanguage')} />
            </h3>
          </div>
          <SimpleSelect
            value={toolLanguage}
            onChange={handleToolLanguageChange}
            options={MCP_TOOL_LANGUAGES.map((o) => ({
              value: o.value,
              label: o.value === 'auto' ? t('settings.mcpToolLanguageAuto') : o.label,
            }))}
            ariaLabel={t('settings.mcpToolLanguage')}
          />
          <p style={{ fontSize: 11.5, color: 'var(--hub-ink-3)', marginTop: 6 }}>
            {t('settings.mcpToolLanguageHint')}
          </p>
        </div>
          </>
        )}
        {part === 'vector' && (
          <>
        {/* 运行状态（只读）：单实例共享运行时 + 启用来源徽章 */}
        <div className="flex items-center gap-2 flex-wrap">
          <span className="hub-status" data-state={mvRunning ? 'on' : 'off'}>
            <span
              className="hub-dot"
              style={{
                background: mvRunning ? 'var(--hub-ok)' : 'var(--hub-ink-3)',
                boxShadow: mvRunning ? '0 0 0 3px oklch(0.66 0.15 145 / 0.15)' : 'none',
              }}
            />
            <span style={{ fontSize: 12.5, color: mvRunning ? 'var(--hub-ink)' : 'var(--hub-ink-3)' }}>
              {statusText}
            </span>
          </span>
          {status?.initializing && (
            <Loader2 size={12} className="animate-spin text-[var(--hub-ink-3)]" />
          )}
          <button
            type="button"
            className="hub-btn sm"
            style={{ marginLeft: 'auto' }}
            disabled={(!smartRoutingConfig.enabled && !ragEnabled) || !mvRunning || status?.initializing || switching}
            onClick={handleReloadClick}
            title={t('pages.rag.reloadButtonHint')}
          >
            <RefreshCw size={12} /> {t('pages.rag.reloadButton')}
          </button>
        </div>
        <p style={{ fontSize: 12, color: 'var(--hub-ink-3)' }}>{t('settings.mvHint')}</p>

        {/* 模型切换（唯一入口；未启动时禁用） */}
        <div className={`rounded-lg p-4 bg-gray-50 dark:bg-[var(--hub-item)] ${mvRunning ? '' : 'mv-disabled'}`}>
          <div className="flex items-center gap-2 mb-2">
            <Database size={13} className="text-[var(--hub-ink-3)]" />
            <h3 className="text-[13px] font-medium flex-1" style={{ color: 'var(--hub-ink)' }}>
              <SearchText text={t('settings.mvModelSwitch')} />
            </h3>
          </div>
          <ModelSelector
            models={models}
            currentModel={currentModel}
            modelDownload={modelDownload}
            disabled={!mvRunning || status?.initializing || switching}
            onSelect={handleSelectModel}
            onDownload={(size, source) => {
              downloadRagModel(size, source).catch((e) =>
                showToast(e instanceof Error ? e.message : String(e), 'error'),
              );
            }}
            onCancel={(size) => {
              cancelModelDownload(size).catch((e) =>
                showToast(e instanceof Error ? e.message : String(e), 'error'),
              );
            }}
            onOpenFolder={(size) => {
              openModelDir(size).catch((e) =>
                showToast(e instanceof Error ? e.message : String(e), 'error'),
              );
            }}
            onRefresh={fetchAll}
          />
          {modelDownload && modelDownload.phase !== 'downloading' && (
            <p style={{ fontSize: 11.5, color: 'var(--hub-ink-3)', marginTop: 6 }}>
              {modelDownload.phase === 'error'
                ? modelDownload.message || t('settings.mvDownloadFailed')
                : modelDownload.phase === 'cancelled'
                ? t('settings.mvDownloadCancelled')
                : t('settings.mvDownloadDone')}
            </p>
          )}
        </div>

        {/* #1619 查询 embedding 缓存：默认关；开启后相同查询文本在 TTL 内
            复用向量，省去重复 embedding 计算（本地模型冷加载可达数秒）。 */}
        <div className="rounded-lg p-4 bg-gray-50 dark:bg-[var(--hub-item)]">
          <div className="flex items-center gap-2 mb-2">
            <Database size={13} className="text-[var(--hub-ink-3)]" />
            <h3 className="text-[13px] font-medium flex-1" style={{ color: 'var(--hub-ink)' }}>
              <SearchText text={t('settings.mvQueryCache')} />
            </h3>
            <label className="flex items-center gap-1.5" style={{ fontSize: 12.5, color: 'var(--hub-ink-2)' }}>
              <input
                type="checkbox"
                checked={qCacheEnabled}
                disabled={qCacheSaving}
                onChange={(e) => handleQCacheSave(e.target.checked, qCacheTtl)}
              />
              {t('settings.mvQueryCacheEnable')}
            </label>
          </div>
          {qCacheEnabled && (
            <div className="flex items-center gap-2" style={{ fontSize: 12.5 }}>
              <span style={{ color: 'var(--hub-ink-2)' }}>{t('settings.mvQueryCacheTtl')}</span>
              <input
                type="number"
                min={10}
                max={3600}
                value={qCacheTtl}
                disabled={qCacheSaving}
                onChange={(e) => setQCacheTtl(Number(e.target.value))}
                onBlur={() => {
                  const clamped = Math.min(3600, Math.max(10, Math.round(qCacheTtl) || 300));
                  setQCacheTtl(clamped);
                  if (clamped !== qCacheTtl) void handleQCacheSave(true, clamped);
                }}
                className="hub-input"
                style={{ width: 90, height: 26, padding: '0 6px', fontSize: 12 }}
              />
              <span style={{ color: 'var(--hub-ink-3)' }}>{t('settings.mvQueryCacheTtlUnit')}</span>
            </div>
          )}
          <p style={{ fontSize: 11.5, color: 'var(--hub-ink-3)', marginTop: 6 }}>
            {t('settings.mvQueryCacheHint')}
          </p>
        </div>

        {/* 运行设备（AUTO/GPU/CPU）：样式与 ModelSelector 触发框对齐。 */}
        <div className={`rounded-lg p-4 bg-gray-50 dark:bg-[var(--hub-item)] ${mvRunning ? '' : 'mv-disabled'}`}>
          <div className="flex items-center gap-2 mb-2">
            <h3 className="text-[13px] font-medium" style={{ color: 'var(--hub-ink)' }}>
              <SearchText text={t('settings.mvDevice')} />
            </h3>
          </div>
          <div className="relative w-full" ref={deviceWrapRef}>
            <button
              type="button"
              disabled={!mvRunning}
              onClick={() => setDeviceOpen((v) => !v)}
              className="hub-input flex items-center gap-1.5 w-full"
              style={{
                height: 28,
                fontSize: 12,
                padding: '0 6px',
                background: 'var(--hub-surface)',
                color: 'var(--hub-ink)',
                cursor: mvRunning ? 'pointer' : 'not-allowed',
              }}
            >
              <span className="flex-1 text-left truncate">
                {t(`settings.mvDevice${device.charAt(0).toUpperCase()}${device.slice(1)}`)}
              </span>
              <ChevronDown size={12} style={{ flexShrink: 0, opacity: 0.6 }} />
            </button>
            {deviceOpen && (
              <div
                className="absolute z-50 mt-1 rounded-lg shadow-2xl border overflow-hidden w-full"
                style={{
                  background: 'var(--hub-surface)',
                  borderColor: 'var(--hub-line-2)',
                  maxHeight: 200,
                  overflowY: 'auto',
                }}
              >
                {DEVICES.map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => {
                      setDeviceOpen(false);
                      if (d !== device) handleDeviceChange(d);
                    }}
                    className="flex items-center justify-between w-full text-left"
                    style={{
                      padding: '6px 10px',
                      fontSize: 12.5,
                      color: d === device ? 'var(--hub-accent)' : 'var(--hub-ink)',
                      background: d === device ? 'var(--hub-accent-soft)' : 'transparent',
                    }}
                    onMouseEnter={(e) => {
                      if (d !== device) e.currentTarget.style.background = 'var(--hub-surface-hover)';
                    }}
                    onMouseLeave={(e) => {
                      if (d !== device) e.currentTarget.style.background = 'transparent';
                    }}
                  >
                    <span>{t(`settings.mvDevice${d.charAt(0).toUpperCase()}${d.slice(1)}`)}</span>
                    {d === device && <Check size={12} style={{ color: 'var(--hub-accent)' }} />}
                  </button>
                ))}
              </div>
            )}
          </div>
          {deviceDirty && (
            <p style={{ fontSize: 11.5, color: 'var(--hub-ink-3)', marginTop: 6 }}>
              {t('settings.mvDeviceRestartHint')}
            </p>
          )}
        </div>

          </>
        )}
        {part === 'decision' && (
          <>
        {/* ── 决策模型（独立分段）：仅模型管理——
            启用开关在决策支持页面标题旁（与 RAG 页同构）。与向量模型完全
            同构（同一套 deploy.json 契约与下载机制），仅模型根目录
            （decision/）与选择键（decision.model）不同；切换模型无需重建
            索引（决策模型无向量库），即时生效。 */}
        <div className="space-y-3">
          {/* 运行状态（决策模型）：与 RAG 运行状态行同构。 */}
          <div className="flex items-center gap-2 flex-wrap">
            <span className="hub-status" data-state={decisionRunning ? 'on' : 'off'}>
              <span
                className="hub-dot"
                style={{
                  background: decisionRunning ? 'var(--hub-ok)' : 'var(--hub-ink-3)',
                  boxShadow: decisionRunning ? '0 0 0 3px oklch(0.66 0.15 145 / 0.15)' : 'none',
                }}
              />
              <span
                style={{
                  fontSize: 12.5,
                  color: decisionRunning ? 'var(--hub-ink)' : 'var(--hub-ink-3)',
                }}
              >
                {decisionStatusText}
              </span>
            </span>
            {decisionSelecting && <Loader2 size={12} className="animate-spin text-[var(--hub-ink-3)]" />}
          </div>
          <p style={{ fontSize: 12, color: 'var(--hub-ink-3)' }}>{t('settings.decisionHint')}</p>

          {/* 模型丢失警告仅在启用时显示——未启用时下拉被 mv-disabled 置灰，
              「重新下载」不可达，此时提示只会给出无法执行的动作。丢失态由
              selectionLost 报告（decide 路径的 ready 回退会把它藏进 model）。 */}
          {decisionEnabled && decision?.selectionLost && (
            <p className="text-[12px] font-medium" style={{ color: 'var(--hub-warn, #d97706)' }}>
              {/* 目录里仍有该 size 才承诺「重新下载」——size 目录被移除时
                  下载按钮与下载源都不存在，只给可达的出路（选别的模型）。 */}
              {t(
                decisionLostInCatalog
                  ? 'settings.decisionModelMissing'
                  : 'settings.decisionModelGone',
                { model: decisionLostLabel },
              )}
            </p>
          )}

          <div className={`rounded-lg p-4 bg-gray-50 dark:bg-[var(--hub-item)] ${decisionEnabled ? '' : 'mv-disabled'}`}>
            <div className="flex items-center gap-2 mb-2">
              <BrainCircuit size={13} className="text-[var(--hub-ink-3)]" />
              <h3 className="text-[13px] font-medium flex-1" style={{ color: 'var(--hub-ink)' }}>
                <SearchText text={t('settings.decisionTitle')} />
              </h3>
            </div>
            <ModelSelector
              models={decisionModels}
              // Lost selection → keep the picker empty so the running
              // fallback model is adoptable (ModelSelector disables the
              // 使用 button on the "current" entry, which would dead-end
              // the recovery path when current ≠ persisted selection).
              currentModel={decision?.selectionLost ? null : (decision?.model ?? null)}
              modelDownload={decisionDownload}
              disabled={!decisionEnabled || decisionSelecting}
              onSelect={handleDecisionSelect}
              onDownload={(model, source) => {
                downloadDecisionModel(model, source).catch((e) =>
                  showToast(e instanceof Error ? e.message : String(e), 'error'),
                );
              }}
              onCancel={(model) => {
                cancelDecisionModelDownload(model).catch((e) =>
                  showToast(e instanceof Error ? e.message : String(e), 'error'),
                );
              }}
              onRefresh={fetchDecision}
            />
            {decisionDownload && decisionDownload.phase !== 'downloading' && (
              <p style={{ fontSize: 11.5, color: 'var(--hub-ink-3)', marginTop: 6 }}>
                {decisionDownload.phase === 'error'
                  ? decisionDownload.message || t('settings.mvDownloadFailed')
                  : decisionDownload.phase === 'cancelled'
                  ? t('settings.mvDownloadCancelled')
                  : t('settings.mvDownloadDone')}
              </p>
            )}
            {/* 与上方警告同门控 + modelReady（确有回退模型在跑）：未启用时
                动作不可达；无回退模型时「代为决策」为假——两种情形下这行
                都是失实/不可执行的指引。 */}
            {/* 运行设备（AUTO/GPU/CPU）：决策模型独立资源实例，设备设置与
                向量模型（mv.device）互不影响；保存后缓存失效、下一次决策
                即按新设备加载（无需重启）。 */}
            <div className="mt-4 pt-3 border-t" style={{ borderColor: 'var(--hub-line-2)' }}>
              <div className="flex items-center gap-2 mb-2">
                <h3 className="text-[13px] font-medium" style={{ color: 'var(--hub-ink)' }}>
                  <SearchText text={t('settings.decisionDevice')} />
                </h3>
              </div>
              <div className="relative w-full">
                <button
                  type="button"
                  disabled={!decisionEnabled}
                  onClick={() => setDecisionDeviceOpen((v) => !v)}
                  className="hub-input flex items-center gap-1.5 w-full"
                  style={{
                    height: 28,
                    fontSize: 12,
                    padding: '0 6px',
                    background: 'var(--hub-surface)',
                    color: 'var(--hub-ink)',
                    cursor: decisionEnabled ? 'pointer' : 'not-allowed',
                  }}
                >
                  <span className="flex-1 text-left truncate">
                    {t(
                      `settings.mvDevice${decisionDevice.charAt(0).toUpperCase()}${decisionDevice.slice(1)}`,
                    )}
                  </span>
                  <ChevronDown size={12} style={{ flexShrink: 0, opacity: 0.6 }} />
                </button>
                {decisionDeviceOpen && (
                  <div
                    className="absolute z-50 mt-1 rounded-lg shadow-2xl border overflow-hidden w-full"
                    style={{
                      background: 'var(--hub-surface)',
                      borderColor: 'var(--hub-line-2)',
                      maxHeight: 200,
                      overflowY: 'auto',
                    }}
                  >
                    {DEVICES.map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => {
                          setDecisionDeviceOpen(false);
                          if (d !== decisionDevice) handleDecisionDeviceChange(d);
                        }}
                        className="flex items-center justify-between w-full text-left"
                        style={{
                          padding: '6px 10px',
                          fontSize: 12.5,
                          color: d === decisionDevice ? 'var(--hub-accent)' : 'var(--hub-ink)',
                          background: d === decisionDevice ? 'var(--hub-accent-soft)' : 'transparent',
                        }}
                        onMouseEnter={(e) => {
                          if (d !== decisionDevice)
                            e.currentTarget.style.background = 'var(--hub-surface-hover)';
                        }}
                        onMouseLeave={(e) => {
                          if (d !== decisionDevice) e.currentTarget.style.background = 'transparent';
                        }}
                      >
                        <span>
                          {t(
                            `settings.mvDevice${d.charAt(0).toUpperCase()}${d.slice(1)}`,
                          )}
                        </span>
                        {d === decisionDevice && (
                          <Check size={12} style={{ color: 'var(--hub-accent)' }} />
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
            {decisionEnabled && decision?.selectionLost && decision?.modelReady && (
              <p style={{ fontSize: 11.5, color: 'var(--hub-ink-3)', marginTop: 6 }}>
                {t(
                  decisionLostInCatalog
                    ? 'settings.decisionLostHint'
                    : 'settings.decisionLostHintGone',
                )}
              </p>
            )}
          </div>
        </div>
          </>
        )}
      </div>
      )}
      {part === 'vector' && reindexConfirmOpen && (
        <ReindexDialog
          open
          mode={reindexMode}
          targetModel={models.find((m) => (m.key || m.size) === (pendingModel ?? currentModel) || m.size === (pendingModel ?? currentModel))?.label ?? pendingModel ?? currentModel ?? ''}
          smartEnabled={smartRoutingConfig.enabled}
          onClose={handleReindexCancel}
          onStart={handleStartReindex}
        />
      )}
    </div>
  );
};

/** 设置页「模型」分组的三张卡：同一状态/逻辑按 part 取用各自所需部分。 */
export const LocalModelSettingsSection: React.FC<MvSectionProps> = (props) => (
  <ModelVectorSettings part="general" {...props} />
);
export const VectorModelSection: React.FC<MvSectionProps> = (props) => (
  <ModelVectorSettings part="vector" {...props} />
);
export const DecisionModelSection: React.FC<MvSectionProps> = (props) => (
  <ModelVectorSettings part="decision" {...props} />
);
