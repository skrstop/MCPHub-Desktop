import { describe, it, expect, vi, afterEach } from 'vitest';
import { languageOption } from './languageOption';

describe('languageOption', () => {
  afterEach(() => vi.restoreAllMocks());

  it('languageOption returns the native display name', () => {
    expect(languageOption('en').label).toBe('English');
  });

  it('languageOption keeps the code and a non-empty label', () => {
    const opt = languageOption('zh');
    expect(opt.code).toBe('zh');
    expect(opt.label.length).toBeGreaterThan(0);
  });

  // 无 Intl.DisplayNames 的运行时（老 WebView / 精简 JS 引擎）必须仍可切换语言：
  // 回退到 { code, label: code }，不能抛错、不能让语言列表渲染不出来。
  it('keeps the locale selectable without Intl.DisplayNames', () => {
    const original = Intl.DisplayNames;
    // @ts-expect-error —— 测试内故意摘掉该构造器，模拟不支持的运行时
    Intl.DisplayNames = undefined;
    try {
      expect(languageOption('pt-BR')).toEqual({ code: 'pt-BR', label: 'pt-BR' });
    } finally {
      // @ts-expect-error —— 还原只读属性同样需要抑制（卡内代码遗漏此行）
      Intl.DisplayNames = original; // 必须还原，否则污染同文件其它用例
    }
  });
});
