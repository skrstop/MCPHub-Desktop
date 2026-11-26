import { describe, it, expect } from 'vitest';
import {
  getToolNames,
  knownToolsFor,
  knownToolsStorageKey,
  readKnownTools,
  reconcileKnownTools,
  seedKnownTools,
  upstreamToolName,
  writeKnownTools,
  type KnownTools,
} from './toolChanges';

const server = (tools: string[]) => ({
  name: 'github',
  tools: tools.map((name) => ({ name: `github-${name}` })),
});

const names = (tools: string[]) => getToolNames(server(tools), '-');

const memoryStore = (initial: Record<string, string> = {}) => {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
};

describe('reconcileKnownTools', () => {
  it('stores the first tool list as the baseline without new tools', () => {
    expect(reconcileKnownTools(undefined, names(['search', 'create_issue']))).toEqual({
      known: ['search', 'create_issue'],
      newTools: [],
    });
  });

  it('reports tools that are not in the baseline', () => {
    expect(reconcileKnownTools(['search'], names(['search', 'create_issue', 'merge']))).toEqual({
      known: ['search'],
      newTools: ['create_issue', 'merge'],
    });
  });

  it('reports nothing when a reconnect returns the same tools in another order', () => {
    expect(reconcileKnownTools(['a', 'b'], names(['b', 'a'])).newTools).toEqual([]);
  });

  it('does not report a removed tool', () => {
    expect(reconcileKnownTools(['a', 'b'], names(['a'])).newTools).toEqual([]);
  });

  it('keeps no baseline while a server has not reported tools', () => {
    expect(reconcileKnownTools(undefined, names([]))).toEqual({
      known: undefined,
      newTools: [],
    });
  });

  it('keeps an existing baseline while a server has not reported tools', () => {
    expect(reconcileKnownTools(['a'], names([]))).toEqual({ known: ['a'], newTools: [] });
  });

  it('ignores disabled servers', () => {
    expect(reconcileKnownTools(['a'], names(['a', 'b']), false)).toEqual({
      known: ['a'],
      newTools: [],
    });
  });

  it('treats enabled=true the same as undefined', () => {
    expect(reconcileKnownTools(['a'], names(['a', 'b']), true).newTools).toEqual(['b']);
  });

  it('compares upstream names, so a separator change does not flag every tool', () => {
    const renamed = { name: 'github', tools: [{ name: 'github__a' }, { name: 'github__b' }] };
    expect(reconcileKnownTools(['a', 'b'], getToolNames(renamed, '__')).newTools).toEqual([]);
  });
});

describe('upstreamToolName', () => {
  it('strips the server prefix', () => {
    expect(upstreamToolName('github', 'github-search', '-')).toBe('search');
  });

  it('keeps names that do not carry the server prefix', () => {
    expect(upstreamToolName('github', 'plain', '-')).toBe('plain');
  });

  it('falls back to the backend default separator when empty', () => {
    expect(upstreamToolName('x', 'x-a', '')).toBe('a');
  });
});

describe('getToolNames', () => {
  it('maps tool objects to upstream names', () => {
    expect(getToolNames(server(['a', 'b']), '-')).toEqual(['a', 'b']);
  });

  it('returns an empty list when the server has no tools field', () => {
    expect(getToolNames({ name: 'x' }, '-')).toEqual([]);
  });
});

describe('knownToolsFor', () => {
  it('ignores inherited keys, so a server named constructor gets a baseline', () => {
    expect(knownToolsFor({}, 'constructor')).toBeUndefined();
    expect(knownToolsFor({ constructor: ['a'] }, 'constructor')).toEqual(['a']);
  });

  it('returns the stored baseline for a known server', () => {
    expect(knownToolsFor({ github: ['a'] }, 'github')).toEqual(['a']);
    expect(knownToolsFor({ github: ['a'] }, 'slack')).toBeUndefined();
  });
});

describe('seedKnownTools', () => {
  const other = { name: 'slack', tools: [{ name: 'slack-post' }] };

  it('adds a baseline only for servers that have none', () => {
    expect(
      seedKnownTools({ github: ['search'] }, [server(['search', 'merge']), other], '-'),
    ).toEqual({
      github: ['search'],
      slack: ['post'],
    });
  });

  it('returns undefined when nothing changes', () => {
    expect(seedKnownTools({ slack: ['post'] }, [other], '-')).toBeUndefined();
  });

  it('skips disabled servers and servers without tools', () => {
    const disabled = { ...other, enabled: false };
    expect(seedKnownTools({}, [disabled, server([])], '-')).toBeUndefined();
  });

  it('seeds multiple servers incrementally', () => {
    const third = { name: 'jira', tools: [{ name: 'jira-find' }] };
    expect(seedKnownTools({}, [other, third], '-')).toEqual({
      slack: ['post'],
      jira: ['find'],
    });
  });

  it('skips servers whose baseline is an empty array', () => {
    // An empty baseline is a stored baseline: it must not be re-seeded.
    expect(seedKnownTools({ slack: [] }, [other], '-')).toBeUndefined();
  });
});

describe('known tools storage', () => {
  it('scopes the key by user', () => {
    expect(knownToolsStorageKey('alice')).not.toBe(knownToolsStorageKey('bob'));
    expect(knownToolsStorageKey()).toBe('mcphub_known_tools:');
    expect(knownToolsStorageKey('alice')).toBe('mcphub_known_tools:alice');
  });

  it('round-trips the baseline', () => {
    const store = memoryStore();
    writeKnownTools(store, 'k', { github: ['a'] });
    expect(readKnownTools(store, 'k')).toEqual({ github: ['a'] });
  });

  it('returns an empty baseline for missing or malformed data', () => {
    expect(readKnownTools(memoryStore(), 'k')).toEqual({});
    expect(readKnownTools(memoryStore({ k: 'not json' }), 'k')).toEqual({});
    expect(readKnownTools(memoryStore({ k: '{"github":[1]}' }), 'k')).toEqual({});
    expect(readKnownTools(memoryStore({ k: '[1,2]' }), 'k')).toEqual({});
    expect(readKnownTools(memoryStore({ k: 'null' }), 'k')).toEqual({});
  });

  it('rejects non-string tool entries', () => {
    expect(readKnownTools(memoryStore({ k: '{"github":["a",2]}' }), 'k')).toEqual({});
  });

  it('swallows write errors (storage full or blocked)', () => {
    const failing = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(() => writeKnownTools(failing, 'k', { github: ['a'] } as KnownTools)).not.toThrow();
  });

  it('swallows read errors', () => {
    const failing = {
      getItem: () => {
        throw new Error('AccessDenied');
      },
      setItem: () => {},
    };
    expect(readKnownTools(failing, 'k')).toEqual({});
  });
});
