import type { Manifest } from '../manifest/manifest.js';
import type { Registry } from '../registry/registry.js';
import type { Resolution } from '../resolve/types.js';
import { satisfies } from '../semver/range.js';
import { compareVersions, isPrerelease } from '../semver/version.js';
import { versionDiff } from '../semver/describe.js';
import type { VersionDiff } from '../semver/describe.js';

export type DependencyKind = 'dependencies' | 'devDependencies' | 'optionalDependencies';

export interface OutdatedRow {
  readonly name: string;
  readonly kind: DependencyKind;
  readonly current: string;
  /** The newest version the manifest's range (or its override) allows. */
  readonly wanted: string;
  /** The registry's latest. */
  readonly latest: string;
  /** How far `current` is behind `latest`. */
  readonly behind: VersionDiff | null;
}

/** The root's installed requirements that are behind what their range wants or the registry's latest, by name. */
export function outdated(manifest: Manifest, resolution: Resolution, registry: Registry): OutdatedRow[] {
  const rows: OutdatedRow[] = [];
  for (const kind of ['dependencies', 'devDependencies', 'optionalDependencies'] as const) {
    for (const [name, declared] of Object.entries(manifest[kind])) {
      const current = resolution.packages[name];
      if (current === undefined || !registry.has(name)) {
        continue;
      }
      const range = manifest.overrides[name] ?? declared;
      const allowed = registry.versions(name).filter((candidate) => !candidate.yanked && satisfies(candidate.version, range));
      const wanted = allowed[allowed.length - 1]?.version ?? current;
      const latest = registry.latest(name)?.version ?? current;
      const behindWanted = compareVersions(current, wanted) < 0;
      const behindLatest = compareVersions(current, latest) < 0 && !isPrerelease(latest);
      if (behindWanted || behindLatest) {
        rows.push({ name, kind, current, wanted, latest, behind: behindLatest ? versionDiff(current, latest) : null });
      }
    }
  }
  return rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
