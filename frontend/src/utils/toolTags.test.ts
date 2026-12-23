import { describe, expect, it } from 'vitest';
import { addToolTag, removeToolTag } from './toolTags';
import { SERVER_TAG_MAX_LENGTH } from './serverTags';

// 上游 #1753 tests/frontend/toolTags.test.ts parity（桌面 vitest 形态）。
describe('toolTags utilities', () => {
  it('adds normalized tool tags and rejects duplicates against inherited server tags', () => {
    expect(addToolTag([], ['Sales', 'erp'], '  sales  ')).toEqual({
      status: 'inherited',
      tag: 'sales',
    });

    expect(addToolTag(['ReadOnly'], ['Sales'], '  readonly ')).toEqual({
      status: 'duplicate',
      tag: 'readonly',
    });

    expect(addToolTag(['ReadOnly'], ['Sales'], '  billing , sales , export ')).toEqual({
      status: 'added',
      tags: ['ReadOnly', 'billing', 'export'],
      skippedInherited: ['sales'],
    });
  });

  it('rejects empty and over-limit tool tags', () => {
    expect(addToolTag([], [], '   ,  ')).toEqual({ status: 'empty' });
    const tooLong = 't'.repeat(SERVER_TAG_MAX_LENGTH + 1);
    expect(addToolTag([], [], tooLong)).toEqual({ status: 'too_long', tag: tooLong });
  });

  it('removes tool-own tags case-insensitively', () => {
    expect(removeToolTag(['ReadOnly', 'Export'], 'readonly')).toEqual(['Export']);
  });
});
