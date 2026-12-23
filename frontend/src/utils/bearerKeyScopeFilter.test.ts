import { describe, expect, it, vi } from 'vitest';
import type { BearerKey, User } from '@/types';
import {
  filterBearerKeysByScopeFilter,
  getBearerKeyScopeFilterOptions,
} from './bearerKeyScopeFilter';

const t = ((key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key) as unknown as import('i18next').TFunction;

const key = (over: Partial<BearerKey>): BearerKey => over as BearerKey;

describe('getBearerKeyScopeFilterOptions', () => {
  it('always offers All and uses translator defaults', () => {
    expect(getBearerKeyScopeFilterOptions(t, [])).toEqual([
      { value: 'all', label: 'All' },
    ]);
  });

  it('adds System-level when a system key exists', () => {
    const keys = [key({ kind: 'system' }), key({ kind: 'user', owner: 'alice' })];
    expect(getBearerKeyScopeFilterOptions(t, keys)).toEqual([
      { value: 'all', label: 'All' },
      { value: 'system', label: 'System-level' },
      { value: 'user:alice', label: 'User-level · alice' },
    ]);
  });

  it('omits System-level when only user keys exist', () => {
    const keys = [key({ kind: 'user', owner: 'bob' })];
    expect(getBearerKeyScopeFilterOptions(t, keys).map((o) => o.value)).toEqual([
      'all',
      'user:bob',
    ]);
  });

  it('sorts unknown owners alphabetically via localeCompare', () => {
    const keys = [
      key({ kind: 'user', owner: 'zed' }),
      key({ kind: 'user', owner: 'amy' }),
    ];
    expect(getBearerKeyScopeFilterOptions(t, keys).map((o) => o.value)).toEqual([
      'all',
      'user:amy',
      'user:zed',
    ]);
  });

  it('moves unknown owners after known ones (comparator right-known path)', () => {
    const keys = [
      key({ kind: 'user', owner: 'amy' }),
      key({ kind: 'user', owner: 'zed' }),
    ];
    const users = [{ username: 'amy' } as User];
    expect(getBearerKeyScopeFilterOptions(t, keys, users).map((o) => o.value)).toEqual([
      'all',
      'user:amy',
      'user:zed',
    ]);
  });

  it('sorts known owners alphabetically among themselves', () => {
    const keys = [
      key({ kind: 'user', owner: 'zoe' }),
      key({ kind: 'user', owner: 'al' }),
    ];
    const users = [{ username: 'zoe' } as User, { username: 'al' } as User];
    expect(getBearerKeyScopeFilterOptions(t, keys, users).map((o) => o.value)).toEqual([
      'all',
      'user:al',
      'user:zoe',
    ]);
  });

  it('sorts known users first, then alphabetically; trims and dedupes owners', () => {
    const keys = [
      key({ kind: 'user', owner: ' zed ' }),
      key({ kind: 'user', owner: 'zed' }),
      key({ kind: 'user', owner: 'amy' }),
      key({ kind: 'user', owner: '  ' }),
      key({ kind: 'user', owner: 42 as unknown as string }),
      key({ kind: 'system' }),
    ];
    const users = [{ username: 'amy' } as User];
    expect(getBearerKeyScopeFilterOptions(t, keys, users).map((o) => o.value)).toEqual([
      'all',
      'system',
      'user:amy',
      'user:zed',
    ]);
  });
});

describe('filterBearerKeysByScopeFilter', () => {
  const keys = [
    key({ id: 'k1', kind: 'system' }),
    key({ id: 'k2', kind: 'user', owner: 'alice' }),
    key({ id: 'k3', kind: 'user', owner: 'bob' }),
  ];

  it('returns everything for "all"', () => {
    expect(filterBearerKeysByScopeFilter(keys, 'all')).toEqual(keys);
  });

  it('returns only system keys for "system"', () => {
    expect(filterBearerKeysByScopeFilter(keys, 'system')).toEqual([keys[0]]);
  });

  it('returns only the named owner’s user keys', () => {
    expect(filterBearerKeysByScopeFilter(keys, 'user:alice')).toEqual([keys[1]]);
    expect(filterBearerKeysByScopeFilter(keys, 'user:nobody')).toEqual([]);
  });
});
