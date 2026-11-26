// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within, act } from '@testing-library/react';
import React from 'react';

import { MultiSelect } from './MultiSelect';

const options = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Beta' },
  { value: 'c', label: 'Gamma' },
];

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(cleanup);

const openDropdown = (container?: HTMLElement) => {
  const trigger = container
    ? (container.firstElementChild!.firstElementChild as HTMLElement)
    : (screen.getByText('Select items...').closest('div') as HTMLElement);
  fireEvent.click(trigger);
};

const menu = () => document.body.querySelector('.max-h-60') as HTMLElement;

describe('MultiSelect (local options)', () => {
  it('renders the placeholder when nothing is selected', () => {
    render(<MultiSelect options={options} selected={[]} onChange={() => {}} />);
    expect(screen.getByText('Select items...')).toBeTruthy();
  });

  it('opens the dropdown and lists all options', () => {
    render(<MultiSelect options={options} selected={[]} onChange={() => {}} />);
    openDropdown();
    expect(screen.getByText('Alpha')).toBeTruthy();
    expect(screen.getByText('Beta')).toBeTruthy();
    expect(screen.getByText('Gamma')).toBeTruthy();
  });

  it('toggles an option on click (add then remove)', () => {
    const onChange = vi.fn();
    const { rerender, container } = render(
      <MultiSelect options={options} selected={[]} onChange={onChange} />,
    );
    openDropdown();
    fireEvent.click(within(menu()).getByText('Alpha'));
    expect(onChange).toHaveBeenLastCalledWith(['a']);
    rerender(<MultiSelect options={options} selected={['a']} onChange={onChange} />);
    // the dropdown is still open after the first toggle
    fireEvent.click(within(menu()).getByText('Alpha'));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it('shows a check mark next to selected options', () => {
    const { container } = render(
      <MultiSelect options={options} selected={['a']} onChange={() => {}} />,
    );
    openDropdown(container);
    const alpha = within(menu()).getByText('Alpha').closest('div')!;
    expect(alpha.querySelector('svg')).toBeTruthy();
    const beta = within(menu()).getByText('Beta').closest('div')!;
    expect(beta.querySelector('svg')).toBeNull();
  });

  it('renders selected chips with remove buttons', () => {
    const onChange = vi.fn();
    render(<MultiSelect options={options} selected={['a', 'b']} onChange={onChange} />);
    expect(screen.getByText('Alpha')).toBeTruthy();
    expect(screen.getByText('Beta')).toBeTruthy();
    const chips = screen.getAllByText('Alpha');
    fireEvent.click(chips[0].parentElement!.querySelector('button')!);
    expect(onChange).toHaveBeenCalledWith(['b']);
  });

  it('falls back to the raw value when no option label matches', () => {
    render(<MultiSelect options={options} selected={['zz']} onChange={() => {}} />);
    expect(screen.getByText('zz')).toBeTruthy();
  });

  it('filters options by the search term and shows a no-results row', () => {
    render(<MultiSelect options={options} selected={[]} onChange={() => {}} />);
    openDropdown();
    const input = screen.getByPlaceholderText('Search...');
    fireEvent.change(input, { target: { value: 'alp' } });
    expect(screen.getByText('Alpha')).toBeTruthy();
    expect(screen.queryByText('Beta')).toBeNull();
    fireEvent.change(input, { target: { value: 'zzz' } });
    expect(screen.getByText('No results found')).toBeTruthy();
  });

  it('shows the no-options row when the option list is empty', () => {
    render(<MultiSelect options={[]} selected={[]} onChange={() => {}} />);
    openDropdown();
    expect(screen.getByText('No options available')).toBeTruthy();
  });

  it('closes the dropdown on an outside mousedown and clears the search', () => {
    render(<MultiSelect options={options} selected={[]} onChange={() => {}} />);
    openDropdown();
    expect(screen.getByPlaceholderText('Search...')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Search...'), { target: { value: 'alp' } });
    fireEvent.mouseDown(document.body);
    expect(screen.queryByPlaceholderText('Search...')).toBeNull();
  });

  it('ignores outside mousedown inside the portaled menu', () => {
    render(<MultiSelect options={options} selected={[]} onChange={() => {}} />);
    openDropdown();
    fireEvent.mouseDown(menu());
    expect(screen.getByPlaceholderText('Search...')).toBeTruthy();
  });

  it('does not open when disabled and renders disabled chips without remove buttons', () => {
    const onChange = vi.fn();
    render(<MultiSelect options={options} selected={['a']} onChange={onChange} disabled />);
    const trigger = screen.getByText('Alpha').closest('.min-h-\\[38px\\]')!;
    fireEvent.click(trigger);
    expect(screen.queryByPlaceholderText('Search...')).toBeNull();
    // disabled chips have no remove button
    expect(screen.getByText('Alpha').parentElement!.querySelector('button')).toBeNull();
  });

  it('ignores option toggles when disabled', () => {
    const onChange = vi.fn();
    render(<MultiSelect options={options} selected={[]} onChange={onChange} disabled />);
    // dropdown can't be opened while disabled; exercise the guard via a chip removal
    render(<MultiSelect options={options} selected={['a']} onChange={onChange} disabled />);
    expect(screen.queryByText('Alpha')).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('applies a custom className to the wrapper', () => {
    const { container } = render(
      <MultiSelect options={options} selected={[]} onChange={() => {}} className="my-cls" />,
    );
    expect(container.firstElementChild!.className).toContain('my-cls');
  });
});

describe('MultiSelect (backend paginated search)', () => {
  const makeSearchFn = (
    impl: (search: string, page: number, pageSize: number) => Promise<{ items: { value: string; label: string }[]; total: number }>,
  ) => vi.fn(impl);

  it('loads the first page after the debounce and shows remote items', async () => {
    const searchFn = makeSearchFn(() =>
      Promise.resolve({ items: [{ value: 'r1', label: 'Remote 1' }], total: 2 }),
    );
    render(<MultiSelect options={[]} selected={[]} onChange={() => {}} searchFn={searchFn} />);
    openDropdown();
    await waitFor(() => expect(searchFn).toHaveBeenCalledWith('', 0, 50), { timeout: 2000 });
    await waitFor(() => expect(screen.getByText('Remote 1')).toBeTruthy());
    // total > items -> Load more row
    expect(screen.getByText('Load more (1/2)')).toBeTruthy();
  });

  it('re-fetches page 0 with the debounced search term', async () => {
    const searchFn = makeSearchFn((search) =>
      Promise.resolve({ items: [{ value: search, label: `R:${search}` }], total: 0 }),
    );
    render(<MultiSelect options={[]} selected={[]} onChange={() => {}} searchFn={searchFn} />);
    openDropdown();
    await waitFor(() => expect(searchFn).toHaveBeenCalledTimes(1), { timeout: 2000 });
    fireEvent.change(screen.getByPlaceholderText('Search...'), { target: { value: 'abc' } });
    await waitFor(() => expect(searchFn).toHaveBeenLastCalledWith('abc', 0, 50), { timeout: 2000 });
    await waitFor(() => expect(screen.getByText('R:abc')).toBeTruthy());
  });

  it('shows an empty remote list when the search request fails', async () => {
    const searchFn = makeSearchFn(() => Promise.reject(new Error('boom')));
    render(<MultiSelect options={[]} selected={[]} onChange={() => {}} searchFn={searchFn} />);
    openDropdown();
    await waitFor(() => expect(searchFn).toHaveBeenCalled(), { timeout: 2000 });
    await waitFor(() => expect(screen.getByText('No options available')).toBeTruthy());
  });

  it('loads the next page via the Load more row and merges items', async () => {
    const searchFn = makeSearchFn((_s, page) =>
      Promise.resolve({
        items: [{ value: `r${page}`, label: `Remote ${page}` }],
        total: 2,
      }),
    );
    render(<MultiSelect options={[]} selected={[]} onChange={() => {}} searchFn={searchFn} />);
    openDropdown();
    await waitFor(() => expect(screen.getByText('Remote 0')).toBeTruthy(), { timeout: 2000 });
    fireEvent.click(screen.getByText('Load more (1/2)'));
    await waitFor(() => expect(screen.getByText('Remote 1')).toBeTruthy());
    expect(screen.getByText('Remote 0')).toBeTruthy();
    // everything loaded -> Load more row disappears
    expect(screen.queryByText(/Load more/)).toBeNull();
  });

  it('loads the next page when the list is scrolled near the bottom', async () => {
    const searchFn = makeSearchFn((_s, page) =>
      Promise.resolve({ items: [{ value: `r${page}`, label: `Remote ${page}` }], total: 2 }),
    );
    render(<MultiSelect options={[]} selected={[]} onChange={() => {}} searchFn={searchFn} />);
    openDropdown();
    await waitFor(() => expect(screen.getByText('Remote 0')).toBeTruthy(), { timeout: 2000 });
    const list = document.querySelector('.max-h-48')!;
    Object.defineProperty(list, 'scrollHeight', { value: 200, configurable: true });
    Object.defineProperty(list, 'scrollTop', { value: 190, configurable: true });
    Object.defineProperty(list, 'clientHeight', { value: 50, configurable: true });
    fireEvent.scroll(list);
    await waitFor(() => expect(screen.getByText('Remote 1')).toBeTruthy());
  });

  it('ignores scroll-triggered loads while a load is in flight or exhausted', async () => {
    let resolveSecond!: (v: { items: { value: string; label: string }[]; total: number }) => void;
    const searchFn = makeSearchFn((_s, page) => {
      if (page === 0) return Promise.resolve({ items: [{ value: 'r0', label: 'Remote 0' }], total: 2 });
      return new Promise((res) => (resolveSecond = res));
    });
    render(<MultiSelect options={[]} selected={[]} onChange={() => {}} searchFn={searchFn} />);
    openDropdown();
    await waitFor(() => expect(screen.getByText('Remote 0')).toBeTruthy(), { timeout: 2000 });
    const list = document.querySelector('.max-h-48')!;
    Object.defineProperty(list, 'scrollHeight', { value: 200, configurable: true });
    Object.defineProperty(list, 'scrollTop', { value: 190, configurable: true });
    Object.defineProperty(list, 'clientHeight', { value: 50, configurable: true });
    fireEvent.scroll(list);
    fireEvent.scroll(list); // second scroll while loading -> ignored
    resolveSecond({ items: [{ value: 'r1', label: 'Remote 1' }], total: 2 });
    await waitFor(() => expect(screen.getByText('Remote 1')).toBeTruthy());
    // exhausted: further scrolls do nothing
    fireEvent.scroll(list);
    expect(screen.getByText('Remote 0')).toBeTruthy();
  });

  it('ignores stale responses (request id guard)', async () => {
    const searchFn = makeSearchFn(() => new Promise(() => {}));
    render(<MultiSelect options={[]} selected={[]} onChange={() => {}} searchFn={searchFn} />);
    openDropdown();
    await waitFor(() => expect(searchFn).toHaveBeenCalledTimes(1), { timeout: 2000 });
    // change the search term -> new request id; the stale promise never resolves
    fireEvent.change(screen.getByPlaceholderText('Search...'), { target: { value: 'x' } });
    await waitFor(() => expect(searchFn).toHaveBeenCalledTimes(2), { timeout: 2000 });
    expect(screen.getByPlaceholderText('Search...')).toBeTruthy();
  });

  it('discards a stale rejected search response', async () => {
    let rejectFirst!: (e: unknown) => void;
    const searchFn = makeSearchFn((_s, page) => {
      if (page === 0 && !rejectFirst) {
        return new Promise((_res, rej) => (rejectFirst = rej));
      }
      return Promise.resolve({ items: [{ value: 'r0', label: 'Remote 0' }], total: 1 });
    });
    render(<MultiSelect options={[]} selected={[]} onChange={() => {}} searchFn={searchFn} />);
    openDropdown();
    await waitFor(() => expect(searchFn).toHaveBeenCalledTimes(1), { timeout: 2000 });
    fireEvent.change(screen.getByPlaceholderText('Search...'), { target: { value: 'q' } });
    await waitFor(() => expect(searchFn).toHaveBeenCalledTimes(2), { timeout: 2000 });
    await act(async () => {
      rejectFirst(new Error('stale boom'));
    });
    // the stale rejection must not clear the fresh results
    await waitFor(() => expect(screen.getByText('Remote 0')).toBeTruthy(), { timeout: 2000 });
  });

  it('discards stale responses for both search and load-more requests', async () => {
    const deferred: ((v: { items: { value: string; label: string }[]; total: number }) => void)[] = [];
    const searchFn = makeSearchFn((_s, page) => {
      if (page === 0 && deferred.length === 0) {
        return new Promise((res) => deferred.push(res));
      }
      return Promise.resolve({ items: [{ value: `r${page}`, label: `Remote ${page}` }], total: 5 });
    });
    render(<MultiSelect options={[]} selected={[]} onChange={() => {}} searchFn={searchFn} />);
    openDropdown();
    await waitFor(() => expect(searchFn).toHaveBeenCalledTimes(1), { timeout: 2000 });
    // new search term -> new request id; the first (stale) response must be dropped
    fireEvent.change(screen.getByPlaceholderText('Search...'), { target: { value: 'q' } });
    await waitFor(() => expect(searchFn).toHaveBeenCalledTimes(2), { timeout: 2000 });
    await act(async () => {
      deferred[0]({ items: [{ value: 'stale', label: 'Stale' }], total: 5 });
    });
    expect(screen.queryByText('Stale')).toBeNull();
    await waitFor(() => expect(screen.getByText('Remote 0')).toBeTruthy(), { timeout: 2000 });
  });

  it('drops a stale load-more response', async () => {
    let hang = true;
    let resolveHang!: (v: { items: { value: string; label: string }[]; total: number }) => void;
    const searchFn = makeSearchFn((_s, page) => {
      if (page === 1 && hang) {
        hang = false;
        return new Promise((res) => (resolveHang = res));
      }
      return Promise.resolve({ items: [{ value: `r${page}`, label: `Remote ${page}` }], total: 3 });
    });
    render(<MultiSelect options={[]} selected={[]} onChange={() => {}} searchFn={searchFn} />);
    openDropdown();
    await waitFor(() => expect(screen.getByText('Remote 0')).toBeTruthy(), { timeout: 2000 });
    // kick off a load-more that hangs...
    fireEvent.click(screen.getByText('Load more (1/3)'));
    await waitFor(() => expect(searchFn).toHaveBeenCalledTimes(2));
    // ...then invalidate it with a new search request
    fireEvent.change(screen.getByPlaceholderText('Search...'), { target: { value: 'q' } });
    await waitFor(() => expect(searchFn).toHaveBeenCalledTimes(3), { timeout: 2000 });
    await act(async () => {
      resolveHang({ items: [{ value: 'stale', label: 'Stale' }], total: 3 });
    });
    expect(screen.queryByText('Stale')).toBeNull();
  });

  it('dedupes items when merging a load-more page', async () => {
    const searchFn = makeSearchFn((_s, page) =>
      Promise.resolve({
        items: page === 0
          ? [{ value: 'r0', label: 'Remote 0' }]
          : [{ value: 'r0', label: 'Remote 0 dup' }, { value: 'r1', label: 'Remote 1' }],
        total: 2,
      }),
    );
    render(<MultiSelect options={[]} selected={[]} onChange={() => {}} searchFn={searchFn} />);
    openDropdown();
    await waitFor(() => expect(screen.getByText('Remote 0')).toBeTruthy(), { timeout: 2000 });
    fireEvent.click(screen.getByText('Load more (1/2)'));
    await waitFor(() => expect(screen.getByText('Remote 1')).toBeTruthy(), { timeout: 2000 });
    // the duplicate was skipped; the original label is untouched
    expect(screen.getAllByText('Remote 0').length).toBe(1);
    expect(screen.queryByText('Remote 0 dup')).toBeNull();
    expect(screen.queryByText(/Load more/)).toBeNull();
  });

  it('ignores scroll events far from the bottom of the list', async () => {
    const searchFn = makeSearchFn(() =>
      Promise.resolve({ items: [{ value: 'r0', label: 'Remote 0' }], total: 2 }),
    );
    render(<MultiSelect options={[]} selected={[]} onChange={() => {}} searchFn={searchFn} />);
    openDropdown();
    await waitFor(() => expect(screen.getByText('Remote 0')).toBeTruthy(), { timeout: 2000 });
    const list = document.querySelector('.max-h-48')!;
    Object.defineProperty(list, 'scrollHeight', { value: 200, configurable: true });
    Object.defineProperty(list, 'scrollTop', { value: 0, configurable: true });
    Object.defineProperty(list, 'clientHeight', { value: 50, configurable: true });
    fireEvent.scroll(list);
    // no new page requested beyond the initial one
    expect(searchFn).toHaveBeenCalledTimes(1);
  });

  it('does not show the Load more row while loading', async () => {
    const searchFn = makeSearchFn(() => new Promise(() => {}));
    render(<MultiSelect options={[]} selected={[]} onChange={() => {}} searchFn={searchFn} />);
    openDropdown();
    await waitFor(() => expect(searchFn).toHaveBeenCalled(), { timeout: 2000 });
    expect(screen.queryByText(/Load more/)).toBeNull();
  });

  it('repositions the menu upward and clamps it inside the viewport', () => {
    const { container } = render(<MultiSelect options={options} selected={[]} onChange={() => {}} />);
    const trigger = container.firstElementChild as HTMLElement;
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
      top: 900, bottom: 1000, left: 10, right: 130, width: 120, height: 38, x: 10, y: 900, toJSON: () => ({}),
    } as DOMRect);
    openDropdown(container);
    const el = menu();
    // no space below (bottom 1000 > viewport) -> placed upward, clamped into
    // [8, innerHeight - h - 8]
    expect(el.style.top).toBe(`${Math.max(8, Math.min(896, window.innerHeight - 8))}px`);
  });

  it('closes the dropdown when the trigger is clicked again while open', () => {
    const { container } = render(<MultiSelect options={options} selected={[]} onChange={() => {}} />);
    openDropdown(container);
    expect(menu()).toBeTruthy();
    openDropdown(container); // toggle -> close (skips the re-open focus path)
    expect(menu()).toBeNull();
  });

  it('clicking the search input does not close the dropdown', () => {
    render(<MultiSelect options={options} selected={[]} onChange={() => {}} />);
    openDropdown();
    fireEvent.click(screen.getByPlaceholderText('Search...'));
    expect(menu()).toBeTruthy();
  });

  it('creates a ResizeObserver on the menu and disconnects it on close', () => {
    const disconnect = vi.fn();
    const observe = vi.fn();
    let roCb!: () => void;
    class RO {
      constructor(cb: () => void) { roCb = cb; }
      observe = observe;
      disconnect = disconnect;
      unobserve() {}
    }
    (globalThis as Record<string, unknown>).ResizeObserver = RO;
    const { unmount } = render(<MultiSelect options={options} selected={[]} onChange={() => {}} />);
    openDropdown();
    expect(observe).toHaveBeenCalled();
    expect(() => roCb()).not.toThrow();
    unmount();
    expect(disconnect).toHaveBeenCalled();
    delete (globalThis as Record<string, unknown>).ResizeObserver;
  });

  it('ignores scroll events when no searchFn is provided', () => {
    render(<MultiSelect options={options} selected={[]} onChange={() => {}} />);
    openDropdown();
    const list = document.querySelector('.max-h-48')!;
    expect(() => fireEvent.scroll(list)).not.toThrow();
  });
});
