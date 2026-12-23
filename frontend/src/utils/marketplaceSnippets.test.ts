import { describe, expect, it } from 'vitest';
import {
  buildMarketplaceBlocks,
  isMarketplaceGroup,
  type ClientSnippetTarget,
} from '@/utils/mcpClientSnippets';
import { marketplaceBase } from '@/utils/marketplaceBase';

const market: NonNullable<ClientSnippetTarget['marketplace']> = {
  pluginName: 'g1',
  baseUrl: 'http://localhost:23333',
  groupId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
  header: 'Authorization',
  bearerEnabled: true,
};

describe('isMarketplaceGroup', () => {
  it('accepts UUID ids only', () => {
    expect(isMarketplaceGroup('a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d')).toBe(true);
    expect(isMarketplaceGroup('GroupA')).toBe(false);
    expect(isMarketplaceGroup('a1b2c3d4e5f6-4a7b-8c9d-0e1f2a3b4c5d')).toBe(false);
  });
});

describe('marketplaceBase', () => {
  it('normalizes https and loopback http, strips trailing slashes', () => {
    expect(marketplaceBase('https://hub.example.com/')).toBe('https://hub.example.com');
    expect(marketplaceBase('http://localhost:23333/')).toBe('http://localhost:23333');
  });
  it('rejects unsafe inputs', () => {
    expect(marketplaceBase(undefined)).toBeUndefined();
    expect(marketplaceBase('https://h.example.com/?a=1')).toBeUndefined();
    expect(marketplaceBase('https://u:p@h.example.com')).toBeUndefined();
    expect(marketplaceBase('http://h.example.com')).toBeUndefined();
    expect(marketplaceBase('https://169.254.1.1')).toBeUndefined();
    expect(marketplaceBase('https://metadata.google.internal')).toBeUndefined();
  });
});

describe('buildMarketplaceBlocks', () => {
  it('emits marketplace + install blocks for a ready target', () => {
    const blocks = buildMarketplaceBlocks(market);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].kind).toBe('marketplace');
    const parsed = JSON.parse(blocks[0].text);
    expect(
      parsed.extraKnownMarketplaces.mcphub.source.url,
    ).toBe('http://localhost:23333/plugins/claude/marketplace.json');
    expect(parsed.extraKnownMarketplaces.mcphub.source.headers.Authorization).toBe('******');
    expect(blocks[1]).toEqual({
      kind: 'install',
      text: 'claude plugin install g1@mcphub',
    });
  });

  it('returns no blocks when bearer auth is off or base is invalid', () => {
    expect(buildMarketplaceBlocks({ ...market, bearerEnabled: false })).toEqual([]);
    expect(buildMarketplaceBlocks({ ...market, baseUrl: '' })).toEqual([]);
    expect(
      buildMarketplaceBlocks({ ...market, groupId: 'not-a-uuid' }),
    ).toEqual([]);
  });
});
