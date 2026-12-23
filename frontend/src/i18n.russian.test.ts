/**
 * 俄语 locale 防回归（移植上游 tests/frontend/russianLocale.test.ts，53cd9dd1）。
 * 桌面差异：
 * - locales 路径用 import.meta.url 解析（vitest cwd 是 frontend，勿用 process.cwd()）；
 * - 用例②扫描根为 frontend/src，跳过含 extension.ts/extension.tsx 的目录（#1779）；
 *   桌面 i18n.completeness 仅扫单引号 t(，本文件按上游口径扫描；
 * - 用例③的 key 清单替换为 T7.4 的 28 键（上游清单里的 auth.user、api.errors.*、
 *   common.loading 等属其他任务卡，不列入、不顺手加键）。
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

type TranslationTree = { [key: string]: string | TranslationTree };

const LOCALES_DIR = path.resolve(new URL('.', import.meta.url).pathname, '..', '..', 'locales');

function flatten(tree: TranslationTree, prefix = ''): Record<string, string> {
  return Object.entries(tree).reduce<Record<string, string>>((result, [key, value]) => {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') {
      result[fullKey] = value;
    } else {
      Object.assign(result, flatten(value, fullKey));
    }
    return result;
  }, {});
}

const readLocale = (locale: string): TranslationTree =>
  JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, `${locale}.json`), 'utf8'));

// #1779：自包含前端扩展模块（目录内含 extension.ts/extension.tsx）整目录跳过
const isFrontendExtensionModule = (dir: string): boolean =>
  fs.existsSync(path.join(dir, 'extension.ts')) ||
  fs.existsSync(path.join(dir, 'extension.tsx'));

describe('Russian translations', () => {
  it('covers English keys and preserves interpolation variables', () => {
    const english = flatten(readLocale('en'));
    const russian = flatten(readLocale('ru'));

    for (const [key, value] of Object.entries(english)) {
      expect(Object.prototype.hasOwnProperty.call(russian, key)).toBe(true);
      expect((russian[key].match(/{{.*?}}/g) || []).sort()).toEqual(
        (value.match(/{{.*?}}/g) || []).sort(),
      );
      if (value) expect(russian[key]).toBeTruthy();
    }
  });

  it('resolves literal translation keys used by the frontend', () => {
    const root = path.resolve(new URL('.', import.meta.url).pathname, '..');
    const translations = flatten(readLocale('ru'));
    const missing: string[] = [];

    const scan = (directory: string) => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === 'node_modules' || entry.name === 'test') continue;
          if (isFrontendExtensionModule(file)) continue;
          scan(file);
        } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.(test|spec)\./.test(entry.name)) {
          const source = fs.readFileSync(file, 'utf8');
          const calls = source.matchAll(/\b(?:t|translate)\(\s*['"]([\w.-]+\.[\w.-]+)['"]/g);
          for (const [, key] of calls) {
            if (!Object.prototype.hasOwnProperty.call(translations, key) && !Object.prototype.hasOwnProperty.call(translations, `${key}_one`)) {
              missing.push(`${path.relative(root, file)}: ${key}`);
            }
          }
        }
      }
    };

    scan(path.join(root, 'src'));
    expect(missing).toEqual([]);
  });

  it('provides newly added messages in every supported locale', () => {
    const keys = [
      'common.countServer_one',
      'common.countServer_few',
      'common.countServer_many',
      'common.countServer_other',
      'common.countGroup_one',
      'common.countGroup_few',
      'common.countGroup_many',
      'common.countGroup_other',
      'common.countUser_one',
      'common.countUser_few',
      'common.countUser_many',
      'common.countUser_other',
      'common.countTool_one',
      'common.countTool_few',
      'common.countTool_many',
      'common.countTool_other',
      'common.countEntry_one',
      'common.countEntry_few',
      'common.countEntry_many',
      'common.countEntry_other',
      'common.changeLanguage',
      'common.moreActions',
      'settings.bearerKeyNamePlaceholder',
      'settings.toolResultCompressionAuto',
      'settings.toolResultCompressionLog',
      'settings.toolResultCompressionSearch',
      'settings.toolResultCompressionDiff',
      'settings.toolResultCompressionText',
    ];

    for (const locale of ['en', 'es', 'fr', 'ru', 'tr', 'vi', 'zh']) {
      const translations = flatten(readLocale(locale));
      for (const key of keys) {
        expect(translations[key]).toBeTruthy();
      }
    }
  });
});
