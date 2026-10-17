import { PkgError } from '../errors.js';
import type { Manifest } from '../manifest/manifest.js';
import type { Registry } from '../registry/registry.js';
import { resolve } from '../resolve/resolver.js';
import type { Resolution, ResolveOptions } from '../resolve/types.js';
import { satisfies } from '../semver/range.js';

export interface Workspace {
  /** Where the member lives, relative to the root: `packages/api`. */
  readonly path: string;
  readonly manifest: Manifest;
}

/** Whether a path matches a workspace pattern: `*` is one path segment, `**` any number. */
export function matchesPattern(pattern: string, path: string): boolean {
  const source = pattern
    .replace(/\/+$/, '')
    .split('/')
    .map((segment) => (segment === '**' ? '.*' : segment.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]+')))
    .join('/');
  return new RegExp(`^${source}$`).test(path.replace(/\/+$/, ''));
}

const KINDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const;

/** Member names are unique, each member lies under a pattern, and requirements between members fit their versions. */
export function checkWorkspaces(root: Manifest, members: readonly Workspace[]): void {
  const byName = new Map<string, Workspace>();
  for (const member of members) {
    if (!root.workspaces.some((pattern) => matchesPattern(pattern, member.path))) {
      throw new PkgError('invalid_manifest', `${member.path} is not under any workspace pattern`);
    }
    if (member.manifest.name === root.name || byName.has(member.manifest.name)) {
      throw new PkgError('invalid_manifest', `two workspaces are named ${member.manifest.name}`);
    }
    byName.set(member.manifest.name, member);
  }
  for (const member of members) {
    for (const kind of KINDS) {
      for (const [name, range] of Object.entries(member.manifest[kind])) {
        const target = byName.get(name);
        if (target !== undefined && !satisfies(target.manifest.version, range)) {
          throw new PkgError('invalid_manifest', `${member.manifest.name} needs ${name}@${range}, but the workspace is ${target.manifest.version}`);
        }
      }
    }
  }
}

/** Members in build order: each after the members it requires, ties by name; a cycle is an error. */
export function workspaceOrder(members: readonly Workspace[]): string[] {
  const names = new Set(members.map((member) => member.manifest.name));
  const needs = new Map(members.map((member) => [member.manifest.name, new Set(KINDS.flatMap((kind) => Object.keys(member.manifest[kind])).filter((name) => names.has(name)))]));
  const done: string[] = [];
  const pending = [...names].sort();
  while (pending.length > 0) {
    const ready = pending.find((name) => [...(needs.get(name) ?? [])].every((dep) => done.includes(dep)));
    if (ready === undefined) {
      throw new PkgError('invalid_manifest', `workspaces require each other in a cycle: ${pending.join(', ')}`);
    }
    done.push(ready);
    pending.splice(pending.indexOf(ready), 1);
  }
  return done;
}

/** A member's manifest without its requirements on other members (those are linked, not installed). */
export function externalManifest(manifest: Manifest, memberNames: ReadonlySet<string>): Manifest {
  const strip = (deps: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(deps).filter(([name]) => !memberNames.has(name)));
  return {
    ...manifest,
    dependencies: strip(manifest.dependencies),
    devDependencies: strip(manifest.devDependencies),
    optionalDependencies: strip(manifest.optionalDependencies),
    peerDependencies: strip(manifest.peerDependencies),
  };
}

export interface Mismatch {
  readonly package: string;
  /** The version each member resolved it to, by member name. */
  readonly versions: Readonly<Record<string, string>>;
}

export interface WorkspaceResolution {
  readonly resolutions: Readonly<Record<string, Resolution>>;
  /** Packages that members resolved to different versions, by name. */
  readonly mismatches: readonly Mismatch[];
}

/** Each member resolved on its own (with the root's overrides), and the packages they disagree on. */
export function resolveWorkspaces(root: Manifest, members: readonly Workspace[], registry: Registry, options: ResolveOptions = {}): WorkspaceResolution {
  checkWorkspaces(root, members);
  const names = new Set(members.map((member) => member.manifest.name));
  const resolutions: Record<string, Resolution> = {};
  for (const name of workspaceOrder(members)) {
    const member = members.find((candidate) => candidate.manifest.name === name) as Workspace;
    resolutions[name] = resolve({ ...externalManifest(member.manifest, names), overrides: { ...member.manifest.overrides, ...root.overrides } }, registry, options);
  }
  const seen = new Map<string, Record<string, string>>();
  for (const [member, resolution] of Object.entries(resolutions)) {
    for (const [pkg, version] of Object.entries(resolution.packages)) {
      const versions = seen.get(pkg) ?? {};
      versions[member] = version;
      seen.set(pkg, versions);
    }
  }
  const mismatches = [...seen.entries()]
    .filter(([, versions]) => new Set(Object.values(versions)).size > 1)
    .map(([pkg, versions]) => ({ package: pkg, versions }))
    .sort((a, b) => (a.package < b.package ? -1 : 1));
  return { resolutions, mismatches };
}
