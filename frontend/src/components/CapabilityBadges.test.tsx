// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import React from 'react';
import CapabilityBadges from './CapabilityBadges';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => {
      const map: Record<string, string> = {
        'server.mcpAppLabel': 'MCP App',
        'server.skillsCapability': 'Skills',
        'server.eventsCapability': 'Events',
      };
      return map[key] ?? key;
    },
  }),
}));

// T24.5（#2035）：能力徽标渲染 —— icon/label 双形态 + 空能力不渲染。
describe('CapabilityBadges', () => {
  afterEach(cleanup);

  it('renders nothing without capabilities', () => {
    const { container } = render(<CapabilityBadges />);
    expect(container.querySelector('[data-testid="capability-badges"]')).toBeNull();
    const { container: c2 } = render(<CapabilityBadges capabilities={[]} />);
    expect(c2.querySelector('[data-testid="capability-badges"]')).toBeNull();
  });

  it('renders icon badges with aria-labels', () => {
    render(<CapabilityBadges capabilities={['apps', 'skills', 'events']} variant="icon" />);
    expect(screen.getByLabelText('MCP App')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'MCP App' })).toBeTruthy();
  });

  it('renders label badges with visible text', () => {
    render(<CapabilityBadges capabilities={['apps']} variant="label" />);
    expect(screen.getByText('MCP App')).toBeTruthy();
  });

  it('ignores unknown capability values', () => {
    // 类型层面不允许，但运行时数据可能带未知值——不得崩溃。
    const caps = ['apps', 'unknown-x'] as unknown as ('apps' | 'skills' | 'events')[];
    const { container } = render(<CapabilityBadges capabilities={caps} />);
    expect(container.querySelectorAll('.hub-tag').length).toBe(1);
  });
});
