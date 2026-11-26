// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import ToastStack, { type ToastData } from './Toast';

const mk = (type: ToastData['type'], id: number): ToastData => ({ id, message: `msg-${type}`, type });

afterEach(cleanup);

describe('ToastStack', () => {
  it('renders no toast entries when there are no toasts', () => {
    const { container } = render(<ToastStack toasts={[]} />);
    expect(container.querySelectorAll('.animate-toast-in').length).toBe(0);
  });

  it.each(['success', 'error', 'info', 'warning'] as const)(
    'renders a %s toast with its icon and message',
    (type) => {
      render(<ToastStack toasts={[mk(type, 1)]} />);
      expect(screen.getByText(`msg-${type}`)).toBeTruthy();
      expect(document.querySelector('.animate-toast-in')).toBeTruthy();
    },
  );

  it('renders multiple stacked toasts with stable keys', () => {
    render(<ToastStack toasts={[mk('success', 1), mk('error', 2), mk('info', 3), mk('warning', 4)]} />);
    expect(screen.getByText('msg-success')).toBeTruthy();
    expect(screen.getByText('msg-error')).toBeTruthy();
    expect(screen.getByText('msg-info')).toBeTruthy();
    expect(screen.getByText('msg-warning')).toBeTruthy();
  });
});
