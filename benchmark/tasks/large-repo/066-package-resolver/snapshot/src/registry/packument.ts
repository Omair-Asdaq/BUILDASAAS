import { PkgError } from '../errors.js';
import { compareVersions } from '../semver/version.js';
import { Registry } from './registry.js';

/** A package's registry document: every version, its dist-tags and publish times. */
export interface Packument {
  readonly name: string;
  readonly 'dist-tags': Readonly<Record<string, string>>;
  readonly versions: Readonly<
    Record<
      string,
      {
        readonly dependencies: Readonly<Record<string, string>>;
        readonly optionalDependencies: Readonly<Record<string, string>>;
        readonly peerDependencies: Readonly<Record<string, string>>;
        readonly license: string;
        readonly integrity: string;
        readonly deprecated?: string;
        readonly yanked?: true;
      }
    >
  >;
  readonly time: Readonly<Record<string, number>>;
}

export function toPackument(registry: Registry, name: string): Packument {
  const versions: Record<string, Packument['versions'][string]> = {};
  const time: Record<string, number> = {};
  for (const version of registry.versions(name)) {
    versions[version.version] = {
      dependencies: version.dependencies,
      optionalDependencies: version.optionalDependencies,
      peerDependencies: version.peerDependencies,
      license: version.license,
      integrity: version.integrity,
      ...(version.deprecated === null ? {} : { deprecated: version.deprecated }),
      ...(version.yanked ? { yanked: true as const } : {}),
    };
    time[version.version] = version.publishedAt;
  }
  return { name, 'dist-tags': registry.distTags(name), versions, time };
}

export function exportRegistry(registry: Registry): Packument[] {
  return registry.names().map((name) => toPackument(registry, name));
}

/** A registry rebuilt from documents: versions published in time order, then yanks, deprecations and tags. */
export function importRegistry(packuments: readonly Packument[]): Registry {
  const registry = new Registry();
  const all = packuments.flatMap((doc) => Object.keys(doc.versions).map((version) => ({ doc, version, at: doc.time[version] ?? 0 })));
  all.sort((a, b) => a.at - b.at || (a.doc.name < b.doc.name ? -1 : a.doc.name > b.doc.name ? 1 : 0) || compareVersions(a.version, b.version));
  for (const { doc, version, at } of all) {
    const data = doc.versions[version] as Packument['versions'][string];
    const published = registry.publish({
      name: doc.name,
      version,
      dependencies: { ...data.dependencies },
      optionalDependencies: { ...data.optionalDependencies },
      peerDependencies: { ...data.peerDependencies },
      license: data.license,
      publishedAt: at,
    });
    if (published.integrity !== data.integrity) {
      throw new PkgError('invalid_manifest', `${doc.name}@${version}: integrity does not match its contents`);
    }
    if (data.deprecated !== undefined) {
      registry.deprecate(doc.name, version, data.deprecated);
    }
    if (data.yanked === true) {
      registry.yank(doc.name, version);
    }
  }
  for (const doc of packuments) {
    for (const [tag, version] of Object.entries(doc['dist-tags'])) {
      registry.tag(doc.name, tag, version);
    }
  }
  return registry;
}
