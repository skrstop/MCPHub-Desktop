import { describe, it, expect } from 'vitest';
import {
  canManageUsers,
  canManageSkills,
  canViewSystemLogs,
  canViewActivity,
  canViewServers,
  canViewGroups,
  canViewPrompts,
  canViewResources,
  canViewMarket,
  canViewRag,
  canViewDecision,
  type NavigationUser,
} from './navigationPermissions';

describe('navigationPermissions', () => {
  it('canManageUsers: null/undefined user is denied', () => {
    expect(canManageUsers(null)).toBe(false);
    expect(canManageUsers(undefined)).toBe(false);
  });

  it('canManageUsers: non-admin is denied even with the permission', () => {
    const user: NavigationUser = { isAdmin: false, domainPermissions: ['x'] };
    expect(canManageUsers(user)).toBe(false);
  });

  it('canManageUsers: admin without permissions field is granted (desktop has no per-user permission system)', () => {
    expect(canManageUsers({ isAdmin: true })).toBe(true);
    expect(canManageUsers({ isAdmin: true, domainPermissions: undefined })).toBe(true);
  });

  it('canManageUsers: admin with empty domainPermissions is granted (admin fallback)', () => {
    expect(canManageUsers({ isAdmin: true, domainPermissions: [] })).toBe(true);
  });

  it('route guards: denied for null/undefined/non-admin without grants', () => {
    for (const fn of [canViewSystemLogs, canViewActivity, canManageSkills]) {
      expect(fn(null)).toBe(false);
      expect(fn(undefined)).toBe(false);
      expect(fn({ isAdmin: false })).toBe(false);
      expect(fn({ isAdmin: false, domainPermissions: [] })).toBe(false);
    }
  });

  it('route guards: admin always granted', () => {
    for (const fn of [canViewSystemLogs, canViewActivity, canManageSkills]) {
      expect(fn({ isAdmin: true })).toBe(true);
    }
  });

  it('route guards: granted via parent point or leaf point (menu/route 同源)', () => {
    expect(canViewSystemLogs({ isAdmin: false, domainPermissions: ['logs'] })).toBe(true);
    expect(canViewActivity({ isAdmin: false, domainPermissions: ['activity'] })).toBe(true);
    expect(canManageSkills({ isAdmin: false, domainPermissions: ['skills'] })).toBe(true);
    expect(canViewSystemLogs({ isAdmin: false, domainPermissions: ['logs.view'] })).toBe(true);
    expect(canViewActivity({ isAdmin: false, domainPermissions: ['activity.manage'] })).toBe(true);
    expect(canManageSkills({ isAdmin: false, domainPermissions: ['skills.view'] })).toBe(true);
    expect(canViewSystemLogs({ isAdmin: false, domainPermissions: ['activity.view'] })).toBe(false);
    expect(canViewActivity({ isAdmin: false, domainPermissions: ['logs.view'] })).toBe(false);
  });
  // ── T3.5：7 目录路由守卫（表驱动三态）──
  const directoryGuards: Array<[string, (u: NavigationUser) => boolean, string, string]> = [
    ['canViewServers', canViewServers, 'servers', 'servers.view'],
    ['canViewGroups', canViewGroups, 'groups', 'groups.view'],
    ['canViewPrompts', canViewPrompts, 'prompts', 'prompts.manage'],
    ['canViewResources', canViewResources, 'resources', 'resources.manage'],
    ['canViewMarket', canViewMarket, 'market', 'market.view'],
    ['canViewRag', canViewRag, 'rag', 'rag.view'],
    ['canViewDecision', canViewDecision, 'decision', 'decision.view'],
  ];

  it.each(directoryGuards)('%s: admin always granted', (_name, fn) => {
    expect(fn({ isAdmin: true })).toBe(true);
    expect(fn({ isAdmin: true, domainPermissions: [] })).toBe(true);
  });

  it.each(directoryGuards)('%s: granted via parent or leaf point', (_name, fn, parent, leaf) => {
    expect(fn({ isAdmin: false, domainPermissions: [parent] })).toBe(true);
    expect(fn({ isAdmin: false, domainPermissions: [leaf] })).toBe(true);
  });

  it.each(directoryGuards)('%s: fail-closed for null / no grants / other domain', (_name, fn, parent, leaf) => {
    expect(fn(null)).toBe(false);
    expect(fn(undefined)).toBe(false);
    expect(fn({ isAdmin: false })).toBe(false);
    expect(fn({ isAdmin: false, domainPermissions: [] })).toBe(false);
    const other = parent === 'servers' ? 'groups' : 'servers';
    expect(fn({ isAdmin: false, domainPermissions: [other, leaf === 'prompts.manage' ? 'servers.view' : 'prompts.manage'] })).toBe(false);
  });
});

