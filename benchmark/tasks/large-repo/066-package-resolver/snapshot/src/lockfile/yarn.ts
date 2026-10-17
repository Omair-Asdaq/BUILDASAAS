import { PkgError } from '../errors.js';
import type { Manifest } from '../manifest/manifest.js';
import { parseSpec } from '../registry/names.js';
import { isVersion } from '../semver/version.js';
import type { LockedPackage, Lockfile } from './lockfile.js';

/** One entry of a yarn v1 lockfile: the specs it serves and what they resolved to. */
export interface YarnEntry {
  readonly specs: readonly { readonly name: string; readonly range: string }[];
  readonly version: string;
  readonly resolved: string;
  readonly integrity: string;
  readonly dependencies: Readonly<Record<string, string>>;
  readonly optionalDependencies: Readonly<Record<string, string>>;
}

function unquote(text: string): string {
  const trimmed = text.trim();
  return trimmed.startsWith('"') && trimmed.endsWith('"') ? trimmed.slice(1, -1) : trimmed;
}

/** Parses the yarn v1 lockfile format: unindented spec lines, two-space fields, four-space dependency maps. */
export function parseYarnLock(text: string): YarnEntry[] {
  const entries: YarnEntry[] = [];
  let current: { specs: { name: string; range: string }[]; fields: Record<string, string>; maps: Record<string, Record<string, string>> } | null = null;
  let map: Record<string, string> | null = null;
  const finish = () => {
    if (current === null) {
      return;
    }
    const version = current.fields.version;
    if (version === undefined || !isVersion(version)) {
      throw new PkgError('invalid_lockfile', `${current.specs.map((s) => `${s.name}@${s.range}`).join(', ')} has no version`);
    }
    entries.push({
      specs: current.specs,
      version,
      resolved: current.fields.resolved ?? '',
      integrity: current.fields.integrity ?? '',
      dependencies: current.maps.dependencies ?? {},
      optionalDependencies: current.maps.optionalDependencies ?? {},
    });
    current = null;
  };
  text.split(/\r?\n/).forEach((line, index) => {
    if (line.trim() === '' || line.trimStart().startsWith('#')) {
      return;
    }
    const indent = line.length - line.trimStart().length;
    const body = line.trim();
    if (indent === 0) {
      finish();
      if (!body.endsWith(':')) {
        throw new PkgError('invalid_lockfile', `line ${index + 1}: an entry starts with its specs and a colon`);
      }
      const specs = body
        .slice(0, -1)
        .split(/,\s*/)
        .map((part) => parseSpec(unquote(part)));
      current = { specs, fields: {}, maps: {} };
      map = null;
      return;
    }
    if (current === null) {
      throw new PkgError('invalid_lockfile', `line ${index + 1} is outside any entry`);
    }
    const space = body.indexOf(' ');
    if (indent === 2) {
      if (body.endsWith(':')) {
        map = {};
        current.maps[body.slice(0, -1)] = map;
        return;
      }
      map = null;
      current.fields[unquote(body.slice(0, space))] = unquote(body.slice(space + 1));
      return;
    }
    if (map === null || space < 0) {
      throw new PkgError('invalid_lockfile', `line ${index + 1} is indented too far`);
    }
    map[unquote(body.slice(0, space))] = unquote(body.slice(space + 1));
  });
  finish();
  return entries;
}

/**
 * The yarn entries as a pkgsolve lockfile. pkgsolve installs one version per package, so a package locked at
 * two versions cannot be converted. A package is `dev` when only the root's devDependencies reach it.
 */
export function fromYarnLock(entries: readonly YarnEntry[], manifest: Manifest): Lockfile {
  const bySpec = new Map<string, YarnEntry>();
  const byName = new Map<string, YarnEntry>();
  for (const entry of entries) {
    for (const s of entry.specs) {
      bySpec.set(`${s.name}@${s.range}`, entry);
      const other = byName.get(s.name);
      if (other !== undefined && other.version !== entry.version) {
        throw new PkgError('invalid_lockfile', `${s.name} is locked at ${other.version} and ${entry.version}`);
      }
      byName.set(s.name, entry);
    }
  }
  const target = (name: string, range: string) => bySpec.get(`${name}@${range}`)?.version ?? byName.get(name)?.version;
  const reach = (roots: Readonly<Record<string, string>>) => {
    const seen = new Set<string>();
    const queue = Object.keys(roots);
    while (queue.length > 0) {
      const name = queue.shift() as string;
      const entry = byName.get(name);
      if (seen.has(name) || entry === undefined) {
        continue;
      }
      seen.add(name);
      queue.push(...Object.keys(entry.dependencies), ...Object.keys(entry.optionalDependencies));
    }
    return seen;
  };
  const prod = reach({ ...manifest.dependencies, ...manifest.optionalDependencies });
  const required = reach(manifest.dependencies);
  const packages: Record<string, LockedPackage> = {};
  for (const [name, entry] of [...byName.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const dependencies: Record<string, string> = {};
    for (const [dep, range] of [...Object.entries(entry.dependencies), ...Object.entries(entry.optionalDependencies)]) {
      const version = target(dep, range);
      if (version !== undefined) {
        dependencies[dep] = version;
      }
    }
    packages[name] = {
      version: entry.version,
      integrity: entry.integrity,
      resolved: entry.resolved,
      dependencies: Object.fromEntries(Object.entries(dependencies).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
      optional: prod.has(name) && !required.has(name),
      dev: !prod.has(name),
    };
  }
  return { lockfileVersion: 1, root: { name: manifest.name, version: manifest.version }, packages };
}
