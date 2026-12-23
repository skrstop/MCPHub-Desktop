import { describe, expect, it } from 'vitest';
import type { ServerFormData } from '../types';
import {
  getGraphQLSource,
  isGraphQLSourceReady,
  shouldAutoAnalyzeGraphQLSource,
} from './graphqlSourceAnalysis';

const form = (graphql: Record<string, unknown>): ServerFormData =>
  ({ type: 'graphql', graphql }) as unknown as ServerFormData;

const readyGraphql = {
  endpoint: 'https://api.example.com/graphql',
  schemaInputMode: 'inline',
  schema: 'type Query { a: String }',
  operations: [{ inputMode: 'inline', document: 'query A { a }' }],
};

describe('graphqlSourceAnalysis', () => {
  it('getGraphQLSource: inline mode, value from schema, no root required', () => {
    const s = getGraphQLSource(form(readyGraphql));
    expect(s.mode).toBe('inline');
    expect(s.value).toBe('type Query { a: String }');
    expect(s.root).toBe('');
    expect(s.requiresRoot).toBe(false);
    expect(s.operationsReady).toBe(true);
    expect(s.key).not.toBe('');
  });

  it('getGraphQLSource: path mode requires root and reads value from schemaPath', () => {
    const s = getGraphQLSource(
      form({ ...readyGraphql, schemaInputMode: 'path', schemaPath: 'schema.graphql', root: '/srv' }),
    );
    expect(s.mode).toBe('path');
    expect(s.value).toBe('schema.graphql');
    expect(s.requiresRoot).toBe(true);
    expect(s.root).toBe('/srv');
  });

  it('getGraphQLSource: key changes when an operation document changes', () => {
    const a = getGraphQLSource(form(readyGraphql)).key;
    const b = getGraphQLSource(
      form({ ...readyGraphql, operations: [{ inputMode: 'inline', document: 'query B { a }' }] }),
    ).key;
    expect(a).not.toBe(b);
    expect(getGraphQLSource(form(readyGraphql)).key).toBe(a);
  });

  it('isGraphQLSourceReady: false when an operation misses its source', () => {
    expect(isGraphQLSourceReady(getGraphQLSource(form(readyGraphql)))).toBe(true);
    expect(
      isGraphQLSourceReady(
        getGraphQLSource(form({ ...readyGraphql, operations: [{ inputMode: 'inline', document: '' }] })),
      ),
    ).toBe(false);
    expect(
      isGraphQLSourceReady(getGraphQLSource(form({ ...readyGraphql, schema: '' }))),
    ).toBe(false);
    expect(
      isGraphQLSourceReady(
        getGraphQLSource(form({ ...readyGraphql, schemaInputMode: 'path', schemaPath: 's.graphql' })),
      ),
    ).toBe(false);
  });

  it('shouldAutoAnalyzeGraphQLSource: rejects edit, non-graphql, non-http endpoint, unchanged key', () => {
    const source = getGraphQLSource(form(readyGraphql));
    const base = {
      serverType: 'graphql' as const,
      endpoint: 'https://api.example.com/graphql',
      source,
      analyzedSourceKey: null,
    };
    expect(shouldAutoAnalyzeGraphQLSource({ ...base, isEdit: true })).toBe(false);
    expect(
      shouldAutoAnalyzeGraphQLSource({ ...base, isEdit: false, serverType: 'stdio' }),
    ).toBe(false);
    expect(
      shouldAutoAnalyzeGraphQLSource({ ...base, isEdit: false, endpoint: 'ftp://x' }),
    ).toBe(false);
    expect(
      shouldAutoAnalyzeGraphQLSource({ ...base, isEdit: false, analyzedSourceKey: source.key }),
    ).toBe(false);
    expect(shouldAutoAnalyzeGraphQLSource({ ...base, isEdit: false })).toBe(true);
  });

  it('shouldAutoAnalyzeGraphQLSource: not ready source is rejected', () => {
    const source = getGraphQLSource(
      form({ ...readyGraphql, operations: [{ inputMode: 'inline', document: '' }] }),
    );
    expect(
      shouldAutoAnalyzeGraphQLSource({
        isEdit: false,
        serverType: 'graphql',
        endpoint: 'https://api.example.com/graphql',
        source,
        analyzedSourceKey: null,
      }),
    ).toBe(false);
  });
});
