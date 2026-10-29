import { ResolveError } from '../errors.js';
import type { Lockfile } from '../lockfile/lockfile.js';
import type { Manifest } from '../manifest/manifest.js';
import type { Registry } from '../registry/registry.js';
import { resolve } from '../resolve/resolver.js';
import type { Resolution, ResolveOptions } from '../resolve/types.js';
import { vulnerableVersions } from './advisories.js';
import type { Advisory } from './advisories.js';

export interface AuditFix {
  readonly resolution: Resolution;
  /** The vulnerable packages no solution keeps clear of their vulnerable versions, sorted. */
  readonly unfixable: readonly string[];
}

/**
 * Resolves again with every vulnerable version unavailable. When that has no solution, packages are
 * fixed one at a time (by name): a package whose vulnerable versions cannot be avoided together with the
 * fixes kept so far is unfixable, and its vulnerable versions stay allowed.
 */
export function auditFix(
  manifest: Manifest,
  registry: Registry,
  advisories: readonly Advisory[],
  lockfile: Lockfile | null,
  options: Omit<ResolveOptions, 'lockfile' | 'exclude'> = {},
): AuditFix {
  const vulnerable: Record<string, readonly string[]> = {};
  for (const name of [...new Set(advisories.map((advisory) => advisory.package))].sort()) {
    if (!registry.has(name)) {
      continue;
    }
    const versions = vulnerableVersions(
      advisories,
      name,
      registry.versions(name).map((version) => version.version),
    );
    if (versions.length > 0) {
      vulnerable[name] = versions;
    }
  }
  const attempt = (exclude: Readonly<Record<string, readonly string[]>>): Resolution | null => {
    try {
      return resolve(manifest, registry, { ...options, lockfile, exclude });
    } catch (error) {
      if (error instanceof ResolveError && error.code === 'unsatisfiable') {
        return null;
      }
      throw error;
    }
  };
  const everything = attempt(vulnerable);
  if (everything !== null) {
    return { resolution: everything, unfixable: [] };
  }
  let resolution = resolve(manifest, registry, { ...options, lockfile });
  let exclude: Record<string, readonly string[]> = {};
  const unfixable: string[] = [];
  for (const [name, versions] of Object.entries(vulnerable)) {
    const next = { ...exclude, [name]: versions };
    const fixed = attempt(next);
    if (fixed === null) {
      unfixable.push(name);
    } else {
      exclude = next;
      resolution = fixed;
    }
  }
  return { resolution, unfixable };
}
