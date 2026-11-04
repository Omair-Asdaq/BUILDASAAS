#!/usr/bin/env node
/**
 * The full-tree gate, sized for the host it runs on.
 *
 * `turbo run test` runs package suites concurrently; on a 7.7 GB machine with little free memory that
 * OOMs a Vitest worker after the benchmark, even with `--concurrency=1`, because each package still
 * starts its own workers. This runner keeps the same coverage and runs the packages one after another,
 * with one Vitest worker per package, after a normal build/typecheck/lint. It is the `pnpm verify`
 * entry point; `pnpm test` remains the fast parallel path for hosts with headroom.
 *
 * Gated suites are opened here (PostgreSQL/Redis/Docker) so a skipped suite cannot masquerade as a
 * pass. A skipped test inside a suite remains the suite's own concern; the counts are printed by
 * Vitest and a non-zero exit fails the gate.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertDisposableDbTarget, assertDisposableRedisTarget } from './verify-target.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const windows = process.platform === 'win32';
const pnpm = 'pnpm';

const env = {
  ...process.env,
  NODE_ENV: 'test',
  BUILDASAAS_INTEGRATION_TESTS: '1',
  REDIS_INTEGRATION: '1',
  SANDBOX_DOCKER: '1',
  DEPLOYMENT_DOCKER: '1',
  LIVE_ACCEPTANCE_DOCKER: '1',
  DATABASE_URL: process.env.DATABASE_URL,
  REDIS_URL: process.env.REDIS_URL,
};
// A live model is a paid call and is never part of this gate.
delete env.LIVE_MODEL;

function run(label, command, args, options = {}) {
  process.stdout.write(`\n=== ${label} ===\n`);
  const result = spawnSync(command, args, {
    cwd: root,
    env: { ...env, ...(options.env ?? {}) },
    stdio: 'inherit',
    shell: windows && options.shell !== false,
    ...options.spawn,
  });
  if (result.error !== undefined) {
    throw new Error(`${label}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`${label} exited ${result.status ?? 'with a signal'}`);
  }
}

function packagesWithTests() {
  const packages = [];
  for (const group of ['apps', 'packages']) {
    const parent = join(root, group);
    if (!existsSync(parent)) continue;
    for (const entry of readdirSync(parent, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = join(parent, entry.name);
      const manifest = join(dir, 'package.json');
      if (existsSync(manifest)) packages.push({ dir, manifest });
    }
  }
  packages.push({ dir: join(root, 'benchmark'), manifest: join(root, 'benchmark', 'package.json') });

  return packages
    .map(({ dir, manifest }) => {
      if (!existsSync(manifest)) return undefined;
      const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
      if (typeof pkg.name !== 'string' || pkg.scripts?.test === undefined) return undefined;
      return { name: pkg.name, dir };
    })
    .filter((entry) => entry !== undefined)
    .sort((a, b) => a.name.localeCompare(b.name));
}

try {
  assertDisposableDbTarget(env.DATABASE_URL, env.BUILDASAAS_DISPOSABLE_SERVICES);
  assertDisposableRedisTarget(env.REDIS_URL, env.BUILDASAAS_DISPOSABLE_SERVICES);
  run('build', pnpm, ['build']);
  run('typecheck', pnpm, ['typecheck']);
  run('lint', pnpm, ['lint']);
  run('docs', process.execPath, ['scripts/verify-docs.mjs'], { shell: false });
  run('diff check', 'git', ['diff', '--check'], { shell: false });
  run('launcher readiness tests', process.execPath, ['--test', 'scripts/serve-readiness.test.mjs'], { shell: false });

  const packages = packagesWithTests();
  if (packages.length === 0) throw new Error('no workspace package declares a test script');
  process.stdout.write(`\nSerial test gate: ${packages.length} packages, one worker each.\n`);

  let passed = 0;
  for (const pkg of packages) {
    run(
      `test ${pkg.name}`,
      pnpm,
      ['--filter', pkg.name, 'test', '--', '--maxWorkers=1', '--minWorkers=1'],
      { env: { NODE_OPTIONS: process.env.NODE_OPTIONS ?? '--max-old-space-size=768' } },
    );
    passed += 1;
  }

  process.stdout.write(`\nverify:serial completed — ${passed} package commands exited zero; build/typecheck/lint/docs/diff green. Check each test summary: skips did not run and are not passes.\n`);
} catch (error) {
  process.stderr.write(`\nverify:serial FAILED — ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
