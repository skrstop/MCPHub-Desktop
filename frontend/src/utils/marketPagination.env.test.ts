// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_MARKET_PER_PAGE, getInitialMarketPerPage, saveMarketPerPage } from './marketPagination';

describe('marketPagination default storage resolution', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('returns the default when window is unavailable', () => {
    vi.stubGlobal('window', undefined);
    expect(getInitialMarketPerPage()).toBe(DEFAULT_MARKET_PER_PAGE);
    expect(saveMarketPerPage(12)).toBe(12);
  });

  it('returns the default when accessing localStorage throws', () => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('storage blocked');
      },
    });
    expect(getInitialMarketPerPage()).toBe(DEFAULT_MARKET_PER_PAGE);
    expect(saveMarketPerPage(12)).toBe(12);
  });
});
