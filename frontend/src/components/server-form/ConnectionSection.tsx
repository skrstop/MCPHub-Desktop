import React from 'react';
import { useTranslation } from 'react-i18next';
import type { CredentialSlot, EnvVar, ServerFormData } from '@/types';
import TagInput from '../ui/TagInput';
import { SERVER_NAME_MAX_LENGTH, SERVER_NAME_PATTERN } from '../../utils/serverName';
import type { ServerType } from '../../utils/serverFormUi';
import { hasServerMetadata, countServerMetadataFields } from '../../utils/serverFormUi';
import { GraphQLConnectionFields } from './GraphQLConnectionFields';
import { RouteConnectionFields } from './RouteConnectionFields';
import {
  ArgumentListEditor,
  FieldLabel,
  FORM_CONTROL_CLASS,
  FORM_TEXTAREA_CLASS,
  KeyValueListEditor,
  SectionCard,
  ServerTypeSelector,
} from './FormPrimitives';


/// 槽位占位符提示条：显示当前服务器声明的 args/url 槽，点击插入占位符。
/// 统一了"有的槽要写占位符、有的不用"的记忆负担——args/url 槽在这里一键插入，
/// env/headers 槽不需要占位符（按名字自动注入），不显示。

/// 最近聚焦的输入框上下文（点击标签按钮会先 blur 输入框，所以不能在
/// click 时读 activeElement——改为在 focusout 时快照）。
/// target 标识输入框归属：'args:<i>' | 'url' | 'env:<i>:key' 等。
let lastFocusedInsert: {
  target: string; value: string; start: number; end: number;
} | null = null;

const w = window as unknown as { __slotInsertTracker?: boolean };
if (typeof document !== 'undefined' && !w.__slotInsertTracker) {
  w.__slotInsertTracker = true;
  document.addEventListener('focusout', (e) => {
    const el = e.target;
    if (!(el instanceof HTMLInputElement)) return;
    const target = el.dataset.insertTarget;
    if (!target) return;
    lastFocusedInsert = {
      target,
      value: el.value,
      start: el.selectionStart ?? el.value.length,
      end: el.selectionEnd ?? el.selectionStart ?? el.value.length,
    };
  }, true);
}

const takeFocusedInsertContext = (target: string) => {
  const ctx = lastFocusedInsert;
  if (!ctx || ctx.target !== target) return null;
  lastFocusedInsert = null;
  return ctx;
};

const SlotPlaceholderChips: React.FC<{
  slots: CredentialSlot[];
  kind: 'args' | 'url' | 'env' | 'headers';
  onInsert: (placeholder: string, slotName: string) => void;
}> = ({ slots, kind, onInsert }) => {
  const { t } = useTranslation();
  const relevant = slots.filter((sl) => sl.target === kind);
  if (relevant.length === 0) {
    // 该类型没有任何槽位声明时，给一行引导提示（否则用户不知道要先去
    // "访问与凭据"声明槽位，这里才会有提示）。
    const anySlot = slots.length > 0;
    return (
      <p className="text-[11px] text-[var(--hub-ink-3)] mt-1.5">
        {t(anySlot ? 'credentials.noSlotsForKind' : 'credentials.noSlotsAtAll')}
      </p>
    );
  }
  // args/url 槽：显示占位符（点击插入）；env/headers 槽：显示字段名（点击
  // 追加一条 key 为空值的行，值由用户在"我的凭据"绑定，此处无需手填）。
  const isPlaceholderKind = kind === 'args' || kind === 'url';
  return (
    <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
      <span className="text-[11px] text-[var(--hub-ink-3)]">
        {isPlaceholderKind
          ? t('credentials.placeholderHint')
          : t('credentials.slotKeyHint')}
      </span>
      {relevant.map((sl) => {
        const ph = {
          args: `{{args.${sl.name}}}`,
          url: `{{url.${sl.name}}}`,
          env: `{{envs.${sl.name}}}`,
          headers: `{{headers.${sl.name}}}`,
        }[kind];
        // 有中文备注时优先展示备注，字段名以小字附注
        const labelText = sl.label ? `${sl.label} (${sl.name})` : ph;
        return (
          <button
            key={sl.name}
            type="button"
            className="hub-tag text-[11px] cursor-pointer hover:border-[var(--hub-ink-3)]"
            title={isPlaceholderKind ? ph : `${sl.label || sl.name} — ${t('credentials.slotKeyHint')}`}
            onClick={() => onInsert(ph, sl.name)}
          >
            {labelText}
          </button>
        );
      })}
    </div>
  );
};

interface ConnectionSectionProps {
  formData: ServerFormData;
  setFormData: React.Dispatch<React.SetStateAction<ServerFormData>>;
  serverType: ServerType;
  onServerTypeChange: (type: ServerType) => void;
  canInstallStdio: boolean;
  isAdmin: boolean;
  isEdit: boolean;
  initialServerName?: string;
  enforceNamePattern: boolean;
  tagSuggestions: string[];
  envVars: EnvVar[];
  onAddEnvVar: () => void;
  onAddEnvVarWithKey: (key: string, value: string) => void;
  onEnvVarChange: (index: number, field: 'key' | 'value', value: string) => void;
  onRevealEnvVar?: (index: number) => void;
  onRemoveEnvVar: (index: number) => void;
  headerVars: EnvVar[];
  onAddHeaderVar: () => void;
  onAddHeaderVarWithKey: (key: string, value: string) => void;
  onHeaderVarChange: (index: number, field: 'key' | 'value', value: string) => void;
  onRevealHeaderVar?: (index: number) => void;
  onRemoveHeaderVar: (index: number) => void;
  onFieldMutated: () => void;
}

export const ConnectionSection: React.FC<ConnectionSectionProps> = ({
  formData,
  setFormData,
  serverType,
  onServerTypeChange,
  canInstallStdio,
  isAdmin,
  isEdit,
  initialServerName,
  enforceNamePattern,
  tagSuggestions,
  envVars,
  onAddEnvVar,
  onAddEnvVarWithKey,
  onEnvVarChange,
  onRevealEnvVar,
  onRemoveEnvVar,
  headerVars,
  onAddHeaderVar,
  onAddHeaderVarWithKey,
  onHeaderVarChange,
  onRevealHeaderVar,
  onRemoveHeaderVar,
  onFieldMutated,
}) => {
  const { t } = useTranslation();
  // #2034：可选元数据（description/tags/repositoryUrl/documentationUrl）折叠
  // —— 已有元数据（编辑场景）默认展开，新建默认收起，连接字段优先。
  const [metadataOpen, setMetadataOpen] = React.useState(() => hasServerMetadata(formData));
  const metadataCount = countServerMetadataFields(formData);

  return (
    <div className="space-y-4">
      <SectionCard title={t('server.sectionBasicInfo', 'Basic Info')}>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
          <div className="md:col-span-3">
            <FieldLabel htmlFor="server-name" required>
              {t('server.name')}
            </FieldLabel>
            <input
              type="text"
              name="name"
              id="server-name"
              value={formData.name}
              onChange={(e) => {
                onFieldMutated();
                setFormData((prev) => ({ ...prev, name: e.target.value }));
              }}
              className={`${FORM_CONTROL_CLASS} hub-mono`}
              placeholder="time-mcp"
              pattern={enforceNamePattern ? SERVER_NAME_PATTERN.source : undefined}
              maxLength={enforceNamePattern ? SERVER_NAME_MAX_LENGTH : undefined}
              title={t('server.nameInvalid')}
              required
              aria-required="true"
            />
          </div>
        </div>

        {/* #2034：可选元数据 disclosure —— 连接字段优先，元数据按需展开。 */}
        <div className="rounded-[8px]" style={{ border: '1px solid var(--hub-line)' }}>
          <button
            type="button"
            className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left"
            aria-expanded={metadataOpen}
            onClick={() => setMetadataOpen((open) => !open)}
          >
            <span className="text-[12px] font-medium text-[var(--hub-ink)]">
              {t('server.optionalMetadata')}
              {metadataCount > 0 && (
                <span className="ml-1.5 text-[var(--hub-ink-3)]">({metadataCount})</span>
              )}
            </span>
            <span
              className="text-[var(--hub-ink-3)] text-[11px] transition-transform"
              style={{ transform: metadataOpen ? 'rotate(180deg)' : 'none' }}
              aria-hidden="true"
            >
              ▼
            </span>
          </button>
          {metadataOpen && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 px-3 pb-3">
              <div className="md:col-span-3">
                <FieldLabel htmlFor="server-description">{t('server.description')}</FieldLabel>
                <input
                  type="text"
                  name="description"
                  id="server-description"
                  value={formData.description || ''}
                  onChange={(e) => {
                    onFieldMutated();
                    setFormData((prev) => ({ ...prev, description: e.target.value }));
                  }}
                  className={FORM_CONTROL_CLASS}
                  placeholder={t('server.descriptionPlaceholder')}
                />
              </div>

              <div className="md:col-span-3">
                <FieldLabel htmlFor="server-tags">{t('server.tags')}</FieldLabel>
                <TagInput
                  id="server-tags"
                  value={formData.tags ?? []}
                  onChange={(tags) => {
                    onFieldMutated();
                    setFormData((prev) => ({ ...prev, tags }));
                  }}
                  suggestions={tagSuggestions}
                  placeholder={t('server.tagsPlaceholder')}
                />
              </div>

              <div className="md:col-span-1">
                <FieldLabel htmlFor="server-repository-url">{t('server.repositoryUrl')}</FieldLabel>
                <input
                  type="url"
                  name="repositoryUrl"
                  id="server-repository-url"
                  value={formData.repositoryUrl || ''}
                  onChange={(e) => {
                    onFieldMutated();
                    setFormData((prev) => ({ ...prev, repositoryUrl: e.target.value }));
                  }}
                  className={FORM_CONTROL_CLASS}
                  placeholder={t('server.repositoryUrlPlaceholder')}
                />
              </div>

              <div className="md:col-span-1">
                <FieldLabel htmlFor="server-documentation-url">
                  {t('server.documentationUrl')}
                </FieldLabel>
                <input
                  type="url"
                  name="documentationUrl"
                  id="server-documentation-url"
                  value={formData.documentationUrl || ''}
                  onChange={(e) => {
                    onFieldMutated();
                    setFormData((prev) => ({ ...prev, documentationUrl: e.target.value }));
                  }}
                  className={FORM_CONTROL_CLASS}
                  placeholder={t('server.documentationUrlPlaceholder')}
                />
              </div>
            </div>
          )}
        </div>
      </SectionCard>

      <SectionCard title={t('server.sectionConnection', 'Connection')}>
        <div>
          <FieldLabel>{t('server.type')}</FieldLabel>
          <ServerTypeSelector
            value={serverType}
            onChange={(nextType) => {
              onFieldMutated();
              onServerTypeChange(nextType);
            }}
            canInstallStdio={canInstallStdio}
          />
          {!canInstallStdio && (
            <p
              id="local-execution-permission"
              className="text-xs text-amber-700 dark:text-amber-300 mt-2"
            >
              {t('server.localExecutionRequiresAdmin')}
            </p>
          )}
        </div>

        <div className="pt-3 border-t border-[var(--hub-line-2)] space-y-4">
          {serverType === 'route' ? (
            <RouteConnectionFields
              formData={formData}
              setFormData={setFormData}
              currentServerName={initialServerName}
              onFieldMutated={onFieldMutated}
            />
          ) : serverType === 'graphql' ? (
            <GraphQLConnectionFields
              formData={formData}
              setFormData={setFormData}
              canUseLocalFiles={isAdmin}
              headerVars={headerVars}
              onAddHeaderVar={onAddHeaderVar}
              onHeaderVarChange={onHeaderVarChange}
              onRevealHeaderVar={onRevealHeaderVar}
              onRemoveHeaderVar={onRemoveHeaderVar}
              onFieldMutated={onFieldMutated}
            />
          ) : serverType === 'openapi' ? (
            <>
              <div>
                <FieldLabel>{t('server.openapi.inputMode')}</FieldLabel>
                <div
                  role="radiogroup"
                  aria-label={t('server.openapi.inputMode')}
                  className="inline-flex p-0.5 rounded-lg"
                  style={{
                    border: '1px solid var(--hub-line)',
                    background: 'var(--hub-bg-2)',
                  }}
                >
                  {(
                    [
                      ['url', 'input-mode-url', t('server.openapi.inputModeUrl')],
                      ['schema', 'input-mode-schema', t('server.openapi.inputModeSchema')],
                    ] as const
                  ).map(([modeValue, inputId, label]) => {
                    const active = (formData.openapi?.inputMode || 'url') === modeValue;
                    return (
                      <label
                        key={modeValue}
                        htmlFor={inputId}
                        className="px-3 py-1 rounded-[6px] text-xs font-medium cursor-pointer transition-colors"
                        style={{
                          background: active ? 'var(--hub-surface)' : 'transparent',
                          color: active ? 'var(--hub-ink)' : 'var(--hub-ink-3)',
                          border: active
                            ? '1px solid var(--hub-line)'
                            : '1px solid transparent',
                        }}
                      >
                        <input
                          type="radio"
                          id={inputId}
                          name="inputMode"
                          value={modeValue}
                          checked={active}
                          onChange={() => {
                            onFieldMutated();
                            setFormData((prev) => ({
                              ...prev,
                              openapi: { ...prev.openapi!, inputMode: modeValue },
                            }));
                          }}
                          className="sr-only"
                        />
                        {label}
                      </label>
                    );
                  })}
                </div>
              </div>

              {(formData.openapi?.inputMode || 'url') === 'url' ? (
                <div>
                  <FieldLabel htmlFor="openapi-url" required>
                    {t('server.openapi.specUrl')}
                  </FieldLabel>
                  <input
                    type="url"
                    name="openapi-url"
                    id="openapi-url"
                    value={formData.openapi?.url || ''}
                    onChange={(e) => {
                      onFieldMutated();
                      setFormData((prev) => ({
                        ...prev,
                        openapi: { ...prev.openapi!, url: e.target.value },
                      }));
                    }}
                    className={`${FORM_CONTROL_CLASS} hub-mono`}
                    placeholder="https://api.example.com/openapi.json"
                    required
                    aria-required="true"
                  />
                </div>
              ) : (
                <div>
                  <FieldLabel htmlFor="openapi-schema" required>
                    {t('server.openapi.schema')}
                  </FieldLabel>
                  <textarea
                    name="openapi-schema"
                    id="openapi-schema"
                    rows={9}
                    value={formData.openapi?.schema || ''}
                    onChange={(e) => {
                      onFieldMutated();
                      setFormData((prev) => ({
                        ...prev,
                        openapi: { ...prev.openapi!, schema: e.target.value },
                      }));
                    }}
                    className={`${FORM_TEXTAREA_CLASS} hub-mono text-xs`}
                    placeholder={`{\n  "openapi": "3.1.0",\n  "info": { "title": "API", "version": "1.0.0" },\n  "servers": [{ "url": "https://api.example.com" }],\n  "paths": {}\n}`}
                    required
                    aria-required="true"
                  />
                  <p className="text-xs text-[var(--hub-ink-3)] mt-1">
                    {t('server.openapi.schemaHelp')}
                  </p>
                </div>
              )}

              <KeyValueListEditor
                label={t('server.headers')}
                addLabel={t('server.addHeader', 'Add header')}
                savedValuePlaceholder={t('server.valueSaved')}
                items={headerVars}
                insertTargetPrefix="headers"
                onAdd={() => {
                  onFieldMutated();
                  onAddHeaderVar();
                }}
                onChange={(index, field, value) => {
                  onFieldMutated();
                  onHeaderVarChange(index, field, value);
                }}
                onReveal={(index) => onRevealHeaderVar?.(index)}
                onRemove={(index) => {
                  onFieldMutated();
                  onRemoveHeaderVar(index);
                }}
                keyPlaceholder="Authorization"
                valuePlaceholder="Bearer token..."
                getRemoveAriaLabel={(index) =>
                  t('server.removeHeader', { index, defaultValue: `Remove header ${index}` })
                }
              />
            </>
          ) : serverType === 'sse' || serverType === 'streamable-http' ? (
            <>
              <div>
                <FieldLabel htmlFor="server-url" required>
                  {t('server.url')}
                </FieldLabel>
                <input
                  type="url"
                  name="url"
                  id="server-url"
                  data-insert-target="url"
                  value={formData.url}
                  onChange={(e) => {
                    onFieldMutated();
                    setFormData((prev) => ({ ...prev, url: e.target.value }));
                  }}
                  className={`${FORM_CONTROL_CLASS} hub-mono`}
                  placeholder={
                    serverType === 'streamable-http'
                      ? 'http://localhost:3000/mcp'
                      : 'http://localhost:3000/sse'
                  }
                  required
                  aria-required="true"
                />
                <SlotPlaceholderChips
                  slots={formData.credentialTemplate || []}
                  kind="url"
                  onInsert={(ph) => {
                    onFieldMutated();
                    const ctx = takeFocusedInsertContext('url');
                    if (ctx && ctx.value === formData.url) {
                      setFormData((prev) => ({
                        ...prev,
                        url: ctx.value.slice(0, ctx.start) + ph + ctx.value.slice(ctx.end),
                      }));
                      return;
                    }
                    setFormData((prev) => ({ ...prev, url: (prev.url || '') + ph }));
                  }}
                />
              </div>

              <KeyValueListEditor
                label={t('server.headers')}
                addLabel={t('server.addHeader', 'Add header')}
                savedValuePlaceholder={t('server.valueSaved')}
                items={headerVars}
                insertTargetPrefix="headers"
                onAdd={() => {
                  onFieldMutated();
                  onAddHeaderVar();
                }}
                onChange={(index, field, value) => {
                  onFieldMutated();
                  onHeaderVarChange(index, field, value);
                }}
                onReveal={(index) => onRevealHeaderVar?.(index)}
                onRemove={(index) => {
                  onFieldMutated();
                  onRemoveHeaderVar(index);
                }}
                keyPlaceholder="Authorization"
                valuePlaceholder="Bearer token..."
                getRemoveAriaLabel={(index) =>
                  t('server.removeHeader', { index, defaultValue: `Remove header ${index}` })
                }
              />
              <SlotPlaceholderChips
                slots={formData.credentialTemplate || []}
                kind="headers"
                onInsert={(ph, slotName) => {
                  onFieldMutated();
                  for (let i = 0; i < headerVars.length; i++) {
                    for (const field of ['key', 'value'] as const) {
                      const ctx = takeFocusedInsertContext(`headers:${i}:${field}`);
                      if (ctx) {
                        const inserted = ctx.value.slice(0, ctx.start) + ph + ctx.value.slice(ctx.end);
                        onHeaderVarChange(i, field, inserted);
                        return;
                      }
                    }
                  }
                  onAddHeaderVarWithKey('', ph);
                }}
              />

              <KeyValueListEditor
                label={t('server.envVars')}
                addLabel={t('server.addEnvVar', 'Add variable')}
                savedValuePlaceholder={t('server.valueSaved')}
                items={envVars}
                insertTargetPrefix="env"
                onAdd={() => {
                  onFieldMutated();
                  onAddEnvVar();
                }}
                onChange={(index, field, value) => {
                  onFieldMutated();
                  onEnvVarChange(index, field, value);
                }}
                onReveal={(index) => onRevealEnvVar?.(index)}
                onRemove={(index) => {
                  onFieldMutated();
                  onRemoveEnvVar(index);
                }}
                keyPlaceholder={t('server.key')}
                valuePlaceholder={t('server.value')}
                getRemoveAriaLabel={(index) =>
                  t('server.removeEnvVar', { index, defaultValue: `Remove variable ${index}` })
                }
                separator="="
              />
              <SlotPlaceholderChips
                slots={formData.credentialTemplate || []}
                kind="env"
                onInsert={(ph, slotName) => {
                  onFieldMutated();
                  // focusout 快照精确记录了 env:<i>:key|value，不再靠值猜字段
                  for (let i = 0; i < envVars.length; i++) {
                    for (const field of ['key', 'value'] as const) {
                      const ctx = takeFocusedInsertContext(`env:${i}:${field}`);
                      if (ctx) {
                        const inserted = ctx.value.slice(0, ctx.start) + ph + ctx.value.slice(ctx.end);
                        onEnvVarChange(i, field, inserted);
                        return;
                      }
                    }
                  }
                  // 无光标：新增行，name 留空由用户填写，value=占位符
                  onAddEnvVarWithKey('', ph);
                }}
              />
            </>
          ) : (
            <>
              <div>
                <FieldLabel htmlFor="server-command" required>
                  {t('server.command')}
                </FieldLabel>
                <input
                  type="text"
                  name="command"
                  id="server-command"
                  value={formData.command}
                  onChange={(e) => {
                    onFieldMutated();
                    setFormData((prev) => ({ ...prev, command: e.target.value }));
                  }}
                  className={`${FORM_CONTROL_CLASS} hub-mono`}
                  placeholder="npx"
                  required
                  aria-required="true"
                />
              </div>

              <ArgumentListEditor
                label={t('server.arguments')}
                hint={t('server.argumentsHint')}
                addLabel={t('server.addArgument')}
                args={formData.args || []}
                insertTargetPrefix="args"
                onAdd={() => {
                  onFieldMutated();
                  setFormData((prev) => ({ ...prev, args: [...(prev.args || []), ''] }));
                }}
                onChange={(index, value) => {
                  onFieldMutated();
                  setFormData((prev) => ({
                    ...prev,
                    args: prev.args?.map((item, i) => (i === index ? value : item)),
                  }));
                }}
                onRemove={(index) => {
                  onFieldMutated();
                  setFormData((prev) => ({
                    ...prev,
                    args: prev.args?.filter((_, i) => i !== index),
                  }));
                }}
                getItemAriaLabel={(index) => t('server.argumentLabel', { index })}
                getRemoveAriaLabel={(index) => t('server.removeArgument', { index })}
              />
              <SlotPlaceholderChips
                slots={formData.credentialTemplate || []}
                kind="args"
                onInsert={(ph) => {
                  onFieldMutated();
                  for (let i = 0; i < (formData.args || []).length; i++) {
                    const ctx = takeFocusedInsertContext(`args:${i}`);
                    if (ctx) {
                      const inserted = ctx.value.slice(0, ctx.start) + ph + ctx.value.slice(ctx.end);
                      const next = [...(formData.args || [])];
                      next[i] = inserted;
                      setFormData((prev) => ({ ...prev, args: next }));
                      return;
                    }
                  }
                  setFormData((prev) => ({
                    ...prev,
                    args: [...(prev.args || []), ph],
                  }));
                }}
              />

              <KeyValueListEditor
                label={t('server.envVars')}
                addLabel={t('server.addEnvVar', 'Add variable')}
                savedValuePlaceholder={t('server.valueSaved')}
                items={envVars}
                insertTargetPrefix="env"
                onAdd={() => {
                  onFieldMutated();
                  onAddEnvVar();
                }}
                onChange={(index, field, value) => {
                  onFieldMutated();
                  onEnvVarChange(index, field, value);
                }}
                onReveal={(index) => onRevealEnvVar?.(index)}
                onRemove={(index) => {
                  onFieldMutated();
                  onRemoveEnvVar(index);
                }}
                keyPlaceholder={t('server.key')}
                valuePlaceholder={t('server.value')}
                getRemoveAriaLabel={(index) =>
                  t('server.removeEnvVar', { index, defaultValue: `Remove variable ${index}` })
                }
                separator="="
              />
              <SlotPlaceholderChips
                slots={formData.credentialTemplate || []}
                kind="env"
                onInsert={(ph, slotName) => {
                  onFieldMutated();
                  // focusout 快照精确记录了 env:<i>:key|value，不再靠值猜字段
                  for (let i = 0; i < envVars.length; i++) {
                    for (const field of ['key', 'value'] as const) {
                      const ctx = takeFocusedInsertContext(`env:${i}:${field}`);
                      if (ctx) {
                        const inserted = ctx.value.slice(0, ctx.start) + ph + ctx.value.slice(ctx.end);
                        onEnvVarChange(i, field, inserted);
                        return;
                      }
                    }
                  }
                  // 无光标：新增行，name 留空由用户填写，value=占位符
                  onAddEnvVarWithKey('', ph);
                }}
              />
            </>
          )}
        </div>
      </SectionCard>
    </div>
  );
};
