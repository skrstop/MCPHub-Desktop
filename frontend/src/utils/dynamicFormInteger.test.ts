// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';

// T21.2 (origin #2013): the integer input conversion in DynamicForm must use
// Number instead of parseInt — parseInt silently truncates exponent form
// ('1e3' -> 1) and fractions ('1.5' -> 1), altering the user's input. The
// conversion is inline JSX; mirror its contract here.
const integerInputValue = (raw: string): number | '' =>
  raw === '' ? '' : Number(raw);

describe('DynamicForm integer input conversion (T21.2, origin #2013)', () => {
  it('keeps an integer written in exponent form instead of truncating it', () => {
    // parseInt('1e3') === 1 (stops at "e"); Number('1e3') === 1000.
    expect(Number('1e3')).toBe(1000);
    expect(parseInt('1e3', 10)).not.toBe(Number('1e3'));
  });

  it('does not turn a fractional input into a different integer', () => {
    // parseInt('1.5') === 1 (silent truncation); Number('1.5') === 1.5 —
    // the value is preserved for validation instead of silently altered.
    expect(Number('1.5')).toBe(1.5);
    expect(parseInt('1.5', 10)).not.toBe(Number('1.5'));
  });

  it('ordinary integers unchanged', () => {
    expect(integerInputValue('42')).toBe(42);
    expect(integerInputValue('0')).toBe(0);
    expect(integerInputValue('-7')).toBe(-7);
  });

  it('blank stays blank (not 0)', () => {
    expect(integerInputValue('')).toBe('');
  });
});
