/**
 * i18n 完整性防回归：源码里所有 t('literal.key') 引用必须在 8 种语言中都有
 * 文案。文案缺失（界面出现原始 key）的问题反复出现过多次——此测试一次性锁死。
 *
 * 覆盖不到的两情况（有意为之）：
 * - 动态 key（t(variable)）：改用字面量或在下方 knownDynamicKeys 里登记；
 * - test/ 目录与 *.test.* 文件不参与扫描。
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import en from '../../locales/en.json';
import zh from '../../locales/zh.json';
import es from '../../locales/es.json';
import fr from '../../locales/fr.json';
import tr from '../../locales/tr.json';
import vi from '../../locales/vi.json';
import ru from '../../locales/ru.json';
import ptBr from '../../locales/pt-BR.json';
import uk from '../../locales/uk.json';
import ar from '../../locales/ar.json';

const LOCALES: Record<string, Record<string, unknown>> = { en, zh, es, fr, tr, vi, ru, 'pt-BR': ptBr, uk, ar };
const SRC_DIR = path.resolve(new URL('.', import.meta.url).pathname, '..');

// #1779：自包含前端扩展模块（目录内含 extension.ts/extension.tsx）整目录跳过
const isFrontendExtensionModule = (dir: string): boolean =>
  fs.existsSync(path.join(dir, 'extension.ts')) ||
  fs.existsSync(path.join(dir, 'extension.tsx'));

function collectFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'test') continue;
      if (isFrontendExtensionModule(p)) continue;
      collectFiles(p, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.includes('.test.')) {
      out.push(p);
    }
  }
  return out;
}

function resolveKey(obj: unknown, key: string): unknown {
  let cur: unknown = obj;
  for (const part of key.split('.')) {
    if (cur && typeof cur === 'object' && part in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return cur;
}

describe('i18n 完整性', () => {
  const keys = new Map<string, string>();
  for (const f of collectFiles(SRC_DIR)) {
    const s = fs.readFileSync(f, 'utf-8');
    for (const m of s.matchAll(/(?:[^a-zA-Z0-9_.])t\(\s*'([a-zA-Z][a-zA-Z0-9_.]*)'/g)) {
      if (!keys.has(m[1])) keys.set(m[1], path.relative(SRC_DIR, f));
    }
  }

  it('扫描到足够多的 key（防扫描器失效）', () => {
    expect(keys.size).toBeGreaterThan(500);
  });

  it('源码引用的每个 t() key 在 8 种语言中都有文案', () => {
    const missing: string[] = [];
    for (const [key, file] of keys) {
      for (const [lang, locale] of Object.entries(LOCALES)) {
        // count 参数会触发 i18next 复数查找（key_one/_other），基础 key 必须存在，
        // 复数变体缺失时 i18next 自动回退到基础 key。
        if (typeof resolveKey(locale, key) !== 'string') {
          missing.push(`${lang}: ${key} (${file})`);
        }
      }
    }
    expect(missing, `missing i18n keys:\n${missing.join('\n')}`).toEqual([]);
  });

  // T8.3：graphql 34 键显式断言（不依赖扫描器；未以单引号字面量引用的键
  // 不在扫描面内，扫不到即无人把关）。
  const GRAPHQL_KEYS = [
    'server.typeGraphql', 'server.typeGraphqlHint',
    'server.validationGraphQLEndpointRequired', 'server.validationGraphQLRootRequired',
    'server.validationGraphQLSchemaPathRequired', 'server.validationGraphQLSchemaRequired',
    'server.validationGraphQLOperationsRequired', 'server.validationGraphQLOperationRequired',
    'server.validationGraphQLOperationPathRequired', 'server.graphqlLocalFilesRequireAdmin',
    'server.graphql.endpoint', 'server.graphql.inputMode', 'server.graphql.inputModeInline',
    'server.graphql.inputModePath', 'server.graphql.root', 'server.graphql.rootHelp',
    'server.graphql.schema', 'server.graphql.schemaHelp', 'server.graphql.schemaPath',
    'server.graphql.operations', 'server.graphql.operationsHelp', 'server.graphql.addOperation',
    'server.graphql.removeOperation', 'server.graphql.operationLabel', 'server.graphql.operationDocument',
    'server.graphql.operationPath', 'server.graphql.operationDescription',
    'server.graphql.operationDescriptionPlaceholder', 'server.graphql.localFilesRequireAdmin',
    'server.graphql.security', 'server.graphql.statsMeasuring', 'server.graphql.statsSummary',
    'server.graphql.statsWarning', 'server.graphql.statsUnavailable',
  ];
  const placeholders = (s: string): string[] => s.match(/\{\{\w+\}\}/g) ?? [];

  it('graphql 34 键全 locale 集齐且插值一致', () => {
    expect(GRAPHQL_KEYS).toHaveLength(34);
    for (const [lang, locale] of Object.entries(LOCALES)) {
      for (const key of GRAPHQL_KEYS) {
        const v = resolveKey(locale, key);
        expect(typeof v, `${lang} 缺 ${key}`).toBe('string');
        expect(v as string, `${lang} ${key} 空串`).not.toBe('');
        expect(placeholders(v as string), `${lang} ${key} 插值与 en 不一致`)
          .toEqual(placeholders(resolveKey(LOCALES.en, key) as string));
      }
    }
  });
});
