// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { ResolveError, auditFix, installOrder, parseArgs, resolve, runCommand, satisfies, toLockfile, why } from '../snapshot/src/index.js';
import type { Advisory, Manifest, Registry, Resolution } from '../snapshot/src/index.js';
import { app, registryOf } from '../snapshot/src/testing/fixtures.js';
import type { VersionData } from '../snapshot/src/testing/fixtures.js';

/** Requirement 1 checked from scratch: every requirement satisfied, peers in range, nothing unrequired. */
function check(manifest: Manifest, registry: Registry, result: Resolution, includeDev = false): void {
  const chosen = result.packages;
  const requirements: { from: string; name: string; range: string; optional: boolean; peer: boolean }[] = [];
  const add = (from: string, deps: Readonly<Record<string, string>>, optional: boolean, peer: boolean) => {
    for (const [name, range] of Object.entries(deps)) {
      requirements.push({ from, name, range: peer ? range : (manifest.overrides[name] ?? range), optional, peer });
    }
  };
  add('root', manifest.dependencies, false, false);
  add('root', manifest.optionalDependencies, true, false);
  if (includeDev) {
    add('root', manifest.devDependencies, false, false);
  }
  for (const [name, version] of Object.entries(chosen)) {
    const published = registry.get(name, version);
    add(`${name}@${version}`, published.dependencies, false, false);
    add(`${name}@${version}`, published.optionalDependencies, true, false);
    add(`${name}@${version}`, published.peerDependencies, false, true);
  }
  for (const requirement of requirements) {
    const version = chosen[requirement.name];
    if (version === undefined) {
      if (!requirement.peer) {
        expect(requirement.optional, `${requirement.from} requires ${requirement.name}, which is missing`).toBe(true);
        expect(result.skipped).toContain(requirement.name);
      }
    } else {
      expect(satisfies(version, requirement.range), `${requirement.from} requires ${requirement.name}@${requirement.range}, got ${version}`).toBe(true);
    }
  }
  const required = new Set(requirements.filter((requirement) => !requirement.peer).map((requirement) => requirement.name));
  for (const name of Object.keys(chosen)) {
    expect(required.has(name), `${name} is not required by anything`).toBe(true);
  }
}

function failure(run: () => unknown): ResolveError {
  try {
    run();
  } catch (error) {
    if (error instanceof ResolveError) {
      return error;
    }
    throw error;
  }
  throw new Error('resolution succeeded');
}

/** a@1.1.0 needs c@2 while b needs c@1: only a@1.0.0 works. */
const CONFLICT = {
  a: { '1.0.0': { deps: { c: '^1.0.0' } }, '1.1.0': { deps: { c: '^2.0.0' } } },
  b: { '1.0.0': { deps: { c: '^1.0.0' } } },
  c: { '1.0.0': {}, '2.0.0': {} },
};

describe('search', () => {
  it('tries older versions when the newest cannot be part of a solution', () => {
    const registry = registryOf(CONFLICT);
    const manifest = app({ dependencies: { a: '^1.0.0', b: '^1.0.0' } });
    const result = resolve(manifest, registry);
    expect(result.packages).toEqual({ a: '1.0.0', b: '1.0.0', c: '1.0.0' });
    expect(Object.keys(result.packages)).toEqual(['a', 'b', 'c']);
    check(manifest, registry, result);
  });

  it('goes back to packages chosen earlier when a later one cannot be satisfied', () => {
    const registry = registryOf({
      x: { '1.0.0': { deps: { z: '^1.0.0' } }, '1.1.0': { deps: { z: '^2.0.0' } }, '1.2.0': { deps: { z: '^3.0.0' } } },
      y: { '1.0.0': { deps: { w: '^1.0.0' } } },
      w: { '1.0.0': { deps: { z: '^1.0.0' } } },
      z: { '1.0.0': {}, '2.0.0': {}, '3.0.0': {} },
    });
    const manifest = app({ dependencies: { x: '^1.0.0', y: '^1.0.0' } });
    const result = resolve(manifest, registry);
    expect(result.packages).toEqual({ w: '1.0.0', x: '1.0.0', y: '1.0.0', z: '1.0.0' });
    check(manifest, registry, result);
  });

  it('returns the solution with every package newest when there is one', () => {
    const registry = registryOf({
      a: { '1.0.0': { deps: { c: '^1.0.0' } }, '1.1.0': { deps: { c: '^1.0.0' } }, '1.2.0': { deps: { c: '^2.0.0' } } },
      b: { '1.0.0': { deps: { c: '^1.0.0' } } },
      c: { '1.0.0': {}, '1.1.0': {}, '2.0.0': {} },
    });
    const manifest = app({ dependencies: { a: '^1.0.0', b: '^1.0.0' } });
    expect(resolve(manifest, registry).packages).toEqual({ a: '1.1.0', b: '1.0.0', c: '1.1.0' });
  });

  it('never reaches for a yanked version, unless it is locked', () => {
    const registry = registryOf({
      a: { '1.0.0': { deps: { c: '^1.0.0' } } },
      b: { '1.0.0': { deps: { c: '^1.0.0' } }, '1.1.0': { deps: { c: '~1.2.0' } } },
      c: { '1.0.0': {}, '1.2.0': { yanked: true } },
    });
    const manifest = app({ dependencies: { a: '^1.0.0', b: '^1.0.0' } });
    expect(resolve(manifest, registry).packages).toEqual({ a: '1.0.0', b: '1.0.0', c: '1.0.0' });
    const only = app({ dependencies: { c: '~1.2.0' } });
    expect(failure(() => resolve(only, registry))).toMatchObject({ code: 'unsatisfiable', package: 'c' });
    expect(resolve(only, registry, { lockfile: { packages: { c: { version: '1.2.0' } } } }).packages).toEqual({ c: '1.2.0' });
  });

  it('stays fast when the conflict lies between a few of many packages', () => {
    const build = (solvable: boolean) => {
      const packages: Record<string, Record<string, VersionData>> = {
        a: { '1.0.0': { deps: { c: '^1.0.0' } }, '1.1.0': { deps: { c: solvable ? '^2.0.0' : '^1.0.0' } } },
        b: { '1.0.0': { deps: { c: solvable ? '^1.0.0' : '^2.0.0' } } },
        c: { '1.0.0': {}, '2.0.0': {} },
      };
      const dependencies: Record<string, string> = { a: '^1.0.0' };
      for (let i = 0; i < 100; i += 1) {
        const versions: Record<string, VersionData> = {};
        for (let v = 0; v < 10; v += 1) {
          versions[`1.${v}.0`] = i < 99 ? { deps: { [`x${i + 1}`]: `>=1.${v}.0` } } : {};
        }
        packages[`x${i}`] = versions;
        dependencies[`x${i}`] = '^1.0.0';
      }
      dependencies.b = '^1.0.0';
      return { registry: registryOf(packages), manifest: app({ dependencies }) };
    };
    const solvable = build(true);
    let started = Date.now();
    const result = resolve(solvable.manifest, solvable.registry);
    expect(Date.now() - started).toBeLessThan(1500);
    expect(result.packages).toMatchObject({ a: '1.0.0', b: '1.0.0', c: '1.0.0', x0: '1.9.0', x99: '1.9.0' });
    check(solvable.manifest, solvable.registry, result);
    const stuck = build(false);
    started = Date.now();
    expect(failure(() => resolve(stuck.manifest, stuck.registry))).toMatchObject({ code: 'unsatisfiable', package: 'c' });
    expect(Date.now() - started).toBeLessThan(1500);
  });
});

describe('the lockfile and overrides', () => {
  it('replaces a locked version that cannot be part of a solution', () => {
    const registry = registryOf(CONFLICT);
    const manifest = app({ dependencies: { a: '^1.0.0', b: '^1.0.0' } });
    const lockfile = { packages: { a: { version: '1.1.0' }, b: { version: '1.0.0' }, c: { version: '2.0.0' } } };
    expect(resolve(manifest, registry, { lockfile }).packages).toEqual({ a: '1.0.0', b: '1.0.0', c: '1.0.0' });
  });

  it('keeps locked versions, yanked ones included, while it searches elsewhere', () => {
    const registry = registryOf({ ...CONFLICT, d: { '1.0.0': {}, '1.5.0': {} }, e: { '1.0.0': { yanked: true }, '1.1.0': {} } });
    const manifest = app({ dependencies: { a: '^1.0.0', d: '^1.0.0', b: '^1.0.0', e: '^1.0.0' } });
    const lockfile = { packages: { a: { version: '1.1.0' }, d: { version: '1.0.0' }, e: { version: '1.0.0' } } };
    const result = resolve(manifest, registry, { lockfile });
    expect(result.packages).toEqual({ a: '1.0.0', b: '1.0.0', c: '1.0.0', d: '1.0.0', e: '1.0.0' });
    check(manifest, registry, result);
  });

  it('applies overrides to every requirement while it searches', () => {
    const registry = registryOf({
      a: { '1.0.0': { deps: { c: '^2.0.0', x: '^1.0.0' } }, '1.1.0': { deps: { c: '^2.0.0', x: '^2.0.0' } } },
      b: { '1.0.0': { deps: { x: '^1.0.0' } } },
      c: { '1.0.0': {}, '2.0.0': {} },
      x: { '1.0.0': {}, '2.0.0': {} },
    });
    const manifest = app({ dependencies: { a: '^1.0.0', b: '^1.0.0' }, overrides: { c: '^1.0.0' } });
    const result = resolve(manifest, registry);
    expect(result.packages).toEqual({ a: '1.0.0', b: '1.0.0', c: '1.0.0', x: '1.0.0' });
    expect(result.edges).toContainEqual({ from: 'a@1.0.0', to: 'c', range: '^1.0.0', kind: 'prod' });
    check(manifest, registry, result);
  });
});

describe('optional and peer dependencies', () => {
  it("leaves out a root's optional dependency that cannot be part of a solution", () => {
    const registry = registryOf({
      a: { '1.0.0': { deps: { c: '^1.0.0' } } },
      o: { '1.0.0': { deps: { c: '^2.0.0' } } },
      c: { '1.0.0': {}, '2.0.0': {} },
    });
    const manifest = app({ dependencies: { a: '^1.0.0' }, optionalDependencies: { o: '^1.0.0' } });
    const result = resolve(manifest, registry);
    expect(result.packages).toEqual({ a: '1.0.0', c: '1.0.0' });
    expect(result.skipped).toEqual(['o']);
    check(manifest, registry, result);
  });

  it("leaves out a chosen version's optional dependency that cannot be part of a solution", () => {
    const registry = registryOf({
      a: { '1.0.0': { optional: { p: '^1.0.0' } } },
      p: { '1.0.0': { deps: { c: '^3.0.0' } } },
      c: { '1.0.0': {}, '3.0.0': {} },
    });
    const manifest = app({ dependencies: { a: '^1.0.0', c: '^1.0.0' } });
    const result = resolve(manifest, registry);
    expect(result.packages).toEqual({ a: '1.0.0', c: '1.0.0' });
    expect(result.skipped).toEqual(['p']);
    check(manifest, registry, result);
  });

  it('keeps an optional dependency at an older version when that one fits', () => {
    const registry = registryOf({
      a: { '1.0.0': { deps: { c: '^1.0.0' } } },
      o: { '1.0.0': { deps: { c: '^1.0.0' } }, '1.1.0': { deps: { c: '^2.0.0' } } },
      c: { '1.0.0': {}, '2.0.0': {} },
    });
    const manifest = app({ dependencies: { a: '^1.0.0' }, optionalDependencies: { o: '^1.0.0' } });
    const result = resolve(manifest, registry);
    expect(result.packages).toEqual({ a: '1.0.0', c: '1.0.0', o: '1.0.0' });
    expect(result.skipped).toEqual([]);
  });

  it('keeps installed peers inside the range their dependents ask for', () => {
    const registry = registryOf({
      plugin: { '1.0.0': { peers: { host: '^1.0.0' } } },
      host: { '1.0.0': {}, '2.0.0': {} },
    });
    for (const dependencies of [
      { plugin: '^1.0.0', host: '>=1.0.0' },
      { host: '>=1.0.0', plugin: '^1.0.0' },
    ]) {
      const manifest = app({ dependencies });
      const result = resolve(manifest, registry);
      expect(result.packages).toEqual({ host: '1.0.0', plugin: '1.0.0' });
      expect(result.warnings.filter((warning) => warning.code === 'peer_mismatch')).toEqual([]);
      check(manifest, registry, result);
    }
  });

  it('takes an older dependent when its newest wants a peer outside the root range', () => {
    const registry = registryOf({
      plugin: { '1.0.0': { peers: { host: '^1.0.0' } }, '1.1.0': { peers: { host: '^2.0.0' } } },
      host: { '1.0.0': {}, '2.0.0': {} },
    });
    const manifest = app({ dependencies: { plugin: '^1.0.0', host: '^1.0.0' } });
    const result = resolve(manifest, registry);
    expect(result.packages).toEqual({ host: '1.0.0', plugin: '1.0.0' });
    expect(result.edges).toContainEqual({ from: 'plugin@1.0.0', to: 'host', range: '^1.0.0', kind: 'peer' });
  });

  it('only warns about a peer that is not installed', () => {
    const registry = registryOf({ plugin: { '1.0.0': { peers: { host: '^1.0.0' } } }, host: { '1.0.0': {} } });
    const result = resolve(app({ dependencies: { plugin: '^1.0.0' } }), registry);
    expect(result.packages).toEqual({ plugin: '1.0.0' });
    expect(result.warnings).toContainEqual({ code: 'missing_peer', package: 'plugin@1.0.0', peer: 'host' });
  });
});

describe('failure', () => {
  it('names the package no version of which satisfies every requirement', () => {
    const registry = registryOf({
      a: { '1.0.0': { deps: { c: '^1.0.0' } }, '1.1.0': { deps: { c: '^1.0.0' } } },
      b: { '1.0.0': { deps: { c: '^2.0.0' } } },
      c: { '1.0.0': {}, '2.0.0': {} },
    });
    const error = failure(() => resolve(app({ dependencies: { a: '^1.0.0', b: '^1.0.0' } }), registry));
    expect(error).toBeInstanceOf(ResolveError);
    expect(error).toMatchObject({ code: 'unsatisfiable', package: 'c' });
    const late = registryOf({ a: { '1.0.0': { deps: { c: '^2.0.0' } }, '1.1.0': { deps: { c: '^2.0.0' } } }, c: { '1.0.0': {}, '2.0.0': {} } });
    expect(failure(() => resolve(app({ dependencies: { c: '^1.0.0', a: '^1.0.0' } }), late))).toMatchObject({ code: 'unsatisfiable', package: 'c' });
  });

  it("fails on a root range nothing satisfies, and keeps unknown_package for packages that do not exist", () => {
    const registry = registryOf({ a: { '1.0.0': {}, '1.4.0': {} } });
    expect(failure(() => resolve(app({ dependencies: { a: '^5.0.0' } }), registry))).toMatchObject({ code: 'unsatisfiable', package: 'a' });
    expect(failure(() => resolve(app({ dependencies: { a: '^1.0.0', ghost: '^1.0.0' } }), registry))).toMatchObject({ code: 'unknown_package', package: 'ghost' });
  });
});

describe('audit fix', () => {
  const advisory = (id: string, pkg: string, range: string): Advisory => ({ id, package: pkg, range, severity: 'high', title: id });

  it('moves vulnerable packages to safe versions, choosing older dependents where it must', () => {
    const registry = registryOf({
      a: { '1.0.0': { deps: { c: '^1.0.0' } }, '1.1.0': { deps: { c: '1.0.0' } } },
      c: { '1.0.0': {}, '1.0.1': {} },
      d: { '2.0.0': {}, '2.1.0': {} },
    });
    const manifest = app({ dependencies: { a: '^1.0.0', d: '^2.0.0' } });
    const locked = resolve(manifest, registry, { lockfile: { packages: { a: { version: '1.1.0' }, c: { version: '1.0.0' }, d: { version: '2.0.0' } } } });
    const lockfile = toLockfile(manifest, locked, registry);
    const fixed = auditFix(manifest, registry, [advisory('A-1', 'c', '<1.0.1')], lockfile);
    expect(fixed.unfixable).toEqual([]);
    expect(fixed.resolution.packages).toEqual({ a: '1.0.0', c: '1.0.1', d: '2.0.0' });
  });

  it('lists packages that cannot avoid their vulnerable versions, and fixes the rest', () => {
    const registry = registryOf({
      a: { '1.0.0': { deps: { b: '^1.0.0', c: '^1.0.0' } } },
      b: { '1.0.0': {}, '1.1.0': {} },
      c: { '1.0.0': {}, '1.0.1': {} },
    });
    const manifest = app({ dependencies: { a: '^1.0.0' } });
    const lockfile = toLockfile(manifest, resolve(manifest, registry, { lockfile: { packages: { b: { version: '1.0.0' }, c: { version: '1.0.0' } } } }), registry);
    const fixed = auditFix(manifest, registry, [advisory('B-1', 'b', '<2.0.0'), advisory('C-1', 'c', '<1.0.1')], lockfile);
    expect(fixed.unfixable).toEqual(['b']);
    expect(fixed.resolution.packages).toEqual({ a: '1.0.0', b: '1.0.0', c: '1.0.1' });
  });

  it('runs from the command line', () => {
    expect(parseArgs(['audit', '--fix'])).toMatchObject({ name: 'audit', fix: true });
    expect(parseArgs(['audit'])).toMatchObject({ name: 'audit', fix: false });
    const registry = registryOf({
      a: { '1.0.0': { deps: { b: '^1.0.0', c: '^1.0.0' } } },
      b: { '1.0.0': {}, '1.1.0': {} },
      c: { '1.0.0': {}, '1.0.1': {} },
    });
    const manifest = app({ dependencies: { a: '^1.0.0' } });
    const lockfile = toLockfile(manifest, resolve(manifest, registry, { lockfile: { packages: { b: { version: '1.0.0' }, c: { version: '1.0.0' } } } }), registry);
    const stuck = runCommand(parseArgs(['audit', '--fix']), { manifest, lockfile, registry, advisories: [advisory('B-1', 'b', '<2.0.0'), advisory('C-1', 'c', '<1.0.1')] });
    expect(stuck.exitCode).toBe(1);
    expect(stuck.lockfile?.packages.c?.version).toBe('1.0.1');
    expect(stuck.output.split('\n')).toContain('unfixable b');
    const clean = runCommand(parseArgs(['audit', '--fix']), { manifest, lockfile, registry, advisories: [advisory('C-1', 'c', '<1.0.1')] });
    expect(clean.exitCode).toBe(0);
    expect(clean.lockfile?.packages.c?.version).toBe('1.0.1');
    expect(clean.output).not.toContain('unfixable');
  });
});

describe('downstream', () => {
  it('builds the lockfile, the install order and why from a searched resolution', () => {
    const registry = registryOf(CONFLICT);
    const manifest = app({ dependencies: { a: '^1.0.0', b: '^1.0.0' } });
    const result = resolve(manifest, registry);
    const lockfile = toLockfile(manifest, result, registry);
    expect(lockfile.packages.a).toMatchObject({ version: '1.0.0', dependencies: { c: '1.0.0' } });
    expect(installOrder(result)).toEqual(['c@1.0.0', 'a@1.0.0', 'b@1.0.0']);
    expect(why(result, 'c')).toEqual([
      ['root', 'a@1.0.0', 'c@1.0.0'],
      ['root', 'b@1.0.0', 'c@1.0.0'],
    ]);
    const installed = runCommand(parseArgs(['install']), { manifest, lockfile: null, registry });
    expect(installed.exitCode).toBe(0);
    expect(installed.lockfile?.packages.a?.version).toBe('1.0.0');
  });
});
