// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

import Pagination from './Pagination';

// jsdom lacks ResizeObserver; Pagination's layout effect needs it.
class ROStub {
  cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) { this.cb = cb; }
  observe() { /* no-op */ }
  disconnect() { /* no-op */ }
  unobserve() { /* no-op */ }
}
beforeAll(() => {
  (globalThis as Record<string, unknown>).ResizeObserver = ROStub;
  // jsdom reports clientWidth 0, which would make the layout effect bail out.
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get() { return clientWidth; },
  });
});

let clientWidth = 800;

afterEach(cleanup);

describe('Pagination', () => {
  it('renders nothing for a single page', () => {
    const { container } = render(
      <Pagination currentPage={1} totalPages={1} onPageChange={() => {}} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('renders prev/next and page buttons for a small page count', () => {
    render(<Pagination currentPage={2} totalPages={3} onPageChange={() => {}} />);
    expect(screen.getByText('« common.previous')).toBeTruthy();
    expect(screen.getByText('common.next »')).toBeTruthy();
    expect(screen.getByText('1')).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();
    expect(screen.getByText('3')).toBeTruthy();
    // no ellipsis for small ranges
    expect(screen.queryByText('...')).toBeNull();
  });

  it('navigates via prev/next', () => {
    const onPageChange = vi.fn();
    render(<Pagination currentPage={2} totalPages={3} onPageChange={onPageChange} />);
    fireEvent.click(screen.getByText('« common.previous'));
    expect(onPageChange).toHaveBeenLastCalledWith(1);
    fireEvent.click(screen.getByText('common.next »'));
    expect(onPageChange).toHaveBeenLastCalledWith(3);
  });

  it('prev is disabled on the first page, next on the last', () => {
    const { rerender } = render(
      <Pagination currentPage={1} totalPages={3} onPageChange={() => {}} />,
    );
    expect((screen.getByText('« common.previous') as HTMLButtonElement).disabled).toBe(true);
    rerender(<Pagination currentPage={3} totalPages={3} onPageChange={() => {}} />);
    expect((screen.getByText('common.next »') as HTMLButtonElement).disabled).toBe(true);
  });

  it('respects the disabled prop', () => {
    render(<Pagination currentPage={2} totalPages={3} onPageChange={() => {}} disabled />);
    expect((screen.getByText('« common.previous') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByText('common.next »') as HTMLButtonElement).disabled).toBe(true);
  });

  it('clicking a page button reports that page', () => {
    const onPageChange = vi.fn();
    render(<Pagination currentPage={2} totalPages={5} onPageChange={onPageChange} />);
    fireEvent.click(screen.getByText('4'));
    expect(onPageChange).toHaveBeenCalledWith(4);
    fireEvent.click(screen.getByText('1'));
    expect(onPageChange).toHaveBeenCalledWith(1);
    fireEvent.click(screen.getByText('5'));
    expect(onPageChange).toHaveBeenCalledWith(5);
  });

  it('shows ellipses and jumps for large page counts', () => {
    const onPageChange = vi.fn();
    render(<Pagination currentPage={6} totalPages={20} onPageChange={onPageChange} />);
    const dots = screen.getAllByText('...');
    expect(dots.length).toBe(2);
    fireEvent.click(screen.getByText('20'));
    expect(onPageChange).toHaveBeenCalledWith(20);
  });

  it('bails out of the layout adjustment when the container has no width', () => {
    clientWidth = 0;
    render(<Pagination currentPage={1} totalPages={2} onPageChange={() => {}} />);
    expect(screen.getByText('1')).toBeTruthy();
    clientWidth = 800;
  });

  it('applies a custom className', () => {
    const { container } = render(
      <Pagination currentPage={1} totalPages={2} onPageChange={() => {}} className="my-class" />,
    );
    expect(container.firstChild).toBeTruthy();
    expect((container.firstChild as HTMLElement).className).toContain('my-class');
  });
});
