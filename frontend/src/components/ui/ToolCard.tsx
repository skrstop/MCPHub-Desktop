import { useState, useCallback, useRef, useEffect, useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { RouteValidationStatus, Tool } from '@/types';
import { Pin } from 'lucide-react';
import {
  ChevronDown,
  ChevronRight,
  Play,
  Loader,
  Edit,
  Check,
  Copy,
} from '@/components/icons/LucideIcons';
import {
  callTool,
  ToolCallResult,
  updateToolDescription,
  resetToolDescription,
  updateToolHiddenParams,
  updateToolResultCompression,
  getToolTags,
  updateToolTags,
} from '@/services/toolService';
import { useServerContext } from '@/contexts/ServerContext';
import { getServerTagList, tagKey, SERVER_TAG_MAX_LENGTH } from '@/utils/serverTags';
import { addToolTag, removeToolTag } from '@/utils/toolTags';
import TagInput from './TagInput';
import { useSettingsData } from '@/hooks/useSettingsData';
import { useToast } from '@/contexts/ToastContext';
import { Select } from '@/components/ui/Select';
import { Switch } from './ToggleGroup';
import DynamicForm from './DynamicForm';
import ToolResult from './ToolResult';
import ResetDescriptionButton from './ResetDescriptionButton';
import { formatTokens } from '@/utils/contextCost';
import { getToolDescriptionInfo } from '@/utils/toolDescription';
import { nextHiddenParams } from '@/utils/hiddenParams';
import { getInitialRouteKey } from '@/utils/routeMembers';

/** Smart Routing meta tools (only exposed via /mcp/$smart). */
const SMART_META_TOOLS = ['smart_route_search', 'smart_route_describe', 'smart_route_call'];
/** Code Mode entry points (also $smart-only surfaces). */
const CODE_MODE_TOOLS = ['smart_code_execute', 'smart_code_execute_read'];

interface ToolCardProps {
  server: string;
  tool: Tool;
  /** Present on route servers: test runs have to name a member. */
  routeStatus?: RouteValidationStatus;
  readOnly?: boolean;
  onToggle?: (toolName: string, enabled: boolean) => void;
  onDescriptionUpdate?: (
    toolName: string,
    description: string,
    options?: { restored?: boolean },
  ) => void;
  /** Server-level $smart pin (desktop extension). */
  pinned?: boolean;
  /** Discovered since the user last acknowledged this server's tools (#1496). */
  isNew?: boolean;
  onPinToggle?: (toolName: string, pinned: boolean) => void;
  cost?: number;
}

// Helper to check for "empty" values
function isEmptyValue(value: any): boolean {
  if (value == null) return true; // null or undefined
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value).length === 0;
  return false;
}

const ToolCard = ({ tool, server, routeStatus, isNew = false, readOnly = false, onToggle, onDescriptionUpdate, pinned, onPinToggle, cost }: ToolCardProps) => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const { nameSeparator, smartRoutingConfig } = useSettingsData();
  const smartRoutingEnabled = smartRoutingConfig.enabled === true;
  const [isExpanded, setIsExpanded] = useState(false);
  const [showRunForm, setShowRunForm] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [result, setResult] = useState<ToolCallResult | null>(null);
  const routeSelectId = useId();
  const [selectedRoute, setSelectedRoute] = useState('');
  const [resultRoute, setResultRoute] = useState('');
  // A re-check can disable the chosen member while the form is open.
  const routeKey = routeStatus?.members.some(
    (member) => member.synonym === selectedRoute && member.status === 'ok',
  )
    ? selectedRoute
    : getInitialRouteKey(routeStatus);
  const [isEditingDescription, setIsEditingDescription] = useState(false);
  // #1720 L2：工具级标签（自包含：挂载拉取 + 失败回滚同描述编辑模式）
  const [toolTags, setToolTags] = useState<string[]>([]);
  // 最近一次「已落库」的标签值（加载成功/保存成功后更新）；失败回滚到它
  const lastSavedTagsRef = useRef<string[]>([]);
  const { allServers } = useServerContext();
  const serverTags = getServerTagList(
    allServers.find((s) => s.name === server) ?? ({ name: server } as never),
  );
  // 有效标签合并展示：服务器标签优先且不可删；大小写不敏感重复只显示服务器那份
  const serverTagKeys = new Set(serverTags.map(tagKey));
  const effectiveToolTagList = [
    ...serverTags,
    ...toolTags.filter((t) => !serverTagKeys.has(tagKey(t))),
  ];

  useEffect(() => {
    let cancelled = false;
    getToolTags(server, tool.name).then((tags) => {
      if (!cancelled) {
        setToolTags(tags);
        lastSavedTagsRef.current = tags;
      }
    });
    return () => {
      cancelled = true;
    };
  }, [server, tool.name]);

  // 上游 #1753：增删走 toolTags 纯函数（五态：empty/too_long/inherited/
  // duplicate/added），继承/超长给 toast 反馈；删除大小写不敏感。
  // 变更即落库（乐观 UI + 失败回滚到 lastSavedTagsRef）：此前仅 setState 不保存，
  // 用户不点 ✓ 按钮就关卡片会丢编辑——再次打开不显示（#1720 L2 验收缺陷）。
  const handleToolTagsChange = (next: string[]) => {
    const added = next.filter((t) => !toolTags.some((c) => tagKey(c) === tagKey(t)));
    const removed = toolTags.filter((t) => !next.some((c) => tagKey(c) === tagKey(t)));
    let optimistic: string[] | null = null;
    if (added.length > 0) {
      const outcome = addToolTag(toolTags, serverTags, added.join(','));
      if (outcome.status === 'too_long') {
        showToast(t('tool.tagTooLong', { max: SERVER_TAG_MAX_LENGTH }), 'error');
        return;
      }
      if (outcome.status === 'inherited') {
        showToast(t('tool.tagAlreadyInherited', { tag: outcome.tag }), 'info');
        return;
      }
      if (outcome.status === 'added') {
        if (outcome.skippedInherited.length > 0) {
          showToast(t('tool.tagAlreadyInherited', { tag: outcome.skippedInherited[0] }), 'info');
        }
        optimistic = outcome.tags;
      }
      return;
    }
    if (removed.length > 0) {
      optimistic = removeToolTag(toolTags, removed[0]);
    }
    if (optimistic !== null) void persistToolTags(optimistic);
  };

  const persistToolTags = async (next: string[]) => {
    if (readOnly) return;
    const snapshot = lastSavedTagsRef.current;
    setToolTags(next);
    try {
      const result = await updateToolTags(server, tool.name, next);
      if (result.success) {
        lastSavedTagsRef.current = next;
      } else {
        setToolTags(snapshot);
        showToast(result.error || t('tool.tagsSaveFailed'), 'error');
      }
    } catch (error) {
      setToolTags(snapshot);
      showToast(t('tool.tagsSaveFailed'), 'error');
      console.error('Error updating tool tags:', error);
    }
  };
  const [isResettingDescription, setIsResettingDescription] = useState(false);
  const [customDescription, setCustomDescription] = useState(tool.description || '');
  const descriptionInputRef = useRef<HTMLInputElement>(null);
  const descriptionTextRef = useRef<HTMLSpanElement>(null);
  const [textWidth, setTextWidth] = useState<number>(0);
  const [copiedToolName, setCopiedToolName] = useState(false);
  const [hiddenParams, setHiddenParams] = useState<string[]>(tool.hiddenParams || []);
  const [isSavingHiddenParams, setIsSavingHiddenParams] = useState(false);
  const [skipCompression, setSkipCompression] = useState(
    tool.disableResultCompression === true,
  );
  const [isSavingCompression, setIsSavingCompression] = useState(false);

  // Focus the input when editing mode is activated
  useEffect(() => {
    if (isEditingDescription && descriptionInputRef.current) {
      descriptionInputRef.current.focus();
      // Set input width to match text width
      if (textWidth > 0) {
        descriptionInputRef.current.style.width = `${textWidth + 20}px`; // Add some padding
      }
    }
  }, [isEditingDescription, textWidth]);

  // Measure text width when not editing
  useEffect(() => {
    if (!isEditingDescription && descriptionTextRef.current) {
      setTextWidth(descriptionTextRef.current.offsetWidth);
    }
  }, [isEditingDescription, customDescription]);

  useEffect(() => {
    setCustomDescription(tool.description || '');
  }, [tool.description]);

  useEffect(() => {
    setHiddenParams(tool.hiddenParams || []);
  }, [tool.hiddenParams]);

  useEffect(() => {
    setSkipCompression(tool.disableResultCompression === true);
  }, [server, tool.name, tool.disableResultCompression]);

  const handleCompressionChange = async (disabled: boolean) => {
    if (readOnly) return;
    setIsSavingCompression(true);
    try {
      const result = await updateToolResultCompression(server, tool.name, disabled);
      if (result.success) {
        setSkipCompression(disabled);
      } else {
        showToast(result.error || t('tool.resultCompressionSaveFailed'), 'error');
      }
    } finally {
      setIsSavingCompression(false);
    }
  };

  const schemaProperties = Object.keys(tool.inputSchema?.properties || {});
  const requiredParams: string[] = Array.isArray(tool.inputSchema?.required)
    ? tool.inputSchema.required
    : [];

  const handleParamVisibilityChange = async (param: string, visible: boolean) => {
    if (readOnly) return;
    const next = nextHiddenParams(hiddenParams, param, visible, schemaProperties, requiredParams);
    setIsSavingHiddenParams(true);
    try {
      const result = await updateToolHiddenParams(server, tool.name, next);
      if (result.success) {
        setHiddenParams(result.hiddenParams ?? next);
      } else {
        showToast(result.error || t('tool.hiddenParamsFailed'), 'error');
      }
    } finally {
      setIsSavingHiddenParams(false);
    }
  };

  const toolDisplayName = tool.name.startsWith(server + nameSeparator)
    ? tool.name.slice(server.length + nameSeparator.length)
    : tool.name;
  const descriptionInfo = getToolDescriptionInfo(tool, t('tool.noDescription'));
  const defaultDescriptionTooltip = descriptionInfo.hasDescriptionOverride
    ? t('tool.defaultDescriptionTooltip', {
        description: descriptionInfo.defaultDescription,
      })
    : undefined;

  // Generate a unique key for sessionStorage based on tool name and server
  // (R21: form values may be credentials — sessionStorage clears on close)
  const getStorageKey = useCallback(() => {
    return `mcphub_tool_form_${server ? `${server}_` : ''}${tool.name}`;
  }, [tool.name, server]);

  // Clear form data from sessionStorage
  const clearStoredFormData = useCallback(() => {
    sessionStorage.removeItem(getStorageKey());
  }, [getStorageKey]);

  const handleToggle = (enabled: boolean) => {
    if (!readOnly && onToggle) {
      onToggle(tool.name, enabled);
    }
  };

  const handleDescriptionEdit = () => {
    if (readOnly) return;
    setIsEditingDescription(true);
  };

  const handleDescriptionSave = async () => {
    if (readOnly) return;
    try {
      const result = await updateToolDescription(server, tool.name, customDescription);
      if (result.success) {
        setIsEditingDescription(false);
        if (onDescriptionUpdate) {
          onDescriptionUpdate(tool.name, customDescription);
        }
      } else {
        // Revert on error and exit editing (parity with the catch branch)
        setCustomDescription(tool.description || '');
        setIsEditingDescription(false);
        console.error('Failed to update tool description:', result.error);
      }
    } catch (error) {
      console.error('Error updating tool description:', error);
      setCustomDescription(tool.description || '');
      setIsEditingDescription(false);
    }
  };

  const handleDescriptionChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setCustomDescription(e.target.value);
  };

  const handleDescriptionReset = async () => {
    if (readOnly) return;
    setIsResettingDescription(true);

    try {
      const result = await resetToolDescription(server, tool.name);
      if (result.success) {
        const restoredDescription = result.description || '';
        setCustomDescription(restoredDescription);
        setIsEditingDescription(false);
        onDescriptionUpdate?.(tool.name, restoredDescription, { restored: true });
      } else {
        showToast(result.error || t('tool.restoreDefaultFailed'), 'error');
      }
    } catch (error) {
      console.error('Error resetting tool description:', error);
      showToast(t('tool.restoreDefaultFailed'), 'error');
    } finally {
      setIsResettingDescription(false);
    }
  };

  const handleDescriptionKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      handleDescriptionSave();
    } else if (e.key === 'Escape') {
      setCustomDescription(tool.description || '');
      setIsEditingDescription(false);
    }
  };

  const handleCopyToolName = async (e: React.MouseEvent) => {
    e.stopPropagation();

    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(tool.name);
        setCopiedToolName(true);
        showToast(t('common.copySuccess'), 'success');
        setTimeout(() => setCopiedToolName(false), 2000);
      } else {
        // Fallback for HTTP or unsupported clipboard API
        const textArea = document.createElement('textarea');
        textArea.value = tool.name;
        textArea.style.position = 'fixed';
        textArea.style.left = '-9999px';
        document.body.appendChild(textArea);
        textArea.focus();
        textArea.select();
        try {
          document.execCommand('copy');
          setCopiedToolName(true);
          showToast(t('common.copySuccess'), 'success');
          setTimeout(() => setCopiedToolName(false), 2000);
        } catch (err) {
          showToast(t('common.copyFailed'), 'error');
          console.error('Copy to clipboard failed:', err);
        }
        document.body.removeChild(textArea);
      }
    } catch (error) {
      showToast(t('common.copyFailed'), 'error');
      console.error('Copy to clipboard failed:', error);
    }
  };

  const handleRunTool = async (arguments_: Record<string, any>) => {
    setIsRunning(true);
    try {
      // T20.8 (origin #2000): filter empty values, but send a required object
      // even when it is empty.
      arguments_ = Object.fromEntries(
        Object.entries(arguments_).filter(
          ([key, v]) =>
            !isEmptyValue(v) || (requiredParams.includes(key) && JSON.stringify(v) === '{}'),
        ),
      );
      const result = await callTool(
        {
          toolName: tool.name,
          arguments: arguments_,
        },
        server,
        routeKey,
      );

      setResultRoute(routeKey);
      setResult(result);
      // Clear form data on successful submission
      // clearStoredFormData()
    } catch (error) {
      setResult({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error occurred',
      });
    } finally {
      setIsRunning(false);
    }
  };

  const handleCancelRun = () => {
    setShowRunForm(false);
    // Clear form data when cancelled
    clearStoredFormData();
    setResult(null);
  };

  const handleCloseResult = () => {
    setResult(null);
  };

  return (
    <div
      className="hub-card overflow-hidden"
      style={{ marginBottom: 8 }}
    >
      <div
        className="flex justify-between items-center gap-2 px-3 py-2.5 cursor-pointer hover:bg-[var(--hub-surface-hover)] transition-colors"
        onClick={(e) => {
          e.stopPropagation();
          setIsExpanded(!isExpanded);
        }}
      >
        <div className="flex-1 min-w-0 flex items-center gap-1.5 flex-wrap">
          <span className="hub-mono font-medium" style={{ fontSize: 13, color: 'var(--hub-ink)' }}>
            {toolDisplayName}
          </span>
          {isNew && <span className="hub-tag accent">{t('tool.new')}</span>}
          {Boolean(tool._meta && ((tool._meta as Record<string, unknown>).ui || (tool._meta as Record<string, unknown>)['ui/resourceUri'])) && (
            <span className="hub-tag accent" title={t('tool.mcpAppHint')}>
              {t('tool.mcpApp')}
            </span>
          )}
          {/* Smart Routing meta tools + Code Mode entry points: highlighted so
              users see they belong to the $smart access point, not the
              server's own toolset. */}
          {(SMART_META_TOOLS.includes(toolDisplayName) || CODE_MODE_TOOLS.includes(toolDisplayName)) && (
            <span
              className="hub-tag flex-shrink-0"
              style={{ background: 'var(--hub-accent-soft)', color: 'var(--hub-accent)' }}
              title={t('server.smartMetaTooltip')}
            >
              {t('server.smartBadge')}
            </span>
          )}
          {/* Builtin capability tags: RAG and decision-support tools ride the
              builtin "mcphub-desktop" server — label them so they don't look
              like untagged strays next to the Smart badge. */}
          {toolDisplayName.startsWith('rag_') && (
            <span
              className="hub-tag flex-shrink-0"
              style={{ background: 'var(--hub-accent-soft)', color: 'var(--hub-accent)' }}
              title={t('server.ragBadgeTooltip')}
            >
              {t('server.ragBadge')}
            </span>
          )}
          {toolDisplayName.startsWith('decision_') && (
            <span
              className="hub-tag flex-shrink-0"
              style={{ background: 'var(--hub-accent-soft)', color: 'var(--hub-accent)' }}
              title={t('server.decisionBadgeTooltip')}
            >
              {t('server.decisionBadge')}
            </span>
          )}
          <button
            className="hub-icon-btn sm"
            onClick={handleCopyToolName}
            title={t('common.copy')}
          >
            {copiedToolName
              ? <Check size={12} style={{ color: 'var(--hub-ok)' }} />
              : <Copy size={12} />}
          </button>
          <span className="flex items-center gap-1" style={{ fontSize: 12, color: 'var(--hub-ink-3)' }}>
            {isEditingDescription ? (
              <>
                <input
                  ref={descriptionInputRef}
                  type="text"
                  className="hub-input"
                  style={{ height: 26, fontSize: 12, width: textWidth > 0 ? `${textWidth + 20}px` : 160, minWidth: 80 }}
                  value={customDescription}
                  onChange={handleDescriptionChange}
                  onKeyDown={handleDescriptionKeyDown}
                  onClick={(e) => e.stopPropagation()}
                />
                <button
                  className="hub-icon-btn sm"
                  onClick={(e) => { e.stopPropagation(); handleDescriptionSave(); }}
                  disabled={isResettingDescription}
                >
                  <Check size={12} style={{ color: 'var(--hub-ok)' }} />
                </button>
                <ResetDescriptionButton
                  title={t('tool.restoreDefault')}
                  onClick={(e) => { e.stopPropagation(); handleDescriptionReset(); }}
                  disabled={isResettingDescription}
                  loading={isResettingDescription}
                />
              </>
            ) : (
              <>
                <span ref={descriptionTextRef} title={defaultDescriptionTooltip}>
                  {descriptionInfo.currentDescription}
                </span>
                {descriptionInfo.hasDescriptionOverride && (
                  <span
                    className="inline-flex items-center rounded-full border px-1.5 py-0.5 text-[10px] font-medium"
                    style={{
                      color: 'var(--hub-accent)',
                      borderColor: 'var(--hub-line)',
                      background: 'var(--hub-bg-2)',
                    }}
                    title={defaultDescriptionTooltip}
                  >
                    {t('tool.descriptionModifiedBadge')}
                  </span>
                )}
                {!readOnly && (
                  <>
                    <button
                      className="hub-icon-btn sm"
                      onClick={(e) => { e.stopPropagation(); handleDescriptionEdit(); }}
                    >
                      <Edit size={12} />
                    </button>
                    <ResetDescriptionButton
                      title={t('tool.restoreDefault')}
                      onClick={(e) => { e.stopPropagation(); handleDescriptionReset(); }}
                      disabled={isResettingDescription}
                      loading={isResettingDescription}
                    />
                  </>
                )}
              </>
            )}
          </span>
        </div>
        {/* #1720 L2：工具级标签编辑区（服务器标签只读 chip + 工具标签可删 + TagInput） */}
        {!readOnly && (
          <div
            className="flex flex-wrap items-center gap-1.5 px-3 pb-2"
            onClick={(e) => e.stopPropagation()}
          >
            <span
              className="text-[10px] font-medium uppercase tracking-wide"
              style={{ color: 'var(--hub-ink-3)' }}
              title={t('tool.tagsHelp')}
            >
              {t('tool.tags')}
            </span>
            {serverTags.map((tag) => (
              <span
                key={tag}
                className="inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px]"
                style={{
                  color: 'var(--hub-ink-2)',
                  borderColor: 'var(--hub-line)',
                  borderStyle: 'dashed',
                  background: 'var(--hub-bg-2)',
                }}
                title={t('tool.inheritedTagTooltip')}
              >
                {tag}
                <span style={{ fontSize: 10, opacity: 0.8 }}>{t('tool.inheritedFromServer')}</span>
              </span>
            ))}
            <div className="flex-1 min-w-[180px] max-w-[280px]">
              <TagInput
                value={toolTags}
                onChange={handleToolTagsChange}
                placeholder={t('tool.tagsPlaceholder')}
              />
            </div>
          </div>
        )}
        <div className="flex items-center gap-1.5 flex-shrink-0">
          {cost != null && (
            <span
              className="hub-mono flex-shrink-0"
              style={{ fontSize: 11, color: 'var(--hub-ink-3)' }}
              title={t('cost.estimate')}
            >
              Σ {formatTokens(cost)}
            </span>
          )}
          {/* Shown while Smart Routing is on, and for an existing pin even
              when it is off, so a pin is never left invisible. Pinned tools
              surface on the $smart endpoints next to the meta tools. */}
          {(smartRoutingEnabled || pinned) && !readOnly && onPinToggle && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onPinToggle(tool.name, !pinned); }}
              title={t(pinned ? 'groups.unpinTool' : 'groups.pinTool')}
              aria-label={t('groups.pinToolLabel')}
              aria-pressed={!!pinned}
              className="flex-shrink-0 transition-colors"
              style={{ color: pinned ? 'var(--hub-accent)' : 'var(--hub-ink-4, #9ca3af)' }}
            >
              <Pin size={12} fill={pinned ? 'currentColor' : 'none'} />
            </button>
          )}
          <div className="flex h-[26px] items-center" onClick={(e) => e.stopPropagation()}>
            <Switch
              checked={tool.enabled ?? true}
              onCheckedChange={handleToggle}
              disabled={isRunning || readOnly}
              size="card"
              aria-label={`${t((tool.enabled ?? true) ? 'server.disable' : 'server.enable')} ${toolDisplayName}`}
            />
          </div>
          <button
            onClick={(e) => {
              e.stopPropagation();
              setIsExpanded(true);
              setShowRunForm(true);
            }}
            className="hub-btn sm"
            style={{ color: 'var(--hub-accent)' }}
            disabled={isRunning || tool.enabled === false}
          >
            {isRunning ? <Loader size={12} className="animate-spin" /> : <Play size={12} />}
            <span>{isRunning ? t('tool.running') : t('tool.run')}</span>
          </button>
          <button className="hub-icon-btn sm">
            {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
        </div>
      </div>

      {isExpanded && (
        <div style={{ borderTop: '1px solid var(--hub-line-2)', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 10 }}>
          {descriptionInfo.hasDescriptionOverride && descriptionInfo.defaultDescription && (
            <div
              style={{
                background: 'var(--hub-bg-2)',
                borderRadius: 7,
                padding: '8px 12px',
                border: '1px dashed var(--hub-line)',
                fontSize: 11.5,
                color: 'var(--hub-ink-3)',
              }}
            >
              <span className="hub-sect" style={{ marginRight: 6 }}>
                {t('tool.defaultDescriptionLabel')}
              </span>
              <span className="whitespace-pre-wrap break-words">
                {descriptionInfo.defaultDescription}
              </span>
            </div>
          )}

          {/* Advanced settings (origin #1652): collapsed by default */}
          {!showRunForm && (
            <details>
              <summary className="cursor-pointer rounded-md px-2.5 py-1 text-xs text-[var(--hub-ink-2)] hover:bg-[var(--hub-surface-hover)]">
                {t('tool.advancedSettings')}
              </summary>
              <div className="mt-2 flex flex-col gap-2.5">
                {/* Parameters a model sees; required ones cannot be hidden */}
                {schemaProperties.length > 0 && (
                  <div style={{ background: 'var(--hub-bg-2)', borderRadius: 7, padding: '8px 12px', border: '1px solid var(--hub-line)' }}>
                    <div className="hub-sect" style={{ marginBottom: 4 }}>{t('tool.visibleParams')}</div>
                    <div style={{ fontSize: 11.5, color: 'var(--hub-ink-3)', marginBottom: 6 }}>
                      {t('tool.visibleParamsHelp')}
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 14px' }}>
                      {schemaProperties.map((param) => {
                        const required = requiredParams.includes(param);
                        return (
                          <label
                            key={param}
                            className="hub-mono"
                            style={{ fontSize: 11.5, display: 'flex', alignItems: 'center', gap: 5 }}
                            title={required ? t('tool.requiredParam') : undefined}
                          >
                            <input
                              type="checkbox"
                              checked={required || !hiddenParams.includes(param)}
                              disabled={readOnly || required || isSavingHiddenParams}
                              onChange={(e) => handleParamVisibilityChange(param, e.target.checked)}
                            />
                            {param}
                            {required && ' *'}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Result Compression Opt-out (origin #1627) */}
                <label
                  style={{
                    display: 'flex', alignItems: 'center', gap: 8, cursor: readOnly ? 'default' : 'pointer',
                    fontSize: 12.5, color: 'var(--hub-ink-2)',
                  }}
                  title={t('tool.skipResultCompressionHelp')}
                >
                  <input
                    type="checkbox"
                    checked={skipCompression}
                    disabled={readOnly || isSavingCompression}
                    onChange={(e) => handleCompressionChange(e.target.checked)}
                  />
                  {t('tool.skipResultCompression')}
                </label>
              </div>
            </details>
          )}

          {/* Schema Display */}
          {!showRunForm && (
            <div style={{ background: 'var(--hub-bg-2)', borderRadius: 7, padding: '8px 12px', border: '1px solid var(--hub-line)' }}>
              <div className="hub-sect" style={{ marginBottom: 6 }}>{t('tool.inputSchema')}</div>
              <pre className="hub-mono overflow-auto" style={{ fontSize: 11.5, color: 'var(--hub-ink-2)', margin: 0 }}>
                {JSON.stringify(tool.inputSchema, null, 2)}
              </pre>
            </div>
          )}

          {/* Run Form */}
          {showRunForm && (
            <div style={{ border: '1px solid var(--hub-line)', borderRadius: 8, padding: 14 }}>
              {routeStatus && (
                <div style={{ marginBottom: 12 }}>
                  <label htmlFor={routeSelectId} className="hub-sect block" style={{ marginBottom: 4 }}>
                    {t('tool.routeMember')}
                  </label>
                  <Select
                    id={routeSelectId}
                    size="sm"
                    value={routeKey}
                    onChange={setSelectedRoute}
                    disabled={isRunning}
                    placeholder={t('tool.noRouteMember')}
                    options={routeStatus.members.map((member) => ({
                      value: member.synonym,
                      label: [
                        member.synonym,
                        member.serverName,
                        member.isPrimary ? t('server.route.primaryBadge') : undefined,
                        member.status !== 'ok' ? member.reason || member.status : undefined,
                      ]
                        .filter(Boolean)
                        .join(' · '),
                      disabled: member.status !== 'ok',
                    }))}
                  />
                </div>
              )}
              <DynamicForm
                schema={tool.inputSchema || { type: 'object' }}
                onSubmit={handleRunTool}
                onCancel={handleCancelRun}
                loading={isRunning}
                storageKey={getStorageKey()}
                title={t('tool.runToolWithName', {
                  name: toolDisplayName,
                })}
              />
              {result && (
                <div style={{ marginTop: 12 }}>
                  {resultRoute && (
                    <div style={{ fontSize: 11.5, color: 'var(--hub-ink-3)', marginBottom: 4 }}>
                      {t('tool.routeMember')}: <span className="hub-mono">{resultRoute}</span>
                    </div>
                  )}
                  <ToolResult result={result} onClose={handleCloseResult} />
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default ToolCard;
