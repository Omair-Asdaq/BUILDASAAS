import { ResolveError } from '../errors.js';
import type { Manifest } from '../manifest/manifest.js';
import { spec } from '../registry/names.js';
import type { PackageVersion, Registry } from '../registry/registry.js';
import { satisfies } from '../semver/range.js';
import type { Edge, EdgeKind, Resolution, ResolveOptions, Warning } from './types.js';

interface Requirement {
  readonly from: string;
  readonly name: string;
  readonly range: string;
  readonly kind: EdgeKind;
}

/** The root's requirements, in the order resolution meets them. */
export function rootRequirements(manifest: Manifest, includeDev: boolean): Requirement[] {
  const out: Requirement[] = [];
  const add = (deps: Readonly<Record<string, string>>, kind: EdgeKind) => {
    for (const [name, range] of Object.entries(deps)) {
      out.push({ from: 'root', name, range: manifest.overrides[name] ?? range, kind });
    }
  };
  add(manifest.dependencies, 'prod');
  add(manifest.optionalDependencies, 'optional');
  if (includeDev) {
    add(manifest.devDependencies, 'dev');
  }
  return out;
}

/** A chosen version's own requirements: dependencies, then optional ones. */
export function requirementsOf(version: PackageVersion, overrides: Readonly<Record<string, string>>): Requirement[] {
  const from = spec(version.name, version.version);
  return [
    ...Object.entries(version.dependencies).map(([name, range]): Requirement => ({ from, name, range: overrides[name] ?? range, kind: 'prod' })),
    ...Object.entries(version.optionalDependencies).map(([name, range]): Requirement => ({ from, name, range: overrides[name] ?? range, kind: 'optional' })),
  ];
}

/**
 * Greedy resolution: breadth first from the root, the first requirement on a package picks its version (the
 * locked one if it fits, otherwise the newest the range allows, yanked versions aside). Every later
 * requirement must be satisfied by that version.
 */
export function resolve(manifest: Manifest, registry: Registry, options: ResolveOptions = {}): Resolution {
  const chosen = new Map<string, PackageVersion>();
  const edges: Edge[] = [];
  const warnings: Warning[] = [];
  const skipped = new Set<string>();
  const queue = rootRequirements(manifest, options.includeDev ?? false);
  for (let index = 0; index < queue.length; index += 1) {
    const requirement = queue[index] as Requirement;
    const optional = requirement.kind === 'optional';
    const existing = chosen.get(requirement.name);
    if (existing !== undefined) {
      if (!satisfies(existing.version, requirement.range)) {
        if (optional) {
          continue;
        }
        throw new ResolveError('conflict', requirement.name, `${requirement.from} needs ${requirement.name}@${requirement.range}, but ${existing.version} was already chosen`);
      }
      edges.push({ from: requirement.from, to: requirement.name, range: requirement.range, kind: requirement.kind });
      continue;
    }
    if (skipped.has(requirement.name)) {
      continue;
    }
    if (!registry.has(requirement.name)) {
      if (optional) {
        skipped.add(requirement.name);
        warnings.push({ code: 'skipped_optional', package: requirement.name, reason: 'not in the registry' });
        continue;
      }
      throw new ResolveError('unknown_package', requirement.name, `no package ${requirement.name} (needed by ${requirement.from})`);
    }
    const versions = registry.versions(requirement.name);
    const locked = options.lockfile?.packages[requirement.name]?.version;
    const lockedVersion = locked === undefined ? undefined : versions.find((candidate) => candidate.version === locked && satisfies(candidate.version, requirement.range));
    const pick = lockedVersion ?? [...versions].reverse().find((candidate) => !candidate.yanked && satisfies(candidate.version, requirement.range));
    if (pick === undefined) {
      if (optional) {
        skipped.add(requirement.name);
        warnings.push({ code: 'skipped_optional', package: requirement.name, reason: `no version matches ${requirement.range}` });
        continue;
      }
      throw new ResolveError('no_matching_version', requirement.name, `no version of ${requirement.name} matches ${requirement.range} (needed by ${requirement.from})`);
    }
    chosen.set(requirement.name, pick);
    edges.push({ from: requirement.from, to: requirement.name, range: requirement.range, kind: requirement.kind });
    if (pick.deprecated !== null) {
      warnings.push({ code: 'deprecated', package: spec(pick.name, pick.version), message: pick.deprecated });
    }
    queue.push(...requirementsOf(pick, manifest.overrides));
  }
  for (const version of chosen.values()) {
    for (const [peer, range] of Object.entries(version.peerDependencies)) {
      const found = chosen.get(peer);
      if (found === undefined) {
        warnings.push({ code: 'missing_peer', package: spec(version.name, version.version), peer });
      } else if (!satisfies(found.version, range)) {
        warnings.push({ code: 'peer_mismatch', package: spec(version.name, version.version), peer, range, found: found.version });
      } else {
        edges.push({ from: spec(version.name, version.version), to: peer, range, kind: 'peer' });
      }
    }
  }
  return {
    packages: Object.fromEntries([...chosen.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, version]) => [name, version.version])),
    edges,
    warnings,
    skipped: [...skipped].sort(),
  };
}
