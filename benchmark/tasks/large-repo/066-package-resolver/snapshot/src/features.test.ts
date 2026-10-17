import { describe, expect, it } from 'vitest';
import { checkAdvisory, parseAdvisories } from './audit/advisories.js';
import { audit, auditExitCode, formatAudit } from './audit/audit.js';
import { MetadataCache } from './cache/metadata-cache.js';
import { loadConfigs, parseConfig, rangeToSave, registryFor } from './config/npmrc.js';
import { PkgError } from './errors.js';
import { formatTree, layout } from './layout/hoist.js';
import { checkLicenses, licenseReport } from './licenses/licenses.js';
import { formatLicense, licenseIds, parseLicense } from './licenses/spdx.js';
import { checkManifest } from './manifest/manifest.js';
import { packFiles } from './pack/files.js';
import { checkPublish, publishChecked } from './publish/validate.js';
import { outdated } from './query/outdated.js';
import { graphStats } from './query/stats.js';
import { exportRegistry, importRegistry } from './registry/packument.js';
import type { Packument } from './registry/packument.js';
import { search } from './registry/search.js';
import { resolve } from './resolve/resolver.js';
import { installScripts, scriptPlan } from './scripts/lifecycle.js';
import { app, registryOf } from './testing/fixtures.js';
import { checkWorkspaces, matchesPattern, resolveWorkspaces, workspaceOrder } from './workspaces/workspaces.js';
import type { Workspace } from './workspaces/workspaces.js';

describe('audit and outdated', () => {
  it('audits installed versions against advisories', () => {
    const registry = registryOf({
      a: { '1.0.0': { deps: { b: '^1.0.0' } } },
      b: { '1.0.0': {}, '1.0.1': {}, '1.1.0-beta.1': {} },
    });
    const resolution = resolve(app({ dependencies: { a: '^1.0.0' } }), registry, { lockfile: { packages: { b: { version: '1.0.0' } } } });
    const advisories = parseAdvisories(
      JSON.stringify([
        { id: 'GHSA-1', package: 'b', range: '<1.0.1', severity: 'high', title: 'prototype pollution' },
        { id: 'GHSA-2', package: 'b', range: '<=1.0.0', severity: 'low', title: 'slow regex' },
      ]),
    );
    const report = audit(resolution, registry, advisories);
    expect(report.findings.map((f) => [f.advisory.id, f.package, f.version, f.direct, f.safeVersion])).toEqual([
      ['GHSA-1', 'b', '1.0.0', false, '1.0.1'],
      ['GHSA-2', 'b', '1.0.0', false, '1.0.1'],
    ]);
    expect(report.findings[0]?.path).toEqual(['root', 'a@1.0.0', 'b@1.0.0']);
    expect(report.counts).toEqual({ low: 1, moderate: 0, high: 1, critical: 0 });
    expect(formatAudit(report).split('\n').at(-1)).toBe('found 2 vulnerabilities (1 high, 1 low)');
    expect(auditExitCode(audit(resolution, registry, advisories, 'critical'), 'critical')).toBe(0);
    expect(auditExitCode(report, 'high')).toBe(1);
    expect(() => checkAdvisory({ id: 'X', package: 'b', range: '<1', severity: 'urgent' })).toThrow(PkgError);
  });

  it('lists root requirements behind their range or the latest release', () => {
    const registry = registryOf({
      a: { '1.0.0': {}, '1.2.0': {}, '2.0.0': {} },
      b: { '3.1.0': {} },
      c: { '0.9.0': {}, '1.0.0': {}, '1.1.0-rc.1': {} },
    });
    const manifest = app({ dependencies: { a: '^1.0.0', b: '^3.0.0' }, devDependencies: { c: '~0.9.0' } });
    const resolution = resolve(manifest, registry, { includeDev: true, lockfile: { packages: { a: { version: '1.0.0' }, c: { version: '0.9.0' } } } });
    expect(outdated(manifest, resolution, registry)).toEqual([
      { name: 'a', kind: 'dependencies', current: '1.0.0', wanted: '1.2.0', latest: '2.0.0', behind: 'major' },
      { name: 'c', kind: 'devDependencies', current: '0.9.0', wanted: '0.9.0', latest: '1.0.0', behind: 'major' },
    ]);
  });
});

describe('licenses', () => {
  it('parses license expressions and checks them against a policy', () => {
    const expression = parseLicense('(MIT OR Apache-2.0) AND BSD-3-Clause');
    expect(licenseIds(expression)).toEqual(['Apache-2.0', 'BSD-3-Clause', 'MIT']);
    expect(formatLicense(expression)).toBe('(MIT OR Apache-2.0) AND BSD-3-Clause');
    expect(formatLicense(parseLicense('GPL-2.0+ WITH Classpath-exception-2.0 OR MIT'))).toBe('GPL-2.0+ WITH Classpath-exception-2.0 OR MIT');
    expect(() => parseLicense('MIT AND')).toThrow(PkgError);
    const registry = registryOf({
      a: { '1.0.0': { license: 'MIT OR GPL-3.0-only' } },
      b: { '1.0.0': { license: 'GPL-3.0-only' } },
      c: { '1.0.0': { license: 'UNLICENSED' } },
    });
    const resolution = resolve(app({ dependencies: { a: '*', b: '*', c: '*' } }), registry);
    expect(licenseReport(resolution, registry)).toEqual({ 'GPL-3.0-only': ['b@1.0.0'], 'MIT OR GPL-3.0-only': ['a@1.0.0'], UNLICENSED: ['c@1.0.0'] });
    expect(checkLicenses(resolution, registry, { deny: ['GPL-3.0-only'] })).toEqual([{ package: 'b@1.0.0', license: 'GPL-3.0-only', reason: 'denied' }]);
    expect(checkLicenses(resolution, registry, { allow: ['MIT'] }).map((violation) => violation.package)).toEqual(['b@1.0.0', 'c@1.0.0']);
  });
});

describe('workspaces and configuration', () => {
  it('checks, orders and resolves workspaces', () => {
    expect(matchesPattern('packages/*', 'packages/api')).toBe(true);
    expect(matchesPattern('packages/*', 'packages/api/src')).toBe(false);
    expect(matchesPattern('apps/**', 'apps/web/admin')).toBe(true);
    const registry = registryOf({ lodash: { '4.17.0': {}, '4.17.21': {} }, react: { '17.0.2': {}, '18.2.0': {} } });
    const root = app({ workspaces: ['packages/*'] });
    const members: Workspace[] = [
      { path: 'packages/web', manifest: checkManifest({ name: 'web', version: '1.0.0', dependencies: { core: '^1.0.0', react: '^18.0.0', lodash: '~4.17.0' } }) },
      { path: 'packages/core', manifest: checkManifest({ name: 'core', version: '1.2.0', dependencies: { lodash: '4.17.0' } }) },
    ];
    expect(workspaceOrder(members)).toEqual(['core', 'web']);
    const result = resolveWorkspaces(root, members, registry);
    expect(result.resolutions.web?.packages).toEqual({ lodash: '4.17.21', react: '18.2.0' });
    expect(result.mismatches).toEqual([{ package: 'lodash', versions: { core: '4.17.0', web: '4.17.21' } }]);
    const broken: Workspace[] = [members[0] as Workspace, { path: 'packages/core', manifest: checkManifest({ name: 'core', version: '2.0.0' }) }];
    expect(() => checkWorkspaces(root, broken)).toThrow(/web needs core@\^1.0.0/);
  });

  it('reads npmrc files with scopes, substitution and later files winning', () => {
    const config = loadConfigs(['registry=https://npm.example.com/\nsave-exact=true\n# comment', '@acme:registry = "https://acme.example.com"\nsave-exact=false\naudit-level=high\n//token=${TOKEN}'], { TOKEN: 's3cret' });
    expect(config.registry).toBe('https://npm.example.com');
    expect(config.saveExact).toBe(false);
    expect(config.auditLevel).toBe('high');
    expect(registryFor(config, '@acme/ui')).toBe('https://acme.example.com');
    expect(registryFor(config, 'left-pad')).toBe('https://npm.example.com');
    expect(config.values['//token']).toBe('s3cret');
    expect(rangeToSave('1.2.3', config)).toBe('^1.2.3');
    expect(rangeToSave('1.2.3', config, true)).toBe('1.2.3');
    expect(() => parseConfig('token=${MISSING}')).toThrow(/MISSING/);
  });
});

describe('publishing and scripts', () => {
  it('refuses publishes that would break the registry', () => {
    const registry = registryOf({ lib: { '1.0.0': {}, '2.0.0': {} }, dep: { '1.0.0': { yanked: true } } });
    expect(checkPublish(registry, { name: 'lib', version: '2.0.0', license: 'MIT' }).errors).toEqual(['lib@2.0.0 is already published']);
    expect(checkPublish(registry, { name: 'lib', version: '1.5.0', license: 'MIT' }).errors).toEqual(['1.5.0 is below latest (2.0.0); publish it with a tag']);
    expect(checkPublish(registry, { name: 'lib', version: '3.0.0-beta.0', license: 'MIT' }, 'latest').errors).toEqual(['a prerelease needs a tag other than latest']);
    expect(checkPublish(registry, { name: 'lib', version: '3.0.0', license: 'MIT', dependencies: { dep: '^1.0.0', nope: '*' } }).errors).toEqual([
      'no published version of dep matches ^1.0.0',
      'nope is not in the registry',
    ]);
    expect(checkPublish(registry, { name: 'lib', version: '3.0.0' }).warnings).toEqual(['no license']);
    expect(() => publishChecked(registry, { name: 'Bad Name', version: '1.0.0' })).toThrow(PkgError);
    publishChecked(registry, { name: 'lib', version: '3.0.0-beta.0', license: 'MIT' }, 'next');
    expect(registry.distTags('lib')).toEqual({ latest: '2.0.0', next: '3.0.0-beta.0' });
  });

  it('plans scripts with their hooks and the scripts they run', () => {
    const manifest = app({
      scripts: {
        prebuild: 'rimraf dist',
        build: 'npm run gen && tsc -p .',
        gen: 'node gen.js $npm_package_name',
        postbuild: 'echo built ${npm_package_version}',
        loop: 'npm run again',
        again: 'npm run loop',
        postinstall: 'node setup.js',
      },
    });
    expect(scriptPlan(manifest, 'build')).toEqual([
      { script: 'prebuild', command: 'rimraf dist' },
      { script: 'gen', command: 'node gen.js app' },
      { script: 'build', command: 'tsc -p .' },
      { script: 'postbuild', command: 'echo built 1.0.0' },
    ]);
    expect(() => scriptPlan(manifest, 'loop')).toThrow(/loop -> again -> loop/);
    expect(() => scriptPlan(manifest, 'deploy')).toThrow(/no script deploy/);
    expect(installScripts(manifest)).toEqual([{ script: 'postinstall', command: 'node setup.js' }]);
  });
});

describe('registry tools', () => {
  it('caches version lists for a while, dropping the least recently used', () => {
    let now = 0;
    const registry = registryOf({ a: { '1.0.0': {} }, b: { '1.0.0': {} }, c: { '1.0.0': {} } });
    const cache = new MetadataCache(registry, 10, { now: () => now }, 2);
    cache.versions('a');
    cache.versions('b');
    cache.versions('a');
    expect(cache.stats()).toEqual({ hits: 1, misses: 2, size: 2 });
    cache.versions('c');
    cache.versions('a');
    expect(cache.stats()).toEqual({ hits: 2, misses: 3, size: 2 });
    cache.versions('b');
    expect(cache.stats().misses).toBe(4);
    now = 20;
    registry.publish({ name: 'a', version: '1.1.0' });
    expect(cache.versions('a').map((version) => version.version)).toEqual(['1.0.0', '1.1.0']);
  });

  it('exports the registry as documents and rebuilds it from them', () => {
    const registry = registryOf({ a: { '1.0.0': { deps: { b: '^1.0.0' } }, '1.1.0': { deprecated: 'broken', yanked: true } }, b: { '1.0.0': { license: 'ISC' } } });
    registry.tag('a', 'stable', '1.0.0');
    const docs = exportRegistry(registry);
    expect(docs.map((doc) => doc.name)).toEqual(['a', 'b']);
    expect(docs[0]?.['dist-tags']).toEqual({ latest: '1.1.0', stable: '1.0.0' });
    expect(docs[0]?.versions['1.1.0']).toMatchObject({ deprecated: 'broken', yanked: true });
    expect(exportRegistry(importRegistry(JSON.parse(JSON.stringify(docs)) as Packument[]))).toEqual(docs);
    const forged = JSON.parse(JSON.stringify(docs)) as Packument[];
    (forged[1]?.versions['1.0.0'] as { integrity: string }).integrity = 'fnv64-0000000000000000';
    expect(() => importRegistry(forged)).toThrow(/integrity/);
  });

  it('chooses the files a tarball holds, and finds packages by name', () => {
    const files = ['package.json', 'README.md', 'LICENSE', 'src/index.ts', 'dist/index.js', 'dist/index.js.map', 'dist/test/a.test.js', 'node_modules/x/index.js', '.npmrc', 'docs/guide.md'];
    expect(packFiles(files, { files: ['dist'], npmignore: '*.map\ndist/test/' })).toEqual(['LICENSE', 'README.md', 'dist/index.js', 'package.json']);
    expect(packFiles(files, { npmignore: 'src/\ndocs\n!docs/guide.md' })).toEqual(['LICENSE', 'README.md', 'dist/index.js', 'dist/index.js.map', 'dist/test/a.test.js', 'docs/guide.md', 'package.json']);
    const registry = registryOf({ react: { '18.2.0': {} }, 'react-dom': { '18.2.0': {} }, '@types/react': { '18.0.0': {} }, preact: { '10.0.0': {} } });
    expect(search(registry, 'react').map((hit) => [hit.name, hit.score])).toEqual([
      ['react', 3],
      ['@types/react', 2],
      ['react-dom', 2],
      ['preact', 1],
    ]);
  });

  it('lays out node_modules flat, prints the tree and measures the graph', () => {
    const registry = registryOf({
      a: { '1.0.0': { deps: { b: '^1.0.0', c: '^1.0.0' } } },
      b: { '1.0.0': { deps: { c: '^1.0.0' } } },
      c: { '1.0.0': { deps: { b: '^1.0.0' } } },
    });
    const resolution = resolve(app({ dependencies: { a: '^1.0.0' }, devDependencies: { c: '^1.0.0' } }), registry, { includeDev: true });
    expect(layout(resolution).map((entry) => [entry.path, entry.depth, entry.requiredBy])).toEqual([
      ['node_modules/a', 1, ['root']],
      ['node_modules/b', 2, ['a@1.0.0', 'c@1.0.0']],
      ['node_modules/c', 1, ['a@1.0.0', 'b@1.0.0', 'root']],
    ]);
    expect(formatTree('app@1.0.0', resolution)).toBe(
      ['app@1.0.0', '+-- a@1.0.0', '|   +-- b@1.0.0', '|   |   `-- c@1.0.0', '|   |       `-- b@1.0.0 deduped', '|   `-- c@1.0.0 deduped', '`-- c@1.0.0 deduped'].join('\n'),
    );
    expect(formatTree('app@1.0.0', resolution, 1)).toBe('app@1.0.0\n+-- a@1.0.0\n`-- c@1.0.0');
    const stats = graphStats(resolution);
    expect(stats).toMatchObject({ packages: 3, direct: 2, maxDepth: 2, cycles: [['b', 'c']] });
    expect(stats.mostRequired[0]).toEqual({ name: 'b', dependents: 2 });
  });
});
