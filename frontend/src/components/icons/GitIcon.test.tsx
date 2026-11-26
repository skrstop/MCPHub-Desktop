// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import GitIcon, { GitIcon as Named } from './GitIcon';

describe('GitIcon', () => {
  it('renders the official mark with default color', () => {
    const { container } = render(<GitIcon />);
    const svg = container.querySelector('svg')!;
    expect(svg.getAttribute('role')).toBe('img');
    expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(svg.querySelector('title')?.textContent).toBe('Git');
    expect(svg.style.color).toBe('rgb(240, 80, 50)');
  });

  it('merges extra styles and props over the default color', () => {
    const { container } = render(<GitIcon width={12} style={{ color: 'red' }} data-x="1" />);
    const svg = container.querySelector('svg')!;
    expect(svg.style.color).toBe('red');
    expect(svg.getAttribute('width')).toBe('12');
    expect(svg.getAttribute('data-x')).toBe('1');
  });

  it('named and default exports are the same component', () => {
    expect(Named).toBe(GitIcon);
  });
});

afterEach(() => cleanup());
