// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

import AppLoading from './AppLoading';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

afterEach(() => cleanup());

describe('AppLoading', () => {
  it('inline 模式：非全屏容器 + role=status', () => {
    render(<AppLoading />);
    const region = screen.getByRole('status');
    expect(region.className.includes('min-h-screen')).toBe(false);
    expect(region.className.includes('h-full')).toBe(true);
    expect(screen.getByText('app.loading')).toBeTruthy();
  });

  it('fullScreen 模式：全屏容器', () => {
    render(<AppLoading fullScreen />);
    const region = screen.getByRole('status');
    expect(region.className.includes('min-h-screen')).toBe(true);
    expect(screen.getByText('app.loading')).toBeTruthy();
  });
});
