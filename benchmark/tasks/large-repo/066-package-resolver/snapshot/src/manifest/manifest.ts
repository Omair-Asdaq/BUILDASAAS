import { PkgError } from '../errors.js';
import { checkName } from '../registry/names.js';
import { parseRange } from '../semver/range.js';
import { formatVersion, parseVersion } from '../semver/version.js';

/** A project's package.json, the parts resolution reads. */
export interface Manifest {
  readonly name: string;
  readonly version: string;
  readonly dependencies: Readonly<Record<string, string>>;
  readonly devDependencies: Readonly<Record<string, string>>;
  readonly optionalDependencies: Readonly<Record<string, string>>;
  readonly peerDependencies: Readonly<Record<string, string>>;
  /** Ranges that replace every requirement on a package, wherever it comes from. */
  readonly overrides: Readonly<Record<string, string>>;
  readonly workspaces: readonly string[];
  readonly scripts: Readonly<Record<string, string>>;
  readonly license: string;
}

export type ManifestInput = Partial<Omit<Manifest, 'name' | 'version'>> & { name: string; version?: string };

function dependencyMap(owner: string, kind: string, value: unknown): Record<string, string> {
  if (value === undefined) {
    return {};
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new PkgError('invalid_manifest', `${kind} must map names to ranges`);
  }
  const out: Record<string, string> = {};
  for (const [name, range] of Object.entries(value)) {
    checkName(name);
    if (name === owner) {
      throw new PkgError('invalid_manifest', `${owner} cannot depend on itself`);
    }
    if (typeof range !== 'string') {
      throw new PkgError('invalid_manifest', `${kind}.${name} must be a range`);
    }
    parseRange(range);
    out[name] = range;
  }
  return out;
}

export function checkManifest(input: ManifestInput): Manifest {
  const name = checkName(input.name);
  const dependencies = dependencyMap(name, 'dependencies', input.dependencies);
  const devDependencies = dependencyMap(name, 'devDependencies', input.devDependencies);
  const optionalDependencies = dependencyMap(name, 'optionalDependencies', input.optionalDependencies);
  for (const dep of Object.keys(optionalDependencies)) {
    if (dep in dependencies) {
      throw new PkgError('invalid_manifest', `${dep} is both a dependency and an optional dependency`);
    }
  }
  return {
    name,
    version: formatVersion(parseVersion(input.version ?? '0.0.0')),
    dependencies,
    devDependencies,
    optionalDependencies,
    peerDependencies: dependencyMap(name, 'peerDependencies', input.peerDependencies),
    overrides: dependencyMap(name, 'overrides', input.overrides),
    workspaces: [...(input.workspaces ?? [])],
    scripts: { ...(input.scripts ?? {}) },
    license: input.license ?? 'UNLICENSED',
  };
}

/** The manifest as package.json text, keys in npm's order. */
export function formatManifest(manifest: Manifest): string {
  const out: Record<string, unknown> = { name: manifest.name, version: manifest.version, license: manifest.license };
  for (const key of ['scripts', 'dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'overrides'] as const) {
    if (Object.keys(manifest[key]).length > 0) {
      out[key] = Object.fromEntries(Object.entries(manifest[key]).sort(([a], [b]) => a.localeCompare(b)));
    }
  }
  if (manifest.workspaces.length > 0) {
    out.workspaces = manifest.workspaces;
  }
  return `${JSON.stringify(out, null, 2)}\n`;
}

/** The manifest with a dependency added or its range changed (`kind` defaults to dependencies). */
export function withDependency(manifest: Manifest, name: string, range: string, kind: 'dependencies' | 'devDependencies' | 'optionalDependencies' = 'dependencies'): Manifest {
  checkName(name);
  parseRange(range);
  const others = (['dependencies', 'devDependencies', 'optionalDependencies'] as const).filter((other) => other !== kind);
  const cleaned = Object.fromEntries(others.map((other) => [other, Object.fromEntries(Object.entries(manifest[other]).filter(([dep]) => dep !== name))]));
  return { ...manifest, ...cleaned, [kind]: { ...manifest[kind], [name]: range } };
}

export function withoutDependency(manifest: Manifest, name: string): Manifest {
  const strip = (deps: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(deps).filter(([dep]) => dep !== name));
  return { ...manifest, dependencies: strip(manifest.dependencies), devDependencies: strip(manifest.devDependencies), optionalDependencies: strip(manifest.optionalDependencies) };
}
