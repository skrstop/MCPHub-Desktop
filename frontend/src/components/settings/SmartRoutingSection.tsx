import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useToast } from '@/contexts/ToastContext';
import { useRagData } from '@/hooks/useRagData';
import { Switch } from '@/components/ui/ToggleGroup';
import { Select } from '@/components/ui/Select';
import { MultiSelect } from '@/components/ui/MultiSelect';
import ReindexDialog from '@/components/ReindexDialog';
import SmartRoutingIndexPanel from '@/components/SmartRoutingIndexPanel';
import { reindexSmartRouting } from '@/services/smartRoutingService';
import { isTauri } from '@/utils/tauriClient';
import { getSmartRoutingPath } from '@/utils/runtime';
import {
  TOOL_DEFINITION_FIELDS,
  DEFAULT_TOOL_DEFINITION_FIELDS,
  fieldTipKey,
} from '@/utils/toolDefinitionFields';
import {
  getDefaultTokenLimitForUI,
  EMBEDDING_PROVIDER_PRESETS,
  getEmbeddingProviderPresetId,
  parseEmbeddingMaxTokensForUpdate,
  parseEmbeddingDimensionsForUpdate,
  parseOptionalSearchSettingForUpdate,
  parseBasePacingDelayForUpdate,
  isSimilarityThreshold,
  isFullSchemaTopN,
  type EmbeddingProviderPresetId,
} from '@/components/settings/embeddingPresets';
import SrSlider from '@/components/settings/SrSlider';
import { EndpointCopy } from '@/components/ui/EndpointCopy';
import { SimpleSelect } from '@/components/ui/SimpleSelect';
import { buildMcpClientConfig, mcpConfigUsesTokenPlaceholder } from '@/utils/mcpConfig';
import { RouteIcon, CodeIcon, Zap, Database, Wrench, Sparkles, RefreshCw, Copy, Check } from 'lucide-react';

interface SmartRoutingConfig {
  enabled: boolean;
  [key: string]: any;
}

interface SmartRoutingSectionProps {
  loading: boolean;
  expanded: boolean;
  onToggle: () => void;
  httpPort?: number;
  webBaseUrl?: string;
  routingConfig: any;
  bearerKeys: any[];
  smartRoutingConfig: SmartRoutingConfig;
  updateSmartRoutingConfig: (key: any, value: any) => Promise<unknown> | unknown;
  updateSmartRoutingConfigBatch: (updates: Record<string, unknown>) => Promise<unknown> | unknown;
}

/** 智能路由分区（桌面本地模式）：嵌入/LLM provider、检索设置、工具定义字段、端点。 */
const SmartRoutingSection: React.FC<SmartRoutingSectionProps> = ({
  loading,
  expanded,
  onToggle,
  httpPort,
  webBaseUrl,
  routingConfig,
  bearerKeys,
  smartRoutingConfig,
  updateSmartRoutingConfig,
  updateSmartRoutingConfigBatch,
}) => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const { reindexConfirm: startupReindexConfirm } = useRagData();

  // Tool-field tip popover (click / hover the field name): which field's
  // description is showing, and whether it was PINNED by click (hover-opened
  // tips close on mouseleave; pinned ones stay until another field is picked
  // or the same field is clicked again). Native title tooltips are unreliable
  // in WKWebView (delayed / sometimes never shown), so the tip is rendered
  // as an inline popover instead.
  const [tipField, setTipField] = useState<string | null>(null);
  const tipPinnedRef = useRef(false);

  const [tempSmartRoutingConfig, setTempSmartRoutingConfig] = useState<{
    dbUrl: string;
    basePacingDelayMs: string;
    embeddingProvider: 'openai' | 'azure_openai';
    embeddingProviderPreset: EmbeddingProviderPresetId;
    embeddingEncodingFormat: 'auto' | 'base64' | 'float';
    embeddingDimensions: string;
    embeddingDimensionsApiPassthrough: boolean;
    llmProviderBaseUrl: string;
    llmProviderApiKey: string;
    embeddingModel: string;
    azureOpenaiEndpoint: string;
    azureOpenaiApiKey: string;
    azureOpenaiApiVersion: string;
    azureOpenaiEmbeddingDeployment: string;
    azureOpenaiEmbeddingModel: string;
    // Empty string = use model default; numeric string = explicit override
    embeddingMaxTokens: string;
    embeddingQueryPrefix: string;
    embeddingDocumentPrefix: string;
    // Empty string = default (query heuristic / every hit in full)
    similarityThreshold: string;
    fullSchemaTopN: string;
    // Origin #1286: undefined = server default (title, annotations)
    toolDefinitionFields?: string[];
    // Desktop local mode: hybrid retrieval settings (temp strings parsed on save)
    vectorWeight: string;
    keywordWeight: string;
    maxResults: string;
    scoreThreshold: string;
    // Origin #1572 Code Mode (desktop rquickjs port)
    codeModeEnabled: boolean;
    codeModeReadOnlyVariant: boolean;
    codeModeTimeoutMs: string;
    codeModeCpuTimeoutMs: string;
    codeModeMemoryLimitMb: string;
    codeModeMaxToolCalls: string;
    codeModeMaxSearchCalls: string;
    // Unified-save toggles (round 39): previously immediate-write, which made
    // the save button a partial lie — now drafted and committed together.
    progressiveDisclosure: boolean;
    serverDescriptionMode: 'names' | 'full';
  }>({
    dbUrl: '',
    basePacingDelayMs: '',
    embeddingProvider: 'openai',
    embeddingProviderPreset: 'openai',
    embeddingEncodingFormat: 'auto',
    embeddingDimensions: '',
    embeddingDimensionsApiPassthrough: false,
    llmProviderBaseUrl: '',
    llmProviderApiKey: '',
    embeddingModel: '',
    azureOpenaiEndpoint: '',
    azureOpenaiApiKey: '',
    azureOpenaiApiVersion: '2024-02-15-preview',
    azureOpenaiEmbeddingDeployment: '',
    azureOpenaiEmbeddingModel: '',
    embeddingMaxTokens: '',
    embeddingQueryPrefix: '',
    embeddingDocumentPrefix: '',
    similarityThreshold: '',
    fullSchemaTopN: '',
    toolDefinitionFields: undefined,
    vectorWeight: '0.5',
    keywordWeight: '0.5',
    maxResults: '20',
    scoreThreshold: '0.5',
    codeModeEnabled: false,
    codeModeReadOnlyVariant: true,
    codeModeTimeoutMs: '30000',
    codeModeCpuTimeoutMs: '5000',
    codeModeMemoryLimitMb: '32',
    codeModeMaxToolCalls: '50',
    codeModeMaxSearchCalls: '10',
    progressiveDisclosure: false,
    serverDescriptionMode: 'names',
  });

  const renderEnvOverrideWarning = (field: string) => {
    const envVar = smartRoutingConfig.envOverriddenFields?.find(
      (entry: { field: string; envVar?: string }) => entry.field === field,
    )?.envVar;
    if (!envVar) {
      return null;
    }
    return (
      <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">
        {t('settings.smartRoutingEnvOverrideWarning', { envVar })}
      </p>
    );
  };


  // Desktop access base URL: in Tauri mode the service port is `routingConfig.httpPort`
  // (install.baseUrl is hidden in the desktop client - see the install section - the
  // port is configured in route config). Derive the URL from httpPort so every
  // displayed endpoint matches the port the HTTP service actually binds, instead of
  // the independent install.baseUrl (which could be a stale :3000). Web mode keeps
  // using install.baseUrl (the deployment URL). Mirrors Dashboard/ServerCard/GroupCard.
  const accessBaseUrl = (() => {
    const tauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
    if (tauri && httpPort) {
      return `http://localhost:${httpPort}`;
    }
    return (webBaseUrl || '').replace(/\/+$/, '');
  })();


  // silently discard unsaved edits. Skip the rebuild while dirty; the Save
  // handler clears the flag (saved == temp then, so the next rebuild is a
  // no-op anyway).
  const smartRoutingDirtyRef = useRef(false);
  // Monotonic edit epoch: incremented on every dirty-marking edit. The save
  // path records its epoch at start and only clears the dirty flag if no
  // edits landed during the await.
  const smartRoutingEditEpochRef = useRef(0);
  // Update local tempSmartRoutingConfig when smartRoutingConfig changes
  useEffect(() => {
    if (smartRoutingConfig && !smartRoutingDirtyRef.current) {
      setTempSmartRoutingConfig({
        dbUrl: smartRoutingConfig.dbUrl || '',
        basePacingDelayMs:
          smartRoutingConfig.basePacingDelayMs != null
            ? String(smartRoutingConfig.basePacingDelayMs)
            : '',
        embeddingProvider:
          smartRoutingConfig.embeddingProvider === 'azure_openai' ? 'azure_openai' : 'openai',
        embeddingProviderPreset: getEmbeddingProviderPresetId(
          smartRoutingConfig.llmProviderBaseUrl || '',
          smartRoutingConfig.embeddingModel || '',
        ),
        embeddingEncodingFormat:
          smartRoutingConfig.embeddingEncodingFormat === 'base64'
            ? 'base64'
            : smartRoutingConfig.embeddingEncodingFormat === 'float'
              ? 'float'
              : 'auto',
        embeddingDimensions:
          smartRoutingConfig.embeddingDimensions != null
            ? String(smartRoutingConfig.embeddingDimensions)
            : '',
        embeddingDimensionsApiPassthrough:
          smartRoutingConfig.embeddingDimensionsApiPassthrough,
        llmProviderBaseUrl: smartRoutingConfig.llmProviderBaseUrl || '',
        llmProviderApiKey: smartRoutingConfig.llmProviderApiKey || '',
        embeddingModel: smartRoutingConfig.embeddingModel || '',
        azureOpenaiEndpoint: smartRoutingConfig.azureOpenaiEndpoint || '',
        azureOpenaiApiKey: smartRoutingConfig.azureOpenaiApiKey || '',
        azureOpenaiApiVersion: smartRoutingConfig.azureOpenaiApiVersion || '2024-02-15-preview',
        azureOpenaiEmbeddingDeployment: smartRoutingConfig.azureOpenaiEmbeddingDeployment || '',
        azureOpenaiEmbeddingModel: smartRoutingConfig.azureOpenaiEmbeddingModel || '',
        embeddingMaxTokens:
          smartRoutingConfig.embeddingMaxTokens != null
            ? String(smartRoutingConfig.embeddingMaxTokens)
            : '',
        embeddingQueryPrefix: smartRoutingConfig.embeddingQueryPrefix || '',
        embeddingDocumentPrefix: smartRoutingConfig.embeddingDocumentPrefix || '',
        similarityThreshold:
          smartRoutingConfig.similarityThreshold != null
            ? String(smartRoutingConfig.similarityThreshold)
            : '',
        fullSchemaTopN:
          smartRoutingConfig.fullSchemaTopN != null
            ? String(smartRoutingConfig.fullSchemaTopN)
            : '',
        toolDefinitionFields: smartRoutingConfig.toolDefinitionFields,
        vectorWeight:
          smartRoutingConfig.vectorWeight != null ? String(smartRoutingConfig.vectorWeight) : '0.5',
        keywordWeight:
          smartRoutingConfig.keywordWeight != null
            ? String(smartRoutingConfig.keywordWeight)
            : '0.5',
        maxResults:
          smartRoutingConfig.maxResults != null ? String(smartRoutingConfig.maxResults) : '20',
        scoreThreshold:
          smartRoutingConfig.scoreThreshold != null
            ? String(smartRoutingConfig.scoreThreshold)
            : '0.5',
        codeModeEnabled: smartRoutingConfig.codeMode?.enabled ?? false,
        codeModeReadOnlyVariant: smartRoutingConfig.codeMode?.readOnlyVariantEnabled ?? true,
        codeModeTimeoutMs:
          smartRoutingConfig.codeMode?.timeoutMs != null
            ? String(smartRoutingConfig.codeMode.timeoutMs)
            : '30000',
        codeModeCpuTimeoutMs:
          smartRoutingConfig.codeMode?.cpuTimeoutMs != null
            ? String(smartRoutingConfig.codeMode.cpuTimeoutMs)
            : '5000',
        codeModeMemoryLimitMb:
          smartRoutingConfig.codeMode?.memoryLimitMb != null
            ? String(smartRoutingConfig.codeMode.memoryLimitMb)
            : '32',
        codeModeMaxToolCalls:
          smartRoutingConfig.codeMode?.maxToolCalls != null
            ? String(smartRoutingConfig.codeMode.maxToolCalls)
            : '50',
        codeModeMaxSearchCalls:
          smartRoutingConfig.codeMode?.maxSearchCalls != null
            ? String(smartRoutingConfig.codeMode.maxSearchCalls)
            : '10',
        progressiveDisclosure: smartRoutingConfig.progressiveDisclosure,
        serverDescriptionMode: smartRoutingConfig.serverDescriptionMode || 'names',
      });
    }
  }, [smartRoutingConfig]);

  const handleSrWeightChange = (key: 'vectorWeight' | 'keywordWeight', v: number) => {
    const other = key === 'vectorWeight' ? 'keywordWeight' : 'vectorWeight';
    const otherValue = Math.max(0, Math.min(1, 1 - v));
    // Mark the panel dirty: without this a same-card immediate write (e.g.
    // the `enabled` master toggle — the only remaining immediate-write) rebuilds
    // temp state from the saved config and silently discards the un-saved
    // slider drag (review round 8).
    smartRoutingDirtyRef.current = true;
    smartRoutingEditEpochRef.current += 1;
    setTempSmartRoutingConfig({
      ...tempSmartRoutingConfig,
      [key]: String(v),
      [other]: String(otherValue),
    });
  };

  const handleSmartRoutingConfigChange = (
    key:
      | 'dbUrl'
      | 'basePacingDelayMs'
      | 'embeddingProvider'
      | 'embeddingEncodingFormat'
      | 'embeddingDimensions'
      | 'llmProviderBaseUrl'
      | 'llmProviderApiKey'
      | 'embeddingModel'
      | 'azureOpenaiEndpoint'
      | 'azureOpenaiApiKey'
      | 'azureOpenaiApiVersion'
      | 'azureOpenaiEmbeddingDeployment'
      | 'azureOpenaiEmbeddingModel'
      | 'embeddingMaxTokens'
      | 'embeddingQueryPrefix'
      | 'embeddingDocumentPrefix'
      | 'similarityThreshold'
      | 'fullSchemaTopN'
      | 'toolDefinitionFields'
      | 'vectorWeight'
      | 'keywordWeight'
      | 'maxResults'
      | 'scoreThreshold'
      | 'codeModeEnabled'
      | 'codeModeReadOnlyVariant'
      | 'codeModeTimeoutMs'
      | 'codeModeCpuTimeoutMs'
      | 'codeModeMemoryLimitMb'
      | 'codeModeMaxToolCalls'
      | 'codeModeMaxSearchCalls'
      | 'progressiveDisclosure'
      | 'serverDescriptionMode'
      | 'embeddingDimensionsApiPassthrough',
    value: string | string[] | boolean,
  ) => {
    smartRoutingDirtyRef.current = true;
    smartRoutingEditEpochRef.current += 1;
    setTempSmartRoutingConfig({
      ...tempSmartRoutingConfig,
      [key]: value,
      ...(key === 'llmProviderBaseUrl' || key === 'embeddingModel'
        ? { embeddingProviderPreset: 'custom' as EmbeddingProviderPresetId }
        : {}),
    });
  };

  const handleEmbeddingProviderPresetChange = (presetId: EmbeddingProviderPresetId) => {
    const preset = EMBEDDING_PROVIDER_PRESETS[presetId];
    // Mutates temp (incl. baseUrl/model) — must mark dirty or a subsequent
    // immediate-write toggle rebuilds temp from saved config and silently
    // discards the un-saved preset selection (same class as the other
    // smartRouting handlers; review round 9).
    smartRoutingDirtyRef.current = true;
    smartRoutingEditEpochRef.current += 1;
    setTempSmartRoutingConfig({
      ...tempSmartRoutingConfig,
      embeddingProviderPreset: presetId,
      ...(preset.baseUrl ? { llmProviderBaseUrl: preset.baseUrl } : {}),
      ...(preset.model ? { embeddingModel: preset.model } : {}),
    });
  };


  const getInvalidSearchSettingLabels = (): string[] => {
    const invalid: string[] = [];
    const threshold = tempSmartRoutingConfig.similarityThreshold.trim();
    if (threshold && !isSimilarityThreshold(Number(threshold))) {
      invalid.push(t('settings.similarityThreshold'));
    }
    const topN = tempSmartRoutingConfig.fullSchemaTopN.trim();
    if (topN && !isFullSchemaTopN(Number(topN))) {
      invalid.push(t('settings.fullSchemaTopN'));
    }
    return invalid;
  };

  const reportInvalidSearchSettings = (): boolean => {
    const invalid = getInvalidSearchSettingLabels();
    if (invalid.length > 0) {
      showToast(t('settings.invalidSearchSettings', { fields: invalid.join(', ') }), 'error');
    }
    return invalid.length > 0;
  };

  const [srReloadOpen, setSrReloadOpen] = useState(false);
  // 重新载入: unified with the model-swap dialog (reload mode, smart scope) —
  // only the Smart Routing index reloads here; the dialog owns progress.
  const handleSrReloadStart = async (): Promise<'reindexed' | 'clean'> => {
    await reindexSmartRouting();
    return 'reindexed';
  };

  const handleSmartRoutingEnabledChange = async (value: boolean) => {
    // Desktop local mode: no external provider fields required — enable directly
    if (value && isTauri()) {
      await updateSmartRoutingConfig('enabled', value);
      return;
    }
    // If enabling Smart Routing, validate required fields and save any unsaved changes
    if (value) {
      const currentDbUrl = tempSmartRoutingConfig.dbUrl || smartRoutingConfig.dbUrl;
      const missingFields: string[] = [];
      if (!currentDbUrl) missingFields.push(t('settings.dbUrl') || 'Database URL');

      if (tempSmartRoutingConfig.embeddingProvider === 'azure_openai') {
        const currentEndpoint =
          tempSmartRoutingConfig.azureOpenaiEndpoint || smartRoutingConfig.azureOpenaiEndpoint;
        const currentKey =
          tempSmartRoutingConfig.azureOpenaiApiKey || smartRoutingConfig.azureOpenaiApiKey;
        const currentApiVersion =
          tempSmartRoutingConfig.azureOpenaiApiVersion || smartRoutingConfig.azureOpenaiApiVersion;
        const currentDeployment =
          tempSmartRoutingConfig.azureOpenaiEmbeddingDeployment ||
          smartRoutingConfig.azureOpenaiEmbeddingDeployment;

        if (!currentEndpoint || !currentKey || !currentApiVersion || !currentDeployment) {
          missingFields.push(
            t('settings.azureOpenaiEndpoint') || 'Azure OpenAI Endpoint',
            t('settings.azureOpenaiApiKey') || 'Azure OpenAI API Key',
            t('settings.azureOpenaiApiVersion') || 'Azure OpenAI API Version',
            t('settings.azureOpenaiEmbeddingDeployment') || 'Azure Embedding Deployment',
          );
        }
      } else {
        // Get current LLM provider config values with explicit type checking and trim
        /* v8 ignore next 3 — tempSmartRoutingConfig 各字段在 useState 初始化与重建
         * effect 中均为字符串，typeof 恒为 'string'，else 分支为防御式死代码。 */
        const currentLlmProviderApiKey = (typeof tempSmartRoutingConfig.llmProviderApiKey === 'string'
          ? tempSmartRoutingConfig.llmProviderApiKey
          : smartRoutingConfig.llmProviderApiKey || ''
        ).trim();
        /* v8 ignore next 3 — 同上：temp 恒为字符串，else 分支不可达。 */
        const currentLlmProviderBaseUrl = (typeof tempSmartRoutingConfig.llmProviderBaseUrl === 'string'
          ? tempSmartRoutingConfig.llmProviderBaseUrl
          : smartRoutingConfig.llmProviderBaseUrl || ''
        ).trim();
        /* v8 ignore next 3 — 同上：temp 恒为字符串，else 分支不可达。 */
        const currentEmbeddingModel = (typeof tempSmartRoutingConfig.embeddingModel === 'string'
          ? tempSmartRoutingConfig.embeddingModel
          : smartRoutingConfig.embeddingModel || ''
        ).trim();

        if (!currentLlmProviderApiKey) {
          missingFields.push(t('settings.llmProviderApiKey') || 'OpenAI API Key');
        }
        if (!currentLlmProviderBaseUrl) {
          missingFields.push(t('settings.llmProviderBaseUrl') || 'OpenAI API Base URL');
        }
        if (!currentEmbeddingModel) {
          missingFields.push(t('settings.embeddingModel') || 'OpenAI Embedding Model');
        }
      }

      if (missingFields.length > 0) {
        showToast(
          t('settings.smartRoutingValidationError', {
            fields: missingFields.join(', '),
          }),
        );
        return;
      }

      // Prepare updates object with unsaved changes and enabled status
      if (reportInvalidSearchSettings()) {
        return;
      }
      const updates: any = { enabled: value };

      // Check for unsaved changes and include them in the batch update
      if (tempSmartRoutingConfig.dbUrl !== smartRoutingConfig.dbUrl) {
        updates.dbUrl = tempSmartRoutingConfig.dbUrl;
      }
      const parsedBasePacingDelay = parseBasePacingDelayForUpdate(
        tempSmartRoutingConfig.basePacingDelayMs,
        smartRoutingConfig.basePacingDelayMs,
      );
      if (parsedBasePacingDelay !== undefined) {
        updates.basePacingDelayMs = parsedBasePacingDelay;
      }
      if (tempSmartRoutingConfig.embeddingProvider !== smartRoutingConfig.embeddingProvider) {
        updates.embeddingProvider = tempSmartRoutingConfig.embeddingProvider;
      }
      if (
        tempSmartRoutingConfig.embeddingEncodingFormat !==
        smartRoutingConfig.embeddingEncodingFormat
      ) {
        updates.embeddingEncodingFormat = tempSmartRoutingConfig.embeddingEncodingFormat;
      }
      if (tempSmartRoutingConfig.llmProviderBaseUrl !== smartRoutingConfig.llmProviderBaseUrl) {
        updates.llmProviderBaseUrl = tempSmartRoutingConfig.llmProviderBaseUrl;
      }
      if (tempSmartRoutingConfig.llmProviderApiKey !== smartRoutingConfig.llmProviderApiKey) {
        updates.llmProviderApiKey = tempSmartRoutingConfig.llmProviderApiKey;
      }
      if (
        tempSmartRoutingConfig.embeddingModel !==
        smartRoutingConfig.embeddingModel
      ) {
        updates.embeddingModel = tempSmartRoutingConfig.embeddingModel;
      }

      if (tempSmartRoutingConfig.azureOpenaiEndpoint !== smartRoutingConfig.azureOpenaiEndpoint) {
        updates.azureOpenaiEndpoint = tempSmartRoutingConfig.azureOpenaiEndpoint;
      }
      if (tempSmartRoutingConfig.azureOpenaiApiKey !== smartRoutingConfig.azureOpenaiApiKey) {
        updates.azureOpenaiApiKey = tempSmartRoutingConfig.azureOpenaiApiKey;
      }
      if (
        tempSmartRoutingConfig.azureOpenaiApiVersion !== smartRoutingConfig.azureOpenaiApiVersion
      ) {
        updates.azureOpenaiApiVersion = tempSmartRoutingConfig.azureOpenaiApiVersion;
      }
      if (
        tempSmartRoutingConfig.azureOpenaiEmbeddingDeployment !==
        smartRoutingConfig.azureOpenaiEmbeddingDeployment
      ) {
        updates.azureOpenaiEmbeddingDeployment =
          tempSmartRoutingConfig.azureOpenaiEmbeddingDeployment;
      }
      if (
        tempSmartRoutingConfig.azureOpenaiEmbeddingModel !==
        smartRoutingConfig.azureOpenaiEmbeddingModel
      ) {
        updates.azureOpenaiEmbeddingModel = tempSmartRoutingConfig.azureOpenaiEmbeddingModel;
      }

      if (
        tempSmartRoutingConfig.embeddingQueryPrefix !==
        (smartRoutingConfig.embeddingQueryPrefix || '')
      ) {
        updates.embeddingQueryPrefix = tempSmartRoutingConfig.embeddingQueryPrefix;
      }
      if (
        tempSmartRoutingConfig.embeddingDocumentPrefix !==
        (smartRoutingConfig.embeddingDocumentPrefix || '')
      ) {
        updates.embeddingDocumentPrefix = tempSmartRoutingConfig.embeddingDocumentPrefix;
      }

      // embeddingMaxTokens: empty string → null (clear override), numeric string → number
      const parsedTokens = parseEmbeddingMaxTokensForUpdate(
        tempSmartRoutingConfig.embeddingMaxTokens,
        smartRoutingConfig.embeddingMaxTokens,
      );
      if (parsedTokens !== undefined) {
        updates.embeddingMaxTokens = parsedTokens;
      }
      const parsedDimensions = parseEmbeddingDimensionsForUpdate(
        tempSmartRoutingConfig.embeddingDimensions,
        smartRoutingConfig.embeddingDimensions,
      );
      if (parsedDimensions !== undefined) {
        updates.embeddingDimensions = parsedDimensions;
      }
      const parsedThreshold = parseOptionalSearchSettingForUpdate(
        tempSmartRoutingConfig.similarityThreshold,
        smartRoutingConfig.similarityThreshold,
        isSimilarityThreshold,
      );
      if (parsedThreshold !== undefined) {
        updates.similarityThreshold = parsedThreshold;
      }
      const parsedTopN = parseOptionalSearchSettingForUpdate(
        tempSmartRoutingConfig.fullSchemaTopN,
        smartRoutingConfig.fullSchemaTopN,
        isFullSchemaTopN,
      );
      if (parsedTopN !== undefined) {
        updates.fullSchemaTopN = parsedTopN;
      }
      const origFields: readonly string[] =
        smartRoutingConfig.toolDefinitionFields ?? DEFAULT_TOOL_DEFINITION_FIELDS;
      const tempFields: readonly string[] =
        tempSmartRoutingConfig.toolDefinitionFields ?? DEFAULT_TOOL_DEFINITION_FIELDS;
      if (
        origFields.length !== tempFields.length ||
        origFields.some((f) => !tempFields.includes(f))
      ) {
        updates.toolDefinitionFields = [...tempFields];
      }

      // Desktop-only hybrid retrieval settings (temp string → number)
      const parsedVectorWeight = parseFloat(tempSmartRoutingConfig.vectorWeight);
      if (!Number.isNaN(parsedVectorWeight) && parsedVectorWeight !== smartRoutingConfig.vectorWeight) {
        updates.vectorWeight = parsedVectorWeight;
      }
      const parsedKeywordWeight = parseFloat(tempSmartRoutingConfig.keywordWeight);
      if (
        !Number.isNaN(parsedKeywordWeight) &&
        parsedKeywordWeight !== smartRoutingConfig.keywordWeight
      ) {
        updates.keywordWeight = parsedKeywordWeight;
      }
      const parsedMaxResults = parseInt(tempSmartRoutingConfig.maxResults, 10);
      if (!Number.isNaN(parsedMaxResults) && parsedMaxResults !== smartRoutingConfig.maxResults) {
        updates.maxResults = parsedMaxResults;
      }
      const parsedScoreThreshold = parseFloat(tempSmartRoutingConfig.scoreThreshold);
      if (
        !Number.isNaN(parsedScoreThreshold) &&
        parsedScoreThreshold !== smartRoutingConfig.scoreThreshold
      ) {
        updates.scoreThreshold = parsedScoreThreshold;
      }

      // Save all changes in a single batch update; clear the dirty flag on
      // success so later saved-config updates (e.g. envOverriddenFields)
      // can rebuild temp again — a stuck dirty ref freezes the form.
      const ok = await updateSmartRoutingConfigBatch(updates);
      if (ok !== false) smartRoutingDirtyRef.current = false;
    } else {
      // If disabling, just update the enabled status. Do NOT clear the dirty
      // ref here: the save only persists `enabled`, so the successful write
      // re-fires the temp-rebuild effect with the flag down and silently
      // wipes any unsaved edits the user typed before flipping the toggle
      // (round 10 review — mirror of the round-9 fix, opposite direction).
      await updateSmartRoutingConfig('enabled', value);
    }
  };

  const handleSaveSmartRoutingConfig = async () => {
    if (reportInvalidSearchSettings()) {
      return;
    }
    const updates: any = {};

    if (tempSmartRoutingConfig.dbUrl !== smartRoutingConfig.dbUrl) {
      updates.dbUrl = tempSmartRoutingConfig.dbUrl;
    }
    const parsedBasePacingDelay = parseBasePacingDelayForUpdate(
      tempSmartRoutingConfig.basePacingDelayMs,
      smartRoutingConfig.basePacingDelayMs,
    );
    if (parsedBasePacingDelay !== undefined) {
      updates.basePacingDelayMs = parsedBasePacingDelay;
    }
    if (tempSmartRoutingConfig.embeddingProvider !== smartRoutingConfig.embeddingProvider) {
      updates.embeddingProvider = tempSmartRoutingConfig.embeddingProvider;
    }
    if (
      tempSmartRoutingConfig.embeddingEncodingFormat !== smartRoutingConfig.embeddingEncodingFormat
    ) {
      updates.embeddingEncodingFormat = tempSmartRoutingConfig.embeddingEncodingFormat;
    }
    if (tempSmartRoutingConfig.llmProviderBaseUrl !== smartRoutingConfig.llmProviderBaseUrl) {
      updates.llmProviderBaseUrl = tempSmartRoutingConfig.llmProviderBaseUrl;
    }
    if (tempSmartRoutingConfig.llmProviderApiKey !== smartRoutingConfig.llmProviderApiKey) {
      updates.llmProviderApiKey = tempSmartRoutingConfig.llmProviderApiKey;
    }
    if (
      tempSmartRoutingConfig.embeddingModel !== smartRoutingConfig.embeddingModel
    ) {
      updates.embeddingModel = tempSmartRoutingConfig.embeddingModel;
    }

    if (tempSmartRoutingConfig.azureOpenaiEndpoint !== smartRoutingConfig.azureOpenaiEndpoint) {
      updates.azureOpenaiEndpoint = tempSmartRoutingConfig.azureOpenaiEndpoint;
    }
    if (tempSmartRoutingConfig.azureOpenaiApiKey !== smartRoutingConfig.azureOpenaiApiKey) {
      updates.azureOpenaiApiKey = tempSmartRoutingConfig.azureOpenaiApiKey;
    }
    if (tempSmartRoutingConfig.azureOpenaiApiVersion !== smartRoutingConfig.azureOpenaiApiVersion) {
      updates.azureOpenaiApiVersion = tempSmartRoutingConfig.azureOpenaiApiVersion;
    }
    if (
      tempSmartRoutingConfig.azureOpenaiEmbeddingDeployment !==
      smartRoutingConfig.azureOpenaiEmbeddingDeployment
    ) {
      updates.azureOpenaiEmbeddingDeployment =
        tempSmartRoutingConfig.azureOpenaiEmbeddingDeployment;
    }
    if (
      tempSmartRoutingConfig.azureOpenaiEmbeddingModel !==
      smartRoutingConfig.azureOpenaiEmbeddingModel
    ) {
      updates.azureOpenaiEmbeddingModel = tempSmartRoutingConfig.azureOpenaiEmbeddingModel;
    }

    if (
      tempSmartRoutingConfig.embeddingQueryPrefix !==
      (smartRoutingConfig.embeddingQueryPrefix || '')
    ) {
      updates.embeddingQueryPrefix = tempSmartRoutingConfig.embeddingQueryPrefix;
    }
    if (
      tempSmartRoutingConfig.embeddingDocumentPrefix !==
      (smartRoutingConfig.embeddingDocumentPrefix || '')
    ) {
      updates.embeddingDocumentPrefix = tempSmartRoutingConfig.embeddingDocumentPrefix;
    }

    // embeddingMaxTokens: empty string → null (clear override), numeric string → number
    const parsedEmbeddingMaxTokens = parseEmbeddingMaxTokensForUpdate(
      tempSmartRoutingConfig.embeddingMaxTokens,
      smartRoutingConfig.embeddingMaxTokens,
    );
    if (parsedEmbeddingMaxTokens !== undefined) {
      updates.embeddingMaxTokens = parsedEmbeddingMaxTokens;
    }
    const parsedEmbeddingDimensions = parseEmbeddingDimensionsForUpdate(
      tempSmartRoutingConfig.embeddingDimensions,
      smartRoutingConfig.embeddingDimensions,
    );
    if (parsedEmbeddingDimensions !== undefined) {
      updates.embeddingDimensions = parsedEmbeddingDimensions;
    }
    const parsedSimilarityThreshold = parseOptionalSearchSettingForUpdate(
      tempSmartRoutingConfig.similarityThreshold,
      smartRoutingConfig.similarityThreshold,
      isSimilarityThreshold,
    );
    if (parsedSimilarityThreshold !== undefined) {
      updates.similarityThreshold = parsedSimilarityThreshold;
    }
    const parsedFullSchemaTopN = parseOptionalSearchSettingForUpdate(
      tempSmartRoutingConfig.fullSchemaTopN,
      smartRoutingConfig.fullSchemaTopN,
      isFullSchemaTopN,
    );
    if (parsedFullSchemaTopN !== undefined) {
      updates.fullSchemaTopN = parsedFullSchemaTopN;
    }
    {
      const origFields: readonly string[] =
        smartRoutingConfig.toolDefinitionFields ?? DEFAULT_TOOL_DEFINITION_FIELDS;
      const tempFields: readonly string[] =
        tempSmartRoutingConfig.toolDefinitionFields ?? DEFAULT_TOOL_DEFINITION_FIELDS;
      if (
        origFields.length !== tempFields.length ||
        origFields.some((f) => !tempFields.includes(f))
      ) {
        updates.toolDefinitionFields = [...tempFields];
      }
    }

    // Desktop-only hybrid retrieval settings (temp string → number)
    const parsedVectorWeight = parseFloat(tempSmartRoutingConfig.vectorWeight);
    if (!Number.isNaN(parsedVectorWeight) && parsedVectorWeight !== smartRoutingConfig.vectorWeight) {
      updates.vectorWeight = parsedVectorWeight;
    }
    const parsedKeywordWeight = parseFloat(tempSmartRoutingConfig.keywordWeight);
    if (
      !Number.isNaN(parsedKeywordWeight) &&
      parsedKeywordWeight !== smartRoutingConfig.keywordWeight
    ) {
      updates.keywordWeight = parsedKeywordWeight;
    }
    const parsedMaxResults = parseInt(tempSmartRoutingConfig.maxResults, 10);
    if (!Number.isNaN(parsedMaxResults) && parsedMaxResults !== smartRoutingConfig.maxResults) {
      updates.maxResults = parsedMaxResults;
    }
    const parsedScoreThreshold = parseFloat(tempSmartRoutingConfig.scoreThreshold);
    if (
      !Number.isNaN(parsedScoreThreshold) &&
      parsedScoreThreshold !== smartRoutingConfig.scoreThreshold
    ) {
      updates.scoreThreshold = parsedScoreThreshold;
    }

    // Unified-save toggles (round 39): these three previously immediate-wrote
    // on change, bypassing the save button — now drafted and committed here
    // with everything else.
    if (tempSmartRoutingConfig.progressiveDisclosure !== smartRoutingConfig.progressiveDisclosure) {
      updates.progressiveDisclosure = tempSmartRoutingConfig.progressiveDisclosure;
    }
    if (
      tempSmartRoutingConfig.serverDescriptionMode !==
      (smartRoutingConfig.serverDescriptionMode || 'names')
    ) {
      updates.serverDescriptionMode = tempSmartRoutingConfig.serverDescriptionMode;
    }
    if (
      tempSmartRoutingConfig.embeddingDimensionsApiPassthrough !==
      smartRoutingConfig.embeddingDimensionsApiPassthrough
    ) {
      updates.embeddingDimensionsApiPassthrough =
        tempSmartRoutingConfig.embeddingDimensionsApiPassthrough;
    }

    // Code Mode (origin #1572): send the nested object when any part changed.
    // The backend deep-merges partial objects and clamps on read.
    {
      const cur = smartRoutingConfig.codeMode;
      const next = {
        enabled: tempSmartRoutingConfig.codeModeEnabled,
        readOnlyVariantEnabled: tempSmartRoutingConfig.codeModeReadOnlyVariant,
        timeoutMs: parseInt(tempSmartRoutingConfig.codeModeTimeoutMs, 10) || 30000,
        cpuTimeoutMs: parseInt(tempSmartRoutingConfig.codeModeCpuTimeoutMs, 10) || 5000,
        memoryLimitMb: parseInt(tempSmartRoutingConfig.codeModeMemoryLimitMb, 10) || 32,
        maxToolCalls: parseInt(tempSmartRoutingConfig.codeModeMaxToolCalls, 10) || 50,
        maxSearchCalls: parseInt(tempSmartRoutingConfig.codeModeMaxSearchCalls, 10) || 10,
      };
      const changed =
        next.enabled !== (cur?.enabled ?? false) ||
        next.readOnlyVariantEnabled !== (cur?.readOnlyVariantEnabled ?? true) ||
        next.timeoutMs !== (cur?.timeoutMs ?? 30000) ||
        next.cpuTimeoutMs !== (cur?.cpuTimeoutMs ?? 5000) ||
        next.memoryLimitMb !== (cur?.memoryLimitMb ?? 32) ||
        next.maxToolCalls !== (cur?.maxToolCalls ?? 50) ||
        next.maxSearchCalls !== (cur?.maxSearchCalls ?? 10);
      if (changed) {
        updates.codeMode = next;
      }
    }

    if (Object.keys(updates).length > 0) {
      // Edit-epoch guard: keystrokes typed while the save is in flight must
      // survive — unconditionally clearing the flag lets the rebuild effect
      // (saved object updated) overwrite the temp draft the user just typed.
      const epochAtSave = ++smartRoutingEditEpochRef.current;
      const ok = await updateSmartRoutingConfigBatch(updates);
      // Only clear the dirty flag on success — on failure the draft must stay
      // protected against the rebuild effect (saved object unchanged, but an
      // immediate-write toggle would otherwise wipe the failed edits).
      if (ok !== false && smartRoutingEditEpochRef.current === epochAtSave) {
        smartRoutingDirtyRef.current = false;
      }
    } else {
      // No-op save: clear the flag anyway so a subsequent refetch's saved
      // config can reach the form again (flag stuck true = form frozen at
      // the stale draft forever).
      smartRoutingDirtyRef.current = false;
      showToast(t('settings.noChanges') || 'No changes to save', 'info');
    }
  };

  return (
    <PermissionGate>
      <PermissionChecker permissions={PERMISSIONS.SETTINGS_SMART_ROUTING}>
        <div className="hub-card mb-6 overflow-visible">
          <div
            className="flex justify-between items-center cursor-pointer transition-colors hover:bg-[var(--hub-surface-hover)] py-3 px-5"
            onClick={() => onToggle()}
          >
            <div className="flex items-center gap-2.5">
              <RouteIcon size={15} className="text-[var(--hub-ink-2)]" />
              <h2 className="font-medium text-[var(--hub-ink)]"><SectionTitle text={t('pages.settings.smartRouting')} /></h2>
              <span className="hub-status ml-2" data-state={smartRoutingConfig.enabled ? 'on' : 'off'}>
                <span
                  className="hub-dot"
                  style={{
                    background: smartRoutingConfig.enabled ? 'var(--hub-ok)' : 'var(--hub-ink-3)',
                    boxShadow: smartRoutingConfig.enabled
                      ? '0 0 0 3px oklch(0.66 0.15 145 / 0.15)'
                      : 'none',
                  }}
                />
                <span
                  style={{
                    color: smartRoutingConfig.enabled ? 'oklch(0.4 0.13 145)' : 'var(--hub-ink-3)',
                    fontSize: 12,
                  }}
                >
                  {smartRoutingConfig.enabled ? t('common.active') : t('common.inactive')}
                </span>
              </span>
            </div>
            <span className="text-[var(--hub-ink-3)]">
              {expanded ? '−' : '+'}
            </span>
          </div>

          {expanded && (
            <div className="px-5 py-5 border-t border-[var(--hub-line-2)]">
              {/* Status banner */}
              <div
                className="hub-card mb-4"
                style={{ padding: 16, background: 'var(--hub-bg-2)' }}
              >
                <div
                  className="grid items-center gap-4"
                  style={{ gridTemplateColumns: '1.1fr 1px 1.4fr 1px auto' }}
                >
                  <div className="flex items-center gap-3">
                    <div className="relative" style={{ width: 40, height: 40 }}>
                      <div
                        className="absolute inset-0 rounded-md grid place-items-center"
                        style={{
                          background: smartRoutingConfig.enabled
                            ? 'oklch(0.95 0.05 145)'
                            : 'var(--hub-bg-2)',
                          border: '1px solid var(--hub-line)',
                        }}
                      >
                        <RouteIcon
                          size={18}
                          style={{
                            color: smartRoutingConfig.enabled
                              ? 'oklch(0.4 0.13 145)'
                              : 'var(--hub-ink-3)',
                          }}
                        />
                      </div>
                      {smartRoutingConfig.enabled && (
                        <span
                          className="absolute"
                          style={{
                            top: -2,
                            right: -2,
                            width: 10,
                            height: 10,
                            borderRadius: 50,
                            background: 'var(--hub-ok)',
                            boxShadow: '0 0 0 2px var(--hub-surface)',
                          }}
                        />
                      )}
                    </div>
                    <div>
                      <div style={{ fontSize: 13.5, fontWeight: 500 }}>
                        {smartRoutingConfig.enabled
                          ? t('common.active')
                          : t('common.inactive')}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--hub-ink-3)' }}>
                        {t('settings.enableSmartRoutingDescription')}
                      </div>
                    </div>
                  </div>
                  <div style={{ background: 'var(--hub-line)', height: 36 }} />
                  <div>
                    <div className="hub-sect" style={{ marginBottom: 5 }}>
                      smart endpoint
                    </div>
                    {/* Same SMART row shape as Dashboard: optional
                        `(/<server-or-group>)` suffix in the displayed URL,
                        copied URL stays clean (unscoped /mcp/$smart). */}
                    <EndpointCopy
                      label="MCP"
                      url={`${accessBaseUrl}/mcp/${getSmartRoutingPath()}(/${t('pages.dashboard.namePlaceholder') || '<server-or-group>'})`}
                      copyValue={`${accessBaseUrl}/mcp/${getSmartRoutingPath()}`}
                      configValue={() =>
                        buildMcpClientConfig(
                          `${accessBaseUrl}/mcp/${getSmartRoutingPath()}`,
                          routingConfig,
                          bearerKeys,
                        )
                      }
                      configCopiedMessage={
                        !routingConfig?.enableBearerAuth
                          ? t('pages.dashboard.mcpConfigCopied') ||
                            'MCP client config copied to clipboard'
                          : mcpConfigUsesTokenPlaceholder(routingConfig, bearerKeys)
                            ? t('pages.dashboard.mcpConfigCopiedPlaceholder') ||
                              'MCP client config copied. Bearer auth is on — replace <your-bearer-token> with the key you want to use (copy it from Bearer key management).'
                            : t('pages.dashboard.mcpConfigCopiedWithAuth') ||
                              'MCP client config copied (includes Bearer auth header)'
                      }
                    />
                    {/* SMART OpenAPI spec row (Dashboard parity): the
                        meta-tool search/describe/call spec for
                        OpenAPI-compatible clients. Optional scope suffix in
                        the display; copied URL is the unscoped spec. */}
                    <div style={{ marginTop: 6 }}>
                      <EndpointCopy
                        label="API"
                        url={`${accessBaseUrl}/api/$smart(/${t('pages.dashboard.openapiNamePlaceholder') || '<server-name>'})/openapi.json`}
                        copyValue={`${accessBaseUrl}/api/$smart/openapi.json`}
                      />
                    </div>
                  </div>
                  <div style={{ background: 'var(--hub-line)', height: 36 }} />
                  <div className="flex flex-col items-center gap-2">
                    <div className="flex items-center gap-2">
                      <span style={{ fontSize: 12.5, color: 'var(--hub-ink-2)' }}>
                        {t('settings.enableSmartRouting')}
                      </span>
                      <Switch
                        disabled={loading}
                        checked={smartRoutingConfig.enabled}
                        onCheckedChange={(checked) => handleSmartRoutingEnabledChange(checked)}
                      />
                    </div>
                    {/* 重新载入 — opens the shared model-swap dialog in reload
                        mode (unified progress UI; copy differs per mode).
                        Disabled while Smart Routing is off. */}
                    <button
                      type="button"
                      className="hub-btn"
                      disabled={!smartRoutingConfig.enabled}
                      onClick={() => {
                        // The Provider-level startup ReindexDialog owns the
                        // same flow — never stack two full-screen modals.
                        if (!startupReindexConfirm) setSrReloadOpen(true);
                      }}
                    >
                      {t('settings.smartReindex') || 'Reload'}
                    </button>
                  </div>
                </div>
              </div>

              {/* Flow diagram */}
              <div className="hub-card mb-4" style={{ padding: 18 }}>
                <h3 className="hub-card-title" style={{ marginBottom: 4 }}>
                  {t('settings.smartRoutingWorkflow') || 'Workflow'}
                </h3>
                <p className="hub-sub" style={{ marginTop: 0, marginBottom: 16 }}>
                  {isTauri()
                    ? t('settings.smartRoutingWorkflowDescriptionLocal') ||
                      'Prompt is embedded by the local model, relevant tools are retrieved from LanceDB (hybrid search), only relevant tools are exposed.'
                    : t('settings.smartRoutingWorkflowDescription') ||
                      'Prompt is embedded, top-k similar tools are retrieved from pgvector, only relevant tools are exposed.'}
                </p>
                <div
                  className="grid items-center"
                  style={{ gridTemplateColumns: 'repeat(9, 1fr)' }}
                >
                  {[
                    { icon: <CodeIcon size={16} />, title: t('settings.wfPrompt') || 'Prompt', sub: t('settings.wfClient') || 'client' },
                    null,
                    isTauri()
                      ? { icon: <Zap size={16} />, title: t('settings.wfEmbedding') || 'Embedding', sub: t('settings.srLocalModeTitle') }
                      : { icon: <Zap size={16} />, title: t('settings.wfEmbedding') || 'Embedding', sub: 'openai · 1536d' },
                    null,
                    isTauri()
                      ? { icon: <Database size={16} />, title: 'LanceDB', sub: t('settings.wfLancedb') || 'hybrid · cosine' }
                      : { icon: <Database size={16} />, title: 'pgvector', sub: 'ann · cosine' },
                    null,
                    isTauri()
                      ? { icon: <Wrench size={16} />, title: 'Top-K', sub: t('settings.wfTopk') || 'weight · threshold' }
                      : { icon: <Wrench size={16} />, title: 'Top-K', sub: 'score > 0.7' },
                    null,
                    { icon: <Sparkles size={16} />, title: 'LLM', sub: t('settings.wfLlm') || 'relevant subset' },
                  ].map((step, i) =>
                    step === null ? (
                      <div key={`sep-${i}`} className="flex justify-center">
                        <svg width="100%" height="20" preserveAspectRatio="none" viewBox="0 0 100 20">
                          <line
                            x1="4"
                            y1="10"
                            x2="96"
                            y2="10"
                            stroke="var(--hub-line)"
                            strokeWidth="1"
                            strokeDasharray="3 3"
                          />
                          <polygon points="96,10 88,6 88,14" fill="var(--hub-ink-3)" />
                        </svg>
                      </div>
                    ) : (
                      <div key={i} className="flex flex-col items-center gap-2">
                        <div
                          className="grid place-items-center"
                          style={{
                            width: 42,
                            height: 42,
                            borderRadius: 10,
                            border: '1px solid var(--hub-line)',
                            background: 'var(--hub-surface)',
                            color: 'var(--hub-ink)',
                          }}
                        >
                          {step.icon}
                        </div>
                        <div className="text-center">
                          <div style={{ fontSize: 12, fontWeight: 500 }}>{step.title}</div>
                          <div
                            className="hub-mono"
                            style={{ fontSize: 10.5, color: 'var(--hub-ink-3)' }}
                          >
                            {step.sub}
                          </div>
                        </div>
                      </div>
                    ),
                  )}
                </div>
              </div>

              {/* Required Fields Information (web external-provider mode only) */}
              {!isTauri() && (
                <div
                  className="mb-4 flex items-start gap-2"
                  style={{
                    padding: '8px 12px',
                    borderRadius: 7,
                    background: 'var(--hub-accent-soft)',
                    color: 'var(--hub-accent)',
                    fontSize: 12.5,
                  }}
                >
                  <span>{t('settings.smartRoutingRequiredFields')}</span>
                </div>
              )}

              <div className="space-y-3 hub-sr-fields">

              {/* hide when DB_URL env is set; hidden entirely on desktop (local runtime) */}
              {!isTauri() && smartRoutingConfig.dbUrl !== '${DB_URL}' && (
                <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                  <div className="mb-2">
                    <h3 className="font-medium text-gray-700">
                      <span className="text-red-500 px-1">*</span>
                      {t('settings.dbUrl')}
                    </h3>
                  </div>
                  <div className="flex items-center gap-3">
                    <input
                      autoComplete="off"
                      type="text"
                      value={tempSmartRoutingConfig.dbUrl}
                      onChange={(e) => handleSmartRoutingConfigChange('dbUrl', e.target.value)}
                      placeholder={t('settings.dbUrlPlaceholder')}
                      className="flex-1 mt-1 block w-full py-2 px-3 border rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm border-gray-300 form-input"
                      disabled={loading}
                    />
                  </div>
                </div>
              )}

              {isTauri() ? (
                /* 本地模式无独立提示卡：本地模型提示由下方 Workflow 图的
                   Embedding 节点承载（srLocalModeTitle），无需单独说明块。 */
                <></>
              ) : (
                <>
              <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                <div className="mb-2">
                  <h3 className="font-medium text-gray-700">
                    {t('settings.embeddingProvider') || 'Embedding Provider'}
                  </h3>
                </div>
                <div className="flex items-center gap-3">
                  <Select
                    className="w-full"
                    value={tempSmartRoutingConfig.embeddingProvider}
                    onChange={(nextValue) =>
                      handleSmartRoutingConfigChange(
                        'embeddingProvider',
                        nextValue as 'openai' | 'azure_openai',
                      )
                    }
                    disabled={loading}
                    options={[
                      { value: 'openai', label: 'OpenAI (or compatible)' },
                      { value: 'azure_openai', label: 'Azure OpenAI' },
                    ]}
                  />
                </div>
              </div>

              {tempSmartRoutingConfig.embeddingProvider === 'openai' ? (
                <>
                  <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                    <div className="mb-2">
                      <h3 className="font-medium text-gray-700">
                        {t('settings.embeddingProviderPreset') || 'Provider Preset'}
                      </h3>
                      <p className="text-xs text-gray-500 mt-1">
                        {t('settings.embeddingProviderPresetDescription') ||
                          'Choose a provider to prefill its OpenAI-compatible endpoint and model.'}
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <Select
                        className="w-full"
                        value={tempSmartRoutingConfig.embeddingProviderPreset}
                        onChange={(nextValue) =>
                          handleEmbeddingProviderPresetChange(
                            nextValue as EmbeddingProviderPresetId,
                          )
                        }
                        disabled={loading}
                        options={[
                          {
                            value: 'openai',
                            label: t('settings.embeddingProviderPresetOpenai') || 'OpenAI',
                          },
                          {
                            value: 'openrouter',
                            label: t('settings.embeddingProviderPresetOpenrouter') || 'OpenRouter',
                          },
                          {
                            value: 'siliconflow',
                            label:
                              t('settings.embeddingProviderPresetSiliconflow') ||
                              'SiliconFlow · free tier',
                          },
                          {
                            value: 'gemini',
                            label:
                              t('settings.embeddingProviderPresetGemini') ||
                              'Google Gemini · free tier',
                          },
                          {
                            value: 'custom',
                            label:
                              t('settings.embeddingProviderPresetCustom') ||
                              'Other / OpenAI-compatible',
                          },
                        ]}
                      />
                    </div>
                  </div>

                  <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                    <div className="mb-2">
                      <h3 className="font-medium text-gray-700">
                        <span className="text-red-500 px-1">*</span>
                        {t('settings.llmProviderApiKey')}
                      </h3>
                    </div>
                    <div className="flex items-center gap-3">
                      <input
                        autoComplete="new-password"
                        type="password"
                        value={tempSmartRoutingConfig.llmProviderApiKey}
                        onChange={(e) =>
                          handleSmartRoutingConfigChange('llmProviderApiKey', e.target.value)
                        }
                        placeholder={t('settings.llmProviderApiKeyPlaceholder')}
                        className="flex-1 mt-1 block w-full py-2 px-3 border rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm border-gray-300"
                        disabled={loading}
                      />
                    </div>
                    {renderEnvOverrideWarning('llmProviderApiKey')}
                  </div>

                  <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                    <div className="mb-2">
                      <h3 className="font-medium text-gray-700">
                        <span className="text-red-500 px-1">*</span>
                        {t('settings.llmProviderBaseUrl')}
                      </h3>
                    </div>
                    <div className="flex items-center gap-3">
                      <input
                        autoComplete="off"
                        type="text"
                        value={tempSmartRoutingConfig.llmProviderBaseUrl}
                        onChange={(e) =>
                          handleSmartRoutingConfigChange('llmProviderBaseUrl', e.target.value)
                        }
                        placeholder={t('settings.llmProviderBaseUrlPlaceholder')}
                        className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                        disabled={loading}
                        required
                      />
                    </div>
                    {renderEnvOverrideWarning('llmProviderBaseUrl')}
                  </div>

                  <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                    <div className="mb-2">
                      <h3 className="font-medium text-gray-700">
                        <span className="text-red-500 px-1">*</span>
                        {t('settings.embeddingModel')}
                      </h3>
                    </div>
                    <div className="flex items-center gap-3">
                      <input
                        autoComplete="off"
                        type="text"
                        value={tempSmartRoutingConfig.embeddingModel}
                        onChange={(e) =>
                          handleSmartRoutingConfigChange('embeddingModel', e.target.value)
                        }
                        placeholder={t('settings.embeddingModelPlaceholder')}
                        className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                        disabled={loading}
                        required
                      />
                    </div>
                    {renderEnvOverrideWarning('embeddingModel')}
                  </div>
                </>
              ) : (
                <>
                  <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                    <div className="mb-2">
                      <h3 className="font-medium text-gray-700">
                        <span className="text-red-500 px-1">*</span>
                        {t('settings.azureOpenaiEndpoint') || 'Azure OpenAI Endpoint'}
                      </h3>
                    </div>
                    <div className="flex items-center gap-3">
                      <input
                        autoComplete="off"
                        type="text"
                        value={tempSmartRoutingConfig.azureOpenaiEndpoint}
                        onChange={(e) =>
                          handleSmartRoutingConfigChange('azureOpenaiEndpoint', e.target.value)
                        }
                        placeholder={
                          t('settings.azureOpenaiEndpointPlaceholder') ||
                          'https://YOUR_RESOURCE_NAME.openai.azure.com'
                        }
                        className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                        disabled={loading}
                      />
                    </div>
                    {renderEnvOverrideWarning('azureOpenaiEndpoint')}
                  </div>

                  <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                    <div className="mb-2">
                      <h3 className="font-medium text-gray-700">
                        <span className="text-red-500 px-1">*</span>
                        {t('settings.azureOpenaiApiKey') || 'Azure OpenAI API Key'}
                      </h3>
                    </div>
                    <div className="flex items-center gap-3">
                      <input
                        autoComplete="new-password"
                        type="password"
                        value={tempSmartRoutingConfig.azureOpenaiApiKey}
                        onChange={(e) =>
                          handleSmartRoutingConfigChange('azureOpenaiApiKey', e.target.value)
                        }
                        placeholder={t('settings.azureOpenaiApiKeyPlaceholder') || '***'}
                        className="flex-1 mt-1 block w-full py-2 px-3 border rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm border-gray-300"
                        disabled={loading}
                      />
                    </div>
                    {renderEnvOverrideWarning('azureOpenaiApiKey')}
                  </div>

                  <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                    <div className="mb-2">
                      <h3 className="font-medium text-gray-700">
                        <span className="text-red-500 px-1">*</span>
                        {t('settings.azureOpenaiApiVersion') || 'Azure OpenAI API Version'}
                      </h3>
                    </div>
                    <div className="flex items-center gap-3">
                      <input
                        autoComplete="off"
                        type="text"
                        value={tempSmartRoutingConfig.azureOpenaiApiVersion}
                        onChange={(e) =>
                          handleSmartRoutingConfigChange('azureOpenaiApiVersion', e.target.value)
                        }
                        placeholder={
                          t('settings.azureOpenaiApiVersionPlaceholder') || '2024-02-15-preview'
                        }
                        className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                        disabled={loading}
                      />
                    </div>
                  </div>

                  <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                    <div className="mb-2">
                      <h3 className="font-medium text-gray-700">
                        <span className="text-red-500 px-1">*</span>
                        {t('settings.azureOpenaiEmbeddingDeployment') ||
                          'Azure Embedding Deployment'}
                      </h3>
                    </div>
                    <div className="flex items-center gap-3">
                      <input
                        autoComplete="off"
                        type="text"
                        value={tempSmartRoutingConfig.azureOpenaiEmbeddingDeployment}
                        onChange={(e) =>
                          handleSmartRoutingConfigChange(
                            'azureOpenaiEmbeddingDeployment',
                            e.target.value,
                          )
                        }
                        placeholder={
                          t('settings.azureOpenaiEmbeddingDeploymentPlaceholder') ||
                          'your-embedding-deployment-name'
                        }
                        className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                        disabled={loading}
                      />
                    </div>
                  </div>

                  <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                    <div className="mb-2">
                      <h3 className="font-medium text-gray-700">
                        <span className="text-red-500 px-1">*</span>
                        {t('settings.azureOpenaiEmbeddingModel') || 'Azure Embedding Model Name'}
                      </h3>
                      <p className="text-xs text-gray-500 mt-1">
                        {t('settings.azureOpenaiEmbeddingModelDescription') ||
                          'The actual OpenAI model name deployed in Azure (e.g. text-embedding-3-small). Used for accurate token counting.'}
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <input
                        autoComplete="off"
                        type="text"
                        value={tempSmartRoutingConfig.azureOpenaiEmbeddingModel}
                        onChange={(e) =>
                          handleSmartRoutingConfigChange(
                            'azureOpenaiEmbeddingModel',
                            e.target.value,
                          )
                        }
                        placeholder={
                          t('settings.azureOpenaiEmbeddingModelPlaceholder') ||
                          'text-embedding-3-small'
                        }
                        className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                        disabled={loading}
                        required
                      />
                    </div>
                  </div>
                </>
              )}
                </>
              )}

              {!isTauri() && (
              <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                <div className="mb-2">
                  <h3 className="font-medium text-gray-700">
                    {t('settings.embeddingDimensions') || 'Embedding Dimensions'}
                  </h3>
                  <p className="text-xs text-gray-500 mt-1">
                    {t('settings.embeddingDimensionsDescription') ||
                      "Optional output size for providers that support it. Leave empty to use the model's default."}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <input
                    autoComplete="off"
                    type="number"
                    min="1"
                    step="1"
                    value={tempSmartRoutingConfig.embeddingDimensions}
                    onChange={(e) =>
                      handleSmartRoutingConfigChange('embeddingDimensions', e.target.value)
                    }
                    placeholder={
                      t('settings.embeddingDimensionsPlaceholder') || 'Empty = model default'
                    }
                    className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                    disabled={loading}
                  />
                </div>
                <div className="flex items-center justify-between mt-3">
                  <div>
                    <h4 className="font-medium text-gray-700">
                      {t('settings.embeddingDimensionsApiPassthrough') ||
                        'Forward dimensions to API (MRL passthrough)'}
                    </h4>
                    <p className="text-xs text-gray-500 mt-1">
                      {t('settings.embeddingDimensionsApiPassthroughDescription') ||
                        "Only models known to support Matryoshka (MRL) receive the dimensions parameter. Enable this to force it for other MRL-capable models. Non-MRL models (Qwen3-Embedding, BGE, vLLM/sglang) reject the parameter outright, so leave this off for them."}
                    </p>
                  </div>
                  <Switch
                    disabled={loading || !smartRoutingConfig.enabled}
                    checked={tempSmartRoutingConfig.embeddingDimensionsApiPassthrough}
                    onCheckedChange={(checked) =>
                      handleSmartRoutingConfigChange('embeddingDimensionsApiPassthrough', checked)
                    }
                  />
                </div>
              </div>
              )}

              {!isTauri() && (
              <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                <div className="mb-2">
                  <h3 className="font-medium text-gray-700">
                    {t('settings.basePacingDelayMs')}
                  </h3>
                  <p className="text-xs text-gray-500 mt-1">
                    {t('settings.basePacingDelayMsDescription')}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <input
                    autoComplete="off"
                    type="number"
                    min="0"
                    step="1000"
                    value={tempSmartRoutingConfig.basePacingDelayMs}
                    onChange={(e) =>
                      handleSmartRoutingConfigChange('basePacingDelayMs', e.target.value)
                    }
                    placeholder={
                      t('settings.basePacingDelayMsPlaceholder') || 'Empty = default 0 ms'
                    }
                    className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                    disabled={loading}
                  />
                </div>
                <p className="text-xs text-gray-500 mt-2">
                  {(() => {
                    const trimmedValue = tempSmartRoutingConfig.basePacingDelayMs.trim();
                    if (!trimmedValue) {
                      return t('settings.basePacingDelayMsAuto', { value: 0 });
                    }
                    if (trimmedValue === '0') {
                      return t('settings.basePacingDelayMsZero');
                    }
                    return t('settings.basePacingDelayMsOverride');
                  })()}
                </p>


              </div>
              )}

              {!isTauri() && (
              <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                <div className="mb-2">
                  <h3 className="font-medium text-gray-700">
                    {t('settings.embeddingEncodingFormat')}
                  </h3>
                  <p className="text-xs text-gray-500 mt-1">
                    {t('settings.embeddingEncodingFormatDescription')}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <Select
                    className="w-full"
                    value={tempSmartRoutingConfig.embeddingEncodingFormat}
                    onChange={(nextValue) =>
                      handleSmartRoutingConfigChange(
                        'embeddingEncodingFormat',
                        nextValue as 'auto' | 'base64' | 'float',
                      )
                    }
                    disabled={loading}
                    options={[
                      {
                        value: 'auto',
                        label: t('settings.embeddingEncodingFormatAuto') || 'Auto',
                      },
                      { value: 'base64', label: 'Base64' },
                      { value: 'float', label: 'Float' },
                    ]}
                  />
                </div>
              </div>
              )}

              {!isTauri() && (
              <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                <div className="mb-2">
                  <h3 className="font-medium text-gray-700">
                    {t('settings.embeddingMaxTokens')}
                  </h3>
                  <p className="text-xs text-gray-500 mt-1">
                    {t('settings.embeddingMaxTokensDescription')}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <input
                    autoComplete="off"
                    type="number"
                    min="1"
                    value={tempSmartRoutingConfig.embeddingMaxTokens}
                    onChange={(e) =>
                      handleSmartRoutingConfigChange('embeddingMaxTokens', e.target.value)
                    }
                    placeholder={
                      t('settings.embeddingMaxTokensPlaceholder') || 'Empty = auto by model'
                    }
                    className="flex-1 mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                    disabled={loading}
                  />
                </div>
                <p className="text-xs text-gray-500 mt-2">
                  {(() => {
                    const embeddingModelName =
                      (tempSmartRoutingConfig.embeddingProvider === 'azure_openai'
                        ? tempSmartRoutingConfig.azureOpenaiEmbeddingModel ||
                          smartRoutingConfig.azureOpenaiEmbeddingModel
                        : tempSmartRoutingConfig.embeddingModel ||
                          smartRoutingConfig.embeddingModel) ||
                      'text-embedding-3-small';

                    return tempSmartRoutingConfig.embeddingMaxTokens.trim()
                      ? t('settings.embeddingMaxTokensOverride')
                      : t('settings.embeddingMaxTokensAuto', {
                          limit: getDefaultTokenLimitForUI(embeddingModelName),
                          model: embeddingModelName,
                        });
                  })()}
                </p>
              </div>
              )}

              {/* Embedding task prefixes: desktop local model handles this internally — web/external-provider only */}
              {!isTauri() && (
              <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                <div className="mb-2">
                  <h3 className="font-medium text-gray-700">{t('settings.embeddingPrefixes')}</h3>
                  <p className="text-xs text-gray-500 mt-1">
                    {t('settings.embeddingPrefixesDescription')}
                  </p>
                </div>
                <label htmlFor="embeddingQueryPrefix" className="block text-xs text-gray-600 mt-2">
                  {t('settings.embeddingQueryPrefix')}
                </label>
                <input
                  autoComplete="off"
                  id="embeddingQueryPrefix"
                  type="text"
                  value={tempSmartRoutingConfig.embeddingQueryPrefix}
                  onChange={(e) =>
                    handleSmartRoutingConfigChange('embeddingQueryPrefix', e.target.value)
                  }
                  placeholder="task: search result | query: "
                  className="mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input font-mono"
                  disabled={loading}
                />
                {renderEnvOverrideWarning('embeddingQueryPrefix')}
                <label
                  htmlFor="embeddingDocumentPrefix"
                  className="block text-xs text-gray-600 mt-3"
                >
                  {t('settings.embeddingDocumentPrefix')}
                </label>
                <input
                  autoComplete="off"
                  id="embeddingDocumentPrefix"
                  type="text"
                  value={tempSmartRoutingConfig.embeddingDocumentPrefix}
                  onChange={(e) =>
                    handleSmartRoutingConfigChange('embeddingDocumentPrefix', e.target.value)
                  }
                  placeholder="title: none | text: "
                  className="mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input font-mono"
                  disabled={loading}
                />
                {renderEnvOverrideWarning('embeddingDocumentPrefix')}
              </div>
              )}

              {/* Search-results settings: origin backend search_tools tuning; desktop
                  smart_routing uses its own hybrid retrieval sliders, keys not consumed */}
              {!isTauri() && (
                <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                  <div className="mb-2">
                    <h3 className="font-medium text-gray-700">{t('settings.searchResults')}</h3>
                    <p className="text-xs text-gray-500 mt-1">
                      {t('settings.searchResultsDescription')}
                    </p>
                  </div>
                  <label htmlFor="similarityThreshold" className="block text-xs text-gray-600 mt-2">
                    {t('settings.similarityThreshold')}
                  </label>
                  <input
                    autoComplete="off"
                    id="similarityThreshold"
                    type="number"
                    min="0"
                    max="1"
                    step="0.05"
                    value={tempSmartRoutingConfig.similarityThreshold}
                    onChange={(e) =>
                      handleSmartRoutingConfigChange('similarityThreshold', e.target.value)
                    }
                    placeholder={t('settings.similarityThresholdPlaceholder')}
                    className="mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                    disabled={loading}
                  />
                  {renderEnvOverrideWarning('similarityThreshold')}
                  <label htmlFor="fullSchemaTopN" className="block text-xs text-gray-600 mt-3">
                    {t('settings.fullSchemaTopN')}
                  </label>
                  <input
                    autoComplete="off"
                    id="fullSchemaTopN"
                    type="number"
                    min="0"
                    step="1"
                    value={tempSmartRoutingConfig.fullSchemaTopN}
                    onChange={(e) =>
                      handleSmartRoutingConfigChange('fullSchemaTopN', e.target.value)
                    }
                    placeholder={t('settings.fullSchemaTopNPlaceholder')}
                    className="mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                    disabled={loading}
                  />
                  {renderEnvOverrideWarning('fullSchemaTopN')}
                </div>
              )}

              {/* Origin #1286: configurable optional tool fields in $smart
                  search/describe results. Consumed by the desktop smart_routing
                  backend too, so this is NOT web-only. */}
              <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md mt-3">
                <p className="block text-xs text-gray-600">
                  {t('settings.toolDefinitionFields')}
                </p>
                {/* Core four: always carried by every result, not editable. */}
                <p className="block text-xs text-gray-500 mt-2">
                  {t('settings.toolFieldCoreTitle')}
                </p>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                  {['name', 'description', 'inputSchema', 'serverName'].map((field) => (
                    <label
                      key={field}
                      className="flex items-center gap-1 text-sm font-mono opacity-70 cursor-help"
                      onClick={(e) => {
                        e.preventDefault();
                        // Click pins/unpins the tip. Hover may have already
                        // opened it — clicking then PINS (not toggles off).
                        if (tipField === field && tipPinnedRef.current) {
                          tipPinnedRef.current = false;
                          setTipField(null);
                        } else {
                          tipPinnedRef.current = true;
                          setTipField(field);
                        }
                      }}
                      onMouseEnter={() => setTipField(field)}
                      onMouseLeave={() => {
                        if (!tipPinnedRef.current) {
                          setTipField((v) => (v === field ? null : v));
                        }
                      }}
                    >
                      <input
                        type="checkbox"
                        className="hub-checkbox sm"
                        checked
                        disabled
                        tabIndex={-1}
                      />
                      {field}
                    </label>
                  ))}
                </div>
                <p className="block text-xs text-gray-500 mt-2">
                  {t('settings.toolFieldOptionalTitle')}
                </p>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                  {TOOL_DEFINITION_FIELDS.map((field) => {
                    const selected =
                      tempSmartRoutingConfig.toolDefinitionFields ??
                      DEFAULT_TOOL_DEFINITION_FIELDS;
                    return (
                      <label
                        key={field}
                        className="flex items-center gap-1 text-sm font-mono cursor-help"
                        onClick={(e) => {
                          e.preventDefault();
                          // Only the field NAME click pins/unpins the tip —
                          // clicking the checkbox keeps its native toggle
                          // semantics (label forwards to the input).
                          if ((e.target as HTMLElement).tagName !== 'INPUT') {
                            if (tipField === field && tipPinnedRef.current) {
                              tipPinnedRef.current = false;
                              setTipField(null);
                            } else {
                              tipPinnedRef.current = true;
                              setTipField(field);
                            }
                          }
                        }}
                        onMouseEnter={() => setTipField(field)}
                        onMouseLeave={() => {
                          if (!tipPinnedRef.current) {
                            setTipField((v) => (v === field ? null : v));
                          }
                        }}
                      >
                        <input
                          type="checkbox"
                          className="hub-checkbox sm"
                          checked={selected.includes(field)}
                          onChange={(e) =>
                            handleSmartRoutingConfigChange(
                              'toolDefinitionFields',
                              TOOL_DEFINITION_FIELDS.filter((name) =>
                                name === field ? e.target.checked : selected.includes(name),
                              ),
                            )
                          }
                          disabled={loading}
                        />
                        {field}
                      </label>
                    );
                  })}
                </div>
                {/* Inline tip popover: click or hover a field name to show its
                    description (native title tooltips are unreliable in
                    WKWebView). Clicking elsewhere / re-hovering clears it. */}
                {tipField && (
                  <p className="text-xs text-blue-600 dark:text-blue-300 mt-2 px-2 py-1.5 bg-blue-50 dark:bg-blue-900/20 rounded border border-blue-200 dark:border-blue-800">
                    <span className="font-mono font-medium">{tipField}</span>
                    {' — '}
                    {t(fieldTipKey(tipField))}
                  </p>
                )}
                <p className="text-xs text-gray-500 mt-1">
                  {t('settings.toolDefinitionFieldsDescription')}
                </p>
                {renderEnvOverrideWarning('toolDefinitionFields')}
              </div>

              {/* Desktop: tool description verbosity for the meta-tool catalog */}
              {isTauri() && (
                <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                  <div className="mb-2">
                    <h3 className="font-medium text-gray-700">
                      {t('settings.serverDescriptionMode')}
                    </h3>
                    <p className="text-xs text-gray-500 mt-1">
                      {t('settings.serverDescriptionModeDescription')}
                    </p>
                  </div>
                  <SimpleSelect
                    className="w-full"
                    ariaLabel={t('settings.serverDescriptionMode')}
                    value={tempSmartRoutingConfig.serverDescriptionMode}
                    onChange={(v) =>
                      handleSmartRoutingConfigChange('serverDescriptionMode', v as 'names' | 'full')
                    }
                    disabled={loading}
                    options={[
                      { value: 'names', label: t('settings.serverDescriptionModeNames') },
                      { value: 'full', label: t('settings.serverDescriptionModeFull') },
                    ]}
                  />
                </div>
              )}

              {/* Origin #1572 Code Mode (desktop rquickjs port): opt-in JS
                  sandbox on the $smart routes. Tauri-only: the desktop backend
                  owns the sandbox; the web face has no Node runtime. */}
              {isTauri() && (
                <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md mt-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="font-medium text-gray-700">{t('settings.codeMode')}</h3>
                      <p className="text-xs text-gray-500 mt-1">
                        {t('settings.codeModeDescription')}
                      </p>
                    </div>
                    <Switch
                      disabled={loading || !smartRoutingConfig.enabled}
                      checked={tempSmartRoutingConfig.codeModeEnabled}
                      onCheckedChange={(checked) =>
                        handleSmartRoutingConfigChange('codeModeEnabled', checked)
                      }
                    />
                  </div>
                  {tempSmartRoutingConfig.codeModeEnabled && (
                    <>
                      <div className="flex items-center justify-between gap-3 mt-3">
                        <p className="text-xs text-gray-600 min-w-0">
                          {t('settings.codeModeReadOnlyVariant')}
                        </p>
                        <Switch
                          disabled={loading}
                          checked={tempSmartRoutingConfig.codeModeReadOnlyVariant}
                          onCheckedChange={(checked) =>
                            handleSmartRoutingConfigChange('codeModeReadOnlyVariant', checked)
                          }
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-x-4 gap-y-3 mt-3">
                        <div>
                          <label htmlFor="codeModeTimeoutMs" className="block text-xs text-gray-600">
                            {t('settings.codeModeTimeoutMs')}
                          </label>
                          <input
                            autoComplete="off"
                            id="codeModeTimeoutMs"
                            type="number"
                            min="500"
                            max="120000"
                            value={tempSmartRoutingConfig.codeModeTimeoutMs}
                            onChange={(e) =>
                              handleSmartRoutingConfigChange('codeModeTimeoutMs', e.target.value)
                            }
                            className="mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                            disabled={loading}
                          />
                        </div>
                        <div>
                          <label htmlFor="codeModeCpuTimeoutMs" className="block text-xs text-gray-600">
                            {t('settings.codeModeCpuTimeoutMs')}
                          </label>
                          <input
                            autoComplete="off"
                            id="codeModeCpuTimeoutMs"
                            type="number"
                            min="100"
                            max="30000"
                            value={tempSmartRoutingConfig.codeModeCpuTimeoutMs}
                            onChange={(e) =>
                              handleSmartRoutingConfigChange('codeModeCpuTimeoutMs', e.target.value)
                            }
                            className="mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                            disabled={loading}
                          />
                        </div>
                        <div>
                          <label htmlFor="codeModeMemoryLimitMb" className="block text-xs text-gray-600">
                            {t('settings.codeModeMemoryLimitMb')}
                          </label>
                          <input
                            autoComplete="off"
                            id="codeModeMemoryLimitMb"
                            type="number"
                            min="4"
                            max="256"
                            value={tempSmartRoutingConfig.codeModeMemoryLimitMb}
                            onChange={(e) =>
                              handleSmartRoutingConfigChange('codeModeMemoryLimitMb', e.target.value)
                            }
                            className="mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                            disabled={loading}
                          />
                        </div>
                        <div>
                          <label htmlFor="codeModeMaxToolCalls" className="block text-xs text-gray-600">
                            {t('settings.codeModeMaxToolCalls')}
                          </label>
                          <input
                            autoComplete="off"
                            id="codeModeMaxToolCalls"
                            type="number"
                            min="1"
                            max="100"
                            value={tempSmartRoutingConfig.codeModeMaxToolCalls}
                            onChange={(e) =>
                              handleSmartRoutingConfigChange('codeModeMaxToolCalls', e.target.value)
                            }
                            className="mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                            disabled={loading}
                          />
                        </div>
                        <div>
                          <label htmlFor="codeModeMaxSearchCalls" className="block text-xs text-gray-600">
                            {t('settings.codeModeMaxSearchCalls')}
                          </label>
                          <input
                            autoComplete="off"
                            id="codeModeMaxSearchCalls"
                            type="number"
                            min="1"
                            max="100"
                            value={tempSmartRoutingConfig.codeModeMaxSearchCalls}
                            onChange={(e) =>
                              handleSmartRoutingConfigChange('codeModeMaxSearchCalls', e.target.value)
                            }
                            className="mt-1 block w-full py-2 px-3 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm form-input"
                            disabled={loading}
                          />
                        </div>
                      </div>
                      <p className="text-xs text-gray-500 mt-2">
                        {t('settings.codeModeLimitsHint')}
                      </p>
                    </>
                  )}
                </div>
              )}

              {/* Desktop: hybrid retrieval settings (RAG-style sliders + manual input, replaces origin's three-tier thresholds) */}
              {isTauri() && (
                <div className="p-3 bg-gray-50 dark:bg-[var(--hub-item)] rounded-md">
                  <div className="mb-3">
                    <h3 className="font-medium text-gray-700">{t('settings.srSearchSection')}</h3>
                  </div>
                  <div className="grid grid-cols-1 gap-y-4">
                    <SrSlider
                      label={t('settings.srVectorWeight')}
                      value={parseFloat(tempSmartRoutingConfig.vectorWeight) || 0}
                      min={0}
                      max={1}
                      step={0.01}
                      disabled={loading}
                      onChange={(v) => handleSrWeightChange('vectorWeight', v)}
                    />
                    <SrSlider
                      label={t('settings.srKeywordWeight')}
                      value={parseFloat(tempSmartRoutingConfig.keywordWeight) || 0}
                      min={0}
                      max={1}
                      step={0.01}
                      disabled={loading}
                      onChange={(v) => handleSrWeightChange('keywordWeight', v)}
                    />
                    <div
                      className="col-span-2 text-[12px] hub-mono"
                      style={{ color: 'var(--hub-ink-3)', marginTop: -8 }}
                    >
                      {t('pages.rag.weightSumHint', {
                        sum: (
                          (parseFloat(tempSmartRoutingConfig.vectorWeight) || 0) +
                          (parseFloat(tempSmartRoutingConfig.keywordWeight) || 0)
                        ).toFixed(2),
                      })}
                    </div>
                    <SrSlider
                      label={t('settings.srMaxResults')}
                      value={parseInt(tempSmartRoutingConfig.maxResults, 10) || 50}
                      min={1}
                      max={200}
                      step={1}
                      disabled={loading}
                      onChange={(v) => handleSmartRoutingConfigChange('maxResults', String(v))}
                    />
                    <SrSlider
                      label={t('settings.srScoreThreshold')}
                      value={parseFloat(tempSmartRoutingConfig.scoreThreshold) || 0}
                      min={0}
                      max={1}
                      step={0.01}
                      disabled={loading}
                      onChange={(v) => handleSmartRoutingConfigChange('scoreThreshold', String(v))}
                    />
                  </div>
                </div>
              )}

              <div
                className="flex items-center justify-between"
                style={{
                  padding: '12px 14px',
                  border: '1px solid var(--hub-line)',
                  borderRadius: 8,
                  background: 'var(--hub-item)',
                }}
              >
                <div>
                  <h3 className="font-medium" style={{ color: 'var(--hub-ink)', fontSize: 13 }}>
                    {t('settings.progressiveDisclosure')}
                  </h3>
                  <p style={{ fontSize: 12, color: 'var(--hub-ink-3)' }}>
                    {t('settings.progressiveDisclosureDescription')}
                  </p>
                </div>
                <Switch
                  disabled={loading || !smartRoutingConfig.enabled}
                  checked={tempSmartRoutingConfig.progressiveDisclosure}
                  onCheckedChange={(checked) =>
                    handleSmartRoutingConfigChange('progressiveDisclosure', checked)
                  }
                />
              </div>
              </div> {/* end space-y-3 fields wrapper */}

              <div className="flex justify-end pt-3">
                <button
                  onClick={handleSaveSmartRoutingConfig}
                  disabled={loading}
                  className="hub-btn primary"
                >
                  {t('common.save')}
                </button>
              </div>

              <div style={{ marginTop: 20 }}>
                {!isTauri() && (
                  <SmartRoutingIndexPanel enabled={smartRoutingConfig.enabled} />
                )}
              </div>
            </div>
          )}
        </div>
      </PermissionChecker>

      {/* 智能路由「重新载入」→ 统一复用模型切换弹框（reload 模式：不同文案，无模型切换） */}
      {srReloadOpen && (
        <ReindexDialog
          open
          mode="reload"
          scope="smart"
          targetModel=""
          smartEnabled={smartRoutingConfig.enabled}
          onClose={() => setSrReloadOpen(false)}
          onStart={handleSrReloadStart}
        />
      )}
    </PermissionGate>
  );
};

import { PermissionChecker } from '@/components/PermissionChecker';
import { PERMISSIONS } from '@/constants/permissions';
import { SectionTitle } from '@/components/settings/SearchHighlight';
const PermissionGate: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <PermissionChecker permissions={PERMISSIONS.SETTINGS_SMART_ROUTING}>{children}</PermissionChecker>
);

export default SmartRoutingSection;
