import { describe, expect, it } from 'vitest';
import {
  formatBearerKeyLastUsed,
  getBearerKeyExpiryState,
  validateExpiresInDaysInput,
} from './bearerKeyExpiry';
import type { BearerKey } from '@/types';

const baseKey = (overrides: Partial<BearerKey>): BearerKey => ({
  id: 'id-1',
  name: 'key',
  token: 'mcphub_ab...cd',
  enabled: true,
  kind: 'system',
  accessType: 'all',
  ...overrides,
});

describe('bearerKeyExpiry helpers (origin #1580 parity)', () => {
  const now = new Date('2026-11-27T12:00:00.000Z');

  it('computes active, 7-day warning, expired, and disabled states accurately', () => {
    expect(getBearerKeyExpiryState(baseKey({}), now)).toMatchObject({
      expired: false,
      expiringSoon: false,
      daysRemaining: null,
    });

    expect(
      getBearerKeyExpiryState(baseKey({ expiresAt: '2026-11-27T12:00:00.000Z' }), now),
    ).toMatchObject({
      expired: true,
      expiringSoon: false,
      daysRemaining: 0,
    });

    // Exactly 7 days left -> warning
    expect(
      getBearerKeyExpiryState(baseKey({ expiresAt: '2026-12-04T12:00:00.000Z' }), now),
    ).toMatchObject({
      expired: false,
      expiringSoon: true,
      daysRemaining: 7,
    });

    // 8 days left -> active without warning
    expect(
      getBearerKeyExpiryState(baseKey({ expiresAt: '2026-12-05T12:00:00.000Z' }), now),
    ).toMatchObject({
      expired: false,
      expiringSoon: false,
      daysRemaining: 8,
    });

    // Disabled key with future expiry does not warn
    expect(
      getBearerKeyExpiryState(
        baseKey({ enabled: false, expiresAt: '2026-11-30T12:00:00.000Z' }),
        now,
      ),
    ).toMatchObject({
      expired: false,
      expiringSoon: false,
      daysRemaining: 3,
    });
  });

  it('formats lastUsedAt and validates expiresInDays input', () => {
    const t = ((key: string, opts?: Record<string, unknown>) =>
      opts?.count !== undefined ? `${key}:${opts.count}` : key) as unknown as import('i18next').TFunction;
    expect(formatBearerKeyLastUsed(null, t, 'en', now)).toBe('settings.bearerKeyLastUsedNever');
    expect(formatBearerKeyLastUsed('2026-11-27T11:59:30.000Z', t, 'en', now)).toBe(
      'settings.bearerKeyLastUsedJustNow',
    );
    expect(formatBearerKeyLastUsed('2026-11-27T11:50:00.000Z', t, 'en', now)).toBe(
      'settings.bearerKeyLastUsedMinutesAgo:10',
    );

    expect(validateExpiresInDaysInput('')).toBeNull();
    expect(validateExpiresInDaysInput('30')).toBe(30);
    expect(Number.isNaN(validateExpiresInDaysInput('0'))).toBe(true);
    expect(Number.isNaN(validateExpiresInDaysInput('3651'))).toBe(true);
    expect(Number.isNaN(validateExpiresInDaysInput('2.5'))).toBe(true);
  });
});
