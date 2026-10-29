import { describe, expect, it } from 'vitest';
import { ResolveError } from '../errors.js';
import { app, registryOf } from '../testing/fixtures.js';
import { resolve } from './resolver.js';

describe('resolve', () => {
  it('picks the newest versions the ranges allow, through the whole tree', () => {
    const registry = registryOf({
      a: { '1.0.0': {}, '1.1.0': { deps: { b: '^2.0.0' } }, '2.0.0': {} },
      b: { '2.0.0': {}, '2.1.0': { deps: { c: '~1.2.0' } }, '3.0.0': {} },
      c: { '1.2.0': {}, '1.2.7': {}, '1.3.0': {} },
    });
    const result = resolve(app({ dependencies: { a: '^1.0.0' } }), registry);
    expect(result.packages).toEqual({ a: '1.1.0', b: '2.1.0', c: '1.2.7' });
    expect(Object.keys(result.packages)).toEqual(['a', 'b', 'c']);
    expect(result.edges).toContainEqual({ from: 'root', to: 'a', range: '^1.0.0', kind: 'prod' });
    expect(result.edges).toContainEqual({ from: 'a@1.1.0', to: 'b', range: '^2.0.0', kind: 'prod' });
    expect(result.skipped).toEqual([]);
  });

  it('shares one version between requirements that all allow it', () => {
    const registry = registryOf({
      a: { '1.0.0': { deps: { c: '^1.1.0' } } },
      b: { '1.0.0': { deps: { c: '>=1.2.0 <3' } } },
      c: { '1.1.0': {}, '1.2.5': {}, '1.3.0': {} },
    });
    const result = resolve(app({ dependencies: { a: '^1.0.0', b: '^1.0.0' } }), registry);
    expect(result.packages).toEqual({ a: '1.0.0', b: '1.0.0', c: '1.3.0' });
    expect(result.edges.filter((edge) => edge.to === 'c').map((edge) => edge.from).sort()).toEqual(['a@1.0.0', 'b@1.0.0']);
  });

  it('never picks a yanked version afresh, and warns about deprecated ones', () => {
    const registry = registryOf({
      a: { '1.0.0': { deprecated: 'use a@2' }, '1.1.0': { yanked: true }, '2.0.0': {} },
    });
    const result = resolve(app({ dependencies: { a: '^1.0.0' } }), registry);
    expect(result.packages).toEqual({ a: '1.0.0' });
    expect(result.warnings).toContainEqual({ code: 'deprecated', package: 'a@1.0.0', message: 'use a@2' });
  });

  it('keeps locked versions that still fit', () => {
    const registry = registryOf({
      a: { '1.0.0': { deps: { b: '^1.0.0' } }, '1.4.0': { deps: { b: '^1.0.0' } } },
      b: { '1.0.0': {}, '1.1.0': {} },
    });
    const manifest = app({ dependencies: { a: '^1.0.0' } });
    const lockfile = { packages: { a: { version: '1.0.0' }, b: { version: '1.1.0' } } };
    expect(resolve(manifest, registry, { lockfile }).packages).toEqual({ a: '1.0.0', b: '1.1.0' });
    expect(resolve(manifest, registry).packages).toEqual({ a: '1.4.0', b: '1.1.0' });
    expect(resolve(manifest, registry, { lockfile: { packages: { a: { version: '0.9.0' } } } }).packages.a).toBe('1.4.0');
  });

  it("applies overrides to every requirement on a package, the root's included", () => {
    const registry = registryOf({
      a: { '1.0.0': { deps: { c: '^2.0.0' } } },
      c: { '1.0.0': {}, '1.5.0': {}, '2.0.0': {} },
    });
    const manifest = app({ dependencies: { a: '^1.0.0', c: '^2.0.0' }, overrides: { c: '~1.0.0' } });
    const result = resolve(manifest, registry);
    expect(result.packages).toEqual({ a: '1.0.0', c: '1.0.0' });
    expect(result.edges).toContainEqual({ from: 'a@1.0.0', to: 'c', range: '~1.0.0', kind: 'prod' });
  });

  it('leaves out optional dependencies that do not exist, and installs dev ones only when asked', () => {
    const registry = registryOf({
      a: { '1.0.0': { optional: { fsevents: '^2.0.0' } } },
      t: { '1.0.0': {} },
    });
    const manifest = app({ dependencies: { a: '^1.0.0' }, optionalDependencies: { turbo: '^1.0.0' }, devDependencies: { t: '^1.0.0' } });
    const result = resolve(manifest, registry);
    expect(result.packages).toEqual({ a: '1.0.0' });
    expect(result.skipped).toEqual(['fsevents', 'turbo']);
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: 'skipped_optional', package: 'turbo' }));
    expect(resolve(manifest, registry, { includeDev: true }).packages).toEqual({ a: '1.0.0', t: '1.0.0' });
  });

  it('warns about peers nobody installs, and records the ones that are installed', () => {
    const registry = registryOf({
      plugin: { '1.0.0': { peers: { host: '^1.0.0', lint: '^3.0.0' } } },
      host: { '1.0.0': {}, '1.2.0': {} },
    });
    const result = resolve(app({ dependencies: { plugin: '^1.0.0', host: '^1.0.0' } }), registry);
    expect(result.packages).toEqual({ plugin: '1.0.0', host: '1.2.0' });
    expect(result.warnings).toEqual([{ code: 'missing_peer', package: 'plugin@1.0.0', peer: 'lint' }]);
    expect(result.edges).toContainEqual({ from: 'plugin@1.0.0', to: 'host', range: '^1.0.0', kind: 'peer' });
  });

  it('reports a required package the registry does not have', () => {
    const registry = registryOf({ a: { '1.0.0': { deps: { ghost: '^1.0.0' } } } });
    let caught: unknown;
    try {
      resolve(app({ dependencies: { a: '^1.0.0' } }), registry);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ResolveError);
    expect(caught).toMatchObject({ code: 'unknown_package', package: 'ghost' });
  });
});
