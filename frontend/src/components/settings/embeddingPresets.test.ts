import { describe, it, expect } from 'vitest';
import {
  EMBEDDING_PROVIDER_PRESETS,
  getDefaultTokenLimitForUI,
  parseEmbeddingDimensionsForUpdate,
  parseOptionalSearchSettingForUpdate,
  parseEmbeddingMaxTokensForUpdate,
  parseBasePacingDelayForUpdate,
  getEmbeddingProviderPresetId,
  isSimilarityThreshold,
  isFullSchemaTopN,
} from './embeddingPresets';

describe('embeddingPresets', () => {
  it('预设表包含五个预设且 custom 为空', () => {
    expect(Object.keys(EMBEDDING_PROVIDER_PRESETS)).toEqual([
      'openai',
      'openrouter',
      'siliconflow',
      'gemini',
      'custom',
    ]);
    expect(EMBEDDING_PROVIDER_PRESETS.custom).toEqual({});
  });

  it('getDefaultTokenLimitForUI 按模型回退默认值', () => {
    expect(getDefaultTokenLimitForUI('text-embedding-3-small')).toBe(8191);
    expect(getDefaultTokenLimitForUI('gemini-embedding-001')).toBe(2048);
    expect(getDefaultTokenLimitForUI('bge-m3')).toBe(8192);
    expect(getDefaultTokenLimitForUI('bge-large-zh')).toBe(512);
    expect(getDefaultTokenLimitForUI('unknown-model')).toBe(512);
  });

  it('getEmbeddingProviderPresetId 按 baseUrl/model 反查预设或 custom', () => {
    expect(
      getEmbeddingProviderPresetId(
        'https://api.openai.com/v1/',
        'text-embedding-3-small',
      ),
    ).toBe('openai');
    expect(getEmbeddingProviderPresetId('https://other', 'other-model')).toBe('custom');
  });

  it('parseEmbeddingDimensionsForUpdate：空串清除、非法/非正整数跳过、变更返回新值、未变返回 undefined', () => {
    expect(parseEmbeddingDimensionsForUpdate('', 768)).toBeNull();
    expect(parseEmbeddingDimensionsForUpdate('abc', 768)).toBeUndefined();
    expect(parseEmbeddingDimensionsForUpdate('-5', 768)).toBeUndefined();
    expect(parseEmbeddingDimensionsForUpdate('1.5', 768)).toBeUndefined();
    expect(parseEmbeddingDimensionsForUpdate('1024', 768)).toBe(1024);
    expect(parseEmbeddingDimensionsForUpdate('768', 768)).toBeUndefined();
  });

  it('parseOptionalSearchSettingForUpdate：空串清除、非法跳过、变更返回、未变 undefined', () => {
    expect(parseOptionalSearchSettingForUpdate('', 5, (n) => n > 0)).toBeNull();
    expect(parseOptionalSearchSettingForUpdate('abc', 5, (n) => n > 0)).toBeUndefined();
    expect(parseOptionalSearchSettingForUpdate('-1', 5, (n) => n > 0)).toBeUndefined();
    expect(parseOptionalSearchSettingForUpdate('10', 5, (n) => n > 0)).toBe(10);
    expect(parseOptionalSearchSettingForUpdate('5', 5, (n) => n > 0)).toBeUndefined();
  });

  it('parseEmbeddingMaxTokensForUpdate：空串清除、非法/越界跳过、变更返回、未变 undefined', () => {
    expect(parseEmbeddingMaxTokensForUpdate('', 2000)).toBeNull();
    expect(parseEmbeddingMaxTokensForUpdate('abc', 2000)).toBeNull(); // 非法→null（清除）
    expect(parseEmbeddingMaxTokensForUpdate('0', 2000)).toBe(0); // 0 合法
    expect(parseEmbeddingMaxTokensForUpdate('4096', 2000)).toBe(4096);
    expect(parseEmbeddingMaxTokensForUpdate('2000', 2000)).toBeUndefined();
  });

  it('parseBasePacingDelayForUpdate：空串清除、非法/负数跳过、变更返回、未变 undefined', () => {
    expect(parseBasePacingDelayForUpdate('', 100)).toBeNull();
    expect(parseBasePacingDelayForUpdate('abc', 100)).toBeNull(); // 非法→null（清除）
    expect(parseBasePacingDelayForUpdate('-1', 100)).toBeNull(); // 负数→null（清除）
    expect(parseBasePacingDelayForUpdate('200', 100)).toBe(200);
    expect(parseBasePacingDelayForUpdate('100', 100)).toBeUndefined();
  });

  it('阈值谓词', () => {
    expect(isSimilarityThreshold(0)).toBe(true);
    expect(isSimilarityThreshold(1)).toBe(true);
    expect(isSimilarityThreshold(1.5)).toBe(false);
    expect(isFullSchemaTopN(0)).toBe(true);
    expect(isFullSchemaTopN(1.5)).toBe(false);
    expect(isFullSchemaTopN(-1)).toBe(false);
  });
});
