import { describe, expect, it } from 'vitest';
import { installOrder } from '../install/order.js';
import { withoutDependency } from '../manifest/manifest.js';
import { formatPlan, installPlan, summarizePlan } from '../plan/install-plan.js';
import { dependentsOnly, formatWhy, why } from '../query/why.js';
import { resolve } from '../resolve/resolver.js';
import { app, registryOf } from '../testing/fixtures.js';
import { diffLockfiles, formatLockDiff } from './diff.js';
import { formatLockfile, parseLockfile, toLockfile, verifyLockfile } from './lockfile.js';
import type { LockedPackage } from './lockfile.js';
import { resolutionFromLockfile } from './restore.js';
import { fromYarnLock, parseYarnLock } from './yarn.js';

function setup() {
  const registry = registryOf({
    a: { '1.0.0': { deps: { b: '^1.0.0' } } },
    b: { '1.0.0': { deps: { c: '^1.0.0' } } },
    c: { '1.0.0': {} },
    o: { '1.0.0': {} },
    t: { '1.0.0': { deps: { c: '^1.0.0', u: '^1.0.0' } } },
    u: { '1.0.0': {} },
  });
  const manifest = app({ dependencies: { a: '^1.0.0' }, optionalDependencies: { o: '^1.0.0' }, devDependencies: { t: '^1.0.0' } });
  const resolution = resolve(manifest, registry, { includeDev: true });
  return { registry, manifest, resolution };
}

describe('lockfiles', () => {
  it('records versions, resolved dependencies, and which packages only dev or optional requirements reach', () => {
    const { registry, manifest, resolution } = setup();
    const lock = toLockfile(manifest, resolution, registry);
    expect(Object.keys(lock.packages)).toEqual(['a', 'b', 'c', 'o', 't', 'u']);
    expect(lock.packages.a).toMatchObject({ version: '1.0.0', dependencies: { b: '1.0.0' }, dev: false, optional: false });
    expect(lock.packages.c).toMatchObject({ dev: false, optional: false });
    expect(lock.packages.o).toMatchObject({ dev: false, optional: true });
    expect(lock.packages.t).toMatchObject({ dependencies: { c: '1.0.0', u: '1.0.0' }, dev: true });
    expect(lock.packages.u?.resolved).toBe('https://registry.example.org/u/-/u-1.0.0.tgz');
    expect(parseLockfile(formatLockfile(lock))).toEqual(lock);
    expect(verifyLockfile(lock, registry)).toEqual([]);
    const tampered = { ...lock, packages: { ...lock.packages, c: { ...(lock.packages.c as LockedPackage), integrity: 'fnv64-0' } } };
    expect(verifyLockfile(tampered, registry)).toEqual(['c@1.0.0: integrity differs from the registry']);
  });

  it('installs dependencies before their dependents, ties by name', () => {
    expect(installOrder(setup().resolution)).toEqual(['c@1.0.0', 'b@1.0.0', 'a@1.0.0', 'o@1.0.0', 'u@1.0.0', 't@1.0.0']);
  });

  it('plans an install over an older lock and lists the differences', () => {
    const { registry, manifest, resolution } = setup();
    const before = toLockfile(manifest, resolution, registry);
    registry.publish({ name: 'b', version: '1.1.0', dependencies: { c: '^1.0.0' } });
    const smaller = withoutDependency(manifest, 'o');
    const next = resolve(smaller, registry, { includeDev: true });
    const actions = installPlan(before, next);
    expect(actions).toEqual([
      { type: 'remove', name: 'o', version: '1.0.0' },
      { type: 'update', name: 'b', from: '1.0.0', to: '1.1.0' },
    ]);
    expect(formatPlan(actions)).toBe('- o@1.0.0\n~ b 1.0.0 -> 1.1.0');
    expect(summarizePlan(actions)).toBe('removed 1, updated 1');
    const diff = diffLockfiles(before, toLockfile(smaller, next, registry));
    expect(formatLockDiff(diff)).toBe('- o@1.0.0\n^ b 1.0.0 -> 1.1.0');
  });

  it('rebuilds the graph from a lockfile and explains why a package is installed', () => {
    const { registry, manifest, resolution } = setup();
    const restored = resolutionFromLockfile(toLockfile(manifest, resolution, registry), manifest, registry);
    expect(restored.packages).toEqual(resolution.packages);
    expect(why(restored, 'c')).toEqual([
      ['root', 't@1.0.0', 'c@1.0.0'],
      ['root', 'a@1.0.0', 'b@1.0.0', 'c@1.0.0'],
    ]);
    expect(formatWhy(why(restored, 'u'))).toBe('u@1.0.0 <- t@1.0.0 <- root');
    expect(dependentsOnly(restored, 't')).toEqual(['u@1.0.0']);
  });

  it('converts a yarn v1 lockfile', () => {
    const text = [
      '# yarn lockfile v1',
      '',
      '"a@^1.0.0":',
      '  version "1.0.0"',
      '  resolved "https://registry.example.org/a/-/a-1.0.0.tgz"',
      '  integrity fnv64-aaaa',
      '  dependencies:',
      '    b "^1.0.0"',
      '',
      'b@^1.0.0, b@^1.0.1:',
      '  version "1.0.3"',
      '',
    ].join('\n');
    const entries = parseYarnLock(text);
    expect(entries.map((entry) => entry.specs)).toEqual([
      [{ name: 'a', range: '^1.0.0' }],
      [
        { name: 'b', range: '^1.0.0' },
        { name: 'b', range: '^1.0.1' },
      ],
    ]);
    expect(fromYarnLock(entries, app({ dependencies: { a: '^1.0.0' } })).packages).toEqual({
      a: { version: '1.0.0', integrity: 'fnv64-aaaa', resolved: 'https://registry.example.org/a/-/a-1.0.0.tgz', dependencies: { b: '1.0.3' }, optional: false, dev: false },
      b: { version: '1.0.3', integrity: '', resolved: '', dependencies: {}, optional: false, dev: false },
    });
    expect(() => fromYarnLock(parseYarnLock('a@^1:\n  version "1.0.0"\na@^2:\n  version "2.0.0"\n'), app())).toThrow(/locked at 1.0.0 and 2.0.0/);
  });
});
