/**
 * T11.10（上游 #1802）RTL 防回归（D7 定案）：
 * ① ar 激活时 <html dir="rtl">（languageChanged handler 生效）；
 * ② RTL 语义关键面白名单——上游 9 处 className 镜像 8 处 + index.css 逻辑属性 + :lang(ar) 块；
 * ③ i18n.dir 对 ar 返回 rtl。
 * 桌面差异：vitest 全局 environment 为 node，无 DOM——languageChanged handler
 * 写 document.documentElement，故先挂最小桩再动态 import i18n。
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const htmlStub = { lang: '', dir: '' };
(globalThis as unknown as { document: unknown }).document = {
  documentElement: htmlStub,
  cookie: '',
};
// LanguageDetector 在 node 环境读 window/navigator，补最小桩。
Object.defineProperty(globalThis, 'navigator', {
  value: { language: 'en', languages: ['en'] },
  configurable: true,
});

const i18n = (await import('./i18n')).default;

const SRC_DIR = path.resolve(new URL('.', import.meta.url).pathname);

function read(rel: string): string {
  return fs.readFileSync(path.join(SRC_DIR, rel), 'utf-8');
}

describe('i18n RTL（T11.10 / 上游 #1802）', () => {
  it('支持语言共 10 种且含 ar', () => {
    const langs = (i18n.options.supportedLngs as readonly string[] | undefined)?.filter((l) => l !== 'cimode') ?? [];
    expect(langs).toContain('ar');
    expect(langs).toHaveLength(10);
  });

  it('i18n.dir：ar 为 rtl，其余为 ltr', () => {
    expect(i18n.dir('ar')).toBe('rtl');
    for (const lng of ['en', 'zh', 'es', 'fr', 'tr', 'vi', 'ru', 'pt-BR', 'uk']) {
      expect(i18n.dir(lng)).toBe('ltr');
    }
  });

  it('languageChanged handler：ar 激活时 <html dir="rtl">，切回 en 恢复 ltr', async () => {
    await i18n.changeLanguage('ar');
    expect(htmlStub.lang).toBe('ar');
    expect(htmlStub.dir).toBe('rtl');
    await i18n.changeLanguage('en');
    expect(htmlStub.dir).toBe('ltr');
  });

  it('RTL 语义关键面白名单：className 镜像 8 处存在', () => {
    // Header（1）+ Sidebar（3）+ LanguageSwitch（1）+ UserProfileMenu（2）+ LoginPage（1）
    expect(read('components/layout/Header.tsx')).toContain('ms-auto flex items-center gap-1 shrink-0');
    const sidebar = read('components/layout/Sidebar.tsx');
    expect(sidebar).toContain('border-e border-[var(--hub-line)]');
    expect(sidebar).toContain('fixed inset-y-0 start-0 z-40');
    expect(sidebar).toContain('rtl:max-md:translate-x-full');
    expect(read('components/ui/LanguageSwitch.tsx')).toContain('absolute end-0 mt-2');
    const profile = read('components/ui/UserProfileMenu.tsx');
    expect(profile).toContain('bottom-full start-0 mb-1.5');
    expect(profile).toContain('ms-auto block h-2 w-2');
    expect(read('pages/LoginPage.tsx')).toContain('absolute top-3 end-4');
  });

  it('index.css：逻辑属性 3 处 + text-align: start + :lang(ar) 块', () => {
    const css = read('index.css');
    expect(css).toContain('border-inline-end: 1px solid var(--hub-line)');
    expect(css).toContain('border-inline-start: 1px solid var(--hub-line)');
    expect(css).toContain('border-inline-end: 0;');
    expect(css).toContain('text-align: start;');
    expect(css).toContain(':lang(ar)');
  });
});
