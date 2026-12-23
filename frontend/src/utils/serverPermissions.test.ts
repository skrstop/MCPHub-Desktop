import { describe, expect, it } from 'vitest';
import { canManageGroup, canManageServer, isNotFoundOrNoAccess } from './serverPermissions';

describe('serverPermissions #1670', () => {
  it('isNotFoundOrNoAccess matches case-insensitively', () => {
    expect(isNotFoundOrNoAccess('Group not found')).toBe(true);
    expect(isNotFoundOrNoAccess("server 'x' NOT FOUND")).toBe(true);
    expect(isNotFoundOrNoAccess('Permission denied')).toBe(false);
    expect(isNotFoundOrNoAccess(undefined)).toBe(false);
    expect(isNotFoundOrNoAccess(null)).toBe(false);
  });

  it('canManageGroup mirrors canManageServer ownership rules', () => {
    const admin = { username: 'root', isAdmin: true };
    const owner = { username: 'alice', isAdmin: false };
    const other = { username: 'mallory', isAdmin: false };
    const group = { owner: 'alice' };
    const server = { owner: 'alice' };
    expect(canManageGroup(group, admin)).toBe(canManageServer(server, admin));
    expect(canManageGroup(group, owner)).toBe(canManageServer(server, owner));
    expect(canManageGroup(group, other)).toBe(canManageServer(server, other));
    expect(canManageGroup(group, other)).toBe(false);
    expect(canManageGroup({ owner: '' }, owner)).toBe(false);
    expect(canManageGroup({ owner: '' }, admin)).toBe(true);
    expect(canManageGroup(group, null)).toBe(false);
  });
});
