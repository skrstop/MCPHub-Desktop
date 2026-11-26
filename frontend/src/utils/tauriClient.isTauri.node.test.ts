// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { isTauri } from './tauriClient';

describe('isTauri (node: no window)', () => {
  it('is false when window is undefined', () => {
    expect(isTauri()).toBe(false);
  });
});
