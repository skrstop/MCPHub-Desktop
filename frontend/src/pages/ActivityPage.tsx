import React, { useState, useEffect, useCallback, useRef } from 'react';
import { copyText } from "@/utils/clipboard";
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { useToast } from "@/contexts/ToastContext";
import { createPortal } from 'react-dom';
import { Eye } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  ActivityStats,
  ActivityFilter,
} from '@/types';
import {
  getActivities,
  getActivityById,
  getActivityStats,
  getActivityFilterOptionsPaged,
  deleteOldActivities,
  clearAllActivities,
} from '@/services/activityService';
import Pagination from '@/components/ui/Pagination';
import { Select } from '@/components/ui/Select';
import SearchableSelect from '@/components/ui/SearchableSelect';
import { usePermissionPoint } from '@/utils/domainAccess';

// Pagination info type
interface PaginationInfo {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
}

const TH_STYLE: React.CSSProperties = {
  padding: '9px 12px',
  textAlign: 'left',
  fontSize: 11,
  color: 'var(--hub-ink-3)',
  textTransform: 'uppercase',
  letterSpacing: '0.08em',
  fontWeight: 500,
};

const ActivityPage: React.FC = () => {
  // 多用户体系：清空按钮仅 logs.manage 授权可见
  const canClearLogs = usePermissionPoint('activity.manage');
  const { t } = useTranslation();

  // State
  const [activities, setActivities] = useState<Activity[]>([]);
  const [stats, setStats] = useState<ActivityStats | null>(null);
  const [pagination, setPagination] = useState<PaginationInfo | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedActivity, setSelectedActivity] = useState<Activity | null>(null);
  const [showDetailModal, setShowDetailModal] = useState(false);
  const [showResponseModal, setShowResponseModal] = useState(false);
  const { showToast } = useToast();

  // Filter state
  const [appliedFilters, setAppliedFilters] = useState<ActivityFilter>({});
  const [searchServer, setSearchServer] = useState('');
  const [searchTool, setSearchTool] = useState('');
  const [searchStatus, setSearchStatus] = useState<string>('');
  const [searchGroup, setSearchGroup] = useState('');
  const [searchKeyName, setSearchKeyName] = useState('');

  // 可搜索分页下拉的候选加载器（稳定引用，供 SearchableSelect 内部 useCallback 依赖）
  const loadServerOptions = useCallback(
    (search: string, page: number, pageSize: number) =>
      getActivityFilterOptionsPaged('server', search, page, pageSize),
    [],
  );
  const loadToolOptions = useCallback(
    (search: string, page: number, pageSize: number) =>
      getActivityFilterOptionsPaged('tool', search, page, pageSize),
    [],
  );
  const loadGroupOptions = useCallback(
    (search: string, page: number, pageSize: number) =>
      getActivityFilterOptionsPaged('group', search, page, pageSize),
    [],
  );
  const loadKeyNameOptions = useCallback(
    (search: string, page: number, pageSize: number) =>
      getActivityFilterOptionsPaged('keyName', search, page, pageSize),
    [],
  );
  // 状态候选为固定两项（翻译标签），无搜索
  const loadStatusOptions = useCallback(
    async () => ({
      options: [t('activity.statusSuccess'), t('activity.statusError')],
      total: 2,
    }),
    [t],
  );

  // Out-of-order fetch guard: rapid page/filter changes issue concurrent
  // requests; a stale response resolving last would install data for the
  // wrong page/filter. Each fetch gets a monotonically increasing id —
  // late responses whose id is no longer current are discarded.
  const fetchSeqRef = useRef(0);
  // Fetch data
  const fetchData = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    setIsLoading(true);
    setError(null);

    try {
      // Use appliedFilters directly for fetching
      const currentFilter = { ...appliedFilters };

      // Fetch activities and stats in parallel
      const [activitiesRes, statsRes] = await Promise.all([
        getActivities(currentPage, itemsPerPage, currentFilter),
        getActivityStats(currentFilter),
      ]);

      if (seq !== fetchSeqRef.current) return; // stale response

      if (activitiesRes?.success && Array.isArray(activitiesRes.data)) {
        setActivities(activitiesRes.data);
        if (activitiesRes.pagination) {
          setPagination(activitiesRes.pagination);
        }
      }

      if (statsRes?.success && statsRes.data) {
        setStats(statsRes.data);
      }

    } catch (err) {
      if (seq !== fetchSeqRef.current) return; // stale error
      console.error('Error fetching activity data:', err);
      setError(t('activity.fetchError'));
    } finally {
      // Stale run must not unlock the spinner: a newer fetch is still in
      // flight and its success path will clear loading itself.
      if (seq === fetchSeqRef.current) setIsLoading(false);
    }
  }, [currentPage, itemsPerPage, appliedFilters, t]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEffect(() => {
    if (!pagination) {
      return;
    }

    const totalPages = Math.max(1, pagination.totalPages || 1);
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [pagination, currentPage]);

  // Handle view activity details — use data directly from the list (no extra fetch)
  const handleViewDetails = (activity: Activity) => {
    setSelectedActivity(activity);
    setShowDetailModal(true);
  };

  // Handle clear all activities (manual button)
  // R46: destructive full-history wipe now requires confirmation and an
  // in-flight guard (double click previously re-issued the clear).
  const [showCleanupConfirm, setShowCleanupConfirm] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const handleCleanup = async () => {
    if (cleaning) return;
    setCleaning(true);
    try {
      const response = await clearAllActivities();
      if (response?.success) {
        // Invalidate any in-flight fetch: its response predates the cleanup
        // and would otherwise match the current seq and re-install cleared
        // (pre-cleanup) data.
        fetchSeqRef.current += 1;
        // Immediately reset stats and list to zero — no waiting for refetch
        setStats({ totalCalls: 0, successCount: 0, errorCount: 0, avgDuration: 0 });
        setActivities([]);
        setPagination(null);
        setAppliedFilters({});
        setCurrentPage(1);
      } else {
        console.error('Cleanup failed:', response);
        showToast(t('common.operationFailed', 'Operation failed'), 'error');
      }
    } catch (err) {
      console.error('Error cleaning up activities:', err);
      showToast(t('common.operationFailed', 'Operation failed'), 'error');
    } finally {
      setCleaning(false);
      setShowCleanupConfirm(false);
    }
  };

  // Handle search
  const handleSearch = () => {
    const filters: ActivityFilter = {};
    if (searchServer) filters.server = searchServer;
    if (searchTool) filters.tool = searchTool;
    if (searchStatus) {
      // Map translated status back to raw value
      const statusLower = searchStatus.toLowerCase();
      const successLabel = t('activity.statusSuccess').toLowerCase();
      const errorLabel = t('activity.statusError').toLowerCase();
      if (statusLower === successLabel || statusLower === 'success') {
        filters.status = 'success';
      } else if (statusLower === errorLabel || statusLower === 'error') {
        filters.status = 'error';
      }
    }
    if (searchGroup) filters.group = searchGroup;
    if (searchKeyName) filters.keyName = searchKeyName;

    setAppliedFilters(filters);
    setCurrentPage(1);
  };

  // Handle clear filters
  const handleClearFilters = () => {
    setSearchServer('');
    setSearchTool('');
    setSearchStatus('');
    setSearchGroup('');
    setSearchKeyName('');
    setAppliedFilters({});
    setCurrentPage(1);
  };

  // Format duration
  const formatDuration = (ms: number | null | undefined): string => {
    if (ms == null || isNaN(ms)) return '—';
    if (ms < 1000) return `${ms}ms`;
    if (ms < 60000) return `${(ms / 1000).toFixed(2)}s`;
    return `${(ms / 60000).toFixed(2)}m`;
  };

  // Format timestamp
  // SQLite stores local time via datetime('now', 'localtime'), so no UTC conversion needed
  const formatTimestamp = (timestamp: string): string => {
    if (!timestamp) return '—';
    const date = new Date(timestamp.replace(' ', 'T'));
    if (isNaN(date.getTime())) return timestamp; // fallback to raw string
    return date.toLocaleString();
  };

  // Parse JSON safely
  const safeParseJSON = (str: string | undefined): any => {
    if (!str) return null;
    try {
      return JSON.parse(str);
    } catch {
      return str;
    }
  };

  // Extract the human-readable response text from a tool-call output payload:
  // MCP shape is `{ content: [{ type: "text", text: "..." }], isError? }` —
  // concatenate every text block. Returns null when there is no text content.
  const extractResponseText = (outputData: any): string | null => {
    const content = outputData?.content;
    if (!Array.isArray(content)) return null;
    const texts = content
      .filter((c: any) => c?.type === 'text' && typeof c.text === 'string')
      .map((c: any) => c.text as string);
    if (texts.length === 0) return null;
    return texts.join('\n\n');
  };

  // Format response text for viewing: if the text itself is JSON, pretty-print
  // it (tool outputs are usually single-line JSON); otherwise show as-is
  // (whitespace/newlines preserved by <pre>).
  const formatResponseText = (text: string): string => {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object') {
        return JSON.stringify(parsed, null, 2);
      }
      return text;
    } catch {
      return text;
    }
  };

  // Render stats cards
  const renderStats = () => {
    const st = stats ?? { totalCalls: 0, successCount: 0, errorCount: 0, avgDuration: 0 };

    return (
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        {[
          { label: t('activity.totalCalls'), value: st.totalCalls, tone: 'default' as const },
          { label: t('activity.successCount'), value: st.successCount, tone: 'ok' as const },
          { label: t('activity.errorCount'), value: st.errorCount, tone: 'err' as const },
          {
            label: t('activity.avgDuration'),
            value: formatDuration(st.avgDuration),
            tone: 'default' as const,
          },
        ].map((s) => (
          <div key={s.label} className="hub-card" style={{ padding: '12px 14px' }}>
            <div className="text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
              {s.label}
            </div>
            <div
              className="hub-num"
              style={{
                fontSize: 22,
                fontWeight: 500,
                lineHeight: 1.1,
                marginTop: 6,
                letterSpacing: '-0.02em',
                color:
                  s.value === 0
                    ? 'var(--hub-ink)'
                    : s.tone === 'ok'
                      ? 'oklch(0.4 0.13 145)'
                      : s.tone === 'err'
                        ? 'oklch(0.45 0.18 25)'
                        : 'var(--hub-ink)',
              }}
            >
              {s.value}
            </div>
          </div>
        ))}
      </div>
    );
  };

  // Render filters
  const renderFilters = () => {
    return (
      <div className="hub-card px-4 py-3 mb-4">
        <div className="flex flex-wrap gap-3 items-end">
          <div className="flex-1 min-w-[140px]">
            <SearchableSelect
              loadOptions={loadServerOptions}
              value={searchServer}
              onChange={setSearchServer}
              placeholder={t('activity.searchServer')}
              ariaLabel={t('activity.server')}
            />
          </div>
          <div className="flex-1 min-w-[140px]">
            <SearchableSelect
              loadOptions={loadToolOptions}
              value={searchTool}
              onChange={setSearchTool}
              placeholder={t('activity.searchTool')}
              ariaLabel={t('activity.tool')}
            />
          </div>
          <div className="flex-1 min-w-[140px]">
            <SearchableSelect
              loadOptions={loadStatusOptions}
              value={searchStatus}
              onChange={setSearchStatus}
              placeholder={t('activity.searchStatus')}
              ariaLabel={t('activity.status')}
              searchable={false}
            />
          </div>
          <div className="flex-1 min-w-[140px]">
            <SearchableSelect
              loadOptions={loadGroupOptions}
              value={searchGroup}
              onChange={setSearchGroup}
              placeholder={t('activity.searchGroup')}
              ariaLabel={t('activity.group')}
            />
          </div>
          <div className="flex-1 min-w-[140px]">
            <SearchableSelect
              loadOptions={loadKeyNameOptions}
              value={searchKeyName}
              onChange={setSearchKeyName}
              placeholder={t('activity.searchKeyName')}
              ariaLabel={t('activity.keyName')}
            />
          </div>
          <div className="flex-shrink-0 flex items-center gap-2">
            <button onClick={handleSearch} className="hub-btn primary whitespace-nowrap">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                className="h-3.5 w-3.5"
                viewBox="0 0 20 20"
                fill="currentColor"
              >
                <path
                  fillRule="evenodd"
                  d="M8 4a4 4 0 100 8 4 4 0 000-8zM2 8a6 6 0 1110.89 3.476l4.817 4.817a1 1 0 01-1.414 1.414l-4.816-4.816A6 6 0 012 8z"
                  clipRule="evenodd"
                />
              </svg>
              {t('common.search')}
            </button>
            <button onClick={handleClearFilters} className="hub-btn whitespace-nowrap">
              {t('common.clear')}
            </button>
          </div>
        </div>
      </div>
    );
  };

  // Render activity table
  const renderActivityTable = () => {
    if (activities.length === 0) {
      return (
        <div className="hub-card p-10 text-center" style={{ color: 'var(--hub-ink-3)' }}>
          {t('activity.noData')}
        </div>
      );
    }

    return (
      <div className="hub-card overflow-hidden">
        <table className="w-full table-fixed">
          <thead style={{ background: 'var(--hub-bg-2)' }}>
            <tr>
              <th className="hub-mono w-[104px] md:w-[128px]" style={TH_STYLE}>
                {t('activity.timestamp')}
              </th>
              <th className="hub-mono" style={TH_STYLE}>
                {t('activity.call')}
              </th>
              <th
                className="hub-mono hidden w-[88px] md:table-cell"
                style={{ ...TH_STYLE, textAlign: 'right' }}
              >
                {t('activity.duration')}
              </th>
              <th className="hub-mono w-[92px] md:w-[104px]" style={TH_STYLE}>
                {t('activity.status')}
              </th>
              <th className="hub-mono hidden w-[200px] lg:table-cell xl:w-[240px]" style={TH_STYLE}>
                {t('activity.source')}
              </th>
              <th className="w-[52px]" style={TH_STYLE}>
                <span className="sr-only">{t('common.actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {activities.map((activity) => {
              const time = new Date(activity.createdAt);
              const sourceMeta = [
                activity.group,
                activity.keyName,
                activity.username,
                activity.sourceIp,
              ]
                .filter(Boolean)
                .join(' · ');
              return (
                <tr
                  key={activity.id}
                  onClick={() => handleViewDetails(activity)}
                  className="cursor-pointer transition-colors hover:bg-[var(--hub-surface-hover)]"
                  style={{ borderTop: '1px solid var(--hub-line-2)' }}
                >
                  <td
                    className="hub-mono hub-num px-3 py-2.5"
                    title={formatTimestamp(activity.createdAt)}
                  >
                    <div
                      className="whitespace-nowrap text-[12px]"
                      style={{ color: 'var(--hub-ink-2)' }}
                    >
                      {time.toLocaleTimeString()}
                    </div>
                    <div
                      className="whitespace-nowrap text-[11px]"
                      style={{ color: 'var(--hub-ink-3)' }}
                    >
                      {time.toLocaleDateString()}
                    </div>
                  </td>
                  <td className="px-3 py-2.5">
                    <div>
                      <span className="hub-tag accent max-w-full" title={activity.tool}>
                        <span className="truncate">{activity.tool}</span>
                      </span>
                    </div>
                    <div className="mt-1">
                      <span className="hub-tag max-w-full" title={activity.server}>
                        <span className="truncate">{activity.server}</span>
                      </span>
                    </div>
                  </td>
                  <td
                    className="hub-mono hub-num hidden whitespace-nowrap px-3 py-2.5 text-right text-[12px] md:table-cell"
                    style={{ color: 'var(--hub-ink-2)' }}
                  >
                    {formatDuration(activity.duration)}
                  </td>
                  <td className="px-3 py-2.5">
                    <span
                      className={`hub-status max-w-full ${activity.status === 'success' ? 'ok' : 'err'}`}
                    >
                      <span className="hub-dot" />
                      <span className="hub-status-label">
                        {activity.status === 'success'
                          ? t('activity.statusSuccess')
                          : t('activity.statusError')}
                      </span>
                    </span>
                  </td>
                  <td className="hidden px-3 py-2.5 lg:table-cell">
                    <div
                      className="truncate text-[12px]"
                      style={{ color: 'var(--hub-ink-2)' }}
                      title={activity.username || undefined}
                    >
                      {activity.username || '—'}
                    </div>
                    {sourceMeta && (
                      <div
                        className="hub-mono truncate text-[11px]"
                        style={{ color: 'var(--hub-ink-3)' }}
                        title={sourceMeta}
                      >
                        {sourceMeta}
                      </div>
                    )}
                  </td>
                  <td className="px-2 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleViewDetails(activity);
                      }}
                      className="hub-icon-btn sm"
                      aria-label={t('common.view')}
                      title={t('common.view')}
                    >
                      <Eye size={14} aria-hidden="true" />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  };

  // Render detail modal
  const renderDetailModal = () => {
    if (!showDetailModal || !selectedActivity) return null;

    const inputData = safeParseJSON(selectedActivity.input);
    const outputData = safeParseJSON(selectedActivity.output);

    return createPortal(
      <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[70]" role="dialog" aria-modal="true" aria-label={t('activity.details')}>
        <div
          className="hub-card max-w-4xl w-full mx-4 flex flex-col"
          style={{ boxShadow: '0 8px 24px rgba(0,0,0,0.12)', maxHeight: '90vh' }}
        >
          <div
            className="flex items-center justify-between px-5 py-3 flex-shrink-0"
            style={{ borderBottom: '1px solid var(--hub-line-2)' }}
          >
            <h3 className="hub-card-title">{t('activity.details')}</h3>
            <button
              onClick={() => { setShowDetailModal(false); setShowResponseModal(false); }}
              className="hub-icon-btn sm"
              aria-label={t('app.closeButton')}
            >
              <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            </button>
          </div>
          <div className="px-6 py-4 overflow-y-auto flex-1 min-h-0" style={{ minHeight: 0 }}>
            <div className="grid grid-cols-2 gap-4 mb-4">
              <div>
                <label className="block text-sm font-medium text-gray-500 dark:text-gray-400">
                  {t('activity.timestamp')}
                </label>
                <p className="text-gray-900 dark:text-white">
                  {formatTimestamp(selectedActivity.createdAt)}
                </p>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-500 dark:text-gray-400">
                  {t('activity.duration')}
                </label>
                <p className="text-gray-900 dark:text-white">
                  {formatDuration(selectedActivity.duration)}
                </p>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-500 dark:text-gray-400">
                  {t('activity.server')}
                </label>
                <p className="text-gray-900 dark:text-white font-mono">{selectedActivity.server}</p>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-500 dark:text-gray-400">
                  {t('activity.tool')}
                </label>
                <p className="text-gray-900 dark:text-white font-mono">{selectedActivity.tool}</p>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-500 dark:text-gray-400">
                  {t('activity.status')}
                </label>
                <span
                  className={`px-2 py-1 rounded text-xs font-medium ${
                    selectedActivity.status === 'success'
                      ? 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200'
                      : 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200'
                  }`}
                >
                  {selectedActivity.status === 'success'
                    ? t('activity.statusSuccess')
                    : t('activity.statusError')}
                </span>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-500 dark:text-gray-400">
                  {t('activity.group')}
                </label>
                <p className="text-gray-900 dark:text-white">{selectedActivity.group || '-'}</p>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-500 dark:text-gray-400">
                  {t('activity.sourceIp')}
                </label>
                <p className="text-gray-900 dark:text-white font-mono">
                  {selectedActivity.sourceIp || '-'}
                </p>
              </div>
              {selectedActivity.keyName && (
                <div>
                  <label className="block text-sm font-medium text-gray-500 dark:text-gray-400">
                    {t('activity.key')}
                  </label>
                  <p className="text-gray-900 dark:text-white">{selectedActivity.keyName}</p>
                </div>
              )}
            </div>

            {selectedActivity.errorMessage && (
              <div className="mb-4">
                <label className="block text-sm font-medium text-red-500 mb-1">
                  {t('activity.errorMessage')}
                </label>
                <div className="bg-red-50 dark:bg-red-900/20 rounded p-3 text-sm text-red-800 dark:text-red-200">
                  {selectedActivity.errorMessage}
                </div>
              </div>
            )}

            {inputData && (
              <div className="mb-4">
                <label className="block text-sm font-medium text-gray-500 dark:text-gray-400 mb-1">
                  {t('activity.input')}
                </label>
                <pre className="bg-gray-100 dark:bg-gray-700 rounded p-3 text-sm overflow-auto">
                  {typeof inputData === 'string' ? inputData : JSON.stringify(inputData, null, 2)}
                </pre>
              </div>
            )}

            {outputData && (
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-sm font-medium text-gray-500 dark:text-gray-400">
                    {t('activity.output')}
                  </label>
                  {(() => {
                    const responseText = extractResponseText(outputData);
                    return responseText ? (
                      <button
                        onClick={() => setShowResponseModal(true)}
                        className="hub-btn text-xs"
                      >
                        {t('activity.viewResponse')}
                      </button>
                    ) : null;
                  })()}
                </div>
                <pre className="bg-gray-100 dark:bg-gray-700 rounded p-3 text-sm overflow-auto">
                  {typeof outputData === 'string'
                    ? outputData
                    : JSON.stringify(outputData, null, 2)}
                </pre>
              </div>
            )}
          </div>
        </div>
      </div>,
      document.body,
    );
  };

  // Response-content modal: the output's `content[].text` formatted for
  // reading (JSON pretty-printed; raw text otherwise). Large content scrolls.
  const renderResponseModal = () => {
    if (!showResponseModal || !selectedActivity) return null;
    const outputData = safeParseJSON(selectedActivity.output);
    const responseText = outputData ? extractResponseText(outputData) : null;
    const formatted = responseText !== null ? formatResponseText(responseText) : '';
    return createPortal(
      <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[80]" role="dialog" aria-modal="true" aria-label={t('activity.viewResponse')}>
        <div
          className="hub-card max-w-5xl w-full mx-4 flex flex-col"
          style={{ boxShadow: '0 8px 24px rgba(0,0,0,0.12)', maxHeight: '90vh' }}
        >
          <div
            className="flex items-center justify-between px-5 py-3 flex-shrink-0"
            style={{ borderBottom: '1px solid var(--hub-line-2)' }}
          >
            <h3 className="hub-card-title">{t('activity.responseContent')}</h3>
            <div className="flex items-center gap-2">
              <button
                onClick={async () => {
                  const ok = await copyText(formatted);
                  showToast(
                    ok
                      ? t('common.copySuccess') || 'Copied to clipboard'
                      : t('common.copyFailed') || 'Copy failed',
                    ok ? 'success' : 'error',
                  );
                }}
                className="hub-btn text-xs"
              >
                {t('common.copy')}
              </button>
              <button
                onClick={() => setShowResponseModal(false)}
                className="hub-icon-btn"
                aria-label={t('app.closeButton')}
              >
                <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                  <path
                    fillRule="evenodd"
                    d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z"
                    clipRule="evenodd"
                  />
                </svg>
              </button>
            </div>
          </div>
          <div className="px-5 py-4 overflow-auto flex-1">
            <pre
              className="bg-gray-100 dark:bg-gray-700 rounded p-3 text-sm whitespace-pre-wrap break-words"
              style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
            >
              {formatted}
            </pre>
          </div>
        </div>
      </div>,
      document.body,
    );
  };

  return (
    <div>
      <div className="flex items-end justify-between gap-4 mb-6">
        <div>
          <h1 className="hub-h1">{t('activity.title')}</h1>
          <p className="hub-sub">
            <span className="hub-num">{pagination?.total ?? activities.length}</span> {t('common.countEntry', { count: pagination?.total ?? activities.length })}
          </p>
        </div>
        {canClearLogs && (
        <button
          onClick={() => setShowCleanupConfirm(true)}
          className="hub-btn danger"
          disabled={cleaning}
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            className="h-3.5 w-3.5"
            viewBox="0 0 20 20"
            fill="currentColor"
          >
            <path
              fillRule="evenodd"
              d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z"
              clipRule="evenodd"
            />
          </svg>
          {t('activity.cleanup')}
        </button>
        )}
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
          <span className="truncate text-[13px]">{error}</span>
          <button className="hub-icon-btn sm" onClick={() => setError(null)} aria-label={t('app.closeButton')}>
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="h-3 w-3"
              viewBox="0 0 20 20"
              fill="currentColor"
            >
              <path
                fillRule="evenodd"
                d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z"
                clipRule="evenodd"
              />
            </svg>
          </button>
        </div>
      )}

      {/* Stats always visible */}
      {renderStats()}
      {renderFilters()}

      {isLoading && activities.length === 0 ? (
        <div className="hub-card p-10 text-center" style={{ color: 'var(--hub-ink-3)' }}>
          {t('app.loading')}
        </div>
      ) : (
        <>
          {renderActivityTable()}

          {/* Pagination */}
          <div className="flex items-center mt-6">
            <div className="flex-[2] text-sm text-gray-500 dark:text-gray-400">
              {pagination &&
                t('common.showing', {
                  start: (pagination.page - 1) * pagination.limit + 1,
                  end: Math.min(pagination.page * pagination.limit, pagination.total),
                  total: pagination.total,
                })}
            </div>
            <div className="flex-[4] flex justify-center">
              {pagination && pagination.totalPages > 1 && (
                <Pagination
                  currentPage={currentPage}
                  totalPages={pagination.totalPages}
                  onPageChange={setCurrentPage}
                  disabled={isLoading}
                />
              )}
            </div>
            <div className="flex-[2] flex items-center justify-end space-x-2">
              <label htmlFor="perPage" className="text-sm text-gray-500 dark:text-gray-400">
                {t('common.itemsPerPage')}:
              </label>
              <Select
                id="perPage"
                value={String(itemsPerPage)}
                onChange={(nextValue) => {
                  setItemsPerPage(Number(nextValue));
                  setCurrentPage(1);
                }}
                disabled={isLoading}
                size="sm"
                className="w-20"
                options={[
                  { value: '10', label: '10' },
                  { value: '20', label: '20' },
                  { value: '50', label: '50' },
                  { value: '100', label: '100' },
                ]}
              />
            </div>
          </div>
        </>
      )}

      {renderDetailModal()}
      {renderResponseModal()}
      <ConfirmDialog
        isOpen={showCleanupConfirm}
        onClose={() => setShowCleanupConfirm(false)}
        onConfirm={handleCleanup}
        title={t('activity.cleanup')}
        message={t('activity.confirmCleanup')}
        variant="danger"
      />
    </div>
  );
};

export default ActivityPage;
