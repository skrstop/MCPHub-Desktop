// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within, act } from '@testing-library/react';
import React from 'react';

import SearchableSelect from './SearchableSelect';

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const mkLoader = (
  impl: (search: string, page: number, pageSize: number) => Promise<{ options: string[]; total: number }>,
) => vi.fn(impl);

describe('SearchableSelect', () => {
  it('shows the placeholder when no value is selected', () => {
    render(
      <SearchableSelect
        loadOptions={mkLoader(() => Promise.resolve({ options: [], total: 0 }))}
        value=""
        onChange={() => {}}
        placeholder="Pick one"
      />,
    );
    expect(screen.getByText('Pick one')).toBeTruthy();
  });

  it('shows the selected value (or selectedLabel override) with a clear button', () => {
    const { rerender } = render(
      <SearchableSelect
        loadOptions={mkLoader(() => Promise.resolve({ options: [], total: 0 }))}
        value="val-1"
        onChange={() => {}}
      />,
    );
    expect(screen.getByText('val-1')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'clear' })).toBeTruthy();
    rerender(
      <SearchableSelect
        loadOptions={mkLoader(() => Promise.resolve({ options: [], total: 0 }))}
        value="val-1"
        onChange={() => {}}
        selectedLabel="Pretty Label"
      />,
    );
    expect(screen.getByText('Pretty Label')).toBeTruthy();
  });

  it('opens on click, loads page 1 and lists options', async () => {
    const loadOptions = mkLoader(() =>
      Promise.resolve({ options: ['Opt A', 'Opt B'], total: 2 }),
    );
    render(<SearchableSelect loadOptions={loadOptions} value="" onChange={() => {}} />);
    fireEvent.click(screen.getByRole('combobox'));
    await waitFor(() => expect(loadOptions).toHaveBeenCalledWith('', 1, 50));
    await waitFor(() => expect(screen.getByText('Opt A')).toBeTruthy());
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('selects an option on click and closes', async () => {
    const onChange = vi.fn();
    const loadOptions = mkLoader(() => Promise.resolve({ options: ['Opt A'], total: 1 }));
    render(<SearchableSelect loadOptions={loadOptions} value="" onChange={onChange} />);
    fireEvent.click(screen.getByRole('combobox'));
    await waitFor(() => expect(screen.getByText('Opt A')).toBeTruthy());
    fireEvent.click(screen.getByText('Opt A'));
    expect(onChange).toHaveBeenCalledWith('Opt A');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('maps the display label back through getOptionValue', async () => {
    const onChange = vi.fn();
    const loadOptions = mkLoader(() => Promise.resolve({ options: ['Pretty A'], total: 1 }));
    render(
      <SearchableSelect
        loadOptions={loadOptions}
        value=""
        onChange={onChange}
        getOptionValue={(opt) => `id-${opt}`}
      />,
    );
    fireEvent.click(screen.getByRole('combobox'));
    await waitFor(() => expect(screen.getByText('Pretty A')).toBeTruthy());
    fireEvent.click(screen.getByText('Pretty A'));
    expect(onChange).toHaveBeenCalledWith('id-Pretty A');
  });

  it('marks the selected option with aria-selected', async () => {
    const loadOptions = mkLoader(() => Promise.resolve({ options: ['A', 'B'], total: 2 }));
    render(<SearchableSelect loadOptions={loadOptions} value="B" onChange={() => {}} />);
    fireEvent.click(screen.getByRole('combobox'));
    await waitFor(() => expect(screen.getByText('B')).toBeTruthy());
    const listbox = screen.getByRole('listbox');
    expect(within(listbox).getByText('B').getAttribute('aria-selected')).toBe('true');
    expect(within(listbox).getByText('A').getAttribute('aria-selected')).toBe('false');
  });

  it('shows the empty text when there are no options', async () => {
    const loadOptions = mkLoader(() => Promise.resolve({ options: [], total: 0 }));
    render(
      <SearchableSelect loadOptions={loadOptions} value="" onChange={() => {}} emptyText="nothing" />,
    );
    fireEvent.click(screen.getByRole('combobox'));
    await waitFor(() => expect(screen.getByText('nothing')).toBeTruthy());
  });

  it('clears the options on a failed first page and logs the error', async () => {
    const loadOptions = mkLoader(() => Promise.reject(new Error('boom')));
    render(<SearchableSelect loadOptions={loadOptions} value="" onChange={() => {}} />);
    fireEvent.click(screen.getByRole('combobox'));
    await waitFor(() => expect(console.error).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText('—')).toBeTruthy());
  });

  it('debounces the search input and refetches page 1', async () => {
    const loadOptions = mkLoader((search) =>
      Promise.resolve({ options: search ? [`R:${search}`] : ['All'], total: 0 }),
    );
    render(<SearchableSelect loadOptions={loadOptions} value="" onChange={() => {}} />);
    fireEvent.click(screen.getByRole('combobox'));
    await waitFor(() => expect(loadOptions).toHaveBeenNthCalledWith(1, '', 1, 50));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'abc' } });
    await waitFor(
      () => expect(loadOptions).toHaveBeenNthCalledWith(2, 'abc', 1, 50),
      { timeout: 2000 },
    );
    await waitFor(() => expect(screen.getByText('R:abc')).toBeTruthy());
  });

  it('loads the next page when scrolled near the bottom', async () => {
    const loadOptions = mkLoader((_s, page) =>
      Promise.resolve({ options: [`Opt ${page}`], total: 2 }),
    );
    render(<SearchableSelect loadOptions={loadOptions} value="" onChange={() => {}} />);
    fireEvent.click(screen.getByRole('combobox'));
    await waitFor(() => expect(screen.getByText('Opt 1')).toBeTruthy());
    const list = screen.getByRole('listbox');
    Object.defineProperty(list, 'scrollHeight', { value: 300, configurable: true });
    Object.defineProperty(list, 'scrollTop', { value: 280, configurable: true });
    Object.defineProperty(list, 'clientHeight', { value: 100, configurable: true });
    fireEvent.scroll(list);
    await waitFor(() => expect(loadOptions).toHaveBeenNthCalledWith(2, '', 2, 50));
    await waitFor(() => expect(screen.getByText('Opt 2')).toBeTruthy());
  });

  it('keeps the previous options when a later page fails', async () => {
    const loadOptions = mkLoader((_s, page) =>
      page === 1
        ? Promise.resolve({ options: ['Opt 1'], total: 2 })
        : Promise.reject(new Error('boom')),
    );
    render(<SearchableSelect loadOptions={loadOptions} value="" onChange={() => {}} />);
    fireEvent.click(screen.getByRole('combobox'));
    await waitFor(() => expect(screen.getByText('Opt 1')).toBeTruthy());
    const list = screen.getByRole('listbox');
    Object.defineProperty(list, 'scrollHeight', { value: 300, configurable: true });
    Object.defineProperty(list, 'scrollTop', { value: 280, configurable: true });
    Object.defineProperty(list, 'clientHeight', { value: 100, configurable: true });
    fireEvent.scroll(list);
    await waitFor(() => expect(console.error).toHaveBeenCalled());
    expect(screen.getByText('Opt 1')).toBeTruthy();
  });

  it('shows the loading-more indicator while a follow-up page is in flight', async () => {
    let resolveSecond!: (v: { options: string[]; total: number }) => void;
    const loadOptions = mkLoader((_s, page) =>
      page === 1
        ? Promise.resolve({ options: ['Opt 1'], total: 2 })
        : new Promise((res) => (resolveSecond = res)),
    );
    render(<SearchableSelect loadOptions={loadOptions} value="" onChange={() => {}} />);
    fireEvent.click(screen.getByRole('combobox'));
    await waitFor(() => expect(screen.getByText('Opt 1')).toBeTruthy());
    const list = screen.getByRole('listbox');
    Object.defineProperty(list, 'scrollHeight', { value: 300, configurable: true });
    Object.defineProperty(list, 'scrollTop', { value: 280, configurable: true });
    Object.defineProperty(list, 'clientHeight', { value: 100, configurable: true });
    fireEvent.scroll(list);
    await waitFor(() => expect(screen.getByText('…')).toBeTruthy());
    resolveSecond({ options: ['Opt 2'], total: 2 });
    await waitFor(() => expect(screen.getByText('Opt 2')).toBeTruthy());
  });

  it('opens with Enter/ArrowDown and closes with Escape', () => {
    const loadOptions = mkLoader(() => Promise.resolve({ options: [], total: 0 }));
    render(<SearchableSelect loadOptions={loadOptions} value="" onChange={() => {}} />);
    const combo = screen.getByRole('combobox');
    fireEvent.keyDown(combo, { key: 'ArrowDown' });
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.keyDown(combo, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.keyDown(combo, { key: 'Enter' });
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('navigates options with arrows and picks with Enter', async () => {
    const onChange = vi.fn();
    const loadOptions = mkLoader(() => Promise.resolve({ options: ['A', 'B', 'C'], total: 3 }));
    render(<SearchableSelect loadOptions={loadOptions} value="" onChange={onChange} />);
    fireEvent.click(screen.getByRole('combobox'));
    await waitFor(() => expect(screen.getByText('C')).toBeTruthy());
    const combo = screen.getByRole('combobox');
    fireEvent.keyDown(combo, { key: 'ArrowDown' }); // 0
    fireEvent.keyDown(combo, { key: 'ArrowDown' }); // 1
    fireEvent.keyDown(combo, { key: 'ArrowDown' }); // 2
    fireEvent.keyDown(combo, { key: 'ArrowDown' }); // clamped 2
    fireEvent.keyDown(combo, { key: 'ArrowUp' }); // 1
    fireEvent.keyDown(combo, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('B');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('highlights on mouse enter', async () => {
    const loadOptions = mkLoader(() => Promise.resolve({ options: ['A', 'B'], total: 2 }));
    render(<SearchableSelect loadOptions={loadOptions} value="" onChange={() => {}} />);
    fireEvent.click(screen.getByRole('combobox'));
    await waitFor(() => expect(screen.getByText('B')).toBeTruthy());
    fireEvent.mouseEnter(screen.getByText('B'));
    expect(screen.getByText('B').className).toContain('bg-gray-100');
  });

  it('clears the value via the clear button (click and keyboard)', () => {
    const onChange = vi.fn();
    const loadOptions = mkLoader(() => Promise.resolve({ options: [], total: 0 }));
    render(<SearchableSelect loadOptions={loadOptions} value="val" onChange={onChange} />);
    const clear = screen.getByRole('button', { name: 'clear' });
    fireEvent.click(clear);
    expect(onChange).toHaveBeenNthCalledWith(1, '');
    fireEvent.keyDown(clear, { key: 'Enter' });
    expect(onChange).toHaveBeenNthCalledWith(2, '');
    fireEvent.keyDown(clear, { key: ' ' });
    expect(onChange).toHaveBeenNthCalledWith(3, '');
  });

  it('closes on an outside mousedown', async () => {
    const loadOptions = mkLoader(() => Promise.resolve({ options: ['A'], total: 1 }));
    render(<SearchableSelect loadOptions={loadOptions} value="" onChange={() => {}} />);
    fireEvent.click(screen.getByRole('combobox'));
    await waitFor(() => expect(screen.getByRole('listbox')).toBeTruthy());
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('renders as a plain (non-searchable) dropdown when searchable=false', async () => {
    const loadOptions = mkLoader(() => Promise.resolve({ options: ['A', 'B'], total: 2 }));
    render(
      <SearchableSelect
        loadOptions={loadOptions}
        value=""
        onChange={() => {}}
        searchable={false}
      />,
    );
    fireEvent.click(screen.getByRole('combobox'));
    await waitFor(() => expect(screen.getByText('A')).toBeTruthy());
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('positions the dropdown upward when there is no space below', async () => {
    const loadOptions = mkLoader(() => Promise.resolve({ options: ['A'], total: 1 }));
    const { container } = render(
      <SearchableSelect loadOptions={loadOptions} value="" onChange={() => {}} />,
    );
    Object.defineProperty(window, 'innerHeight', { value: 100, configurable: true });
    fireEvent.click(screen.getByRole('combobox'));
    await waitFor(() => expect(screen.getByRole('listbox')).toBeTruthy());
    const drop = container.querySelector('.fixed.z-\\[60\\]') as HTMLElement;
    expect(drop.style.transform).toContain('translateY');
    Object.defineProperty(window, 'innerHeight', { value: 768, configurable: true });
  });

  it('drops a stale error response', async () => {
    let rejectFirst!: (e: unknown) => void;
    const loadOptions = mkLoader((_s, page) => {
      if (page === 1 && !rejectFirst) {
        return new Promise((_res, rej) => (rejectFirst = rej));
      }
      return Promise.resolve({ options: ['Fresh'], total: 1 });
    });
    render(<SearchableSelect loadOptions={loadOptions} value="" onChange={() => {}} />);
    fireEvent.click(screen.getByRole('combobox'));
    await waitFor(() => expect(loadOptions).toHaveBeenCalledTimes(1));
    // invalidate the first request with a new search
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'q' } });
    await waitFor(() => expect(loadOptions).toHaveBeenCalledTimes(2), { timeout: 2000 });
    await act(async () => {
      rejectFirst(new Error('stale boom'));
    });
    // the stale rejection must not clear the fresh options
    await waitFor(() => expect(screen.getByText('Fresh')).toBeTruthy());
  });

  it('re-arms the debounce timer after closing and reopening', async () => {
    const loadOptions = mkLoader(() => Promise.resolve({ options: ['A'], total: 1 }));
    render(<SearchableSelect loadOptions={loadOptions} value="" onChange={() => {}} />);
    fireEvent.click(screen.getByRole('combobox'));
    await waitFor(() => expect(loadOptions).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'ab' } });
    fireEvent.click(screen.getByRole('combobox')); // close (clears the pending timer)
    fireEvent.click(screen.getByRole('combobox')); // reopen -> immediate page-1 fetch
    await waitFor(() => expect(loadOptions).toHaveBeenCalledTimes(2));
    expect(loadOptions).toHaveBeenLastCalledWith('', 1, 50);
  });

  it('keeps the dropdown open on a mousedown inside the trigger', async () => {
    const loadOptions = mkLoader(() => Promise.resolve({ options: ['A'], total: 1 }));
    render(<SearchableSelect loadOptions={loadOptions} value="" onChange={() => {}} />);
    fireEvent.click(screen.getByRole('combobox'));
    await waitFor(() => expect(screen.getByRole('listbox')).toBeTruthy());
    fireEvent.mouseDown(screen.getByRole('combobox'));
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('ignores scrolls while loading, when exhausted, and far from the bottom', async () => {
    let hang = true;
    const loadOptions = mkLoader((_s, page) => {
      if (page === 2 && hang) {
        return new Promise<{ options: string[]; total: number }>(() => {});
      }
      return Promise.resolve({ options: [`Opt ${page}`], total: 2 });
    });
    render(<SearchableSelect loadOptions={loadOptions} value="" onChange={() => {}} />);
    fireEvent.click(screen.getByRole('combobox'));
    await waitFor(() => expect(screen.getByText('Opt 1')).toBeTruthy());
    const list = screen.getByRole('listbox');
    const rect = (top: number) => {
      Object.defineProperty(list, 'scrollHeight', { value: 300, configurable: true });
      Object.defineProperty(list, 'scrollTop', { value: top, configurable: true });
      Object.defineProperty(list, 'clientHeight', { value: 100, configurable: true });
    };
    rect(0); // far from the bottom -> no fetch
    fireEvent.scroll(list);
    expect(loadOptions).toHaveBeenCalledTimes(1);
    rect(280); // near the bottom -> fetch page 2 (hangs = loading)
    fireEvent.scroll(list);
    await waitFor(() => expect(loadOptions).toHaveBeenCalledTimes(2));
    fireEvent.scroll(list); // still loading -> ignored
    expect(loadOptions).toHaveBeenCalledTimes(2);
  });

  it('does nothing on Enter when no option is highlighted', async () => {
    const onChange = vi.fn();
    const loadOptions = mkLoader(() => Promise.resolve({ options: ['A'], total: 1 }));
    render(<SearchableSelect loadOptions={loadOptions} value="" onChange={onChange} />);
    fireEvent.click(screen.getByRole('combobox'));
    await waitFor(() => expect(screen.getByText('A')).toBeTruthy());
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('ignores unrelated keys on the closed and open combobox and the clear button', async () => {
    const onChange = vi.fn();
    const loadOptions = mkLoader(() => Promise.resolve({ options: ['A'], total: 1 }));
    render(<SearchableSelect loadOptions={loadOptions} value="val" onChange={onChange} />);
    const combo = screen.getByRole('combobox');
    fireEvent.keyDown(combo, { key: 'Tab' });
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.keyDown(combo, { key: 'ArrowDown' });
    await waitFor(() => expect(screen.getByRole('listbox')).toBeTruthy());
    fireEvent.keyDown(combo, { key: 'Tab' });
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('button', { name: 'clear' }), { key: 'Tab' });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('applies a custom className', () => {
    const { container } = render(
      <SearchableSelect
        loadOptions={mkLoader(() => Promise.resolve({ options: [], total: 0 }))}
        value=""
        onChange={() => {}}
        className="my-cls"
      />,
    );
    expect(container.firstElementChild!.className).toContain('my-cls');
  });
});
