// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import React from 'react';
import {
  SearchHighlightContext,
  HighlightText,
  SectionTitle,
  SearchText,
  escapeRegExp,
} from './SearchHighlight';

afterEach(cleanup);

describe('escapeRegExp', () => {
  it('转义正则特殊字符', () => {
    expect(escapeRegExp('a.b*c')).toBe('a\\.b\\*c');
    expect(escapeRegExp('(x)[y]{z}')).toBe('\\(x\\)\\[y\\]\\{z\\}');
  });
});

describe('HighlightText', () => {
  it('无 token 时渲染纯文本', () => {
    render(<HighlightText text="Bearer Keys" tokens={[]} />);
    expect(screen.getByText('Bearer Keys')).toBeTruthy();
  });

  it('单个 token 命中时用 mark 高亮（大小写不敏感）', () => {
    const { container } = render(<HighlightText text="Bearer Keys" tokens={['bearer']} />);
    const mark = container.querySelector('mark');
    expect(mark).toBeTruthy();
    expect(mark?.textContent).toBe('Bearer');
  });

  it('多 token 全部高亮', () => {
    const { container } = render(
      <HighlightText text="Route Config Port" tokens={['route', 'port']} />,
    );
    const marks = container.querySelectorAll('mark');
    expect(marks).toHaveLength(2);
    expect(marks[0].textContent?.toLowerCase()).toBe('route');
    expect(marks[1].textContent?.toLowerCase()).toBe('port');
  });

  it('token 多次出现全部高亮', () => {
    const { container } = render(<HighlightText text="key and key" tokens={['key']} />);
    expect(container.querySelectorAll('mark')).toHaveLength(2);
  });

  it('长 token 优先（减少碎片化）', () => {
    const { container } = render(
      <HighlightText text="smart routing" tokens={['routing', 'smart routing']} />,
    );
    const marks = container.querySelectorAll('mark');
    expect(marks).toHaveLength(1);
    expect(marks[0].textContent?.toLowerCase()).toBe('smart routing');
  });

  it('正则特殊字符按字面匹配', () => {
    const { container } = render(<HighlightText text="a.b (c)" tokens={['a.b']} />);
    const mark = container.querySelector('mark');
    expect(mark?.textContent).toBe('a.b');
  });

  it('未命中时渲染纯文本无 mark', () => {
    const { container } = render(<HighlightText text="Bearer Keys" tokens={['zzz']} />);
    expect(container.querySelector('mark')).toBeNull();
    expect(screen.getByText('Bearer Keys')).toBeTruthy();
  });

  it('过滤空 token', () => {
    const { container } = render(<HighlightText text="Bearer Keys" tokens={['', '  ']} />);
    expect(container.querySelector('mark')).toBeNull();
  });
});

describe('SectionTitle', () => {
  it('无 provider（默认 context）时渲染纯文本', () => {
    render(<SectionTitle text="Bearer Keys" />);
    expect(screen.getByText('Bearer Keys')).toBeTruthy();
  });

  it('provider 未激活时渲染纯文本', () => {
    render(
      <SearchHighlightContext.Provider value={{ active: false, tokens: ['bearer'] }}>
        <SectionTitle text="Bearer Keys" />
      </SearchHighlightContext.Provider>,
    );
    expect(screen.getByText('Bearer Keys')).toBeTruthy();
  });

  it('provider 激活时高亮命中 token', () => {
    const { container } = render(
      <SearchHighlightContext.Provider value={{ active: true, tokens: ['keys'] }}>
        <SectionTitle text="Bearer Keys" />
      </SearchHighlightContext.Provider>,
    );
    const mark = container.querySelector('mark');
    expect(mark?.textContent).toBe('Keys');
  });

  it('provider 激活但标题未命中时渲染纯文本（无徽章兜底）', () => {
    const { container } = render(
      <SearchHighlightContext.Provider value={{ active: true, tokens: ['oauth'] }}>
        <SectionTitle text="Bearer Keys" />
      </SearchHighlightContext.Provider>,
    );
    expect(container.querySelector('mark')).toBeNull();
    expect(screen.getByText('Bearer Keys')).toBeTruthy();
  });
});

describe('SearchText', () => {
  it('无 provider（默认 context）时渲染纯文本', () => {
    render(<SearchText text="决策模型" />);
    expect(screen.getByText('决策模型')).toBeTruthy();
  });

  it('provider 激活时高亮正文命中 token', () => {
    const { container } = render(
      <SearchHighlightContext.Provider value={{ active: true, tokens: ['决策'] }}>
        <SearchText text="决策模型" />
      </SearchHighlightContext.Provider>,
    );
    const mark = container.querySelector('mark');
    expect(mark?.textContent).toBe('决策');
  });

  it('provider 激活但未命中时渲染纯文本', () => {
    const { container } = render(
      <SearchHighlightContext.Provider value={{ active: true, tokens: ['向量'] }}>
        <SearchText text="决策模型" />
      </SearchHighlightContext.Provider>,
    );
    expect(container.querySelector('mark')).toBeNull();
    expect(screen.getByText('决策模型')).toBeTruthy();
  });
});
