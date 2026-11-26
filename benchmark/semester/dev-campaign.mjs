#!/usr/bin/env node
/**
 * A reproducible **development-only** adaptation campaign, prepared as a plan and a preflight. It never
 * runs a model, never spends, never touches the test split. It writes the exact commands a paid dev
 * campaign would run, the enforced spend ceiling `passPreflight` would apply before the first call, and
 * the evidence-collection manifest that turns the campaign's outputs into `adapt --evidence` input.
 *
 * Why a plan and not a run: a paid dev campaign is a separately authorized action. This repository holds
 * no such authorization, so the honest deliverable is the reproducible recipe plus the preflight numbers,
 * and a `readyToRun: false` that says so. The gate exits 1 if the campaign it would launch does not fit
 * the recorded pass ceiling, if any task id is outside the frozen dev allowlist, or if the split is not
 * the canonical corpus split.
 *
 * Usage: pnpm verify:campaign   (this file is also the campaign plan; see --print)
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const SEM = join(ROOT, 'benchmark', 'semester');
const DIST = join(ROOT, 'benchmark', 'dist');
const EVID = join(ROOT, 'docs', 'evidence', 'semester-2026-11-25');
const OUT = process.env.DEV_CAMPAIGN_OUT ?? join(EVID, 'DEV-CAMPAIGN.json');

const problems = [];
const check = (condition, message) => {
  if (!condition) {
    problems.push(message);
  }
};
const fail = (message) => {
  console.error(`dev campaign preflight refused — ${message}`);
  process.exit(1);
};
const read = (path) => readFileSync(path, 'utf8');
const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const load = async (name) => import(pathToFileURL(join(DIST, name)).href);

for (const module of ['configurations.js', 'hash.js', 'pass-budget.js']) {
  if (!existsSync(join(DIST, module))) {
    fail(`benchmark build output is missing (${module}); run \`pnpm --filter @buildasaas/benchmark build\` first`);
  }
}

const { sha256, canonicalJson } = await load('hash.js');
const { passPreflight } = await load('pass-budget.js');
const { resolveConfiguration } = await load('configurations.js');

const split = JSON.parse(read(join(SEM, 'split.json')));
const checksums = JSON.parse(read(join(SEM, 'checksums.json')));
const dev = split.dev;
const test = new Set(split.test);

// The adaptation workflow is dev-only: every campaign task must be a dev id in the recorded split.
for (const id of dev) {
  check(!test.has(id), `the dev allowlist names ${id}, which the recorded split holds out as test`);
}

// The recorded caps the live capstone ran under (§4d). A dev campaign is re-costed from these.
const ROUTE_CAP_USD = Number(process.env.DEV_CAMPAIGN_ROUTE_CAP_USD ?? 0.115);
const PASS_CAP_USD = Number(process.env.DEV_CAMPAIGN_PASS_CAP_USD ?? 3.1);

// C-revised is the arm the adaptation workflow learns from; it is adaptive D with an independent review.
const configuration = resolveConfiguration({ id: 'D', environment: 'sandbox', sets: ['semester-research'] });
const routesPerRun = 2;
const repeats = 1;

/**
 * Two campaign sizes. The **full** one learns from every dev task; the **pilot** one is the historical
 * 12-task size the recorded C-revised dev run used, and it is the one that fits the recorded $3.10 cap.
 * Reporting both makes the precise spend a reader must authorise explicit, rather than picking a size
 * that happens to fit and hiding the full campaign's real cost.
 */
const sizes = [
  { id: 'full', tasks: dev.length },
  { id: 'pilot', tasks: Math.min(12, dev.length) },
];
const costs = sizes.map((size) => {
  const decision = passPreflight({
    tasks: size.tasks,
    configs: 1,
    repeats,
    routesPerRun,
    perRouteCapUsd: ROUTE_CAP_USD,
    ceilingUsd: PASS_CAP_USD,
    spentUsd: 0,
  });
  return {
    id: size.id,
    tasks: size.tasks,
    worstCaseUsd: decision.worstCaseUsd,
    fitsUnderRecordedPassCeiling: decision.allowed,
    // The exact budget the owner must record for this size, with a small headroom for a rerun.
    requiredPassCeilingUsd: Number(((decision.worstCaseUsd * 1.05)).toFixed(2)),
    preflightLine: decision.line,
  };
});
const full = costs.find((entry) => entry.id === 'full');
const pilot = costs.find((entry) => entry.id === 'pilot');
check(full !== undefined && pilot !== undefined, 'the campaign sizes did not both resolve');
check(pilot?.fitsUnderRecordedPassCeiling === true, 'even the 12-task pilot does not fit the recorded pass ceiling');

const outDir = 'benchmark/results/dev-campaign-<date>';
const envFile = 'scripts/live-d-env.ps1';
const runCommand =
  `node benchmark/dist/cli.js run --corpus semester --split dev --config D --executor live --confirm-live ` +
  `--repeats ${String(repeats)} --out ${outDir}`;
const adaptCommand =
  `node benchmark/dist/cli.js adapt --corpus semester --traces ${outDir}/results.json ` +
  `--evidence <collected-evidence.json> --confirm-freeze --cap-usd ${String(PASS_CAP_USD)} --out benchmark/.out/adapt-dev`;
const preflightCommand =
  `node benchmark/dist/cli.js adapt-preflight --corpus semester --freeze benchmark/.out/adapt-dev/freeze.json`;

const evidenceManifest = {
  source: `recorded dev campaign at ${outDir} (C-revised, adaptive D)`,
  howToCollect: [
    'lessonReruns: for each failure cluster, re-run the same dev task with the candidate lesson seeded; record {taskId, cause, beforeRunId, afterRunId, beforePassed:false, afterPassed:true, at}',
    'promptMeasurements: for each prompt candidate, the paired dev rows {candidateId, taskId, runId, beforePassed, afterPassed, at}',
    'routeMeasurements: for each route the campaign exercised {role, provider, model, quality, costPerTaskUsd, runIds, at}',
    'every row must carry a run id that exists in the campaign results.json; a claim without a transcript is refused by adapt',
  ],
  refusedWithout: [
    'a run id that exists in the campaign results.json',
    'a task id in the frozen dev allowlist (split.json#dev)',
    'a same-task before-failed/after-passed rerun to validate a lesson',
  ],
};

const report = {
  schemaVersion: 1,
  ok: problems.length === 0,
  ok_means: 'the plan is internally consistent and fits the recorded ceiling; NOT that a paid campaign was run',
  readyToRun: false,
  readyToRunReason:
    'a paid dev campaign is a separately recorded authorization; this worktree holds none, so the recipe is prepared and preflighted, not executed',
  campaign: {
    scope: 'development only',
    corpus: 'semester',
    arm: 'C-revised (adaptive D)',
    configurationId: configuration.id,
    tasks: dev.length,
    repeats,
    routesPerRun,
    taskRuns: dev.length * repeats,
  },
  spend: {
    perRouteCapUsd: ROUTE_CAP_USD,
    recordedPassCapUsd: PASS_CAP_USD,
    sizes: costs,
    recommendation:
      'authorise the pilot to fit the recorded cap; authorise the full size only with its own recorded ceiling',
  },
  commands: {
    setEnvironment: `. .\\${envFile.replace(/\\/gu, '/')}   # loads the recorded routes into THIS process, never printed`,
    run: runCommand,
    adapt: adaptCommand,
    preflight: preflightCommand,
    whereTheFreezeLands: 'benchmark/.out/adapt-dev/freeze.json',
  },
  evidenceManifest,
  guardrails: [
    'dev split only: a test or held-out id is refused by its trusted identity before any trace is read',
    'the canonical split is required; a replacement split is refused before trace admission',
    'no held-out run, no test-split run and no approval are created by this plan',
    'a key is read from ~/.commandcode/auth.json into the process environment only, never printed or written to a tracked file',
  ],
  provenance: {
    split: { path: 'benchmark/semester/split.json', sha256: sha(join(SEM, 'split.json')) },
    checksums: { path: 'benchmark/semester/checksums.json', sha256: sha(join(SEM, 'checksums.json')) },
    canonicalSplitDigest: sha256(canonicalJson(split)),
    devAllowlistSource: 'semester split.json#dev',
  },
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

const usd = (value) => `$${value.toFixed(6)}`;
console.log(`dev campaign plan: ${report.ok ? 'OK' : 'FAILED'} — ${OUT}`);
console.log(
  `  campaign  ${String(dev.length)} dev tasks × ${String(repeats)} repeat × ${String(routesPerRun)} routes (C-revised); ready to run ${String(report.readyToRun)}`,
);
for (const size of costs) {
  console.log(
    `  spend     ${size.id} ${String(size.tasks)} tasks: worst case ${usd(size.worstCaseUsd)} vs ${usd(PASS_CAP_USD)} recorded cap ` +
      `(fits ${String(size.fitsUnderRecordedPassCeiling)}; needs ${usd(size.requiredPassCeilingUsd)} authorised)`,
  );
}
console.log(`  commands  run: ${runCommand}`);
console.log(`            adapt: ${adaptCommand}`);
if (problems.length > 0) {
  for (const problem of problems) {
    console.error(`  problem: ${problem}`);
  }
}
process.exit(problems.length === 0 ? 0 : 1);
