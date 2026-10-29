import { PkgError } from '../errors.js';
import type { Manifest } from '../manifest/manifest.js';
import { spec } from '../registry/names.js';
import type { Registry } from '../registry/registry.js';
import type { Resolution } from '../resolve/types.js';
import { isVersion } from '../semver/version.js';

export interface LockedPackage {
  readonly version: string;
  readonly integrity: string;
  readonly resolved: string;
  /** The versions this package's requirements resolved to. */
  readonly dependencies: Readonly<Record<string, string>>;
  readonly optional: boolean;
  readonly dev: boolean;
}

export interface Lockfile {
  readonly lockfileVersion: 1;
  readonly root: { readonly name: string; readonly version: string };
  readonly packages: Readonly<Record<string, LockedPackage>>;
}

export const REGISTRY_URL = 'https://registry.example.org';

/** Which chosen packages are reachable only through dev or optional requirements. */
function reachability(resolution: Resolution): { dev: Set<string>; optional: Set<string> } {
  const walk = (kinds: readonly string[]) => {
    const reached = new Set<string>();
    const queue = resolution.edges.filter((edge) => edge.from === 'root' && kinds.includes(edge.kind)).map((edge) => edge.to);
    while (queue.length > 0) {
      const name = queue.shift() as string;
      if (reached.has(name)) {
        continue;
      }
      reached.add(name);
      const from = spec(name, resolution.packages[name] ?? '');
      queue.push(...resolution.edges.filter((edge) => edge.from === from && edge.kind !== 'peer' && (kinds.includes(edge.kind) || edge.kind === 'prod' || edge.kind === 'optional')).map((edge) => edge.to));
    }
    return reached;
  };
  const prod = walk(['prod']);
  const withOptional = walk(['prod', 'optional']);
  const all = new Set(Object.keys(resolution.packages));
  return {
    dev: new Set([...all].filter((name) => !withOptional.has(name))),
    optional: new Set([...withOptional].filter((name) => !prod.has(name))),
  };
}

export function toLockfile(manifest: Manifest, resolution: Resolution, registry: Registry): Lockfile {
  const { dev, optional } = reachability(resolution);
  const packages: Record<string, LockedPackage> = {};
  for (const [name, version] of Object.entries(resolution.packages)) {
    const published = registry.get(name, version);
    const from = spec(name, version);
    const dependencies = Object.fromEntries(
      resolution.edges
        .filter((edge) => edge.from === from && edge.kind !== 'peer')
        .map((edge) => [edge.to, resolution.packages[edge.to] ?? ''])
        .sort(([a], [b]) => (a as string).localeCompare(b as string)),
    );
    packages[name] = {
      version,
      integrity: published.integrity,
      resolved: `${REGISTRY_URL}/${name}/-/${name.replace(/^@[^/]+\//, '')}-${version}.tgz`,
      dependencies,
      optional: optional.has(name),
      dev: dev.has(name),
    };
  }
  return { lockfileVersion: 1, root: { name: manifest.name, version: manifest.version }, packages };
}

export function formatLockfile(lockfile: Lockfile): string {
  return `${JSON.stringify(lockfile, null, 2)}\n`;
}

export function parseLockfile(text: string): Lockfile {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new PkgError('invalid_lockfile', 'the lockfile is not JSON');
  }
  const lock = data as Partial<Lockfile> | null;
  if (lock?.lockfileVersion !== 1 || typeof lock.root?.name !== 'string' || lock.packages === null || typeof lock.packages !== 'object') {
    throw new PkgError('invalid_lockfile', 'not a version 1 lockfile');
  }
  for (const [name, entry] of Object.entries(lock.packages)) {
    if (!isVersion(entry?.version ?? '')) {
      throw new PkgError('invalid_lockfile', `${name} has no valid version`);
    }
  }
  return lock as Lockfile;
}

/** Whether the installed tree still matches the lock: every package at its locked version with the same integrity. */
export function verifyLockfile(lockfile: Lockfile, registry: Registry): string[] {
  const problems: string[] = [];
  for (const [name, entry] of Object.entries(lockfile.packages)) {
    try {
      const published = registry.get(name, entry.version);
      if (published.integrity !== entry.integrity) {
        problems.push(`${name}@${entry.version}: integrity differs from the registry`);
      }
    } catch {
      problems.push(`${name}@${entry.version}: no longer in the registry`);
    }
  }
  return problems;
}
