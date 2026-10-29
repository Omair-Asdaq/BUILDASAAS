import { PkgError } from '../errors.js';
import { parseRange } from '../semver/range.js';
import { compareVersions, formatVersion, isPrerelease, parseVersion } from '../semver/version.js';
import { checkName } from './names.js';
import { integrityOf } from '../util/hash.js';

export type Dependencies = Readonly<Record<string, string>>;

/** One published version of a package. */
export interface PackageVersion {
  readonly name: string;
  readonly version: string;
  readonly dependencies: Dependencies;
  readonly optionalDependencies: Dependencies;
  readonly peerDependencies: Dependencies;
  readonly license: string;
  readonly integrity: string;
  readonly publishedAt: number;
  deprecated: string | null;
  yanked: boolean;
}

export interface PublishInput {
  name: string;
  version: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  license?: string;
  publishedAt?: number;
}

function checkDependencies(owner: string, kind: string, deps: Record<string, string> | undefined): Dependencies {
  const out: Record<string, string> = {};
  for (const [name, range] of Object.entries(deps ?? {})) {
    checkName(name);
    if (name === owner) {
      throw new PkgError('invalid_manifest', `${owner} lists itself in its ${kind}`);
    }
    parseRange(range);
    out[name] = range;
  }
  return Object.freeze(out);
}

/** Every published package version, by name. */
export class Registry {
  private readonly packages = new Map<string, Map<string, PackageVersion>>();
  private readonly tags = new Map<string, Map<string, string>>();
  private clock = 0;

  publish(input: PublishInput): PackageVersion {
    const name = checkName(input.name);
    const version = formatVersion(parseVersion(input.version));
    const versions = this.packages.get(name) ?? new Map<string, PackageVersion>();
    if (versions.has(version)) {
      throw new PkgError('duplicate_version', `${name}@${version} is already published`);
    }
    const dependencies = checkDependencies(name, 'dependencies', input.dependencies);
    const optionalDependencies = checkDependencies(name, 'optionalDependencies', input.optionalDependencies);
    const peerDependencies = checkDependencies(name, 'peerDependencies', input.peerDependencies);
    this.clock += 1;
    const published: PackageVersion = {
      name,
      version,
      dependencies,
      optionalDependencies,
      peerDependencies,
      license: input.license ?? 'MIT',
      integrity: integrityOf(`${name}@${version}:${JSON.stringify([dependencies, optionalDependencies, peerDependencies])}`),
      publishedAt: input.publishedAt ?? this.clock,
      deprecated: null,
      yanked: false,
    };
    versions.set(version, published);
    this.packages.set(name, versions);
    if (!isPrerelease(version)) {
      const latest = this.tags.get(name)?.get('latest');
      if (latest === undefined || compareVersions(version, latest) > 0) {
        this.tag(name, 'latest', version);
      }
    }
    return published;
  }

  has(name: string): boolean {
    return this.packages.has(name);
  }

  names(): string[] {
    return [...this.packages.keys()].sort();
  }

  /** Every version of a package, oldest first; yanked ones included. */
  versions(name: string): PackageVersion[] {
    const versions = this.packages.get(name);
    if (versions === undefined) {
      throw new PkgError('unknown_package', `no package ${name}`);
    }
    return [...versions.values()].sort((a, b) => compareVersions(a.version, b.version));
  }

  get(name: string, version: string): PackageVersion {
    const found = this.packages.get(name)?.get(formatVersion(parseVersion(version)));
    if (found === undefined) {
      throw new PkgError('unknown_version', `${name}@${version} is not published`);
    }
    return found;
  }

  tag(name: string, tag: string, version: string): void {
    this.get(name, version);
    const tags = this.tags.get(name) ?? new Map<string, string>();
    tags.set(tag, formatVersion(parseVersion(version)));
    this.tags.set(name, tags);
  }

  distTags(name: string): Record<string, string> {
    return Object.fromEntries(this.tags.get(name) ?? []);
  }

  /** A yanked version stays published (old lockfiles still install it) but is never chosen afresh. */
  yank(name: string, version: string): void {
    this.get(name, version).yanked = true;
  }

  deprecate(name: string, version: string, message: string): void {
    this.get(name, version).deprecated = message;
  }

  /** The newest release that is not yanked, or the `latest` tag when it is set. */
  latest(name: string): PackageVersion | null {
    const tagged = this.tags.get(name)?.get('latest');
    if (tagged !== undefined) {
      const version = this.get(name, tagged);
      if (!version.yanked) {
        return version;
      }
    }
    const releases = this.versions(name).filter((candidate) => !candidate.yanked && !isPrerelease(candidate.version));
    return releases[releases.length - 1] ?? null;
  }
}
