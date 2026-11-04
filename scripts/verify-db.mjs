#!/usr/bin/env node
/**
 * verify:db — proves that the service-gated suites actually RAN.
 *
 * Methodology M18: a skip is not a pass. A gated suite that silently skips looks exactly like a
 * passing one in a normal test summary, which is how "unverified" gets mistaken for "verified".
 *
 * Methodology M22: coverage is *discovered*, not declared. The package list comes from the tree, and
 * a gated file on disk that does not appear in the run is a failure — so a new suite is covered the
 * moment it exists, and a stale list entry cannot linger.
 *
 * Usage (services up first):  docker compose up -d && pnpm verify:db
 * Prove the gate can fail:     node scripts/verify-db.mjs --self-test
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { assertDisposableDbTarget, assertDisposableRedisTarget } from './verify-target.mjs';

const ROOT = process.cwd();
const VITEST_CLI = join(ROOT, 'node_modules', 'vitest', 'vitest.mjs');
const TURBO_CLI = join(ROOT, 'node_modules', 'turbo', 'bin', 'turbo');

const GATED_FILE = /\.integration\.test\.[cm]?tsx?$/;
const WORKSPACES = ['packages', 'apps'];

/**
 * A suite whose gate is something other than the services declares it:
 *   `// verify-db:requires SANDBOX_DOCKER=1`
 * When that variable is unset, the gate reports `GATED OFF` and names the variable — a deliberate
 * gate is not a silent skip, and it is not a pass either.
 */
const REQUIRES = /verify-db:requires\s+([A-Z0-9_]+)=(\S+)/;

/** Every file under a directory, skipping build output. */
function filesUnder(dir) {
  if (!existsSync(dir)) {
    return [];
  }
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.turbo') {
        continue;
      }
      found.push(...filesUnder(join(dir, entry.name)));
    } else {
      found.push(join(dir, entry.name));
    }
  }
  return found;
}

/** Packages that own a gated suite, discovered from the tree (M22). */
function discoverPackages() {
  const packages = [];
  for (const workspace of WORKSPACES) {
    const workspaceDir = join(ROOT, workspace);
    if (!existsSync(workspaceDir)) {
      continue;
    }
    for (const entry of readdirSync(workspaceDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue;
      }
      const dir = join(workspace, entry.name);
      const manifestPath = join(ROOT, dir, 'package.json');
      if (!existsSync(manifestPath)) {
        continue;
      }
      const suites = filesUnder(join(ROOT, dir)).filter((file) => GATED_FILE.test(file));
      if (suites.length === 0) {
        continue;
      }
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      packages.push({ name: manifest.name, dir, suites });
    }
  }
  return packages;
}

/** The declared gate for a suite file, or null when it is services-gated like everything else. */
function requirementFor(file) {
  try {
    const match = REQUIRES.exec(readFileSync(file, 'utf8'));
    if (match === null) {
      return null;
    }
    return { variable: match[1], value: match[2] };
  } catch {
    return null;
  }
}

/**
 * The RAN/SKIP decision, in one place so the self-test exercises the same rule the real run does.
 * A gated file that reports no passing assertion has not run, whatever the reason.
 */
export function summarizeReport(report) {
  const problems = [];
  const suites = [];
  const files = (report.testResults ?? []).filter((result) => GATED_FILE.test(result.name ?? ''));
  for (const file of files) {
    const assertions = file.assertionResults ?? [];
    const passed = assertions.filter((entry) => entry.status === 'passed').length;
    const skipped = assertions.filter(
      (entry) =>
        entry.status === 'skipped' || entry.status === 'pending' || entry.status === 'todo',
    ).length;
    const name = (file.name ?? 'unknown').split(/[\\/]/).pop();
    suites.push({ name, passed, skipped });
    if (passed === 0) {
      problems.push({
        name,
        reason: `${name} reported no passing tests while services were configured`,
      });
    }
  }
  return { suites, problems };
}

function line(suite) {
  return `  ${suite.passed > 0 ? 'RAN ' : 'SKIP'}  ${suite.name}  — ${suite.passed} passed, ${suite.skipped} skipped`;
}

// --self-test: feed a known-bad report through the same rule and require a non-zero exit. A gate
// nobody has seen fail is not evidence of anything.
if (process.argv.includes('--self-test')) {
  const synthetic = {
    testResults: [
      {
        name: join(ROOT, 'packages/example/src/skipped.integration.test.ts'),
        assertionResults: [{ status: 'skipped' }, { status: 'skipped' }],
      },
      {
        name: join(ROOT, 'packages/example/src/ran.integration.test.ts'),
        assertionResults: [{ status: 'passed' }],
      },
    ],
  };
  const { suites, problems } = summarizeReport(synthetic);
  console.log('verify:db self-test — a report containing one skipped and one passing gated suite:');
  for (const suite of suites) {
    console.log(line(suite));
  }
  if (problems.length === 0) {
    console.error(
      'verify:db self-test FAILED: a skipped suite was accepted as a pass. The gate is broken.',
    );
    process.exit(1);
  }
  console.log(`verify:db self-test OK — the skipped suite is rejected: ${problems[0].reason}`);
  process.exit(0);
}

let failed = false;
function fail(message) {
  console.error(`verify:db FAILED — ${message}`);
  failed = true;
}

if (!process.env.DATABASE_URL) {
  fail('DATABASE_URL is not set. Start the services (docker compose up -d) and export it.');
}
if (!process.env.REDIS_URL) {
  fail('REDIS_URL is not set. Start the services (docker compose up -d) and export it.');
}
try {
  assertDisposableDbTarget(process.env.DATABASE_URL, process.env.BUILDASAAS_DISPOSABLE_SERVICES);
  assertDisposableRedisTarget(process.env.REDIS_URL, process.env.BUILDASAAS_DISPOSABLE_SERVICES);
} catch (error) {
  fail(error instanceof Error ? error.message : 'disposable database validation failed');
}
if (!existsSync(VITEST_CLI)) {
  fail(`vitest CLI not found at ${VITEST_CLI}. Run pnpm install first.`);
}
if (failed) {
  process.exit(1);
}

// The child test run is given these explicitly below. Set them on this process too: the requirement
// check reads *this* environment, so otherwise a suite this run enabled is reported GATED OFF, and a
// zero-pass report for it is skipped as "deliberately off" instead of failing the gate (M18 — a skip
// is not a pass). REDIS_URL is already required above, so the Redis-backed suites must run here.
process.env.BUILDASAAS_INTEGRATION_TESTS = '1';
process.env.REDIS_INTEGRATION = '1';

const packages = discoverPackages();
if (packages.length === 0) {
  fail(
    `no *.integration.test.ts found under ${WORKSPACES.join('/')} — the discovery itself is broken`,
  );
  process.exit(1);
}

/** Build the package's dependencies so a stale dist cannot be consumed (M17). */
function buildPackage(name) {
  if (!existsSync(TURBO_CLI)) {
    console.warn(
      `verify:db: turbo not found at ${TURBO_CLI}; skipping the pre-build (run pnpm build yourself).`,
    );
    return;
  }
  execFileSync(process.execPath, [TURBO_CLI, 'run', 'build', `--filter=${name}`], {
    cwd: ROOT,
    stdio: 'inherit',
  });
}

const summary = [];
let gatedSuites = 0;
let gatedOff = 0;

for (const pkg of packages) {
  buildPackage(pkg.name);

  const reportPath = join(ROOT, `.verify-db-${pkg.dir.replace(/[\\/]/g, '-')}.json`);
  try {
    execFileSync(
      process.execPath,
      [VITEST_CLI, 'run', '--reporter=json', `--outputFile=${reportPath}`],
      {
        cwd: join(ROOT, pkg.dir),
        stdio: 'inherit',
        // The explicit opt-in the gated suites read: it turns a missing service into a loud failure
        // rather than a silent skip, so a verify:db run cannot report "passed" for a suite that did not
        // run (M18).
        // REDIS_INTEGRATION is set too: REDIS_URL is already required above, so the Redis-backed
        // breaker and queue suites must run here rather than report GATED OFF.
        env: { ...process.env, BUILDASAAS_INTEGRATION_TESTS: '1', REDIS_INTEGRATION: '1' },
      },
    );
  } catch {
    fail(`the test run failed in ${pkg.dir}`);
  }

  if (!existsSync(reportPath)) {
    fail(`no JSON report was written for ${pkg.dir}`);
    continue;
  }

  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  rmSync(reportPath, { force: true });

  const { suites, problems } = summarizeReport(report);
  if (suites.length !== pkg.suites.length) {
    fail(
      `${pkg.dir} has ${pkg.suites.length} gated suite file(s) on disk but the run reported ${suites.length} — present but not executed`,
    );
  }

  const requirements = new Map();
  for (const file of pkg.suites) {
    const requirement = requirementFor(file);
    if (requirement !== null) {
      requirements.set(basename(file), requirement);
    }
  }

  const off = new Set();
  for (const suite of suites) {
    const requirement = requirements.get(suite.name);
    if (requirement !== undefined && process.env[requirement.variable] !== requirement.value) {
      off.add(suite.name);
      gatedOff += 1;
      summary.push(
        `  GATED OFF  ${suite.name}  — needs ${requirement.variable}=${requirement.value}`,
      );
      continue;
    }
    gatedSuites += 1;
    summary.push(line(suite));
  }

  for (const problem of problems) {
    // Deliberately gated off is named above; anything else that did not run is a failure.
    if (!off.has(problem.name)) {
      fail(problem.reason);
    }
  }
}

console.log(
  `verify:db — ${gatedSuites} gated suite(s) across ${packages.length} package(s), by discovery:`,
);
console.log(summary.join('\n'));
if (gatedOff > 0) {
  console.log(
    `(${gatedOff} further suite(s) are gated off and named above — not run, and not passed.)`,
  );
}

if (failed) {
  console.error('verify:db: at least one gated suite did not run. This is NOT a pass.');
  process.exit(1);
}
console.log(gatedOff > 0
  ? `verify:db PARTIAL — ${gatedSuites} enabled suite(s) ran; ${gatedOff} gated-off suite(s) did not run.`
  : 'verify:db OK — every discovered gated suite ran with services.');
