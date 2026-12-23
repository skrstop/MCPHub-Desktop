import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { RefreshCw, Plus, ChevronRight, AlertCircle, AlertTriangle, Wrench } from 'lucide-react';
import { useServerData } from '@/hooks/useServerData';
import { useSettingsData } from '@/hooks/useSettingsData';
import { useCostData } from '@/hooks/useCostData';
import { formatTokens } from '@/utils/contextCost';
import { serverCostRevision } from '@/utils/costRevision';
import { apiGet } from '@/utils/fetchInterceptor';
import { buildMcpClientConfig, mcpConfigUsesTokenPlaceholder } from '@/utils/mcpConfig';
import { isTauri } from '@/utils/tauriClient';
import { AdminToolsDialog } from '@/components/AdminToolsDialog';
import { getSmartRoutingPath } from '@/utils/runtime';
import { Server } from '@/types';
import { EndpointCopy } from '@/components/ui/EndpointCopy';
import { ServerStatusDot } from '@/components/ui/StatusDot';
import { useHttpServerStatus } from '@/components/HttpServerStatusListener';

const Stat: React.FC<{ label: string; value: React.ReactNode; tone?: 'ok' | 'warn' | 'err' | 'muted' | 'default' }> = ({
  label,
  value,
  tone = 'default',
}) => {
  const toneColor =
    tone === 'ok'
      ? 'oklch(0.4 0.13 145)'
      : tone === 'warn'
        ? 'oklch(0.45 0.13 80)'
        : tone === 'err'
          ? 'oklch(0.45 0.18 25)'
          : tone === 'muted'
            ? 'var(--hub-ink-3)'
            : 'var(--hub-ink)';
  return (
    <div className="hub-card" style={{ padding: '14px 16px' }}>
      <div className="text-[12px]" style={{ color: 'var(--hub-ink-3)' }}>
        {label}
      </div>
      <div
        className="hub-num [overflow-wrap:anywhere]"
        style={{
          fontSize: 26,
          fontWeight: 500,
          letterSpacing: '-0.02em',
          lineHeight: 1.1,
          marginTop: 8,
          color: value === 0 ? 'var(--hub-ink)' : toneColor,
        }}
      >
        {value}
      </div>
    </div>
  );
};

const transportLabel = (t: any, type?: string) => {
  if (!type) return null;
  if (type === 'stdio') return t('server.typeStdio') || 'stdio';
  if (type === 'sse') return t('server.typeSse') || 'sse';
  if (type === 'streamable-http') return t('server.typeStreamableHttp') || 'http';
  if (type === 'openapi') return t('server.typeOpenapi') || 'openapi';
  if (type === 'graphql') return t('server.typeGraphql') || 'graphql';
  if (type === 'builtin') return t('server.typeBuiltin') || 'builtin';
  return type;
};

const DashboardPage: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { allServers, error, setError, isLoading, triggerRefresh } = useServerData({
    refreshOnMount: true,
  });
  const { installConfig, routingConfig, bearerKeys, smartRoutingConfig } = useSettingsData();

  // Smart Routing context footprint: token estimate of the $smart meta tools
  // as a client would receive them (backend computes from the real definitions).
  const [smartMetaTokens, setSmartMetaTokens] = useState<number | null>(null);
  // Manual-refresh counter: bumping it re-runs the status fetch below.
  const [smartMetaRefreshKey, setSmartMetaRefreshKey] = useState(0);
  useEffect(() => {
    if (!smartRoutingConfig?.enabled) {
      setSmartMetaTokens(null);
      return;
    }
    let cancelled = false;
    apiGet<{ success?: boolean; data?: { metaToolsContextTokens?: number | null } }>(
      '/smart-routing/status',
    )
      .then((res) => {
        // Tauri invoke path wraps the payload as { success, data }.
        const envelope = res as {
          data?: { metaToolsContextTokens?: number | null };
          metaToolsContextTokens?: number | null;
        };
        const payload = envelope?.data ?? envelope;
        if (!cancelled) setSmartMetaTokens(payload?.metaToolsContextTokens ?? null);
      })
      .catch(() => {
        if (!cancelled) setSmartMetaTokens(null);
      });
    return () => {
      cancelled = true;
    };
  }, [smartRoutingConfig?.enabled, smartMetaRefreshKey]);
  // Revision tracks server status/tool changes so costs refetch when servers
  // connect after mount — otherwise the footprint stays at its initial 0.
  const costRevision = useMemo(() => serverCostRevision(allServers), [allServers]);
  const { serverCosts, refetchForce: refetchCosts } = useCostData(costRevision);
  const { failure: httpFailure, openDialog: openHttpFailDialog } = useHttpServerStatus();

  const [hasLoaded, setHasLoaded] = React.useState(false);
  const [showAdminTools, setShowAdminTools] = React.useState(false);
  // Manual refresh: previously only refreshed the server list — the context
  // footprint (costs), group count, smart-routing footprint and settings were
  // left stale (the reported "refresh button does nothing" symptom). All
  // independent sources are refetched here; `refreshing` gives the button a
  // visible spin while the slowest source (costs) is in flight.
  const [refreshing, setRefreshing] = React.useState(false);
  const handleManualRefresh = React.useCallback(() => {
    setRefreshing(true);
    triggerRefresh();
    setSmartMetaRefreshKey((k) => k + 1);
    setGroupRefreshKey((k) => k + 1);
    void refetchCosts().finally(() => setRefreshing(false));
  }, [triggerRefresh, refetchCosts]);
  // Group count for the stats row — lightweight standalone fetch (the
  // dashboard does not need the full Group objects, just the count).
  const [groupCount, setGroupCount] = React.useState<number | null>(null);
  // Manual-refresh counter: bumping it re-runs the groups fetch below.
  const [groupRefreshKey, setGroupRefreshKey] = React.useState(0);
  React.useEffect(() => {
    let disposed = false;
    apiGet<{ success?: boolean; data?: unknown[] }>('/groups')
      .then((res) => {
        if (!disposed) {
          setGroupCount(res && res.success && Array.isArray(res.data) ? res.data.length : null);
        }
      })
      .catch(() => {
        if (!disposed) setGroupCount(null);
      });
    return () => {
      disposed = true;
    };
  }, [groupRefreshKey]);
  React.useEffect(() => {
    // Mark as loaded once the first loading cycle finishes (isLoading went true → false).
    // If the initial load returns 0 servers with no error, isLoading transitions
    // true → false which still triggers this effect with isLoading=false.
    if (!isLoading && !hasLoaded) {
      setHasLoaded(true);
    }
  }, [isLoading, hasLoaded]);

  const stats = useMemo(
    () => ({
      total: allServers.length,
      online: allServers.filter((s: Server) => s.status === 'connected').length,
      disabled: allServers.filter((s: Server) => s.enabled === false).length,
      offline: allServers.filter(
        (s: Server) => s.status === 'disconnected' && s.enabled !== false,
      ).length,
      connecting: allServers.filter(
        (s: Server) =>
          (s.status === 'connecting' || s.status === 'oauth_required') && s.enabled !== false,
      ).length,
      tools: allServers.reduce((acc, s) => acc + (s.tools?.length || 0), 0),
    }),
    [allServers],
  );

  const footprint = useMemo(
    () => serverCosts.filter((c) => c.connected).reduce((acc, c) => acc + c.exposed, 0),
    [serverCosts],
  );

  const recentServers = useMemo(() => allServers.slice(0, 6), [allServers]);
  // Desktop: construct baseUrl from httpPort setting, fallback to installConfig.baseUrl
  const baseUrl = useMemo(() => {
    // In desktop mode, use httpPort from routing config
    const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
    if (isTauri && routingConfig?.httpPort) {
      return `http://localhost:${routingConfig.httpPort}`;
    }
    return installConfig?.baseUrl?.replace(/\/+$/, '') || '';
  }, [installConfig?.baseUrl, routingConfig?.httpPort]);

  // Builds a ready-to-paste MCP client config (mcpServers block) pointing at the
  // given endpoint URL, so someone else can drop it into Claude Desktop /
  // Cursor. Includes the Bearer auth header when bearer auth is enabled, since
  // the hub would reject the connection otherwise. Passed to each EndpointCopy
  // row as `configValue` — the per-row config-copy button lives beside the URL
  // copy button.
  const buildMcpConfigJson = (endpointUrl: string): string =>
    buildMcpClientConfig(endpointUrl, routingConfig, bearerKeys);
  const configCopiedMessage = !routingConfig?.enableBearerAuth
    ? t('pages.dashboard.mcpConfigCopied') || 'MCP client config copied to clipboard'
    : mcpConfigUsesTokenPlaceholder(routingConfig, bearerKeys)
      ? t('pages.dashboard.mcpConfigCopiedPlaceholder') ||
        'MCP client config copied. Bearer auth is on — replace <your-bearer-token> with the key you want to use (copy it from Bearer key management).'
      : t('pages.dashboard.mcpConfigCopiedWithAuth') ||
        'MCP client config copied (includes Bearer auth header)';


  const showSkeleton = !hasLoaded;

  return (
    <div className="@container">
      {showAdminTools && <AdminToolsDialog onClose={() => setShowAdminTools(false)} />}
      {/* Header */}
      <div className="flex items-end justify-between gap-4 mb-6">
        <div>
          {/* 查看工具按钮紧贴标题右侧（与服务器页同布局）。 */}
          <div className="flex items-center gap-2">
            <h1 className="hub-h1">{t('pages.dashboard.title')}</h1>
            {/* T5.3：admin MCP 工具目录入口（文档性只读弹窗）。 */}
            <button
              className="hub-btn sm"
              title={t('pages.dashboard.viewToolsHint')}
              onClick={() => setShowAdminTools(true)}
            >
              <Wrench size={13} /> {t('pages.dashboard.viewTools')}
            </button>
          </div>
          <p className="hub-sub">
            {t('pages.dashboard.totalServers')} · <span className="hub-num">{stats.total}</span>
            {'  ·  '}
            {t('pages.dashboard.onlineServers')} · <span className="hub-num">{stats.online}</span>
          </p>
        </div>
        <div className="flex gap-2">
          {/* MCP HTTP service down (e.g. firewall blocked the port): persistent
              warning triangle — re-opens the failure dialog with retry. Hidden
              once the service recovers. */}
          {httpFailure && (
            <button
              className="hub-btn"
              onClick={openHttpFailDialog}
              title={t('pages.dashboard.httpFailBadgeHint') || 'Click to view the failure reason and retry'}
              style={{
                color: 'oklch(0.45 0.18 25)',
                borderColor: 'oklch(0.85 0.1 25)',
                background: 'oklch(0.97 0.03 25)',
              }}
            >
              <AlertTriangle size={14} className="animate-pulse" />
              {t('pages.dashboard.httpFailBadge') || 'MCP HTTP service is not running'}
            </button>
          )}
          <button className="hub-btn" onClick={handleManualRefresh} disabled={refreshing}>
            <RefreshCw size={13} className={refreshing ? 'animate-spin' : undefined} />
            {t('common.refresh')}
          </button>
          <button className="hub-btn primary" onClick={() => navigate('/servers')}>
            <Plus size={13} /> {t('server.add')}
          </button>
        </div>
      </div>

      {error && (
        <div
          className="hub-card flex items-center justify-between gap-3 mb-5"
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
            ✕
          </button>
        </div>
      )}

      {/* Stat row */}
      {showSkeleton ? (
        <>
          <div className="grid grid-cols-2 @md:grid-cols-3 @5xl:grid-cols-6 gap-3 mb-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <div
                key={i}
                className="hub-card animate-pulse"
                style={{ padding: '14px 16px', height: 78 }}
              />
            ))}
          </div>
          <div className="grid grid-cols-2 @md:grid-cols-3 @5xl:grid-cols-6 gap-3 mb-6">
            <div className="hub-card animate-pulse" style={{ padding: '14px 16px', height: 78 }} />
            {smartRoutingConfig?.enabled && (
              <div className="hub-card animate-pulse" style={{ padding: '14px 16px', height: 78 }} />
            )}
          </div>
        </>
      ) : (
        <>
          <div className="grid grid-cols-2 @md:grid-cols-3 @5xl:grid-cols-6 gap-3 mb-3">
            <Stat label={t('pages.dashboard.totalServers')} value={stats.total} />
            <Stat label={t('pages.dashboard.onlineServers')} value={stats.online} tone="ok" />
            <Stat label={t('pages.dashboard.connectingServers')} value={stats.connecting} tone="warn" />
            <Stat label={t('pages.dashboard.offlineServers')} value={stats.offline} tone="err" />
            <Stat label={t('pages.dashboard.disabledServers')} value={stats.disabled} tone="muted" />
            <Stat label={t('pages.dashboard.groupCount')} value={groupCount ?? '—'} />
          </div>
          {/* Context footprints on their own row (total + smart-routing). */}
          <div className="grid grid-cols-2 @md:grid-cols-3 @5xl:grid-cols-6 gap-3 mb-6">
            <Stat label={t('cost.totalFootprint')} value={formatTokens(footprint)} />
            {smartRoutingConfig?.enabled && smartMetaTokens !== null && (
              <Stat
                label={t('pages.dashboard.smartRoutingFootprint')}
                value={`${(smartMetaTokens / 1000).toFixed(1)}k`}
              />
            )}
          </div>
        </>
      )}

      {/* Recent servers */}
      {allServers.length > 0 && !showSkeleton && (
        <div className="hub-card @container mb-6">
          <div
            className="flex items-center justify-between px-4 py-3"
            style={{ borderBottom: '1px solid var(--hub-line-2)' }}
          >
            <h3 className="hub-card-title">{t('pages.dashboard.recentServers')}</h3>
            <button
              className="hub-btn ghost sm"
              style={{ color: 'var(--hub-ink-3)' }}
              onClick={() => navigate('/servers')}
            >
              {t('common.viewAll') || 'View all'}
              <ChevronRight size={12} />
            </button>
          </div>
          <div className="hub-row head hub-mono hub-grid-recent">
            <div>{t('server.name')}</div>
            <div>{t('server.status')}</div>
            <div className="hidden @[540px]:block">{t('common.type') || 'Transport'}</div>
            <div>{t('server.tools')}</div>
            <div className="hidden @[880px]:block">{t('server.prompts')}</div>
            <div className="hidden @[880px]:block">{t('nav.resources')}</div>
            <div className="hidden @[880px]:block">{t('server.enabled')}</div>
          </div>
          {recentServers.map((s) => (
            <div
              key={s.name}
              className="hub-row hover cursor-pointer hub-grid-recent"
              onClick={() => navigate('/servers')}
            >
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="hub-mono truncate"
                  style={{ fontSize: 13, color: s.enabled === false ? 'var(--hub-ink-3)' : 'var(--hub-ink)' }}
                >
                  {s.name}
                </span>
                {s.error && <AlertCircle size={13} className="text-[var(--hub-err)] flex-shrink-0" />}
              </div>
              <div className="min-w-0">
                <ServerStatusDot status={s.status} enabled={s.enabled} />
              </div>
              <div className="hidden @[540px]:block min-w-0">
                {s.config?.type ? (
                  <span className="hub-tag" title={transportLabel(t, s.config.type) ?? undefined}>
                    {transportLabel(t, s.config.type)}
                  </span>
                ) : (
                  <span style={{ color: 'var(--hub-ink-3)', fontSize: 12 }}>—</span>
                )}
              </div>
              <div className="hub-num hub-mono" style={{ fontSize: 12.5 }}>
                {s.tools?.length || 0}
              </div>
              <div
                className="hub-num hub-mono hidden @[880px]:block"
                style={{ fontSize: 12.5, color: 'var(--hub-ink-2)' }}
              >
                {s.prompts?.length || 0}
              </div>
              <div
                className="hub-num hub-mono hidden @[880px]:block"
                style={{ fontSize: 12.5, color: 'var(--hub-ink-2)' }}
              >
                {s.resources?.length || 0}
              </div>
              <div
                className="text-[12px] hidden @[880px]:block"
                style={{ color: s.enabled !== false ? 'var(--hub-ok)' : 'var(--hub-ink-3)' }}
              >
                {s.enabled !== false ? '✓' : '—'}
              </div>
            </div>
          ))}
        </div>
      )}

            {/* Endpoint quick-access */}
      <div className="hub-card mb-5" style={{ padding: 16 }}>
        <div className="flex justify-between items-start gap-3 mb-3">
          <div>
            <h3 className="hub-card-title">{t('pages.dashboard.endpoints') || 'MCP Endpoints'}</h3>
            <p className="hub-sub" style={{ marginTop: 2 }}>
              {t('pages.dashboard.endpointsHint') ||
                'Use these URLs in Claude Desktop, Cursor, or any MCP client'}
            </p>
          </div>
          {!isTauri() && (
            <a
              className="hub-btn ghost"
              href="https://docs.mcphub.app"
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: 'var(--hub-ink-3)' }}
            >
              {t('common.docs') || 'Docs'} →
            </a>
          )}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          <EndpointCopy
            className="hub-endpoint-wrap"
            label="ALL"
            url={`${baseUrl}/mcp`}
            configValue={() => buildMcpConfigJson(`${baseUrl}/mcp`)}
            configCopiedMessage={configCopiedMessage}
          />
          <EndpointCopy
            className="hub-endpoint-wrap"
            label="SERVER/GROUP"
            url={`${baseUrl}/mcp/${t('pages.dashboard.namePlaceholder') || '<server-or-group>'}`}
            copyValue={`${baseUrl}/mcp/${t('pages.dashboard.namePlaceholder') || '<server-or-group>'}`}
            configValue={() =>
              buildMcpConfigJson(`${baseUrl}/mcp/${t('pages.dashboard.namePlaceholder') || '<server-or-group>'}`)
            }
            configCopiedMessage={configCopiedMessage}
          />
          {/* SMART routing: desktop runs the smart meta-tool via the local Model & Vector runtime.
              Group/server suffix is optional — shown in parentheses, copied URL stays clean. */}
          <EndpointCopy
            label="SMART"
            url={`${baseUrl}/mcp/${getSmartRoutingPath()}(/${t('pages.dashboard.namePlaceholder') || '<server-or-group>'})`}
            copyValue={`${baseUrl}/mcp/${getSmartRoutingPath()}`}
            configValue={() => buildMcpConfigJson(`${baseUrl}/mcp/${getSmartRoutingPath()}`)}
            configCopiedMessage={configCopiedMessage}
          />        </div>
      </div>

      {/* OpenAPI endpoint quick-access — spec URLs for OpenWebUI-style clients */}
      <div className="hub-card mb-5" style={{ padding: 16 }}>
        <div className="flex justify-between items-start gap-3 mb-3">
          <div>
            <h3 className="hub-card-title">{t('pages.dashboard.openapiTitle') || 'OpenAPI Endpoints'}</h3>
            <p className="hub-sub" style={{ marginTop: 2 }}>
              {t('pages.dashboard.openapiHint') ||
                'Import a spec into OpenWebUI, Swagger UI, or any OpenAPI-compatible client to call MCP tools'}
            </p>
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          <EndpointCopy
            className="hub-endpoint-wrap"
            label="ALL"
            url={`${baseUrl}/api/openapi.json`}
            copyValue={`${baseUrl}/api/openapi.json`}
          />
          <EndpointCopy
            className="hub-endpoint-wrap"
            label="SERVER/GROUP"
            url={`${baseUrl}/api/${t('pages.dashboard.openapiNamePlaceholder') || '<server-name>'}/openapi.json`}
            copyValue={`${baseUrl}/api/${t('pages.dashboard.openapiNamePlaceholder') || '<server-name>'}/openapi.json`}
          />
          {/* SMART: OpenAPI spec of the smart meta-tool (search/describe/call) for OpenWebUI-style clients.
              Optional server/group scope in parentheses; copied URL is the unscoped spec. */}
          <EndpointCopy
            className="hub-endpoint-wrap"
            label="SMART"
            url={`${baseUrl}/api/$smart(/${t('pages.dashboard.openapiNamePlaceholder') || '<server-name>'})/openapi.json`}
            copyValue={`${baseUrl}/api/$smart/openapi.json`}
          />
        </div>
        <p className="hub-sub" style={{ marginTop: 10 }}>
          {t('pages.dashboard.openapiUsage') ||
            'Replace the placeholder with a server or group name. Simple-parameter tools become GET calls, the rest take a POST JSON body. Requests need a Bearer Key when authentication is enabled.'}
        </p>
      </div>
    </div>
  );
};

export default DashboardPage;
