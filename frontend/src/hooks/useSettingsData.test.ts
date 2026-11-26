// @vitest-environment jsdom
// @vitest-environment jsdom
import '@/test/settingsTestSetup';
import { describe, it, expect } from 'vitest';
import { useSettingsData } from './useSettingsData';
import { settingsState } from '@/test/settingsTestSetup';

describe('useSettingsData', () => {
  it('透传 useSettings 的返回值', () => {
    expect(useSettingsData()).toBe(settingsState);
  });
});
