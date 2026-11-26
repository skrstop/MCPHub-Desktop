// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

vi.mock('react-markdown', () => ({
  default: ({ children, components }: {
    children?: React.ReactNode;
    components?: { pre?: (p: { children?: React.ReactNode }) => React.ReactNode; code?: (p: { children?: React.ReactNode }) => React.ReactNode };
  }) => (
    <div data-testid="md">
      {components?.pre?.({ children: <code>pre-children</code> })}
      {components?.code?.({ children: 'inline-code' })}
      {children}
    </div>
  ),
}));
vi.mock('rehype-highlight', () => ({ default: () => null }));
vi.mock('remark-gfm', () => ({ default: () => null }));
vi.mock('./Markdown', () => ({
  default: ({ children, className, inline }: { children?: React.ReactNode; className?: string; inline?: boolean }) => (
    <div data-testid="markdown" data-inline={String(inline)} className={className}>{children}</div>
  ),
}));
vi.mock('./MermaidDiagram', () => ({
  default: ({ chart, className }: { chart: string; className?: string }) => (
    <div data-testid="mermaid" className={className}>{chart}</div>
  ),
}));

import FileTypeRenderer from './FileTypeRenderer';

afterEach(cleanup);

describe('FileTypeRenderer', () => {
  it('renders raw source in a pre when raw is set', () => {
    const { container } = render(<FileTypeRenderer content="# hi" raw className="cls" />);
    const pre = container.querySelector('pre')!;
    expect(pre.textContent).toBe('# hi');
    expect(pre.className).toContain('cls');
  });

  it('renders raw source without a className', () => {
    const { container } = render(<FileTypeRenderer content="# hi" raw />);
    expect(container.querySelector('pre')?.className).not.toContain('undefined');
  });

  it('renders markdown via the Markdown component (fileType label)', () => {
    const { getByTestId } = render(
      <FileTypeRenderer content="# hi" fileType="Markdown" className="md-cls" />,
    );
    const md = getByTestId('markdown');
    expect(md.textContent).toBe('# hi');
    expect(md.getAttribute('data-inline')).toBe('undefined');
    expect(md.className).toBe('md-cls');
  });

  it('detects markdown from the file extension and passes inline', () => {
    const { getByTestId } = render(
      <FileTypeRenderer content="x" fileName="notes.md" inline />,
    );
    expect(getByTestId('markdown').getAttribute('data-inline')).toBe('true');
  });

  it('detects extracted markdown sources (pdf/docx) as markdown', () => {
    const { getByTestId } = render(<FileTypeRenderer content="x" fileName="report.pdf" />);
    expect(getByTestId('markdown')).toBeTruthy();
  });

  it('renders standalone mermaid diagrams (fileType label)', () => {
    const { getByTestId } = render(
      <FileTypeRenderer content="graph TD" fileType="Mermaid" className="mm" />,
    );
    expect(getByTestId('mermaid').textContent).toBe('graph TD');
    expect(getByTestId('mermaid').className).toBe('mm');
  });

  it('renders standalone mermaid diagrams (.mmd extension)', () => {
    const { getByTestId } = render(<FileTypeRenderer content="graph TD" fileName="flow.mmd" />);
    expect(getByTestId('mermaid')).toBeTruthy();
  });

  it('wraps code files in a language-hinted fence', () => {
    const { getByTestId } = render(<FileTypeRenderer content="print(1)" fileName="a.py" />);
    const fenced = getByTestId('md').textContent!;
    expect(fenced).toContain('```python\nprint(1)\n```');
  });

  it('uses a longer fence when the content contains backticks', () => {
    const { getByTestId } = render(
      <FileTypeRenderer content={'x\n```\ninner\n```\ny'} fileName="a.js" />,
    );
    const fenced = getByTestId('md').textContent!;
    expect(fenced).toContain('````javascript\nx\n```\ninner\n```\ny\n````');
  });

  it('applies inline styling to code blocks', () => {
    const { getByTestId } = render(<FileTypeRenderer content="x" fileName="a.go" inline />);
    expect((getByTestId('md').parentElement as HTMLElement).style.margin).toBe('0px');
  });

  it('renders unknown types as plain pre', () => {
    const { container } = render(<FileTypeRenderer content="plain text" className="pc" />);
    const pre = container.querySelector('pre')!;
    expect(pre.textContent).toBe('plain text');
    expect(pre.className).toContain('pc');
  });

  it('treats a missing filename as plain text', () => {
    const { container } = render(<FileTypeRenderer content="plain" fileType="Unknown" />);
    expect(container.querySelector('pre')?.textContent).toBe('plain');
  });
});
