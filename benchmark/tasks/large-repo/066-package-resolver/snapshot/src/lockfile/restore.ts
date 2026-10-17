import type { Manifest } from '../manifest/manifest.js';
import { spec } from '../registry/names.js';
import type { Registry } from '../registry/registry.js';
import type { Edge, EdgeKind, Resolution } from '../resolve/types.js';
import type { Lockfile } from './lockfile.js';

/**
 * The resolution a lockfile records, rebuilt with the ranges from the manifest and the registry: the root's
 * requirements on locked packages, and every locked package's requirements on other locked packages.
 */
export function resolutionFromLockfile(lockfile: Lockfile, manifest: Manifest, registry: Registry): Resolution {
  const locked = lockfile.packages;
  const edges: Edge[] = [];
  const add = (from: string, deps: Readonly<Record<string, string>>, kind: EdgeKind) => {
    for (const [name, range] of Object.entries(deps)) {
      if (name in locked) {
        edges.push({ from, to: name, range: kind === 'peer' ? range : (manifest.overrides[name] ?? range), kind });
      }
    }
  };
  add('root', manifest.dependencies, 'prod');
  add('root', manifest.optionalDependencies, 'optional');
  add('root', manifest.devDependencies, 'dev');
  for (const [name, entry] of Object.entries(locked).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const published = registry.get(name, entry.version);
    const from = spec(name, entry.version);
    add(from, published.dependencies, 'prod');
    add(from, published.optionalDependencies, 'optional');
    add(from, published.peerDependencies, 'peer');
  }
  return {
    packages: Object.fromEntries(Object.entries(locked).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, entry]) => [name, entry.version])),
    edges,
    warnings: [],
    skipped: [],
  };
}
