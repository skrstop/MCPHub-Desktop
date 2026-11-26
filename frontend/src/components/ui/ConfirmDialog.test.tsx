// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { useTranslation } from 'react-i18next';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

import ConfirmDialog from './ConfirmDialog';

afterEach(cleanup);

const base = {
  isOpen: true,
  onClose: vi.fn(),
  onConfirm: vi.fn(),
  message: 'Are you sure?',
};

describe('ConfirmDialog', () => {
  it('renders nothing when closed', () => {
    const { container } = render(<ConfirmDialog {...base} isOpen={false} />);
    expect(container.firstChild).toBeNull();
  });

  it('renders message with default texts and warning variant', () => {
    render(<ConfirmDialog {...base} />);
    expect(screen.getByText('Are you sure?')).toBeTruthy();
    expect(screen.getByText('common.cancel')).toBeTruthy();
    expect(screen.getByText('common.confirm')).toBeTruthy();
    expect(document.querySelector('svg.text-yellow-600')).toBeTruthy();
  });

  it('renders the danger variant icon', () => {
    const { container } = render(<ConfirmDialog {...base} variant="danger" />);
    expect(container.querySelector('svg.text-red-600')).toBeTruthy();
  });

  it('renders the info variant icon', () => {
    const { container } = render(<ConfirmDialog {...base} variant="info" />);
    expect(container.querySelector('svg.text-blue-600')).toBeTruthy();
  });

  it('falls back to the default case for an unknown variant', () => {
    const { container } = render(
      <ConfirmDialog {...base} variant={'unknown' as 'danger'} />,
    );
    expect(container.querySelector('svg')).toBeNull();
    expect(screen.getByText('common.confirm')).toBeTruthy();
  });

  it('renders optional title and custom button texts', () => {
    render(
      <ConfirmDialog {...base} title="My Title" confirmText="Do it" cancelText="Nope" />,
    );
    expect(screen.getByText('My Title')).toBeTruthy();
    expect(screen.getByText('Do it')).toBeTruthy();
    expect(screen.getByText('Nope')).toBeTruthy();
  });

  it('closes on cancel button and backdrop click', () => {
    const onClose = vi.fn();
    render(<ConfirmDialog {...base} onClose={onClose} />);
    fireEvent.click(screen.getByText('common.cancel'));
    expect(onClose).toHaveBeenCalledTimes(1);
    // backdrop = the overlay itself (click on the card body does not close)
    const overlay = document.querySelector('.fixed.inset-0')!;
    fireEvent.click(overlay);
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByText('Are you sure?'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('confirms on confirm button and on overlay Enter', () => {
    const onConfirm = vi.fn();
    render(<ConfirmDialog {...base} onConfirm={onConfirm} />);
    fireEvent.click(screen.getByText('common.confirm'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    const overlay = document.querySelector('.fixed.inset-0')!;
    fireEvent.keyDown(overlay, { key: 'Enter' });
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });

  it('closes on Escape and ignores unrelated keys', () => {
    const onClose = vi.fn();
    render(<ConfirmDialog {...base} onClose={onClose} />);
    const overlay = document.querySelector('.fixed.inset-0')!;
    fireEvent.keyDown(overlay, { key: 'Tab' });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(overlay, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ignores overlay Enter when a button holds focus', () => {
    const onConfirm = vi.fn();
    render(<ConfirmDialog {...base} onConfirm={onConfirm} />);
    const cancel = screen.getByText('common.cancel');
    cancel.focus();
    fireEvent.keyDown(cancel, { key: 'Enter' });
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('disables the confirm button when confirmDisabled', () => {
    render(<ConfirmDialog {...base} confirmDisabled />);
    const btn = screen.getByText('common.confirm').closest('button') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });
});
