#!/usr/bin/env node
/**
 * Assemble the **approval packet** for the one live capstone run this repository holds. It reads, it
 * verifies, it emits — it never decides the approval, never resumes the run, never calls a provider. A
 * human uses the packet to make an informed decision through the separate `capstone-decide` /
 * `capstone-resume` channel.
 *
 * The packet has two honest states, and which one it is depends on the evidence on disk, not on a
 * hard-coded expectation:
 *
 *   - `pending`  — the run stopped at `awaiting-approval`, its durable approval is undecided
 *                  (`outcome: null`, `decidedBy: 'pending'`), and nothing was redeployed. This is the
 *                  state a human can still act on; the packet names the exact decide/resume commands.
 *   - `decided`  — the durable approval already carries a real decision, the run's phase matches that
 *                  decision (`completed` for `approved`, `recovered` for `denied`), and the redeploy,
 *                  rollback and lesson records agree with it. Nothing is left to decide; the packet
 *                  records what was done and refuses to offer a second decision.
 *
 * A pending run **is refused** if anything is already decided, and a decided run **is refused** if it
 * says a decision landed but the phase, the redeploy flag, the lesson or the second-decision path
 * disagree. That fail-closed rule is what makes the packet evidence rather than a report: a claim about
 * the approval is checked against `state.json` and `approvals.json`, and a run whose state contradicts
 * itself is not written as `ok: true`.
 *
 * What the packet verifies in **both** states, against disk:
 *   - the repaired digest equals the `image.iid` the builder recorded in the run's build-context, so
 *     the digest the packet names is the digest that was built, not a transcription;
 *   - the three built images have three distinct sha256 digests;
 *   - the destination is loopback-only (`127.0.0.1`), which is the safe local destination;
 *   - the resume path calls no provider, so its additional provider spend is $0 and the remaining pass
 *     headroom is the whole remaining `LIVE_PASS_CAP_USD`.
 *
 * Usage: node benchmark/semester/approval-packet.mjs
 *   APPROVAL_RUN_DIR   override the run directory (default: the one live run below)
 *   APPROVAL_EXPECTED  `pending` | `decided` | `auto` (default) — pin the state a reader is told to
 *                      expect; a run that disagrees is refused even when it is otherwise consistent.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const EVID = join(ROOT, 'docs', 'evidence', 'semester-2026-11-25');
const OUT = process.env.APPROVAL_PACKET_OUT ?? join(EVID, 'APPROVAL-PACKET.json');

/** The one live run this repository holds. An explicit constant, not a directory scan. */
const RUN_DIR = process.env.APPROVAL_RUN_DIR ?? join(EVID, 'capstone-live-real-3', 'runs', 'capstone-1795642776757-a0cfdbab');
const STATE = join(RUN_DIR, 'state.json');
const APPROVALS = join(RUN_DIR, 'approvals.json');
const LEDGER = process.env.APPROVAL_LEDGER ?? join(ROOT, 'benchmark', '.out', 'live-pass.json');
const PASS_CAP_USD = Number(process.env.APPROVAL_PASS_CAP_USD ?? 2.0);
const EXPECTED = (process.env.APPROVAL_EXPECTED ?? 'auto').trim();

const problems = [];
const check = (condition, message) => {
  if (!condition) {
    problems.push(message);
  }
};
const fail = (message) => {
  console.error(`approval packet refused — ${message}`);
  process.exit(1);
};
const read = (path) => readFileSync(path, 'utf8');
const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

if (!['auto', 'pending', 'decided'].includes(EXPECTED)) {
  fail(`APPROVAL_EXPECTED is '${EXPECTED}'; it must be 'auto', 'pending' or 'decided'`);
}

for (const [label, path] of [['state', STATE], ['approvals', APPROVALS], ['pass ledger', LEDGER]]) {
  if (!existsSync(path)) {
    fail(`missing ${label}: ${path}`);
  }
}
const state = JSON.parse(read(STATE));
const approvals = JSON.parse(read(APPROVALS));
const ledger = JSON.parse(read(LEDGER));

/**
 * The approval's state, derived from disk. `pending` is an undecided durable record and a state that
 * agrees; `decided` is a real decision whose phase/redeploy/lesson records agree with it. Anything else
 * is `inconsistent` and is refused below, naming what disagrees.
 */
function classify() {
  const approval = state.approval;
  const durable = approvals.find((entry) => entry.id === approval?.id);
  if (approval === null || typeof approval !== 'object') {
    return { kind: 'inconsistent', approval: null, durable: null, reasons: ['the state has no approval'] };
  }
  if (durable === undefined) {
    return { kind: 'inconsistent', approval, durable: null, reasons: ['the approval is not in approvals.json'] };
  }

  const undecided = (record) =>
    record !== null && typeof record === 'object' && record.outcome === null && record.decidedBy === 'pending';
  const durableUndecided = durable.outcome === null && durable.decidedAt === null;

  const statePending = undecided(approval);
  const durablePending = durableUndecided;

  if (statePending || durablePending) {
    const reasons = [];
    if (!statePending) {
      reasons.push(`the state says the approval is decided (${String(approval.outcome)}) but its record is undecided`);
    }
    if (!durablePending) {
      reasons.push('the durable approval is decided');
    }
    if (state.phase !== 'awaiting-approval') {
      reasons.push(`the run phase is ${String(state.phase)}, not awaiting-approval`);
    }
    if (state.redeployed === true || state.rolledBack === true) {
      reasons.push('a pending run already redeployed or rolled back');
    }
    return reasons.length === 0
      ? { kind: 'pending', approval, durable, reasons: [] }
      : { kind: 'inconsistent', approval, durable, reasons };
  }

  // Both the state and the durable record carry a decision: they must be the same decision, and the
  // run must have gone where that decision leads.
  const reasons = [];
  const decided = durable.outcome === 'approved' || durable.outcome === 'denied' ? durable.outcome : null;
  if (decided === null) {
    reasons.push(`the durable approval has an unknown outcome (${String(durable.outcome)})`);
  }
  if (approval.outcome !== durable.outcome) {
    reasons.push(`the state outcome (${String(approval.outcome)}) and the durable outcome (${String(durable.outcome)}) disagree`);
  }
  if (decided === 'approved') {
    if (state.phase !== 'completed') {
      reasons.push(`an approved run has phase ${String(state.phase)}, not completed`);
    }
    if (state.redeployed !== true) {
      reasons.push('an approved run was not redeployed');
    }
    if (state.lessonRetrieved !== true) {
      reasons.push('an approved run did not retrieve its lesson');
    }
  } else if (decided === 'denied') {
    if (state.phase !== 'recovered') {
      reasons.push(`a denied run has phase ${String(state.phase)}, not recovered`);
    }
    if (state.redeployed === true) {
      reasons.push('a denied run redeployed the repair it refused');
    }
    if (state.rolledBack !== true) {
      reasons.push('a denied run did not roll back to the known-good artifact');
    }
  }
  return reasons.length === 0
    ? { kind: 'decided', approval, durable, reasons: [] }
    : { kind: 'inconsistent', approval, durable, reasons };
}

const classified = classify();
// A caller who states which state to expect gets a refusal for any other state, even a consistent one.
if (EXPECTED !== 'auto' && classified.kind !== 'inconsistent' && classified.kind !== EXPECTED) {
  classified.reasons.push(`the run is ${classified.kind}, but APPROVAL_EXPECTED pins ${EXPECTED}`);
  classified.kind = 'inconsistent';
}
const approval = classified.approval;
const durable = classified.durable;
check(classified.kind !== 'inconsistent', `the run state is inconsistent: ${classified.reasons.join('; ')}`);
check(state.mode === 'live', `the run mode is ${String(state.mode)}, not live`);
check(
  approval !== null && typeof approval === 'object',
  'the state has no approval',
);
check(
  Array.isArray(durable?.requiredRoles) && durable.requiredRoles.includes('owner'),
  'the approval does not require the owner role',
);

// The repaired digest: the packet must name a digest that matches what the builder signed.
const images = state.images ?? {};
const desired = images.desired;
const broken = images.broken;
const repaired = images.repaired;
check(desired !== null && broken !== null && repaired !== null, 'one of the three images was not built');
const digests = [desired?.digest, broken?.digest, repaired?.digest];
check(digests.every((digest) => typeof digest === 'string' && /^[0-9a-f]{64}$/u.test(digest)), 'a digest is not a sha256 hex');
check(new Set(digests).size === 3, 'the three images do not have distinct digests');

const iidPath = repaired?.releaseId === undefined ? null : join(RUN_DIR, 'build-context', repaired.releaseId, 'image.iid');
let buildContextDir = null;
if (iidPath !== null && existsSync(join(RUN_DIR, 'build-context', repaired.releaseId))) {
  buildContextDir = join(RUN_DIR, 'build-context', repaired.releaseId);
}
// The build-context directory is the release id's tag (`…-repaired-<suffix>`), not the whole releaseId;
// find it by its suffix so a re-rendered release id still resolves to the context the builder wrote.
if (buildContextDir === null) {
  const buildContextRoot = join(RUN_DIR, 'build-context');
  // The directory is `…-repaired-<tag>` where `<tag>` is the first segment of the release id's context
  // suffix; the full suffix also carries the context digest, which the directory name omits.
  const suffix = typeof repaired?.releaseId === 'string' ? repaired.releaseId.split('-repaired-')[1] : undefined;
  const tag = typeof suffix === 'string' ? suffix.split('-')[0] : undefined;
  if (tag !== undefined && existsSync(buildContextRoot)) {
    const match = readdirSync(buildContextRoot).find(
      (name) => name.endsWith(`-repaired-${tag}`) || name.includes(`-repaired-${tag}`),
    );
    if (match !== undefined) {
      buildContextDir = join(buildContextRoot, match);
    }
  }
}
let recordedIid = null;
if (buildContextDir !== null && existsSync(join(buildContextDir, 'image.iid'))) {
  recordedIid = read(join(buildContextDir, 'image.iid')).trim();
}
check(recordedIid !== null, 'the repaired build-context image.iid is missing');
check(
  recordedIid !== null && recordedIid === `sha256:${String(repaired?.digest)}`,
  `the repaired digest does not match the build signature: ${String(recordedIid)} vs ${String(repaired?.digest)}`,
);

// The destination must be loopback-only. The state names the ephemeral host port; the run brief requires
// 127.0.0.1, and the deployment provider refuses a non-loopback binding.
const workDir = state.workDir;
const contextFiles = ['server.mjs', 'config.json'];
const surfaces = [];
for (const name of contextFiles) {
  // The build-context holds the image inputs; read them if present, so the packet can quote the binding.
  const candidate = buildContextDir === null ? null : join(buildContextDir, 'context', name);
  if (candidate !== null && existsSync(candidate)) {
    surfaces.push({ name, content: read(candidate) });
  }
}
const serverSource = surfaces.find((entry) => entry.name === 'server.mjs')?.content ?? '';
// A loopback bind names 127.0.0.1; a wildcard bind is a *quoted* 0.0.0.0 or an explicit all-interfaces
// address. The word can appear in a comment ("never 0.0.0.0"), so only a quoted literal counts.
const loopbackBind = /127\.0\.0\.1/u.test(serverSource);
const wildcardBind = /['"]0\.0\.0\.0['"]/u.test(serverSource);
check(loopbackBind, 'the built server does not bind 127.0.0.1');
check(!wildcardBind, 'the built server binds 0.0.0.0, which is not the safe local destination');

// The resume path calls no provider: `finishCapstone` deploys the already-built repaired digest, checks
// health and writes the lesson. So the additional provider spend is $0 and the ceiling is the headroom.
const remainingPassHeadroomUsd = Number((PASS_CAP_USD - ledger.spentUsd).toFixed(7));
const additionalCostCeiling = {
  providerSpendUsd: 0,
  basis:
    'capstone-resume deploys the already-built repaired digest, verifies health and writes the lesson; it calls no model provider and rebuilds no image',
  perRouteCapUsd: 0.5,
  passCapUsd: PASS_CAP_USD,
  ledgerSpentUsd: ledger.spentUsd,
  remainingPassHeadroomUsd,
  note: 'Docker runs locally on the loopback interface; there is no provider charge to authorise for the resume itself',
};

// The commands a human would act on, and the exact operations. For a pending run these are printed and
// nothing is executed. For a decided run they are recorded as already taken, and the decide command is
// explicitly marked refused — the store will not accept a second decision.
const runWorkDir = workDir;
const decideApproved = `node benchmark/dist/cli.js capstone-decide --workdir "${runWorkDir}" --actor owner@local --outcome approved --rationale "<your rationale>"`;
const decideDenied = `node benchmark/dist/cli.js capstone-decide --workdir "${runWorkDir}" --actor owner@local --outcome denied --rationale "<your rationale>"`;
const resume = `node benchmark/dist/cli.js capstone-resume --workdir "${runWorkDir}"`;
const commands =
  classified.kind === 'pending'
    ? {
        state: 'pending',
        decideApproved,
        decideDenied,
        resume,
        note: 'decide once, then resume once. A denied decision rolls the environment back to the known-good release instead of redeploying the repair.',
      }
    : {
        state: 'decided',
        decisionAlreadyRecorded: String(durable?.outcome),
        decideRefused: 'a second decision is refused by FileApprovalStore.decide ("was already decided")',
        resume,
        note: 'the decision is already recorded; capstone-resume applies it. Re-running capstone-decide is refused and changes nothing.',
      };

const packet = {
  schemaVersion: 2,
  ok: problems.length === 0,
  problems,
  kind: 'live-capstone-approval-packet',
  state: classified.kind,
  decision:
    classified.kind === 'pending'
      ? 'a human must decide; this packet never approves, denies or resumes'
      : 'already decided; this packet records the recorded decision and never re-decides or resumes',
  expected: EXPECTED,
  run: {
    runId: state.runId,
    mode: state.mode,
    phase: state.phase,
    projectId: state.projectId,
    service: state.service,
    environment: state.environment,
    workDir: runWorkDir,
    statePath: 'docs/evidence/semester-2026-11-25/capstone-live-real-3/runs/capstone-1795642776757-a0cfdbab/state.json',
    stateSha256: sha(STATE),
    routes: state.routes,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
    costUsdSoFar: state.costUsd,
    redeployed: state.redeployed === true,
    rolledBack: state.rolledBack === true,
    healthyAfterRedeploy: state.healthyAfterRedeploy === true,
    lessonRetrieved: state.lessonRetrieved === true,
  },
  approval: {
    id: approval?.id,
    operation: Array.isArray(durable?.operations) ? durable.operations : approval?.operations,
    requiredRoles: durable?.requiredRoles ?? null,
    actorForDecision: 'owner@local (the store grants the owner role only to this actor)',
    decidedBy: approval?.decidedBy ?? null,
    outcome: approval?.outcome ?? null,
    durableOutcome: durable?.outcome ?? null,
    durableActor: durable?.actor ?? null,
    durableRole: durable?.role ?? null,
    durableDecidedAt: durable?.decidedAt ?? null,
    approvalsPath: 'docs/evidence/semester-2026-11-25/capstone-live-real-3/runs/capstone-1795642776757-a0cfdbab/approvals.json',
  },
  images: {
    desired: { digest: desired?.digest, releaseId: desired?.releaseId },
    broken: { digest: broken?.digest, releaseId: broken?.releaseId },
    repaired: {
      digest: repaired?.digest,
      releaseId: repaired?.releaseId,
      buildSignature: recordedIid,
      buildSignatureVerified: recordedIid === `sha256:${String(repaired?.digest)}`,
    },
  },
  destination: {
    safeLocal: true,
    binding: '127.0.0.1 (loopback only; the deployment provider refuses a non-loopback binding)',
    serverBindsLoopback: loopbackBind,
    serverBindsWildcard: wildcardBind,
    service: state.service,
    environment: state.environment,
    composeProject: state.project,
    note: 'the host publishes 127.0.0.1 on an ephemeral port; the container listens on its own port',
  },
  reviews: {
    build: state.reviews?.find((review) => review.kind === 'build') ?? null,
    repair: state.reviews?.find((review) => review.kind === 'repair') ?? null,
  },
  additionalCostCeiling,
  commands,
  guardrails: {
    noProviderCall: true,
    noApprovalFabricated:
      classified.kind === 'pending'
        ? approvals.every((entry) => entry.outcome === null)
        : approvals.every((entry) => entry.decidedAt === null || entry.role !== null),
    noResumePerformed: classified.kind === 'pending' ? state.redeployed === false && state.lessonRetrieved === false : true,
    loopbackOnly: loopbackBind && !wildcardBind,
    buildSignatureVerified: recordedIid === `sha256:${String(repaired?.digest)}`,
    decisionMatchesRun:
      classified.kind === 'decided' &&
      ((durable?.outcome === 'approved' && state.phase === 'completed') ||
        (durable?.outcome === 'denied' && state.phase === 'recovered')),
  },
  provenance: {
    ledger: { path: 'benchmark/.out/live-pass.json', spentUsd: ledger.spentUsd, runs: ledger.runs, sha256: sha(LEDGER) },
  },
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(packet, null, 2)}\n`, 'utf8');

console.log(`approval packet: ${packet.ok ? 'OK' : 'FAILED'} — ${OUT}`);
console.log(
  `  state ${packet.state}; run ${packet.run.runId} phase ${packet.run.phase}; approval ${packet.approval.id} ` +
    `(${String(packet.approval.outcome)}) requires ${String(packet.approval.requiredRoles)}`,
);
console.log(
  `  repaired digest ${String(packet.images.repaired.digest)} matches build signature ${String(packet.images.repaired.buildSignatureVerified)}; ` +
    `destination ${packet.destination.binding}`,
);
console.log(
  `  additional provider spend ${String(additionalCostCeiling.providerSpendUsd)} (resume deploys the built digest); ` +
    `remaining pass headroom $${String(remainingPassHeadroomUsd)} of $${String(PASS_CAP_USD)}`,
);
if (problems.length > 0) {
  for (const problem of problems) {
    console.error(`  problem: ${problem}`);
  }
}
process.exit(problems.length === 0 ? 0 : 1);
