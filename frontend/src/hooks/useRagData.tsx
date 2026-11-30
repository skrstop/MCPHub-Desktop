import React, { createContext, useContext, useState, useCallback, useRef, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { useAuth } from '@/contexts/AuthContext';
import { useSettings } from '@/contexts/SettingsContext';
import { reindexSmartRouting } from '@/services/smartRoutingService';
import { useToast } from '@/contexts/ToastContext';
import { isTauri } from '@/utils/tauriClient';
import ReindexDialog from '@/components/ReindexDialog';
import { BatchPreview, RagChunk, RagDoc, RagDocInfo, RagFolderScan, RagModelInfo, RagModelLimits, RagOcrStatus, RagPickedFile, RagSettings, RagSearchResult, RagUpdateCheck } from '@/types';
import {
  listRagDocs,
  getRagSettings,
  getRagModelLimits,
  saveRagSettings,
  deleteRagDoc,
  updateRagDoc,
  getRagDocPaged,
  getRagChunksPaged,
  uploadRagDoc,
  beginRagImportSession,
  endRagImportSession,
  pickRagFiles,
  pickRagFolder,
  openRagFileLocation,
  openRagSourceFile,
  ragToggle,
  ragStatus,
  searchRagDocs,
  setRagTags,
  reindexAllRag,
  listRagModels,
  currentRagModel,
  selectRagModel,
  downloadRagModel,
  checkRagUpdate,
  previewBatchUpdate,
  batchUpdateRagDocs,
  getOcrStatus,
} from '@/services/ragService';

/**
 * RAG data store, shared app-wide via context so the sidebar badge and the
 * RAG page stay in sync (e.g. deleting a doc updates both). Mounted once at
 * the app root (see RagDataProvider in App.tsx).
 *
 * State machine for the RAG switch:
 *   off → (toggle on) → initializing → ready ; ready → (toggle off) → off
 * The backend `rag_toggle(true)` blocks until the embedding model + vector
 * DB are ready; while it runs, `rag_status().initializing` is true and the
 * page grays out.
 */
type RagDataValue = ReturnType<typeof useRagDataState>;
const RagDataContext = createContext<RagDataValue | undefined>(undefined);

const useRagDataState = () => {
  const { smartRoutingConfig } = useSettings();
  const smartEnabled = smartRoutingConfig.enabled;
  const { t } = useTranslation();
  const { auth } = useAuth();
  const { showToast } = useToast();

  const [ragDocs, setRagDocs] = useState<RagDocInfo[]>([]);
  // 每次 fetchDocs 完成后自增。导入/删除/更新/批量更新等所有变更路径最终都会
  // 调 fetchDocs(刷新 ragDocs),但页面的真实列表走独立的后端分页查询
  // (RagPage 的 ragDocSearchPaged effect)——它无法感知 ragDocs 变化。这个
  // 版本号作为「数据已变」信号暴露出去,分页 effect 把它加入依赖即可联动刷新。
  const [docsVersion, setDocsVersion] = useState(0);
  // Total doc count across pages (fed by RagPage's paged fetch) — the global
  // ReindexDialog uses it for the confirm-stage doc count; ragDocs alone is
  // just the current page and would under-report.
  const [docCountTotal, setDocCountTotal] = useState<number | null>(null);
  const [enabled, setEnabled] = useState(false);
  // True once the real backend flag has been read at least once — consumers
  // use it to tell "known off" from "not loaded yet" (the uninitialized
  // default must not assert OFF, mirroring the decision page's tri-state).
  const [statusKnown, setStatusKnown] = useState(false);
  const [initializing, setInitializing] = useState(false);
  // Target state of an in-flight toggle ('on' | 'off' | null) so the loading
  // overlay can say "开启中" vs "关闭中" — `initializing` alone can't tell the
  // two apart (both set it true). Cleared when the toggle resolves.
  const [togglingTo, setTogglingTo] = useState<'on' | 'off' | null>(null);
  // True while switching the embedding model (selectModel). Distinct from
  // `initializing` (toggle on/off) so the switch can show "切换中" instead of
  // "开启中". Either flag grays out the page.
  const [switchingModel, setSwitchingModel] = useState(false);
  const [settings, setSettings] = useState<RagSettings>({ vectorWeight: 0.9, keywordWeight: 0.1, maxResults: 20, scoreThreshold: 0.65, chunkSize: 0, chunkOverlap: 0, autoUpdateEnabled: true, autoUpdateIntervalSecs: 300, docLoadChunkKb: 200, sourceSyncAddEnabled: false, sourceSyncRemoveEnabled: true, historyRetention: 3 });
  const [modelLimits, setModelLimits] = useState<RagModelLimits>({ maxContext: 2048 });
  const [viewedDoc, setViewedDoc] = useState<RagDoc | null>(null);
  const [viewLoading, setViewLoading] = useState(false);
  // True while a "load more" page of the viewed doc's content is fetching
  // (drives the spinner on the View dialog's load-more button).
  const [viewMoreLoading, setViewMoreLoading] = useState(false);
  // "View chunks" dialog: the doc whose chunks are shown + the loaded chunks +
  // a loading flag while fetching (RAG must be enabled to read lancedb).
  // Chunks load in pages (5 at a time); `chunksTotal` is the backend-reported
  // full count so the UI knows when to stop auto-loading on scroll.
  const [chunksDoc, setChunksDoc] = useState<RagDocInfo | null>(null);
  const [chunksList, setChunksList] = useState<RagChunk[]>([]);
  const [chunksTotal, setChunksTotal] = useState(0);
  const [chunksLoading, setChunksLoading] = useState(false);
  // True while the next chunks page is fetching (scroll-to-bottom auto-load).
  const [chunksMoreLoading, setChunksMoreLoading] = useState(false);
  const [searchResults, setSearchResults] = useState<RagSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ current: number; total: number; name: string } | null>(null);
  // Elapsed-time tracking for the import overlay: `startedAt` = batch start
  // (total elapsed), `fileStartedAt` = current file's start (per-file elapsed),
  // `fileSize` = current file's byte size (drives the "large file" hint).
  // `tick` re-renders once per second so the mm:ss labels advance. Set by
  // `upload`/`updateDoc`/`reindexAll`; cleared in their finally blocks.
  const [uploadTiming, setUploadTiming] = useState<{
    startedAt: number;
    fileStartedAt: number;
    fileSize: number;
    tick: number;
  } | null>(null);
  // One re-render per second while the overlay is up, so elapsed labels tick.
  // Interval lives only while `uploadTiming` is non-null (no timers otherwise).
  useEffect(() => {
    if (!uploadTiming) return;
    const id = window.setInterval(() => {
      // prev 为 null 的分支不可达：interval 仅在 uploadTiming 非空时存在
      /* v8 ignore next */
      setUploadTiming((prev) => (prev ? { ...prev, tick: prev.tick + 1 } : prev));
    }, 1000);
    return () => window.clearInterval(id);
  }, [uploadTiming !== null]);
  // Per-document (character-based) progress, updated from the backend's
  // `rag://upload-progress` event during indexing. `null` outside an upload;
  // the UI shows it as a SECOND bar under the per-file bar. `charsDone` is the
  // number of document characters embedded so far, `charsTotal` the whole doc.
  // `chunksDone`/`chunksTotal` drive a THIRD bar (chunk-level); total is 0
  // while still chunking (count unknown) and the UI hides the bar then.
  // `chunkingDone`/`chunkingTotal` fill the "分片中…" row during the chunking
  // phase (chars scanned by the chunker, per code AST partition).
  const [charProgress, setCharProgress] = useState<{
    name: string;
    charsDone: number;
    charsTotal: number;
    chunksDone: number;
    chunksTotal: number;
    chunkingDone: number;
    chunkingTotal: number;
  } | null>(null);
  // True while a model-swap-triggered reindex of all docs is running. The
  // upload overlay is reused (same bars); `reindexing` just switches the
  // title text from "uploading" to "reindexing".
  const [reindexing, setReindexing] = useState(false);
  // True while a single-doc update (updateDoc) is re-embedding — reuses the
  // upload overlay (same bars) but switches the title text to "updating".
  const [updatingDoc, setUpdatingDoc] = useState(false);
  // When a model swap changes the embedding dim, the backend recreates the
  // vector table (old embeddings gone). The confirm dialog gates the switch:
  // picking a model only PARKS the choice (`pendingModel`); the actual
  // switch + re-embed runs on 开始重载 (`startReindex`); cancel drops the
  // parked choice with zero side effects.
  const [reindexConfirm, setReindexConfirm] = useState(false);
  // Startup model-mismatch check: fire the reload prompt at most once per
  // session (syncStatus + the initializing poll both inspect needsReindex;
  // without the latch a dismiss during the polling window would re-pop).
  const startupReindexPromptedRef = useRef(false);
  // Model selection: available sizes (dropdown), the current size, and the
  // download progress for a size being fetched via its download.url.
  const [models, setModels] = useState<RagModelInfo[]>([]);
  const [currentModel, setCurrentModel] = useState<string | null>(null);
  const [modelDownload, setModelDownload] = useState<{
    size: string;
    phase: string;
    downloaded: number;
    total: number;
    percent: number;
    speed: number;
    eta: number;
    fileCurrent: number;
    fileTotal: number;
    message?: string;
  } | null>(null);
  // Batch-update progress: emitted by the backend's `rag://batch-update-progress`
  // event during the async re-index pass. `batchUpdateRunning` is true while the
  // pass is in flight (drives the header button's "查看进度" + spinner). The
  // progress dialog reads `batchProgress` + `charProgress` for the two bars.
  // phase: "checking" | "reindexing" | "done" | "error" (error = the batch task
  // itself failed early, e.g. files_dir/read_dir error; the dialog shows the
  // failure state instead of a green "complete" checkmark).
  const [batchUpdateRunning, setBatchUpdateRunning] = useState(false);
  // OCR-missing dialog: set when an import fails with the `OCR_MISSING:`
  // sentinel (standalone image import on Linux without tesseract). The page
  // renders the install-command dialog; dismissed on close.
  const [ocrMissing, setOcrMissing] = useState<RagOcrStatus | null>(null);
  const dismissOcrMissing = useCallback(() => setOcrMissing(null), []);
  // Shared detector: true if `err` carries the OCR_MISSING sentinel —
  // fetches the platform status and opens the dialog. Returns false when the
  // error is something else (caller falls back to its toast).
  const reportOcrMissingIf = useCallback(async (err: unknown): Promise<boolean> => {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.startsWith('OCR_MISSING')) return false;
    try {
      const status = await getOcrStatus();
      if (mounted.current) setOcrMissing(status);
    } catch {
      // Status probe failed — still surface the dialog with a minimal stub.
      if (mounted.current) {
        setOcrMissing({ available: false, platform: 'linux', distro: null, engine: 'tesseract', missingLangs: [] });
      }
    }
    return true;
  }, []);
  const [batchProgress, setBatchProgress] = useState<{
    current: number;
    total: number;
    name: string;
    phase: 'checking' | 'sync' | 'reindexing' | 'done' | 'error';
  } | null>(null);
  // Batch-update elapsed timing: `startedAt` = when the FIRST progress event of
  // the current pass arrived (works for both the manual button and the timed
  // auto-update — neither the dialog nor the hook initiated the auto pass, so
  // the event itself is the only reliable start signal). `fileStartedAt` =
  // when the current doc's first event arrived (per-doc elapsed); `name` tracks
  // the doc the clock is for (a name change resets it). `tick` bumps once per
  // second to re-render the mm:ss labels. Lives HERE (hook level), not in the
  // dialog component: the dialog can be closed/reopened mid-pass and must NOT
  // reset the clock on remount. Cleared on terminal phases (done/error).
  const [batchTiming, setBatchTiming] = useState<{
    startedAt: number;
    fileStartedAt: number;
    name: string;
    tick: number;
  } | null>(null);
  // Per-second tick for the batch dialog's elapsed labels. Lives only while
  // `batchTiming` is non-null (a pass is in flight).
  useEffect(() => {
    if (!batchTiming) return;
    const id = window.setInterval(() => {
      // prev 为 null 的分支不可达：interval 仅在 batchTiming 非空时存在
      /* v8 ignore next */
      setBatchTiming((prev) => (prev ? { ...prev, tick: prev.tick + 1 } : prev));
    }, 1000);
    return () => window.clearInterval(id);
  }, [batchTiming !== null]);
  const mounted = useRef(true);

  const fetchDocs = useCallback(async () => {
    try {
      const data = await listRagDocs();
      if (mounted.current) {
        setRagDocs(data);
        setDocsVersion((v) => v + 1);
      }
    } catch {
      if (mounted.current) setRagDocs([]);
    }
  }, []);

  // Refresh the model-size dropdown + the current selection.
  const fetchModels = useCallback(async () => {
    try {
      const [list, cur] = await Promise.all([listRagModels(), currentRagModel()]);
      if (!mounted.current) return;
      setModels(list);
      if (cur) {
        setCurrentModel(cur);
      } else if (list.length > 0) {
        // Never selected before - default to the size whose deploy.json has
        // "default": true (and is ready), else the first ready size. UI-only:
        // the backend persists the default on next `start`. Prevents the
        // dropdown from showing a blank placeholder on first run.
        const fallback = list.find((m) => m.default && m.ready) ?? list.find((m) => m.ready);
        setCurrentModel(fallback ? fallback.size : null);
      } else {
        setCurrentModel(null);
      }
    } catch {
      if (mounted.current) setModels([]);
    }
  }, []);

  const fetchSettings = useCallback(async () => {
    try {
      const s = await getRagSettings();
      if (mounted.current) setSettings(s);
    } catch {
      // keep defaults
    }
  }, []);

  // Model context window (tokens) - caps the chunk_size input in the UI.
  const fetchModelLimits = useCallback(async () => {
    try {
      const m = await getRagModelLimits();
      if (mounted.current) setModelLimits(m);
    } catch {
      // keep default 2048
    }
  }, []);

  // Sync status from the backend on mount (in case RAG was already on).
  const syncStatus = useCallback(async () => {
    try {
      const st = await ragStatus();
      if (mounted.current) {
        setEnabled(st.enabled);
        setStatusKnown(true);
        setInitializing(st.initializing);
        // Startup check: the loaded model differs from the one that built the
        // vector index (rag.indexedModel) — prompt the reload dialog, same as
        // the post-toggle needsReindex prompt. Mode 'reload' (NOT the default
        // 'switch'): no model change is happening, so the dialog must show
        // reload copy and the cancel button must not claim to revert a model.
        if (st.enabled && st.needsReindex && !startupReindexPromptedRef.current) {
          startupReindexPromptedRef.current = true;
          setReindexMode('reload');
          setReindexScope('both');
          setReindexConfirm(true);
        }
      }
    } catch {
      // ignore
    }
  }, []);

  // Clear state while unauthenticated.
  useEffect(() => {
    if (auth.loading || auth.isAuthenticated) return;
    setRagDocs([]);
    setEnabled(false);
    setStatusKnown(false);
    setInitializing(false);
  }, [auth.loading, auth.isAuthenticated]);

  useEffect(() => {
    mounted.current = true;
    if (auth.loading || !auth.isAuthenticated) return;
    fetchDocs();
    fetchSettings();
    fetchModelLimits();
    fetchModels();
    syncStatus();
    return () => {
      mounted.current = false;
    };
  }, [auth.loading, auth.isAuthenticated, fetchDocs, fetchSettings, fetchModelLimits, fetchModels, syncStatus]);

  // Listen for per-document (character-based) progress events from the
  // backend during indexing. The backend emits one event per embedding batch
  // (`rag://upload-progress`); we update the second progress bar in the upload
  // overlay. Cleared when an upload starts/ends (see `upload`).
  useEffect(() => {
    if (!isTauri()) return;
    let unlistenUpload: UnlistenFn | undefined;
    let unlistenReindex: UnlistenFn | undefined;
    let unlistenDownload: UnlistenFn | undefined;
    let unlistenInvalidated: (() => void) | undefined;
    let unlistenBatch: UnlistenFn | undefined;
    let cancelled = false;
    listen<{ name: string; charsDone: number; charsTotal: number; chunksDone?: number; chunksTotal?: number; chunkingDone?: number; chunkingTotal?: number }>('rag://upload-progress', (event) => {
      const p = event.payload;
      if (!p || !mounted.current) return;
      setCharProgress({
        name: p.name,
        charsDone: p.charsDone,
        charsTotal: p.charsTotal,
        chunksDone: p.chunksDone ?? 0,
        chunksTotal: p.chunksTotal ?? 0,
        chunkingDone: p.chunkingDone ?? 0,
        chunkingTotal: p.chunkingTotal ?? 0,
      });
    }).then((un) => {
      if (cancelled) un();
      else unlistenUpload = un;
    });

    // File-level progress during `reindex_all` (model-swap reindex). Drives
    // the SAME `uploadProgress` state as imports so the upload overlay reuses
    // unchanged; only the title text differs (see `reindexing`).
    listen<{ current: number; total: number; name: string }>('rag://reindex-progress', (event) => {
      const p = event.payload;
      if (!p || !mounted.current) return;
      setUploadProgress({ current: p.current, total: p.total, name: p.name });
    }).then((un) => {
      if (cancelled) un();
      else unlistenReindex = un;
    });

    // Batch-update progress: the backend emits one event per doc (checking /
    // reindexing phases) + a final "done" (or "error" on early failure). Drives
    // the batch-progress dialog's file-level bar; the char-level sub-bar reuses
    // `rag://upload-progress` above (reindex_doc emits it). On either terminal
    // phase we clear the running flag + refetch the doc list (chunk counts /
    // version / md5 changed; on error a partial pass may still have changed
    // some docs).
    //
    // Any non-terminal event also SETS the running flag: the backend's timed
    // auto-update pass emits the same events without the frontend having
    // initiated it, and the header button must flip to "查看进度" for that
    // pass too (manual + auto share one state).
    listen<{ current: number; total: number; name: string; phase: string }>(
      'rag://batch-update-progress',
      (event) => {
        const p = event.payload;
        if (!p || !mounted.current) return;
        const phase =
          p.phase === 'checking' || p.phase === 'sync' || p.phase === 'reindexing' || p.phase === 'done' || p.phase === 'error'
            ? (p.phase as 'checking' | 'sync' | 'reindexing' | 'done' | 'error')
            : 'checking';
        setBatchProgress({ current: p.current, total: p.total, name: p.name, phase });
        // Elapsed timing: the FIRST event of a pass starts the batch clock;
        // a doc-name change (or the pass's very first event) starts the
        // per-doc clock. Cleared on terminal phases. Event-driven so the
        // timed auto-update (which no frontend code initiated) is timed too.
        setBatchTiming((prev) => {
          if (phase === 'done' || phase === 'error') return null;
          if (!prev) return { startedAt: Date.now(), fileStartedAt: Date.now(), name: p.name, tick: 0 };
          if (p.name && p.name !== prev.name) {
            return { ...prev, fileStartedAt: Date.now(), name: p.name };
          }
          return prev;
        });
        if (phase === 'done' || phase === 'error') {
          // Both terminal phases clear the running flag. On either terminal
          // phase we also refetch the doc list: "done" because chunk counts /
          // versions / md5 changed, "error" because a partially-applied pass
          // (some docs re-indexed before the failure) still changed state and
          // the list must not stay stale. The original code skipped the refetch
          // on error, which left the list out of sync after a failed batch.
          setBatchUpdateRunning(false);
          // Slight delay on "done" so the "完成" state is visible before the
          // dialog clears. On "error" refetch immediately (no success state to
          // hold the dialog open for). `mounted.current` guards the unmount
          // race; the fetch itself is best-effort (fetchDocs swallows).
          const delay = phase === 'done' ? 600 : 0;
          setTimeout(() => {
            if (mounted.current) fetchDocs();
          }, delay);
        } else {
          // An in-flight pass (manual OR the timed auto-update): the button
          // shows "查看进度" so the user can open the shared progress dialog.
          setBatchUpdateRunning(true);
        }
      },
    ).then((un) => {
      if (cancelled) un();
      else unlistenBatch = un;
    });

    // Backend nudge: the timed auto-update's IDLE pass found docs whose
    // original vanished (nothing to update/import/remove, so no progress
    // events were emitted). The "原始丢失" badge is computed at list time —
    // refetch the list so it appears without a manual page refresh. List-only
    // refresh: no dialog, no button state.
    listen<number>('rag://docs-invalidated', () => {
      if (mounted.current) fetchDocs();
    }).then((un) => {
      if (cancelled) un();
      else unlistenInvalidated = un;
    });

    // Model download progress (download.url -> .zip extract). Drives the
    // download sub-button's progress bar + the "done" state that flips a size
    // from downloadable to ready.
    listen<{
      size: string;
      kind?: string;
      phase: string;
      downloaded: number;
      total: number;
      percent: number;
      speed: number;
      eta: number;
      fileCurrent: number;
      fileTotal: number;
      message?: string;
    }>('rag://model-download', (event) => {
      const p = event.payload;
      if (!p || !mounted.current) return;
      // Shared event bus: ignore decision-kind downloads (absent kind =
      // legacy payload → embedding).
      if (p.kind === 'decision') return;
      const snapshot = { ...p };
      setModelDownload(snapshot);
      if (p.phase === 'done' || p.phase === 'error' || p.phase === 'cancelled') {
        // Refresh the model list so the downloaded size becomes "ready" /
        // selectable. Terminal snapshots clear shortly after — but ONLY if
        // the state still holds THIS snapshot (a new download within the
        // window keeps its own progress bar). RagPage renders no terminal
        // badge of its own, so the timed clear applies to all three phases.
        fetchModels();
        setTimeout(() => {
          if (mounted.current) setModelDownload((c) => (c === snapshot ? null : c));
        }, 1500);
      }
    }).then((un) => {
      if (cancelled) un();
      else unlistenDownload = un;
    });

    return () => {
      cancelled = true;
      unlistenUpload?.();
      unlistenReindex?.();
      unlistenDownload?.();
      unlistenBatch?.();
      unlistenInvalidated?.();
    };
  }, [fetchModels]);

  // While the backend is initializing (e.g. auto-start on boot after restart),
  // poll rag_status until it settles, so the switch transitions out of
  // "opening" without a manual refresh.
  useEffect(() => {
    if (!initializing) return;
    const id = window.setInterval(async () => {
      try {
        const st = await ragStatus();
        if (mounted.current) {
          setEnabled(st.enabled);
          setStatusKnown(true);
          setInitializing(st.initializing);
          // Auto-start on boot settles here (initializing → ready): apply the
          // same startup model-mismatch prompt as syncStatus (mode 'reload' —
          // see syncStatus comment).
          if (!st.initializing && st.enabled && st.needsReindex && !startupReindexPromptedRef.current) {
            startupReindexPromptedRef.current = true;
            setReindexMode('reload');
            setReindexScope('both');
            setReindexConfirm(true);
          }
        }
      } catch {
        // ignore
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [initializing]);

  // Re-embed every doc with the currently-loaded model, after a model swap
  // recreated the vector table (different embedding dim). Reuses the upload
  // overlay (same bars) — the backend emits `rag://reindex-progress`
  // (file-level) and `rag://upload-progress` (char-level) per doc. Triggered
  // automatically from `toggleEnabled` when `status.needsReindex` is set.
  const reindexAll = useCallback(async (): Promise<void> => {
    console.log('[RAG] reindexAll: start (uploading=true, overlay should show)');
    setReindexing(true);
    setUploading(true);
    setUploadProgress({ current: 0, total: 0, name: '' });
    setCharProgress(null);
    const startedAt = Date.now();
    setUploadTiming({ startedAt, fileStartedAt: startedAt, fileSize: 0, tick: 0 });
    try {
      const done = await reindexAllRag();
      console.log('[RAG] reindexAll: backend returned', done);
      await fetchDocs();
      // Success toast gives explicit feedback even if the progress overlay
      // flashed too briefly to notice (few/small docs, fast GPU, or per-doc
      // embed failures swallowed by the backend's match).
      showToast(t('pages.rag.reindexDone', { count: done }), 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('pages.rag.reindexFailed'), 'error');
      console.error('[RAG] reindex failed', err);
    } finally {
      if (mounted.current) {
        setReindexing(false);
        setUploading(false);
        setUploadProgress(null);
        setCharProgress(null);
        setUploadTiming(null);
      }
    }
  }, [fetchDocs, t, showToast]);

  // Model picked in the selector: DO NOT switch yet — park the choice and
  // open the confirm dialog. The switch itself happens in `startReindex`
  // (开始重载); cancel just drops the parked choice (no backend call, no
  // visible switch).
  const [pendingModel, setPendingModel] = useState<string | null>(null);
  // Dialog copy mode: 'switch' (model swap) vs 'reload' (plain re-embed with
  // the current model). Drives the shared ReindexDialog's lead/done text.
  const [reindexMode, setReindexMode] = useState<'switch' | 'reload'>('switch');
  // Which rows/work the reload covers: 'rag' (RAG page entry), 'smart'
  // (Smart Routing entry), 'both' (model swap). Drives the dialog's rows and
  // which reindex calls startReindex performs.
  const [reindexScope, setReindexScope] = useState<'both' | 'rag' | 'smart'>('both');

  // dialog 开始重载: perform the model switch, then (only when the backend
  // says the old embeddings are invalid) the doc re-embed + smart reload.
  // Returns 'reindexed' (dialog shows done) or 'clean' (nothing to reload —
  // dialog closes; a success toast is shown here).
  const startReindex = useCallback(async (): Promise<'reindexed' | 'clean'> => {
    const size = pendingModel;
    setPendingModel(null);
    // The "切换中" overlay is only for an actual model switch — a plain
    // reload (no pendingModel) must not trigger it (the dialog shows progress).
    if (size) setSwitchingModel(true);
    try {
      if (size) {
        const st = await selectRagModel(size);
        if (!mounted.current) return 'clean';
        setCurrentModel(size);
        setEnabled(st.enabled);
        setStatusKnown(true);
        setInitializing(st.initializing);
        if (st.enabled) fetchModelLimits();
        if (!st.needsReindex) {
          setReindexConfirm(false);
          showToast(t('pages.rag.modelSelected', { name: `model_${size}` }), 'success');
          return 'clean';
        }
      }
      // Scope-driven work: model swap = both; plain reload = entry point only
      // (RAG page reloads docs, Smart Routing entry reloads the index).
      const scope = reindexMode === 'reload' ? reindexScope : 'both';
      if (scope === 'both' || scope === 'rag') {
        await reindexAll();
      }
      if (smartEnabled && (scope === 'both' || scope === 'smart')) {
        await reindexSmartRouting();
      }
      return 'reindexed';
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('pages.rag.modelSelectFailed'), 'error');
      setReindexConfirm(false);
      return 'clean';
    } finally {
      if (mounted.current) setSwitchingModel(false);
    }
  }, [pendingModel, reindexMode, reindexScope, reindexAll, smartEnabled, fetchModelLimits, t, showToast]);

  // Plain dismiss (cancel button or 完成 button): close the dialog and drop
  // the parked model choice. NO backend call — nothing visibly changes.
  const dismissReindex = useCallback(() => {
    setReindexConfirm(false);
    setPendingModel(null);
    setReindexMode('switch');
  }, []);

  // Model picked in the selector: park the choice and open the confirm
  // dialog. NO switch happens here — the switch (backend call) runs in
  // `startReindex` when the user clicks 开始重载; cancel just drops the
  // parked choice with zero side effects.
  const selectModel = useCallback(
    async (size: string) => {
      const m = models.find((x) => x.size === size);
      if (!m || !m.ready) {
        showToast(t('pages.rag.modelNotReady'), 'error');
        return;
      }
      if (size === currentModel) return;
      setPendingModel(size);
      setReindexMode('switch');
      setReindexConfirm(true);
    },
    [models, currentModel, t, showToast],
  );

  // Plain data reload (RAG page 重新载入 button / Settings model card):
  // opens the SAME dialog in 'reload' mode — no model switch, the current
  // model re-embeds everything. `startReindex` skips the switch block when
  // `pendingModel` is null, so no extra branching is needed.
  const requestReload = useCallback((scope: 'rag' | 'smart' | 'both' = 'rag') => {
    setPendingModel(null);
    setReindexMode('reload');
    setReindexScope(scope);
    setReindexConfirm(true);
  }, []);

  // Download a not-yet-ready model size via its download.url. The backend
  // streams the .zip + extracts, emitting `rag://model-download` progress
  // (handled by the listener above). On success the listener refreshes the
  // model list (size becomes "ready").
  const downloadModel = useCallback(
    async (size: string) => {
      setModelDownload({ size, phase: 'downloading', downloaded: 0, total: 0, percent: 0, speed: 0, eta: 0, fileCurrent: 0, fileTotal: 0 });
      try {
        await downloadRagModel(size);
      } catch (err) {
        if (mounted.current) setModelDownload(null);
        showToast(err instanceof Error ? err.message : t('pages.rag.modelDownloadFailed'), 'error');
      }
    },
    [t, showToast],
  );

  // Toggle RAG on/off via the backend (blocks until ready on enable). Sets
  // `initializing` optimistically so the page grays out immediately.
  const toggleEnabled = useCallback(
    async (next: boolean) => {
      if (next === enabled) return;
      setInitializing(true);
      setTogglingTo(next ? 'on' : 'off');
      try {
        const st = await ragToggle(next);
        if (mounted.current) {
          setEnabled(st.enabled);
          setStatusKnown(true);
          setInitializing(st.initializing);
          setTogglingTo(null);
          // After a successful enable the model is freshly loaded from disk -
          // re-read its context window so the chunk_size max reflects the
          // CURRENT model (the bound can change if the model files were
          // swapped, e.g. for a different context length).
          if (st.enabled) fetchModelLimits();
          // If the model swap recreated the table (embedding dim changed),
          // prompt the user before re-embedding. Always prompt (even 0 docs):
          // the dialog also reloads the Smart Routing index.
          if (st.enabled && st.needsReindex) setReindexConfirm(true);
        }
      } catch (err) {
        // revert on error
        if (mounted.current) {
          setEnabled(false);
          setInitializing(false);
          setTogglingTo(null);
        }
        throw err;
      }
    },
    [enabled, ragDocs, fetchModelLimits],
  );

  const upload = useCallback(
    async (files: RagPickedFile[], tags: string[] = [], method: 'symlink' | 'copy' = 'symlink') => {
      if (files.length === 0) return { success: 0, failed: 0 };
      setUploading(true);
      setUploadProgress({ current: 0, total: files.length, name: files[0].name });
      const batchStart = Date.now();
      setUploadTiming({ startedAt: batchStart, fileStartedAt: batchStart, fileSize: files[0].size ?? 0, tick: 0 });
      // Reset the per-document bar at the start of each batch; the backend
      // emits fresh events as each file is indexed.
      setCharProgress(null);
      let success = 0;
      let failed = 0;
      // Aggregate failure reasons instead of toasting per file — a 100-file
      // batch must not flood the screen. Toast shows a summary (first few
      // distinct reasons + totals) at the end; full details go to console.
      const failureLines: string[] = [];
      let ocrMissingShown = false;
      // Window closed mid-import: the backend emits rag://import-cancel-requested
      // so the loop stops at the next file boundary. Only the files that
      // actually finished importing stay in the doc list; the rest are NOT
      // imported (closing the window mid-import means "cancel the remainder",
      // not "keep importing in the hidden tray webview").
      let importCancelled = false;
      let unlistenImportCancel: UnlistenFn | undefined;
      try {
        // Register the cancel listener BEFORE opening the session — the
        // close-to-tray handler only emits while a session is active, so
        // this ordering guarantees no emitted event can fall into a gap
        // before the listener exists.
        if (isTauri()) {
          unlistenImportCancel = await listen('rag://import-cancel-requested', () => {
            importCancelled = true;
          });
        }
        // Session bracket: while active the backend defers git refreshes +
        // the auto-update tick (no persistent-clone swap racing per-file
        // imports, no source-sync importing the files this loop handles).
        // Best-effort: a bracket failure (e.g. web dev mode) must not break
        // the actual import.
        await beginRagImportSession().catch((e) =>
          console.warn('[RAG] begin import session failed:', e),
        );
        for (let i = 0; i < files.length; i++) {
          if (!mounted.current || importCancelled) break;
          setUploadProgress({ current: i, total: files.length, name: files[i].name });
          // prev 为 null 的分支不可达：循环前已 setUploadTiming 且循环内不清空
          /* v8 ignore next */
          setUploadTiming((prev) =>
            prev ? { ...prev, fileStartedAt: Date.now(), fileSize: files[i].size ?? 0 } : prev,
          );
          // Drop the previous file's char progress so the second bar restarts
          // from 0 for the next file (the backend pushes the new file's events
          // once its embedding begins).
          setCharProgress({ name: files[i].name, charsDone: 0, charsTotal: 0, chunksDone: 0, chunksTotal: 0, chunkingDone: 0, chunkingTotal: 0 });
          try {
            await uploadRagDoc(files[i].path, tags, method, files[i].source);
            success++;
          } catch (err) {
            failed++;
            if (!mounted.current) break;
            const msg = err instanceof Error ? err.message : String(err);
            if (msg.startsWith('OCR_MISSING')) {
              // No OCR engine on this platform -> dialog with install
              // commands (once per batch, not per file).
              if (!ocrMissingShown) {
                ocrMissingShown = true;
                await reportOcrMissingIf(err);
              }
            } else if (msg.startsWith('UNSUPPORTED_FORMAT')) {
              failureLines.push(`${files[i].name}: ${msg.replace('UNSUPPORTED_FORMAT:', '').trim()}`);
            } else if (msg.startsWith('EXTRACT_FAILED')) {
              // Supported document kind but extraction produced nothing
              // usable — keep the backend's concrete reason (e.g. scanned
              // PDF without a text layer).
              const reason = msg.split(':').slice(1).join(':').trim();
              failureLines.push(`${files[i].name}: ${reason}`);
            } else {
              failureLines.push(`${files[i].name}: ${msg}`);
            }
            console.error('[RAG] upload failed for', files[i].name, err);
          }
        }
        setUploadProgress({ current: files.length, total: files.length, name: '' });
        if (importCancelled) {
          console.log(
            `[RAG] import cancelled by window close — ${success} of ${files.length} file(s) imported; the rest were skipped`,
          );
        }
        await fetchDocs();
        if (failed > 0) {
          const MAX_LINES = 5;
          const shown = failureLines.slice(0, MAX_LINES).join('\n');
          const more =
            failureLines.length > MAX_LINES
              ? `\n…${t('pages.rag.andMoreFailures', { count: failureLines.length - MAX_LINES })}`
              : '';
          showToast(
            `${t('pages.rag.uploadSummary', { success, failed })}\n${shown}${more}`,
            'error',
          );
        }
      } finally {
        unlistenImportCancel?.();
        if (mounted.current) {
          setUploading(false);
          setUploadProgress(null);
          setCharProgress(null);
          setUploadTiming(null);
        }
        // Always end the session, even on cancel/error — a leaked session
        // would block git refreshes + auto-update ticks until app restart.
        // Awaited LAST so a new upload() starting right after this finally
        // cannot race its begin past this end.
        await endRagImportSession().catch((e) => console.warn('[RAG] end import session failed:', e));
      }
      return { success, failed };
    },
    [fetchDocs, reportOcrMissingIf],
  );

  const pickFiles = useCallback(async (): Promise<RagPickedFile[]> => {
    try {
      return await pickRagFiles();
    } catch {
      return [];
    }
  }, []);

  // Pick a folder: the backend opens the OS folder picker and scans the
  // folder — immediate file children only when `recursive` is false, all
  // descendant dirs when true (dev dirs / hidden entries / symlinks skipped,
  // 500-file cap). Returns a grouped result the Upload dialog renders as a
  // tree; multi-file picks are folded into the same shape by the page.
  const pickFolder = useCallback(async (recursive: boolean): Promise<RagFolderScan> => {
    try {
      return await pickRagFolder(recursive);
    } catch {
      return { root: '', skippedDirs: 0, skippedFiles: 0, groups: [], truncated: false };
    }
  }, []);

  // Update an existing document in place. `mode`:
  //   'original' -> re-read the recorded original_path + re-index (the "from
  //                original" button). filePath is ignored.
  //   'file'     -> read a freshly-picked filePath + overwrite (the "manual
  //                upload" button); it becomes the recorded original_path.
  // Drives the SAME upload-progress overlay as `upload` (file-level 1/1 + the
  // backend's `rag://upload-progress` char-level events emitted from
  // reindex_doc), so the user sees both progress bars. Requires RAG enabled.
  const updateDoc = useCallback(
    async (id: string, name: string, opts: { mode: 'original' | 'file'; filePath?: string }) => {
      setUploading(true);
      setUpdatingDoc(true);
      setUploadProgress({ current: 0, total: 1, name });
      setCharProgress({ name, charsDone: 0, charsTotal: 0, chunksDone: 0, chunksTotal: 0, chunkingDone: 0, chunkingTotal: 0 });
      const startedAt = Date.now();
      setUploadTiming({ startedAt, fileStartedAt: startedAt, fileSize: 0, tick: 0 });
      // Import-session bracket (same as batch upload): while a single-doc
      // update runs, the backend defers git refreshes + the auto-update tick.
      // Without this, the 60s auto tick's git re-clone (~60s+ of network/CPU)
      // races the update's chunking + embedding and stretches it severalfold
      // (measured: a 37s chunk+embed took 5min with clones interleaved).
      await beginRagImportSession().catch((e) =>
        console.warn('[RAG] begin import session (update) failed:', e),
      );
      try {
        await updateRagDoc(id, opts);
        setUploadProgress({ current: 1, total: 1, name });
      } finally {
        setUploading(false);
        setUpdatingDoc(false);
        setUploadProgress(null);
        setCharProgress(null);
        setUploadTiming(null);
        // Always end the session, even on error (same rationale as upload).
        await endRagImportSession().catch((e) =>
          console.warn('[RAG] end import session (update) failed:', e),
        );
        // Refresh in `finally` regardless of success: the backend re-index
        // (reindex_doc) returns once chunks are re-embedded, and even on error
        // the on-disk meta/version may have partially changed. Without this, a
        // thrown update (error swallowed into {success:false} by apiRequest ->
        // updateRagDoc re-throws) left the row showing the old version/md5,
        // which is the "file list doesn't update after single update" symptom.
        await fetchDocs();
      }
    },
    [fetchDocs],
  );

  // Single-doc update check: classify the recorded original's state so the
  // UpdateDialog renders the right branch. Cheap (one md5, no embedding).
  const checkUpdate = useCallback(async (id: string): Promise<RagUpdateCheck> => {
    return await checkRagUpdate(id);
  }, []);

  // Batch-update preview: aggregate counts for the confirm dialog. No embedding.
  const getBatchPreview = useCallback(async (): Promise<BatchPreview> => {
    return await previewBatchUpdate();
  }, []);

  // Start the background batch update. Returns immediately; progress arrives
  // via `rag://batch-update-progress` (consumed by the listener below). The
  // header button flips to "查看进度" + spinner while `batchUpdateRunning` is
  // true; re-clicking just re-opens the progress dialog (no re-trigger — the
  // backend CAS-guards, and the frontend short-circuits).
  const batchUpdate = useCallback(async () => {
    if (batchUpdateRunning) return;
    setBatchUpdateRunning(true);
    setBatchProgress({ current: 0, total: 0, name: '', phase: 'checking' });
    const startedAt = Date.now();
    setBatchTiming({ startedAt, fileStartedAt: startedAt, name: '', tick: 0 });
    try {
      await batchUpdateRagDocs();
    } catch (err) {
      if (mounted.current) {
        setBatchUpdateRunning(false);
        setBatchTiming(null);
      }
      throw err;
    }
  }, [batchUpdateRunning]);

  const remove = useCallback(
    async (id: string) => {
      // Refresh in `finally` regardless of success: the backend delete_doc
      // returns once the doc's vectors are removed (the slow lancedb Prune now
      // runs deferred in the background), so even on error the on-disk state
      // may have partially changed and the list should be re-read. Without this
      // a thrown delete (error swallowed into {success:false} by apiRequest ->
      // deleteRagDoc re-throws) would skip fetchDocs and the row would linger.
      try {
        await deleteRagDoc(id);
      } finally {
        await fetchDocs();
      }
    },
    [fetchDocs],
  );

  // Batch delete: delete each doc by id, then refresh the list once. Each
  // delete also reclaims lancedb vectors on the backend (the Prune is deduped
  // + deferred, so a 50-doc burst prunes once, not 50× — see delete_doc).
  //
  // Tolerates per-item failures: one bad id (e.g. meta already gone, or a
  // transient lock error) must NOT abort the remaining deletes AND skip the
  // final refresh (which left the list stale — the original symptom). Each
  // failure is collected + re-thrown AFTER the refresh so the caller can still
  // surface an error toast, but the list always reflects what actually got
  // deleted.
  const removeMany = useCallback(
    async (ids: string[]) => {
      const failures: string[] = [];
      try {
        for (const id of ids) {
          try {
            await deleteRagDoc(id);
          } catch (e) {
            failures.push(`${id}: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
      } finally {
        // Always refresh: even if every delete threw, a prior partial delete
        // (the IPC returned {success:false} but the backend had already
        // removed the .meta) means the list is stale.
        await fetchDocs();
      }
      if (failures.length > 0) {
        throw new Error(`Failed to delete ${failures.length} of ${ids.length} doc(s): ${failures.join('; ')}`);
      }
    },
    [fetchDocs],
  );

  // Open the View dialog with the FIRST page of the doc's content (paged by
  // the user's docLoadChunkKb setting — limitBytes 0 lets the backend apply
  // it). Further pages come from `loadMoreView` until truncated=false.
  const view = useCallback(async (id: string) => {
    setViewLoading(true);
    try {
      const doc = await getRagDocPaged(id, 0, 0);
      setViewedDoc(doc);
    } finally {
      setViewLoading(false);
    }
  }, []);

  // Fetch the next page of the viewed doc's content (the "load more" button):
  // reads from the doc's nextOffset (end of what's loaded so far) and APPENDS
  // to the loaded content. A no-op when nothing is viewed / already complete.
  // `viewFetchingRef` is a synchronous lock (refs update immediately, unlike
  // state) so rapid double-clicks / stacked scroll events can't fire two
  // fetches for the same page before the re-render lands.
  const viewFetchingRef = useRef(false);
  const loadMoreView = useCallback(async () => {
    const doc = viewedDoc;
    if (!doc || !doc.truncated) return;
    if (viewFetchingRef.current) return;
    viewFetchingRef.current = true;
    setViewMoreLoading(true);
    try {
      const next = await getRagDocPaged(doc.id, doc.nextOffset ?? 0, 0);
      if (next && mounted.current) {
        setViewedDoc((prev) =>
          prev && prev.id === next.id
            ? {
                ...next,
                // Append: the page's content is the NEXT slice, not a
                // replacement. Everything else (truncated/nextOffset/totals)
                // comes fresh from this response.
                content: prev.content + next.content,
                tags: prev.tags,
              }
            : prev,
        );
      }
    } finally {
      viewFetchingRef.current = false;
      if (mounted.current) setViewMoreLoading(false);
    }
  }, [viewedDoc]);

  const closeView = useCallback(() => setViewedDoc(null), []);

  // Fetch a document's chunks (for the "view chunks" dialog) — first page
  // only (5 chunks). RAG must be enabled (chunks live in lancedb); the
  // backend errors otherwise - we surface it as a toast and don't open the
  // dialog. Further pages auto-load on scroll via `loadMoreChunks`.
  const CHUNKS_PAGE_SIZE = 5;
  const viewChunks = useCallback(
    async (doc: RagDocInfo) => {
      setChunksLoading(true);
      setChunksList([]);
      setChunksTotal(0);
      setChunksDoc(doc);
      try {
        const page = await getRagChunksPaged(doc.id, 0, CHUNKS_PAGE_SIZE);
        if (mounted.current) {
          setChunksList(page.items);
          setChunksTotal(page.total);
        }
      } catch (e) {
        showToast(e instanceof Error ? e.message : 'Failed to load chunks', 'error');
        if (mounted.current) setChunksDoc(null);
      } finally {
        if (mounted.current) setChunksLoading(false);
      }
    },
    [showToast],
  );

  // Fetch the next chunks page and append (scroll-to-bottom auto-load). No-op
  // when everything is loaded or a fetch is already in flight. `chunksFetchingRef`
  // is the synchronous lock (scroll events can stack within one render tick -
  // the state flag alone would let two handlers fetch the same page twice).
  const chunksFetchingRef = useRef(false);
  const loadMoreChunks = useCallback(async () => {
    const doc = chunksDoc;
    if (!doc || chunksLoading) return;
    if (chunksList.length >= chunksTotal) return;
    if (chunksFetchingRef.current) return;
    chunksFetchingRef.current = true;
    setChunksMoreLoading(true);
    try {
      const page = await getRagChunksPaged(doc.id, chunksList.length, CHUNKS_PAGE_SIZE);
      if (mounted.current) {
        setChunksList((prev) => [...prev, ...page.items]);
        setChunksTotal(page.total);
      }
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Failed to load chunks', 'error');
    } finally {
      chunksFetchingRef.current = false;
      if (mounted.current) setChunksMoreLoading(false);
    }
  }, [chunksDoc, chunksList, chunksTotal, chunksLoading, showToast]);

  const closeChunks = useCallback(() => {
    setChunksDoc(null);
    setChunksList([]);
    setChunksTotal(0);
  }, []);

  const openLocation = useCallback(async (id: string, target?: 'source' | 'content') => {
    await openRagFileLocation(id, target);
  }, []);

  const openSourceFile = useCallback(async (id: string) => {
    await openRagSourceFile(id);
  }, []);

  // R35: request-epoch guard — a slow earlier response must not overwrite a
  // newer search's results (same pattern as viewFetchingRef below).
  const searchEpochRef = useRef(0);
  const search = useCallback(async (query: string, tags: string[] = []) => {
    const epoch = ++searchEpochRef.current;
    setSearching(true);
    try {
      const results = await searchRagDocs(query, tags);
      if (mounted.current && epoch === searchEpochRef.current) setSearchResults(results);
    } finally {
      if (mounted.current && epoch === searchEpochRef.current) setSearching(false);
    }
  }, []);

  const setTags = useCallback(
    async (id: string, tags: string[]) => {
      await setRagTags(id, tags);
      await fetchDocs();
    },
    [fetchDocs],
  );

  const updateSettings = useCallback(async (s: RagSettings) => {
    setSettings(s);
    await saveRagSettings(s);
  }, []);

  return {
    t,
    ragDocs,
    docsVersion,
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
    uploadTiming,
    reindexing,
    updatingDoc,
    reindexConfirm,
    reindexMode,
    reindexScope,
    smartEnabled,
    docCountTotal,
    requestReload,
    startReindex,
    dismissReindex,
    pendingModel,
    models,
    currentModel,
    modelDownload,
    fetchModels,
    selectModel,
    downloadModel,
    toggleEnabled,
    upload,
    pickFiles,
    pickFolder,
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
    updateSettings,
    // Import-method feature: single-doc update check + batch update.
    checkUpdate,
    getBatchPreview,
    batchUpdate,
    batchUpdateRunning,
    batchProgress,
    batchTiming,
    // OCR-missing dialog (image/PDF/Office imports on Linux w/o tesseract).
    ocrMissing,
    dismissOcrMissing,
    reportOcrMissingIf,
    refresh: fetchDocs,
    setDocCountTotal,
  };
};

/** Provider that mounts the shared RAG store once at the app root. */
export const RagDataProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const value = useRagDataState();
  return (
    <RagDataContext.Provider value={value}>
      {children}
      {/* Startup model-mismatch reload prompt — rendered globally so the
          dialog pops on any page, not just the RAG page. Same dialog/mode as
          the Settings → 模型和向量 reload flow (pendingModel is null here, so
          startReindex runs a plain reload + re-embed, no model switch). */}
      {value.reindexConfirm && (
        <ReindexDialog
          open
          mode={value.reindexMode}
          scope={value.reindexScope}
          targetModel={value.pendingModel ?? value.currentModel ?? ''}
          smartEnabled={value.smartEnabled}
          ragDocCount={value.docCountTotal ?? value.ragDocs.length}
          onClose={value.dismissReindex}
          onStart={value.startReindex}
        />
      )}
    </RagDataContext.Provider>
  );
};

/** Consume the shared RAG store. Must be used inside <RagDataProvider>. */
export const useRagData = () => {
  const ctx = useContext(RagDataContext);
  if (!ctx) throw new Error('useRagData must be used within a RagDataProvider');
  return ctx;
};

