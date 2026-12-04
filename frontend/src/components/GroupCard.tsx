import { useState, useRef, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Edit3, Trash2, Copy, Check, Link as LinkIcon, FileCode, ChevronDown, Wrench, X, Sparkles, Loader2 } from 'lucide-react';
import { Group, Server, IGroupServerConfig, GroupCost } from '@/types';
import DeleteDialog from '@/components/ui/DeleteDialog';
import CopyClientConfigDialog from '@/components/ui/CopyClientConfigDialog';
import {
  ACCESS_TOKEN_PLACEHOLDER,
  type ClientSnippetTarget,
} from '@/utils/mcpClientSnippets';
import { copyText } from '@/utils/clipboard';
import { getGroupTools } from '@/services/groupService';
import { useToast } from '@/contexts/ToastContext';
import { useSettingsData } from '@/hooks/useSettingsData';
import { formatTokens, percentSaved } from '@/utils/contextCost';

/** Smart Routing meta tools — exclusive to $smart, never group-visible. */
const SMART_META_TOOLS = ['smart_route_search', 'smart_route_describe', 'smart_route_call'];

interface GroupCardProps {
  group: Group;
  servers: Server[];
  onEdit?: (group: Group) => void;
  onDelete?: (groupId: string) => void;
  cost?: GroupCost;
}

const getServerNames = (servers: string[] | IGroupServerConfig[]): string[] =>
  servers.map((server) => (typeof server === 'string' ? server : server.name));

const getServerConfig = (group: Group, serverName: string): IGroupServerConfig => {
  const server = group.servers.find((s) =>
    typeof s === 'string' ? s === serverName : s.name === serverName,
  );
  if (!server) return { name: serverName, tools: 'all', prompts: 'all', resources: 'all' };
  if (typeof server === 'string') {
    return { name: server, tools: 'all', prompts: 'all', resources: 'all' };
  }
  return server;
};

const getServerDisplayName = (group: Group, serverName: string): string => {
  const config = getServerConfig(group, serverName);
  return config.alias?.trim() || serverName;
};

const GroupCard = ({ group, servers, onEdit, onDelete, cost }: GroupCardProps) => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const { installConfig, nameSeparator, routingConfig } = useSettingsData();
  const baseUrl = useMemo(() => {
    const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
    if (isTauri && routingConfig?.httpPort) {
      return `http://localhost:${routingConfig.httpPort}`;
    }
    return installConfig?.baseUrl?.replace(/\/+$/, '') || '';
  }, [installConfig?.baseUrl, routingConfig?.httpPort]);

  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [clientConfigTarget, setClientConfigTarget] = useState<ClientSnippetTarget | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showCopyDropdown, setShowCopyDropdown] = useState(false);
  const [showTools, setShowTools] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handle = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setShowCopyDropdown(false);
      }
    };
    document.addEventListener('mousedown', handle);
    return () => document.removeEventListener('mousedown', handle);
  }, []);

  const doCopy = async (text: string) => {
    const ok = await copyText(text);
    if (ok) {
      setCopied(true);
      setShowCopyDropdown(false);
      showToast(t('common.copySuccess') || 'Copied', 'success');
      // Two copies within 1.5s: clear the previous timer or it cancels the
      // NEW one and the checkmark sticks forever.
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1500);
    } else {
      showToast(t('common.copyFailed') || 'Copy failed', 'error');
    }
  };

  // Path segments are URL-encoded for ALL consumers: group names may contain
  // spaces/CJK, and the copy buttons hand users a URL every MCP/REST client
  // must be able to request — a raw `my tools` in the clipboard is simply a
  // broken URL, not a style choice.
  const groupEndpoint = `${baseUrl}/mcp/${encodeURIComponent(group.name)}`;
  const clientConfigEndpoint = groupEndpoint;
  const groupOpenApiEndpoint = `${baseUrl}/api/${encodeURIComponent(group.name)}`;

  const serverNames = getServerNames(group.servers);
  // Disabled member servers are hidden from the routing diagram — they
  // contribute nothing (no live tools, not callable) and would otherwise
  // render as confusing "0/0 tools" rows. Their membership is preserved
  // in the group config (re-enabling the server restores the row).
  const groupServers = servers.filter(
    (s) => serverNames.includes(s.name) && s.enabled !== false,
  );

  const tally = (server: Server) => {
    const cfg = getServerConfig(group, server.name);
    const prefix = `${server.name}${nameSeparator}`;
    // Smart meta tools never count toward group visibility (excluded from
    // the selection UI and filtered server-side in group scopes).
    const allTools = (server.tools || []).filter((t) => !SMART_META_TOOLS.includes(t.name));
    const allPrompts = server.prompts || [];
    const allResources = server.resources || [];

    const visibleTools = Array.isArray(cfg.tools)
      ? allTools.filter((t) => {
          if (t.enabled === false) return false;
          const short = t.name.startsWith(prefix) ? t.name.slice(prefix.length) : t.name;
          return cfg.tools!.includes(short);
        }).length
      : allTools.filter((t) => t.enabled !== false).length;
    const visiblePrompts = Array.isArray(cfg.prompts)
      ? allPrompts.filter((p) => {
          if (p.enabled === false) return false;
          const short = p.name.startsWith(prefix) ? p.name.slice(prefix.length) : p.name;
          return cfg.prompts!.includes(short);
        }).length
      : allPrompts.filter((p) => p.enabled !== false).length;
    const visibleResources = Array.isArray(cfg.resources)
      ? allResources.filter((r) => r.enabled !== false && cfg.resources!.includes(r.uri)).length
      : allResources.filter((r) => r.enabled !== false).length;

    return {
      visibleTools,
      totalTools: allTools.length,
      visiblePrompts,
      totalPrompts: allPrompts.length,
      visibleResources,
      totalResources: allResources.length,
    };
  };

  const totalVisibleTools = groupServers.reduce((acc, s) => acc + tally(s).visibleTools, 0);
  const totalVisibleResources = groupServers.reduce((acc, s) => acc + tally(s).visibleResources, 0);
  const totalVisiblePrompts = groupServers.reduce((acc, s) => acc + tally(s).visiblePrompts, 0);

  return (
    <div className="hub-card flex h-full flex-col overflow-visible">
      {/* Header */}
      <div
        className="flex items-start gap-3 px-4 py-3"
        style={{ borderBottom: '1px solid var(--hub-line-2)' }}
      >
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span style={{ fontSize: 15, fontWeight: 600, letterSpacing: '-0.015em' }}>
              {group.name}
            </span>
            <span
              className="hub-mono"
              style={{
                fontSize: 11,
                color: 'var(--hub-ink-3)',
                padding: '0 6px',
                border: '1px solid var(--hub-line)',
                borderRadius: 4,
                height: 18,
                display: 'inline-flex',
                alignItems: 'center',
              }}
              title={group.id}
            >
              {group.id}
            </span>
          </div>
          {group.description && (
            <div style={{ fontSize: 12.5, color: 'var(--hub-ink-3)', marginTop: 2 }}>
              {group.description}
            </div>
          )}
        </div>
        <div className="flex items-center gap-1" ref={dropdownRef}>
          <div className="relative">
            <button
              onClick={() => setShowCopyDropdown((v) => !v)}
              className="hub-icon-btn sm"
              title={t('common.copy')}
            >
              {copied ? <Check size={13} className="text-[var(--hub-ok)]" /> : <Copy size={13} />}
            </button>
            {showCopyDropdown && (
              <div
                className="absolute top-full right-0 mt-1 z-20 hub-card"
                style={{ minWidth: 160, padding: 4 }}
              >
                <button
                  onClick={() => doCopy(group.id)}
                  className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[13px] rounded-md hover:bg-[var(--hub-surface-hover)] text-left"
                >
                  <Copy size={12} /> {t('common.copyId')}
                </button>
                <button
                  onClick={() => doCopy(groupEndpoint)}
                  className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[13px] rounded-md hover:bg-[var(--hub-surface-hover)] text-left"
                >
                  <LinkIcon size={12} /> {t('common.copyUrl')}
                </button>
                <button
                  onClick={() => doCopy(groupOpenApiEndpoint)}
                  className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[13px] rounded-md hover:bg-[var(--hub-surface-hover)] text-left"
                >
                  <LinkIcon size={12} /> {t('common.copyOpenApiUrl')}
                </button>
                <button
                  onClick={() => {
                    setShowCopyDropdown(false);
                    setClientConfigTarget({
                      name: group.name,
                      url: clientConfigEndpoint,
                      headers: { Authorization: ACCESS_TOKEN_PLACEHOLDER },
                    });
                  }}
                  className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[13px] rounded-md hover:bg-[var(--hub-surface-hover)] text-left"
                >
                  <FileCode size={12} /> {t('clientConfig.menuItem')}
                </button>
              </div>
            )}
          </div>
          <button
            onClick={() => setShowTools(true)}
            className="hub-icon-btn sm"
            title={t('groups.viewTools')}
          >
            <Wrench size={13} />
          </button>
          {onEdit && (
          <button
            onClick={() => onEdit(group)}
            className="hub-icon-btn sm"
            title={t('groups.edit')}
          >
            <Edit3 size={13} />
          </button>
          )}
          {onDelete && (
          <button
            onClick={() => setShowDeleteDialog(true)}
            className="hub-icon-btn sm"
            title={t('groups.delete')}
            style={{ color: 'var(--hub-ink-3)' }}
          >
            <Trash2 size={13} />
          </button>
          )}
        </div>
      </div>

      {/* Routing diagram */}
      <div
        className="grid flex-1 items-center gap-3 px-4 py-3"
        style={{ gridTemplateColumns: '1.8fr 48px 1fr', minHeight: 180 }}
      >
        {/* Servers */}
        <div className="flex flex-col gap-1.5 max-h-[160px] overflow-y-auto pr-1">
          {groupServers.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--hub-ink-3)' }}>{t('groups.noServers')}</div>
          ) : (
            groupServers.map((s) => {
              const tn = tally(s);
              return (
                <div
                  key={s.name}
                  className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-md"
                  style={{
                    background: 'var(--hub-bg-2)',
                    border: '1px solid var(--hub-line-2)',
                  }}
                >
                  <span
                    className="inline-block flex-shrink-0"
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 50,
                      background:
                        s.status === 'connected'
                          ? 'var(--hub-ok)'
                          : s.status === 'connecting'
                            ? 'var(--hub-warn)'
                            : 'var(--hub-err)',
                    }}
                  />
                  <span className="hub-mono truncate flex-1" style={{ fontSize: 12.5 }}>
                    <span title={s.name}>{getServerDisplayName(group, s.name)}</span>
                  </span>
                  <span
                    className="hub-mono hub-num flex-shrink-0"
                    style={{ fontSize: 11, color: 'var(--hub-ink-3)' }}
                  >
                    {tn.visibleTools}/{tn.totalTools} tools
                  </span>
                </div>
              );
            })
          )}
        </div>

        {/* Flow */}
        <svg width="48" height="80" viewBox="0 0 80 80" className="self-center">
          {groupServers.length === 0 ? (
            <path
              d="M0,40 C30,40 50,40 80,40"
              stroke="var(--hub-line)"
              strokeWidth="1"
              fill="none"
              strokeDasharray="3 3"
            />
          ) : (
            groupServers.map((_, i) => {
              const y1 = 12 + (60 / Math.max(groupServers.length, 1)) * (i + 0.5);
              return (
                <path
                  key={i}
                  d={`M0,${y1} C 30,${y1} 50,40 80,40`}
                  stroke="var(--hub-line)"
                  strokeWidth="1"
                  fill="none"
                  strokeDasharray="3 3"
                />
              );
            })
          )}
          <circle cx="80" cy="40" r="4" fill="var(--hub-ink)" />
        </svg>

        {/* Endpoint */}
        <div
          className="px-3 py-2.5 rounded-md"
          style={{
            border: '1px solid var(--hub-line)',
            background: 'var(--hub-bg-2)',
          }}
        >
          <div className="hub-sect" style={{ marginBottom: 4 }}>
            endpoint
          </div>
          <div
            className="hub-mono break-all"
            style={{ fontSize: 12, color: 'var(--hub-ink-2)', lineHeight: 1.4 }}
          >
            <span style={{ color: 'var(--hub-ink-3)' }}>/mcp/</span>
            <b style={{ color: 'var(--hub-ink)', fontWeight: 600 }}>{group.name}</b>
          </div>
          <div
            className="hub-mono break-all"
            style={{ fontSize: 12, color: 'var(--hub-ink-2)', lineHeight: 1.4 }}
          >
            <span style={{ color: 'var(--hub-ink-3)' }}>/api/</span>
            <b style={{ color: 'var(--hub-ink)', fontWeight: 600 }}>{group.name}</b>
          </div>
          <div className="flex gap-1.5 mt-2">
            <button
              className="hub-btn sm flex-1 justify-center"
              onClick={() => doCopy(groupEndpoint)}
              title={t('common.copyUrl')}
            >
              <Copy size={11} /> MCP
            </button>
            <button
              className="hub-btn sm flex-1 justify-center"
              onClick={() => doCopy(groupOpenApiEndpoint)}
              title={t('common.copyOpenApiUrl')}
            >
              <Copy size={11} /> OpenAPI
            </button>
          </div>
        </div>
      </div>

      {/* Footer */}
      <div
        className="flex justify-between items-center px-4 py-2"
        style={{
          borderTop: '1px solid var(--hub-line-2)',
          background: 'var(--hub-bg-2)',
          fontSize: 12,
          color: 'var(--hub-ink-3)',
        }}
      >
        <div>
          <div className="hub-mono">
            <span style={{ color: 'var(--hub-ink-2)' }}>{groupServers.length}</span>{' '}
            {t('nav.servers').toLowerCase()} ·{' '}
            <span style={{ color: 'var(--hub-ink-2)' }}>{totalVisibleTools}</span>{' '}
            {t('server.tools').toLowerCase()} ·{' '}
            <span style={{ color: 'var(--hub-ink-2)' }}>{totalVisiblePrompts}</span>{' '}
            {t('server.prompts').toLowerCase()} ·{' '}
            <span style={{ color: 'var(--hub-ink-2)' }}>{totalVisibleResources}</span>{' '}
            {t('server.resources').toLowerCase()}
            {group.skillsDelivery && group.skillsDelivery !== 'native' && (
              <> ·{' '}
                <span
                  className="hub-tag"
                  title={t('groups.skillsDelivery')}
                >
                  {t('skills.title')}:{' '}
                  {t(
                    group.skillsDelivery === 'off'
                      ? 'groups.skillsDeliveryOff'
                      : group.skillsDelivery === 'tools'
                        ? 'groups.skillsDeliveryTools'
                        : 'groups.skillsDeliveryBoth',
                  )}
                </span>
              </>
            )}
          </div>
          {cost && (
            <div className="hub-mono mt-1" style={{ fontSize: 11.5, color: 'var(--hub-ink-3)' }}>
              <div title={t('cost.estimate')}>
                {t('cost.totalFootprint')}: {formatTokens(cost.direct.exposed)}/
                {formatTokens(cost.direct.gross)}
              </div>
              {cost.smartRouting && (
                <>
                  <div>
                    {t('cost.smartRouting')}: {formatTokens(cost.smartRouting.base)} (
                    {t('cost.saved', {
                      percent: percentSaved(cost.direct.exposed, cost.smartRouting.base),
                    })}
                    )
                  </div>
                  <div title={t('cost.smartRoutingPdHint')}>
                    {t('cost.smartRoutingPd')}:{' '}
                    {formatTokens(cost.smartRouting.progressiveDisclosure)}
                  </div>
                </>
              )}
              {cost.connectedCount < cost.totalCount && (
                <div>
                  {t('cost.connectedOf', {
                    connected: cost.connectedCount,
                    total: cost.totalCount,
                  })}
                </div>
              )}
            </div>
          )}
        </div>
        <button
          className="hub-btn ghost sm"
          style={{ color: 'var(--hub-ink-3)' }}
          onClick={() => onEdit?.(group)}
        >
          {t('groups.configureTools') || t('groups.edit')}
          <ChevronDown size={11} style={{ transform: 'rotate(-90deg)' }} />
        </button>
      </div>

      <CopyClientConfigDialog
        isOpen={clientConfigTarget !== null}
        target={clientConfigTarget}
        onClose={() => setClientConfigTarget(null)}
      />

      {showTools && (
        <GroupToolsDialog groupName={group.name} onClose={() => setShowTools(false)} />
      )}
      <DeleteDialog
        isOpen={showDeleteDialog}
        onClose={() => setShowDeleteDialog(false)}
        onConfirm={() => {
          onDelete?.(group.id);
          setShowDeleteDialog(false);
        }}
        serverName={group.name}
        isGroup={true}
      />
    </div>
  );
};

/** 分组「查看工具」弹窗：与 /mcp/{group} tools/list 同语义的完整目录。 */
export const GroupToolsDialog: React.FC<{ groupName: string; onClose: () => void }> = ({
  groupName,
  onClose,
}) => {
  const { t } = useTranslation();
  const [tools, setTools] = useState<Record<string, unknown>[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    getGroupTools(groupName)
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
  }, [groupName]);

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={t('groups.viewTools')}>
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-2xl w-full mx-4 border border-gray-100 dark:border-gray-700 max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between p-5 border-b border-[var(--hub-line-2)]">
          <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">
            {t('groups.viewTools')} · {groupName}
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
          ) : error ? (
            <div className="text-[13px]" style={{ color: 'var(--hub-err)' }}>{error}</div>
          ) : tools.length === 0 ? (
            <div className="text-[13px]" style={{ color: 'var(--hub-ink-3)' }}>{t('groups.toolsEmpty')}</div>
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
                    <span className="hub-mono text-[13px] font-medium" style={{ color: 'var(--hub-ink)' }}>{name}</span>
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

export default GroupCard;
