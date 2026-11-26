// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import { useNewTools, useToolBaselines } from './useNewTools';
import { knownToolsStorageKey } from '../utils/toolChanges';

const server = {
  name: 'github',
  tools: [{ name: 'github__search' }, { name: 'github__merge' }],
};
const key = knownToolsStorageKey('alice');

const setStored = (value: Record<string, string>) => {
  for (const [k, v] of Object.entries(value)) window.localStorage.setItem(k, v);
};
const stored = () => JSON.parse(window.localStorage.getItem(key) ?? '{}');

beforeEach(() => {
  window.localStorage.clear();
});
afterEach(() => cleanup());

describe('useNewTools', () => {
  it('does not store a baseline before settings and auth are loaded', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem');
    const { result } = renderHook(() => useNewTools(server, '-', undefined, false));
    expect(result.current.newTools).toEqual([]);
    expect(window.localStorage.getItem(key)).toBeNull();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('stores upstream names once the custom separator and user are loaded', () => {
    const { result } = renderHook(() => useNewTools(server, '__', 'alice', true));
    expect(result.current.newTools).toEqual([]);
    expect(stored()).toEqual({ github: ['search', 'merge'] });
  });

  it('does not acknowledge before it is ready', () => {
    const { result } = renderHook(() => useNewTools(server, '-', undefined, false));
    act(() => result.current.acknowledge());
    expect(window.localStorage.getItem(key)).toBeNull();
  });

  it('does not run again when a poll returns the same tools in a new array', () => {
    const setSpy = vi.spyOn(Storage.prototype, 'setItem');
    renderHook(() => useNewTools(server, '__', 'alice', true));
    expect(setSpy).toHaveBeenCalledTimes(1);
    const polled = { ...server, tools: server.tools.map((tool) => ({ ...tool })) };
    renderHook(() => useNewTools(polled, '__', 'alice', true));
    // The state update re-runs the effect (new toolNames identity), but the
    // baseline is only written once.
    expect(setSpy).toHaveBeenCalledTimes(1);
    setSpy.mockRestore();
  });

  it('reports tools that are not in the stored baseline', () => {
    setStored({ [key]: JSON.stringify({ github: ['search'] }) });
    const { result } = renderHook(() => useNewTools(server, '__', 'alice', true));
    expect(result.current.newTools).toEqual(['merge']);
  });

  it('keeps the baseline unchanged for a disabled server', () => {
    setStored({ [key]: JSON.stringify({ github: ['search'] }) });
    const disabled = { ...server, enabled: false, tools: [{ name: 'github__new' }] };
    const { result } = renderHook(() => useNewTools(disabled, '__', 'alice', true));
    expect(result.current.newTools).toEqual([]);
    expect(stored()).toEqual({ github: ['search'] });
  });

  it('acknowledge writes the current tools and clears the indicator', () => {
    setStored({ [key]: JSON.stringify({ github: ['search'] }) });
    const { result } = renderHook(() => useNewTools(server, '__', 'alice', true));
    expect(result.current.newTools).toEqual(['merge']);
    act(() => result.current.acknowledge());
    expect(result.current.newTools).toEqual([]);
    expect(stored()).toEqual({ github: ['search', 'merge'] });
  });

  it('scopes the baseline per user', () => {
    renderHook(() => useNewTools(server, '__', 'bob', true));
    expect(window.localStorage.getItem(key)).toBeNull();
    expect(window.localStorage.getItem(knownToolsStorageKey('bob'))).not.toBeNull();
  });

  it('tolerates a missing storage (getStore fallback)', async () => {
    const desc = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('blocked');
      },
    });
    try {
      const { result } = renderHook(() => useNewTools(server, '__', 'alice', true));
      expect(result.current.newTools).toEqual([]);
      act(() => result.current.acknowledge());
    } finally {
      if (desc) Object.defineProperty(window, 'localStorage', desc);
    }
  });
});

describe('useToolBaselines', () => {
  const servers = [server, { name: 'slack', tools: [{ name: 'slack__post' }] }];

  it('waits until it is ready', () => {
    renderHook(() => useToolBaselines(servers, '-', undefined, false));
    expect(window.localStorage.getItem(key)).toBeNull();
  });

  it('seeds once ready flips from false to true', () => {
    const { rerender } = renderHook(
      ({ ready }: { ready: boolean }) => useToolBaselines(servers, '__', 'alice', ready),
      { initialProps: { ready: false } },
    );
    expect(window.localStorage.getItem(key)).toBeNull();
    rerender({ ready: true });
    expect(stored()).toEqual({ github: ['search', 'merge'], slack: ['post'] });
  });

  it('sets a baseline for every server, also servers on other pages', () => {
    setStored({ [key]: JSON.stringify({ github: ['search'] }) });
    renderHook(() => useToolBaselines(servers, '__', 'alice', true));
    expect(stored()).toEqual({ github: ['search'], slack: ['post'] });
  });

  it('does not overwrite existing baselines', () => {
    setStored({ [key]: JSON.stringify({ github: ['search'] }) });
    renderHook(() => useToolBaselines([server], '__', 'alice', true));
    expect(stored()).toEqual({ github: ['search'] });
  });

  it('tolerates servers without a tools field', () => {
    renderHook(() => useToolBaselines([server, { name: 'empty' }], '__', 'alice', true));
    expect(stored()).toEqual({ github: ['search', 'merge'] });
  });

  it('tolerates a missing storage (getStore fallback)', () => {
    const desc = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('blocked');
      },
    });
    try {
      renderHook(() => useToolBaselines(servers, '__', 'alice', true));
    } finally {
      if (desc) Object.defineProperty(window, 'localStorage', desc);
    }
  });
});
