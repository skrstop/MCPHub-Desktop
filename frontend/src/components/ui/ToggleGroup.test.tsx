// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { ToggleGroup, ToggleGroupItem, Switch } from './ToggleGroup';

afterEach(cleanup);

const options = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Beta' },
];

describe('ToggleGroupItem', () => {
  it('renders selected state with checkmark and aria-checked', () => {
    render(<ToggleGroupItem value="a" isSelected onClick={() => {}}>Alpha</ToggleGroupItem>);
    const btn = screen.getByRole('checkbox');
    expect(btn.getAttribute('aria-checked')).toBe('true');
    expect(btn.querySelector('svg')).toBeTruthy();
  });

  it('renders unselected state without checkmark', () => {
    render(<ToggleGroupItem value="a" isSelected={false} onClick={() => {}}>Alpha</ToggleGroupItem>);
    const btn = screen.getByRole('checkbox');
    expect(btn.getAttribute('aria-checked')).toBe('false');
    expect(btn.querySelector('svg')).toBeNull();
  });

  it('fires onClick', () => {
    const onClick = vi.fn();
    render(<ToggleGroupItem value="a" isSelected={false} onClick={onClick}>Alpha</ToggleGroupItem>);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe('ToggleGroup', () => {
  it('renders label, options and help text', () => {
    render(
      <ToggleGroup label="Pick" helpText="help" values={['a']} options={options} onChange={() => {}} />,
    );
    expect(screen.getByText('Pick')).toBeTruthy();
    expect(screen.getByText('help')).toBeTruthy();
    expect(screen.getByText('Alpha')).toBeTruthy();
    expect(screen.getByText('Beta')).toBeTruthy();
  });

  it('shows the no-options text when options are empty', () => {
    render(
      <ToggleGroup label="Pick" noOptionsText="nothing here" values={[]} options={[]} onChange={() => {}} />,
    );
    expect(screen.getByText('nothing here')).toBeTruthy();
  });

  it('adds an unselected option on click', () => {
    const onChange = vi.fn();
    render(<ToggleGroup label="Pick" values={['a']} options={options} onChange={onChange} />);
    fireEvent.click(screen.getByText('Beta'));
    expect(onChange).toHaveBeenCalledWith(['a', 'b']);
  });

  it('removes a selected option on click', () => {
    const onChange = vi.fn();
    render(<ToggleGroup label="Pick" values={['a', 'b']} options={options} onChange={onChange} />);
    fireEvent.click(screen.getByText('Alpha'));
    expect(onChange).toHaveBeenCalledWith(['b']);
  });
});

describe('Switch', () => {
  it('toggles on click and reflects aria-checked', () => {
    const onCheckedChange = vi.fn();
    const { rerender } = render(<Switch checked={false} onCheckedChange={onCheckedChange} />);
    const sw = screen.getByRole('switch');
    expect(sw.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(sw);
    expect(onCheckedChange).toHaveBeenCalledWith(true);
    rerender(<Switch checked onCheckedChange={onCheckedChange} />);
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');
  });

  it('applies size and custom className', () => {
    const { container, rerender } = render(
      <Switch checked={false} onCheckedChange={() => {}} size="card" className="extra" />,
    );
    const cls = screen.getByRole('switch').className;
    expect(cls).toContain('card');
    expect(cls).toContain('extra');
    rerender(<Switch checked={false} onCheckedChange={() => {}} size="compact" />);
    expect(screen.getByRole('switch').className).toContain('compact');
    rerender(<Switch checked={false} onCheckedChange={() => {}} />);
    expect(screen.getByRole('switch').className).not.toContain('card');
    expect(container).toBeTruthy();
  });

  it('does not toggle when disabled', () => {
    const onCheckedChange = vi.fn();
    render(<Switch checked={false} onCheckedChange={onCheckedChange} disabled />);
    const sw = screen.getByRole('switch') as HTMLButtonElement;
    expect(sw.disabled).toBe(true);
    fireEvent.click(sw);
    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  it('calls the native onClick and respects defaultPrevented', () => {
    const onCheckedChange = vi.fn();
    const onClick = vi.fn((e: React.MouseEvent) => e.preventDefault());
    render(<Switch checked={false} onCheckedChange={onCheckedChange} onClick={onClick} />);
    fireEvent.click(screen.getByRole('switch'));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  it('forwards extra button props', () => {
    render(<Switch checked={false} onCheckedChange={() => {}} aria-label="my-switch" id="sw1" />);
    const sw = screen.getByRole('switch');
    expect(sw.getAttribute('aria-label')).toBe('my-switch');
    expect(sw.id).toBe('sw1');
  });
});
