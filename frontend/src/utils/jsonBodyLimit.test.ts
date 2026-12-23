import { describe, expect, it } from 'vitest';
import {
  isValidJsonBodyLimit,
  parseJsonBodyLimitBytes,
  JSON_BODY_LIMIT_PATTERN,
} from './jsonBodyLimit';

describe('jsonBodyLimit (#1711)', () => {
  it('parses syntax and converts to bytes (floor for decimals)', () => {
    const cases: Array<[string, number | null]> = [
      ['1.5mb', 1572864],
      ['0.05gb', 53687091],
      ['1kb', 1024],
      ['1024', 1024],
      ['4096b', 4096],
      ['1.5MB', 1572864],
      [' 512kb ', 524288],
      ['abc', null],
      ['', null],
      ['-1kb', null],
      ['1e3mb', null],
      ['.5mb', null],
      ['+5kb', null],
    ];
    for (const [input, expected] of cases) {
      expect(parseJsonBodyLimitBytes(input)).toBe(expected);
    }
  });

  it('validates the 1kb–100mb range', () => {
    for (const ok of ['1kb', '100mb', '1.5mb', '0.05gb', '512kb']) {
      expect(isValidJsonBodyLimit(ok)).toBe(true);
    }
    for (const bad of ['0', '512', 'abc', '', '200mb', '1023b']) {
      expect(isValidJsonBodyLimit(bad)).toBe(false);
    }
  });

  it('exposes the pattern for component reuse', () => {
    expect(JSON_BODY_LIMIT_PATTERN.test('1.5mb')).toBe(true);
    expect(JSON_BODY_LIMIT_PATTERN.test('1e3mb')).toBe(false);
  });
});
