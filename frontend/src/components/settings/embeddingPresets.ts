/**
 * Embedding provider presets and form-value parse helpers shared by the
 * Smart Routing section (extracted from SettingsPage).
 */

export function getDefaultTokenLimitForUI(model: string): number {
  const lower = model.toLowerCase();
  const MODEL_LIMITS: Array<[string, number]> = [
    ['text-embedding-3-small', 8191],
    ['text-embedding-3-large', 8191],
    ['text-embedding-ada-002', 8191],
    ['gemini-embedding-001', 2048],
    ['bge-m3', 8192],
  ];
  for (const [pattern, limit] of MODEL_LIMITS) {
    if (lower.includes(pattern)) return limit;
  }
  if (lower.includes('bge')) return 512;
  return 512;
}

export type EmbeddingProviderPresetId = 'openai' | 'openrouter' | 'siliconflow' | 'gemini' | 'custom';

export const EMBEDDING_PROVIDER_PRESETS: Record<
  EmbeddingProviderPresetId,
  { baseUrl?: string; model?: string }
> = {
  openai: {
    baseUrl: 'https://api.openai.com/v1',
    model: 'text-embedding-3-small',
  },
  openrouter: {
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'baai/bge-m3',
  },
  siliconflow: {
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'BAAI/bge-m3',
  },
  gemini: {
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-embedding-001',
  },
  custom: {},
};

export function getEmbeddingProviderPresetId(
  baseUrl: string,
  model: string,
): EmbeddingProviderPresetId {
  const normalizedBaseUrl = baseUrl.trim().replace(/\/+$/, '').toLowerCase();
  const normalizedModel = model.trim().toLowerCase();

  for (const [id, preset] of Object.entries(EMBEDDING_PROVIDER_PRESETS) as Array<
    [EmbeddingProviderPresetId, (typeof EMBEDDING_PROVIDER_PRESETS)[EmbeddingProviderPresetId]]
  >) {
    if (
      id !== 'custom' &&
      normalizedBaseUrl === preset.baseUrl?.replace(/\/+$/, '').toLowerCase() &&
      normalizedModel === preset.model?.toLowerCase()
    ) {
      return id;
    }
  }

  return 'custom';
}

/**
 * Parses embeddingMaxTokens from form input string.
 * Returns the parsed value if it differs from current value, otherwise undefined (no update needed).
 * - Empty string or whitespace → null (clear override)
 * - Valid number string → parsed number
 * - Invalid input or unchanged value → undefined
 */
export function parseEmbeddingMaxTokensForUpdate(
  rawValue: string,
  currentValue: number | null | undefined,
): number | null | undefined {
  const trimmed = rawValue.trim();
  const parsed = trimmed ? parseInt(trimmed, 10) : NaN;
  const result = trimmed && !isNaN(parsed) ? parsed : null;
  const current = currentValue ?? null;
  return result !== current ? result : undefined;
}

export function parseEmbeddingDimensionsForUpdate(
  rawValue: string,
  currentValue: number | null | undefined,
): number | null | undefined {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return currentValue == null ? undefined : null;
  }

  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return undefined;
  }

  return parsed !== currentValue ? parsed : undefined;
}

/**
 * Parses an optional search setting (similarity threshold, full-schema top N).
 * Empty clears it back to the default (null), a value `parse` accepts is sent
 * as a number, and anything else or an unchanged value sends nothing.
 */
export function parseOptionalSearchSettingForUpdate(
  rawValue: string,
  currentValue: number | null | undefined,
  parse: (value: number) => boolean,
): number | null | undefined {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return currentValue == null ? undefined : null;
  }

  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || !parse(parsed)) {
    return undefined;
  }

  return parsed !== currentValue ? parsed : undefined;
}

export const isSimilarityThreshold = (value: number) => value >= 0 && value <= 1;
export const isFullSchemaTopN = (value: number) => Number.isInteger(value) && value >= 0;
export function parseBasePacingDelayForUpdate(
  rawValue: string,
  currentValue: number | null | undefined,
): number | null | undefined {
  const trimmed = rawValue.trim();
  const parsed = trimmed ? parseInt(trimmed, 10) : NaN;
  const result = trimmed && !isNaN(parsed) && parsed >= 0 ? parsed : null;
  const current = currentValue ?? null;
  return result !== current ? result : undefined;
}
