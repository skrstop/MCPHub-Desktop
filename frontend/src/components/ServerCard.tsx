import { useState, useRef, useEffect, useMemo, memo, type CSSProperties, type ReactNode } from 'react';
import { safeExternalUrl } from '@/utils/externalLink';
import { useTranslation } from 'react-i18next';
import {
  ChevronRight,
  AlertCircle,
  BookOpen,
  Code2,
  Copy,
  CopyPlus,
  Check,
  RefreshCw,
  Wrench,
  MessageSquare,
  FileText,
  MoreHorizontal,
  X,
  Edit3,
  Trash2,
  DownloadCloud,
  LogOut,
  Link2,
  Loader2,
  ArrowRight,
  AppWindow,
  Radio,
  type LucideIcon,
} from 'lucide-react';
import { Server, ServerCost } from '@/types';
import { formatTokens } from '@/utils/contextCost';
import { ServerStatusDot } from '@/components/ui/StatusDot';
import ToolCard from '@/components/ui/ToolCard';
import { getAdminToolsDocs, type AdminToolDoc } from '@/services/adminService';
import PromptCard from '@/components/ui/PromptCard';
import ResourceCard from '@/components/ui/ResourceCard';
import DeleteDialog from '@/components/ui/DeleteDialog';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import CopyClientConfigDialog from '@/components/ui/CopyClientConfigDialog';
import { toClientSnippetTarget, type ClientSnippetTarget } from '@/utils/mcpClientSnippets';
import { copyText } from '@/utils/clipboard';
import { Switch } from '@/components/ui/ToggleGroup';
import { useToast } from '@/contexts/ToastContext';
import { useServerInstallProgress } from '@/contexts/ServerInstallProgressContext';
import { useSettingsData } from '@/hooks/useSettingsData';
import { useAuth } from '@/contexts/AuthContext';
import { useNewTools } from '@/hooks/useNewTools';
import { upstreamToolName } from '@/utils/toolChanges';
import { canManageServer } from '@/utils/serverPermissions';
import { getServerTagList } from '@/utils/serverTags';
import { isPackageManagerCommand } from '@/utils/packageManager';
import { apiPost } from '@/utils/fetchInterceptor';
import {
  getServerVisibilityDisplay,
  getServerVisibilityOptions,
  normalizeServerVisibility,
} from '@/utils/serverVisibility';

/** Smart Routing meta tools — exposed only via /mcp/$smart. */
const SMART_META_TOOLS = ['smart_route_search', 'smart_route_describe', 'smart_route_call'];
/** Code Mode entry points — same $smart exclusivity. */
const CODE_MODE_TOOLS = ['smart_code_execute', 'smart_code_execute_read'];

interface ServerCardProps {
  server: Server;
  cost?: ServerCost;
  onRemove: (serverName: string) => void;
  onEdit: (server: Server) => void;
  onDuplicate?: (server: Server) => void;
  isDuplicating?: boolean;
  onToggle?: (server: Server, enabled: boolean) => Promise<boolean>;
  onVisibilityChange?: (server: Server, visibility: 'private' | 'group' | 'public') => Promise<boolean>;
  onRefresh?: () => void;
  onReload?: (server: Server) => Promise<boolean>;
  onReinstall?: (server: Server) => Promise<boolean>;
  onOAuthDisconnect?: (server: Server) => Promise<boolean>;
}

type CapabilityTabKey = 'tools' | 'prompts' | 'resources';

type CapabilitySummary = {
  key: CapabilityTabKey;
  icon: LucideIcon;
  label: string;
  total: number;
  enabled: number;
};

interface LoadingControlProps {
  isLoading: boolean;
  children: ReactNode;
  className?: string;
  overlayStyle?: CSSProperties;
  spinnerSize?: number;
}

const LoadingControl = ({
  isLoading,
  children,
  className,
  overlayStyle,
  spinnerSize = 12,
}: LoadingControlProps) => (
  <div className={className ? `relative flex items-center ${className}` : 'relative flex items-center'} aria-busy={isLoading}>
    <div
      className="flex w-full items-center justify-center"
      style={{
        visibility: isLoading ? 'hidden' : 'visible',
        pointerEvents: isLoading ? 'none' : 'auto',
      }}
    >
      {children}
    </div>
    {isLoading && (
      <div
        className="pointer-events-none absolute inset-0 flex items-center justify-center"
        style={{
          background: 'var(--hub-surface)',
          border: '1px solid var(--hub-line-2)',
          borderRadius: 8,
          ...overlayStyle,
        }}
      >
        <RefreshCw size={spinnerSize} className="animate-spin" style={{ color: 'var(--hub-ink-3)' }} />
      </div>
    )}
  </div>
);

const CapabilityIcon = ({ icon: Icon }: { icon: LucideIcon }) => (
  <span className="hub-server-capability-icon" aria-hidden="true">
    <Icon size={11.5} strokeWidth={1.9} className="block" />
  </span>
);

const transportLabel = (t: any, type?: string) => {
  if (!type) return null;
  if (type === 'stdio') return t('server.typeStdio') || 'stdio';
  if (type === 'sse') return t('server.typeSse') || 'sse';
  if (type === 'streamable-http') return t('server.typeStreamableHttp') || 'http';
  if (type === 'openapi') return t('server.typeOpenapi') || 'openapi';
  if (type === 'graphql') return t('server.typeGraphql') || 'graphql';
  if (type === 'route') return t('server.typeRoute') || 'route';
  if (type === 'builtin') return t('server.typeBuiltin') || 'builtin';
  return type;
};

const MCP_APPS_MIME_TYPE = 'text/html;profile=mcp-app';

const hasMcpAppsMetadata = (metadata?: Record<string, unknown>) => {
  if (!metadata) return false;
  return Boolean(metadata.ui || metadata['ui/resourceUri']);
};

const serverExposesMcpApp = (server: Server) => {
  return Boolean(
    server.tools?.some((tool) => hasMcpAppsMetadata(tool._meta)) ||
      server.resources?.some(
        (resource) =>
          resource.uri?.startsWith('ui://') ||
          resource.mimeType === MCP_APPS_MIME_TYPE ||
          hasMcpAppsMetadata(resource._meta),
      ),
  );
};

const ServerCard = ({
  server,
  cost,
  onRemove,
  onEdit,
  onDuplicate,
  isDuplicating = false,
  onToggle,
  onVisibilityChange,
  onRefresh,
  onReload,
  onReinstall,
  onOAuthDisconnect,
}: ServerCardProps) => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const { isInstalling, getProgress, getUpdate, dismissUpdate } = useServerInstallProgress();
  const { exportMCPSettings, installConfig, routingConfig, nameSeparator, settingsLoaded } = useSettingsData();
  const { auth } = useAuth();
  // Wait for the real name separator and user, or the baseline can store wrong names.
  const { newTools, acknowledge: acknowledgeNewTools } = useNewTools(
    server,
    nameSeparator,
    auth.user?.username,
    settingsLoaded && !auth.loading,
  );
  const newToolSet = new Set(newTools);
  const baseUrl = useMemo(() => {
    const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
    if (isTauri && routingConfig?.httpPort) {
      return `http://localhost:${routingConfig.httpPort}`;
    }
    return installConfig?.baseUrl?.replace(/\/+$/, '') || '';
  }, [installConfig?.baseUrl, routingConfig?.httpPort]);

  const [expanded, setExpanded] = useState(false);
  const [expandedTab, setExpandedTab] = useState<
    'route' | 'tools' | 'prompts' | 'resources' | 'cost' | null
  >(server.routeStatus ? 'route' : null);
  const [isRecheckingRoute, setIsRecheckingRoute] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [showReinstallDialog, setShowReinstallDialog] = useState(false);
  const [showOAuthDisconnectDialog, setShowOAuthDisconnectDialog] = useState(false);
  const [clientConfigTarget, setClientConfigTarget] = useState<ClientSnippetTarget | null>(null);
  const [isToggling, setIsToggling] = useState(false);
  const [isUpdatingVisibility, setIsUpdatingVisibility] = useState(false);
  const [isReloading, setIsReloading] = useState(false);
  const [isReinstalling, setIsReinstalling] = useState(false);
  const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);
  const [isDisconnectingOAuth, setIsDisconnectingOAuth] = useState(false);
  const [showMenu, setShowMenu] = useState(false);
  const [showErrorPopover, setShowErrorPopover] = useState(false);
  const [copiedError, setCopiedError] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const errorPopoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setShowMenu(false);
      if (errorPopoverRef.current && !errorPopoverRef.current.contains(event.target as Node))
        setShowErrorPopover(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const totalTools = server.tools?.length || 0;
  const enabledTools = server.tools?.filter((tool) => tool.enabled !== false).length || 0;
  const totalPrompts = server.prompts?.length || 0;
  const enabledPrompts = server.prompts?.filter((p) => p.enabled !== false).length || 0;
  const totalResources = server.resources?.length || 0;
  const enabledResources = server.resources?.filter((r) => r.enabled !== false).length || 0;
  const isMcpApp = serverExposesMcpApp(server) || server.capabilitySummary?.apps === true;
  const enabled = server.enabled !== false;
  const canManage = canManageServer(server, auth.user);
  // Builtin (virtual) servers - e.g. the RAG server. No process / no DB row,
  // so toggle/edit/copy/reload/delete are disabled; only tool viewing (expand)
  // is allowed. Everything else renders like a custom server.
  const isBuiltin = server.config?.type === 'builtin';
  const canManageServerActions = canManage && !isBuiltin;
  // Reinstall is only available for stdio servers backed by a package
  // manager (npx/uvx/bunx — path prefixes and Windows shims tolerated).
  const supportsReinstall = isPackageManagerCommand(server.config?.command);
  // Upstream OAuth connect state: the Rust list_servers payload carries no
  // oauth status, so fetch it lazily (same pattern as the pins above) —
  // without this the "Disconnect OAuth" menu item is unreachable.
  const [oauthConnected, setOauthConnected] = useState(false);
  useEffect(() => {
    let cancelled = false;
    if (expandedTab === 'tools') {
      import('@/services/serverOAuthService')
        .then(({ getServerOAuthStatus }) => getServerOAuthStatus(server.name))
        .then((st) => {
          if (!cancelled) setOauthConnected(st === 'connected');
        })
        .catch(() => {});
    }
    return () => { cancelled = true; };
  }, [expandedTab, server.name]);

  const supportsOAuthDisconnect = Boolean(
    (server.oauth?.connected || oauthConnected) && onOAuthDisconnect,
  );

  // P3-6 personal upstream OAuth: any logged-in user may connect their own
  // account to an OAuth-configured remote server. Status is fetched lazily
  // with the shared status above.
  const isPersonalEligible =
    !!auth.user &&
    !auth.user.isAdmin &&
    !auth.skipAuth &&
    !!server.config?.url &&
    !!server.config?.oauth;
  const [personalConnected, setPersonalConnected] = useState(false);
  const [personalBusy, setPersonalBusy] = useState(false);
  useEffect(() => {
    let cancelled = false;
    if (isPersonalEligible && expandedTab === 'tools') {
      import('@/services/serverOAuthService')
        .then(({ getPersonalOAuthStatus }) => getPersonalOAuthStatus(server.name))
        .then((st) => {
          if (!cancelled) setPersonalConnected(st === 'connected');
        })
        .catch(() => {});
    }
    return () => { cancelled = true; };
  }, [expandedTab, server.name, isPersonalEligible]);

  const handlePersonalOAuthConnect = () => {
    setPersonalBusy(true);
    import('@/services/serverOAuthService')
      .then(({ connectPersonalOAuth }) => connectPersonalOAuth(server.name))
      .then(() => showToast(t('server.personalOAuth.connectStarted'), 'info'))
      .catch((err: { message?: string }) => {
        showToast(err?.message || t('server.personalOAuth.connectFailed'), 'error');
      })
      .finally(() => setPersonalBusy(false));
  };

  const handlePersonalOAuthDisconnect = () => {
    setPersonalBusy(true);
    import('@/services/serverOAuthService')
      .then(({ disconnectPersonalOAuth }) => disconnectPersonalOAuth(server.name))
      .then(() => {
        setPersonalConnected(false);
        showToast(t('server.personalOAuth.disconnectSuccess'), 'success');
      })
      .catch((err: { message?: string }) => {
        showToast(err?.message || t('server.personalOAuth.disconnectFailed'), 'error');
      })
      .finally(() => setPersonalBusy(false));
  };
  // Live install/download progress + update-available info (event-driven).
  const installProgress = getProgress(server.name);
  const isDownloading = isInstalling(server.name);
  const updateInfo = getUpdate(server.name);
  const hasUpdate = !!(updateInfo && updateInfo.hasUpdate && canManage);
  // Version to show next to the name: prefer the recorded package version
  // (from the registry, consistent with the update check); fall back to the
  // server's self-reported version before the first check completes.
  const packageVersion = supportsReinstall ? (updateInfo?.current ?? server.packageVersion) : undefined;
  const displayedVersion = packageVersion || server.version;

  const handleToggle = async (nextEnabled: boolean) => {
    if (!canManage || isToggling || !onToggle) return;
    setIsToggling(true);
    try {
      await onToggle(server, nextEnabled);
    } finally {
      setIsToggling(false);
    }
  };

  const handleReload = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setShowMenu(false);
    if (!canManage || isReloading || !onReload) return;
    setIsReloading(true);
    try {
      const success = await onReload(server);
      if (success) {
        showToast(t('server.reloadSuccess') || 'Server reloaded successfully', 'success');
      } else {
        showToast(t('server.reloadError', { serverName: server.name }) || 'Failed to reload', 'error');
      }
    } finally {
      setIsReloading(false);
    }
  };

  const handleReinstall = async () => {
    setShowMenu(false);
    if (!canManage || isReinstalling || !onReinstall) return;
    setIsReinstalling(true);
    try {
      const success = await onReinstall(server);
      if (success) {
        // Reinstall now reconnects in the background; the package re-download
        // progress is shown via the install-progress event. Dismiss the update
        // badge and suppress the same version from re-prompting after the
        // reconnect triggers a fresh update check.
        dismissUpdate(server.name);
        showToast(t('server.reinstallStarted') || 'Package update started...', 'success');
      } else {
        showToast(
          t('server.reinstallError', { serverName: server.name }) || 'Failed to reinstall',
          'error',
        );
      }
    } finally {
      setIsReinstalling(false);
    }
  };

  const handleCheckUpdate = async () => {
    // Keep the menu open: the in-progress spinner on the menu item itself is
    // the feedback, and the result lands on this card's badge without a toast
    // interrupt. Only close on a hard failure (non-success response).
    if (!canManage || isCheckingUpdate || !supportsReinstall) return;
    setIsCheckingUpdate(true);
    try {
      const result = await apiPost<{ success: boolean; message?: string }>(
        `/servers/${encodeURIComponent(server.name)}/check-update`,
        {},
      );
      if (!result?.success) {
        setShowMenu(false);
        showToast(
          result?.message || t('server.checkForUpdatesError') || 'Check failed',
          'error',
        );
        return;
      }
      // The check runs in the background; keep the menu + spinner visible while
      // the result returns via the server://update-available event. Clearing the
      // spinner shortly after lets the badge (if any) take over as feedback.
      await new Promise((resolve) => setTimeout(resolve, 1200));
    } catch {
      // apiPost throws on network/HTTP failure — the hardest failure must
      // surface like the non-success branch instead of an unhandled rejection
      // that leaves the menu open and the spinner spinning forever.
      setShowMenu(false);
      showToast(t('server.checkForUpdatesError') || 'Check failed', 'error');
    } finally {
      setIsCheckingUpdate(false);
    }
  };

  const handleOAuthDisconnect = async () => {
    setShowMenu(false);
    if (!canManage || isDisconnectingOAuth || !onOAuthDisconnect) return;
    setIsDisconnectingOAuth(true);
    try {
      const success = await onOAuthDisconnect(server);
      if (success) {
        showToast(t('server.disconnectOAuthSuccess') || 'Server OAuth disconnected', 'success');
      } else {
        showToast(
          t('server.disconnectOAuthError', { serverName: server.name }) || 'Failed to disconnect OAuth',
          'error',
        );
      }
    } finally {
      setIsDisconnectingOAuth(false);
    }
  };

  const handleVisibilityChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    e.stopPropagation();
    if (!canManage || isUpdatingVisibility || !onVisibilityChange) return;

    const nextVisibility = e.target.value as 'private' | 'group' | 'public';
    if (nextVisibility === normalizeServerVisibility(server.visibility ?? server.config?.visibility)) {
      return;
    }

    setIsUpdatingVisibility(true);
    try {
      await onVisibilityChange(server, nextVisibility);
    } finally {
      setIsUpdatingVisibility(false);
    }
  };

  const handleCopyError = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!server.error) return;
    const ok = await copyText(server.error);
    if (ok) {
      setCopiedError(true);
      showToast(t('common.copySuccess') || 'Copied', 'success');
      setTimeout(() => setCopiedError(false), 1500);
    } else {
      showToast(t('common.copyFailed') || 'Copy failed', 'error');
    }
  };

  const handleCopyConfig = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setShowMenu(false);
    if (!canManage) return;
    try {
      const result = await exportMCPSettings(server.name);
      const exported = result?.data?.mcpServers?.[server.name];
      if (!result || !result.success || !exported) {
        showToast(result?.message || t('common.copyFailed') || 'Copy failed', 'error');
        return;
      }
      setClientConfigTarget(toClientSnippetTarget(server.name, exported));
    } catch (error) {
      console.error('Error copying server configuration:', error);
      showToast(t('common.copyFailed') || 'Copy failed', 'error');
    }
  };

  const handleOAuth = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (server.oauth?.authorizationUrl) {
      const w = 600;
      const h = 700;
      const left = window.screen.width / 2 - w / 2;
      const top = window.screen.height / 2 - h / 2;
      window.open(server.oauth.authorizationUrl, 'OAuth Authorization', `width=${w},height=${h},left=${left},top=${top}`);
      showToast(t('status.oauthWindowOpened'), 'info');
      // When a static clientId is configured, the provider's OAuth client is registered
      // with its own redirect-URI allow-list, which often excludes this hub's callback and
      // makes the provider reject the authorize request with "invalid redirect_uri". Warn the
      // user and point them to removing clientId so MCPHub can dynamically register its own.
      if (server.oauth.clientIdConfigured) {
        showToast(t('status.oauthClientIdHint'), 'warning');
      }
      return;
    }
    // Desktop (v1.1.1004): the Rust backend runs the whole flow — discovery,
    // registration, PKCE, system browser + loopback listener. The URL is not
    // embedded in server state (the browser is opened by Rust directly).
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      import('@/services/serverOAuthService')
        .then(({ connectServerOAuth }) => connectServerOAuth(server.name))
        .then(() => showToast(t('server.oauth.connectStarted'), 'info'))
        .catch((err: { message?: string }) => {
          console.error('OAuth connect failed:', err);
          showToast(err?.message || t('server.oauth.connectFailed'), 'error');
        });
    }
  };

  const handleToolToggle = async (toolName: string, enabled: boolean) => {
    try {
      const { toggleTool } = await import('@/services/toolService');
      const result = await toggleTool(server.name, toolName, enabled);
      if (result.success) {
        showToast(t(enabled ? 'tool.enableSuccess' : 'tool.disableSuccess', { name: toolName }), 'success');
        onRefresh?.();
      } else {
        showToast(result.error || t('tool.toggleFailed'), 'error');
      }
    } catch (err) {
      console.error(err);
      showToast(t('tool.toggleFailed'), 'error');
    }
  };

  // Server-level $smart pins — loaded lazily when the tools tab opens.
  const [pinnedTools, setPinnedTools] = useState<string[]>([]);
  useEffect(() => {
    let cancelled = false;
    if (expandedTab === 'tools') {
      import('@/services/toolService').then(({ listToolPins }) =>
        listToolPins(server.name),
      ).then((pins) => {
        if (!cancelled) setPinnedTools(pins);
      }).catch(() => {});
    }
    return () => { cancelled = true; };
  }, [expandedTab, server.name]);

  // OAuth flow completion/failure events (emitted by the Rust completion
  // task): surface success/failure toasts + refresh the status badge.
  useEffect(() => {
    if (!(typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window)) return;
    let disposed = false;
    let unlisteners: (() => void)[] = [];
    (async () => {
      const { listen } = await import('@tauri-apps/api/event');
      if (disposed) return;
      const onConnected = await listen<{ serverName: string }>('server://oauth-connected', (e) => {
        if (e.payload?.serverName === server.name) {
          setOauthConnected(true);
          showToast(t('server.oauth.connectSuccess'), 'success');
          onRefresh?.();
        }
      });
      if (disposed) { onConnected(); return; }
      const onError = await listen<{ serverName: string; message?: string }>('server://oauth-error', (e) => {
        if (e.payload?.serverName === server.name) {
          showToast(e.payload?.message || t('server.oauth.connectFailed'), 'error');
          onRefresh?.();
        }
      });
      // Narrow-window leak: unmount landed between the second listen()
      // resolving and the array assignment — unlisten immediately instead of
      // leaving the handler registered on a dead card.
      if (disposed) {
        onConnected();
        onError();
        return;
      }
      unlisteners = [onConnected, onError];
    })().catch(() => {});
    return () => {
      disposed = true;
      unlisteners.forEach((u) => u());
    };
  }, [server.name]);

  const handleToolPinToggle = async (toolName: string, pinned: boolean) => {
    try {
      const { pinTool } = await import('@/services/toolService');
      const result = await pinTool(server.name, toolName, pinned);
      if (result.success) {
        setPinnedTools((prev) => {
          const next = new Set(prev);
          if (pinned) next.add(toolName);
          else next.delete(toolName);
          return Array.from(next);
        });
        showToast(t(pinned ? 'groups.pinToolSuccess' : 'groups.unpinToolSuccess', { name: toolName }), 'success');
      } else {
        showToast(result.error || t('tool.toggleFailed'), 'error');
      }
    } catch (err) {
      console.error(err);
      showToast(t('tool.toggleFailed'), 'error');
    }
  };

  const handlePromptToggle = async (promptName: string, enabled: boolean) => {
    try {
      const { togglePrompt } = await import('@/services/promptService');
      const result = await togglePrompt(server.name, promptName, enabled);
      if (result.success) {
        showToast(t(enabled ? 'tool.enableSuccess' : 'tool.disableSuccess', { name: promptName }), 'success');
        onRefresh?.();
      } else {
        showToast(result.error || t('tool.toggleFailed'), 'error');
      }
    } catch (err) {
      console.error(err);
      showToast(t('tool.toggleFailed'), 'error');
    }
  };

  const handleResourceToggle = async (resourceUri: string, enabled: boolean) => {
    try {
      const { toggleResource } = await import('@/services/resourceService');
      const result = await toggleResource(server.name, resourceUri, enabled);
      if (result.success) {
        showToast(t(enabled ? 'tool.enableSuccess' : 'tool.disableSuccess', { name: resourceUri }), 'success');
        onRefresh?.();
      } else {
        showToast(result.error || t('tool.toggleFailed'), 'error');
      }
    } catch (err) {
      console.error(err);
      showToast(t('tool.toggleFailed'), 'error');
    }
  };

  const handleToolDescriptionUpdate = (_name: string, _desc: string, options?: { restored?: boolean }) => {
    showToast(
      options?.restored ? t('tool.restoreDefaultSuccess') : t('tool.descriptionUpdateSuccess'),
      'success',
    );
    onRefresh?.();
  };

  const handlePromptDescriptionUpdate = (_name: string, _desc: string, options?: { restored?: boolean }) => {
    showToast(
      options?.restored ? t('prompt.restoreDefaultSuccess') : t('prompt.descriptionUpdateSuccess'),
      'success',
    );
    onRefresh?.();
  };

  const handleResourceDescriptionUpdate = async (
    resourceUri: string,
    description: string,
    options?: { restored?: boolean },
  ) => {
    try {
      const { updateResourceDescription, resetResourceDescription } = await import(
        '@/services/resourceService'
      );
      const result = options?.restored
        ? await resetResourceDescription(server.name, resourceUri)
        : await updateResourceDescription(server.name, resourceUri, description);
      if (result.success) {
        showToast(
          options?.restored
            ? t('builtinResources.restoreDefaultSuccess')
            : t('builtinResources.descriptionUpdateSuccess'),
          'success',
        );
        onRefresh?.();
      } else {
        showToast(
          result.error ||
            (options?.restored
              ? t('builtinResources.restoreDefaultFailed')
              : t('builtinResources.descriptionUpdateFailed')),
          'error',
        );
      }
    } catch (err) {
      console.error(err);
      showToast(
        options?.restored
          ? t('builtinResources.restoreDefaultFailed')
          : t('builtinResources.descriptionUpdateFailed'),
        'error',
      );
    }
  };

  // Derive the launch command/URL for the technical display.
  const launchCmd = (() => {
    const c = server.config;
    if (!c) return '';
    if (c.url) return c.url;
    const parts: string[] = [];
    if (c.command) parts.push(c.command);
    if (c.args?.length) parts.push(...c.args);
    return parts.join(' ');
  })();

  // encodeURIComponent matches GroupCard's copy endpoints — CJK/space
  // names otherwise produce a URL no MCP/REST client can use (round 13).
  const serverEndpoint = `${baseUrl}/mcp/${encodeURIComponent(server.name)}`;
  const serverOpenApiEndpoint = `${baseUrl}/api/${encodeURIComponent(server.name)}`;
  // Smart Routing meta tools: shown on the builtin card with a Smart badge;
  // their only HTTP access point is /mcp/$smart (non-$smart /mcp|/api paths
  // filter them out server-side).
  const smartRoutingEnabled = server.name === 'mcphub-desktop'
    && (server.tools ?? []).some((t) => SMART_META_TOOLS.includes(t.name) || CODE_MODE_TOOLS.includes(t.name));

  // T5.3：内置卡 tools tab 的 admin MCP 工具段（文档性展示，不进数据面）。
  const [adminToolDocs, setAdminToolDocs] = useState<AdminToolDoc[]>([]);
  useEffect(() => {
    if (!isBuiltin || server.name !== 'mcphub-desktop') return;
    let alive = true;
    void getAdminToolsDocs()
      .then((docs) => { if (alive) setAdminToolDocs(docs.tools); })
      .catch(() => { /* 文档性展示：失败静默不报错 */ });
    return () => { alive = false; };
  }, [isBuiltin, server.name]);

  const copyEndpoint = async (value: string) => {
    const ok = await copyText(value);
    showToast(
      ok ? t('common.copySuccess') || 'Copied' : t('common.copyFailed') || 'Failed',
      ok ? 'success' : 'error',
    );
  };
  const translateVisibility = (key: string, options?: { defaultValue?: string }) =>
    options ? t(key, options) : t(key);
  const visibility = getServerVisibilityDisplay(
    translateVisibility,
    server.visibility ?? server.config?.visibility,
  );
  const visibilityOptions = getServerVisibilityOptions(translateVisibility, visibility.value);
  // Optional repository/documentation links (origin #1495). Missing links
  // render nothing at all, so a server without metadata keeps the row height.
  const serverLinks: Array<{ key: string; href: string; label: string; Icon: LucideIcon }> = [];
  // 白名单校验失败的 URL 跳过渲染（href="" 会让窗口导航到自身）。
  const repoHref = safeExternalUrl(server.config?.repositoryUrl);
  if (server.config?.repositoryUrl && repoHref) {
    serverLinks.push({
      key: 'repository',
      href: repoHref,
      label: t('server.repositoryLink'),
      Icon: Code2,
    });
  }
  const docHref = safeExternalUrl(server.config?.documentationUrl);
  if (server.config?.documentationUrl && docHref) {
    serverLinks.push({
      key: 'documentation',
      href: docHref,
      label: t('server.documentationLink'),
      Icon: BookOpen,
    });
  }
  const capabilitySummaries: CapabilitySummary[] = [
    {
      key: 'tools',
      icon: Wrench,
      total: totalTools,
      enabled: enabledTools,
      label: t('server.tools'),
    },
    {
      key: 'prompts',
      icon: MessageSquare,
      total: totalPrompts,
      enabled: enabledPrompts,
      label: t('server.prompts'),
    },
    {
      key: 'resources',
      icon: FileText,
      total: totalResources,
      enabled: enabledResources,
      label: t('nav.resources'),
    },
  ];

  return (
    <>
      <div
        className="hub-card overflow-visible"
        style={{ marginBottom: 10, width: '100%' }}
      >
        {/* Main row */}
        <div
          className="hub-server-card-row cursor-pointer px-4 py-3 transition-colors hover:bg-[var(--hub-surface-hover)]"
          onClick={() => setExpanded(!expanded)}
        >
          {/* Name + description */}
          <div className="flex items-center gap-2.5 min-w-0">
            <ChevronRight
              size={12}
              style={{
                color: 'var(--hub-ink-3)',
                transform: expanded ? 'rotate(90deg)' : 'none',
                transition: 'transform 0.15s',
                flexShrink: 0,
              }}
            />
            <div className="min-w-0 flex-1 overflow-visible">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span
                  className="hub-mono min-w-0 max-w-full truncate"
                  title={server.name}
                  style={{
                    fontSize: 13.5,
                    color: enabled ? 'var(--hub-ink)' : 'var(--hub-ink-3)',
                  }}
                >
                  {server.name}
                </span>
                {displayedVersion ? (
                  <span
                    className="flex-shrink-0 text-[10px] tabular-nums"
                    style={{ color: 'var(--hub-ink-3)' }}
                    title={`${t(packageVersion ? 'server.packageVersion' : 'server.reportedVersion')}: v${displayedVersion}`}
                  >
                    v{displayedVersion}
                  </span>
                ) : null}
                {hasUpdate && updateInfo?.latest && (
                  <span
                    className="flex-shrink-0 text-[10px] tabular-nums flex items-center gap-0.5"
                    style={{ color: 'var(--hub-accent, #3b82f6)' }}
                    title={
                      t('server.updateAvailable', { version: updateInfo.latest }) ||
                      `Update available: ${updateInfo.latest}`
                    }
                  >
                    <ArrowRight size={9} />
                    v{updateInfo.latest}
                  </span>
                )}
                {isMcpApp && (
                  <span
                    className="hub-tag flex-shrink-0"
                    style={{ padding: '1px 5px' }}
                    title={t('server.mcpApp')}
                    role="img"
                    aria-label={t('server.mcpApp')}
                  >
                    <AppWindow size={12} strokeWidth={1.9} aria-hidden="true" />
                  </span>
                )}
                {server.capabilitySummary?.skills && (
                  <span
                    className="hub-tag flex-shrink-0"
                    style={{ padding: '1px 5px' }}
                    title={t('server.skillsCapabilityHint')}
                    role="img"
                    aria-label={t('server.skillsCapability')}
                  >
                    <BookOpen size={12} strokeWidth={1.9} aria-hidden="true" />
                  </span>
                )}
                {server.capabilitySummary?.events && (
                  <span
                    className="hub-tag flex-shrink-0"
                    style={{ padding: '1px 5px' }}
                    title={t('server.eventsCapabilityHint')}
                    role="img"
                    aria-label={t('server.eventsCapability')}
                  >
                    <Radio size={12} strokeWidth={1.9} aria-hidden="true" />
                  </span>
                )}
                {isBuiltin && (
                  <span className="hub-tag flex-shrink-0" style={{ background: 'var(--hub-accent-soft)', color: 'var(--hub-accent)' }} title={t('server.builtinServer')}>
                    {t('server.builtinBadge')}
                  </span>
                )}
                {server.error && (
                  <div className="relative" ref={errorPopoverRef}>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setShowErrorPopover((v) => !v);
                      }}
                      className="text-[var(--hub-err)] hover:opacity-80"
                      aria-label={t('server.viewErrorDetails')}
                    >
                      <AlertCircle size={14} />
                    </button>
                    {showErrorPopover && (
                      <div
                        className="fixed z-50 hub-card"
                        style={{
                          left: '50%',
                          top: '50%',
                          transform: 'translate(-50%, -50%)',
                          width: 460,
                          maxHeight: 320,
                          boxShadow: '0 8px 24px rgba(0,0,0,0.15)',
                        }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div
                          className="flex items-center justify-between px-3 py-2"
                          style={{ borderBottom: '1px solid var(--hub-line-2)' }}
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className="text-[12px] font-medium"
                              style={{ color: 'var(--hub-err)' }}
                            >
                              {t('server.errorDetails')}
                            </span>
                            <button
                              onClick={handleCopyError}
                              className="hub-icon-btn sm"
                              title={t('common.copy')}
                            >
                              {copiedError ? (
                                <Check size={12} className="text-[var(--hub-ok)]" />
                              ) : (
                                <Copy size={12} />
                              )}
                            </button>
                          </div>
                          <button
                            onClick={() => setShowErrorPopover(false)}
                            className="hub-icon-btn sm"
                            aria-label={t('app.closeButton')}
                          >
                            <X size={12} />
                          </button>
                        </div>
                        <div
                          className="p-3 overflow-auto hub-mono"
                          style={{ maxHeight: 260, fontSize: 12 }}
                        >
                          <pre className="whitespace-pre-wrap break-words m-0" style={{ color: 'var(--hub-ink-2)' }}>
                            {typeof server.error === 'string' ? server.error : JSON.stringify(server.error, null, 2) || t('server.unknownError') || 'Unknown error'}
                          </pre>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
              {server.config?.description && (
                <div
                  className="text-[11.5px] truncate"
                  style={{ color: 'var(--hub-ink-3)', marginTop: 1 }}
                  title={server.config.description}
                >
                  {server.config.description}
                </div>
              )}
              {getServerTagList(server).length > 0 && (
                <div className="flex flex-wrap gap-1" style={{ marginTop: 3 }}>
                  {getServerTagList(server).map((tag) => (
                    <span key={tag} className="hub-tag text-[11px]">
                      {tag}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Status */}
          <div className={`hub-server-card-status-cell min-w-0${enabled && server.recovery ? ' hub-server-card-recovering' : ''}`}>
            {isDownloading ? (
              <div
                className="flex flex-col gap-0.5 w-full"
                title={installProgress?.message ?? ''}
              >
                <span
                  className="text-[10.5px] font-medium tabular-nums leading-none truncate"
                  style={{ color: 'var(--hub-ink-2)' }}
                >
                  {t('server.downloading') || 'Downloading'}
                  {installProgress?.progress != null ? ` ${installProgress.progress}%` : ''}
                </span>
                <div
                  className="h-1 w-full rounded overflow-hidden"
                  style={{ background: 'var(--hub-bg-2)' }}
                >
                  {installProgress?.progress != null ? (
                    <div
                      className="h-full transition-all duration-150"
                      style={{
                        width: `${Math.max(0, Math.min(100, installProgress.progress))}%`,
                        background: 'var(--hub-accent, #3b82f6)',
                      }}
                    />
                  ) : (
                    <div
                      className="h-full w-1/3 animate-pulse"
                      style={{ background: 'var(--hub-accent, #3b82f6)' }}
                    />
                  )}
                </div>
              </div>
            ) : (
              <ServerStatusDot
                status={server.status}
                enabled={server.enabled}
                startOnDemand={server.config?.startOnDemand === true}
                error={server.error}
                onAuthClick={handleOAuth}
                className="hub-server-card-status"
              />
            )}
            {enabled && server.recovery && (
              <div className="text-xs mt-1" style={{ color: 'var(--hub-ink-3)', maxWidth: 160 }}>
                <div>
                  {server.recovery.nextAttemptAt
                    ? t('server.retryScheduled', {
                        time: new Date(server.recovery.nextAttemptAt).toLocaleTimeString(undefined, { hour12: false }),
                      })
                    : t('server.reconnecting')}
                </div>
                {server.recovery.lastAttemptAt && (
                  <div>
                    {t('server.lastRetry', {
                      count: server.recovery.attempts,
                      time: new Date(server.recovery.lastAttemptAt).toLocaleTimeString(undefined, { hour12: false }),
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Transport */}
          <div className="hub-server-card-transport-cell min-w-0">
            {server.config?.type ? (
              <span
                className="hub-tag hub-server-card-transport-tag"
                title={transportLabel(t, server.config.type) ?? undefined}
              >
                {transportLabel(t, server.config.type)}
              </span>
            ) : (
              <span style={{ color: 'var(--hub-ink-3)', fontSize: 12 }}>—</span>
            )}
            {server.config?.type !== 'openapi' &&
              server.config?.type !== 'graphql' &&
              server.config?.type !== 'route' && (
              <span className="hub-server-card-protocol" title={t('server.protocolVersion')}>
                MCP{' '}
                {enabled && server.status === 'connected' && server.protocolVersion ? (
                  <span className="whitespace-nowrap">{server.protocolVersion}</span>
                ) : (
                  t('server.protocolVersionUnknown')
                )}
              </span>
            )}
          </div>

          {/* Tools / Prompts / Resources counts */}
          {capabilitySummaries.map(({ key, icon: Icon, total, enabled: enabledCount, label }) => {
            const isEmpty = total === 0;
            const hasNew = key === 'tools' && newTools.length > 0;
            return (
              <span
                key={key}
                className={`hub-server-capability-stat hub-mono hub-num ${isEmpty ? 'is-empty' : ''} ${hasNew ? 'has-new' : ''}`}
                title={
                  hasNew
                    ? `${label}: ${enabledCount}/${total} · ${t('server.newToolsCount', { count: newTools.length })}`
                    : `${label}: ${enabledCount}/${total}`
                }
              >
                <span className="text-[var(--hub-ink-3)]">
                  <CapabilityIcon icon={Icon} />
                </span>
                <span className="hub-server-capability-value">
                  {isEmpty ? '0' : `${enabledCount}/${total}`}
                </span>
              </span>
            );
          })}

          {/* Optional repository / documentation links (origin #1495) */}
          {serverLinks.length > 0 && (
            <div className="flex flex-wrap items-center gap-2" style={{ marginTop: 3 }}>
              {serverLinks.map(({ key, href, label, Icon }) => (
                <a
                  key={key}
                  className="inline-flex items-center gap-1 text-[11.5px] hover:underline"
                  style={{ color: 'var(--hub-ink-2)' }}
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={href}
                  onClick={(event) => event.stopPropagation()}
                >
                  <Icon size={11} aria-hidden="true" />
                  {label}
                </a>
              ))}
            </div>
          )}

          {/* Context Footprint stat. Always rendered — the row is a fixed-track
              grid and a missing item would shift the switch/menu one column
              left when the server is disabled (no cost data). Hidden placeholder
              keeps the slot without showing a number. */}
          {cost ? (
            <span
              className={`hub-server-capability-stat hub-mono hub-num ${cost.connected ? '' : 'is-empty'}`}
              title={cost.connected
                ? `${t('cost.exposed')} ${cost.exposed} / ${t('cost.gross')} ${cost.gross} · ${t('cost.estimate')}`
                : t('cost.notConnected') || 'Server not connected'
              }
            >
              <span className="text-[var(--hub-ink-3)]">Σ</span>
              <span className="hub-server-capability-value">
                {cost.connected ? `${formatTokens(cost.exposed)}/${formatTokens(cost.gross)}` : `0/${formatTokens(cost.gross)}`}
              </span>
            </span>
          ) : (
            <span
              className="hub-server-capability-stat hub-mono hub-num is-empty"
              style={{ visibility: 'hidden' }}
              aria-hidden="true"
            >
              <span>Σ</span>
              <span className="hub-server-capability-value">0/0</span>
            </span>
          )}

          {/* Toggle switch (hidden for builtin servers - they have no on/off) */}
          {!isBuiltin && (
          <div className="flex items-center justify-center" onClick={(e) => e.stopPropagation()}>
            <LoadingControl
              isLoading={isToggling}
              className="h-[18px] w-[30px]"
              overlayStyle={{
                borderRadius: 999,
                background: 'var(--hub-bg-2)',
              }}
              spinnerSize={10}
            >
              <Switch
                checked={enabled}
                onCheckedChange={handleToggle}
                disabled={isToggling || !canManage}
                size="compact"
                aria-label={`${t(enabled ? 'server.disable' : 'server.enable')} ${server.name}`}
              />
            </LoadingControl>
          </div>
          )}

          {/* Menu (hidden for builtin servers) */}
          <div className="relative" ref={menuRef} style={{ overflow: 'visible' }}>
            {canManageServerActions && (
              <button
                className="hub-icon-btn relative"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowMenu((v) => !v);
                }}
                aria-label={t('common.moreActions')}
                aria-busy={isDuplicating}
              >
                {isDuplicating ? (
                  <RefreshCw size={14} className="animate-spin" />
                ) : (
                  <MoreHorizontal size={14} />
                )}
                {hasUpdate && (
                  <span
                    className="absolute top-0 right-0 block h-[7px] w-[7px] rounded-full pointer-events-none"
                    style={{
                      background: 'var(--hub-err, #ef4444)',
                      boxShadow: '0 0 0 1.5px var(--hub-bg)',
                    }}
                  />
                )}
              </button>
            )}
            {canManage && showMenu && (
              <div
                className="absolute right-0 top-full mt-1 z-20 hub-card"
                style={{ minWidth: 160, padding: 4 }}
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowMenu(false);
                    onEdit(server);
                  }}
                  className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[13px] rounded-md hover:bg-[var(--hub-surface-hover)] text-left"
                  style={{ color: 'var(--hub-ink)' }}
                >
                  <Edit3 size={13} /> {t('server.edit')}
                </button>
                {onDuplicate && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowMenu(false);
                      if (isDuplicating) return;
                      onDuplicate(server);
                    }}
                    disabled={isDuplicating}
                    aria-busy={isDuplicating}
                    className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[13px] rounded-md hover:bg-[var(--hub-surface-hover)] text-left disabled:opacity-50 disabled:cursor-not-allowed"
                    style={{ color: 'var(--hub-ink)' }}
                  >
                    {isDuplicating ? (
                      <RefreshCw size={13} className="animate-spin" />
                    ) : (
                      <CopyPlus size={13} />
                    )}{' '}
                    {t('server.duplicate')}
                  </button>
                )}
                <button
                  onClick={handleCopyConfig}
                  className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[13px] rounded-md hover:bg-[var(--hub-surface-hover)] text-left"
                  style={{ color: 'var(--hub-ink)' }}
                >
                  <Copy size={13} /> {t('server.copy')}
                </button>
                {onReload && (
                  <button
                    onClick={handleReload}
                    disabled={isReloading || isToggling || !enabled}
                    className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[13px] rounded-md hover:bg-[var(--hub-surface-hover)] text-left disabled:opacity-50 disabled:cursor-not-allowed"
                    style={{ color: 'var(--hub-ink)' }}
                  >
                    <RefreshCw size={13} /> {t('server.reload')}
                  </button>
                )}
                {supportsReinstall && (
                  <button
                    onClick={handleCheckUpdate}
                    disabled={isCheckingUpdate}
                    className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[13px] rounded-md hover:bg-[var(--hub-surface-hover)] text-left disabled:opacity-50 disabled:cursor-not-allowed"
                    style={{ color: 'var(--hub-ink)' }}
                  >
                    {isCheckingUpdate ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <RefreshCw size={13} />
                    )}{' '}
                    {t('server.checkForUpdates') || 'Check for updates'}
                  </button>
                )}
                {hasUpdate && updateInfo && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowMenu(false);
                      if (!canManage || isReinstalling) return;
                      setShowReinstallDialog(true);
                    }}
                    disabled={isReinstalling || isToggling}
                    className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[13px] rounded-md hover:bg-[var(--hub-surface-hover)] text-left disabled:opacity-50 disabled:cursor-not-allowed"
                    style={{ color: 'var(--hub-accent, #3b82f6)' }}
                    title={
                      t('server.updateAvailable', { version: updateInfo.latest }) ||
                      `Update available: ${updateInfo.latest}`
                    }
                  >
                    <DownloadCloud size={13} />{' '}
                    {t('server.updateTo', { version: updateInfo.latest }) ||
                      `Update to ${updateInfo.latest}`}
                  </button>
                )}
                {onReinstall && supportsReinstall && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowMenu(false);
                      if (!canManage || isReinstalling) return;
                      setShowReinstallDialog(true);
                    }}
                    disabled={isReinstalling || isToggling}
                    className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[13px] rounded-md hover:bg-[var(--hub-surface-hover)] text-left disabled:opacity-50 disabled:cursor-not-allowed"
                    style={{ color: 'var(--hub-ink)' }}
                  >
                    <DownloadCloud size={13} /> {t('server.reinstall')}
                  </button>
                )}
                {isPersonalEligible && (
                  personalConnected ? (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setShowMenu(false);
                        if (personalBusy) return;
                        handlePersonalOAuthDisconnect();
                      }}
                      disabled={personalBusy}
                      className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[13px] rounded-md hover:bg-[var(--hub-surface-hover)] text-left disabled:opacity-50 disabled:cursor-not-allowed"
                      style={{ color: 'var(--hub-ink)' }}
                    >
                      <LogOut size={13} /> {t('server.personalOAuth.disconnect')}
                    </button>
                  ) : (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setShowMenu(false);
                        if (personalBusy) return;
                        handlePersonalOAuthConnect();
                      }}
                      disabled={personalBusy}
                      className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[13px] rounded-md hover:bg-[var(--hub-surface-hover)] text-left disabled:opacity-50 disabled:cursor-not-allowed"
                      style={{ color: 'var(--hub-ink)' }}
                    >
                      <Link2 size={13} /> {t('server.personalOAuth.connect')}
                    </button>
                  )
                )}
                {supportsOAuthDisconnect && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowMenu(false);
                      if (!canManage || isDisconnectingOAuth) return;
                      setShowOAuthDisconnectDialog(true);
                    }}
                    disabled={isDisconnectingOAuth}
                    className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[13px] rounded-md hover:bg-[var(--hub-surface-hover)] text-left disabled:opacity-50 disabled:cursor-not-allowed"
                    style={{ color: 'var(--hub-ink)' }}
                  >
                    <LogOut size={13} /> {t('server.disconnectOAuth')}
                  </button>
                )}
                <div style={{ height: 1, background: 'var(--hub-line-2)', margin: '4px 0' }} />
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowMenu(false);
                    setShowDeleteDialog(true);
                  }}
                  className="flex items-center gap-2 w-full px-2.5 py-1.5 text-[13px] rounded-md hover:bg-[var(--hub-surface-hover)] text-left"
                  style={{ color: 'var(--hub-err)' }}
                >
                  <Trash2 size={13} /> {t('server.delete')}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Expanded detail */}
        {expanded && (
          <div
            style={{
              borderTop: '1px solid var(--hub-line-2)',
              background: 'var(--hub-bg-2)',
              padding: '14px 16px 16px 38px',
            }}
          >
            {server.config?.description && (
              <section
                className="mb-3"
                aria-labelledby={`server-about-${server.name}`}
              >
                <h3
                  id={`server-about-${server.name}`}
                  className="text-[11px] font-medium tracking-wide uppercase"
                  style={{ color: 'var(--hub-ink-3)', marginBottom: 6 }}
                >
                  {t('server.description')}
                </h3>
                <p
                  className="text-[13px] leading-5 whitespace-pre-wrap break-words m-0"
                  style={{ color: 'var(--hub-ink-2)' }}
                >
                  {server.config.description}
                </p>
              </section>
            )}
            {/* Capability tabs + endpoint on same row */}
            <div className="flex items-center gap-1 mb-2 flex-wrap">
              {server.routeStatus && (
                <button
                  onClick={() => setExpandedTab(expandedTab === 'route' ? null : 'route')}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[12px] transition-colors hover:bg-[var(--hub-surface-hover)]"
                  style={{
                    background: expandedTab === 'route' ? 'var(--hub-surface)' : 'transparent',
                    border: '1px solid ' + (expandedTab === 'route' ? 'var(--hub-line)' : 'transparent'),
                    color: expandedTab === 'route' ? 'var(--hub-ink)' : 'var(--hub-ink-2)',
                  }}
                >
                  <span>{t('server.route.membersTab', 'Route Members')}</span>
                  <span
                    className="hub-mono hub-num"
                    style={{
                      color:
                        server.routeStatus.status === 'error'
                          ? 'var(--hub-danger)'
                          : 'var(--hub-ink-3)',
                      fontSize: 11,
                    }}
                  >
                    {server.routeStatus.members.filter((m) => m.status === 'ok').length}/
                    {server.routeStatus.members.length}
                  </span>
                </button>
              )}
              {capabilitySummaries.map((tab) => {
                const active = expandedTab === tab.key;
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.key}
                    onClick={() => setExpandedTab(active ? null : tab.key)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[12px] transition-colors hover:bg-[var(--hub-surface-hover)]"
                    style={{
                      background: active ? 'var(--hub-surface)' : 'transparent',
                      border: '1px solid ' + (active ? 'var(--hub-line)' : 'transparent'),
                      color: active ? 'var(--hub-ink)' : 'var(--hub-ink-2)',
                    }}
                  >
                    <CapabilityIcon icon={Icon} />
                    <span>{tab.label}</span>
                    <span className="hub-mono hub-num" style={{ color: 'var(--hub-ink-3)', fontSize: 11 }}>
                      {tab.total === 0 ? '0' : `${tab.enabled}/${tab.total}`}
                    </span>
                    {tab.key === 'tools' && newTools.length > 0 && (
                      <span className="hub-tag accent" title={t('server.newToolsCount', { count: newTools.length })}>
                        +{newTools.length}
                      </span>
                    )}
                  </button>
                );
              })}

              {/* Context cost tab */}
              {cost && cost.connected && (
                <button
                  onClick={() => setExpandedTab(expandedTab === 'cost' ? null : 'cost')}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[12px] transition-colors hover:bg-[var(--hub-surface-hover)]"
                  style={{
                    background: expandedTab === 'cost' ? 'var(--hub-surface)' : 'transparent',
                    border: '1px solid ' + (expandedTab === 'cost' ? 'var(--hub-line)' : 'transparent'),
                    color: expandedTab === 'cost' ? 'var(--hub-ink)' : 'var(--hub-ink-2)',
                  }}
                  title={t('cost.estimate')}
                >
                  <span style={{ color: 'var(--hub-ink-3)' }}>Σ</span>
                  <span>{t('cost.totalFootprint')}</span>
                  <span
                    className="hub-mono hub-num"
                    style={{ color: 'var(--hub-ink-3)', fontSize: 11 }}
                  >
                    {formatTokens(cost.exposed)}/{formatTokens(cost.gross)}
                  </span>
                </button>
              )}

              {/* Endpoint inline, pushed to the right */}
              <div className="ml-auto max-w-full flex-shrink-0 flex items-center justify-end gap-1.5 flex-wrap">
                <div className="hub-endpoint" style={{ height: 26 }}>
                  <div className="hub-endpoint-label">/mcp/</div>
                  <div className="hub-endpoint-url" title={serverEndpoint} style={{ maxWidth: 200 }}>
                    {server.name}
                  </div>
                  <button
                    type="button"
                    className="hub-endpoint-copy"
                    onClick={(e) => {
                      e.stopPropagation();
                      void copyEndpoint(serverEndpoint);
                    }}
                    title={t('common.copyUrl')}
                  >
                    <Copy size={12} />
                  </button>
                </div>
                <div className="hub-endpoint" style={{ height: 26 }}>
                  <div className="hub-endpoint-label">/api/</div>
                  <div
                    className="hub-endpoint-url"
                    title={serverOpenApiEndpoint}
                    style={{ maxWidth: 200 }}
                  >
                    {server.name}
                  </div>
                  <button
                    type="button"
                    className="hub-endpoint-copy"
                    onClick={(e) => {
                      e.stopPropagation();
                      void copyEndpoint(serverOpenApiEndpoint);
                    }}
                    title={t('common.copyOpenApiUrl')}
                  >
                    <Copy size={12} />
                  </button>
                </div>
                {/* Smart Routing meta tools are ONLY exposed via $smart —
                    surface their access point on the builtin server card. */}
                {isBuiltin && smartRoutingEnabled && (
                  <>
                    <div className="hub-endpoint" style={{ height: 26, borderColor: 'var(--hub-accent)' }}>
                      <div
                        className="hub-endpoint-label"
                        title={t('server.smartMetaTooltip')}
                        style={{ color: 'var(--hub-accent)' }}
                      >
                        /mcp/
                      </div>
                      <div className="hub-endpoint-url" title={`${baseUrl}/mcp/$smart`} style={{ maxWidth: 200, color: 'var(--hub-accent)' }}>
                        $smart
                      </div>
                      <button
                        type="button"
                        className="hub-endpoint-copy"
                        onClick={(e) => {
                          e.stopPropagation();
                          void copyEndpoint(`${baseUrl}/mcp/$smart`);
                        }}
                        title={t('common.copyUrl')}
                      >
                        <Copy size={12} />
                      </button>
                    </div>
                    <div className="hub-endpoint" style={{ height: 26, borderColor: 'var(--hub-accent)' }}>
                      <div
                        className="hub-endpoint-label"
                        title={t('server.smartMetaTooltip')}
                        style={{ color: 'var(--hub-accent)' }}
                      >
                        /api/
                      </div>
                      <div className="hub-endpoint-url" title={`${baseUrl}/api/$smart/openapi.json`} style={{ maxWidth: 200, color: 'var(--hub-accent)' }}>
                        $smart
                      </div>
                      <button
                        type="button"
                        className="hub-endpoint-copy"
                        onClick={(e) => {
                          e.stopPropagation();
                          void copyEndpoint(`${baseUrl}/api/$smart/openapi.json`);
                        }}
                        title={t('common.copyOpenApiUrl')}
                      >
                        <Copy size={12} />
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>

            {/* Route Members status panel (#1961) */}
            {expandedTab === 'route' && server.routeStatus && (
              <div className="mt-2 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--hub-ink-2)]">
                    <span
                      className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                        server.routeStatus.status === 'ok'
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
                      }`}
                    >
                      {server.routeStatus.status === 'ok'
                        ? t('server.route.statusOk', 'ok')
                        : t('server.route.statusBlockedByPrimary', 'error (blocked by primary)')}
                    </span>
                    <span className="hub-mono text-[11.5px] text-[var(--hub-ink-3)]">
                      X-MCP-Route
                      {server.routeStatus.defaultRoute
                        ? ` · ${t('server.route.defaultLabel', 'default')}: ${server.routeStatus.defaultRoute}`
                        : ''}
                    </span>
                    {server.routeStatus.checkedAt && (
                      <span className="text-[11px] text-[var(--hub-ink-3)]">
                        {t('server.route.lastChecked', 'Checked')}{' '}
                        {new Date(server.routeStatus.checkedAt).toLocaleTimeString(undefined, {
                          hour12: false,
                        })}
                      </span>
                    )}
                  </div>
                  {canManage && (
                    <button
                      type="button"
                      disabled={isRecheckingRoute}
                      onClick={async (e) => {
                        e.stopPropagation();
                        setIsRecheckingRoute(true);
                        try {
                          const res = await apiPost<{ success: boolean; message?: string }>(
                            `/servers/${encodeURIComponent(server.name)}/route-check`,
                            {},
                          );
                          if (res?.success) {
                            showToast(
                              t('server.route.recheckSuccess', 'Route members re-checked'),
                              'success',
                            );
                            await onRefresh?.();
                          } else {
                            showToast(
                              res?.message ||
                                t('server.route.recheckError', 'Failed to re-check route members'),
                              'error',
                            );
                          }
                        } catch {
                          showToast(
                            t('server.route.recheckError', 'Failed to re-check route members'),
                            'error',
                          );
                        } finally {
                          setIsRecheckingRoute(false);
                        }
                      }}
                      className="hub-btn sm shrink-0"
                    >
                      {isRecheckingRoute
                        ? t('server.route.rechecking', 'Checking...')
                        : t('server.route.recheck', 'Re-check')}
                    </button>
                  )}
                </div>

                {server.routeStatus.status === 'error' && server.routeStatus.reason && (
                  <div className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300 break-words">
                    {server.routeStatus.reason}
                  </div>
                )}

                <div className="space-y-1.5">
                  {server.routeStatus.members.map((member) => {
                    const badgeClass =
                      member.status === 'ok'
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : member.status === 'unavailable'
                          ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                          : 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300';
                    return (
                      <div
                        key={member.synonym}
                        className="rounded-md border border-[var(--hub-line)] bg-[var(--hub-surface)] px-3 py-2 text-xs space-y-1"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 min-w-0">
                            <span className="hub-mono font-medium text-[var(--hub-ink)]">
                              {member.synonym}
                            </span>
                            {member.isPrimary && (
                              <span className="hub-tag accent">
                                {t('server.route.primaryBadge', 'Primary')}
                              </span>
                            )}
                            {member.serverName && (
                              <span className="text-[var(--hub-ink-3)] truncate">
                                → {member.serverName}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span
                              className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${badgeClass}`}
                            >
                              {member.status}
                            </span>
                          </div>
                        </div>
                        {member.reason && (
                          <div className="text-[11.5px] text-[var(--hub-ink-3)] break-words">
                            {member.reason}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Context Footprint breakdown */}
            {expandedTab === 'cost' && cost?.connected && (
              <div className="mt-2 space-y-1">
                {[...cost.items].sort((a, b) => b.cost - a.cost).map((item) => (
                  <div
                    key={`${item.kind}:${item.name}`}
                    className="flex items-center justify-between hub-mono"
                    style={{ fontSize: 11.5, color: item.enabled ? 'var(--hub-ink-2)' : 'var(--hub-ink-3)' }}
                  >
                    <span className="truncate">{item.name}</span>
                    <span className="hub-num flex-shrink-0">{formatTokens(item.cost)}</span>
                  </div>
                ))}
              </div>
            )}

            {expandedTab === 'tools' && server.tools && (
              <div className="space-y-3 mt-2">
                {newTools.length > 0 && (
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-md"
                    style={{ background: 'var(--hub-accent-soft)', color: 'var(--hub-accent)', fontSize: 12 }}
                  >
                    <span>{t('server.newToolsSinceLastReview', { count: newTools.length })}</span>
                    <button
                      type="button"
                      className="hub-btn sm shrink-0"
                      onClick={(e) => {
                        e.stopPropagation();
                        acknowledgeNewTools();
                      }}
                    >
                      {t('server.markToolsSeen')}
                    </button>
                  </div>
                )}
                {server.tools.map((tool, index) => (
                  <ToolCard
                    key={index}
                    server={server.name}
                    tool={tool}
                    routeStatus={server.routeStatus}
                    isNew={newToolSet.has(upstreamToolName(server.name, tool.name, nameSeparator))}
                    readOnly={!canManage}
                    onToggle={handleToolToggle}
                    onDescriptionUpdate={handleToolDescriptionUpdate}
                    pinned={pinnedTools.includes(tool.name)}
                    // Builtin (RAG) tools are excluded from the smart index
                    // by design — a pin on them is a dead row. Align with the
                    // other management actions: no pin toggle on builtin.
                    onPinToggle={canManageServerActions ? handleToolPinToggle : undefined}
                    cost={cost?.items.find((i) => i.kind === 'tool' && i.name === tool.name)?.cost}
                  />
                ))}
                {isBuiltin && server.name === 'mcphub-desktop' && adminToolDocs.map((doc) => (
                  <div key={doc.name} className="flex flex-wrap items-center gap-2 px-3 py-2">
                    <span className="hub-mono text-xs">{doc.name}</span>
                    <span className="hub-tag text-[11px]">{t('settings.adminMcp.title')}</span>
                    {doc.readOnlyHint && <span className="hub-tag text-[11px]">{t('pages.dashboard.adminToolBadgeReadOnly')}</span>}
                    {doc.write && <span className="hub-tag text-[11px]">{t('pages.dashboard.adminToolBadgeWrite')}</span>}
                    {doc.confirm !== 'never' && <span className="hub-tag text-[11px]">{t('pages.dashboard.adminToolBadgeConfirm')}</span>}
                  </div>
                ))}
              </div>
            )}
            {expandedTab === 'prompts' && server.prompts && (
              <div className="space-y-3 mt-2">
                {server.prompts.map((prompt, index) => (
                  <PromptCard
                    key={index}
                    server={server.name}
                    prompt={prompt}
                    readOnly={!canManage}
                    onToggle={handlePromptToggle}
                    onDescriptionUpdate={handlePromptDescriptionUpdate}
                    cost={cost?.items.find((i) => i.kind === 'prompt' && i.name === prompt.name)?.cost}
                  />
                ))}
              </div>
            )}
            {expandedTab === 'resources' && server.resources && (
              <div className="mt-2">
                {server.resources.length === 0 ? (
                  <div className="text-sm" style={{ color: 'var(--hub-ink-3)' }}>
                    {t('builtinResources.noResources')}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {server.resources.map((resource, index) => (
                      <ResourceCard
                        key={`${resource.uri}-${index}`}
                        resource={resource}
                        readOnly={!canManage}
                        onToggle={handleResourceToggle}
                        onDescriptionUpdate={handleResourceDescriptionUpdate}
                        cost={cost?.items.find((i) => i.kind === 'resource' && i.name === resource.uri)?.cost}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      <CopyClientConfigDialog
        isOpen={clientConfigTarget !== null}
        target={clientConfigTarget}
        onClose={() => setClientConfigTarget(null)}
      />

      <DeleteDialog
        isOpen={showDeleteDialog}
        onClose={() => setShowDeleteDialog(false)}
        onConfirm={() => {
          onRemove(server.name);
          setShowDeleteDialog(false);
        }}
        serverName={server.name}
      />

      <ConfirmDialog
        isOpen={showReinstallDialog}
        onClose={() => setShowReinstallDialog(false)}
        onConfirm={() => {
          setShowReinstallDialog(false);
          handleReinstall();
        }}
        title={t('server.reinstall')}
        message={t('server.reinstallConfirm') || 'This will clear the package cache and re-download dependencies. The server will restart.'}
        confirmText={t('server.reinstall')}
        variant="warning"
      />

      <ConfirmDialog
        isOpen={showOAuthDisconnectDialog}
        onClose={() => setShowOAuthDisconnectDialog(false)}
        onConfirm={() => {
          setShowOAuthDisconnectDialog(false);
          handleOAuthDisconnect();
        }}
        title={t('server.disconnectOAuth')}
        message={t('server.disconnectOAuthConfirm') || 'This will revoke stored OAuth credentials where supported and require authorization again.'}
        confirmText={t('server.disconnectOAuth')}
        variant="warning"
      />
    </>
  );
};

// R29: memoize — the 3s status poll would otherwise re-render this ~1500-line
// component (and its ToolCard subtree) for every server even when nothing
// changed. Context handlers are useCallback-stable; server identities are
// reused by ServerContext's reconcile when value-identical.
export default memo(ServerCard);
