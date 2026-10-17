import { checkManifest } from '../manifest/manifest.js';
import type { Manifest, ManifestInput } from '../manifest/manifest.js';
import { Registry } from '../registry/registry.js';

export interface VersionData {
  readonly deps?: Record<string, string>;
  readonly optional?: Record<string, string>;
  readonly peers?: Record<string, string>;
  readonly license?: string;
  readonly yanked?: boolean;
  readonly deprecated?: string;
}

/** A registry from a compact description, published in the order given: `{ a: { '1.0.0': { deps: { b: '^1' } } } }`. */
export function registryOf(packages: Readonly<Record<string, Readonly<Record<string, VersionData>>>>): Registry {
  const registry = new Registry();
  for (const [name, versions] of Object.entries(packages)) {
    for (const [version, data] of Object.entries(versions)) {
      registry.publish({ name, version, dependencies: data.deps, optionalDependencies: data.optional, peerDependencies: data.peers, license: data.license });
      if (data.yanked === true) {
        registry.yank(name, version);
      }
      if (data.deprecated !== undefined) {
        registry.deprecate(name, version, data.deprecated);
      }
    }
  }
  return registry;
}

/** The project manifest `app@1.0.0` with the given fields. */
export function app(input: Partial<ManifestInput> = {}): Manifest {
  return checkManifest({ name: 'app', version: '1.0.0', ...input });
}
