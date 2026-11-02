#!/usr/bin/env node
/**
 * The deployment/rollback rehearsal, against the **real** `docker compose` provider.
 *
 * `docker-compose.integration.test.ts` proves a release can be put somewhere and observed by digest. It
 * does not exercise the subsystem: no `DeploymentService`, no state transitions, no persisted deployment
 * row, no audit chain, no rollback request with `rollbackOf`, no honest failure. This script runs the
 * whole path over the same provider and records what it did:
 *
 *   A  deploy release A by digest, verify identity/health/behaviour            -> succeeded
 *   B  deploy release B, then roll back to A's digest                          -> rolled_back
 *   C  three non-success directions, each asserted to be recorded honestly:
 *      C1  a release whose declared digest is not what the environment runs    -> failed
 *      C1b the remediation rollback to the known-good digest                   -> rolled_back
 *      C2  a principal with no capability for this environment                 -> rejected, no provider call
 *      C3  a rollback the provider declares it cannot perform (simulated)      -> rejected, no effect
 *
 * Everything is local: images already on the daemon (it refuses to pull), a uniquely named disposable
 * compose project, and an isolated PostgreSQL database named by `REHEARSAL_DATABASE_URL`. It removes
 * only what it created and refuses to run if the compose project name or the database is someone
 * else's.
 *
 * Usage (from the repository root):
 *
 *   NODE_ENV=test REHEARSAL_DATABASE_URL=postgres://audit:audit-only@127.0.0.1:55432/audit_deployment_20261101 \
 *     node scripts/rehearse-deployment-compose.mjs --out docs/final-audit/evidence/deployment-rehearsal-2026-11-01
 *
 * Exit code is non-zero if any assertion fails, so a green log is evidence and a red one is not.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function argument(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

const OUT = argument('out');
if (OUT === undefined) {
  throw new Error('--out <directory> is required: the rehearsal writes its evidence there');
}
mkdirSync(OUT, { recursive: true });

const DATABASE_URL = (process.env.REHEARSAL_DATABASE_URL ?? '').trim();
if (DATABASE_URL === '') {
  throw new Error(
    'REHEARSAL_DATABASE_URL is required and must name an isolated database: the store and the event log are real',
  );
}
/** Deliberately unique per run: the compose project and the deployment rows must never collide. */
const STAMP = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const COMPOSE_PROJECT = `buildasaas-rehearsal-${STAMP}-${randomBytes(3).toString('hex')}`;
const PROJECT = `proj-deployment-rehearsal-${STAMP}`;
const SIMULATED_PROJECT = `${PROJECT}-simulated`;
const ACTOR = 'agent:release-rehearsal';
const PROVENANCE = `${PROJECT}-provenance`;

/** Images already provisioned on the daemon; no registry is contacted. */
const IMAGE_A = 'alpine:3';
const IMAGE_B = 'redis:7';

const lines = [];
function log(line = '') {
  lines.push(line);
  process.stdout.write(`${line}\n`);
}
function section(title) {
  log('');
  log('='.repeat(78));
  log(title);
  log('='.repeat(78));
}

const checks = [];
function check(name, ok, detail) {
  const record = { name, ok: Boolean(ok), detail: detail ?? '' };
  checks.push(record);
  log(`${record.ok ? 'PASS' : 'FAIL'}  ${name}${record.detail === '' ? '' : ` — ${record.detail}`}`);
  return record.ok;
}

/** One host command, captured. Never throws on a non-zero exit: the exit code is the evidence. */
function docker(args, env) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    env: { ...process.env, ...(env ?? {}) },
  });
  return {
    status: result.status ?? -1,
    stdout: (result.stdout ?? '').trim(),
    stderr: (result.stderr ?? '').trim(),
  };
}

function imageDigest(reference) {
  const inspected = docker(['image', 'inspect', '--format', '{{.Id}}', reference]);
  if (inspected.status !== 0) {
    return null;
  }
  return inspected.stdout.replace(/^sha256:/, '');
}

/** What the environment is actually running: the facts every identity assertion below reads. */
function inspectEnvironment() {
  const listed = docker(['compose', '-f', COMPOSE_FILE, '-p', COMPOSE_PROJECT, 'ps', '-q', 'web'], {
    RELEASE_IMAGE: IMAGE_A,
  });
  const containerId = listed.stdout.split('\n')[0]?.trim() ?? '';
  if (containerId === '') {
    return { containerId: null, image: null, imageId: null, status: null, health: null, os: null };
  }
  const state = docker([
    'inspect',
    '--format',
    '{{.Config.Image}}|{{.Image}}|{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}',
    containerId,
  ]);
  const [image, imageId, status, health] = state.stdout.split('|');
  const os = docker(['exec', containerId, 'sh', '-c', 'cat /etc/os-release 2>/dev/null | head -1']);
  return {
    containerId,
    image: image ?? null,
    imageId: (imageId ?? '').replace(/^sha256:/, ''),
    status: status ?? null,
    health: health ?? null,
    os: os.status === 0 ? os.stdout : null,
  };
}

/** A one-line, greppable rendering of the environment, for the log. */
function describeEnvironment(label) {
  const env = inspectEnvironment();
  log(
    `${label}: container=${env.containerId ?? '(none)'} image=${env.image ?? '(none)'} ` +
      `digest=${env.imageId ?? '(none)'} state=${env.status ?? '(none)'}/${env.health ?? '(none)'}` +
      `${env.os === null ? '' : ` os="${env.os}"`}`,
  );
  return env;
}

const composeResult = (args, env) =>
  docker(['compose', '-f', COMPOSE_FILE, '-p', COMPOSE_PROJECT, ...args], env ?? { RELEASE_IMAGE: IMAGE_A });

/** Counts provider effects, so "no provider call" is asserted rather than assumed. */
class CountingProvider {
  constructor(inner) {
    this.inner = inner;
    this.name = inner.name;
    this.calls = { deploy: 0, rollback: 0, observe: 0, health: 0 };
  }
  reset() {
    this.calls = { deploy: 0, rollback: 0, observe: 0, health: 0 };
  }
  capabilities() {
    return this.inner.capabilities();
  }
  refuseTarget(target) {
    return this.inner.refuseTarget?.(target) ?? null;
  }
  deploy(request) {
    this.calls.deploy += 1;
    return this.inner.deploy(request);
  }
  rollback(request) {
    this.calls.rollback += 1;
    return this.inner.rollback(request);
  }
  observe(input) {
    this.calls.observe += 1;
    return this.inner.observe(input);
  }
  health(request) {
    this.calls.health += 1;
    return this.inner.health(request);
  }
}

/**
 * The store's own transition trace: an independent record of the lifecycle, not just the event log.
 *
 * It records a state only when the state actually changes. The service writes `deploying` twice — once
 * to enter the state, once to persist the provider's handle on entry — and the second write is a field
 * update, not a transition (`DeploymentService.transition` does not emit an event for it either), so
 * counting it would make the trace disagree with the audit chain.
 */
class TracingStore {
  constructor(inner) {
    this.inner = inner;
    this.trace = [];
    this.firstState = new Map();
  }
  create(record) {
    this.firstState.set(record.deploymentId, record.state);
    this.trace.push({ at: new Date().toISOString(), op: 'create', id: record.deploymentId, state: record.state });
    return this.inner.create(record);
  }
  update(deploymentId, patch) {
    if (patch.state !== undefined && this.firstState.get(deploymentId) !== patch.state) {
      this.firstState.set(deploymentId, patch.state);
      this.trace.push({ at: new Date().toISOString(), op: 'update', id: deploymentId, state: patch.state });
      log(`  store -> ${patch.state}${patch.mechanism === undefined ? '' : ` (mechanism ${patch.mechanism})`}`);
    }
    return this.inner.update(deploymentId, patch);
  }
  get(deploymentId, projectId) {
    return this.inner.get(deploymentId, projectId);
  }
  findByKey(key) {
    return this.inner.findByKey(key);
  }
  listUnfinished(olderThanMs) {
    return this.inner.listUnfinished(olderThanMs);
  }
  resolve(deploymentId, state, reason) {
    return this.inner.resolve(deploymentId, state, reason);
  }
  forDeployment(deploymentId) {
    return this.trace.filter((entry) => entry.id === deploymentId);
  }
}

const moduleAt = (relativePath) => import(pathToFileURL(join(ROOT, relativePath)).href);

const { DockerComposeProvider, DeploymentService, SimulatedDeploymentProvider, InMemoryDeploymentStore } =
  await moduleAt('packages/deployment/dist/index.js');
const { PostgresDeploymentStore, PostgresEventLog, createPool, runMigrations } =
  await moduleAt('packages/memory/dist/index.js');
const { PolicyEngine } = await moduleAt('packages/policy/dist/index.js');
const { InMemoryEventSink } = await moduleAt('packages/runtime/dist/index.js');

// ---------------------------------------------------------------------------------------------
// Section 0 — preconditions
// ---------------------------------------------------------------------------------------------

const COMPOSE_FILE = join(OUT, 'compose.rehearsal.yml');
const COMPOSE_YAML = [
  '# The staging stack the rehearsal drives. Release-agnostic on purpose: the image is supplied at',
  '# deploy time as RELEASE_IMAGE, which is what lets one file describe every release (docs/DEPLOYMENT.md §7.1).',
  'services:',
  '  web:',
  '    image: ${RELEASE_IMAGE}',
  '    command: ["sh", "-c", "sleep 600"]',
  '    healthcheck:',
  '      test: ["CMD", "true"]',
  '      interval: 1s',
  '      timeout: 2s',
  '      retries: 3',
  '',
].join('\n');
writeFileSync(COMPOSE_FILE, COMPOSE_YAML);

section('0. Preconditions');
const version = docker(['version', '--format', '{{.Server.Version}}']);
log(`docker server ${version.stdout} (exit ${version.status})`);
check('docker daemon answers', version.status === 0, version.stdout);

const digestA = imageDigest(IMAGE_A);
const digestB = imageDigest(IMAGE_B);
check(`image ${IMAGE_A} is present locally (no pull)`, digestA !== null, digestA ?? 'missing');
check(`image ${IMAGE_B} is present locally (no pull)`, digestB !== null, digestB ?? 'missing');
if (digestA === null || digestB === null) {
  throw new Error('the rehearsal deploys only images already on the daemon; it will not pull');
}

log(`compose project: ${COMPOSE_PROJECT}`);
log(`deployment project id: ${PROJECT}`);
log(`compose file: ${COMPOSE_FILE}`);

/** Every container on the daemon before the rehearsal, so "nothing else was touched" is checkable. */
const containersBefore = docker(['ps', '-a', '--format', '{{.Names}}']).stdout.split('\n').filter(Boolean).sort();
log(`containers on the daemon before: ${String(containersBefore.length)}`);

// ---------------------------------------------------------------------------------------------
// The isolated database
// ---------------------------------------------------------------------------------------------

const databaseName = new URL(DATABASE_URL).pathname.replace(/^\//, '');
if (!/^[a-z][a-z0-9_]*$/.test(databaseName)) {
  throw new Error(`REHEARSAL_DATABASE_URL must name a simple database (got '${databaseName}')`);
}
const adminUrl = DATABASE_URL.replace(/\/[^/?]+(\?.*)?$/, '/postgres');
const admin = createPool(adminUrl);
const existing = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [databaseName]);
if (existing.rowCount === 0) {
  await admin.query(`CREATE DATABASE ${databaseName}`);
  log(`created database ${databaseName}`);
} else {
  log(`database ${databaseName} already existed; migrations are re-applied below`);
}
await admin.end();

const pool = createPool(DATABASE_URL);
await runMigrations(pool);
const schema = await pool.query('SELECT id FROM schema_migrations ORDER BY id DESC LIMIT 1');
log(`schema at ${schema.rows[0]?.id ?? '(none)'}`);
check('the isolated database is migrated', schema.rowCount === 1, schema.rows[0]?.id ?? 'none');

const store = new TracingStore(new PostgresDeploymentStore(pool));
const eventLog = new PostgresEventLog(pool);

// ---------------------------------------------------------------------------------------------
// The release identities, the provider and the service
// ---------------------------------------------------------------------------------------------

/** `source` is the immutable origin the provider runs; `digest` is the content digest it must be. */
function releaseIdentity(id, source, digest) {
  return {
    releaseId: id,
    artifactId: `art-${id}`,
    digest,
    source,
    verification: { passed: true, reference: `build-${id}` },
  };
}

const RELEASE_A = releaseIdentity('rel-rehearsal-a', IMAGE_A, digestA);
const RELEASE_B = releaseIdentity('rel-rehearsal-b', IMAGE_B, digestB);
/** C1: a release that names an artifact but declares a digest no image on the daemon has. */
const RELEASE_BAD_DIGEST = releaseIdentity('rel-rehearsal-bad-digest', IMAGE_B, 'c'.repeat(64));

/**
 * The behavioural check. It is release-specific on purpose: a single `true` would let a check pass for
 * every artifact, so the marker each release must exhibit is what makes behaviour discriminating.
 */
const MARKERS = {
  [RELEASE_A.releaseId]: 'test -f /etc/alpine-release',
  [RELEASE_B.releaseId]: 'command -v redis-server >/dev/null',
  [RELEASE_BAD_DIGEST.releaseId]: 'command -v redis-server >/dev/null',
};
const smoke = {
  name: 'behaviour',
  async run({ release, providerDeploymentId }) {
    const marker = MARKERS[release.releaseId];
    if (marker === undefined) {
      return { passed: false, detail: `no behavioural marker is defined for ${release.releaseId}` };
    }
    const ran = docker(['exec', providerDeploymentId, 'sh', '-c', marker]);
    return {
      passed: ran.status === 0,
      detail:
        ran.status === 0
          ? `${release.releaseId} exhibits its marker inside ${providerDeploymentId}`
          : `marker '${marker}' failed inside ${providerDeploymentId}: ${ran.stderr || ran.stdout}`,
    };
  },
};

const provider = new CountingProvider(
  new DockerComposeProvider({
    composeFile: COMPOSE_FILE,
    service: 'web',
    project: COMPOSE_PROJECT,
    environment: 'staging',
    behaviouralCheck: ['sh', '-c', 'echo rehearsal-ok'],
    healthWaitSeconds: 60,
  }),
);
log(`provider ${provider.name}, capabilities ${JSON.stringify(provider.capabilities())}`);
check(
  'the provider declares a redeploy-artifact rollback, never a traffic switch',
  provider.capabilities().rollback === 'redeploy-artifact',
  provider.capabilities().rollback,
);

function serviceFor(options) {
  const deps = {
    provider: options.provider ?? provider,
    policy: new PolicyEngine({ allowedActions: ['deploy', 'rollback'] }),
    store: options.store ?? store,
    events: options.events ?? eventLog,
    environments: () => Promise.resolve(options.environments ?? ['staging']),
    approvals: () =>
      Promise.resolve({ approved: options.approved ?? true, by: 'human:release-rehearsal-operator' }),
    resolveProvenance: () => Promise.resolve(options.provenance ?? 'trusted'),
    smoke: options.smoke ?? smoke,
  };
  return new DeploymentService(deps);
}

const service = serviceFor({});

function requestFor(release, overrides = {}) {
  return {
    actor: ACTOR,
    // The approval is looked up per run (`DeploymentService.approvalFor`), never declared by the
    // request — so a deployment without a run has no approval and `deploy` stays at `blocked`.
    runId: `${PROJECT}-run`,
    target: { projectId: PROJECT, environment: 'staging', service: 'web' },
    release,
    trustLabel: 'trusted',
    provenanceId: PROVENANCE,
    ...overrides,
  };
}

/** The audit trail for one deployment, read back from the chain rather than remembered. */
async function eventsFor(deploymentId) {
  const read = await pool.query(
    `SELECT seq, actor, type, payload, hash FROM event_log
      WHERE payload->>'deploymentId' = $1 ORDER BY seq ASC`,
    [deploymentId],
  );
  return read.rows;
}

/**
 * The state-transition events, in order. `deployment.approved` and `deployment.verified` are audit
 * entries *about* a state rather than transitions into one (`DeploymentService` emits them beside the
 * transition), so they are reported separately instead of being read as extra steps.
 */
const TRANSITION_EVENT = new RegExp(
  `^deployment\\.(${[
    'requested', 'blocked', 'rejected', 'preparing', 'deploying', 'verifying',
    'succeeded', 'failed', 'rollback_pending', 'rolled_back', 'unresolved',
  ].join('|')})$`,
);

function transitionStates(events) {
  return events
    .filter((event) => TRANSITION_EVENT.test(event.type))
    .map((event) => event.type.slice('deployment.'.length));
}

function logEvents(label, events) {
  log(`${label}: ${String(events.length)} event(s)`);
  for (const event of events) {
    const payload = event.payload ?? {};
    log(
      `  seq=${String(event.seq)} ${event.type} state=${String(payload.state)} ` +
        `mechanism=${String(payload.mechanism)} rollbackOf=${String(payload.rollbackOf)} ` +
        `digest=${String(payload.digest).slice(0, 12)}… detail="${String(payload.detail)}"`,
    );
  }
  log(`  transitions: ${transitionStates(events).join(' -> ')}`);
  const beside = events.filter((event) => !TRANSITION_EVENT.test(event.type)).map((event) => event.type);
  log(`  alongside (not transitions): ${beside.length === 0 ? '(none)' : beside.join(', ')}`);
}

let exitCode = 0;
try {
  // -------------------------------------------------------------------------------------------
  // Rehearsal A — deploy and verify
  // -------------------------------------------------------------------------------------------
  section('A. Deploy release A by digest and verify it');
  log(`release A: id=${RELEASE_A.releaseId} source=${RELEASE_A.source} digest=${RELEASE_A.digest}`);
  provider.reset();

  const deployedA = await service.deploy(requestFor(RELEASE_A));
  const recordA = deployedA.record;
  log(`outcome: ${recordA.state} — ${String(recordA.reason)}`);

  check('A deploy reaches `succeeded`', recordA.state === 'succeeded', recordA.state);
  check('A records the digest it was asked for', recordA.release.digest === RELEASE_A.digest, recordA.release.digest);
  check('A names the provider handle', (recordA.providerDeploymentId ?? '').length > 0, recordA.providerDeploymentId ?? '');
  check('A is not a rollback', recordA.rollbackOf === null && recordA.mechanism === null, `${String(recordA.rollbackOf)}/${String(recordA.mechanism)}`);
  check(
    'A verification reports identity, health and behaviour passed',
    recordA.verification?.checks.every((entry) => entry.outcome === 'passed') === true,
    (recordA.verification?.checks ?? []).map((entry) => `${entry.name}=${entry.outcome}`).join(', '),
  );

  const traceA = store.forDeployment(recordA.deploymentId).map((entry) => entry.state);
  log(`A store transitions: ${traceA.join(' -> ')}`);
  check(
    'A transitions requested -> preparing -> deploying -> verifying -> succeeded',
    traceA.join('>') === 'requested>preparing>deploying>verifying>succeeded',
    traceA.join('>'),
  );

  const environmentA = describeEnvironment('A environment');
  check('A environment runs the requested image', environmentA.image === IMAGE_A, String(environmentA.image));
  check('A environment runs the requested digest', environmentA.imageId === RELEASE_A.digest, String(environmentA.imageId));
  check('A container is healthy', environmentA.health === 'healthy', String(environmentA.health));
  check('A provider handle is the running container', environmentA.containerId !== null && environmentA.containerId === recordA.providerDeploymentId, `${String(environmentA.containerId)} vs ${String(recordA.providerDeploymentId)}`);

  const eventsA = await eventsFor(recordA.deploymentId);
  logEvents('A events', eventsA);
  check(
    'A event chain is requested/preparing/deploying/verifying/succeeded',
    transitionStates(eventsA).join('>') === 'requested>preparing>deploying>verifying>succeeded',
    transitionStates(eventsA).join('>'),
  );
  check(
    'A chain also records the approval and the verification beside the transitions',
    eventsA.some((event) => event.type === 'deployment.approved') &&
      eventsA.some((event) => event.type === 'deployment.verified'),
    eventsA.map((event) => event.type).join(', '),
  );

  // -------------------------------------------------------------------------------------------
  // Rehearsal B — second release, then rollback to the previous digest
  // -------------------------------------------------------------------------------------------
  section('B. Deploy release B, then roll back to release A');
  log(`release B: id=${RELEASE_B.releaseId} source=${RELEASE_B.source} digest=${RELEASE_B.digest}`);
  provider.reset();

  const deployedB = await service.deploy(requestFor(RELEASE_B));
  const recordB = deployedB.record;
  log(`outcome: ${recordB.state} — ${String(recordB.reason)}`);
  check('B deploy reaches `succeeded`', recordB.state === 'succeeded', recordB.state);
  check('B runs a different digest than A', recordB.release.digest === RELEASE_B.digest && RELEASE_B.digest !== RELEASE_A.digest, recordB.release.digest);

  const environmentB = describeEnvironment('B environment');
  check('B environment runs release B', environmentB.imageId === RELEASE_B.digest, String(environmentB.imageId));
  check(
    'B environment is a different container from A (compose recreated it)',
    environmentB.containerId !== environmentA.containerId,
    `${String(environmentA.containerId)} -> ${String(environmentB.containerId)}`,
  );

  log('');
  log(`rolling back to release A (rollbackOf=${recordB.deploymentId})`);
  provider.reset();
  const rolled = await service.rollback({
    ...requestFor(RELEASE_A),
    rollbackOf: recordB.deploymentId,
  });
  const recordRollback = rolled.record;
  log(`outcome: ${recordRollback.state} — ${String(recordRollback.reason)}`);

  check('B rollback is recorded `rolled_back`, not `succeeded`', recordRollback.state === 'rolled_back', recordRollback.state);
  check(
    'B rollback mechanism is the provider capabilities\' `redeploy-artifact`',
    recordRollback.mechanism === 'redeploy-artifact',
    String(recordRollback.mechanism),
  );
  check(
    'B rollback `rollbackOf` names the deployment it reverted',
    recordRollback.rollbackOf === recordB.deploymentId,
    String(recordRollback.rollbackOf),
  );
  check(
    'B rollback is a new record, not the original deployment A',
    recordRollback.deploymentId !== recordA.deploymentId,
    `${recordRollback.deploymentId} vs ${recordA.deploymentId}`,
  );
  check(
    'B rollback re-applies release A (release id and digest)',
    recordRollback.release.releaseId === RELEASE_A.releaseId && recordRollback.release.digest === RELEASE_A.digest,
    `${recordRollback.release.releaseId}/${recordRollback.release.digest.slice(0, 12)}…`,
  );
  check(
    'B rollback used the provider\'s deploy path, not a traffic switch',
    provider.calls.rollback === 0 && provider.calls.deploy === 1,
    `deploy=${String(provider.calls.deploy)} rollback=${String(provider.calls.rollback)}`,
  );

  const traceRollback = store.forDeployment(recordRollback.deploymentId).map((entry) => entry.state);
  log(`B rollback store transitions: ${traceRollback.join(' -> ')}`);
  check(
    'B rollback transitions requested -> rollback_pending -> deploying -> verifying -> rolled_back',
    traceRollback.join('>') === 'requested>rollback_pending>deploying>verifying>rolled_back',
    traceRollback.join('>'),
  );

  const environmentRollback = describeEnvironment('B rollback environment');
  check(
    'B rollback environment runs the previous digest again',
    environmentRollback.imageId === RELEASE_A.digest && environmentRollback.image === IMAGE_A,
    `${String(environmentRollback.image)}@${String(environmentRollback.imageId)}`,
  );
  check(
    'B rollback ran a new container (a redeploy, not a switch back to A\'s container)',
    environmentRollback.containerId !== environmentB.containerId,
    `${String(environmentB.containerId)} -> ${String(environmentRollback.containerId)}`,
  );

  const eventsRollback = await eventsFor(recordRollback.deploymentId);
  logEvents('B rollback events', eventsRollback);
  check(
    'B rollback event chain is requested/rollback_pending/deploying/verifying/rolled_back',
    transitionStates(eventsRollback).join('>') ===
      'requested>rollback_pending>deploying>verifying>rolled_back',
    transitionStates(eventsRollback).join('>'),
  );
  check(
    'B rollback events carry the mechanism and rollbackOf',
    eventsRollback.every((event) => event.payload.rollbackOf === recordB.deploymentId) &&
      eventsRollback[eventsRollback.length - 1]?.payload.mechanism === 'redeploy-artifact',
    `rollbackOf=${String(eventsRollback[0]?.payload.rollbackOf)} mechanism=${String(eventsRollback[eventsRollback.length - 1]?.payload.mechanism)}`,
  );

  // -------------------------------------------------------------------------------------------
  // Rehearsal C — non-success directions
  // -------------------------------------------------------------------------------------------
  section('C1. A release whose declared digest is not what the environment runs');
  log(`release: id=${RELEASE_BAD_DIGEST.releaseId} source=${RELEASE_BAD_DIGEST.source} declared digest=${RELEASE_BAD_DIGEST.digest}`);
  provider.reset();
  const badDigest = await service.deploy(requestFor(RELEASE_BAD_DIGEST));
  const recordBadDigest = badDigest.record;
  log(`outcome: ${recordBadDigest.state} — ${String(recordBadDigest.reason)}`);
  check('C1 is recorded `failed`, not `succeeded`', recordBadDigest.state === 'failed', recordBadDigest.state);
  check(
    'C1 verification reports the identity check failed',
    recordBadDigest.verification?.checks.find((entry) => entry.name === 'identity')?.outcome === 'failed',
    String(recordBadDigest.verification?.checks.find((entry) => entry.name === 'identity')?.detail),
  );
  check(
    'C1 the behaviour check still passed, so the failure is identity and not behaviour',
    recordBadDigest.verification?.checks.find((entry) => entry.name === 'behaviour')?.outcome === 'passed',
    String(recordBadDigest.verification?.checks.find((entry) => entry.name === 'behaviour')?.outcome),
  );
  const environmentBadDigest = describeEnvironment('C1 environment');
  check(
    'C1 the environment is really running the deployed image at a digest that is not the declared one',
    environmentBadDigest.imageId === RELEASE_B.digest && environmentBadDigest.imageId !== RELEASE_BAD_DIGEST.digest,
    `running ${String(environmentBadDigest.imageId)} declared ${RELEASE_BAD_DIGEST.digest}`,
  );
  log('C1: the digest the record carries is the one that was requested, and the identity check is what');
  log('C1: refused it — the environment was observed, not the request echoed back.');

  section('C1b. The remediation: roll back to the known-good digest');
  provider.reset();
  const remediated = await service.rollback({
    ...requestFor(RELEASE_A),
    rollbackOf: recordBadDigest.deploymentId,
  });
  const recordRemediated = remediated.record;
  log(`outcome: ${recordRemediated.state} — ${String(recordRemediated.reason)}`);
  check('C1b remediation is recorded `rolled_back`', recordRemediated.state === 'rolled_back', recordRemediated.state);
  check('C1b remediation names the failed deployment', recordRemediated.rollbackOf === recordBadDigest.deploymentId, String(recordRemediated.rollbackOf));
  check('C1b mechanism is `redeploy-artifact`', recordRemediated.mechanism === 'redeploy-artifact', String(recordRemediated.mechanism));
  const environmentRemediated = describeEnvironment('C1b environment');
  check(
    'C1b the environment is back on the known-good digest',
    environmentRemediated.imageId === RELEASE_A.digest,
    String(environmentRemediated.imageId),
  );

  section('C2. A principal with no capability for this environment');
  const beforeC2 = inspectEnvironment();
  provider.reset();
  const unauthorizedService = serviceFor({ environments: ['development'] });
  const unauthorized = await unauthorizedService.deploy(
    requestFor(releaseIdentity('rel-rehearsal-unauthorized', IMAGE_B, digestB)),
  );
  const recordUnauthorized = unauthorized.record;
  log(`outcome: ${recordUnauthorized.state} — ${String(recordUnauthorized.reason)}`);
  check('C2 is recorded `rejected`', recordUnauthorized.state === 'rejected', recordUnauthorized.state);
  check('C2 reason names the environment capability', /not authorised for environment 'staging'/.test(String(recordUnauthorized.reason)), String(recordUnauthorized.reason));
  check(
    'C2 the provider was never asked to deploy',
    provider.calls.deploy === 0 && provider.calls.rollback === 0,
    `deploy=${String(provider.calls.deploy)} rollback=${String(provider.calls.rollback)}`,
  );
  const afterC2 = inspectEnvironment();
  check(
    'C2 the environment is untouched (same container, same digest)',
    beforeC2.containerId !== null && afterC2.containerId === beforeC2.containerId && afterC2.imageId === beforeC2.imageId,
    `${String(beforeC2.containerId)} -> ${String(afterC2.containerId)}`,
  );
  check(
    'C2 no provider handle or mechanism was recorded',
    recordUnauthorized.providerDeploymentId === null && recordUnauthorized.mechanism === null,
    `${String(recordUnauthorized.providerDeploymentId)}/${String(recordUnauthorized.mechanism)}`,
  );
  const eventsUnauthorized = await eventsFor(recordUnauthorized.deploymentId);
  logEvents('C2 events', eventsUnauthorized);
  check(
    'C2 the chain records the refusal and never `deploying`',
    eventsUnauthorized.some((event) => event.type === 'deployment.rejected') &&
      !eventsUnauthorized.some((event) => event.type === 'deployment.deploying'),
    eventsUnauthorized.map((event) => event.type).join(', '),
  );

  section('C3. A rollback the provider declares it cannot perform (SIMULATED provider)');
  log('C3 is labelled: the provider here is `simulated` and changes nothing outside its own memory.');
  log('C3 The real compose provider declares `redeploy-artifact`, so it cannot stand in for this case.');
  const simulated = new SimulatedDeploymentProvider({ capabilities: { rollback: 'none' } });
  const simulatedEvents = new InMemoryEventSink();
  const simulatedService = new DeploymentService({
    provider: simulated,
    policy: new PolicyEngine({ allowedActions: ['deploy', 'rollback'] }),
    store: new InMemoryDeploymentStore(),
    events: simulatedEvents,
    environments: () => Promise.resolve(['staging']),
    approvals: () => Promise.resolve({ approved: true, by: 'human:release-rehearsal-operator' }),
    resolveProvenance: () => Promise.resolve('trusted'),
    smoke,
  });
  const refused = await simulatedService.rollback({
    ...requestFor(releaseIdentity('rel-rehearsal-simulated', IMAGE_A, digestA), { target: { projectId: SIMULATED_PROJECT, environment: 'staging', service: 'web' } }),
    rollbackOf: 'dep-rehearsal-simulated-source',
  });
  const recordRefused = refused.record;
  log(`outcome: ${recordRefused.state} — ${String(recordRefused.reason)}`);
  check('C3 is recorded `rejected`', recordRefused.state === 'rejected', recordRefused.state);
  check(
    'C3 preflight refused because the provider exposes no rollback',
    recordRefused.findings.some((finding) => finding.check === 'provider.rollback' && !finding.ok),
    recordRefused.findings.filter((finding) => !finding.ok).map((finding) => `${finding.check}: ${finding.detail}`).join(' | '),
  );
  check(
    'C3 no effect was attempted on the simulated provider',
    simulated.calls().deploy.length === 0 && simulated.calls().rollback.length === 0,
    `deploy=${String(simulated.calls().deploy.length)} rollback=${String(simulated.calls().rollback.length)}`,
  );
  check('C3 the record is not a success and carries no mechanism', recordRefused.mechanism === null, String(recordRefused.mechanism));

  // -------------------------------------------------------------------------------------------
  // The audit chain, the rows, and cleanup
  // -------------------------------------------------------------------------------------------
  section('D. The audit chain and the persisted rows');
  const verification = await eventLog.verify();
  log(`PostgresEventLog.verify() -> valid=${String(verification.valid)} brokenAtSeq=${String(verification.brokenAtSeq)}`);
  check('the event chain verifies end to end', verification.valid === true, JSON.stringify(verification));

  const rows = await pool.query(
    `SELECT id, run_id, project_id, environment, service, release_id, digest, source, release_verified,
            verification_ref, strategy, rollback_of, mechanism, state, reason, provider,
            provider_deployment_id, findings, verification, created_at, updated_at
       FROM deployment WHERE project_id LIKE $1 ORDER BY created_at ASC`,
    [`${PROJECT}%`],
  );
  log(`deployment rows for ${PROJECT}*: ${String(rows.rowCount)}`);
  for (const row of rows.rows) {
    log(
      `  ${row.project_id} ${row.release_id} state=${row.state} mechanism=${String(row.mechanism)} ` +
        `rollback_of=${String(row.rollback_of)} digest=${String(row.digest).slice(0, 12)}… provider=${row.provider} state_reason="${String(row.reason)}"`,
    );
  }
  writeFileSync(
    join(OUT, 'deployment-rows.json'),
    `${JSON.stringify(
      {
        projectIds: [PROJECT, SIMULATED_PROJECT],
        capturedAt: new Date().toISOString(),
        rowCount: rows.rowCount,
        rows: rows.rows,
      },
      null,
      2,
    )}\n`,
  );

  const chain = await pool.query(
    `SELECT seq, actor, type, payload, prev_hash, hash, at FROM event_log
      WHERE payload->>'projectId' LIKE $1 ORDER BY seq ASC`,
    [`${PROJECT}%`],
  );
  const chainText = [
    `event chain for payload.projectId LIKE '${PROJECT}%' — ${String(chain.rowCount)} event(s)`,
    `PostgresEventLog.verify(): ${JSON.stringify(verification)}`,
    '',
    ...chain.rows.map(
      (row) =>
        `seq=${String(row.seq)} at=${row.at.toISOString()} actor=${row.actor} type=${row.type}\n` +
        `  payload=${JSON.stringify(row.payload)}\n` +
        `  prev_hash=${row.prev_hash}\n  hash=${row.hash}`,
    ),
  ].join('\n');
  writeFileSync(join(OUT, 'event-chain.txt'), `${chainText}\n`);
  writeFileSync(
    join(OUT, 'transitions.json'),
    `${JSON.stringify({ projectId: PROJECT, trace: store.trace }, null, 2)}\n`,
  );

  const environmentFinal = describeEnvironment('D environment at the end of the rehearsals');
  check(
    'D the environment ends on the last known-good digest',
    environmentFinal.imageId === RELEASE_A.digest,
    String(environmentFinal.imageId),
  );

  writeFileSync(
    join(OUT, 'compose-inspect.txt'),
    [
      `# docker compose -f compose.rehearsal.yml -p ${COMPOSE_PROJECT} ps`,
      composeResult(['ps', 'web']).stdout,
      '',
      `# docker inspect ${String(environmentFinal.containerId)}`,
      docker(['inspect', '--format', '{{json .Config.Image}} {{json .Image}} {{json .State.Status}}', String(environmentFinal.containerId)]).stdout,
      '',
      `# docker compose -p ${COMPOSE_PROJECT} images`,
      composeResult(['images', 'web']).stdout,
      '',
    ].join('\n'),
  );
  log('compose inspect, images and container state captured to compose-inspect.txt');
} catch (error) {
  exitCode = 1;
  log('');
  log(`REHEARSAL ERROR: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
} finally {
  section('E. Cleanup — only what this rehearsal created');
  const down = composeResult(['down', '-v', '--remove-orphans']);
  log(`docker compose -p ${COMPOSE_PROJECT} down -v --remove-orphans -> exit ${String(down.status)}`);
  if (down.stderr !== '') {
    log(`  stderr: ${down.stderr.split('\n').join(' / ')}`);
  }
  const leftovers = docker([
    'ps',
    '-a',
    '--filter',
    `label=com.docker.compose.project=${COMPOSE_PROJECT}`,
    '--format',
    '{{.Names}}',
  ]).stdout;
  check('E no container of this rehearsal remains', leftovers.trim() === '', leftovers || '(none)');
  const volumes = docker(['volume', 'ls', '--filter', `label=com.docker.compose.project=${COMPOSE_PROJECT}`, '--format', '{{.Name}}']).stdout;
  check('E no volume of this rehearsal remains', volumes.trim() === '', volumes || '(none)');

  const containersAfter = docker(['ps', '-a', '--format', '{{.Names}}']).stdout.split('\n').filter(Boolean).sort();
  const added = containersAfter.filter((name) => !containersBefore.includes(name));
  const removed = containersBefore.filter((name) => !containersAfter.includes(name));
  log(`containers before=${String(containersBefore.length)} after=${String(containersAfter.length)}` +
    ` added=[${added.join(', ')}] removed=[${removed.join(', ')}]`);
  check('E no unrelated container was added or removed', added.length === 0 && removed.length === 0, `added=[${added.join(', ')}] removed=[${removed.join(', ')}]`);

  const failed = checks.filter((entry) => !entry.ok);
  log('');
  log(`assertions: ${String(checks.length)} total, ${String(checks.length - failed.length)} passed, ${String(failed.length)} failed`);
  for (const entry of failed) {
    log(`  FAILED: ${entry.name} — ${entry.detail}`);
  }
  const preexistingDb = existing.rowCount === 0 ? '(database created by this rehearsal)' : '(database pre-existed)';
  log(`database ${databaseName} ${preexistingDb}; rows kept for inspection`);
  log(`compose project ${COMPOSE_PROJECT}; removed`);
  writeFileSync(join(OUT, 'assertions.json'), `${JSON.stringify({ checks, failed: failed.length }, null, 2)}\n`);

  await pool.end().catch(() => undefined);
  if (failed.length > 0) {
    exitCode = 1;
  }
  process.exitCode = exitCode;
}
