import { createContext, useContext } from 'react';
import React from 'react';
import { SETTINGS_SECTIONS } from './settingsRegistry';

/**
 * 设置内搜索高亮（自有实现）：搜索激活时，分区标题中命中搜索词的片段
 * 以 <mark> 高亮。匹配语义与 settingsRegistry.searchSettingsSections 一致
 * （查询按空白切 token、大小写不敏感、AND 命中）。
 */

export interface SearchHighlightState {
  /** 搜索是否激活（有非空查询） */
  active: boolean;
  /** 归一化（小写）后的搜索 token */
  tokens: string[];
}

export const SearchHighlightContext = createContext<SearchHighlightState>({
  active: false,
  tokens: [],
});

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 将文本按 token 出现位置切分并高亮（大小写不敏感；长 token 优先，减少碎片化）。 */
export function HighlightText({
  text,
  tokens,
  markClassName = 'bg-amber-200 dark:bg-amber-400/30 text-inherit rounded-sm px-0.5',
}: {
  text: string;
  tokens: string[];
  markClassName?: string;
}) {
  const valid = [...new Set(tokens.filter((t) => t.length > 0))].sort(
    (a, b) => b.length - a.length,
  );
  if (valid.length === 0) return <>{text}</>;
  const regex = new RegExp(`(${valid.map(escapeRegExp).join('|')})`, 'gi');
  const parts = text.split(regex);
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <mark key={i} className={markClassName}>
            {part}
          </mark>
        ) : part ? (
          <React.Fragment key={i}>{part}</React.Fragment>
        ) : null,
      )}
    </>
  );
}

/** 分区标题：搜索激活时高亮标题中命中的 token；标题不含搜索词（经关键词命中）时，
 *  在标题旁展示命中的关键词徽章，保证搜索命中始终有可见反馈。 */
export function SectionTitle({ text, titleKey }: { text: string; titleKey?: string }) {
  const { active, tokens } = useContext(SearchHighlightContext);
  if (!active || tokens.length === 0) return <>{text}</>;
  if (tokens.some((t) => text.toLowerCase().includes(t))) {
    return <HighlightText text={text} tokens={tokens} />;
  }
  // 关键词命中兜底：展示匹配的关键词徽章（最多 3 个）
  const section = titleKey ? SETTINGS_SECTIONS.find((s) => s.titleKey === titleKey) : undefined;
  const matchedKeywords = section
    ? section.keywords
        .filter((kw) => tokens.some((tok) => kw.toLowerCase().includes(tok)))
        .slice(0, 3)
    : [];
  if (matchedKeywords.length === 0) return <>{text}</>;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 align-middle">
      {text}
      <span className="inline-flex flex-wrap gap-1">
        {matchedKeywords.map((kw) => (
          <mark
            key={kw}
            className="rounded-sm bg-amber-200 px-1 py-px text-xs font-normal text-inherit dark:bg-amber-400/30"
          >
            {kw}
          </mark>
        ))}
      </span>
    </span>
  );
}
