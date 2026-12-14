import { describe, expect, it } from 'vitest';
import { isPackageManagerCommand, packageManagerKind } from './packageManager';

describe('packageManagerKind', () => {
  it('matches plain npx/uvx/bunx commands', () => {
    expect(packageManagerKind('npx')).toBe('npx');
    expect(packageManagerKind('bunx')).toBe('npx');
    expect(packageManagerKind('uvx')).toBe('uvx');
  });

  it('tolerates path prefixes, Windows shims and case', () => {
    expect(packageManagerKind('/usr/local/bin/npx')).toBe('npx');
    expect(packageManagerKind('C:\\tools\\uvx.exe')).toBe('uvx');
    expect(packageManagerKind('npx.cmd')).toBe('npx');
    expect(packageManagerKind('UVX.PS1')).toBe('uvx');
    expect(packageManagerKind('./node_modules/.bin/npx')).toBe('npx');
  });

  it('rejects non-package-manager commands', () => {
    expect(packageManagerKind('pnpm')).toBeNull();
    expect(packageManagerKind('node')).toBeNull();
    expect(packageManagerKind('npx-helper')).toBeNull();
    expect(packageManagerKind('')).toBeNull();
    expect(packageManagerKind(undefined)).toBeNull();
    expect(isPackageManagerCommand(null)).toBe(false);
  });
});
