import { useState, useRef, useEffect, useMemo, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Edit3, Trash2, Copy, Check, Link as LinkIcon, FileCode, Settings2, Wrench, X, Sparkles, Loader2, BookOpen, MessageSquare, FileText, Store, Info } from 'lucide-react';
import { Group, Server, IGroupServerConfig, GroupCost, Skill, BuiltinPrompt, BuiltinResource } from '@/types';
import DeleteDialog from '@/components/ui/DeleteDialog';
import CopyClientConfigDialog from '@/components/ui/CopyClientConfigDialog';
import VisibilityLabel from '@/components/ui/VisibilityLabel';
import {
  ACCESS_TOKEN_PLACEHOLDER,
  isMarketplaceGroup,
  type ClientSnippetTarget,
} from '@/utils/mcpClientSnippets';
import { copyText } from '@/utils/clipboard';
import { getGroupTools } from '@/services/groupService';
import { useToast } from '@/contexts/ToastContext';
import { useAuth } from '@/contexts/AuthContext';
import { canManageGroup } from '@/utils/serverPermissions';
import { useSettingsData } from '@/hooks/useSettingsData';
import { formatTokens, percentSaved } from '@/utils/contextCost';
import { usesMarketplaceOAuth } from '@/utils/marketplaceBase';

/** Smart Routing meta tools — exclusive to $smart, never group-visible. */
const SMART_META_TOOLS = ['smart_route_search', 'smart_route_describe', 'smart_route_call'];

interface GroupCardProps {
  group: Group;
  servers: Server[];
  onEdit?: (group: Group) => void;
  onDelete?: (groupId: string) => void;
  cost?: GroupCost;
  /** Skills published to this group (already filtered by the caller). */
  skills?: Skill[];
  prompts?: BuiltinPrompt[];
  resources?: BuiltinResource[];
  /** T16.3：Git 插件市场发布名（派生冲突时传空——不提供市场入口）。 */
  pluginName?: string;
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

const GroupCard = ({ group, servers, onEdit, onDelete, cost, skills, prompts, resources, pluginName }: GroupCardProps) => {
  const { t } = useTranslation();
  const { auth } = useAuth();
  const canManage = canManageGroup(group, auth.user);
  const { showToast } = useToast();
  const { installConfig, nameSeparator, routingConfig, oauthServerConfig } = useSettingsData();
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
  const costId = useId();

  // 技能投递面（上游 #1587 镜像）：off 时不暴露任何技能；desktop 技能无
  // 暂停态，可用数即发布到本分组的技能数。
  const skillsDelivery = group.skillsDelivery ?? 'native';
  const availableSkills =
    skills && (skillsDelivery === 'off' ? 0 : skills.length);
  const linksToMcp = !!availableSkills;
  // 内置 prompts/resources 的分组归属依赖 groupIds（上游内建发布模型）；
  // desktop 目录项暂无该字段时计数为 0，节点不渲染。
  const countGroupBuiltins = (
    items?: Array<BuiltinPrompt | BuiltinResource>,
  ) =>
    items?.filter(
      (item) =>
        item.enabled !== false &&
        Array.isArray((item as { groupIds?: string[] }).groupIds) &&
        (item as { groupIds?: string[] }).groupIds!.includes(group.id),
    ).length;
  const builtinNodes = [
    { kind: 'prompts', count: countGroupBuiltins(prompts), Icon: MessageSquare },
    { kind: 'resources', count: countGroupBuiltins(resources), Icon: FileText },
  ] as const;
  const skillNodeStatus =
    skillsDelivery === 'off' ? 'groups.skillsDeliveryOff' : undefined;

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
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span
              title={group.id}
              className="wrap-anywhere"
              style={{ fontSize: 15, fontWeight: 600, letterSpacing: '-0.015em' }}
            >
              {group.name}
            </span>
            {group.visibility ? (
              <VisibilityLabel visibility={group.visibility} />
            ) : (
              <span
                className="text-xs text-[var(--hub-ink-3)]"
                title={t('groups.legacyVisibilityHint')}
              >
                {t('groups.legacyVisibility')}
              </span>
            )}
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
          {canManage && onEdit && (
          <button
            onClick={() => onEdit(group)}
            className="hub-icon-btn sm"
            title={t('groups.edit')}
          >
            <Edit3 size={13} />
          </button>
          )}
          {canManage && onDelete && (
          <button
            onClick={() => setShowDeleteDialog(true)}
            className="hub-icon-btn sm danger"
            title={t('groups.delete')}
          >
            <Trash2 size={13} />
          </button>
          )}
        </div>
      </div>

      {/* Routing diagram */}
      <div className="group-route flex flex-1">
        <div className="group-route-diagram grid flex-1 items-center px-4 py-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            {groupServers.map((s) => {
              const tn = tally(s);
              return (
                <div key={s.name} className="group-route-node">
                  <span className="group-route-marker">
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
                  </span>
                  <span className="hub-mono truncate flex-1">
                    <span title={s.name}>{getServerDisplayName(group, s.name)}</span>
                  </span>
                  <span className="group-route-value hub-mono">
                    {tn.visibleTools}/{tn.totalTools} tools
                  </span>
                </div>
              );
            })}
            {/* 技能节点（上游镜像）：skillsDelivery=off 时显示关闭态。 */}
            {!!skills?.length || skillNodeStatus ? (
              <div className="group-route-node">
                <span className="group-route-marker text-[var(--hub-ink-3)]">
                  <BookOpen size={12} aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1 truncate">{t('skills.title')}</span>
                <span className="group-route-value hub-mono">
                  {skillNodeStatus
                    ? `${skills?.length ? `0/${skills.length} · ` : ''}${t(skillNodeStatus)}`
                    : availableSkills}
                </span>
                {linksToMcp && <span className="group-route-value">MCP</span>}
              </div>
            ) : null}
            {!groupServers.length &&
              !skills?.length &&
              !skillNodeStatus &&
              !builtinNodes.some((node) => node.count) && (
                <span className="text-xs text-[var(--hub-ink-3)]">{t('groups.noServers')}</span>
              )}
            {/* 内置 prompts/resources 节点（上游镜像）：仅在有归属时显示。 */}
            {builtinNodes.map(
              ({ kind, count, Icon }) =>
                !!count && (
                  <div key={kind} className="group-route-node">
                    <span className="group-route-marker text-[var(--hub-ink-3)]">
                      <Icon size={12} aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1 wrap-anywhere">{t(`pages.${kind}.title`)}</span>
                    <span className="group-route-value hub-mono">{count}</span>
                    <span className="group-route-value">MCP</span>
                  </div>
                ),
            )}
          </div>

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
            {cost ? (
              <>
                <button
                  type="button"
                  popoverTarget={costId}
                  title={t('cost.totalFootprint')}
                  className="flex items-center gap-1.5 py-1 hover:text-[var(--hub-ink)]"
                >
                  <Info size={13} aria-hidden="true" />
                  <span className="tabular-nums">
                    <span style={{ color: 'var(--hub-ink-2)' }}>{groupServers.length}</span>{' '}
                    {t('common.countServer', { count: groupServers.length })} ·{' '}
                    <span style={{ color: 'var(--hub-ink-2)' }}>{totalVisibleTools}</span>{' '}
                    {t('common.countTool', { count: totalVisibleTools })} ·{' '}
                    <span style={{ color: 'var(--hub-ink-2)' }}>{totalVisiblePrompts}</span>{' '}
                    {t('groups.promptsCountLabel', { count: totalVisiblePrompts })} ·{' '}
                    <span style={{ color: 'var(--hub-ink-2)' }}>{totalVisibleResources}</span>{' '}
                    {t('groups.resourcesCountLabel', { count: totalVisibleResources })}
                    {availableSkills !== undefined && (
                      <> ·{' '}
                        <span style={{ color: 'var(--hub-ink-2)' }}>{availableSkills}</span>{' '}
                        {t('groups.skillsCountLabel', { count: availableSkills })}
                      </>
                    )}
                  </span>
                  <span className="sr-only"> · {t('cost.totalFootprint')}</span>
                </button>
                <div
                  id={costId}
                  popover="auto"
                  className="hub-card group-cost-popover p-3 text-xs text-[var(--hub-ink-2)] shadow-lg"
                >
                  <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 tabular-nums">
                    <dt title={t('cost.estimate')}>{t('cost.totalFootprint')}</dt>
                    <dd className="text-right">
                      {formatTokens(cost.direct.exposed)}/{formatTokens(cost.direct.gross)}
                    </dd>
                    {cost.smartRouting && (
                      <>
                        <dt>{t('cost.smartRouting')}</dt>
                        <dd className="text-right">
                          {formatTokens(cost.smartRouting.base)}
                          {percentSaved(cost.direct.exposed, cost.smartRouting.base) > 0 && (
                            <span className="ml-1.5 text-[var(--hub-ok)]">
                              {t('cost.saved', {
                                percent: percentSaved(cost.direct.exposed, cost.smartRouting.base),
                              })}
                            </span>
                          )}
                        </dd>
                        <dt title={t('cost.smartRoutingPdHint')}>{t('cost.smartRoutingPd')}</dt>
                        <dd className="text-right">
                          {formatTokens(cost.smartRouting.progressiveDisclosure)}
                        </dd>
                      </>
                    )}
                  </dl>
                  {cost.connectedCount < cost.totalCount && (
                    <div className="mt-2 text-[var(--hub-ink-3)]">
                      {t('cost.connectedOf', {
                        connected: cost.connectedCount,
                        total: cost.totalCount,
                      })}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <>
                <span style={{ color: 'var(--hub-ink-2)' }}>{groupServers.length}</span>{' '}
                {t('common.countServer', { count: groupServers.length })} ·{' '}
                <span style={{ color: 'var(--hub-ink-2)' }}>{totalVisibleTools}</span>{' '}
                {t('common.countTool', { count: totalVisibleTools })} ·{' '}
                <span style={{ color: 'var(--hub-ink-2)' }}>{totalVisiblePrompts}</span>{' '}
                {t('groups.promptsCountLabel', { count: totalVisiblePrompts })} ·{' '}
                <span style={{ color: 'var(--hub-ink-2)' }}>{totalVisibleResources}</span>{' '}
                {t('groups.resourcesCountLabel', { count: totalVisibleResources })}
                {availableSkills !== undefined && (
                  <> ·{' '}
                    <span style={{ color: 'var(--hub-ink-2)' }}>{availableSkills}</span>{' '}
                    {t('groups.skillsCountLabel', { count: availableSkills })}
                  </>
                )}
              </>
            )}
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
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {isMarketplaceGroup(group.id) && (
            <button
              type="button"
              className="hub-btn sm"
              aria-haspopup="dialog"
              onClick={() =>
                setClientConfigTarget({
                  name: group.name,
                  marketplace: {
                    pluginName: pluginName ?? '',
                    baseUrl,
                    groupId: group.id,
                    header: routingConfig?.bearerAuthHeaderName || 'Authorization',
                    bearerEnabled: routingConfig?.enableBearerAuth ?? false,
                    oauth:
                      installConfig?.marketplaceOAuth ??
                      usesMarketplaceOAuth(
                        routingConfig?.bearerAuthHeaderName || 'Authorization',
                        oauthServerConfig,
                      ),
                  },
                })
              }
            >
              <Store size={13} aria-hidden="true" />
              {t('clientConfig.marketplaceButton')}
            </button>
          )}
          {canManage && (
        <button
          className="hub-btn ghost sm"
          style={{ color: 'var(--hub-ink-3)' }}
          onClick={(event) => {
            event.currentTarget.focus();
            onEdit?.(group);
          }}
        >
          {t('groups.configureTools') || t('groups.edit')}
          <Settings2 size={13} aria-hidden="true" />
        </button>
          )}
        </div>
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
