import { describe, expect, it } from 'vitest';
import { slugifyServerName } from './serverName';

// 上游 #1915 前端半：slug 塌缩为 dot-only 时回退 'server'。
describe('slugifyServerName', () => {
  it('falls back to "server" for an empty result', () => {
    expect(slugifyServerName('///')).toBe('server');
  });

  it('falls back to "server" when slugification collapses to "."', () => {
    for (const input of ['.', '..', '...', '/../', '---.---']) {
      expect(slugifyServerName(input)).toBe('server');
    }
  });

  it('keeps normal names', () => {
    expect(slugifyServerName('io.github.user/weather')).toBe('io.github.user-weather');
    expect(slugifyServerName('my-server')).toBe('my-server');
  });
});
