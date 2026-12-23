import { describe, expect, it } from 'vitest';
import { validatePasswordStrength } from './passwordValidation';

describe('validatePasswordStrength (#1693 ASCII punctuation)', () => {
  it('accepts passwords containing any ASCII punctuation', () => {
    // 全部 ≥8 字符（长度规则不动），唯一变量是特殊字符定义
    for (const ok of ['Abcd123!', 'Abcd123`', 'Abcd123~', 'Abcd123\\', 'Abcd123@']) {
      expect(validatePasswordStrength(ok).isValid).toBe(true);
    }
  });

  it('rejects passwords without an ASCII punctuation char', () => {
    for (const bad of ['Abcd1234', '密码abc123']) {
      expect(validatePasswordStrength(bad).errors).toContain('passwordRequireSpecial');
    }
  });

  it('rejects non-ASCII punctuation (old backend accepted these)', () => {
    for (const bad of ['Abcd123¥', 'Abcd123€', 'Abcd123　']) {
      expect(validatePasswordStrength(bad).errors).toContain('passwordRequireSpecial');
    }
  });
});
