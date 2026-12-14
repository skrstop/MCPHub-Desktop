/**
 * Mirror of Rust `mcp::progress::package_manager_kind` — normalize a server
 * `command` to its package-manager kind. Tolerates path prefixes
 * (`/usr/local/bin/npx`), Windows shim extensions (`.cmd`/`.exe`/`.ps1`) and
 * the bunx alias (npm registry, same as npx). Returns null for anything else.
 */
export type PackageManagerKind = 'npx' | 'uvx';

export function packageManagerKind(command?: string | null): PackageManagerKind | null {
  if (!command) return null;
  const base = command.split(/[\\/]/).pop() ?? command;
  const lower = base.toLowerCase().replace(/\.(cmd|exe|ps1)$/, '');
  if (lower === 'npx' || lower === 'bunx') return 'npx';
  if (lower === 'uvx') return 'uvx';
  return null;
}

/** Whether a server command is a package-manager-backed stdio server. */
export function isPackageManagerCommand(command?: string | null): boolean {
  return packageManagerKind(command) !== null;
}
