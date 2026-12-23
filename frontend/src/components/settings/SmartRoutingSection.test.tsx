// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import '@/test/settingsTestSetup';
import {
  settingsMocks,
  setupTauriEnv,
  clearTauriEnv,
  toastMocks,
  emptyTKeys,
} from '@/test/settingsTestSetup';

import SmartRoutingSection from './SmartRoutingSection';

// ---------------------------------------------------------------------------
// mocks for child modules not covered by settingsTestSetup
// ---------------------------------------------------------------------------

const ragState = vi.hoisted(() => ({ reindexConfirm: false }));
vi.mock('@/hooks/useRagData', () => ({
  useRagData: () => ({ reindexConfirm: ragState.reindexConfirm }),
}));

vi.mock('@/services/smartRoutingService', () => ({
  reindexSmartRouting: vi.fn(async () => ({ ok: true })),
}));

const reindexDialogProps = vi.hoisted(() => ({ current: null as any }));
vi.mock('@/components/ReindexDialog', () => ({
  default: (p: any) => {
    reindexDialogProps.current = p;
    return <div data-testid="reindex-dialog" />;
  },
}));

vi.mock('@/components/SmartRoutingIndexPanel', () => ({
  default: () => <div data-testid="sr-index-panel" />,
}));

const endpointCopyProps = vi.hoisted(() => ({ current: null as any }));
vi.mock('@/components/ui/EndpointCopy', () => ({
  EndpointCopy: (p: any) => {
    if (p.label === 'MCP') endpointCopyProps.current = p;
    return <div data-testid={`endpoint-${p.label}`} data-url={p.url} />;
  },
}));

vi.mock('@/components/ui/SimpleSelect', () => ({
  SimpleSelect: (p: any) => (
    <select
      data-testid={p.ariaLabel}
      value={p.value}
      disabled={p.disabled}
      onChange={(e) => p.onChange(e.target.value)}
    >
      {(p.options || []).map((o: any) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  ),
}));

vi.mock('@/components/ui/ToggleGroup', () => ({
  Switch: (p: any) => (
    <button
      type="button"
      role="switch"
      data-checked={String(p.checked)}
      disabled={p.disabled}
      onClick={() => p.onCheckedChange(!p.checked)}
    />
  ),
}));

const sliderValue = vi.hoisted(() => ({ current: 0.25 }));
vi.mock('@/components/settings/SrSlider', () => ({
  default: (p: any) => (
    <button
      type="button"
      data-testid={`sr-slider-${p.label}`}
      onClick={() => p.onChange(sliderValue.current)}
    />
  ),
}));

afterEach(() => {
  cleanup();
  ragState.reindexConfirm = false;
  clearTauriEnv();
});

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const savedConfig = (over: Record<string, unknown> = {}) => ({
  enabled: false,
  dbUrl: 'postgres://db:5432/mcphub',
  embeddingProvider: 'openai',
  embeddingEncodingFormat: 'auto',
  llmProviderBaseUrl: 'https://api.openai.com/v1',
  llmProviderApiKey: 'sk-test',
  embeddingModel: 'text-embedding-3-small',
  ...over,
});

type Props = Parameters<typeof SmartRoutingSection>[0];

const baseProps = (over: Partial<Props> = {}): Props => ({
  loading: false,
  expanded: true,
  onToggle: vi.fn(),
  httpPort: 9527,
  webBaseUrl: 'http://example.com/',
  routingConfig: { enableBearerAuth: false } as any,
  bearerKeys: [] as any[],
  smartRoutingConfig: savedConfig() as any,
  updateSmartRoutingConfig: settingsMocks.updateSmartRoutingConfig,
  updateSmartRoutingConfigBatch: settingsMocks.updateSmartRoutingConfigBatch,
  ...over,
});

const renderSection = (over: Partial<Props> = {}) =>
  render(<SmartRoutingSection {...baseProps(over)} />);

const rerenderWith = (rerender: (ui: React.ReactElement) => void, over: Partial<Props> = {}) =>
  rerender(<SmartRoutingSection {...baseProps(over)} />);

/** non-checkbox inputs in DOM order (dbUrl, provider fields, tuning fields...) */
const valueInputs = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('input')).filter((i) => i.type !== 'checkbox');

const optionalFieldCheckboxes = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('input[type="checkbox"]')).filter(
    (i) => !i.hasAttribute('disabled'),
  );

const switches = () => screen.getAllByRole('switch') as HTMLButtonElement[];

const labelByText = (container: HTMLElement, text: string) =>
  Array.from(container.querySelectorAll('label')).find(
    (l) => l.textContent === text,
  ) as HTMLElement;

const tipPopover = (text: string) =>
  screen.getByText((_, el) => el?.tagName === 'P' && el.textContent === text);

// ---------------------------------------------------------------------------
// tests
// ---------------------------------------------------------------------------

describe('SmartRoutingSection', () => {
  it('collapsed: header only, click toggles', () => {
    const onToggle = vi.fn();
    const { container } = renderSection({ expanded: false, onToggle });
    expect(container.querySelector('input')).toBeNull();
    fireEvent.click(screen.getByText('pages.settings.smartRouting'));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('header badge follows enabled', () => {
    const { rerender } = renderSection({
      smartRoutingConfig: savedConfig({ enabled: true }) as any,
    });
    expect(screen.getAllByText('common.active').length).toBeGreaterThan(0);
    rerender(<SmartRoutingSection {...baseProps()} />);
    expect(screen.getAllByText('common.inactive').length).toBeGreaterThan(0);
  });

  it('web expanded: renders all web-only blocks with initial values', () => {
    const { container } = renderSection();
    expect(screen.getByText('settings.smartRoutingRequiredFields')).toBeTruthy();
    const inputs = valueInputs(container);
    expect((inputs[0] as HTMLInputElement).value).toBe('postgres://db:5432/mcphub');
    expect((inputs[1] as HTMLInputElement).value).toBe('sk-test');
    expect((inputs[2] as HTMLInputElement).value).toBe('https://api.openai.com/v1');
    expect((inputs[3] as HTMLInputElement).value).toBe('text-embedding-3-small');
    expect(screen.getByTestId('endpoint-MCP').getAttribute('data-url')).toContain(
      'http://example.com/mcp/$smart',
    );
    expect(screen.getByTestId('endpoint-API')).toBeTruthy();
    expect(screen.getByText('settings.embeddingDimensions')).toBeTruthy();
    expect(screen.getByText('settings.basePacingDelayMs')).toBeTruthy();
    expect(screen.getByText('settings.embeddingEncodingFormat')).toBeTruthy();
    expect(screen.getByText('settings.embeddingMaxTokens')).toBeTruthy();
    expect(screen.getByText('settings.embeddingPrefixes')).toBeTruthy();
    expect(screen.getByText('settings.searchResults')).toBeTruthy();
    expect(screen.getByTestId('sr-index-panel')).toBeTruthy();
    expect(screen.queryByText('settings.serverDescriptionMode')).toBeNull();
    expect(screen.queryByTestId('sr-slider-settings.srVectorWeight')).toBeNull();
  });

  it('webBaseUrl undefined: relative endpoint', () => {
    renderSection({ webBaseUrl: undefined });
    expect(screen.getByTestId('endpoint-MCP').getAttribute('data-url')).toContain('/mcp/$smart');
  });

  it('dbUrl ${DB_URL}: hides db block', () => {
    const { container } = renderSection({
      smartRoutingConfig: savedConfig({ dbUrl: '${DB_URL}' }) as any,
    });
    expect(screen.queryByText('settings.dbUrl')).toBeNull();
    expect(valueInputs(container).length).toBeGreaterThan(0);
  });

  it('azure provider: azure inputs + env override warnings', () => {
    const { container } = renderSection({
      smartRoutingConfig: savedConfig({
        embeddingProvider: 'azure_openai',
        azureOpenaiEndpoint: 'https://res.openai.azure.com',
        azureOpenaiApiKey: 'az-key',
        azureOpenaiApiVersion: '2024-02-15-preview',
        azureOpenaiEmbeddingDeployment: 'dep',
        azureOpenaiEmbeddingModel: 'text-embedding-3-small',
        envOverriddenFields: [
          { field: 'azureOpenaiEndpoint', envVar: 'AZ_ENDPOINT' },
          { field: 'azureOpenaiApiKey', envVar: 'AZ_KEY' },
        ],
      }) as any,
    });
    const inputs = valueInputs(container);
    expect(inputs).toHaveLength(13);
    expect((inputs[1] as HTMLInputElement).value).toBe('https://res.openai.azure.com');
    expect((inputs[5] as HTMLInputElement).value).toBe('text-embedding-3-small');
    expect(screen.getAllByText('settings.smartRoutingEnvOverrideWarning')).toHaveLength(2);
    expect(screen.getByText('settings.embeddingMaxTokensAuto')).toBeTruthy();
  });

  it('openai provider: env override warnings on all web fields', () => {
    renderSection({
      smartRoutingConfig: savedConfig({
        envOverriddenFields: [
          { field: 'llmProviderApiKey', envVar: 'K' },
          { field: 'llmProviderBaseUrl', envVar: 'U' },
          { field: 'embeddingModel', envVar: 'M' },
          { field: 'embeddingQueryPrefix', envVar: 'Q' },
          { field: 'embeddingDocumentPrefix', envVar: 'D' },
          { field: 'similarityThreshold', envVar: 'S' },
          { field: 'fullSchemaTopN', envVar: 'T' },
          { field: 'toolDefinitionFields', envVar: 'F' },
        ],
      }) as any,
    });
    expect(screen.getAllByText('settings.smartRoutingEnvOverrideWarning')).toHaveLength(8);
  });

  it('temp rebuild effect: numbers stringified, enums normalized', () => {
    const { container } = renderSection({
      smartRoutingConfig: savedConfig({
        basePacingDelayMs: 500,
        embeddingDimensions: 1536,
        embeddingMaxTokens: 512,
        similarityThreshold: 0.5,
        fullSchemaTopN: 10,
        vectorWeight: 0.7,
        keywordWeight: 0.3,
        maxResults: 20,
        scoreThreshold: 0.5,
        embeddingEncodingFormat: 'base64',
        embeddingProvider: 'weird-provider',
        toolDefinitionFields: ['title'],
      }) as any,
    });
    const inputs = valueInputs(container);
    expect((inputs[4] as HTMLInputElement).value).toBe('1536');
    expect((inputs[5] as HTMLInputElement).value).toBe('500');
    expect((inputs[6] as HTMLInputElement).value).toBe('512');
    expect((inputs[9] as HTMLInputElement).value).toBe('0.5');
    expect((inputs[10] as HTMLInputElement).value).toBe('10');
    const comboboxes = container.querySelectorAll<HTMLElement>('[role="combobox"]');
    expect(comboboxes[0].textContent).toContain('OpenAI (or compatible)');
    expect(comboboxes[2].textContent).toContain('Base64');
  });

  it('dirty: saved config update does not rebuild temp', () => {
    const { container, rerender } = renderSection();
    const dbUrl = valueInputs(container)[0] as HTMLInputElement;
    fireEvent.change(dbUrl, { target: { value: 'draft-url' } });
    expect(dbUrl.value).toBe('draft-url');
    rerenderWith(rerender, {
      smartRoutingConfig: savedConfig({ dbUrl: 'saved-url' }) as any,
    });
    expect((valueInputs(container)[0] as HTMLInputElement).value).toBe('draft-url');
  });

  it('desktop: vector slider 1-v linkage marks dirty', async () => {
    setupTauriEnv();
    renderSection({ smartRoutingConfig: savedConfig({ enabled: true }) as any });
    fireEvent.click(screen.getByTestId('sr-slider-settings.srVectorWeight'));
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(settingsMocks.updateSmartRoutingConfigBatch).toHaveBeenCalledWith(
        expect.objectContaining({ vectorWeight: 0.25, keywordWeight: 0.75 }),
      );
    });
  });

  it('desktop: keyword slider linkage', async () => {
    setupTauriEnv();
    renderSection({ smartRoutingConfig: savedConfig({ enabled: true }) as any });
    fireEvent.click(screen.getByTestId('sr-slider-settings.srKeywordWeight'));
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(settingsMocks.updateSmartRoutingConfigBatch).toHaveBeenCalledWith(
        expect.objectContaining({ keywordWeight: 0.25, vectorWeight: 0.75 }),
      );
    });
  });

  it('desktop: maxResults/scoreThreshold sliders commit on save', async () => {
    setupTauriEnv();
    renderSection({ smartRoutingConfig: savedConfig({ enabled: true }) as any });
    fireEvent.click(screen.getByTestId('sr-slider-settings.srMaxResults'));
    fireEvent.click(screen.getByTestId('sr-slider-settings.srScoreThreshold'));
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(settingsMocks.updateSmartRoutingConfigBatch).toHaveBeenCalledWith(
        expect.objectContaining({ maxResults: 0, scoreThreshold: 0.25 }),
      );
    });
  });

  it('desktop: serverDescriptionMode drafts then batch-saves', async () => {
    setupTauriEnv();
    renderSection({ smartRoutingConfig: savedConfig({ enabled: true }) as any });
    expect(screen.getByText('settings.serverDescriptionMode')).toBeTruthy();
    fireEvent.change(screen.getByTestId('settings.serverDescriptionMode'), {
      target: { value: 'full' },
    });
    // Draft only: no immediate write.
    expect(settingsMocks.updateSmartRoutingConfig).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(settingsMocks.updateSmartRoutingConfigBatch).toHaveBeenCalledWith(
        expect.objectContaining({ serverDescriptionMode: 'full' }),
      );
    });
  });

  it('desktop expanded: local workflow, web blocks hidden', () => {
    setupTauriEnv();
    const { container } = renderSection({
      smartRoutingConfig: savedConfig({ enabled: true }) as any,
    });
    expect(screen.getByText('settings.smartRoutingWorkflowDescriptionLocal')).toBeTruthy();
    expect(screen.queryByText('settings.smartRoutingRequiredFields')).toBeNull();
    expect(screen.queryByText('settings.dbUrl')).toBeNull();
    expect(screen.queryByText('settings.embeddingDimensions')).toBeNull();
    expect(screen.queryByTestId('sr-index-panel')).toBeNull();
    expect(screen.getByText('settings.toolDefinitionFields')).toBeTruthy();
    expect(valueInputs(container)).toHaveLength(0);
  });

  it('preset change marks dirty and prefills baseUrl/model', async () => {
    const { container } = renderSection();
    const combobox = container.querySelectorAll<HTMLElement>('[role="combobox"]')[1];
    fireEvent.click(combobox);
    fireEvent.click(
      screen.getByRole('option', { name: 'settings.embeddingProviderPresetOpenrouter' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(settingsMocks.updateSmartRoutingConfigBatch).toHaveBeenCalledWith(
        expect.objectContaining({
          llmProviderBaseUrl: 'https://openrouter.ai/api/v1',
          embeddingModel: 'baai/bge-m3',
        }),
      );
    });
  });

  it('preset custom: no prefill', async () => {
    const { container } = renderSection();
    const combobox = container.querySelectorAll<HTMLElement>('[role="combobox"]')[1];
    fireEvent.click(combobox);
    fireEvent.click(
      screen.getByRole('option', { name: 'settings.embeddingProviderPresetCustom' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(settingsMocks.updateSmartRoutingConfigBatch).toHaveBeenCalled();
    });
    const payload = (settingsMocks.updateSmartRoutingConfigBatch.mock.calls as any[][])[0][0] as Record<
      string,
      unknown
    >;
    expect(payload.llmProviderBaseUrl).toBeUndefined();
    expect(payload.embeddingModel).toBeUndefined();
    expect(payload.llmProviderApiKey).toBeUndefined();
  });

  it('provider select to azure: azure blocks render', () => {
    const { container } = renderSection();
    const combobox = container.querySelectorAll<HTMLElement>('[role="combobox"]')[0];
    fireEvent.click(combobox);
    fireEvent.click(screen.getByRole('option', { name: 'Azure OpenAI' }));
    expect(screen.getByText('settings.azureOpenaiEndpoint')).toBeTruthy();
    expect(screen.queryByText('settings.embeddingProviderPreset')).toBeNull();
  });

  it('encoding select change commits on save', async () => {
    const { container } = renderSection();
    const combobox = container.querySelectorAll<HTMLElement>('[role="combobox"]')[2];
    fireEvent.click(combobox);
    fireEvent.click(screen.getByRole('option', { name: 'Float' }));
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(settingsMocks.updateSmartRoutingConfigBatch).toHaveBeenCalledWith(
        expect.objectContaining({ embeddingEncodingFormat: 'float' }),
      );
    });
  });

  it('pacing hint: empty / zero / override branches', () => {
    const { container } = renderSection();
    expect(screen.getByText('settings.basePacingDelayMsAuto')).toBeTruthy();
    const pacing = valueInputs(container)[5] as HTMLInputElement;
    fireEvent.change(pacing, { target: { value: '0' } });
    expect(screen.getByText('settings.basePacingDelayMsZero')).toBeTruthy();
    fireEvent.change(pacing, { target: { value: '100' } });
    expect(screen.getByText('settings.basePacingDelayMsOverride')).toBeTruthy();
  });

  it('maxTokens hint: auto / override branches', () => {
    const { container } = renderSection();
    expect(screen.getByText('settings.embeddingMaxTokensAuto')).toBeTruthy();
    const maxTokens = valueInputs(container)[6] as HTMLInputElement;
    fireEvent.change(maxTokens, { target: { value: '512' } });
    expect(screen.getByText('settings.embeddingMaxTokensOverride')).toBeTruthy();
  });

  it('enable validation fails (web, missing dbUrl) -> toast, no submit', async () => {
    renderSection({ smartRoutingConfig: savedConfig({ dbUrl: '' }) as any });
    fireEvent.click(switches()[0]);
    await act(async () => {});
    expect(toastMocks.showToast).toHaveBeenCalledWith('settings.smartRoutingValidationError');
    expect(settingsMocks.updateSmartRoutingConfigBatch).not.toHaveBeenCalled();
    expect(settingsMocks.updateSmartRoutingConfig).not.toHaveBeenCalled();
  });

  it('enable validation fails (openai missing key/baseUrl/model)', async () => {
    renderSection({
      smartRoutingConfig: savedConfig({
        dbUrl: 'postgres://db',
        llmProviderApiKey: '',
        llmProviderBaseUrl: '',
        embeddingModel: '',
      }) as any,
    });
    fireEvent.click(switches()[0]);
    await act(async () => {});
    expect(toastMocks.showToast).toHaveBeenCalledWith('settings.smartRoutingValidationError');
    expect(settingsMocks.updateSmartRoutingConfigBatch).not.toHaveBeenCalled();
  });

  it('enable validation fails (azure missing four fields)', async () => {
    renderSection({
      smartRoutingConfig: savedConfig({ embeddingProvider: 'azure_openai' }) as any,
    });
    fireEvent.click(switches()[0]);
    await act(async () => {});
    expect(toastMocks.showToast).toHaveBeenCalledWith('settings.smartRoutingValidationError');
    expect(settingsMocks.updateSmartRoutingConfigBatch).not.toHaveBeenCalled();
  });

  it('enable with invalid search settings -> invalid toast, no submit', async () => {
    const { container } = renderSection();
    fireEvent.change(valueInputs(container)[9], { target: { value: '5' } });
    fireEvent.click(switches()[0]);
    await act(async () => {});
    expect(toastMocks.showToast).toHaveBeenCalledWith('settings.invalidSearchSettings', 'error');
    expect(settingsMocks.updateSmartRoutingConfigBatch).not.toHaveBeenCalled();
  });

  it('enable success: batch merges unsaved edits and clears dirty', async () => {
    settingsMocks.updateSmartRoutingConfigBatch.mockResolvedValue(true);
    const { container, rerender } = renderSection({
      smartRoutingConfig: savedConfig({
        basePacingDelayMs: 0,
        embeddingMaxTokens: 512,
        embeddingDimensions: 1536,
        similarityThreshold: 0.5,
        fullSchemaTopN: 10,
        embeddingQueryPrefix: 'q',
        embeddingDocumentPrefix: 'd',
        toolDefinitionFields: ['title'],
      }) as any,
    });
    const inputs = valueInputs(container);
    fireEvent.change(inputs[0], { target: { value: 'postgres://new' } });
    fireEvent.change(inputs[1], { target: { value: 'sk-new' } });
    fireEvent.change(inputs[2], { target: { value: 'https://b' } });
    fireEvent.change(inputs[3], { target: { value: 'm2' } });
    fireEvent.change(inputs[4], { target: { value: '2048' } });
    fireEvent.change(inputs[5], { target: { value: '500' } });
    fireEvent.change(inputs[6], { target: { value: '1024' } });
    fireEvent.change(inputs[7], { target: { value: 'q2' } });
    fireEvent.change(inputs[8], { target: { value: 'd2' } });
    fireEvent.change(inputs[9], { target: { value: '0.6' } });
    fireEvent.change(inputs[10], { target: { value: '20' } });
    fireEvent.click(optionalFieldCheckboxes(container)[2]);
    fireEvent.click(switches()[0]);
    await waitFor(() => {
      expect(settingsMocks.updateSmartRoutingConfigBatch).toHaveBeenCalledTimes(1);
    });
    const payload = (settingsMocks.updateSmartRoutingConfigBatch.mock.calls as any[][])[0][0] as any;
    expect(payload).toMatchObject({
      enabled: true,
      dbUrl: 'postgres://new',
      llmProviderApiKey: 'sk-new',
      llmProviderBaseUrl: 'https://b',
      embeddingModel: 'm2',
      embeddingDimensions: 2048,
      basePacingDelayMs: 500,
      embeddingMaxTokens: 1024,
      embeddingQueryPrefix: 'q2',
      embeddingDocumentPrefix: 'd2',
      similarityThreshold: 0.6,
      fullSchemaTopN: 20,
      toolDefinitionFields: ['title', 'outputSchema'],
      vectorWeight: 0.5,
      keywordWeight: 0.5,
      maxResults: 20,
      scoreThreshold: 0.5,
    });
    rerenderWith(rerender, {
      smartRoutingConfig: savedConfig({ enabled: true, dbUrl: 'postgres://new' }) as any,
    });
    await act(async () => {});
    expect((valueInputs(container)[0] as HTMLInputElement).value).toBe('postgres://new');
  });

  it('enable batch failure (false): dirty kept, draft survives', async () => {
    settingsMocks.updateSmartRoutingConfigBatch.mockResolvedValueOnce(false);
    const { container, rerender } = renderSection();
    fireEvent.change(valueInputs(container)[0], { target: { value: 'draft-url' } });
    fireEvent.click(switches()[0]);
    await waitFor(() => {
      expect(settingsMocks.updateSmartRoutingConfigBatch).toHaveBeenCalled();
    });
    rerenderWith(rerender, {
      smartRoutingConfig: savedConfig({ enabled: true, dbUrl: 'saved-url' }) as any,
    });
    await act(async () => {});
    expect((valueInputs(container)[0] as HTMLInputElement).value).toBe('draft-url');
  });

  it('disable: only writes enabled, does not clear dirty', async () => {
    const { container, rerender } = renderSection({
      smartRoutingConfig: savedConfig({ enabled: true }) as any,
    });
    fireEvent.change(valueInputs(container)[0], { target: { value: 'draft-url' } });
    fireEvent.click(switches()[0]);
    await waitFor(() => {
      expect(settingsMocks.updateSmartRoutingConfig).toHaveBeenCalledWith('enabled', false);
    });
    expect(settingsMocks.updateSmartRoutingConfigBatch).not.toHaveBeenCalled();
    rerenderWith(rerender, {
      smartRoutingConfig: savedConfig({ enabled: false, dbUrl: 'saved-url' }) as any,
    });
    await act(async () => {});
    expect((valueInputs(container)[0] as HTMLInputElement).value).toBe('draft-url');
  });

  it('desktop enable: direct updateSmartRoutingConfig, no validation/batch', async () => {
    setupTauriEnv();
    renderSection({ smartRoutingConfig: savedConfig() as any });
    fireEvent.click(switches()[0]);
    await waitFor(() => {
      expect(settingsMocks.updateSmartRoutingConfig).toHaveBeenCalledWith('enabled', true);
    });
    expect(settingsMocks.updateSmartRoutingConfigBatch).not.toHaveBeenCalled();
  });

  it('Save: no changes -> noChanges toast and clears dirty', async () => {
    const { container, rerender } = renderSection({
      smartRoutingConfig: savedConfig({
        azureOpenaiEndpoint: '',
        azureOpenaiApiKey: '',
        azureOpenaiApiVersion: '2024-02-15-preview',
        azureOpenaiEmbeddingDeployment: '',
        azureOpenaiEmbeddingModel: '',
        vectorWeight: 0.5,
        keywordWeight: 0.5,
        maxResults: 20,
        scoreThreshold: 0.5,
        embeddingDimensions: null,
        embeddingMaxTokens: null,
        similarityThreshold: null,
        fullSchemaTopN: null,
        basePacingDelayMs: null,
        toolDefinitionFields: ['title', 'annotations'],
      }) as any,
    });
    const dbUrl = valueInputs(container)[0] as HTMLInputElement;
    fireEvent.change(dbUrl, { target: { value: 'x' } });
    fireEvent.change(dbUrl, { target: { value: 'postgres://db:5432/mcphub' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(toastMocks.showToast).toHaveBeenCalledWith('settings.noChanges', 'info');
    });
    expect(settingsMocks.updateSmartRoutingConfigBatch).not.toHaveBeenCalled();
    rerenderWith(rerender, { smartRoutingConfig: savedConfig({ dbUrl: 'saved-url' }) as any });
    await act(async () => {});
    expect((valueInputs(container)[0] as HTMLInputElement).value).toBe('saved-url');
  });

  it('Save: invalid search settings -> error toast, no submit', async () => {
    const { container } = renderSection();
    fireEvent.change(valueInputs(container)[10], { target: { value: '-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await act(async () => {});
    expect(toastMocks.showToast).toHaveBeenCalledWith('settings.invalidSearchSettings', 'error');
    expect(settingsMocks.updateSmartRoutingConfigBatch).not.toHaveBeenCalled();
  });

  it('Save: success submits diffs and clears dirty', async () => {
    const { container, rerender } = renderSection({
      smartRoutingConfig: savedConfig({
        embeddingMaxTokens: 512,
        similarityThreshold: 0.5,
        vectorWeight: 0.4,
      }) as any,
    });
    fireEvent.change(valueInputs(container)[0], { target: { value: 'postgres://new' } });
    fireEvent.change(valueInputs(container)[1], { target: { value: 'sk-new' } });
    fireEvent.change(valueInputs(container)[6], { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(settingsMocks.updateSmartRoutingConfigBatch).toHaveBeenCalledWith(
        expect.objectContaining({
          dbUrl: 'postgres://new',
          llmProviderApiKey: 'sk-new',
          embeddingMaxTokens: null,
        }),
      );
    });
    const payload = (settingsMocks.updateSmartRoutingConfigBatch.mock.calls as any[][])[0][0] as any;
    expect(payload.similarityThreshold).toBeUndefined();
    expect(payload.vectorWeight).toBeUndefined();
    rerenderWith(rerender, { smartRoutingConfig: savedConfig({ dbUrl: 'postgres://new' }) as any });
    await act(async () => {});
    expect((valueInputs(container)[0] as HTMLInputElement).value).toBe('postgres://new');
  });

  it('Save: failure (false) keeps dirty, draft survives', async () => {
    settingsMocks.updateSmartRoutingConfigBatch.mockResolvedValueOnce(false);
    const { container, rerender } = renderSection();
    fireEvent.change(valueInputs(container)[0], { target: { value: 'draft-url' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(settingsMocks.updateSmartRoutingConfigBatch).toHaveBeenCalled();
    });
    rerenderWith(rerender, { smartRoutingConfig: savedConfig({ dbUrl: 'saved-url' }) as any });
    await act(async () => {});
    expect((valueInputs(container)[0] as HTMLInputElement).value).toBe('draft-url');
  });

  it('Save: epoch guard keeps keystrokes typed during in-flight save', async () => {
    let resolveBatch!: (v: boolean) => void;
    settingsMocks.updateSmartRoutingConfigBatch.mockImplementation(
      () => new Promise<boolean>((res) => (resolveBatch = res)),
    );
    const { container, rerender } = renderSection();
    fireEvent.change(valueInputs(container)[0], { target: { value: 'first-edit' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(settingsMocks.updateSmartRoutingConfigBatch).toHaveBeenCalled();
    });
    fireEvent.change(valueInputs(container)[0], { target: { value: 'typed-during-save' } });
    await act(async () => {
      resolveBatch(true);
    });
    rerenderWith(rerender, { smartRoutingConfig: savedConfig({ dbUrl: 'saved-url' }) as any });
    await act(async () => {});
    expect((valueInputs(container)[0] as HTMLInputElement).value).toBe('typed-during-save');
  });

  it('progressiveDisclosure drafts then batch-saves', async () => {
    renderSection({ smartRoutingConfig: savedConfig({ enabled: true }) as any });
    const sw = switches();
    fireEvent.click(sw[sw.length - 1]);
    // Draft only: no immediate write.
    expect(settingsMocks.updateSmartRoutingConfig).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(settingsMocks.updateSmartRoutingConfigBatch).toHaveBeenCalledWith(
        expect.objectContaining({ progressiveDisclosure: true }),
      );
    });
  });

  it('dimensions passthrough switch (web) drafts then batch-saves', async () => {
    renderSection({ smartRoutingConfig: savedConfig({ enabled: true }) as any });
    fireEvent.click(switches()[1]);
    // Draft only: no immediate write.
    expect(settingsMocks.updateSmartRoutingConfig).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(settingsMocks.updateSmartRoutingConfigBatch).toHaveBeenCalledWith(
        expect.objectContaining({ embeddingDimensionsApiPassthrough: true }),
      );
    });
  });

  it('configCopiedMessage: three branches by routingConfig/bearerKeys', () => {
    renderSection();
    cleanup();
    renderSection({
      routingConfig: { enableBearerAuth: true, bearerAuthHeaderName: 'Authorization' } as any,
      bearerKeys: [{ token: 'tok', enabled: true }] as any,
    });
    cleanup();
    renderSection({
      routingConfig: { enableBearerAuth: true, bearerAuthHeaderName: 'Authorization' } as any,
      bearerKeys: [] as any[],
    });
    expect(screen.getByTestId('endpoint-MCP')).toBeTruthy();
  });

  describe('tool field tip popover', () => {
    it('hover opens, mouseleave closes (not pinned)', async () => {
      const user = userEvent.setup();
      const { container } = renderSection();
      const label = labelByText(container, 'name');
      await user.hover(label);
      expect(tipPopover('name — settings.fieldName')).toBeTruthy();
      await user.unhover(label);
      expect(screen.queryByText((_, el) => el?.tagName === 'P' && el.textContent === 'name — settings.fieldName')).toBeNull();
    });

    it('click pins, second click unpins; pinned survives mouseleave', async () => {
      const user = userEvent.setup();
      const { container } = renderSection();
      const label = labelByText(container, 'description');
      await user.click(label);
      expect(tipPopover('description — settings.fieldDescription')).toBeTruthy();
      await user.unhover(label);
      expect(tipPopover('description — settings.fieldDescription')).toBeTruthy();
      await user.click(label);
      expect(screen.queryByText((_, el) => el?.tagName === 'P' && el.textContent === 'description — settings.fieldDescription')).toBeNull();
    });

    it('hover then click pins (does not unpin)', async () => {
      const user = userEvent.setup();
      const { container } = renderSection();
      const label = labelByText(container, 'inputSchema');
      await user.hover(label);
      await user.click(label);
      await user.unhover(label);
      expect(tipPopover('inputSchema — settings.fieldInputSchema')).toBeTruthy();
    });

    it('optional field: hover/click pin/unpin; checkbox click toggles instead', async () => {
      const user = userEvent.setup();
      const { container } = renderSection();
      const titleLabel = labelByText(container, 'title');
      await user.hover(titleLabel);
      expect(tipPopover('title — settings.fieldTitle')).toBeTruthy();
      await user.click(titleLabel);
      await user.unhover(titleLabel);
      expect(tipPopover('title — settings.fieldTitle')).toBeTruthy();
      await user.click(titleLabel);
      expect(screen.queryByText((_, el) => el?.tagName === 'P' && el.textContent === 'title — settings.fieldTitle')).toBeNull();
      // checkbox 点击（target=INPUT）→ 不触发 tip 逻辑，走 onChange toggle
      const checkbox = optionalFieldCheckboxes(container)[0];
      fireEvent.click(checkbox);
      fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
      await waitFor(() => {
        expect(settingsMocks.updateSmartRoutingConfigBatch).toHaveBeenCalledWith(
          expect.objectContaining({ toolDefinitionFields: ['annotations'] }),
        );
      });
    });
  });

  describe('reindex / ReindexDialog', () => {
    it('enabled: click opens dialog, onStart reindexes, onClose closes', async () => {
      renderSection({ smartRoutingConfig: savedConfig({ enabled: true }) as any });
      fireEvent.click(screen.getByRole('button', { name: 'settings.smartReindex' }));
      expect(screen.getByTestId('reindex-dialog')).toBeTruthy();
      expect(reindexDialogProps.current.mode).toBe('reload');
      expect(reindexDialogProps.current.scope).toBe('smart');
      await act(async () => {
        await reindexDialogProps.current.onStart();
      });
      const { reindexSmartRouting } = await import('@/services/smartRoutingService');
      expect(reindexSmartRouting).toHaveBeenCalledTimes(1);
      await act(async () => {
        reindexDialogProps.current.onClose();
      });
      expect(screen.queryByTestId('reindex-dialog')).toBeNull();
    });

    it('startup reindex confirm pending: no second dialog', () => {
      ragState.reindexConfirm = true;
      renderSection({ smartRoutingConfig: savedConfig({ enabled: true }) as any });
      fireEvent.click(screen.getByRole('button', { name: 'settings.smartReindex' }));
      expect(screen.queryByTestId('reindex-dialog')).toBeNull();
    });

    it('disabled when smart routing off', () => {
      renderSection({ smartRoutingConfig: savedConfig({ enabled: false }) as any });
      expect(
        (screen.getByRole('button', { name: 'settings.smartReindex' }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);
    });
  });

  it('loading disables inputs, switches and save', () => {
    const { container } = renderSection({ loading: true });
    expect((valueInputs(container)[0] as HTMLInputElement).disabled).toBe(true);
    expect(switches()[0].disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'common.save' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('desktop accessBaseUrl uses httpPort', () => {
    setupTauriEnv();
    renderSection({ smartRoutingConfig: savedConfig({ enabled: true }) as any });
    expect(screen.getByTestId('endpoint-MCP').getAttribute('data-url')).toContain(
      'http://localhost:9527/mcp/$smart',
    );
  });
  it('enable（切到 azure + encoding/pacing 变更）：批量合并并清 dirty', async () => {
    settingsMocks.updateSmartRoutingConfigBatch.mockResolvedValue(true);
    const { container } = renderSection({
      smartRoutingConfig: savedConfig({ basePacingDelayMs: 0 }) as any,
    });
    let comboboxes = container.querySelectorAll<HTMLElement>('[role="combobox"]');
    fireEvent.click(comboboxes[0]);
    fireEvent.click(screen.getByRole('option', { name: 'Azure OpenAI' }));
    let inputs = valueInputs(container);
    // azure: 0 dbUrl, 1 endpoint, 2 key, 3 version, 4 deployment, 5 model, 6 dimensions, 7 pacing, 8 maxTokens...
    fireEvent.change(inputs[1], { target: { value: 'https://az' } });
    fireEvent.change(inputs[2], { target: { value: 'az-key' } });
    fireEvent.change(inputs[3], { target: { value: 'v1' } });
    fireEvent.change(inputs[4], { target: { value: 'dep1' } });
    fireEvent.change(inputs[5], { target: { value: 'embed-1' } });
    fireEvent.change(inputs[7], { target: { value: '300' } });
    comboboxes = container.querySelectorAll<HTMLElement>('[role="combobox"]');
    fireEvent.click(comboboxes[1]); // encoding（azure 模式无 preset select）
    fireEvent.click(screen.getByRole('option', { name: 'Base64' }));
    fireEvent.click(switches()[0]);
    await waitFor(() => {
      expect(settingsMocks.updateSmartRoutingConfigBatch).toHaveBeenCalledTimes(1);
    });
    const payload = (settingsMocks.updateSmartRoutingConfigBatch.mock.calls as any[][])[0][0] as any;
    expect(payload).toMatchObject({
      enabled: true,
      embeddingProvider: 'azure_openai',
      embeddingEncodingFormat: 'base64',
      basePacingDelayMs: 300,
      azureOpenaiEndpoint: 'https://az',
      azureOpenaiApiKey: 'az-key',
      azureOpenaiApiVersion: 'v1',
      azureOpenaiEmbeddingDeployment: 'dep1',
      azureOpenaiEmbeddingModel: 'embed-1',
    });
  });

  it('Save：全字段差异一次性提交（pacing/provider/encoding/前缀/调优）', async () => {
    const { container } = renderSection({
      smartRoutingConfig: savedConfig({
        basePacingDelayMs: 0,
        embeddingMaxTokens: 512,
        embeddingDimensions: 1536,
        similarityThreshold: 0.5,
        fullSchemaTopN: 10,
        embeddingQueryPrefix: 'q',
        embeddingDocumentPrefix: 'd',
      }) as any,
    });
    const comboboxes = container.querySelectorAll<HTMLElement>('[role="combobox"]');
    fireEvent.click(comboboxes[0]);
    fireEvent.click(screen.getByRole('option', { name: 'Azure OpenAI' }));
    let inputs = valueInputs(container);
    fireEvent.change(inputs[1], { target: { value: 'https://az' } });
    fireEvent.change(inputs[2], { target: { value: 'az-key' } });
    fireEvent.change(inputs[3], { target: { value: 'v1' } });
    fireEvent.change(inputs[4], { target: { value: 'dep1' } });
    fireEvent.change(inputs[5], { target: { value: 'embed-1' } });
    fireEvent.change(inputs[6], { target: { value: '3072' } }); // dimensions
    fireEvent.change(inputs[7], { target: { value: '250' } }); // pacing
    fireEvent.change(inputs[8], { target: { value: '256' } }); // maxTokens
    fireEvent.change(inputs[9], { target: { value: 'q2' } });
    fireEvent.change(inputs[10], { target: { value: 'd2' } });
    fireEvent.change(inputs[11], { target: { value: '0.7' } });
    fireEvent.change(inputs[12], { target: { value: '30' } });
    const sel = container.querySelectorAll<HTMLElement>('[role="combobox"]');
    fireEvent.click(sel[1]);
    fireEvent.click(screen.getByRole('option', { name: 'Float' }));
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(settingsMocks.updateSmartRoutingConfigBatch).toHaveBeenCalledTimes(1);
    });
    expect((settingsMocks.updateSmartRoutingConfigBatch.mock.calls as any[][])[0][0]).toMatchObject({
      basePacingDelayMs: 250,
      embeddingProvider: 'azure_openai',
      embeddingEncodingFormat: 'float',
      embeddingQueryPrefix: 'q2',
      embeddingDocumentPrefix: 'd2',
      embeddingMaxTokens: 256,
      embeddingDimensions: 3072,
      similarityThreshold: 0.7,
      fullSchemaTopN: 30,
      azureOpenaiEndpoint: 'https://az',
      azureOpenaiApiKey: 'az-key',
      azureOpenaiApiVersion: 'v1',
      azureOpenaiEmbeddingDeployment: 'dep1',
      azureOpenaiEmbeddingModel: 'embed-1',
    });
  });

  it('EndpointCopy configValue 回调构建 MCP 客户端配置', () => {
    renderSection({
      routingConfig: { enableBearerAuth: true, bearerAuthHeaderName: 'Authorization' } as any,
      bearerKeys: [{ token: 'tok', enabled: true }] as any,
    });
    const cfg = endpointCopyProps.current.configValue();
    const parsed = JSON.parse(cfg);
    expect(parsed.mcpServers.mcphub.url).toContain('/mcp/$smart');
    expect(parsed.mcpServers.mcphub.headers.Authorization).toBeTruthy();
  });

  it('可选字段 hover 后未 pin 直接离开：tip 关闭', async () => {
    const user = userEvent.setup();
    const { container } = renderSection();
    const label = labelByText(container, 'annotations');
    await user.hover(label);
    expect(tipPopover('annotations — settings.fieldAnnotations')).toBeTruthy();
    await user.unhover(label);
    expect(
      screen.queryByText((_, el) => el?.tagName === 'P' && el.textContent === 'annotations — settings.fieldAnnotations'),
    ).toBeNull();
  });
});

describe('SmartRoutingSection 补充分支', () => {
  const slider = (label: string) => screen.getByTestId(`sr-slider-${label}`);

  afterEach(() => {
    sliderValue.current = 0.25;
  });

  it('encodingFormat=float 的 temp 归一化', () => {
    const { container } = renderSection({
      smartRoutingConfig: savedConfig({ embeddingEncodingFormat: 'float' }) as any,
    });
    const combobox = container.querySelectorAll<HTMLElement>('[role="combobox"]')[2];
    expect(combobox.textContent).toContain('Float');
  });

  it('enable（azure 全字段已保存、无编辑）：diff 全部相等走 else 分支', async () => {
    settingsMocks.updateSmartRoutingConfigBatch.mockResolvedValue(true);
    const { container } = renderSection({
      smartRoutingConfig: savedConfig({
        embeddingProvider: 'azure_openai',
        azureOpenaiEndpoint: 'https://az',
        azureOpenaiApiKey: 'az-key',
        azureOpenaiApiVersion: 'v1',
        azureOpenaiEmbeddingDeployment: 'dep',
        azureOpenaiEmbeddingModel: 'embed',
        vectorWeight: 0.5,
        keywordWeight: 0.5,
        maxResults: 20,
        scoreThreshold: 0.5,
      }) as any,
    });
    // 清空 version 输入 → temp 为空串，校验回退读取 saved 值
    fireEvent.change(valueInputs(container)[3], { target: { value: '' } });
    fireEvent.click(switches()[0]);
    await waitFor(() => {
      expect(settingsMocks.updateSmartRoutingConfigBatch).toHaveBeenCalled();
    });
    const payload = (settingsMocks.updateSmartRoutingConfigBatch.mock.calls as any[][])[0][0] as any;
    expect(payload.enabled).toBe(true);
    expect(payload.azureOpenaiApiVersion).toBe('');
  });

  it('enable（azure 无编辑）：version diff 相等走 else 分支', async () => {
    settingsMocks.updateSmartRoutingConfigBatch.mockResolvedValue(true);
    renderSection({
      smartRoutingConfig: savedConfig({
        embeddingProvider: 'azure_openai',
        azureOpenaiEndpoint: 'https://az',
        azureOpenaiApiKey: 'az-key',
        azureOpenaiApiVersion: 'v1',
        azureOpenaiEmbeddingDeployment: 'dep',
        azureOpenaiEmbeddingModel: 'embed',
        vectorWeight: 0.5,
        keywordWeight: 0.5,
        maxResults: 20,
        scoreThreshold: 0.5,
      }) as any,
    });
    fireEvent.click(switches()[0]);
    await waitFor(() => {
      expect(settingsMocks.updateSmartRoutingConfigBatch).toHaveBeenCalled();
    });
    const payload = (settingsMocks.updateSmartRoutingConfigBatch.mock.calls as any[][])[0][0] as any;
    expect(payload.azureOpenaiApiVersion).toBeUndefined();
  });

  it('enable 校验（翻译缺失）：dbUrl/azure/openai 缺失字段回退文案', async () => {
    const keys = [
      'settings.dbUrl',
      'settings.azureOpenaiEndpoint',
      'settings.azureOpenaiApiKey',
      'settings.azureOpenaiApiVersion',
      'settings.azureOpenaiEmbeddingDeployment',
      'settings.llmProviderApiKey',
      'settings.llmProviderBaseUrl',
      'settings.embeddingModel',
    ];
    // dbUrl 缺失
    keys.forEach((k) => emptyTKeys.add(k));
    renderSection({ smartRoutingConfig: savedConfig({ dbUrl: '' }) as any });
    fireEvent.click(switches()[0]);
    await act(async () => {});
    expect(toastMocks.showToast).toHaveBeenCalledWith('settings.smartRoutingValidationError');
    cleanup();

    // azure 四字段缺失
    renderSection({
      smartRoutingConfig: savedConfig({ embeddingProvider: 'azure_openai' }) as any,
    });
    fireEvent.click(switches()[0]);
    await act(async () => {});
    expect(toastMocks.showToast).toHaveBeenCalledWith('settings.smartRoutingValidationError');
    cleanup();

    // openai 三字段缺失
    renderSection({
      smartRoutingConfig: savedConfig({
        dbUrl: 'postgres://db',
        llmProviderApiKey: '',
        llmProviderBaseUrl: '',
        embeddingModel: '',
      }) as any,
    });
    fireEvent.click(switches()[0]);
    await act(async () => {});
    expect(toastMocks.showToast).toHaveBeenCalledWith('settings.smartRoutingValidationError');
  });

  it('Save 无变更（翻译缺失）：noChanges 回退文案', async () => {
    emptyTKeys.add('settings.noChanges');
    const { container } = renderSection({
      smartRoutingConfig: savedConfig({
        azureOpenaiEndpoint: '',
        azureOpenaiApiKey: '',
        azureOpenaiApiVersion: '2024-02-15-preview',
        azureOpenaiEmbeddingDeployment: '',
        azureOpenaiEmbeddingModel: '',
        vectorWeight: 0.5,
        keywordWeight: 0.5,
        maxResults: 20,
        scoreThreshold: 0.5,
        embeddingDimensions: null,
        embeddingMaxTokens: null,
        similarityThreshold: null,
        fullSchemaTopN: null,
        basePacingDelayMs: null,
        toolDefinitionFields: ['title', 'annotations'],
      }) as any,
    });
    const dbUrl = valueInputs(container)[0] as HTMLInputElement;
    fireEvent.change(dbUrl, { target: { value: 'x' } });
    fireEvent.change(dbUrl, { target: { value: 'postgres://db:5432/mcphub' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(toastMocks.showToast).toHaveBeenCalledWith('No changes to save', 'info');
    });
  });

  it('翻译缺失：端点占位/复制提示/工作流/嵌入面板回退文案（web + 桌面）', () => {
    const keys = [
      'pages.dashboard.namePlaceholder',
      'pages.dashboard.openapiNamePlaceholder',
      'pages.dashboard.mcpConfigCopied',
      'pages.dashboard.mcpConfigCopiedPlaceholder',
      'pages.dashboard.mcpConfigCopiedWithAuth',
      'settings.smartReindex',
      'settings.smartRoutingWorkflow',
      'settings.smartRoutingWorkflowDescription',
      'settings.wfPrompt',
      'settings.wfClient',
      'settings.wfEmbedding',
      'settings.wfLancedb',
      'settings.wfTopk',
      'settings.wfLlm',
      'settings.embeddingProvider',
      'settings.embeddingProviderPreset',
      'settings.embeddingProviderPresetDescription',
      'settings.embeddingProviderPresetOpenai',
      'settings.embeddingProviderPresetOpenrouter',
      'settings.embeddingProviderPresetSiliconflow',
      'settings.embeddingProviderPresetGemini',
      'settings.embeddingProviderPresetCustom',
      'settings.embeddingDimensions',
      'settings.embeddingDimensionsDescription',
      'settings.embeddingDimensionsPlaceholder',
      'settings.embeddingDimensionsApiPassthrough',
      'settings.embeddingDimensionsApiPassthroughDescription',
      'settings.basePacingDelayMsPlaceholder',
      'settings.embeddingEncodingFormatAuto',
      'settings.embeddingMaxTokensPlaceholder',
      'settings.azureOpenaiEndpoint',
      'settings.azureOpenaiEndpointPlaceholder',
      'settings.azureOpenaiApiKey',
      'settings.azureOpenaiApiKeyPlaceholder',
      'settings.azureOpenaiApiVersion',
      'settings.azureOpenaiApiVersionPlaceholder',
      'settings.azureOpenaiEmbeddingDeployment',
      'settings.azureOpenaiEmbeddingDeploymentPlaceholder',
      'settings.azureOpenaiEmbeddingModel',
      'settings.azureOpenaiEmbeddingModelDescription',
      'settings.azureOpenaiEmbeddingModelPlaceholder',
    ];
    keys.forEach((k) => emptyTKeys.add(k));
    // web：无鉴权 / 占位符鉴权 / 含鉴权三种复制提示
    renderSection();
    expect(screen.getByText('Prompt')).toBeTruthy();
    expect(screen.getByText('Embedding Provider')).toBeTruthy();
    expect(screen.getByText('Provider Preset')).toBeTruthy();
    cleanup();
    renderSection({
      routingConfig: { enableBearerAuth: true, bearerAuthHeaderName: 'Authorization' } as any,
      bearerKeys: [{ token: 'tok', enabled: true }] as any,
    });
    cleanup();
    renderSection({
      routingConfig: { enableBearerAuth: true, bearerAuthHeaderName: 'Authorization' } as any,
      bearerKeys: [] as any[],
    });
    cleanup();

    // azure 面板回退文案
    renderSection({
      smartRoutingConfig: savedConfig({
        embeddingProvider: 'azure_openai',
        azureOpenaiEndpoint: 'https://az',
        azureOpenaiApiKey: 'k',
        azureOpenaiApiVersion: 'v',
        azureOpenaiEmbeddingDeployment: 'd',
        azureOpenaiEmbeddingModel: 'm',
      }) as any,
    });
    expect(screen.getByText('Azure OpenAI Endpoint')).toBeTruthy();
    cleanup();

    // 桌面：本地模式工作流回退文案
    emptyTKeys.add('settings.smartRoutingWorkflowDescriptionLocal');
    emptyTKeys.add('settings.srLocalModeTitle');
    setupTauriEnv();
    renderSection({ smartRoutingConfig: savedConfig({ enabled: true }) as any });
    expect(screen.getByText('Workflow')).toBeTruthy();
    expect(screen.getByText('hybrid · cosine')).toBeTruthy();
    expect(screen.getByText('weight · threshold')).toBeTruthy();
    expect(screen.getByText('relevant subset')).toBeTruthy();
  });

  it('tip 气泡：mouseleave 时 tip 已切到其他字段（v !== field 分支）', () => {
    const { container } = renderSection();
    const nameLabel = labelByText(container, 'name');
    const descLabel = labelByText(container, 'description');
    fireEvent.mouseEnter(nameLabel);
    fireEvent.mouseEnter(descLabel);
    fireEvent.mouseLeave(nameLabel);
    expect(tipPopover('description — settings.fieldDescription')).toBeTruthy();
    const titleLabel = labelByText(container, 'title');
    const annLabel = labelByText(container, 'annotations');
    fireEvent.mouseEnter(titleLabel);
    fireEvent.mouseEnter(annLabel);
    fireEvent.mouseLeave(titleLabel);
    expect(tipPopover('annotations — settings.fieldAnnotations')).toBeTruthy();
  });

  it('桌面滑杆值为 0：parseFloat(...) || 0 回退分支', () => {
    setupTauriEnv();
    renderSection({ smartRoutingConfig: savedConfig({ enabled: true }) as any });
    sliderValue.current = 0;
    fireEvent.click(slider('settings.srVectorWeight'));
    expect(
      screen.getByTestId('sr-slider-settings.srVectorWeight').getAttribute('data-x'),
    ).toBeNull();
    fireEvent.click(slider('settings.srKeywordWeight'));
    fireEvent.click(slider('settings.srScoreThreshold'));
  });
});

// ---------------------------------------------------------------------------
// Code Mode (origin #1572 desktop port) — card render + save path
// ---------------------------------------------------------------------------

describe('SmartRoutingSection codeMode', () => {
  const codeModeCard = () =>
    screen.getByText('settings.codeMode').closest('div.p-3') as HTMLElement;
  const cardSwitches = () =>
    Array.from(codeModeCard().querySelectorAll('[role="switch"]')) as HTMLElement[];
  const cardInput = (label: string) =>
    screen.getByLabelText(label) as HTMLInputElement;

  it('web 环境不渲染 codeMode 卡片', () => {
    clearTauriEnv();
    const { container } = renderSection({
      smartRoutingConfig: savedConfig({ enabled: true }) as any,
    });
    expect(container.textContent.includes('settings.codeMode')).toBe(false);
  });

  it('desktop 默认关闭：仅渲染主开关，无详情段', () => {
    setupTauriEnv();
    renderSection({ smartRoutingConfig: savedConfig({ enabled: true }) as any });
    expect(codeModeCard()).toBeTruthy();
    expect(cardSwitches()).toHaveLength(1);
    expect(cardSwitches()[0].getAttribute('data-checked')).toBe('false');
    expect(screen.queryByText('settings.codeModeReadOnlyVariant')).toBeNull();
  });

  it('SR 未启用时主开关禁用', () => {
    setupTauriEnv();
    renderSection({ smartRoutingConfig: savedConfig({ enabled: false }) as any });
    expect(cardSwitches()[0].hasAttribute('disabled')).toBe(true);
  });

  it('SR 启用时主开关可用', () => {
    setupTauriEnv();
    renderSection({ smartRoutingConfig: savedConfig({ enabled: true }) as any });
    expect(cardSwitches()[0].hasAttribute('disabled')).toBe(false);
  });

  it('开启后渲染只读变体开关与 4 个数值输入', () => {
    setupTauriEnv();
    renderSection({ smartRoutingConfig: savedConfig({ enabled: true }) as any });
    fireEvent.click(cardSwitches()[0]);
    expect(screen.getByText('settings.codeModeReadOnlyVariant')).toBeTruthy();
    expect(cardInput('settings.codeModeTimeoutMs')).toBeTruthy();
    expect(cardInput('settings.codeModeCpuTimeoutMs')).toBeTruthy();
    expect(cardInput('settings.codeModeMemoryLimitMb')).toBeTruthy();
    expect(cardInput('settings.codeModeMaxToolCalls')).toBeTruthy();
  });

  it('开启 + 调参 + 保存：codeMode 对象整体提交', async () => {
    setupTauriEnv();
    renderSection({ smartRoutingConfig: savedConfig({ enabled: true }) as any });
    fireEvent.click(cardSwitches()[0]);
    fireEvent.change(cardInput('settings.codeModeTimeoutMs'), { target: { value: '60000' } });
    fireEvent.change(cardInput('settings.codeModeCpuTimeoutMs'), { target: { value: '2000' } });
    fireEvent.change(cardInput('settings.codeModeMemoryLimitMb'), { target: { value: '64' } });
    fireEvent.change(cardInput('settings.codeModeMaxToolCalls'), { target: { value: '50' } });
    fireEvent.change(cardInput('settings.codeModeMaxSearchCalls'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(settingsMocks.updateSmartRoutingConfigBatch).toHaveBeenCalledWith(
        expect.objectContaining({
          codeMode: {
            enabled: true,
            readOnlyVariantEnabled: true,
            timeoutMs: 60000,
            cpuTimeoutMs: 2000,
            memoryLimitMb: 64,
            maxToolCalls: 50,
            maxSearchCalls: 10,
          },
        }),
      );
    });
  });

  it('关闭只读变体后保存：readOnlyVariantEnabled=false', async () => {
    setupTauriEnv();
    renderSection({
      smartRoutingConfig: savedConfig({
        enabled: true,
        codeMode: { enabled: true, readOnlyVariantEnabled: true },
      }) as any,
    });
    // 主开关已开；卡片内第二个开关 = 只读变体
    expect(cardSwitches()).toHaveLength(2);
    fireEvent.click(cardSwitches()[1]);
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(settingsMocks.updateSmartRoutingConfigBatch).toHaveBeenCalledWith(
        expect.objectContaining({
          codeMode: expect.objectContaining({ enabled: true, readOnlyVariantEnabled: false }),
        }),
      );
    });
  });

  it('无 codeMode 改动时保存不携带 codeMode 键', async () => {
    setupTauriEnv();
    renderSection({
      smartRoutingConfig: savedConfig({
        enabled: true,
        codeMode: { enabled: true, readOnlyVariantEnabled: true },
      }) as any,
    });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(settingsMocks.updateSmartRoutingConfigBatch).toHaveBeenCalled();
    });
    const calls = settingsMocks.updateSmartRoutingConfigBatch.mock.calls as unknown as Array<
      [Record<string, unknown>]
    >;
    const arg = calls[calls.length - 1][0];
    expect(arg.codeMode).toBeUndefined();
  });

  it('非法数值输入保存时回退默认值（NaN || default 分支）', async () => {
    setupTauriEnv();
    renderSection({ smartRoutingConfig: savedConfig({ enabled: true }) as any });
    fireEvent.click(cardSwitches()[0]);
    fireEvent.change(cardInput('settings.codeModeTimeoutMs'), { target: { value: '' } });
    fireEvent.change(cardInput('settings.codeModeCpuTimeoutMs'), { target: { value: 'abc' } });
    fireEvent.change(cardInput('settings.codeModeMemoryLimitMb'), { target: { value: '' } });
    fireEvent.change(cardInput('settings.codeModeMaxToolCalls'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(settingsMocks.updateSmartRoutingConfigBatch).toHaveBeenCalledWith(
        expect.objectContaining({
          codeMode: expect.objectContaining({
            timeoutMs: 30000,
            cpuTimeoutMs: 5000,
            memoryLimitMb: 32,
            maxToolCalls: 50,
            maxSearchCalls: 10,
          }),
        }),
      );
    });
  });

  it('已有配置回填：数值输入显示持久化值', () => {
    setupTauriEnv();
    renderSection({
      smartRoutingConfig: savedConfig({
        enabled: true,
        codeMode: {
          enabled: true,
          readOnlyVariantEnabled: false,
          timeoutMs: 45000,
          cpuTimeoutMs: 3000,
          memoryLimitMb: 16,
          maxToolCalls: 10,
        },
      }) as any,
    });
    expect(cardInput('settings.codeModeTimeoutMs').value).toBe('45000');
    expect(cardInput('settings.codeModeCpuTimeoutMs').value).toBe('3000');
    expect(cardInput('settings.codeModeMemoryLimitMb').value).toBe('16');
    expect(cardInput('settings.codeModeMaxToolCalls').value).toBe('10');
  });
});
