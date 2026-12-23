import { describe, it, expect } from 'vitest';
import { findUnsafeIntegerLiterals } from './bigNumberWarning';

describe('findUnsafeIntegerLiterals (T3.8, 定案 A)', () => {
  it.each([
    ['{"a": 9007199254740993}', ['9007199254740993'], '2^53+1 命中'],
    ['{"a": 9007199254740992}', [], '恰 2^53 不命中'],
    ['{"a": 1.5, "b": 1e3}', [], '小数/指数组成段不算整数字面量'],
    ['{"a": "9007199254740993"}', [], '字符串内数字不命中'],
    ['{"a": -9007199254740993}', ['-9007199254740993'], '负字面量按绝对值命中'],
    ['{"a": 1e9007199254740993}', [], '指数尾不命中（lookbehind 含 eE）'],
    ['{"a": 9007199254740993, "b": -9007199254740995}', ['9007199254740993', '-9007199254740995'], '多命中收集'],
  ])('%s → %j (%s)', (input, expected) => {
    expect(findUnsafeIntegerLiterals(input)).toEqual(expected);
  });
});
