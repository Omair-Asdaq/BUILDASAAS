#!/usr/bin/env node
/**
 * Fast per-fixture check for the semester Python set. Builds the same score-root layout the
 * discriminating gate builds, runs every declared acceptance file against the pristine snapshot
 * (must fail with an assertion) and then with `reference/` overlaid (must pass). Python runs inside
 * Docker (`python:3.11-slim`, `--network none`), never on the host.
 *
 * Usage: node <this> <task-id-or-substring> [--image python:3.11-slim] [--verbose]
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const TASKS = join(ROOT, 'benchmark', 'semester', 'tasks', 'semester-python-bugfix');
const OUT = join(ROOT, 'benchmark', '.out', 'fixture-check');

const needle = process.argv[2];
if (needle === undefined) {
  console.error('usage: node check-fixture.mjs <task-id-or-substring> [--image <img>] [--verbose]');
  process.exit(2);
}
const imageIndex = process.argv.indexOf('--image');
const image = imageIndex === -1 ? 'python:3.11-slim' : process.argv[imageIndex + 1];
const verbose = process.argv.includes('--verbose');

const matches = readdirSync(TASKS).filter((name) => name.includes(needle));
if (matches.length !== 1) {
  console.error(`expected exactly one task matching "${needle}", found ${matches.length}: ${matches.join(', ')}`);
  process.exit(2);
}
const id = matches[0];
const dir = join(TASKS, id);
const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));

function run(directory, acceptance) {
  const host = directory.replace(/\\/g, '/');
  const script = `/workspace/${acceptance.split(/[\\/]/).join('/')}`;
  return spawnSync(
    'docker',
    [
      'run', '--rm', '--network', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
      '--pids-limit', '128', '--memory', '512m', '--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m',
      '-v', `${host}:/workspace:rw`, '-w', '/workspace',
      '-e', 'PYTHONDONTWRITEBYTECODE=1', '-e', 'PYTHONHASHSEED=0',
      image, 'python', script,
    ],
    { cwd: directory, encoding: 'utf8', timeout: 120_000, maxBuffer: 16 * 1024 * 1024 },
  );
}

function scoreRoot(suffix) {
  const root = join(OUT, `${id}${suffix}`);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  cpSync(join(dir, manifest.snapshot), join(root, manifest.snapshot), { recursive: true });
  for (const relative of manifest.acceptance) {
    const target = join(root, relative);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(dir, relative), target);
  }
  if (suffix === '-reference') {
    const reference = join(dir, 'reference');
    if (existsSync(reference)) {
      cpSync(reference, join(root, manifest.snapshot), { recursive: true, force: true });
    }
  }
  return root;
}

const accList = manifest.acceptance.filter((entry) => entry.toLowerCase().endsWith('.py'));
let ok = true;
for (const acceptance of accList) {
  const pristine = run(scoreRoot(''), acceptance);
  const pristineOut = `${pristine.stdout ?? ''}${pristine.stderr ?? ''}`;
  // Must agree with the gate (benchmark/src/discriminating.ts): a bare AssertionError is not enough,
  // because `unittest` prints FAILED (errors=N) / (failures=0) when a subTest errors. Only a real failed
  // assertion counts, so a suite that traps its failure inside a subTest cannot look discriminating here.
  const pristineAssertion = /AssertionError|^FAILED \(failures=(?:[1-9]\d*)/im.test(pristineOut);
  const pristineOk = pristine.status !== 0 && pristineAssertion;
  const reference = run(scoreRoot('-reference'), acceptance);
  const referenceOut = `${reference.stdout ?? ''}${reference.stderr ?? ''}`;
  const referenceOk = reference.status === 0;
  console.log(`${id} ${acceptance}`);
  console.log(`  pristine: exit ${String(pristine.status)} ${pristineOk ? 'OK (assertion failure)' : 'NOT DISCRIMINATING'}`);
  console.log(`  reference: exit ${String(reference.status)} ${referenceOk ? 'OK (clean pass)' : 'FAILED'}`);
  if (!pristineOk) {
    console.log('  the gate would call this unmeasurable unless a test itself fails with an assertion:');
    console.log(pristineOut.split('\n').slice(-40).join('\n'));
  }
  if (!referenceOk || verbose) {
    console.log(referenceOut.split('\n').slice(-60).join('\n'));
  }
  ok = ok && pristineOk && referenceOk;
}
process.exit(ok ? 0 : 1);
