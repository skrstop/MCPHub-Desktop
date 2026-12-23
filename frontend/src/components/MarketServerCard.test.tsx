// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string, f?: Record<string, unknown>) => (f ? `${k}:${JSON.stringify(f)}` : k),
  }),
}));
import MarketServerCard from './MarketServerCard';

afterEach(cleanup);

const server = {
  name: 'srv-1',
  display_name: 'Server One',
  description: 'some description',
  repository: { type: '', url: '' },
  homepage: '',
  author: { name: 'author-x' },
  license: '',
  categories: ['Category A'],
  tags: ['tag1', 'tag2'],
  examples: [],
  installations: {},
  arguments: {},
  tools: [{ name: 't1' }, { name: 't2' }],
} as never;

const base = (over: Record<string, unknown> = {}) => ({ server, onClick: vi.fn(), ...over });

describe('MarketServerCard', () => {
  it('原有回归：渲染 name/author/description/tags/分类，点击触发 onClick(server)', () => {
    const onClick = vi.fn();
    render(<MarketServerCard {...base({ onClick })} />);
    expect(screen.getByText('Server One')).toBeTruthy();
    expect(screen.getByText('@author-x')).toBeTruthy();
    expect(screen.getByText('some description')).toBeTruthy();
    expect(screen.getByText('#tag1')).toBeTruthy();
    expect(screen.getByText('Category A')).toBeTruthy();
    fireEvent.click(screen.getByText('Server One'));
    expect(onClick).toHaveBeenCalledWith(server);
  });

  it('stars>0 显示 Star 数', () => {
    render(<MarketServerCard {...base({ stars: 1234 })} />);
    expect(screen.getByText('1,234')).toBeTruthy();
  });

  it('toolCount 覆盖 server.tools.length 计数', () => {
    render(<MarketServerCard {...base({ toolCount: 9 })} />);
    expect(screen.getByText(/9 common.countTool/)).toBeTruthy();
  });

  it('transports 渲染徽章行', () => {
    render(<MarketServerCard {...base({ transports: ['stdio', 'sse'] })} />);
    expect(screen.getByText('stdio')).toBeTruthy();
    expect(screen.getByText('sse')).toBeTruthy();
  });

  it('featured 渲染 registry.featured 琥珀徽章', () => {
    render(<MarketServerCard {...base({ featured: true })} />);
    expect(screen.getByText('registry.featured')).toBeTruthy();
  });

  it('四 props 缺省时渲染与旧版一致（向后兼容）', () => {
    render(<MarketServerCard {...base()} />);
    // 旧计数：server.tools.length = 2
    expect(screen.getByText(/2 common.countTool/)).toBeTruthy();
    expect(screen.queryByText('registry.featured')).toBeNull();
  });
});
