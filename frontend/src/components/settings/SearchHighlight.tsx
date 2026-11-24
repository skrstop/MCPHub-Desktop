import { createContext, useContext } from 'react';
import React from 'react';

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
  markClassName = 'bg-amber-300 text-gray-900 dark:bg-amber-400/80 dark:text-gray-900 rounded-sm px-0.5 font-medium',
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

/** 分区标题：搜索激活时高亮标题中命中的 token，否则渲染纯文本。 */
export function SectionTitle({ text }: { text: string }) {
  const { active, tokens } = useContext(SearchHighlightContext);
  if (!active || tokens.length === 0) return <>{text}</>;
  if (!tokens.some((t) => text.toLowerCase().includes(t))) return <>{text}</>;
  return <HighlightText text={text} tokens={tokens} />;
}

/** 正文文案：搜索激活时高亮文本中命中的 token（用于卡片内小节标题等正文文案）。 */
export function SearchText({ text }: { text: string }) {
  const { active, tokens } = useContext(SearchHighlightContext);
  if (!active || tokens.length === 0) return <>{text}</>;
  return <HighlightText text={text} tokens={tokens} />;
}
