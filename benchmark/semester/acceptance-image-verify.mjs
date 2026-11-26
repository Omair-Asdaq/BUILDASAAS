#!/usr/bin/env node
/**
 * Reconcile the local acceptance image with the **committed** acceptance source, and prove the checker
 * discriminates ordinary TypeScript in Docker. This exists because a stale image is a real defect: the
 * `buildasaas-acceptance:2` tag was built before commit 5858a27 changed `check.mjs`, so the image's
 * checker (hard-coded compiler path) no longer matched the source (a resolved compiler path). A run
 * scored against that image would silently measure a different checker than the one the repository
 * ships.
 *
 * It does three things, each of which can fail:
 *
 *   1. **Source identity.** Hash every acceptance source file and combine them into one `sourceHash`.
 *      A tag or a recorded digest that does not match a re-hash of the source is stale.
 *   2. **Image content.** Read `/opt/acceptance/check.mjs`, `suite.mjs` and `run.mjs` out of the image
 *      and compare each sha256 to the committed file. A mismatch is named by file, never smoothed over.
 *   3. **Behaviour.** Run `check.mjs` in the image against three fixtures — a valid TypeScript file
 *      (must exit 0), a file with a real type error (must exit 2 and print the compiler's error), and an
 *      empty workspace (must exit 2, refusing to report a pass). Docker runs offline (`--network none`),
 *      read-only, with `/tmp` a tmpfs, exactly as the sandbox does.
 *
 * It never builds, never pulls, never calls a model. A missing image or daemon is a refusal naming what
 * to run, not a silent skip.
 *
 * Usage:
 *   node benchmark/semester/acceptance-image-verify.mjs [--image buildasaas-acceptance:2-f4f83541]
 *   EXIT is 0 only when every file matches and every behaviour holds.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const ACCEPTANCE_DIR = join(ROOT, 'benchmark', 'acceptance');
const OUT = process.env.ACCEPTANCE_VERIFY_OUT ?? join(ROOT, 'docs', 'evidence', 'semester-2026-11-25', 'ACCEPTANCE-IMAGE.json');

function argValue(name, fallback) {
  const index = process.argv.indexOf(name);
  return index === -1 || process.argv[index + 1] === undefined ? fallback : process.argv[index + 1];
}
const IMAGE = argValue('--image', process.env.ACCEPTANCE_IMAGE ?? 'buildasaas-acceptance:2-f4f83541');

const problems = [];
const check = (condition, message) => {
  if (!condition) {
    problems.push(message);
  }
};
const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const fail = (message) => {
  console.error(`acceptance image verify refused — ${message}`);
  process.exit(1);
};

function docker(args, options = {}) {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout: 120_000, ...options });
  return {
    status: result.status,
    stdout: `${result.stdout ?? ''}`,
    stderr: `${result.stderr ?? ''}`,
  };
}

// 0. The daemon and the image must exist; a missing image names the exact build command.
const version = docker(['version', '--format', '{{.Server.Version}}']);
if (version.status !== 0) {
  fail(`no Docker daemon (${version.stderr.trim() || 'docker version failed'})`);
}
const inspect = docker(['image', 'inspect', IMAGE, '--format', '{{.Id}}\t{{index .RepoDigests 0}}']);
if (inspect.status !== 0) {
  fail(`image ${IMAGE} is not present; build it with \`docker build -t ${IMAGE} benchmark/acceptance\``);
}
const [imageId, repoDigest] = inspect.stdout.trim().split('\t');

// 1. Source identity: one hash over the acceptance source, so a reader can re-derive it.
const SOURCE_FILES = [
  'Dockerfile',
  'package.json',
  'package-lock.json',
  'vitest.config.mjs',
  'run.mjs',
  'check.mjs',
  'suite.config.mjs',
  'suite.mjs',
];
const sourceHashes = {};
const aggregate = createHash('sha256');
for (const name of [...SOURCE_FILES].sort()) {
  const path = join(ACCEPTANCE_DIR, name);
  check(existsSync(path), `acceptance source file is missing: ${name}`);
  if (!existsSync(path)) continue;
  const digest = sha(path);
  sourceHashes[name] = digest;
  aggregate.update(name).update('\u0000').update(readFileSync(path)).update('\u0000');
}
const sourceHash = aggregate.digest('hex');

// 2. Image content: pull the three entry points out and compare byte-for-byte.
const inImage = {};
for (const name of ['check.mjs', 'suite.mjs', 'run.mjs']) {
  const read = docker(['run', '--rm', '--entrypoint', 'sh', IMAGE, '-c', `sha256sum /opt/acceptance/${name} | cut -d' ' -f1`]);
  inImage[name] = read.status === 0 ? read.stdout.trim() : null;
  check(
    inImage[name] !== null,
    `could not read /opt/acceptance/${name} from ${IMAGE}: ${read.stderr.trim()}`,
  );
  check(
    inImage[name] !== null && inImage[name] === sourceHashes[name],
    `/opt/acceptance/${name} in ${IMAGE} is ${String(inImage[name])}, but the committed file is ${String(sourceHashes[name])} — the image is stale`,
  );
}

// 3. Behaviour: the checker must discriminate a real type error and refuse an empty workspace.
const workRoot = mkdtempSync(join(tmpdir(), 'acceptance-verify-'));
const fixtures = {
  valid: { dir: join(workRoot, 'valid'), source: 'export const add = (a: number, b: number): number => a + b;\n' },
  invalid: {
    dir: join(workRoot, 'invalid'),
    source: 'export const add = (a: number, b: number): number => a + String(b);\n',
  },
  empty: { dir: join(workRoot, 'empty'), source: null },
};
const behaviour = {};
try {
  for (const [name, fixture] of Object.entries(fixtures)) {
    mkdirSync(fixture.dir, { recursive: true });
    if (fixture.source !== null) {
      writeFileSync(join(fixture.dir, 'sample.ts'), fixture.source, 'utf8');
    }
    const run = docker([
      'run',
      '--rm',
      '--network',
      'none',
      '--read-only',
      '--tmpfs',
      '/tmp',
      '-v',
      `${fixture.dir}:/workspace:ro`,
      '-w',
      '/workspace',
      IMAGE,
      'node',
      '/opt/acceptance/check.mjs',
    ]);
    behaviour[name] = { exit: run.status, stdout: run.stdout.trim(), stderr: run.stderr.trim() };
  }
  // A valid file passes with exit 0.
  check(behaviour.valid.exit === 0, `the valid fixture exited ${String(behaviour.valid.exit)}, not 0`);
  // A real type error is a code failure: exit 2 and the compiler's own diagnostic.
  check(behaviour.invalid.exit === 2, `the invalid fixture exited ${String(behaviour.invalid.exit)}, not 2`);
  check(
    /TS2322|not assignable/u.test(`${behaviour.invalid.stdout}${behaviour.invalid.stderr}`),
    'the invalid fixture did not print the compiler’s type error',
  );
  // An empty workspace is refused, never reported as a pass.
  check(behaviour.empty.exit === 2, `the empty fixture exited ${String(behaviour.empty.exit)}, not 2`);
  check(
    /no TypeScript file/u.test(`${behaviour.empty.stdout}${behaviour.empty.stderr}`),
    'the empty fixture did not refuse for having no TypeScript',
  );
} finally {
  rmSync(workRoot, { recursive: true, force: true });
}

const report = {
  schemaVersion: 1,
  ok: problems.length === 0,
  problems,
  image: { ref: IMAGE, id: imageId, repoDigest: repoDigest ?? null },
  source: {
    dir: 'benchmark/acceptance',
    files: sourceHashes,
    sourceHash,
  },
  imageContent: inImage,
  matchesCommittedSource: Object.fromEntries(
    ['check.mjs', 'suite.mjs', 'run.mjs'].map((name) => [name, inImage[name] === sourceHashes[name]]),
  ),
  behaviour,
  expectations: {
    valid: 'exit 0 (ordinary TypeScript compiles)',
    invalid: 'exit 2 with the compiler’s TS2322 diagnostic (a real type error is a code failure)',
    empty: 'exit 2, refusing to report a pass for a workspace with no TypeScript',
  },
  variables: {
    LIVE_AGENT_IMAGE: 'the image every during-run check runs in (this image by default)',
    LIVE_ACCEPTANCE_IMAGE: 'the image the hidden TypeScript acceptance suite runs in',
    LIVE_PYTHON_ACCEPTANCE_IMAGE: 'the image a hidden Python (.py) suite runs in; defaults to python:3.11-slim',
    LIVE_AGENT_CHECKS: 'JSON argv arrays; TypeScript sets use [["node","/opt/acceptance/check.mjs"],["node","/opt/acceptance/suite.mjs"]]',
    LIVE_ACCEPTANCE_COMMAND: 'JSON argv run against the hidden acceptance files; ["node","/opt/acceptance/run.mjs"]',
  },
  notes: [
    'The historical buildasaas-acceptance:2 tag is preserved untouched; this tag is a distinct, immutable identity.',
    'The digest (repoDigest) is the immutable pin; a tag can be moved, a digest cannot.',
    'Docker runs are offline (--network none), read-only, with /tmp a tmpfs — the same boundary the sandbox uses.',
  ],
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

console.log(`acceptance image verify: ${report.ok ? 'OK' : 'FAILED'} — ${OUT}`);
console.log(`  image ${IMAGE} id ${imageId}`);
console.log(`  source hash ${sourceHash}`);
console.log(
  `  match committed source: check.mjs ${String(report.matchesCommittedSource['check.mjs'])}, ` +
    `suite.mjs ${String(report.matchesCommittedSource['suite.mjs'])}, run.mjs ${String(report.matchesCommittedSource['run.mjs'])}`,
);
console.log(
  `  behaviour: valid exit ${String(behaviour.valid.exit)}, invalid exit ${String(behaviour.invalid.exit)}, ` +
    `empty exit ${String(behaviour.empty.exit)}`,
);
if (problems.length > 0) {
  for (const problem of problems) {
    console.error(`  problem: ${problem}`);
  }
}
process.exit(problems.length === 0 ? 0 : 1);
