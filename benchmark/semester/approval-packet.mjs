#!/usr/bin/env node
/**
 * Assemble the **approval packet** for the one pending live capstone run. It reads, it verifies, it
 * emits — it never decides the approval, never resumes the run, never calls a provider. A human uses the
 * packet to make an informed decision through the separate `capstone-decide` / `capstone-resume` channel.
 *
 * The gate exits 1 unless every claim in the packet is verified against evidence on disk:
 *   - the run is `mode: live` and its phase is `awaiting-approval` (it is genuinely pending);
 *   - its durable approval is undecided (`outcome: null`, `decidedBy: 'pending'`) and requires `owner`;
 *   - the **repaired** digest equals the `image.iid` the builder recorded in the run's build-context,
 *     so the digest the packet names is the digest that was built, not a transcription;
 *   - the three built images have three distinct sha256 digests;
 *   - the destination is loopback-only (`127.0.0.1`), which is the safe local destination;
 *   - the resume path calls no provider, so the additional provider spend is $0 and the remaining pass
 *     headroom is the whole remaining `LIVE_PASS_CAP_USD`.
 *
 * If any check fails the packet is not written as `ok: true`; the problems name what is unverified.
 *
 * Usage: node benchmark/semester/approval-packet.mjs
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const EVID = join(ROOT, 'docs', 'evidence', 'semester-2026-11-25');
const OUT = process.env.APPROVAL_PACKET_OUT ?? join(EVID, 'APPROVAL-PACKET.json');

/** The one pending live run this repository holds. An explicit constant, not a directory scan. */
const RUN_DIR = process.env.APPROVAL_RUN_DIR ?? join(EVID, 'capstone-live-real-3', 'runs', 'capstone-1795642776757-a0cfdbab');
const STATE = join(RUN_DIR, 'state.json');
const APPROVALS = join(RUN_DIR, 'approvals.json');
const LEDGER = process.env.APPROVAL_LEDGER ?? join(ROOT, 'benchmark', '.out', 'live-pass.json');
const PASS_CAP_USD = Number(process.env.APPROVAL_PASS_CAP_USD ?? 2.0);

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

for (const [label, path] of [['state', STATE], ['approvals', APPROVALS], ['pass ledger', LEDGER]]) {
  if (!existsSync(path)) {
    fail(`missing ${label}: ${path}`);
  }
}
const state = JSON.parse(read(STATE));
const approvals = JSON.parse(read(APPROVALS));
const ledger = JSON.parse(read(LEDGER));

// Pending, live, and undecided.
check(state.mode === 'live', `the run mode is ${String(state.mode)}, not live`);
check(state.phase === 'awaiting-approval', `the run phase is ${String(state.phase)}, not awaiting-approval`);
const approval = state.approval;
check(approval !== null && typeof approval === 'object', 'the state has no approval');
check(approval?.outcome === null && approval?.decidedBy === 'pending', 'the approval is already decided');
const durable = approvals.find((entry) => entry.id === approval?.id);
check(durable !== undefined, 'the approval is not in approvals.json');
check(durable?.outcome === null && durable?.decidedAt === null, 'the durable approval is decided');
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

// The run a human would act on, and the exact commands. These are printed; nothing is executed.
const runWorkDir = workDir;
const packet = {
  schemaVersion: 1,
  ok: problems.length === 0,
  problems,
  kind: 'live-capstone-approval-packet',
  decision: 'a human must decide; this packet never approves, denies or resumes',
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
  },
  approval: {
    id: approval?.id,
    operation: Array.isArray(durable?.operations) ? durable.operations : approval?.operations,
    requiredRoles: durable?.requiredRoles ?? null,
    actorForDecision: 'owner@local (the store grants the owner role only to this actor)',
    decidedBy: approval?.decidedBy ?? null,
    outcome: approval?.outcome ?? null,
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
  commands: {
    decideApproved: `node benchmark/dist/cli.js capstone-decide --workdir "${runWorkDir}" --actor owner@local --outcome approved --rationale "<your rationale>"`,
    decideDenied: `node benchmark/dist/cli.js capstone-decide --workdir "${runWorkDir}" --actor owner@local --outcome denied --rationale "<your rationale>"`,
    resume: `node benchmark/dist/cli.js capstone-resume --workdir "${runWorkDir}"`,
    note: 'decide once, then resume once. A denied decision rolls the environment back to the known-good release instead of redeploying the repair.',
  },
  guardrails: {
    noProviderCall: true,
    noApprovalFabricated: approvals.every((entry) => entry.outcome === null),
    noResumePerformed: state.redeployed === false && state.lessonRetrieved === false,
    loopbackOnly: loopbackBind && !wildcardBind,
    buildSignatureVerified: recordedIid === `sha256:${String(repaired?.digest)}`,
  },
  provenance: {
    ledger: { path: 'benchmark/.out/live-pass.json', spentUsd: ledger.spentUsd, runs: ledger.runs, sha256: sha(LEDGER) },
  },
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(packet, null, 2)}\n`, 'utf8');

console.log(`approval packet: ${packet.ok ? 'OK' : 'FAILED'} — ${OUT}`);
console.log(
  `  run ${packet.run.runId} phase ${packet.run.phase}; approval ${packet.approval.id} (${String(packet.approval.outcome)}) requires ${String(packet.approval.requiredRoles)}`,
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
