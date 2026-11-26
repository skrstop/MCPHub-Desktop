import { describe, it, expect } from 'vitest';
import {
  SERVER_TAG_MAX_LENGTH,
  normalizeTag,
  tagKey,
  getServerTagList,
  normalizeTags,
  serverHasTag,
  getServerTagOptions,
  buildTagFilterOptions,
  isTagCommitKey,
  shouldClearTagFilter,
} from './serverTags';
import type { Server } from '../types';

const server = (name: string, tags?: unknown): Server =>
  ({ name, status: 'connected', enabled: true, config: { tags } }) as unknown as Server;

describe('serverTags', () => {
  it('normalizes whitespace in a single tag', () => {
    expect(normalizeTag('  a   b  ')).toBe('a b');
  });

  it('builds a lowercase comparison key', () => {
    expect(tagKey('  Front-End ')).toBe('front-end');
  });

  it('reads only string entries from the config tag list', () => {
    expect(getServerTagList(server('a', ['x', 1, null, 'y']))).toEqual(['x', 'y']);
    expect(getServerTagList(server('a'))).toEqual([]);
    expect(getServerTagList(server('a', 'not-an-array'))).toEqual([]);
  });

  it('normalizeTags trims, collapses, drops empties and dedupes case-insensitively', () => {
    expect(normalizeTags(['  A ', 'a', '', 'b  c', 'B C'])).toEqual(['A', 'b c']);
    expect(normalizeTags(undefined)).toEqual([]);
    expect(normalizeTags([1 as unknown as string])).toEqual([]);
  });

  it('serverHasTag matches case-insensitively and empty key matches all', () => {
    expect(serverHasTag(server('a', ['Frontend']), 'frontend')).toBe(true);
    expect(serverHasTag(server('a', ['Frontend']), 'FRONTEND')).toBe(true);
    expect(serverHasTag(server('a', ['Frontend']), 'backend')).toBe(false);
    expect(serverHasTag(server('a'), '')).toBe(true);
    expect(serverHasTag(server('a'), 'frontend')).toBe(false);
  });

  it('getServerTagOptions counts and sorts case-insensitively', () => {
    const options = getServerTagOptions([server('a', ['b', 'A']), server('c', ['a'])]);
    expect(options).toEqual([
      { tag: 'A', count: 2 },
      { tag: 'b', count: 1 },
    ]);
  });

  it('buildTagFilterOptions keeps the selected tag visible with zero count', () => {
    const visible = [server('a', ['x'])];
    const all = [server('a', ['x']), server('b', ['gone'])];
    const options = buildTagFilterOptions(visible, all, 'gone');
    expect(options).toEqual([
      { value: 'x', label: 'x', count: 1 },
      { value: 'gone', label: 'gone', count: 0 },
    ]);
  });

  it('isTagCommitKey commits on Enter or comma only when not composing', () => {
    expect(isTagCommitKey('Enter', false)).toBe(true);
    expect(isTagCommitKey(',', false)).toBe(true);
    expect(isTagCommitKey('Enter', true)).toBe(false);
    expect(isTagCommitKey('a', false)).toBe(false);
  });

  it('shouldClearTagFilter only clears after load when the tag no longer exists', () => {
    const options = [{ tag: 'x', count: 1 }];
    expect(shouldClearTagFilter('y', true, options)).toBe(true);
    expect(shouldClearTagFilter('x', true, options)).toBe(false);
    expect(shouldClearTagFilter('y', false, options)).toBe(false);
    expect(shouldClearTagFilter('', true, options)).toBe(false);
  });

  it('exposes the origin tag length cap', () => {
    expect(SERVER_TAG_MAX_LENGTH).toBe(64);
  });
});

describe('buildTagFilterOptions fallback branches', () => {
  it('does not append a duplicate option when the selected tag is still visible', () => {
    const visible = [server('a', ['x'])];
    expect(buildTagFilterOptions(visible, visible, 'x')).toEqual([
      { value: 'x', label: 'x', count: 1 },
    ]);
  });

  it('falls back to the raw selected key when the tag is unknown in allServers', () => {
    const visible = [server('a', ['x'])];
    expect(buildTagFilterOptions(visible, [server('b', ['other'])], 'ghost')).toEqual([
      { value: 'x', label: 'x', count: 1 },
      { value: 'ghost', label: 'ghost', count: 0 },
    ]);
  });
});
