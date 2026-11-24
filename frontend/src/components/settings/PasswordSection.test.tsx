// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import React from 'react';
import PasswordSection from './PasswordSection';
import '@/test/expectMatchers';

const navigateMock = vi.hoisted(() => vi.fn());

vi.mock('react-router-dom', () => ({
  useNavigate: () => navigateMock,
}));

vi.mock('@/components/ChangePasswordForm', () => ({
  default: ({ onSuccess }: { onSuccess: () => void }) => (
    <button data-testid="change-password-submit" onClick={onSuccess}>
      submit
    </button>
  ),
}));

const renderSection = (props?: Partial<Parameters<typeof PasswordSection>[0]>) =>
  render(<PasswordSection skipAuth={false} expanded={false} onToggle={() => {}} {...props} />);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('PasswordSection', () => {
  it('renders nothing when skipAuth is true', () => {
    const { container } = renderSection({ skipAuth: true });
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('renders header with + when collapsed', () => {
    renderSection({ skipAuth: false, expanded: false });
    expect(screen.getByText('auth.changePassword')).toBeInTheDocument();
    expect(screen.getByText('+')).toBeInTheDocument();
    expect(screen.queryByTestId('change-password-submit')).toBeNull();
  });

  it('renders form with − when expanded', () => {
    renderSection({ skipAuth: false, expanded: true });
    expect(screen.getByText('−')).toBeInTheDocument();
    expect(screen.getByTestId('change-password-submit')).toBeInTheDocument();
  });

  it('calls onToggle when header clicked', () => {
    const onToggle = vi.fn();
    renderSection({ onToggle });
    fireEvent.click(screen.getByRole('button'));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('navigates home 2s after password change success', () => {
    vi.useFakeTimers();
    renderSection({ expanded: true });
    fireEvent.click(screen.getByTestId('change-password-submit'));
    expect(navigateMock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2000);
    expect(navigateMock).toHaveBeenCalledWith('/');
  });
});
