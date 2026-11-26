// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import React from 'react';

import { SimpleSelect } from './SimpleSelect';

const options = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Beta' },
  { value: 'c', label: 'Gamma' },
];

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(cleanup);

describe('SimpleSelect', () => {
  it('renders the selected label and defaults to the raw value', () => {
    const { rerender } = render(
      <SimpleSelect value="a" onChange={() => {}} options={options} ariaLabel="pick" />,
    );
    expect(screen.getByRole('combobox').getAttribute('aria-label')).toBe('pick');
    expect(screen.getByText('Alpha')).toBeTruthy();
    rerender(<SimpleSelect value="zz" onChange={() => {}} options={options} />);
    expect(screen.getByText('zz')).toBeTruthy();
  });

  it('opens the dropdown on click and closes on a second click', () => {
    render(<SimpleSelect value="a" onChange={() => {}} options={options} />);
    fireEvent.click(screen.getByRole('combobox'));
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.click(screen.getByRole('combobox'));
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('selects an option on click and closes', () => {
    const onChange = vi.fn();
    render(<SimpleSelect value="a" onChange={onChange} options={options} />);
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.click(screen.getByText('Beta'));
    expect(onChange).toHaveBeenCalledWith('b');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('highlights the current value when reopened', () => {
    render(<SimpleSelect value="b" onChange={() => {}} options={options} />);
    fireEvent.click(screen.getByRole('combobox'));
    const beta = within(screen.getByRole('listbox')).getByText('Beta');
    expect(beta.className).toContain('font-medium');
  });

  it('highlights on mouse enter', () => {
    render(<SimpleSelect value="a" onChange={() => {}} options={options} />);
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.mouseEnter(screen.getByText('Gamma'));
    expect(screen.getByText('Gamma').className).toContain('bg-gray-100');
  });

  it('does not open when disabled and renders the disabled style', () => {
    const onChange = vi.fn();
    render(<SimpleSelect value="a" onChange={onChange} options={options} disabled />);
    const combo = screen.getByRole('combobox') as HTMLButtonElement;
    expect(combo.disabled).toBe(true);
    fireEvent.click(combo);
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.keyDown(combo, { key: 'ArrowDown' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('opens with Enter or ArrowDown when closed', () => {
    render(<SimpleSelect value="a" onChange={() => {}} options={options} />);
    const combo = screen.getByRole('combobox');
    fireEvent.keyDown(combo, { key: 'ArrowDown' });
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.keyDown(combo, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.keyDown(combo, { key: 'Enter' });
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('navigates with arrow keys and selects with Enter', () => {
    const onChange = vi.fn();
    render(<SimpleSelect value="a" onChange={onChange} options={options} />);
    const combo = screen.getByRole('combobox');
    fireEvent.keyDown(combo, { key: 'ArrowDown' }); // open, highlight = index of 'a' (0)
    fireEvent.keyDown(combo, { key: 'ArrowDown' }); // highlight 1
    fireEvent.keyDown(combo, { key: 'ArrowDown' }); // highlight 2
    fireEvent.keyDown(combo, { key: 'ArrowDown' }); // clamped at last
    fireEvent.keyDown(combo, { key: 'ArrowUp' }); // highlight 1
    fireEvent.keyDown(combo, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('b');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('keeps the current value on Enter without a highlight', () => {
    const onChange = vi.fn();
    render(<SimpleSelect value="a" onChange={onChange} options={options} />);
    const combo = screen.getByRole('combobox');
    fireEvent.keyDown(combo, { key: 'Enter' }); // opens (closed-state Enter)
    fireEvent.keyDown(combo, { key: 'Enter' }); // no highlight -> keep current
    expect(onChange).toHaveBeenCalledWith('a');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('closes with Escape while open', () => {
    render(<SimpleSelect value="a" onChange={() => {}} options={options} />);
    const combo = screen.getByRole('combobox');
    fireEvent.keyDown(combo, { key: 'ArrowDown' });
    fireEvent.keyDown(combo, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('closes on an outside mousedown', () => {
    render(<SimpleSelect value="a" onChange={() => {}} options={options} />);
    fireEvent.click(screen.getByRole('combobox'));
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('keeps the menu open on a mousedown inside the menu', () => {
    render(<SimpleSelect value="a" onChange={() => {}} options={options} />);
    fireEvent.click(screen.getByRole('combobox'));
    const menu = screen.getByRole('listbox');
    fireEvent.mouseDown(menu);
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('closes the menu with Escape via the menu keydown handler', () => {
    render(<SimpleSelect value="a" onChange={() => {}} options={options} />);
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('repositions the menu upward when there is no space below', () => {
    const { container } = render(<SimpleSelect value="a" onChange={() => {}} options={options} />);
    const root = container.firstElementChild as HTMLElement;
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue({
      top: 900, bottom: 1000, left: 10, right: 130, width: 120, height: 38, x: 10, y: 900, toJSON: () => ({}),
    } as DOMRect);
    fireEvent.click(screen.getByRole('combobox'));
    const el = document.body.querySelector('.max-h-72') as HTMLElement;
    // no space below (bottom 1000 > viewport) -> placed upward, clamped into
    // [8, innerHeight - h - 8]
    expect(el.style.top).toBe(`${Math.max(8, Math.min(896, window.innerHeight - 8))}px`);
  });

  it('observes the menu with a ResizeObserver and repositions on scroll/resize', () => {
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
    const { unmount } = render(<SimpleSelect value="a" onChange={() => {}} options={options} />);
    fireEvent.click(screen.getByRole('combobox'));
    expect(observe).toHaveBeenCalled();
    // window scroll/resize repositioning and the RO callback both re-sync
    expect(() => {
      window.dispatchEvent(new Event('scroll'));
      window.dispatchEvent(new Event('resize'));
      roCb();
    }).not.toThrow();
    unmount();
    expect(disconnect).toHaveBeenCalled();
    delete (globalThis as Record<string, unknown>).ResizeObserver;
  });

  it('keeps the value and closes on Enter when the value is not among the options', () => {
    const onChange = vi.fn();
    render(<SimpleSelect value="zz" onChange={onChange} options={options} />);
    const combo = screen.getByRole('combobox');
    fireEvent.keyDown(combo, { key: 'ArrowDown' }); // open, highlight = -1 (not found)
    fireEvent.keyDown(combo, { key: 'Enter' }); // no highlight, no match -> just close
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('ignores unrelated keys on the closed and open combobox', () => {
    const onChange = vi.fn();
    render(<SimpleSelect value="a" onChange={onChange} options={options} />);
    const combo = screen.getByRole('combobox');
    fireEvent.keyDown(combo, { key: 'Tab' });
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.keyDown(combo, { key: 'ArrowDown' });
    fireEvent.keyDown(combo, { key: 'Tab' });
    expect(screen.getByRole('listbox')).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('ignores unrelated keys on the open menu', () => {
    render(<SimpleSelect value="a" onChange={() => {}} options={options} />);
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Tab' });
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('applies a custom className', () => {
    const { container } = render(
      <SimpleSelect value="a" onChange={() => {}} options={options} className="my-cls" />,
    );
    expect(container.firstElementChild!.className).toContain('my-cls');
  });
});
