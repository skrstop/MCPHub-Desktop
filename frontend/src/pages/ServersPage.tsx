import React, { useMemo, useState, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Plus, RefreshCw, Search, Upload, FileCode, AlertCircle, X, Loader2, Sparkles, SlidersHorizontal, Download } from 'lucide-react';
import { Server } from '@/types';
import ServerCard from '@/components/ServerCard';
import AddServerForm from '@/components/AddServerForm';
import EditServerForm from '@/components/EditServerForm';
import McpbUploadForm from '@/components/McpbUploadForm';
import JSONImportForm from '@/components/JSONImportForm';
import Pagination from '@/components/ui/Pagination';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { useToast } from '@/contexts/ToastContext';
import { useServerInstallProgress } from '@/contexts/ServerInstallProgressContext';
import { isPackageManagerCommand } from '@/utils/packageManager';
import { apiPost } from '@/utils/fetchInterceptor';
import { ApiResponse, ServerPage } from '@/types';
import { useServerData } from '@/hooks/useServerData';
import { useGroupData } from '@/hooks/useGroupData';
import { useSettings } from '@/contexts/SettingsContext';
import { useToolBaselines } from '@/hooks/useNewTools';
import { useAuth } from '@/contexts/AuthContext';
import SmartSearchDialog from '@/components/SmartSearchDialog';
import SmartRoutingSettingsDialog from '@/components/SmartRoutingSettingsDialog';
import { buildSmartSearchScopes } from '@/utils/smartSearchScope';
import { isTauri } from '@/utils/tauriClient';
import { useDomainAccess } from '@/utils/domainAccess';
import { useCostData } from '@/hooks/useCostData';
import { serverCostRevision } from '@/utils/costRevision';
import { selectServerPage, getServerFilterCounts, filterServers, type ServerFilter } from '@/utils/serverFilters';
import { resolveDuplicateResponse } from '@/utils/serverDuplicate';
import {
  buildTagFilterOptions,
  getServerTagOptions,
  serverHasTag,
  shouldClearTagFilter,
  tagKey,
} from '@/utils/serverTags';

const ServersPage: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const {
    servers,
    allServers,
    error,
    setError,
    isLoading,
    currentPage,
    serversPerPage,
    setCurrentPage,
    setServersPerPage,
    handleServerAdd,
    handleServerEdit,
    handleServerRemove,
    handleServerToggle,
    // Visibility is hidden on desktop (all servers public) — no handler in context.
    handleServerReload,
    handleServerReinstall,
    handleServerOAuthDisconnect,
    triggerRefresh,
    hasLoadedServers,
  } = useServerData({ refreshOnMount: true });

  // Memoized: the revision serializes every server's full tool schemas —
  // recomputing per render (every keystroke/poll) is O(full catalog).
  const costRevision = useMemo(() => serverCostRevision(allServers), [allServers]);
  const { serverCosts } = useCostData(costRevision);
  const { smartRoutingConfig, updateSmartRoutingConfigBatch, nameSeparator, settingsLoaded } = useSettings();
  const { auth } = useAuth();
  const { canWrite: canWriteServers } = useDomainAccess('servers.manage');
  useToolBaselines(
    allServers,
    nameSeparator,
    auth.user?.username,
    hasLoadedServers && settingsLoaded && !auth.loading,
  );
  const { groups } = useGroupData({ refreshOnMount: true });

  // Relevance-search scope options: all / groups / servers (smart routing on).
  // Disabled servers are excluded — the smart index skips them, so they would
  // be dead options that always yield empty results.
  const smartSearchScopes = useMemo(
    () =>
      buildSmartSearchScopes(
        groups,
        allServers.filter((s) => s.enabled !== false),
        {
          all: t('server.smartSearch.scopeAll'),
          group: t('server.smartSearch.scopeGroup'),
          server: t('server.smartSearch.scopeServer'),
        },
      ),
    [groups, allServers, t],
  );

  const [editingServer, setEditingServer] = useState<Server | null>(null);
  const [duplicateServer, setDuplicateServer] = useState<Server | null>(null);
  const [duplicatingServer, setDuplicatingServer] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isCheckingUpdates, setIsCheckingUpdates] = useState(false);
  const [isUpdatingAll, setIsUpdatingAll] = useState(false);
  const [showUpdateAllConfirm, setShowUpdateAllConfirm] = useState(false);
  // Servers with an update-all reinstall in flight. Keeps the button disabled
  // until each reports a terminal state so a slow download cannot be
  // re-triggered (apiPost returns immediately after spawning the reconnect).
  const [updatingNames, setUpdatingNames] = useState<string[]>([]);
  const [showMcpbUpload, setShowMcpbUpload] = useState(false);
  const [showJsonImport, setShowJsonImport] = useState(false);
  const [showSmartSearch, setShowSmartSearch] = useState(false);
  const [showSmartTools, setShowSmartTools] = useState(false);
  const [showSmartRoutingSettings, setShowSmartRoutingSettings] = useState(false);
  const [filter, setFilter] = useState<ServerFilter>('all');
  const [search, setSearch] = useState('');
  const [searchParams, setSearchParams] = useSearchParams();
  const tagFilter = tagKey(searchParams.get('tag') ?? '');
  const setTagFilter = useCallback(
    (value: string) =>
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          if (value) {
            next.set('tag', value);
          } else {
            next.delete('tag');
          }
          return next;
        },
        { replace: true },
      ),
    [setSearchParams],
  );
  // Server-type filter: 'custom' (default) hides builtin servers, 'builtin'
  // shows only them, 'all' shows both. Builtin servers (RAG) are virtual.
  const [typeFilter, setTypeFilter] = useState<'custom' | 'builtin' | 'all'>('custom');

  const typeFilteredServers = useMemo(() => {
    if (typeFilter === 'all') return allServers;
    return allServers.filter((s) =>
      typeFilter === 'builtin' ? s.config?.type === 'builtin' : s.config?.type !== 'builtin',
    );
  }, [allServers, typeFilter]);

  const counts = useMemo(() => getServerFilterCounts(typeFilteredServers), [typeFilteredServers]);
  const tabCounts = useMemo(
    () =>
      tagFilter
        ? getServerFilterCounts(typeFilteredServers.filter((server) => serverHasTag(server, tagFilter)))
        : counts,
    [typeFilteredServers, tagFilter, counts],
  );
  const tagOptions = useMemo(
    () => buildTagFilterOptions(filterServers(typeFilteredServers, filter), typeFilteredServers, tagFilter),
    [typeFilteredServers, filter, tagFilter],
  );
  const allTagOptions = useMemo(() => getServerTagOptions(allServers), [allServers]);

  useEffect(() => {
    if (shouldClearTagFilter(tagFilter, hasLoadedServers, allTagOptions)) {
      setTagFilter('');
    }
  }, [hasLoadedServers, allTagOptions, tagFilter, setTagFilter]);

  // Whether any package-manager-backed stdio server (npx/uvx/bunx — path
  // prefixes and Windows shims tolerated) exists — gates the "stdio update
  // check" button (only these have a registry to check).
  const hasStdioServer = useMemo(
    () => allServers.some((s) => isPackageManagerCommand(s.config?.command)),
    [allServers],
  );

  // Servers whose last update check reported a newer package version — the
  // "update all" button only covers these (no blind reinstall of everything).
  const { getUpdate, getProgress, dismissUpdate } = useServerInstallProgress();
  const updatableServers = useMemo(
    () => allServers.filter((s) => isPackageManagerCommand(s.config?.command) && getUpdate(s.name)?.hasUpdate),
    [allServers, getUpdate],
  );
  // One-button dual state: only servers.manage users flip the check button
  // into the "update all" state (read-only users keep the plain check button).
  const updateAllCount = canWriteServers ? updatableServers.length : 0;

  const updatingTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const finishUpdating = useCallback((name: string) => {
    setUpdatingNames((prev) => prev.filter((n) => n !== name));
    if (updatingTimers.current[name]) {
      clearTimeout(updatingTimers.current[name]);
      delete updatingTimers.current[name];
    }
  }, []);

  // Terminal states for an in-flight update: the post-reconnect check reports
  // hasUpdate=false (success — mark_reinstalled recorded the new version), or
  // the connect errored out. A per-server timer below is the backstop when
  // neither ever reports (e.g. the registry fetch failed on reconnect).
  useEffect(() => {
    for (const name of updatingNames) {
      const info = getUpdate(name);
      const phase = getProgress(name)?.phase;
      if ((info && info.hasUpdate === false) || phase === 'error') {
        finishUpdating(name);
      }
    }
  }, [updatingNames, getUpdate, getProgress, finishUpdating]);

  useEffect(
    () => () => {
      Object.values(updatingTimers.current).forEach(clearTimeout);
      updatingTimers.current = {};
    },
    [],
  );

  // ── 搜索后端化（混合模式）──
  // 搜索词或状态筛选非空时走后端 `search_servers`（SQL name/description LIKE
  // 预过滤 + Rust 合并运行时状态/工具名匹配 + 后端分页，防抖 + 竞态守卫）；
  // 空搜索 + all 筛选时保持前端全量路径 —— 服务器列表由轮询实时刷新
  // （连接状态是运行时数据），前端分页可直接吃到轮询更新。
  const searchActive = search.trim() !== '' || filter !== 'all';
  const [serverPageItems, setServerPageItems] = useState<Server[]>([]);
  const [serverPageTotal, setServerPageTotal] = useState(0);
  const serverReqId = useRef(0);

  useEffect(() => {
    if (!searchActive) {
      serverReqId.current += 1;
      setServerPageItems([]);
      setServerPageTotal(0);
      return;
    }
    const id = ++serverReqId.current;
    const timer = setTimeout(async () => {
      try {
        const res: ApiResponse<ServerPage> = await apiPost('/servers/search', {
          search: search.trim(),
          typeFilter,
          statusFilter: filter,
          tag: tagFilter,
          page: currentPage,
          pageSize: serversPerPage,
        });
        if (id !== serverReqId.current) return;
        setServerPageItems(res.data?.items ?? []);
        setServerPageTotal(res.data?.total ?? 0);
      } catch {
        if (id !== serverReqId.current) return;
        setServerPageItems([]);
        setServerPageTotal(0);
        // R20: a silent catch here showed an empty "no servers" list that
        // contradicted the real state — surface the failure like the other
        // error paths in this page do.
        showToast(t('errors.failedToSearchServers') || 'Search failed', 'error');
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [searchActive, search, filter, typeFilter, tagFilter, currentPage, serversPerPage]);

  // Client-side path (empty search): full list filter + pagination, fed by polling.
  const { servers: clientVisibleServers, pagination: clientPagination } = useMemo(
    () => selectServerPage(typeFilteredServers, filter, search, currentPage, serversPerPage, tagFilter),
    [typeFilteredServers, filter, search, currentPage, serversPerPage, tagFilter],
  );

  const visibleServers = searchActive ? serverPageItems : clientVisibleServers;
  const listTotal = searchActive ? serverPageTotal : clientPagination.total;
  const totalPages = searchActive
    ? Math.max(1, Math.ceil(serverPageTotal / serversPerPage))
    : clientPagination.totalPages;
  const safePage = Math.min(currentPage, totalPages);
  useEffect(() => {
    if (safePage !== currentPage) setCurrentPage(safePage);
  }, [safePage, currentPage, setCurrentPage]);
  const pagination = { page: safePage, limit: serversPerPage, total: listTotal, totalPages };

  // Edit opens the modal from a `GET /servers/<name>` response, so it has the
  // same interleave race the Duplicate B1 guard fixes: click Edit on A, then
  // click Edit on B while A's request is still in flight - A's late response
  // would otherwise overwrite `editingServer` after B's already opened, and
  // `EditServerForm.handleSubmit` would `PUT` B's form values onto A (silent
  // cross-server write, same causal mechanism as the Duplicate race).
  //
  // Fix: same B1 pattern - a monotonically increasing request id that is never
  // reset. Each accepted click bumps it; the response is only committed if its
  // id is still the latest, so a superseded/stale response is dropped.
  const editRequestId = useRef(0); // bumped on every accepted click
  const handleEditClick = async (server: Server) => {
    const requestId = ++editRequestId.current;
    const fullServerData = await handleServerEdit(server);
    // Drop a stale response: a newer click superseded this request, so
    // committing it would open the modal for the wrong server.
    if (requestId !== editRequestId.current) return;
    if (fullServerData) setEditingServer(fullServerData);
  };

  // Duplicate pre-fills the add form, so it needs the same full stored
  // configuration the edit flow loads - the card only carries the list
  // projection, which has no env/headers (#1187).
  //
  // B1: guard against interleaved clicks with a monotonically increasing
  // request id (never reset); a superseded response is dropped and cannot
  // clear a newer request's busy indicator.
  const duplicateRequestId = useRef(0); // bumped on every accepted click
  const handleDuplicateClick = async (server: Server) => {
    // Ignore repeat clicks while this server's stored config is still loading,
    // so a slow request cannot fire twice.
    if (duplicatingServer === server.name) return;
    const requestId = ++duplicateRequestId.current;
    setDuplicatingServer(server.name);
    try {
      const fullServerData = await handleServerEdit(server);
      // Drop a stale response: a newer click superseded this request, so
      // committing it would overwrite the prefill with the wrong server.
      if (resolveDuplicateResponse(requestId, duplicateRequestId.current) === 'stale') return;
      if (fullServerData) setDuplicateServer(fullServerData);
    } finally {
      // Only clear the busy indicator when this request is still the latest.
      if (resolveDuplicateResponse(requestId, duplicateRequestId.current) === 'commit') {
        setDuplicatingServer(null);
      }
    }
  };

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      triggerRefresh();
      await new Promise((resolve) => setTimeout(resolve, 400));
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleCheckStdioUpdates = async () => {
    setIsCheckingUpdates(true);
    try {
      const result = await apiPost<{ success: boolean; checked?: number; message?: string }>(
        '/servers/check-stdio-updates',
        {},
      );
      const count = result?.checked ?? 0;
      if (result?.success) {
        showToast(
          t('server.checkStdioUpdatesStarted', { count }) ||
            `Checking ${count} stdio server(s) for updates`,
          'success',
        );
      } else {
        showToast(result?.message || t('server.checkStdioUpdatesError') || 'Check failed', 'error');
      }
      // The command returns immediately; keep the spinner spinning while the
      // per-server results trickle back via server://update-available (each
      // registry fetch can take a few seconds).
      await new Promise((resolve) => setTimeout(resolve, 1500));
    } catch (err) {
      // apiPost THROWS on failure (fetchInterceptor) — without this catch the
      // rejection is unhandled and the user gets no feedback (spinner stops
      // silently). Same message as the success:false path above.
      console.error('Failed to check stdio updates:', err);
      showToast(t('server.checkStdioUpdatesError') || 'Check failed', 'error');
    } finally {
      setIsCheckingUpdates(false);
    }
  };

  // One-click update for every server the last check flagged: reuses the
  // per-server reinstall flow (cache clear + reconnect), so each card shows
  // its own download progress and the badge clears via mark_reinstalled.
  const handleUpdateAll = async () => {
    if (isUpdatingAll || updatableServers.length === 0) return;
    setIsUpdatingAll(true);
    // Snapshot the list: badges clear as servers start, shrinking the memo.
    const targets = [...updatableServers];
    setUpdatingNames((prev) => [...new Set([...prev, ...targets.map((s) => s.name)])]);
    let started = 0;
    let failed = 0;
    for (const server of targets) {
      const ok = await handleServerReinstall(server);
      if (ok) {
        started += 1;
        // Optimistic badge clear, same as the single-card "update to X" flow:
        // the count drops at once so the button flips back immediately; the
        // backend post-reconnect check (mark_reinstalled) confirms it and the
        // terminal event releases the in-flight guard above.
        dismissUpdate(server.name);
        // Backstop: never leave the button stuck when neither a success nor an
        // error event arrives (registry fetch failed on reconnect, ...).
        updatingTimers.current[server.name] = setTimeout(
          () => finishUpdating(server.name),
          180_000,
        );
      } else {
        failed += 1;
        setUpdatingNames((prev) => prev.filter((n) => n !== server.name));
      }
    }
    setIsUpdatingAll(false);
    if (started > 0) {
      showToast(
        t('server.updateAllStarted', { count: started }) || `Updating ${started} server(s)`,
        'success',
      );
    }
    if (failed > 0) {
      showToast(
        t('server.updateAllError', { count: failed }) || `Failed to update ${failed} server(s)`,
        'error',
      );
    }
  };

  // The "×" on the update-all state: dismiss the pending update hints and
  // flip the button back to the plain check state so the user can re-check.
  // Persisted server-side so the startup replay does not resurrect the hints;
  // a re-check re-flags anything still genuinely outdated.
  const handleDismissAllUpdates = async () => {
    const names = updatableServers.map((s) => s.name);
    if (names.length === 0) return;
    names.forEach((name) => dismissUpdate(name));
    try {
      await apiPost('/servers/dismiss-update-states', { names });
    } catch (err) {
      // Local dismissal already happened; the hint may reappear on restart if
      // the persist failed, which is recoverable — just log.
      console.error('Failed to persist update-state dismissal:', err);
    }
  };

  return (
    <div>
      {/* Header */}
      <div className="flex items-end justify-between gap-4 mb-6">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="hub-h1">{t('pages.servers.title')}</h1>
            {smartRoutingConfig.enabled && (
              <button
                type="button"
                onClick={() => setShowSmartTools(true)}
                className="hub-btn sm"
                title={t('server.smartMetaTooltip')}
              >
                {t('groups.viewTools')}
              </button>
            )}
          </div>
          <p className="hub-sub">
            <span className="hub-num">{counts.all}</span> {t('nav.servers').toLowerCase()} ·{' '}
            <span className="hub-num">{counts.online}</span> {t('status.online')} ·{' '}
            <span className="hub-num">{counts.issues}</span>{' '}
            {t('common.inactive') || 'issues'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {isTauri() && smartRoutingConfig.enabled && (
            <>
              <button
                className="hub-btn primary"
                onClick={() => setShowSmartSearch(true)}
                aria-label={t('server.smartSearch.title')}
              >
                <Sparkles size={13} /> {t('server.smartSearch.title')}
              </button>
              <button
                className="hub-btn"
                onClick={() => setShowSmartRoutingSettings(true)}
                aria-label={t('server.smartRoutingSettings.title')}
              >
                <SlidersHorizontal size={13} /> {t('server.smartRoutingSettings.title')}
              </button>
            </>
          )}
          {hasStdioServer && (
            <div className="relative inline-flex">
              <button
                className={updateAllCount > 0 ? 'hub-btn primary' : 'hub-btn'}
                onClick={
                  updateAllCount > 0 ? () => setShowUpdateAllConfirm(true) : handleCheckStdioUpdates
                }
                disabled={isCheckingUpdates || isUpdatingAll || updatingNames.length > 0}
                aria-label={
                  updatingNames.length > 0
                    ? t('server.updatingAll', { count: updatingNames.length })
                    : updateAllCount > 0
                      ? t('server.updateAll', { count: updateAllCount })
                      : t('server.checkStdioUpdates') || 'stdio update check'
                }
              >
                {isCheckingUpdates || isUpdatingAll || updatingNames.length > 0 ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : updateAllCount > 0 ? (
                  <Download size={13} />
                ) : (
                  <RefreshCw size={13} />
                )}
                {/* One button, two states: no pending updates → run the check;
                    N servers flagged → relabel to "update all stdio (N)" and
                    reinstall them after confirmation. Updating clears the
                    badges (optimistic dismissUpdate + backend mark_reinstalled),
                    flipping the button back to the check state; while a reinstall
                    is still in flight the button shows a disabled "updating"
                    state so the same batch cannot be re-triggered. */}
                {updatingNames.length > 0
                  ? t('server.updatingAll', { count: updatingNames.length }) ||
                    `Updating… (${updatingNames.length})`
                  : updateAllCount > 0
                    ? t('server.updateAll', { count: updateAllCount }) ||
                      `Update all stdio (${updateAllCount})`
                    : t('server.checkStdioUpdates') || 'stdio update check'}
              </button>
              {/* "×" badge on the update-all state: dismiss the hints and
                  return to the check state for a fresh detection round. */}
              {updateAllCount > 0 &&
                !isCheckingUpdates &&
                !isUpdatingAll &&
                updatingNames.length === 0 && (
                  <button
                    className="absolute -top-1.5 -right-1.5 z-10 flex h-4 w-4 items-center justify-center rounded-full text-white transition-opacity hover:opacity-85"
                    style={{
                      background: 'var(--hub-ok, oklch(0.66 0.15 145))',
                      boxShadow: '0 0 0 2px var(--hub-bg)',
                    }}
                    onClick={handleDismissAllUpdates}
                    title={t('server.dismissUpdates') || 'Dismiss update hints'}
                    aria-label={t('server.dismissUpdates') || 'Dismiss update hints'}
                  >
                    <X size={10} />
                  </button>
                )}
            </div>
          )}
          <button className="hub-btn" onClick={() => navigate('/market')}>
            <Plus size={13} /> {t('nav.market')}
          </button>
          {canWriteServers && (
            <button className="hub-btn" onClick={() => setShowJsonImport(true)}>
              <FileCode size={13} /> {t('jsonImport.button')}
            </button>
          )}
          {canWriteServers && (
            <button className="hub-btn" onClick={() => setShowMcpbUpload(true)}>
              <Upload size={13} /> {t('mcpb.upload')}
            </button>
          )}
          <button
            className="hub-btn"
            onClick={handleRefresh}
            disabled={isRefreshing}
            aria-label={t('common.refresh')}
          >
            <RefreshCw size={13} className={isRefreshing ? 'animate-spin' : ''} />
            {t('common.refresh')}
          </button>
          {canWriteServers && (
            <AddServerForm
              onAdd={handleServerAdd}
              duplicateSource={duplicateServer}
              onDuplicateCancel={() => setDuplicateServer(null)}
            />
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
            color: 'oklch(0.4 0.18 25)',
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle size={14} className="flex-shrink-0" />
            <span className="truncate text-[13px]">{error}</span>
          </div>
          <button
            className="hub-icon-btn sm"
            onClick={() => setError(null)}
            aria-label={t('app.closeButton')}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {/* Toolbar */}
      <div className="flex items-center gap-2 mb-4 flex-wrap">
        {/* Server-type filter (default: custom - hides builtin servers) */}
        <div
          className="hub-card flex items-center"
          style={{ padding: 2, borderRadius: 7, background: 'var(--hub-surface)' }}
        >
          {(
            [
              ['custom', t('server.typeCustom')],
              ['builtin', t('server.typeBuiltin')],
              ['all', t('common.all') || 'All'],
            ] as ['custom' | 'builtin' | 'all', string][]
          ).map(([k, l]) => (
            <button
              key={k}
              onClick={() => setTypeFilter(k)}
              className="inline-flex items-center gap-1.5 px-3 text-[12px]"
              style={{
                height: 24,
                borderRadius: 5,
                background: typeFilter === k ? 'var(--hub-bg-2)' : 'transparent',
                color: typeFilter === k ? 'var(--hub-ink)' : 'var(--hub-ink-3)',
                border: '1px solid ' + (typeFilter === k ? 'var(--hub-line)' : 'transparent'),
              }}
            >
              {l}
            </button>
          ))}
        </div>

        <div
          className="hub-card flex items-center"
          style={{ padding: 2, borderRadius: 7, background: 'var(--hub-surface)' }}
        >
          {(
            [
              ['all', t('common.all') || 'All', tabCounts.all],
              ['online', t('status.online'), tabCounts.online],
              ['issues', t('common.inactive') || 'Issues', tabCounts.issues],
              ['disabled', t('pages.dashboard.disabledServers') || 'Disabled', tabCounts.disabled],
            ] as [ServerFilter, string, number][]
          ).map(([k, l, n]) => (
            <button
              key={k}
              onClick={() => setFilter(k)}
              className="inline-flex items-center gap-1.5 px-3 text-[12px]"
              style={{
                height: 24,
                borderRadius: 5,
                background: filter === k ? 'var(--hub-bg-2)' : 'transparent',
                color: filter === k ? 'var(--hub-ink)' : 'var(--hub-ink-3)',
                border: '1px solid ' + (filter === k ? 'var(--hub-line)' : 'transparent'),
              }}
            >
              {l}
              <span className="hub-mono" style={{ fontSize: 11, color: 'var(--hub-ink-3)' }}>
                {n}
              </span>
            </button>
          ))}
        </div>

        {allTagOptions.length > 0 && (
          <select
            value={tagFilter}
            onChange={(e) => setTagFilter(e.target.value)}
            aria-label={t('server.tagFilter')}
            className="hub-card px-2 text-[12px] outline-none"
            style={{
              height: 30,
              maxWidth: 200,
              background: 'var(--hub-surface)',
              color: tagFilter ? 'var(--hub-ink)' : 'var(--hub-ink-3)',
            }}
          >
            <option value="">{t('server.allTags')}</option>
            {tagOptions.map(({ value, label, count }) => (
              <option key={value} value={value}>
                {label} ({count})
              </option>
            ))}
          </select>
        )}

        <div
          className="hub-card flex items-center gap-2 px-2.5 flex-1"
          style={{ height: 30, background: 'var(--hub-surface)', maxWidth: 360 }}
        >
          <Search size={13} style={{ color: 'var(--hub-ink-3)' }} />
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setCurrentPage(1); // 搜索词变化回到第 1 页
            }}
            className="flex-1 bg-transparent outline-none text-[13px]"
            style={{ color: 'var(--hub-ink)' }}
            placeholder={t('server.searchPlaceholder') || 'Search…'}
          />
          {search && (
            <button onClick={() => setSearch('')} className="hub-icon-btn sm">
              <X size={11} />
            </button>
          )}
        </div>

      </div>

      {/* List */}
      {isLoading && servers.length === 0 ? (
        <div className="hub-card p-6 flex items-center justify-center">
          <div className="flex flex-col items-center gap-2">
            <RefreshCw size={20} className="animate-spin" style={{ color: 'var(--hub-ink-3)' }} />
            <p style={{ color: 'var(--hub-ink-3)' }}>{t('app.loading')}</p>
          </div>
        </div>
      ) : visibleServers.length === 0 ? (
        <div className="hub-card p-10 text-center" style={{ color: 'var(--hub-ink-3)' }}>
          <p>{servers.length === 0 ? t('app.noServers') : t('market.noServers')}</p>
        </div>
      ) : (
        <>
          <div className="flex flex-col">
            {visibleServers.map((server) => (
              <ServerCard
                key={server.name}
                server={server}
                cost={serverCosts.find((c) => c.name === server.name)}
                onRemove={handleServerRemove}
                onEdit={handleEditClick}
                onDuplicate={handleDuplicateClick}
                isDuplicating={duplicatingServer === server.name}
                onToggle={handleServerToggle}
                onRefresh={triggerRefresh}
                onReload={handleServerReload}
                onReinstall={handleServerReinstall}
                onOAuthDisconnect={handleServerOAuthDisconnect}
              />
            ))}
          </div>

          <div className="flex items-center mt-4 text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
            <div className="flex-[2]">
              {t('common.showing', {
                start: (pagination.page - 1) * pagination.limit + 1,
                end: Math.min(pagination.page * pagination.limit, pagination.total),
                total: pagination.total,
              })}
            </div>
            <div className="flex-[4] flex justify-center">
              {pagination.totalPages > 1 && (
                <Pagination
                  currentPage={pagination.page}
                  totalPages={pagination.totalPages}
                  onPageChange={setCurrentPage}
                  disabled={isLoading}
                />
              )}
            </div>
            <div className="flex-[2] flex items-center justify-end gap-2">
              <label htmlFor="perPage">{t('common.itemsPerPage')}:</label>
              <select
                id="perPage"
                value={serversPerPage}
                onChange={(e) => setServersPerPage(Number(e.target.value))}
                disabled={isLoading}
                className="hub-input"
                style={{ height: 26, width: 70, padding: '0 6px', fontSize: 12 }}
              >
                <option value={5}>5</option>
                <option value={10}>10</option>
                <option value={20}>20</option>
                <option value={50}>50</option>
              </select>
            </div>
          </div>
        </>
      )}

      {editingServer && (
        <EditServerForm
          server={editingServer}
          onEdit={() => {
            setEditingServer(null);
            triggerRefresh();
          }}
          onCancel={() => setEditingServer(null)}
        />
      )}
      {showMcpbUpload && (
        <McpbUploadForm
          onSuccess={() => {
            setShowMcpbUpload(false);
            triggerRefresh();
          }}
          onCancel={() => setShowMcpbUpload(false)}
        />
      )}
      {showJsonImport && (
        <JSONImportForm
          onSuccess={() => {
            setShowJsonImport(false);
            triggerRefresh();
          }}
          onCancel={() => setShowJsonImport(false)}
        />
      )}
      {showSmartRoutingSettings && (
        <SmartRoutingSettingsDialog
          config={smartRoutingConfig}
          onClose={() => setShowSmartRoutingSettings(false)}
          onSave={updateSmartRoutingConfigBatch}
        />
      )}
      {showSmartSearch && (
        <SmartSearchDialog
          scopeOptions={smartSearchScopes}
          maxResults={smartRoutingConfig.maxResults}
          onClose={() => setShowSmartSearch(false)}
        />
      )}
      {showSmartTools && (
        <SmartToolsDialog
          servers={allServers}
          onClose={() => setShowSmartTools(false)}
        />
      )}
      <ConfirmDialog
        isOpen={showUpdateAllConfirm}
        onClose={() => setShowUpdateAllConfirm(false)}
        onConfirm={() => {
          setShowUpdateAllConfirm(false);
          handleUpdateAll();
        }}
        title={t('server.updateAll', { count: updatableServers.length })}
        message={
          t('server.updateAllConfirm', { count: updatableServers.length }) ||
          `This will clear the package cache and re-download dependencies for ${updatableServers.length} server(s). They will restart. Continue?`
        }
        confirmText={t('server.updateAll', { count: updatableServers.length })}
        variant="warning"
      />
    </div>
  );
};

/** $smart 工具目录（smart_route_* 元工具 + smart_code_execute(_read) Code
 *  Mode 入口）— mirrors the RAG / decision pages' "view tools" dialogs.
 *  Read-only; tools come from the builtin mcphub-desktop server's live
 *  catalog, so the dialog is empty when Smart Routing is off. */
const SMART_DIALOG_TOOLS = [
  'smart_route_search',
  'smart_route_describe',
  'smart_route_call',
  'smart_code_execute',
  'smart_code_execute_read',
];

export const SmartToolsDialog: React.FC<{ servers: Server[]; onClose: () => void }> = ({
  servers,
  onClose,
}) => {
  const { t } = useTranslation();
  const tools = useMemo(() => {
    const builtin = servers.find((s) => s.name === 'mcphub-desktop');
    return (builtin?.tools || []).filter((tool) => SMART_DIALOG_TOOLS.includes(tool.name));
  }, [servers]);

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
            {t('groups.viewTools')} · $smart
          </h2>
          <button onClick={onClose} className="hub-icon-btn sm" aria-label={t('common.close')}>
            <X size={16} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {tools.length === 0 ? (
            <div className="text-[13px]" style={{ color: 'var(--hub-ink-3)' }}>
              {t('groups.toolsEmpty')}
            </div>
          ) : (
            tools.map((tool, idx) => {
              const schema = tool.inputSchema as unknown as Record<string, unknown> | undefined;
              const props = (schema?.properties ?? {}) as Record<string, Record<string, unknown>>;
              const required = (schema?.required ?? []) as string[];
              return (
                <div
                  key={`${tool.name}-${idx}`}
                  className="hub-card"
                  style={{ padding: '12px 14px', background: 'var(--hub-surface)' }}
                >
                  <div className="flex items-center gap-2 mb-1.5">
                    <Sparkles size={14} style={{ color: 'var(--hub-accent)' }} />
                    <span className="hub-mono text-[13px] font-medium" style={{ color: 'var(--hub-ink)' }}>
                      {tool.name}
                    </span>
                  </div>
                  <p className="text-[12.5px] mb-2" style={{ color: 'var(--hub-ink-2)' }}>
                    {tool.description}
                  </p>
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

export default ServersPage;
