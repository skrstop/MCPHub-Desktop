// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import React from 'react';

const { renderMock, initializeMock } = vi.hoisted(() => ({
  renderMock: vi.fn(),
  initializeMock: vi.fn(),
}));

vi.mock('mermaid', () => ({
  default: {
    initialize: (...a: unknown[]) => initializeMock(...a),
    render: (...a: unknown[]) => renderMock(...a),
  },
}));

import MermaidDiagram from './MermaidDiagram';

beforeEach(() => {
  renderMock.mockReset();
});

afterEach(cleanup);

describe('MermaidDiagram', () => {
  it('renders the chart svg on mount', async () => {
    renderMock.mockResolvedValue({ svg: '<svg>ok</svg>' });
    const { container } = render(<MermaidDiagram chart="graph TD; A-->B" />);
    await waitFor(() => expect(renderMock).toHaveBeenCalled());
    expect(renderMock.mock.calls[0][1]).toBe('graph TD; A-->B');
    await waitFor(() =>
      expect(container.querySelector('div[aria-hidden]') ?? container.innerHTML).toBeTruthy(),
    );
    await waitFor(() => expect(container.innerHTML).toContain('<svg>ok</svg>'));
  });

  it('shows a placeholder while rendering', async () => {
    renderMock.mockReturnValue(new Promise(() => {}));
    const { container } = render(<MermaidDiagram chart="graph TD" />);
    expect(container.firstChild).toBeTruthy();
    expect(container.innerHTML).not.toContain('svg');
  });

  it('shows the error box with the source on render failure', async () => {
    renderMock.mockRejectedValue(new Error('parse fail'));
    const { container } = render(<MermaidDiagram chart="graph TD; bad" className="extra" />);
    await waitFor(() => expect(screen.getByText(/parse fail/)).toBeTruthy());
    expect(container.textContent).toContain('--- source ---');
    expect(container.textContent).toContain('graph TD; bad');
    expect((container.firstChild as HTMLElement).className).toContain('extra');
  });

  it('stringifies non-Error rejections', async () => {
    renderMock.mockRejectedValue('plain string failure');
    render(<MermaidDiagram chart="x" />);
    await waitFor(() => expect(screen.getByText(/plain string failure/)).toBeTruthy());
  });

  it('re-renders when the chart changes', async () => {
    renderMock.mockResolvedValue({ svg: '<svg>1</svg>' });
    const { rerender } = render(<MermaidDiagram chart="a" />);
    await waitFor(() => expect(renderMock).toHaveBeenCalledTimes(1));
    rerender(<MermaidDiagram chart="b" />);
    await waitFor(() => expect(renderMock).toHaveBeenCalledTimes(2));
    expect(renderMock.mock.calls[1][1]).toBe('b');
  });

  it('ignores the resolution after unmount (cancelled flag)', async () => {
    let resolve!: (v: { svg: string }) => void;
    renderMock.mockReturnValue(new Promise<{ svg: string }>((r) => (resolve = r)));
    const { unmount } = render(<MermaidDiagram chart="a" />);
    unmount();
    resolve({ svg: '<svg>late</svg>' });
    await waitFor(() => expect(renderMock).toHaveBeenCalled());
    // no crash, nothing rendered
    expect(document.body.textContent).not.toContain('late');
  });

  it('ignores the rejection after unmount', async () => {
    let reject!: (e: unknown) => void;
    renderMock.mockReturnValue(new Promise((_, r) => (reject = r)));
    const { unmount } = render(<MermaidDiagram chart="a" />);
    unmount();
    expect(() => reject(new Error('late error'))).not.toThrow();
  });
});
