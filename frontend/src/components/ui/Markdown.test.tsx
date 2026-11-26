// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import React from 'react';

// Stub react-markdown: invoke every component in the provided map so the
// Markdown component maps (block + inline) are exercised deterministically,
// including all extractMermaid children shapes.
vi.mock('react-markdown', () => ({
  default: ({ components }: { components?: Record<string, (p: unknown) => unknown> }) => {
    const c = components ?? {};
    const el = (fn: ((p: unknown) => unknown) | undefined, props: unknown) =>
      fn ? (fn(props) as React.ReactNode) : null;
    return (
      <>
        {el(c.h1, { children: 'H1' })}
        {el(c.h2, { children: 'H2' })}
        {el(c.h3, { children: 'H3' })}
        {el(c.p, { children: 'P' })}
        {el(c.a, { href: 'http://x', children: 'A' })}
        {el(c.ul, { children: 'UL' })}
        {el(c.ol, { children: 'OL' })}
        {el(c.li, { children: 'LI' })}
        {el(c.strong, { children: 'S' })}
        {el(c.code, { children: 'C' })}
        {el(c.hr, {})}
        {el(c.blockquote, { children: 'BQ' })}
        {el(c.table, { children: 'T' })}
        {el(c.th, { children: 'TH' })}
        {el(c.td, { children: 'TD' })}
        {/* plain string children: not a valid element -> normal <pre> */}
        {el(c.pre, { children: 'plain-pre' })}
        {/* mermaid via string children */}
        {el(c.pre, { children: [<code key="1" className="language-mermaid">graph TD</code>] })}
        {/* non-mermaid language -> normal <pre> */}
        {el(c.pre, { children: <code className="language-js">const a</code> })}
        {/* code without language class -> no match */}
        {el(c.pre, { children: <code>no lang</code> })}
        {/* mermaid with array children */}
        {el(c.pre, { children: <code className="language-mermaid">{['gr', 'aph']}</code> })}
        {/* mermaid with non-string inner (undefined) */}
        {el(c.pre, { children: <code className="language-mermaid">{undefined}</code> })}
      </>
    );
  },
}));

vi.mock('./MermaidDiagram', () => ({
  default: ({ chart }: { chart: string }) => <div data-testid="mermaid">{chart}</div>,
}));

import Markdown from './Markdown';

afterEach(cleanup);

describe('Markdown', () => {
  it('renders block components with hub styling', () => {
    const { container } = render(<Markdown>{'content'}</Markdown>);
    expect(container.querySelector('h1')?.textContent).toBe('H1');
    expect(container.querySelector('h2')?.textContent).toBe('H2');
    expect(container.querySelector('h3')?.textContent).toBe('H3');
    expect(container.querySelector('p')?.textContent).toBe('P');
    const a = container.querySelector('a')!;
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    expect(container.querySelector('ul')).toBeTruthy();
    expect(container.querySelector('ol')).toBeTruthy();
    expect(container.querySelector('li')?.textContent).toBe('LI');
    expect(container.querySelector('strong')?.textContent).toBe('S');
    expect(container.querySelector('code')?.textContent).toBe('C');
    expect(container.querySelector('hr')).toBeTruthy();
    expect(container.querySelector('blockquote')?.textContent).toBe('BQ');
    expect(container.querySelector('table')).toBeTruthy();
    expect(container.querySelector('th')?.textContent).toBe('TH');
    expect(container.querySelector('td')?.textContent).toBe('TD');
  });

  it('renders plain code blocks as pre and mermaid blocks via MermaidDiagram', () => {
    const { container, getAllByTestId } = render(<Markdown>{'content'}</Markdown>);
    // plain string children + non-mermaid + no-language all render <pre>
    const pres = container.querySelectorAll('pre');
    expect(pres.length).toBe(3);
    expect(pres[0].textContent).toBe('plain-pre');
    expect(pres[1].textContent).toBe('const a');
    expect(pres[2].textContent).toBe('no lang');
    // mermaid string + array + undefined-inner variants
    const mermaids = getAllByTestId('mermaid');
    expect(mermaids.map((m) => m.textContent)).toEqual(['graph TD', 'graph', '']);
  });

  it('inline mode flattens block elements to spans', () => {
    const { container } = render(<Markdown inline>{'content'}</Markdown>);
    expect(container.querySelector('h1')).toBeNull();
    expect(container.querySelector('p')).toBeNull();
    expect(container.querySelectorAll('span').length).toBeGreaterThan(0);
    // wrapper is a span
    expect(container.firstElementChild!.tagName).toBe('SPAN');
  });

  it('block mode wraps in a div with hub classes', () => {
    const { container } = render(<Markdown className="extra">{''}</Markdown>);
    const wrap = container.firstElementChild as HTMLElement;
    expect(wrap.tagName).toBe('DIV');
    expect(wrap.className).toContain('extra');
  });

  it('inline mode applies the className to the span wrapper', () => {
    const { container } = render(<Markdown inline className="my-inline">{''}</Markdown>);
    expect((container.firstElementChild as HTMLElement).className).toBe('my-inline');
  });
});
