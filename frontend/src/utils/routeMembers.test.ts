import { describe, it, expect } from 'vitest';
import { isValidRouteKey, getInitialRouteKey } from './routeMembers';
import type { RouteValidationStatus } from '../types';

const status = (members: RouteValidationStatus['members'], defaultRoute?: string): RouteValidationStatus => ({
  status: 'ok',
  primary: 'eu',
  requireIdentical: true,
  ...(defaultRoute ? { defaultRoute } : {}),
  checkedAt: '2026-01-01T00:00:00Z',
  members,
});

describe('isValidRouteKey (#2014)', () => {
  it('accepts printable ASCII', () => {
    expect(isValidRouteKey('us-east')).toBe(true);
    expect(isValidRouteKey('eu 1')).toBe(true);
  });

  it('rejects non-ASCII and control characters', () => {
    expect(isValidRouteKey('欧')).toBe(false);
    expect(isValidRouteKey('a\tb')).toBe(false);
    expect(isValidRouteKey('')).toBe(false);
  });
});

describe('getInitialRouteKey (#2014)', () => {
  it('prefers the default route when callable', () => {
    const s = status(
      [
        { synonym: 'eu', serverName: 'eu', isPrimary: true, status: 'ok', checkedAt: 't' },
        { synonym: 'us', serverName: 'us', isPrimary: false, status: 'ok', checkedAt: 't' },
      ],
      'us',
    );
    expect(getInitialRouteKey(s)).toBe('us');
  });

  it('falls back to the primary member', () => {
    const s = status([
      { synonym: 'eu', serverName: 'eu', isPrimary: true, status: 'ok', checkedAt: 't' },
      { synonym: 'us', serverName: 'us', isPrimary: false, status: 'error', checkedAt: 't' },
    ]);
    expect(getInitialRouteKey(s)).toBe('eu');
  });

  it('falls back to the first callable member', () => {
    const s = status([
      { synonym: 'eu', serverName: 'eu', isPrimary: true, status: 'unavailable', checkedAt: 't' },
      { synonym: 'us', serverName: 'us', isPrimary: false, status: 'ok', checkedAt: 't' },
    ]);
    expect(getInitialRouteKey(s)).toBe('us');
  });

  it('returns empty when no member is callable', () => {
    const s = status([
      { synonym: 'eu', serverName: 'eu', isPrimary: true, status: 'unavailable', checkedAt: 't' },
    ]);
    expect(getInitialRouteKey(s)).toBe('');
  });

  it('handles a missing status', () => {
    expect(getInitialRouteKey(undefined)).toBe('');
  });
});
