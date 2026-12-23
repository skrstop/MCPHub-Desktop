/**
 * 计数复数标签防回归（移植上游 tests/frontend/countLocales.test.ts，53cd9dd1）。
 * 桌面差异：locales 路径用 import.meta.url 解析（vitest cwd 是 frontend）。
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import i18next from 'i18next';

const LOCALES_DIR = path.resolve(new URL('.', import.meta.url).pathname, '..', '..', 'locales');
const locales = ['en', 'es', 'fr', 'ru', 'tr', 'vi', 'zh', 'pt-BR'];
const countKeys = ['countServer', 'countGroup', 'countUser', 'countTool', 'countEntry'];
const suffixes = ['one', 'few', 'many', 'other'];

const readLocale = (locale: string) =>
  JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, `${locale}.json`), 'utf8'));

describe('count labels', () => {
  it('provides every count label in all supported locales', () => {
    for (const locale of locales) {
      const translations = readLocale(locale);
      for (const key of countKeys) {
        for (const suffix of suffixes) {
          expect(translations.common[`${key}_${suffix}`]).toBeTruthy();
        }
      }
    }
  });

  it.each([
    [0, 'пользователей', 'групп'],
    [1, 'пользователь', 'группа'],
    [2, 'пользователя', 'группы'],
    [5, 'пользователей', 'групп'],
    [11, 'пользователей', 'групп'],
    [21, 'пользователь', 'группа'],
    [22, 'пользователя', 'группы'],
  ])('uses the correct Russian form for %i', async (count, user, group) => {
    const ru = readLocale('ru');
    const i18n = i18next.createInstance();
    await i18n.init({ lng: 'ru', resources: { ru: { translation: ru } } });

    expect(i18n.t('common.countUser', { count })).toBe(user);
    expect(i18n.t('common.countGroup', { count })).toBe(group);
  });

  it.each(['en', 'ru'])('chooses singular and plural MCP entity labels in %s', async (lng) => {
    const translation = readLocale(lng);
    const i18n = i18next.createInstance();
    await i18n.init({ lng, resources: { [lng]: { translation } } });

    expect(i18n.t('groups.promptsCountLabel', { count: 1 })).toBe('Prompt');
    expect(i18n.t('groups.promptsCountLabel', { count: 2 })).toBe('Prompts');
    expect(i18n.t('groups.resourcesCountLabel', { count: 1 })).toBe('Resource');
    expect(i18n.t('groups.resourcesCountLabel', { count: 2 })).toBe('Resources');
  });
});
