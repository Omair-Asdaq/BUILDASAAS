import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../config/npmrc.js';
import { app, registryOf } from '../testing/fixtures.js';
import { parseArgs } from './args.js';
import { runCommand } from './run.js';
import type { Project } from './run.js';

function project(): Project {
  const registry = registryOf({
    a: { '1.0.0': { deps: { b: '^1.0.0' } }, '1.1.0': { deps: { b: '^1.0.0' } }, '2.0.0': {} },
    b: { '1.0.0': {}, '1.0.5': {} },
    lint: { '3.0.0': {}, '3.2.0': {} },
  });
  return { manifest: app({ dependencies: { a: '~1.0.0' } }), lockfile: null, registry };
}

describe('cli', () => {
  it('parses commands, aliases and options', () => {
    expect(parseArgs(['i', '--frozen-lockfile'])).toEqual({ name: 'install', production: false, frozenLockfile: true });
    expect(parseArgs(['add', 'lint@^3.0.0', '@acme/ui', '-DE'])).toEqual({
      name: 'add',
      specs: [
        { name: 'lint', range: '^3.0.0' },
        { name: '@acme/ui', range: null },
      ],
      kind: 'devDependencies',
      exact: true,
    });
    expect(parseArgs(['ls', '--depth=2'])).toEqual({ name: 'ls', depth: 2 });
    expect(parseArgs(['licenses', '--deny', 'GPL-3.0-only,AGPL-3.0-only'])).toEqual({ name: 'licenses', allow: [], deny: ['GPL-3.0-only', 'AGPL-3.0-only'] });
    expect(parseArgs(['up', 'a', '--latest'])).toEqual({ name: 'update', packages: ['a'], latest: true });
    expect(() => parseArgs(['why'])).toThrow(/takes 1 argument/);
    expect(() => parseArgs(['install', '--force'])).toThrow(/no option --force/);
    expect(() => parseArgs(['add', 'x', '-D', '-O'])).toThrow(/dev or optional/);
    expect(() => parseArgs(['deploy'])).toThrow(/unknown command deploy/);
  });

  it('installs, lists, explains and verifies', () => {
    const p = project();
    const installed = runCommand(parseArgs(['install']), p);
    expect(installed.exitCode).toBe(0);
    expect(installed.output).toBe('added 2 (2 packages)');
    expect(installed.lockfile?.packages.a?.version).toBe('1.0.0');
    const next = { ...p, lockfile: installed.lockfile };
    expect(runCommand(parseArgs(['ls']), next).output).toBe('app@1.0.0\n`-- a@1.0.0');
    expect(runCommand(parseArgs(['ls', '--all']), next).output).toBe('app@1.0.0\n`-- a@1.0.0\n    `-- b@1.0.5');
    expect(runCommand(parseArgs(['why', 'b']), next).output).toBe('b@1.0.5 <- a@1.0.0 <- root');
    expect(runCommand(parseArgs(['verify']), next)).toMatchObject({ exitCode: 0, output: 'lockfile verified' });
    expect(runCommand(parseArgs(['install']), next).output).toBe('up to date (2 packages)');
    expect(runCommand(parseArgs(['why', 'nope']), next)).toMatchObject({ exitCode: 1, output: 'error unknown_package: nope is not installed' });
  });

  it('adds and removes dependencies, keeping the lock', () => {
    const p = project();
    const first = runCommand(parseArgs(['install']), p);
    const added = runCommand(parseArgs(['add', 'lint', '-D']), { ...p, lockfile: first.lockfile });
    expect(added.manifest.devDependencies).toEqual({ lint: '^3.2.0' });
    expect(added.output).toBe('added 1 (3 packages)');
    const exact = runCommand(parseArgs(['add', 'lint']), { ...p, lockfile: first.lockfile, config: { ...DEFAULT_CONFIG, saveExact: true } });
    expect(exact.manifest.dependencies).toEqual({ a: '~1.0.0', lint: '3.2.0' });
    const removed = runCommand(parseArgs(['rm', 'a']), { ...p, manifest: added.manifest, lockfile: added.lockfile });
    expect(removed.manifest.dependencies).toEqual({});
    expect(Object.keys(removed.lockfile?.packages ?? {})).toEqual(['lint']);
    expect(removed.output).toBe('removed 2 (1 package)');
    expect(runCommand(parseArgs(['rm', 'zzz']), p)).toMatchObject({ exitCode: 1, output: 'error unknown_package: zzz is not a dependency' });
  });

  it('refuses a frozen install when the lock is out of date, and updates packages', () => {
    const p = project();
    const first = runCommand(parseArgs(['install']), p);
    const widened = { ...p, manifest: app({ dependencies: { a: '^1.0.0' } }), lockfile: first.lockfile };
    expect(runCommand(parseArgs(['ci']), widened)).toMatchObject({ exitCode: 0, output: 'up to date (2 packages)' });
    const unlocked = runCommand(parseArgs(['update', 'a']), widened);
    expect(unlocked.lockfile?.packages.a?.version).toBe('1.1.0');
    expect(unlocked.output).toBe('updated 1 (2 packages)');
    const latest = runCommand(parseArgs(['update', '--latest']), widened);
    expect(latest.manifest.dependencies).toEqual({ a: '^2.0.0' });
    expect(latest.output).toBe('a: ^1.0.0 -> ^2.0.0\nremoved 1, updated 1 (1 package)');
    const frozen = runCommand(parseArgs(['install', '--frozen-lockfile']), { ...widened, manifest: latest.manifest });
    expect(frozen.exitCode).toBe(1);
    expect(frozen.output).toBe('error the lockfile is out of date:\n- b@1.0.5\n^ a 1.0.0 -> 2.0.0');
  });

  it('audits, reports outdated packages and licenses, and plans scripts on the installed tree', () => {
    const p = project();
    const installed = { ...p, lockfile: runCommand(parseArgs(['install']), p).lockfile, advisories: [{ id: 'X-1', package: 'b', range: '<1.0.6', severity: 'moderate' as const, title: 'bad' }] };
    expect(runCommand(parseArgs(['audit', '--level', 'high']), installed).exitCode).toBe(0);
    const audited = runCommand(parseArgs(['audit']), installed);
    expect(audited.exitCode).toBe(1);
    expect(audited.output).toContain('moderate b@1.0.5  X-1 bad (no fix available; via root > a@1.0.0 > b@1.0.5)');
    const report = runCommand(parseArgs(['outdated']), installed);
    expect(report.exitCode).toBe(1);
    expect(report.output.split('\n')).toEqual(['package  current  wanted  latest  type', 'a        1.0.0    1.0.0   2.0.0   dependencies']);
    expect(runCommand(parseArgs(['licenses']), installed).output).toBe('MIT: a@1.0.0, b@1.0.5');
    expect(runCommand(parseArgs(['licenses', '--allow', 'ISC']), installed).exitCode).toBe(1);
    expect(runCommand(parseArgs(['run', 'build']), installed)).toMatchObject({ exitCode: 1, output: 'error invalid_args: no script build' });
  });
});
