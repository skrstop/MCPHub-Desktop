import type { BearerKey } from '@/types';

// Origin #1580 parity (frontend/src/utils/bearerKeyExpiry.ts). The sort
// helpers are omitted — the desktop key table has no column sorting UI.

export const BEARER_KEY_MIN_EXPIRES_IN_DAYS = 1;
export const BEARER_KEY_MAX_EXPIRES_IN_DAYS = 3650;
export const BEARER_KEY_EXPIRY_WARNING_DAYS = 7;

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

export interface BearerKeyExpiryState {
  expired: boolean;
  expiringSoon: boolean;
  daysRemaining: number | null;
  expiresAtMs: number | null;
}

export const getBearerKeyExpiryState = (
  key: Pick<BearerKey, 'enabled' | 'expiresAt'>,
  now: Date = new Date(),
): BearerKeyExpiryState => {
  const nowMs = now.getTime();
  const parsed = key.expiresAt ? Date.parse(key.expiresAt) : Number.NaN;
  const expiresAtMs = Number.isNaN(parsed) ? null : parsed;

  if (expiresAtMs === null) {
    return { expired: false, expiringSoon: false, daysRemaining: null, expiresAtMs: null };
  }

  const remainingMs = expiresAtMs - nowMs;
  if (remainingMs <= 0) {
    return { expired: true, expiringSoon: false, daysRemaining: 0, expiresAtMs };
  }

  const daysRemaining = Math.max(1, Math.ceil(remainingMs / MS_PER_DAY));
  const expiringSoon = key.enabled && daysRemaining <= BEARER_KEY_EXPIRY_WARNING_DAYS;

  return { expired: false, expiringSoon, daysRemaining, expiresAtMs };
};

export const formatBearerKeyLastUsed = (
  lastUsedAt: string | null | undefined,
  t: (key: string, options?: Record<string, unknown>) => string,
  locale?: string,
  now: Date = new Date(),
): string => {
  if (!lastUsedAt) {
    return t('settings.bearerKeyLastUsedNever');
  }
  const ms = Date.parse(lastUsedAt);
  if (Number.isNaN(ms)) {
    return t('settings.bearerKeyLastUsedNever');
  }

  const diffMs = Math.max(0, now.getTime() - ms);
  if (diffMs < MS_PER_MINUTE) {
    return t('settings.bearerKeyLastUsedJustNow');
  }
  if (diffMs < MS_PER_HOUR) {
    const minutes = Math.floor(diffMs / MS_PER_MINUTE);
    return t('settings.bearerKeyLastUsedMinutesAgo', { count: minutes });
  }
  if (diffMs < MS_PER_DAY) {
    const hours = Math.floor(diffMs / MS_PER_HOUR);
    return t('settings.bearerKeyLastUsedHoursAgo', { count: hours });
  }
  const days = Math.floor(diffMs / MS_PER_DAY);
  if (days < 30) {
    return t('settings.bearerKeyLastUsedDaysAgo', { count: days });
  }
  return new Date(ms).toLocaleDateString(locale || undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
};

export const validateExpiresInDaysInput = (raw: string): number | null => {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const parsed = Number(trimmed);
  if (
    !Number.isInteger(parsed) ||
    parsed < BEARER_KEY_MIN_EXPIRES_IN_DAYS ||
    parsed > BEARER_KEY_MAX_EXPIRES_IN_DAYS
  ) {
    return Number.NaN;
  }
  return parsed;
};
