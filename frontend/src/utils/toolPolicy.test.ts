import { describe, expect, it } from 'vitest';
import type { ToolPolicyRule } from '../types';
import {
  evaluateToolPolicy,
  findMissingToolPolicyReferences,
  validateToolPolicies,
} from './toolPolicy';

const rule = (over: Partial<ToolPolicyRule> = {}): ToolPolicyRule =>
  ({ id: 'r1', effect: 'allow', ...over }) as ToolPolicyRule;

describe('findMissingToolPolicyReferences', () => {
  it('returns empty when every reference resolves', () => {
    const rules = [
      rule({ id: 'a', serverId: 's1', keyId: 'k1', groupId: 'g1' }),
      rule({ id: 'b' }),
    ];
    expect(
      findMissingToolPolicyReferences(rules, { serverId: ['s1'], keyId: ['k1'], groupId: ['g1'] }),
    ).toEqual([]);
  });

  it('reports each missing selector per rule', () => {
    const rules = [
      rule({ id: 'a', serverId: 'gone', keyId: 'gone2', groupId: 'gone3' }),
    ];
    expect(
      findMissingToolPolicyReferences(rules, { serverId: [], keyId: [], groupId: [] }),
    ).toEqual([
      { policyId: 'a', selector: 'serverId', value: 'gone' },
      { policyId: 'a', selector: 'keyId', value: 'gone2' },
      { policyId: 'a', selector: 'groupId', value: 'gone3' },
    ]);
  });
});

describe('validateToolPolicies', () => {
  it('accepts a valid rule list', () => {
    expect(() =>
      validateToolPolicies([
        rule({ id: 'x', effect: 'deny', username: 'u', tool: 't' }),
      ]),
    ).not.toThrow();
  });

  it('rejects non-array input', () => {
    expect(() => validateToolPolicies({})).toThrow('toolPolicies must be an array');
  });

  it('rejects null/ non-object / array rules', () => {
    expect(() => validateToolPolicies([null])).toThrow();
    expect(() => validateToolPolicies([1])).toThrow();
    expect(() => validateToolPolicies([[]])).toThrow();
  });

  it('rejects missing, blank or duplicate ids', () => {
    expect(() => validateToolPolicies([rule({ id: undefined })])).toThrow();
    expect(() => validateToolPolicies([rule({ id: '  ' })])).toThrow();
    expect(() => validateToolPolicies([rule({ id: 'dup' }), rule({ id: 'dup' })])).toThrow();
  });

  it('rejects effects other than allow/deny', () => {
    expect(() => validateToolPolicies([rule({ effect: 'maybe' as unknown as 'allow' })])).toThrow();
  });

  it('rejects unknown keys', () => {
    expect(() => validateToolPolicies([rule({ id: 'r', extra: 1 } as never)])).toThrow();
  });

  it('rejects non-string or blank selector values', () => {
    expect(() => validateToolPolicies([rule({ id: 'r', username: 5 } as never)])).toThrow();
    expect(() => validateToolPolicies([rule({ id: 'r', tool: ' ' })])).toThrow();
  });
});

describe('evaluateToolPolicy', () => {
  it('allows when no rules apply', () => {
    expect(evaluateToolPolicy([], {}, {})).toEqual({
      decision: 'allow',
      reason: 'no-applicable-allow',
      policyId: undefined,
    });
  });

  it('filters rules by subject and returns matching deny first', () => {
    const rules = [
      rule({ id: 'd', effect: 'deny', username: 'u', serverId: 's' }),
      rule({ id: 'a', effect: 'allow', username: 'u' }),
    ];
    expect(evaluateToolPolicy(rules, { username: 'u' }, { serverId: 's' })).toEqual({
      decision: 'deny',
      reason: 'matching-deny',
      policyId: 'd',
    });
  });

  it('ignores deny rules whose tool does not match', () => {
    const rules = [rule({ id: 'd', effect: 'deny', tool: 'other' })];
    expect(evaluateToolPolicy(rules, {}, { tool: 't' }).decision).toBe('allow');
  });

  it('skips deny rules in potential mode when the rule pins a tool', () => {
    const rules = [rule({ id: 'd', effect: 'deny', tool: 't' })];
    expect(evaluateToolPolicy(rules, {}, {}, true).decision).toBe('allow');
  });

  it('denies with no-matching-allow when allows exist but none match', () => {
    const rules = [
      rule({ id: 'a1', effect: 'allow', serverId: 's1' }),
      rule({ id: 'a2', effect: 'allow', serverId: 's2' }),
    ];
    expect(evaluateToolPolicy(rules, {}, { serverId: 's3' })).toEqual({
      decision: 'deny',
      reason: 'no-matching-allow',
    });
  });

  it('returns matching-allow with the policy id', () => {
    const rules = [rule({ id: 'ok', effect: 'allow', tool: 't' })];
    expect(evaluateToolPolicy(rules, {}, { tool: 't' })).toEqual({
      decision: 'allow',
      reason: 'matching-allow',
      policyId: 'ok',
    });
  });

  it('matches potential calls when the target tool is undefined', () => {
    const rules = [rule({ id: 'p', effect: 'allow', tool: 't' })];
    expect(evaluateToolPolicy(rules, {}, {}, true)).toEqual({
      decision: 'allow',
      reason: 'matching-allow',
      policyId: 'p',
    });
  });

  it('matches on keyId subject and groupId target', () => {
    const rules = [rule({ id: 'k', effect: 'allow', keyId: 'k1', groupId: 'g1' })];
    expect(evaluateToolPolicy(rules, { keyId: 'k1' }, { groupId: 'g1' }).policyId).toBe('k');
    expect(evaluateToolPolicy(rules, { keyId: 'k2' }, { groupId: 'g1' }).decision).toBe('allow');
    expect(evaluateToolPolicy(rules, { keyId: 'k1' }, { groupId: 'g2' }).decision).toBe('deny');
  });
});
