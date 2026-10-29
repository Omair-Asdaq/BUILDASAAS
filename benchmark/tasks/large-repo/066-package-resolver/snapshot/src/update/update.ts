import { PkgError } from '../errors.js';
import type { Lockfile } from '../lockfile/lockfile.js';
import type { Manifest } from '../manifest/manifest.js';
import type { Registry } from '../registry/registry.js';
import { satisfies } from '../semver/range.js';

export interface RangeUpdate {
  readonly name: string;
  readonly kind: 'dependencies' | 'devDependencies' | 'optionalDependencies';
  readonly from: string;
  readonly to: string;
}

/** The prefix a new range keeps from the old one: `~` stays `~`, an exact version stays exact, anything else becomes `^`. */
function prefixOf(range: string): string {
  const trimmed = range.trim();
  if (trimmed.startsWith('~')) {
    return '~';
  }
  return /^\d+\.\d+\.\d+$/.test(trimmed) ? '' : '^';
}

/**
 * `update --latest`: every named root requirement (all of them when none are named) whose range does not
 * allow the registry's latest is rewritten to allow it. Naming a package the root does not require is an error.
 */
export function latestRanges(manifest: Manifest, registry: Registry, names: readonly string[] = []): { manifest: Manifest; updates: RangeUpdate[] } {
  const kinds = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;
  for (const name of names) {
    if (!kinds.some((kind) => name in manifest[kind])) {
      throw new PkgError('unknown_package', `${name} is not a dependency`);
    }
  }
  const updates: RangeUpdate[] = [];
  const next: Record<(typeof kinds)[number], Record<string, string>> = {
    dependencies: { ...manifest.dependencies },
    devDependencies: { ...manifest.devDependencies },
    optionalDependencies: { ...manifest.optionalDependencies },
  };
  for (const kind of kinds) {
    for (const [name, range] of Object.entries(manifest[kind])) {
      if ((names.length > 0 && !names.includes(name)) || !registry.has(name)) {
        continue;
      }
      const latest = registry.latest(name);
      if (latest === null || satisfies(latest.version, range)) {
        continue;
      }
      const to = `${prefixOf(range)}${latest.version}`;
      next[kind][name] = to;
      updates.push({ name, kind, from: range, to });
    }
  }
  updates.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { manifest: { ...manifest, ...next }, updates };
}

/** `update <names>`: the lockfile without those packages, so resolving again picks the newest their ranges allow. */
export function unlock(lockfile: Lockfile, names: readonly string[]): Lockfile {
  for (const name of names) {
    if (!(name in lockfile.packages)) {
      throw new PkgError('unknown_package', `${name} is not installed`);
    }
  }
  return { ...lockfile, packages: Object.fromEntries(Object.entries(lockfile.packages).filter(([name]) => !names.includes(name))) };
}
