import { describe, it, expect } from 'vitest';
import {
  SETTINGS_SECTIONS,
  WEB_ONLY_SECTIONS,
  DESKTOP_ONLY_SECTIONS,
  searchSettingsSections,
  type SettingsSectionId,
} from './settingsRegistry';

const translate = (_key: string, fallback?: string) => fallback ?? '';

describe('settingsRegistry', () => {
  it('注册表包含 16 个分区且 id 唯一', () => {
    expect(SETTINGS_SECTIONS).toHaveLength(16);
    const ids = SETTINGS_SECTIONS.map((s) => s.id);
    expect(new Set(ids).size).toBe(16);
  });

  it('每个分区都有 titleKey/fallbackTitle/icon/keywords', () => {
    for (const s of SETTINGS_SECTIONS) {
      expect(s.titleKey).toBeTruthy();
      expect(s.fallbackTitle).toBeTruthy();
      expect(s.icon).toBeTruthy();
      expect(s.keywords.length).toBeGreaterThan(0);
    }
  });

  it('空查询返回全部分区', () => {
    expect(searchSettingsSections('', translate)).toEqual(
      new Set(SETTINGS_SECTIONS.map((s) => s.id)),
    );
    expect(searchSettingsSections('   ', translate)).toEqual(
      new Set(SETTINGS_SECTIONS.map((s) => s.id)),
    );
  });

  it('按 id 匹配（大小写不敏感）', () => {
    expect(searchSettingsSections('BEARERKEYS', translate)).toEqual(new Set<SettingsSectionId>(['bearerKeys']));
  });

  it('按 fallbackTitle 匹配', () => {
    expect(searchSettingsSections('smart routing', translate)).toContain('smartRoutingConfig');
  });

  it('中文关键词命中', () => {
    expect(searchSettingsSections('免登录', translate)).toContain('routingConfig');
    expect(searchSettingsSections('密钥', translate)).toEqual(
      expect.any(Set),
    );
    const hits = searchSettingsSections('密钥', translate);
    expect(hits.has('bearerKeys')).toBe(true);
    expect(hits.has('mcpRouterConfig')).toBe(true);
  });

  it('英文关键词命中', () => {
    expect(searchSettingsSections('token', translate)).toContain('bearerKeys');
    expect(searchSettingsSections('oauth', translate)).toContain('oauthServerConfig');
  });

  it('无命中返回空集', () => {
    expect(searchSettingsSections('zzz-no-such-keyword', translate).size).toBe(0);
  });

  it('多词乱序查询按 AND 匹配（采纳 origin 想法）', () => {
    expect(searchSettingsSections('port http', translate)).toContain('routingConfig');
    expect(searchSettingsSections('bearer token', translate)).toContain('bearerKeys');
    // 任一 token 不命中则整查询不命中
    expect(searchSettingsSections('bearer zzz', translate).size).toBe(0);
  });

  it('WEB_ONLY_SECTIONS 仅含桌面不渲染的 web 分区', () => {
    expect([...WEB_ONLY_SECTIONS].sort()).toEqual(
      ['mcpRouterConfig', 'toolResultCompressionConfig'].sort(),
    );
  });

  it('DESKTOP_ONLY_SECTIONS 仅含 web 不渲染的桌面分区', () => {
    expect([...DESKTOP_ONLY_SECTIONS]).toEqual(['localModelSettings', 'vectorModel', 'decisionModel']);
  });

  it('中文关键词「决策」命中决策模型分区', () => {
    expect(searchSettingsSections('决策', translate)).toContain('decisionModel');
  });
});
