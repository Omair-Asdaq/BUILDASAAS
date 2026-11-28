#!/usr/bin/env node
/**
 * Re-derives the completion evidence from disk and writes a machine-readable summary. It is a gate,
 * not a report: any mismatch exits 1.
 *
 * It checks the four py39–py42 fixtures' provenance and pristine/reference runs, the 151-task /
 * 141-entry / 52-dev / 99-test shape, group and pair cohesion, the recorded test-split checksum, the
 * fresh 40/40 and 151/151 discrimination logs, lint/check/protocol logs, and the real live capstone
 * (routes, accepted independent build and repair reviews, three distinct image digests, a durable
 * approval — pending for the presentation or a completed human-approved resume with the redeploy and
 * lesson — and a positive spend). It reads the log files it names; it does not re-run Docker.
 *
 * Usage: node benchmark/semester/completion-evidence.mjs
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const SEM = join(ROOT, 'benchmark', 'semester');
const TASKS = join(SEM, 'tasks');
const EVID = join(ROOT, 'docs', 'evidence', 'semester-2026-11-25');
const TEST_SPLIT = '4b65121a138b01bfd92043003b27483eff85d3e8611b1e4040266f1b511a5f68';

const problems = [];
function check(condition, message) {
  if (!condition) {
    problems.push(message);
  }
}
const read = (path) => readFileSync(path, 'utf8');
const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

const split = JSON.parse(read(join(SEM, 'split.json')));
const checksums = JSON.parse(read(join(SEM, 'checksums.json')));
const dev = new Set(split.dev);
const tasks = [];
const groups = new Map();
const pairs = new Map();
for (const set of readdirSync(TASKS)) {
  const setDir = join(TASKS, set);
  if (!statSync(setDir).isDirectory()) continue;
  for (const id of readdirSync(setDir)) {
    const dir = join(setDir, id);
    if (!statSync(dir).isDirectory()) continue;
    const manifest = JSON.parse(read(join(dir, 'manifest.json')));
    const group = typeof manifest.group === 'string' ? manifest.group : `set:${set}`;
    const pair = manifest.pairId ?? manifest.pair ?? null;
    tasks.push({ id, set, group, pair, manifest });
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(id);
    if (pair !== null) {
      if (!pairs.has(pair)) pairs.set(pair, []);
      pairs.get(pair).push(id);
    }
  }
}
const groupsSplit = [...groups.values()].filter(
  (ids) => ids.some((id) => dev.has(id)) && ids.some((id) => !dev.has(id)),
).length;
const pairsSplit = [...pairs.values()].filter(
  (ids) => ids.some((id) => dev.has(id)) && ids.some((id) => !dev.has(id)),
).length;
const entries = tasks.length - pairs.size;

check(tasks.length === 151, `expected 151 tasks, found ${String(tasks.length)}`);
check(split.dev.length === 52, `expected 52 dev tasks, found ${String(split.dev.length)}`);
check(split.test.length === 99, `expected 99 test tasks, found ${String(split.test.length)}`);
check(entries === 141, `expected 141 entries, found ${String(entries)}`);
check(groupsSplit === 0, `${String(groupsSplit)} group(s) split across dev/test`);
check(pairsSplit === 0, `${String(pairsSplit)} repeated-pattern pair(s) split across dev/test`);
check(Object.keys(checksums.testTasks).length === 99, 'checksums.testTasks does not cover 99 tasks');
check(checksums.testSplit === TEST_SPLIT, `unexpected test-split checksum ${String(checksums.testSplit)}`);

const fixtureSpecs = [
  {
    id: 'py39-pytest-14161-monkeypatch-undo-stale-entry',
    issue: 14161,
    broken: 'fd90f701b3356998fc0562a1fae3c52afcf8e0dc',
    fixed: '47ed628df2b39ff114c069e70a5cc4ccbdc89b97',
    log: 'fixture-py39.log',
  },
  {
    id: 'py40-pytest-14036-exceptiongroup-tracebackhide',
    issue: 14036,
    broken: 'd7f61905d625e8e621d8c0157d0a4f23f0b78290',
    fixed: '75e6815c55ac66dacf033ababa40c2a91b82e99c',
    log: 'fixture-py40.log',
  },
  {
    id: 'py41-pytest-14214-raises-match-verbose-diff',
    issue: 14214,
    broken: '28d9c65a61e7bdfef7bf726625215f27a624b94b',
    fixed: '543b11f2534bb0edc85b86767ed239da9c5bd140',
    log: 'fixture-py41.log',
  },
  {
    id: 'py42-pytest-13784-capsys-tee-doubled-output',
    issue: 13784,
    broken: '58d454a6aedce3f57613e40556f474396123e0f2',
    fixed: '46ea2a3cfc50ae42310c278387be49d165d71581',
    log: 'fixture-py42.log',
  },
];
const fixtures = [];
for (const spec of fixtureSpecs) {
  const task = tasks.find((entry) => entry.id === spec.id);
  check(task !== undefined, `${spec.id} is not on disk`);
  if (task === undefined) continue;
  const provenance = task.manifest.provenance ?? {};
  check(provenance.repository === 'pytest-dev/pytest', `${spec.id}: wrong repository`);
  check(provenance.issueNumber === spec.issue, `${spec.id}: issue number mismatch`);
  check(provenance.brokenRevision === spec.broken, `${spec.id}: broken revision mismatch`);
  check(provenance.fixedRevision === spec.fixed, `${spec.id}: fixed revision mismatch`);
  check(typeof provenance.licenseSpdx === 'string' && provenance.licenseSpdx !== '', `${spec.id}: no SPDX licence`);
  check(
    /^https:\/\/github\.com\/pytest-dev\/pytest\/issues\//u.test(String(provenance.upstreamUrl)),
    `${spec.id}: upstream URL is not the issue URL`,
  );
  const logPath = join(EVID, spec.log);
  check(existsSync(logPath), `${spec.id}: missing ${spec.log}`);
  const log = existsSync(logPath) ? read(logPath) : '';
  check(/pristine: exit \d+ OK \(assertion failure\)/u.test(log), `${spec.id}: no pristine assertion failure`);
  check(/reference: exit 0 OK \(clean pass\)/u.test(log), `${spec.id}: reference did not pass`);
  check(!/NOT DISCRIMINATING/u.test(log), `${spec.id}: log says NOT DISCRIMINATING`);
  fixtures.push({
    taskId: spec.id,
    issue: provenance.issueNumber,
    repository: provenance.repository,
    brokenRevision: provenance.brokenRevision,
    fixedRevision: provenance.fixedRevision,
    licence: provenance.licenseSpdx,
    log: spec.log,
    logSha256: existsSync(logPath) ? sha(logPath) : null,
    pristineAssertionFailure: /pristine: exit \d+ OK \(assertion failure\)/u.test(log),
    referenceCleanPass: /reference: exit 0 OK \(clean pass\)/u.test(log),
  });
}

function parseGate(logName, expected) {
  const path = join(EVID, logName);
  check(existsSync(path), `missing ${logName}`);
  const text = existsSync(path) ? read(path) : '';
  const summary = /(\d+) suite\(s\): (\d+) discriminating, (\d+) non-discriminating, (\d+) unmeasurable/u.exec(text);
  const references = /(\d+) of them ship a reference implementation, and (\d+) of those fail it/u.exec(text);
  check(summary !== null, `${logName}: no suite summary`);
  check(references !== null, `${logName}: no reference summary`);
  check(/EXIT=0/u.test(text), `${logName}: EXIT is not 0`);
  if (summary !== null) {
    check(Number(summary[1]) === expected.total, `${logName}: expected ${String(expected.total)} suites`);
    check(Number(summary[2]) === expected.total, `${logName}: expected ${String(expected.total)} discriminating`);
    check(Number(summary[3]) === 0, `${logName}: a suite is non-discriminating`);
    check(Number(summary[4]) === 0, `${logName}: a suite is unmeasurable`);
  }
  if (references !== null) {
    check(Number(references[1]) === expected.total, `${logName}: not every suite ships a reference`);
    check(Number(references[2]) === 0, `${logName}: a reference failed`);
  }
  return {
    log: logName,
    logSha256: existsSync(path) ? sha(path) : null,
    suites: summary === null ? null : Number(summary[1]),
    discriminating: summary === null ? null : Number(summary[2]),
    nonDiscriminating: summary === null ? null : Number(summary[3]),
    unmeasurable: summary === null ? null : Number(summary[4]),
    referencesFailing: references === null ? null : Number(references[2]),
    exitZero: /EXIT=0/u.test(text),
  };
}

const pythonGate = parseGate('python-set-40-fresh.log', { total: 40 });
const fullGate = parseGate('discriminate-151-fresh.log', { total: 151 });

const lintPath = join(EVID, 'lint-151-fresh.log');
const lint = existsSync(lintPath) ? read(lintPath) : '';
check(/151 task\(s\), 0 problem\(s\)/u.test(lint), 'lint does not report 151 tasks and 0 problems');
check(/EXIT=0/u.test(lint), 'lint EXIT is not 0');

const checkPath = join(EVID, 'check-151-fresh.log');
const checked = existsSync(checkPath) ? read(checkPath) : '';
check(/split: OK — dev 52, test 99/u.test(checked), 'check does not confirm the 52/99 split');
check(checked.includes(TEST_SPLIT), 'check does not confirm the test-split checksum');
check(/EXIT=0/u.test(checked), 'check EXIT is not 0');

const protocolPath = join(EVID, 'protocol-historical.log');
const protocol = existsSync(protocolPath) ? read(protocolPath) : '';
check(/Test Files/u.test(protocol) && /9 passed/u.test(protocol), 'the historical-hash protocol test did not report 9 passed');

const liveRoot = join(EVID, 'capstone-live-real-3', 'runs');
const liveRuns = existsSync(liveRoot)
  ? readdirSync(liveRoot).filter((name) => statSync(join(liveRoot, name)).isDirectory())
  : [];
check(liveRuns.length === 1, `expected one live run, found ${String(liveRuns.length)}`);
const liveStatePath = liveRuns.length === 1 ? join(liveRoot, liveRuns[0], 'state.json') : null;
const live = liveStatePath !== null && existsSync(liveStatePath) ? JSON.parse(read(liveStatePath)) : null;
check(live !== null, 'no live capstone state');
let liveSummary = null;
if (live !== null) {
  const built = ['desired', 'broken', 'repaired'].map((name) => live.images?.[name]);
  const digests = built.map((image) => image?.digest);
  const reviews = Array.isArray(live.reviews) ? live.reviews : [];
  const buildReview = reviews.find((review) => review.kind === 'build');
  const repairReview = reviews.find((review) => review.kind === 'repair');
  check(live.mode === 'live', 'live state is not mode "live"');
  // The presentation state is the initial `latest.json`: awaiting-approval with `decidedBy: 'pending'`.
  // The real run may instead be the owner-approved resume: completed, approved by a human, redeployed,
  // healthy afterwards and carrying the persisted lesson. Both are honest; a completion without that
  // human approval and follow-through is not.
  const pendingApproval = live.phase === 'awaiting-approval' && live.approval?.decidedBy === 'pending';
  const resumed =
    live.phase === 'completed' &&
    live.approval?.outcome === 'approved' &&
    live.approval?.decidedBy === 'human' &&
    live.redeployed === true &&
    live.healthyAfterRedeploy === true &&
    live.lessonRetrieved === true;
  check(
    pendingApproval || resumed,
    `live phase is ${String(live.phase)} and its approval is ${String(live.approval?.decidedBy ?? 'absent')}; ` +
      'it is neither the pending presentation state nor a completed human-approved resume with redeploy and lesson',
  );
  check(live.failureObserved === true, 'the live run did not observe the benign failure');
  check(built.every((image) => image !== null && image !== undefined), 'a live image was not built');
  check(new Set(digests).size === 3, 'the three live images do not have distinct digests');
  check(
    digests.every((digest) => typeof digest === 'string' && /^[0-9a-f]{64}$/u.test(digest)),
    'a live image digest is not a sha256 hex digest',
  );
  check(buildReview?.accepted === true && buildReview?.independent === true, 'the model build was not independently accepted');
  check(repairReview?.accepted === true && repairReview?.independent === true, 'the model repair was not independently accepted');
  check(
    typeof buildReview?.family === 'string' && buildReview.family !== live.routes?.coder?.family,
    'the build reviewer family equals the coder family',
  );
  check(
    live.routes?.coder?.model === 'deepseek/deepseek-v4.1-flash' &&
      live.routes?.reviewer?.model === 'z-ai/glm-5.3-flash',
    'the live routes are not the recorded Command Code routes',
  );
  check(typeof live.costUsd === 'number' && live.costUsd > 0, 'the live run recorded no spend');
  liveSummary = {
    runId: live.runId,
    mode: live.mode,
    phase: live.phase,
    routes: live.routes,
    failureObserved: live.failureObserved,
    images: { desired: digests[0], broken: digests[1], repaired: digests[2] },
    reviews: { build: buildReview, repair: repairReview },
    approval: live.approval,
    costUsd: live.costUsd,
    state: `docs/evidence/semester-2026-11-25/capstone-live-real-3/runs/${liveRuns[0]}/state.json`,
  };
}

const liveLogPath = join(EVID, 'capstone-live-real-3.log');
const liveLog = existsSync(liveLogPath) ? read(liveLogPath) : '';
for (const needle of [
  '[model-assisted] model build',
  'independent build review',
  '[model-assisted] model repair',
  'independent repair review',
  'raise durable approval',
  'phase: awaiting-approval',
  'EXIT=0',
]) {
  check(liveLog.includes(needle), `live log is missing "${needle}"`);
}
check(/independent build review\s+-> accepted/u.test(liveLog), 'the live log does not show an accepted build review');
check(/independent repair review\s+-> accepted/u.test(liveLog), 'the live log does not show an accepted repair review');

const reviewGateRoot = join(EVID, 'capstone-live-real', 'runs');
const reviewGateRuns = existsSync(reviewGateRoot)
  ? readdirSync(reviewGateRoot).filter((name) => statSync(join(reviewGateRoot, name)).isDirectory())
  : [];
const reviewGate =
  reviewGateRuns.length === 1
    ? JSON.parse(read(join(reviewGateRoot, reviewGateRuns[0], 'state.json')))
    : null;
check(reviewGate !== null && reviewGate.phase === 'blocked', 'the preserved first live attempt is not blocked');
check(
  reviewGate !== null &&
    JSON.stringify(reviewGate.reviews).includes('0.0.0.0'),
  'the first live attempt does not preserve the reviewer finding',
);

const ledgerPath = join(ROOT, 'benchmark', '.out', 'live-pass.json');
const ledger = existsSync(ledgerPath) ? JSON.parse(read(ledgerPath)) : null;
check(ledger !== null && typeof ledger.spentUsd === 'number', 'the live pass ledger is missing');

const logNames = [
  ...fixtureSpecs.map((spec) => spec.log),
  'python-set-40-fresh.log',
  'discriminate-151-fresh.log',
  'lint-151-fresh.log',
  'check-151-fresh.log',
  'protocol-historical.log',
  'capstone-live-real-3.log',
  'capstone-live-real.log',
];
const logs = Object.fromEntries(
  logNames.map((name) => {
    const path = join(EVID, name);
    return [name, existsSync(path) ? { bytes: readFileSync(path).length, sha256: sha(path) } : null];
  }),
);

const report = {
  schemaVersion: 1,
  ok: problems.length === 0,
  problems,
  corpus: {
    tasks: tasks.length,
    entries,
    dev: split.dev.length,
    test: split.test.length,
    devFraction: Number((split.dev.length / tasks.length).toFixed(4)),
    groups: groups.size,
    groupsSplit,
    pairs: pairs.size,
    pairsSplit,
    testSplitChecksum: checksums.testSplit,
    checksumManifestHash:
      '7baeae0759ef7af5c6008642ce031b418d936be743583a6fab969881cd1ad67c',
  },
  fixtures,
  gates: { python: pythonGate, full: fullGate },
  live: liveSummary,
  liveReviewGate: reviewGate === null ? null : { phase: reviewGate.phase, reviews: reviewGate.reviews },
  ledger,
  logs,
};

const out = join(EVID, 'COMPLETION-EVIDENCE.json');
writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(`completion evidence: ${report.ok ? 'OK' : 'FAILED'} — ${out}`);
console.log(
  `  corpus ${String(tasks.length)} tasks / ${String(entries)} entries / ${String(split.dev.length)} dev / ${String(split.test.length)} test`,
);
console.log(`  fixtures ${String(fixtures.length)}/4 proven; python ${String(pythonGate.discriminating)}/40; full ${String(fullGate.discriminating)}/151`);
console.log(`  live ${live === null ? 'missing' : `${String(live.phase)} ${String(live.costUsd)} USD`}`);
for (const problem of problems) {
  console.error(`  problem: ${problem}`);
}
process.exit(problems.length === 0 ? 0 : 1);
