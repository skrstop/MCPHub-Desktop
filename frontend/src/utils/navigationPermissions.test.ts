import { describe, it, expect } from 'vitest';
import {
  canManageUsers,
  canManageSkills,
  canViewSystemLogs,
  canViewActivity,
  type NavigationUser,
} from './navigationPermissions';

describe('navigationPermissions', () => {
  it('canManageUsers: null/undefined user is denied', () => {
    expect(canManageUsers(null)).toBe(false);
    expect(canManageUsers(undefined)).toBe(false);
  });

  it('canManageUsers: non-admin is denied even with the permission', () => {
    const user: NavigationUser = { isAdmin: false, permissions: ['x'] };
    expect(canManageUsers(user)).toBe(false);
  });

  it('canManageUsers: admin without permissions field is denied', () => {
    expect(canManageUsers({ isAdmin: true })).toBe(false);
    expect(canManageUsers({ isAdmin: true, permissions: undefined })).toBe(false);
  });

  it('canManageUsers: admin with permissions lacking "x" is denied', () => {
    expect(canManageUsers({ isAdmin: true, permissions: [] })).toBe(false);
    expect(canManageUsers({ isAdmin: true, permissions: ['other'] })).toBe(false);
  });

  it('canManageUsers: admin holding "x" is granted', () => {
    expect(canManageUsers({ isAdmin: true, permissions: ['x'] })).toBe(true);
  });

  it('admin-only predicates: granted for admin, denied otherwise', () => {
    for (const fn of [canViewSystemLogs, canViewActivity, canManageSkills]) {
      expect(fn(null)).toBe(false);
      expect(fn(undefined)).toBe(false);
      expect(fn({ isAdmin: false })).toBe(false);
      expect(fn({ isAdmin: true })).toBe(true);
    }
  });
});
