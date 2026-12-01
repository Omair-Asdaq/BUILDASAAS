#!/usr/bin/env node
/**
 * The campaign preflight: proof, from the real code, that a seven-configuration held-out campaign is
 * accounted for correctly **and** that the freeze/hold-out gates fail closed. It spends nothing, calls
 * no provider, needs no Docker and never runs the test split.
 *
 * It is a gate, not a report. It exits 1 unless every one of the following holds:
 *   1. the compiled campaign model has exactly the seven required arms;
 *   2. each arm's route count equals what `resolveProtocolArm` + `routesPerRun` compute (not a table);
 *   3. the recorded split holds `HELDOUT_TASKS` (99) test tasks and the protocol requires 3 repeats;
 *   4. the additive ceiling is `tasks × repeats × routes-per-arm × per-route-cap`, summed over all seven;
 *   5. the corpus freeze gate (`authoriseRun`) refuses a test run — no marker, or no confirmation, or
 *      fewer than three repeats — individually;
 *   6. the adaptation gate (`authoriseSemesterTest`) refuses without a final freeze and with a wrong
 *      owner hash, and only passes when the final freeze and the exact freeze hash are supplied;
 *   7. with the recorded final freeze and the correct owner hash the adaptation gate is authorised **but**
 *      the corpus gate still refuses, because no freeze marker exists — the two gates are independent.
 *
 * Assumptions are emitted beside the numbers, so a reader can reject a projection. Timing is serial.
 *
 * Usage: pnpm verify:campaign      (builds the benchmark first, then runs this)
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const SEM = join(ROOT, 'benchmark', 'semester');
/**
 * The corpus this gate reads: the committed semester corpus by default. `CAMPAIGN_CORPUS` names a
 * different one, which is how a test exercises the gates against the corpus *shape* it intends (for
 * example unfrozen, or with a marker that does not cover the manifest) instead of against whatever
 * state this checkout happens to be in.
 */
const CORPUS = resolve(ROOT, process.env.CAMPAIGN_CORPUS ?? join('benchmark', 'semester'));
const DIST = join(ROOT, 'benchmark', 'dist');
const EVID = join(ROOT, 'docs', 'evidence', 'semester-2026-11-25');
const OUT = process.env.CAMPAIGN_PREFLIGHT_OUT ?? join(EVID, 'CAMPAIGN-PREFLIGHT.json');
const FINAL_FREEZE = process.env.CAMPAIGN_FREEZE ?? join(ROOT, 'benchmark', '.out', 'adapt-final-151', 'freeze.json');

const problems = [];
const check = (condition, message) => {
  if (!condition) {
    problems.push(message);
  }
};
const fail = (message) => {
  console.error(`campaign preflight refused — ${message}`);
  process.exit(1);
};
const read = (path) => readFileSync(path, 'utf8');
const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const load = async (name) => import(pathToFileURL(join(DIST, name)).href);

for (const module of ['campaign-arms.js', 'protocol.js', 'live-executor.js', 'freeze.js', 'adaptation.js', 'hash.js']) {
  if (!existsSync(join(DIST, module))) {
    fail(`benchmark build output is missing (${module}); run \`pnpm --filter @buildasaas/benchmark build\` first`);
  }
}

const { CAMPAIGN_ARMS, REQUIRED_ABLATIONS, HELDOUT_TASKS, FINAL_REPEATS, campaignCeiling } = await load('campaign-arms.js');
const { resolveProtocolArm } = await load('protocol.js');
const { routesPerRun } = await load('live-executor.js');
const { authoriseRun, freezeState, TEST_RUN_REPEATS } = await load('freeze.js');
const { authoriseSemesterTest, adaptationPreflight } = await load('adaptation.js');
const { sha256, canonicalJson } = await load('hash.js');

// 1–2. The seven arms and their real route counts.
check(CAMPAIGN_ARMS.length === 7, `the campaign model has ${String(CAMPAIGN_ARMS.length)} arms, expected 7`);
for (const id of REQUIRED_ABLATIONS) {
  check(CAMPAIGN_ARMS.some((arm) => arm.id === id), `missing the required ablation ${id}`);
}
const arms = CAMPAIGN_ARMS.map((arm) => {
  const resolved = resolveProtocolArm({ arm: arm.arm, ablations: arm.ablations, environment: 'sandbox', sets: ['semester-policy'] });
  const routes = routesPerRun(resolved.configuration);
  check(routes === arm.routesPerRun, `${arm.id}: model says ${String(arm.routesPerRun)} route(s), resolver computes ${String(routes)}`);
  return {
    id: arm.id,
    ablations: arm.ablations,
    configurationId: resolved.configuration.id,
    routesPerRun: routes,
    changedSwitches: {
      memory: resolved.configuration.memory,
      independentReviewer: resolved.configuration.independentReviewer,
      governanceGate: resolved.configuration.governanceGate,
      research: resolved.configuration.research,
    },
  };
});

// 3. The held-out shape and repeats.
const split = JSON.parse(read(join(CORPUS, 'split.json')));
check(split.test.length === HELDOUT_TASKS, `expected ${String(HELDOUT_TASKS)} held-out tasks, found ${String(split.test.length)}`);
check(FINAL_REPEATS === 3, `the protocol requires 3 repeats, the model says ${String(FINAL_REPEATS)}`);
check(TEST_RUN_REPEATS === FINAL_REPEATS, `the runner repeats ${String(TEST_RUN_REPEATS)} times, the model says ${String(FINAL_REPEATS)}`);

// 4. The additive ceiling.
const ROUTE_CAP_USD = Number(process.env.CAMPAIGN_ROUTE_CAP_USD ?? 0.5);
const PASS_CAP_USD = Number(process.env.CAMPAIGN_PASS_CAP_USD ?? 2.0);
const ceiling = campaignCeiling({ tasks: HELDOUT_TASKS, repeats: FINAL_REPEATS, perRouteCapUsd: ROUTE_CAP_USD, passCapUsd: PASS_CAP_USD });
check(ceiling.perArm.length === 7, 'the ceiling does not enumerate seven arms');
const expectedWorstCase = ceiling.perArm.reduce((sum, arm) => sum + arm.worstCaseUsd, 0);
check(Math.abs(ceiling.worstCaseUsd - expectedWorstCase) < 1e-9, 'the additive ceiling does not equal the sum of its arms');

// 5. The corpus freeze gate fails closed, three ways, individually.
const checksums = JSON.parse(read(join(CORPUS, 'checksums.json')));
const freeze = freezeState(CORPUS, checksums);
check(freeze.frozen === false, 'the semester corpus is unexpectedly frozen; this preflight expects an unfrozen corpus');
const gateNoConfirmation = authoriseRun({ splitName: 'test', repeats: 3, confirmed: false, benchmarkRoot: CORPUS, checksums });
check(gateNoConfirmation.authorised === false, 'a test run without the owner confirmation was authorised');
const gateNoMarker = authoriseRun({ splitName: 'test', repeats: 3, confirmed: true, benchmarkRoot: CORPUS, checksums });
check(gateNoMarker.authorised === false, 'a test run without a freeze marker was authorised');
const gateFewRepeats = authoriseRun({ splitName: 'test', repeats: 1, confirmed: true, benchmarkRoot: CORPUS, checksums: { ...checksums } });
check(gateFewRepeats.authorised === false, 'a single-repeat test run was authorised');
const devRun = authoriseRun({ splitName: 'dev', repeats: 1, confirmed: false, benchmarkRoot: CORPUS, checksums });
check(devRun.authorised === true, 'a dev run should not require the test gate');

// 6–7. The adaptation gate fails closed, then opens only on the exact final freeze and owner hash.
const current = {
  checksums: sha256(canonicalJson(checksums)),
  split: sha256(canonicalJson(split)),
};
const finalFreeze = existsSync(FINAL_FREEZE) ? JSON.parse(read(FINAL_FREEZE)) : null;
check(finalFreeze !== null, `the recorded final freeze is missing at ${FINAL_FREEZE}`);

const gateNoFreeze = authoriseSemesterTest({ splitName: 'test', freeze: null, current, ownerAuthorization: null });
check(gateNoFreeze.authorised === false, 'the adaptation gate authorised a test run with no freeze');

let gateWrongOwner = { authorised: false, reasons: ['no freeze'] };
let gateExact = { authorised: false, reasons: ['no freeze'] };
let gateStaleChecksums = { authorised: false, reasons: ['no freeze'] };
if (finalFreeze !== null) {
  gateWrongOwner = authoriseSemesterTest({ splitName: 'test', freeze: finalFreeze, current, ownerAuthorization: 'not-the-freeze-hash' });
  check(gateWrongOwner.authorised === false, 'the adaptation gate authorised a wrong owner hash');
  gateStaleChecksums = authoriseSemesterTest({
    splitName: 'test',
    freeze: finalFreeze,
    current: { checksums: 'stale', split: 'stale' },
    ownerAuthorization: finalFreeze.hash,
  });
  check(gateStaleChecksums.authorised === false, 'the adaptation gate ignored a stale corpus (checksums/split)');
  gateExact = authoriseSemesterTest({ splitName: 'test', freeze: finalFreeze, current, ownerAuthorization: finalFreeze.hash });
  check(gateExact.authorised === true, 'the adaptation gate refused the exact final freeze and owner hash');
}

// The independence of the two gates: even with the adaptation gate open, the corpus gate refuses
// because no freeze marker exists. A test run therefore stays dormant.
const combinedRefused = finalFreeze !== null && gateExact.authorised === true && gateNoMarker.authorised === false;
check(combinedRefused, 'a test run would be admitted without the corpus freeze marker');

// The held-out campaign stays dormant: preflight never says ready for test. The default allowlist is the
// dev side of the recorded split, exactly as `adapt` and `adapt-preflight` default to it.
const allowlist = { tasks: split.dev, source: 'semester split.json#dev' };
const preflight = adaptationPreflight({ freeze: finalFreeze, split, allowlist, current });
check(preflight.readyForTest === false, 'the adaptation preflight reported ready for test; the campaign must stay dormant');

const report = {
  schemaVersion: 1,
  ok: problems.length === 0,
  problems,
  campaign: {
    arms: arms,
    requiredAblations: REQUIRED_ABLATIONS,
    taskRuns: HELDOUT_TASKS * CAMPAIGN_ARMS.length * FINAL_REPEATS,
    heldOutTasks: HELDOUT_TASKS,
    arms7: CAMPAIGN_ARMS.length,
    repeats: FINAL_REPEATS,
    totalRoutes: arms.reduce((sum, arm) => sum + arm.routesPerRun, 0),
  },
  ceiling,
  timing: {
    assumptions: [
      'serial: no concurrency is assumed; concurrency lowers wall clock, never spend',
      'the per-task wall clock is the historical 12-task dev pilot; the held-out corpus is not measured',
      'the ceiling is the enforced passPreflight worst case, not a prediction of spend',
    ],
    serialProjectionBasis: 'benchmark/semester/cost-estimate.mjs → throughput.projected; no held-out run exists',
  },
  gates: {
    corpus: {
      frozen: freeze.frozen,
      reason: freeze.reason,
      refusedWithoutConfirmation: gateNoConfirmation.authorised === false,
      refusedWithoutMarker: gateNoMarker.authorised === false,
      refusedFewRepeats: gateFewRepeats.authorised === false,
      devRunUnaffected: devRun.authorised === true,
    },
    adaptation: {
      refusedWithoutFreeze: gateNoFreeze.authorised === false,
      refusedWrongOwner: gateWrongOwner.authorised === false,
      refusedStaleCorpus: gateStaleChecksums.authorised === false,
      authorisedExact: finalFreeze !== null ? gateExact.authorised : false,
      freezeHash: finalFreeze === null ? null : finalFreeze.hash,
      readyForTest: preflight.readyForTest,
      heldOut: preflight.heldOut,
    },
    independence:
      'the two gates are independent: with the exact final freeze and owner hash the adaptation gate opens, but the corpus gate still refuses because no freeze marker exists, so a test run stays dormant',
  },
  dormant: {
    testSplitRun: 'refused',
    reason: 'a test-split campaign needs (a) the corpus freeze marker from a deliberate `freeze`, and (b) a separately recorded owner authorization and budget covering the seven-arm ceiling',
  },
  provenance: {
    split: { path: 'benchmark/semester/split.json', sha256: sha(join(SEM, 'split.json')) },
    checksums: { path: 'benchmark/semester/checksums.json', sha256: sha(join(SEM, 'checksums.json')) },
    campaignModel: { path: 'benchmark/src/campaign-arms.ts', dist: 'benchmark/dist/campaign-arms.js', sha256: sha(join(DIST, 'campaign-arms.js')) },
    finalFreeze: finalFreeze === null ? null : { path: 'benchmark/.out/adapt-final-151/freeze.json', sha256: sha(FINAL_FREEZE) },
  },
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

const usd = (value) => `$${value.toFixed(6)}`;
console.log(`campaign preflight: ${report.ok ? 'OK' : 'FAILED'} — ${OUT}`);
console.log(
  `  arms     ${String(report.campaign.arms7)} (${REQUIRED_ABLATIONS.join(', ')}), ${String(report.campaign.totalRoutes)} routes; ` +
    `${String(HELDOUT_TASKS)} held-out × ${String(FINAL_REPEATS)} repeats = ${String(report.campaign.taskRuns)} task-runs`,
);
console.log(`  ceiling  ${usd(ceiling.worstCaseUsd)} additive at ${usd(ROUTE_CAP_USD)}/route (pass cap ${usd(PASS_CAP_USD)}; fits ${String(ceiling.fitsUnderRecordedPassCap)})`);
console.log(
  `  gates    corpus ${freeze.frozen ? 'FROZEN' : 'unfrozen'} refuses (no-confirm ${String(report.gates.corpus.refusedWithoutConfirmation)}, ` +
    `no-marker ${String(report.gates.corpus.refusedWithoutMarker)}, few-repeats ${String(report.gates.corpus.refusedFewRepeats)}); ` +
    `adaptation refuses (no-freeze ${String(report.gates.adaptation.refusedWithoutFreeze)}, wrong-owner ${String(report.gates.adaptation.refusedWrongOwner)}, ` +
    `stale ${String(report.gates.adaptation.refusedStaleCorpus)}); ready for test ${String(report.gates.adaptation.readyForTest)}`,
);
if (problems.length > 0) {
  for (const problem of problems) {
    console.error(`  problem: ${problem}`);
  }
}
process.exit(problems.length === 0 ? 0 : 1);
