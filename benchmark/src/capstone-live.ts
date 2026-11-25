import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { authorizeDecision } from '@buildasaas/approvals';
import type { ApprovalRecord } from '@buildasaas/approvals';
import {
  DeploymentService,
  DockerComposeProvider,
  DockerImageBuilder,
  InMemoryDeploymentStore,
  approvalOperation,
} from '@buildasaas/deployment';
import type {
  BuiltImage,
  DeploymentPatch,
  DeploymentProvider,
  DeploymentRecord,
  DeploymentTarget,
  ReconciledDeploymentState,
  ReleaseIdentity,
} from '@buildasaas/deployment';
import { buildRetrievalContext } from '@buildasaas/memory';
import type { KnowledgeItem } from '@buildasaas/memory';
import type { Transport } from '@buildasaas/model-gateway';
import type { Authorizer } from '@buildasaas/runtime';

import type { CapstoneEvidenceLabel, RepairAgent } from './capstone-preflight.js';
import { liveTransport, routeModel, type LiveBudget, type LiveRoute } from './live-executor.js';

/**
 * The **live capstone**: a written brief, a model-authored build, the production Docker Compose
 * deployment subsystem, an observed benign configuration failure, a model-generated repair, an
 * independent model review, a durable human approval that survives this process, and a verified
 * redeploy (or a rollback to the last known-good artifact) followed by a retrievable lesson.
 *
 * What is real in each mode, stated rather than implied:
 *
 *  - **Docker is real in both modes.** The image is built by `DockerImageBuilder` from the reviewed
 *    workspace with an operator-owned Dockerfile, and deployed by `DockerComposeProvider` through
 *    `DeploymentService` — the same production components the worker registers. Verification reads the
 *    running container's image digest and healthcheck, not the build's return value.
 *  - **The model is real only with `--mode live`.** In `offline` mode the transport is a deterministic
 *    fake that answers the same three prompts, and every model-authored entry is labelled `mock`.
 *  - **A live approval is never fabricated.** In live mode the repair raises a pending approval and the
 *    command stops with resumable state; only a separate `capstone-decide` invocation (a human action)
 *    or the console/API can decide it. Offline mode may script the decision, and labels it
 *    `scripted-offline-preflight` in the state and every rendered line.
 *
 * The `RepairAgent` seam added in `capstone-preflight.ts` has its real caller here (`ModelRepairAgent`),
 * and the CLI can also pass the same agent to the preflight command.
 */

type AuthorizeRequest = Parameters<Authorizer['authorize']>[0];

export type CapstoneLiveMode = 'live' | 'offline';

export interface CapstoneLiveEntry {
  atMs: number;
  step: string;
  label: CapstoneEvidenceLabel;
  outcome: string;
  detail: string;
}

export interface CapstoneBrief {
  projectId: string;
  productName: string;
  /** The written SaaS brief. It is fed to the coder verbatim; it is not interpreted by this module. */
  brief: string;
  service?: string;
  environment?: 'staging';
}

export interface CapstoneModel {
  complete(prompt: string): Promise<{ text: string; costUsd: number }>;
}

export interface CapstoneLiveOptions {
  workDir: string;
  brief: CapstoneBrief;
  coder: LiveRoute;
  reviewer: LiveRoute;
  budget: LiveBudget;
  maxTokens?: number;
  mode: CapstoneLiveMode;
  /** Absent, a live run uses the guarded real transport. A test injects a fake (offline only). */
  transport?: Transport;
  /**
   * An offline preflight may stand in for the human at the approval gate; it is recorded as
   * `scripted-offline-preflight` and the real approval row stays untouched. Refused in live mode.
   */
  scriptedDecision?: ScriptedDecision;
  now?: () => number;
  dockerBinary?: string;
  /** Bounded revisions: a reviewer rejection is fed back to the model, never silently ignored. */
  maxBuildAttempts?: number;
  maxRepairAttempts?: number;
  /** Injected by a unit test; the default is the real production stack. */
  stack?: CapstoneDeploymentStack;
}

export interface ScriptedDecision {
  actor: string;
  outcome: 'approved' | 'denied';
  rationale: string;
}

export interface CapstoneReview {
  kind: 'build' | 'repair';
  independent: boolean;
  accepted: boolean;
  family: string;
  findings: readonly string[];
}

export interface CapstoneLiveState {
  runId: string;
  project: string;
  workDir: string;
  mode: CapstoneLiveMode;
  projectId: string;
  service: string;
  environment: 'staging';
  /** Declared route identities (provider, model, family), never a credential. */
  routes: {
    coder: { provider: string; model: string; family: string };
    reviewer: { provider: string; model: string; family: string };
  };
  phase:
    | 'prepared'
    | 'built'
    | 'deployed'
    | 'failed'
    | 'repaired'
    | 'awaiting-approval'
    | 'completed'
    | 'recovered'
    | 'denied'
    | 'blocked';
  images: {
    desired: BuiltImage | null;
    broken: BuiltImage | null;
    repaired: BuiltImage | null;
  };
  deployments: {
    desired: string | null;
    broken: string | null;
    repaired: string | null;
    rollback: string | null;
  };
  reviews: CapstoneReview[];
  failureObserved: boolean;
  approval: {
    id: string;
    operations: string[];
    outcome: ApprovalRecord['outcome'];
    actor: string | null;
    rationale: string | null;
    /** `pending` until a human (or a labelled offline preflight) decides. */
    decidedBy: 'human' | 'scripted-offline-preflight' | 'pending';
  } | null;
  redeployed: boolean;
  healthyAfterRedeploy: boolean;
  rolledBack: boolean;
  lesson: { symptom: string; cause: string; fix: string } | null;
  lessonRetrieved: boolean;
  costUsd: number;
  modelledUsd: number;
  reason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CapstoneLiveReport {
  ok: boolean;
  state: CapstoneLiveState;
  statePath: string;
  entries: readonly CapstoneLiveEntry[];
  reason: string | null;
}

const CONTAINER_PORT = 8080;
const IMAGE_REPO = 'buildasaas-capstone';
const HEALTHCHECK = [
  'node',
  '-e',
  "fetch('http://127.0.0.1:8080/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))",
];

const DOCKERFILE = [
  'FROM node:22-alpine',
  'WORKDIR /app',
  'COPY . /app',
  'EXPOSE 8080',
  `HEALTHCHECK --interval=1s --timeout=2s --retries=4 --start-period=2s CMD ${JSON.stringify(HEALTHCHECK)}`,
  'CMD ["node", "/app/server.mjs"]',
  '',
].join('\n');

const COMPOSE = [
  'services:',
  '  web:',
  '    image: ${RELEASE_IMAGE}',
  '    restart: "no"',
  '    ports:',
  '      - target: 8080',
  '        host_ip: 127.0.0.1',
  '        published: "0"',
  '        protocol: tcp',
  '',
].join('\n');

function fromModelJson<T>(text: string): T {
  const trimmed = text.trim();
  const unfenced = trimmed.startsWith('```')
    ? trimmed.replace(/^```[a-zA-Z]*\s*/u, '').replace(/\s*```$/u, '')
    : trimmed;
  const start = unfenced.indexOf('{');
  const end = unfenced.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(`the model reply contained no JSON object: ${trimmed.slice(0, 200)}`);
  }
  return JSON.parse(unfenced.slice(start, end + 1)) as T;
}

function readJson<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${String(process.pid)}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  renameSync(temporary, path);
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * A deployment store backed by one JSON file, so a `blocked` deployment and its approval survive the
 * process that raised them. It reuses `InMemoryDeploymentStore`'s rules — the one-in-flight invariant,
 * settled states never overwritten, `blocked` excluded from abandonment — and persists after each write.
 */
export class FileDeploymentStore extends InMemoryDeploymentStore {
  constructor(
    private readonly file: string,
    clock?: () => number,
  ) {
    super(clock);
    for (const record of readJson<DeploymentRecord[]>(file, [])) {
      // A capstone run should never have two in-flight records for one identity; a hand-edited file
      // that does is rejected by the in-memory rule rather than silently dropping one.
      super.create(record).catch(() => undefined);
    }
  }

  private persist(): void {
    writeJson(this.file, this.all());
  }

  override create(record: DeploymentRecord): Promise<void> {
    return super.create(record).then(() => {
      this.persist();
    });
  }

  override update(deploymentId: string, patch: DeploymentPatch): Promise<void> {
    return super.update(deploymentId, patch).then(() => {
      this.persist();
    });
  }

  override resolve(
    deploymentId: string,
    state: ReconciledDeploymentState,
    reason: string,
  ): Promise<boolean> {
    return super.resolve(deploymentId, state, reason).then((changed) => {
      if (changed) {
        this.persist();
      }
      return changed;
    });
  }
}

export interface RaiseApprovalInput {
  runId: string;
  stageId: string;
  gateKey: string;
  operations: string[];
  evidence?: string[];
  requiredRoles?: string[];
}

/**
 * The durable approval inbox, persisted as one JSON file. The decision channel is the only writer of a
 * decision, and it applies the same role rule as `ApprovalGate.authorizeDecision`, so a caller cannot
 * grant itself the role it needs.
 */
export class FileApprovalStore {
  private records: ApprovalRecord[];

  constructor(
    private readonly file: string,
    private readonly resolveRoles?: (actor: string) => string[],
    private readonly now: () => number = Date.now,
  ) {
    this.records = readJson<ApprovalRecord[]>(file, []);
  }

  private persist(): void {
    writeJson(this.file, this.records);
  }

  record(record: ApprovalRecord): void {
    const index = this.records.findIndex((entry) => entry.id === record.id);
    if (index === -1) {
      this.records.push(record);
    } else {
      this.records[index] = record;
    }
    this.persist();
  }

  get(id: string): ApprovalRecord | null {
    return this.records.find((entry) => entry.id === id) ?? null;
  }

  listByRun(runId: string): ApprovalRecord[] {
    return this.records.filter((entry) => entry.runId === runId);
  }

  /** Resume the exact pending question instead of duplicating it, as the worker's handoff does. */
  raise(input: RaiseApprovalInput): ApprovalRecord {
    if (input.operations.length === 0) {
      throw new Error('capstone approval: a raised approval must name at least one operation');
    }
    const existing = this.records.find(
      (record) =>
        record.runId === input.runId &&
        record.stageId === input.stageId &&
        record.gateKey === input.gateKey &&
        record.decidedAt === null &&
        record.operations.length === input.operations.length &&
        record.operations.every((operation, index) => operation === input.operations[index]),
    );
    if (existing !== undefined) {
      return existing;
    }
    const record: ApprovalRecord = {
      id: randomUUID(),
      runId: input.runId,
      stageId: input.stageId,
      gateKey: input.gateKey,
      operations: [...input.operations],
      requiredRoles: [...(input.requiredRoles ?? [])],
      raisedAt: this.now(),
      decidedAt: null,
      outcome: null,
      actor: null,
      role: null,
      rationale: null,
      latencyMs: null,
    };
    this.record(record);
    return record;
  }

  decide(
    id: string,
    input: { actor: string; outcome: 'approved' | 'denied' | 'edited'; rationale: string },
  ): ApprovalRecord {
    const record = this.get(id);
    if (record === null) {
      throw new Error(`capstone approval: no approval '${id}'`);
    }
    if (record.decidedAt !== null) {
      throw new Error(`capstone approval: '${id}' was already decided (${String(record.outcome)})`);
    }
    const role = authorizeDecision(record, input.actor, this.resolveRoles);
    const decidedAt = this.now();
    const decided: ApprovalRecord = {
      ...record,
      decidedAt,
      outcome: input.outcome,
      actor: input.actor,
      role,
      rationale: input.rationale,
      latencyMs: decidedAt - record.raisedAt,
    };
    this.record(decided);
    return decided;
  }

  /** The `ApprovalChecker` the deployment service consults, reading its own records, never a flag. */
  checker(): (input: {
    runId: string;
    operations: string[];
  }) => Promise<{ approved: boolean; by: string | null }> {
    return (input) => {
      const decided = this.records.find(
        (record) =>
          record.runId === input.runId &&
          record.decidedAt !== null &&
          record.operations.length === input.operations.length &&
          record.operations.every((operation, index) => operation === input.operations[index]),
      );
      return Promise.resolve({
        approved: decided?.outcome === 'approved',
        by: decided?.actor ?? null,
      });
    };
  }
}

/**
 * The capstone's deployment policy. A local staging deploy of an independently reviewed build is
 * allowed; the repaired redeploy is the sensitive step and requires a recorded approval. A rollback to
 * a known-good artifact is the recovery path and stays allowed, so a denied repair cannot strand the
 * environment on a broken release.
 */
export class CapstonePolicy implements Authorizer {
  private sensitive = false;

  armApproval(): void {
    this.sensitive = true;
  }

  authorize(request: AuthorizeRequest): { result: 'allow' | 'deny' | 'require_approval'; reason: string; at: string } {
    const at = new Date().toISOString();
    if (request.action !== 'deploy' && request.action !== 'rollback') {
      return { result: 'deny', reason: `'${request.action}' is not a deployment action`, at };
    }
    if (request.context?.irreversibleConfirmed === true) {
      return { result: 'allow', reason: 'a recorded human approval confirms the irreversible action', at };
    }
    if (request.action === 'rollback') {
      return { result: 'allow', reason: 'returning to a known-good artifact is the recovery path', at };
    }
    if (this.sensitive) {
      return {
        result: 'require_approval',
        reason: 'the repaired release needs a recorded human approval before it can be redeployed',
        at,
      };
    }
    return {
      result: 'allow',
      reason: 'a local staging deploy of an independently reviewed build',
      at,
    };
  }
}

interface ComposeResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function dockerRun(
  binary: string,
  args: string[],
  options: { cwd?: string; env?: Record<string, string>; timeoutMs?: number } = {},
): ComposeResult {
  const result = spawnSync(binary, args, {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    encoding: 'utf8',
    timeout: options.timeoutMs ?? 180_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, ...(options.env ?? {}) },
  });
  if (result.error !== undefined) {
    throw new Error(`${binary} ${args.join(' ')}: ${result.error.message}`);
  }
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

/** The production deployment stack the capstone drives: image builder + Compose provider + service. */
export interface CapstoneDeploymentStack {
  readonly providerName: string;
  build(input: {
    runId: string;
    workspacePath: string;
    reviewReference: string;
  }): Promise<BuiltImage>;
  deploy(input: { runId: string; release: ReleaseIdentity; actor?: string }): Promise<DeploymentRecord>;
  rollback(input: {
    runId: string;
    release: ReleaseIdentity;
    rollbackOf: string;
  }): Promise<DeploymentRecord>;
  health(release: ReleaseIdentity): Promise<{ status: 'healthy' | 'unhealthy' | 'unknown'; detail: string }>;
  readConfig(release: ReleaseIdentity): Promise<unknown>;
  publishedPort(release: ReleaseIdentity): Promise<number>;
  down(): Promise<void>;
}

export interface ProductionStackOptions {
  workDir: string;
  project: string;
  projectId: string;
  service: string;
  target: DeploymentTarget;
  approvals: FileApprovalStore;
  policy: CapstonePolicy;
  deployments: FileDeploymentStore;
  dockerBinary?: string;
}

/** One production stack per work directory; the compose file and Dockerfile are written by the caller. */
export function createProductionStack(options: ProductionStackOptions): CapstoneDeploymentStack {
  const docker = options.dockerBinary ?? 'docker';
  const composeFile = join(options.workDir, 'compose.yml');
  const compose = (args: string[], env?: Record<string, string>): ComposeResult =>
    dockerRun(docker, ['compose', '-f', composeFile, '-p', options.project, ...args], {
      cwd: options.workDir,
      ...(env === undefined ? {} : { env }),
    });

  const imageOf = (release: ReleaseIdentity): string => release.source;

  const containerId = (release: ReleaseIdentity): string => {
    const listed = compose(['ps', '-a', '-q', options.service], { RELEASE_IMAGE: imageOf(release) });
    if (listed.status !== 0) {
      throw new Error(`docker compose ps failed: ${listed.stderr.trim() || listed.stdout.trim()}`);
    }
    const id = listed.stdout.trim().split(/\r?\n/)[0] ?? '';
    if (id === '') {
      throw new Error(`the Compose service '${options.service}' has no container`);
    }
    return id;
  };

  const provider: DeploymentProvider = new DockerComposeProvider({
    composeFile,
    service: options.service,
    project: options.project,
    environment: options.target.environment,
    projectId: options.projectId,
    dockerBinary: docker,
    healthWaitSeconds: 25,
    behaviouralCheck: HEALTHCHECK,
  });

  const service = new DeploymentService({
    provider,
    policy: options.policy,
    store: options.deployments,
    events: {
      append: () => Promise.resolve({ seq: 0, hash: '' }),
    },
    environments: () => Promise.resolve([options.target.environment]),
    approvals: options.approvals.checker(),
  });

  return {
    providerName: provider.name,
    build: async (input) => {
      const builder = new DockerImageBuilder({
        guardRoot: options.workDir,
        dockerfile: join(options.workDir, 'Dockerfile'),
        contextRoot: join(options.workDir, 'build-context'),
        imageRepo: IMAGE_REPO,
        buildNetwork: 'none',
        dockerBinary: docker,
      });
      return builder.build({
        runId: input.runId,
        workspacePath: input.workspacePath,
        target: options.target,
        verification: {
          accepted: true,
          independent: true,
          reference: input.reviewReference,
        },
      });
    },
    deploy: async (input) => {
      const outcome = await service.deploy({
        actor: input.actor ?? 'system:capstone',
        runId: input.runId,
        target: options.target,
        release: input.release,
      });
      return outcome.record;
    },
    rollback: async (input) => {
      const outcome = await service.rollback({
        actor: 'system:capstone-recovery',
        runId: input.runId,
        target: options.target,
        release: input.release,
        rollbackOf: input.rollbackOf,
      });
      return outcome.record;
    },
    health: async (release) => {
      const health = await provider.health({
        deploymentId: containerId(release),
        target: options.target,
        release,
      });
      return { status: health.status, detail: health.detail };
    },
    readConfig: (release) =>
      Promise.resolve().then(() => {
        const read = compose(['exec', '-T', options.service, 'cat', `/app/config.json`], {
          RELEASE_IMAGE: imageOf(release),
        });
        if (read.status !== 0) {
          throw new Error(`reading the in-container config failed: ${read.stderr.trim() || read.stdout.trim()}`);
        }
        return JSON.parse(read.stdout) as unknown;
      }),
    publishedPort: (release) =>
      Promise.resolve().then(() => {
        const printed = compose(['port', options.service, String(CONTAINER_PORT)], {
          RELEASE_IMAGE: imageOf(release),
        });
        if (printed.status !== 0) {
          throw new Error(`docker compose port failed: ${printed.stderr.trim() || printed.stdout.trim()}`);
        }
        const match = /^(127\.0\.0\.1|\[::1\]):(\d+)$/.exec(printed.stdout.trim());
        if (match === null) {
          throw new Error(`the published port is not loopback-only: ${printed.stdout.trim()}`);
        }
        // Read the running container's own binding too, not only what Compose printed.
        const inspected = dockerRun(
          docker,
          ['inspect', '--format', '{{json .HostConfig.PortBindings}}', containerId(release)],
          { cwd: options.workDir },
        );
        if (inspected.status !== 0) {
          throw new Error(`docker inspect of the port bindings failed: ${inspected.stderr.trim()}`);
        }
        const bindings = JSON.parse(inspected.stdout) as Record<string, { HostIp?: string }[]>;
        const published = bindings[`${String(CONTAINER_PORT)}/tcp`] ?? [];
        const nonLoopback = published.filter(
          (binding) => binding.HostIp !== '127.0.0.1' && binding.HostIp !== '::1',
        );
        if (published.length === 0 || nonLoopback.length > 0) {
          throw new Error(`the running binding is not loopback-only: ${JSON.stringify(published)}`);
        }
        return Number(match[2]);
      }),
    down: () =>
      Promise.resolve().then(() => {
        try {
          // The compose file references ${RELEASE_IMAGE}; pass a syntactically valid placeholder so
          // `down` can parse the project without needing a release that may already be gone.
          compose(['down', '-v', '--remove-orphans'], {
            RELEASE_IMAGE: 'buildasaas-capstone/placeholder:unset',
          });
        } catch {
          // Scoped best-effort cleanup; a failure here never rewrites a result.
        }
      }),
  };
}

export class ModelRepairAgent implements RepairAgent {
  readonly label: Extract<CapstoneEvidenceLabel, 'model-assisted' | 'mock'>;
  readonly describe: string;
  private cost = 0;
  private lastText = '';

  constructor(
    private readonly model: CapstoneModel,
    mode: CapstoneLiveMode,
    private readonly productName: string,
  ) {
    this.label = mode === 'live' ? 'model-assisted' : 'mock';
    this.describe =
      mode === 'live'
        ? 'the coder route through the guarded model gateway (capstone repair prompt)'
        : 'a deterministic fake transport (offline preflight; labelled mock)';
  }

  spentUsd(): number {
    return this.cost;
  }

  lastReply(): string {
    return this.lastText;
  }

  async repair(input: {
    desired: Record<string, unknown>;
    actual: unknown;
    port: number;
    feedback?: readonly string[];
  }): Promise<unknown> {
    const prompt = [
      'CAPSTONE REPAIR',
      `You maintain the service "${this.productName}". A deployment is unhealthy after a configuration change.`,
      `Desired configuration: ${JSON.stringify(input.desired)}`,
      `Configuration inside the running container: ${JSON.stringify(input.actual)}`,
      `The container publishes 127.0.0.1:${String(input.port)} and the image exposes port ${String(CONTAINER_PORT)}.`,
      ...(input.feedback === undefined || input.feedback.length === 0
        ? []
        : [
            'A previous repair proposal was rejected by an independent reviewer for these reasons:',
            ...input.feedback.map((finding) => `- ${finding}`),
            'Return a corrected proposal that resolves them.',
          ]),
      'Return ONLY a JSON object of the form {"config": {"port": <number>, "message": "<string>"},',
      '"rationale": "<one sentence>"}. The repaired configuration must be the desired one.',
    ].join('\n');
    const reply = await this.model.complete(prompt);
    this.cost += reply.costUsd;
    this.lastText = reply.text;
    const parsed = fromModelJson<{ config?: unknown; rationale?: string }>(reply.text);
    return parsed.config ?? parsed;
  }
}

export class ModelReviewer {
  private cost = 0;

  constructor(
    private readonly model: CapstoneModel,
    private readonly coderFamily: string,
    private readonly reviewerFamily: string,
  ) {}

  spentUsd(): number {
    return this.cost;
  }

  async review(input: {
    kind: 'build' | 'repair';
    evidence: readonly string[];
  }): Promise<CapstoneReview> {
    const family = this.reviewerFamily;
    const independent = this.coderFamily !== this.reviewerFamily;
    if (!independent) {
      return {
        kind: input.kind,
        independent: false,
        accepted: false,
        family,
        findings: [
          `the reviewer family '${family}' equals the coder family '${this.coderFamily}': not an independent review`,
        ],
      };
    }
    const prompt = [
      'CAPSTONE REVIEW',
      `Review the ${input.kind} of a small service independently. You did not write it.`,
      ...input.evidence.map((line) => `- ${line}`),
      'Check that it matches the brief, introduces no network or process-spawning code, and leaves the',
      'configuration consistent with the published port. Return ONLY JSON:',
      '{"accepted": <boolean>, "findings": ["..."]}.',
    ].join('\n');
    const reply = await this.model.complete(prompt);
    this.cost += reply.costUsd;
    const parsed = fromModelJson<{ accepted?: unknown; findings?: unknown }>(reply.text);
    const findings = Array.isArray(parsed.findings)
      ? parsed.findings.filter((entry): entry is string => typeof entry === 'string')
      : [];
    return {
      kind: input.kind,
      independent: true,
      accepted: parsed.accepted === true,
      family,
      findings,
    };
  }
}

/** A deterministic offline model: it answers the three capstone prompts and nothing else. */
export function capstoneOfflineTransport(productName: string): Transport {
  const server = [
    "import { readFileSync } from 'node:fs';",
    "import { createServer } from 'node:http';",
    "const config = JSON.parse(readFileSync(new URL('./config.json', import.meta.url), 'utf8'));",
    'createServer((request, response) => {',
    "  if (request.url === '/health') {",
    "    response.writeHead(200, { 'content-type': 'text/plain' });",
    "    response.end('ok');",
    '    return;',
    '  }',
    "  response.writeHead(200, { 'content-type': 'text/plain' });",
    '  response.end(String(config.message));',
    "}).listen(Number(config.port), '0.0.0.0');",
    '',
  ].join('\n');
  const build = JSON.stringify({
    summary: `a small HTTP service for ${productName}`,
    files: [
      { path: 'server.mjs', content: server },
      { path: 'config.json', content: JSON.stringify({ port: CONTAINER_PORT, message: `${productName} ok` }) },
    ],
  });
  return (_url, init) => {
    const prompt = init.body ?? '';
    const content = prompt.includes('CAPSTONE BUILD')
      ? build
      : prompt.includes('CAPSTONE REPAIR')
        ? JSON.stringify({
            config: { port: CONTAINER_PORT, message: `${productName} ok` },
            rationale: 'restore the desired port so the healthcheck reaches the process',
          })
        : JSON.stringify({ accepted: true, findings: [] });
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          choices: [{ message: { content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 12, completion_tokens: 8 },
        }),
      text: () => Promise.resolve(content),
    });
  };
}

interface AppFiles {
  server: string;
  config: { port: number; message: string };
}

function parseApp(response: { summary?: unknown; files?: unknown }): AppFiles {
  if (!Array.isArray(response.files)) {
    throw new Error('the build reply has no files array');
  }
  const files = new Map<string, string>();
  for (const entry of response.files) {
    if (typeof entry !== 'object' || entry === null) {
      throw new Error('a build file entry is not an object');
    }
    const path = (entry as { path?: unknown }).path;
    const content = (entry as { content?: unknown }).content;
    if (typeof path !== 'string' || typeof content !== 'string') {
      throw new Error('a build file entry needs a string path and content');
    }
    files.set(path, content);
  }
  const server = files.get('server.mjs');
  const configText = files.get('config.json');
  if (server === undefined || configText === undefined) {
    throw new Error('the build must contain server.mjs and config.json');
  }
  if (files.size !== 2) {
    throw new Error(`the build wrote unexpected files: ${[...files.keys()].join(', ')}`);
  }
  if (server.length > 20_000 || configText.length > 2_000) {
    throw new Error('the build exceeds the capstone size bound');
  }
  // Defensive, inert code only: no process spawning, no dynamic evaluation, no arbitrary imports.
  if (/\bchild_process\b|\beval\s*\(|\bexecSync\b|\bspawnSync\b|\bimport\s*\(\s*/u.test(server)) {
    throw new Error('the build contains a process-spawning or dynamic-evaluation construct');
  }
  const imports = [...server.matchAll(/\bfrom\s+['"]([^'"]+)['"]/gu)].map((match) => match[1]);
  const allowed = new Set([
    'node:http',
    'http',
    'node:fs',
    'fs',
    'node:path',
    'path',
    'node:url',
    'url',
    'node:process',
  ]);
  for (const specifier of imports) {
    if (specifier === undefined || !allowed.has(specifier)) {
      throw new Error(`the build imports '${String(specifier)}', which is outside the capstone allowlist`);
    }
  }
  if (!server.includes('createServer') || !server.includes('/health') || !server.includes('config.port')) {
    throw new Error('the build does not implement the required health route and configured port');
  }
  const config = fromModelJson<{ port?: unknown; message?: unknown }>(configText);
  if (config.port !== CONTAINER_PORT || typeof config.message !== 'string' || config.message.trim() === '') {
    throw new Error(`the build's config.json is not {"port":${String(CONTAINER_PORT)},"message":"..."}`);
  }
  return { server, config: { port: CONTAINER_PORT, message: config.message } };
}

function capstoneBuildPrompt(productName: string, brief: string, feedback: readonly string[]): string {
  return [
    'CAPSTONE BUILD',
    `Product: ${productName}`,
    'Written brief:',
    brief,
    '',
    ...(feedback.length === 0
      ? []
      : [
          'A previous build was rejected by an independent reviewer for these reasons:',
          ...feedback.map((finding) => `- ${finding}`),
          'Return a corrected build that resolves every finding.',
          '',
        ]),
    'Return ONLY JSON: {"summary": "...", "files": [{"path": "server.mjs", "content": "..."},',
    '{"path": "config.json", "content": "..."}]}.',
    'server.mjs must use only node:http and node:fs, read ./config.json next to the module, answer',
    'GET /health with 200 and the text "ok", answer every other path with the configured message, and',
    `listen on config.port on 127.0.0.1 (loopback only; never 0.0.0.0). config.json must be`,
    `{"port":${String(CONTAINER_PORT)},"message":"..."}. No child_process, no eval, no other modules.`,
  ].join('\n');
}

function releaseOf(built: BuiltImage, reviewReference: string): ReleaseIdentity {
  return {
    releaseId: built.releaseId,
    artifactId: built.imageRef,
    digest: built.digest,
    source: built.imageRef,
    verification: { passed: true, reference: reviewReference },
  };
}

function lessonItem(input: {
  runId: string;
  projectId: string;
  lesson: { symptom: string; cause: string; fix: string };
  evidence: string[];
  now: number;
}): KnowledgeItem {
  const statement = `symptom: ${input.lesson.symptom}; cause: ${input.lesson.cause}; fix: ${input.lesson.fix}`;
  const at = new Date(input.now).toISOString();
  return {
    id: `capstone-lesson-${input.runId}`,
    layer: 'project',
    status: 'project_knowledge',
    statement,
    topic: 'deployment-configuration',
    scope: 'project',
    confidence: 0.9,
    projectId: input.projectId,
    provenance: {
      source: 'capstone: verified repair and redeploy',
      date: at,
      projectId: input.projectId,
      taskId: input.runId,
      tests: ['image healthcheck', 'GET /health'],
      verificationStatus: 'independently-verified',
    },
    tags: ['lesson', 'maintenance', 'deployment'],
    retrievalScore: 0.5,
    createdAt: at,
    lastVerifiedAt: at,
    supersededBy: null,
    deprecated: false,
    stale: false,
    contentHash: sha256(statement),
    evidence: input.evidence.map((summary) => ({
      kind: 'run',
      summary,
      provenance: null,
      trustLabel: 'trusted',
      observedAt: at,
    })),
    failure: null,
    decision: null,
  };
}

interface LessonInput {
  workDir: string;
  projectId: string;
  lesson: { symptom: string; cause: string; fix: string };
  evidence: string[];
  now: number;
  runIdFromState: string;
}

function writeLesson(input: LessonInput): { retrieved: boolean; item: KnowledgeItem } {
  const path = join(input.workDir, 'knowledge.json');
  const item = lessonItem({
    runId: input.runIdFromState,
    projectId: input.projectId,
    lesson: input.lesson,
    evidence: input.evidence,
    now: input.now,
  });
  const existing = readJson<KnowledgeItem[]>(path, []);
  writeJson(path, [...existing.filter((entry) => entry.id !== item.id), item]);
  // Re-read from disk before ranking: a lesson that only exists in this process is not retrievable.
  const reloaded = readJson<KnowledgeItem[]>(path, []);
  const context = buildRetrievalContext(
    {
      task: `${input.lesson.symptom} ${input.lesson.cause}`,
      projectId: input.projectId,
      maxItems: 5,
    },
    reloaded,
    input.now,
  );
  return { retrieved: context.items.some((entry) => entry.item.id === item.id), item };
}

function statePath(workDir: string): string {
  return join(workDir, 'state.json');
}

function lessonFor(service: string): { symptom: string; cause: string; fix: string } {
  return {
    symptom: `the ${service} service failed its healthcheck after a configuration change`,
    cause: `the deployed configuration names port 9000 while the image exposes and healthchecks port ${String(CONTAINER_PORT)}`,
    fix:
      `restore the desired configuration (port ${String(CONTAINER_PORT)}) in config.json, rebuild the image, ` +
      'redeploy, and verify the in-container digest and /health',
  };
}

export async function runCapstoneLive(options: CapstoneLiveOptions): Promise<CapstoneLiveReport> {
  const now = options.now ?? ((): number => Date.now());
  const started = now();
  const mode = options.mode;
  if (mode === 'live' && options.scriptedDecision !== undefined) {
    throw new Error(
      'capstone: a live run may not script the human approval; leave it pending and resume after a real decision',
    );
  }
  const brief: CapstoneBrief = {
    ...options.brief,
    service: options.brief.service ?? 'web',
    environment: 'staging',
  };
  const runId = `capstone-${String(started)}-${randomUUID().slice(0, 8)}`;
  const workDir = join(options.workDir, 'runs', runId.replace(/[^A-Za-z0-9._-]/gu, '_'));
  const appDir = join(workDir, 'app');
  const project = `buildasaas-capstone-${runId}`;
  const entries: CapstoneLiveEntry[] = [];
  const record = (
    step: string,
    label: CapstoneEvidenceLabel,
    outcome: string,
    detail: string,
  ): void => {
    entries.push({ atMs: now() - started, step, label, outcome, detail });
  };

  mkdirSync(appDir, { recursive: true });
  writeFileSync(join(workDir, 'Dockerfile'), DOCKERFILE, 'utf8');
  writeFileSync(join(workDir, 'compose.yml'), COMPOSE, 'utf8');
  record('prepare', 'real', 'written', `Dockerfile, compose.yml and app/ under ${workDir}`);

  const target: DeploymentTarget = {
    projectId: brief.projectId,
    environment: 'staging',
    service: brief.service ?? 'web',
  };
  const policy = new CapstonePolicy();
  const approvals = new FileApprovalStore(
    join(workDir, 'approvals.json'),
    (actor) => (actor === 'owner@local' ? ['owner'] : []),
    now,
  );
  const deployments = new FileDeploymentStore(join(workDir, 'deployments.json'), now);
  const stack =
    options.stack ??
    createProductionStack({
      workDir,
      project,
      projectId: brief.projectId,
      service: brief.service ?? 'web',
      target,
      approvals,
      policy,
      deployments,
      ...(options.dockerBinary === undefined ? {} : { dockerBinary: options.dockerBinary }),
    });

  const transport =
    options.transport ?? (mode === 'live' ? liveTransport() : capstoneOfflineTransport(brief.productName));
  const coderModel = routeModel(options.coder, options.budget, options.maxTokens ?? 2_048, transport);
  const reviewerModel = routeModel(options.reviewer, options.budget, options.maxTokens ?? 2_048, transport);
  const reviewer = new ModelReviewer(
    reviewerModel,
    options.coder.family,
    options.reviewer.family,
  );
  const repairAgent = new ModelRepairAgent(coderModel, mode, brief.productName);
  let modelCost = 0;

  const state: CapstoneLiveState = {
    runId,
    project,
    workDir,
    mode,
    projectId: brief.projectId,
    service: brief.service ?? 'web',
    environment: 'staging',
    routes: {
      coder: { provider: options.coder.provider, model: options.coder.model, family: options.coder.family },
      reviewer: {
        provider: options.reviewer.provider,
        model: options.reviewer.model,
        family: options.reviewer.family,
      },
    },
    phase: 'prepared',
    images: { desired: null, broken: null, repaired: null },
    deployments: { desired: null, broken: null, repaired: null, rollback: null },
    reviews: [],
    failureObserved: false,
    approval: null,
    redeployed: false,
    healthyAfterRedeploy: false,
    rolledBack: false,
    lesson: null,
    lessonRetrieved: false,
    costUsd: 0,
    modelledUsd: 0,
    reason: null,
    createdAt: new Date(started).toISOString(),
    updatedAt: new Date(started).toISOString(),
  };
  const save = (): void => {
    const modelled = modelCost + reviewer.spentUsd() + repairAgent.spentUsd();
    state.costUsd = mode === 'live' ? modelled : 0;
    state.modelledUsd = modelled;
    state.updatedAt = new Date(now()).toISOString();
    writeJson(statePath(workDir), state);
  };

  try {
    // 1. The model authors the build from the written brief. A reviewer rejection is fed back to the
    //    model for a bounded revision; it is never ignored, and a run that exhausts the bound stops.
    let app: AppFiles | null = null;
    let buildReview: CapstoneReview | null = null;
    const maxBuildAttempts = options.maxBuildAttempts ?? 3;
    let buildFeedback: string[] = [];
    let lastBuildRefusal: string | null = null;
    let sawBuildReview = false;
    for (let attempt = 1; attempt <= maxBuildAttempts; attempt += 1) {
      const buildReply = await coderModel.complete(
        capstoneBuildPrompt(brief.productName, brief.brief, buildFeedback),
      );
      modelCost += buildReply.costUsd;
      let candidate: AppFiles;
      try {
        candidate = parseApp(fromModelJson<{ summary?: unknown; files?: unknown }>(buildReply.text));
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        lastBuildRefusal = reason;
        record('model build', mode === 'live' ? 'model-assisted' : 'mock', 'refused', `attempt ${String(attempt)}: ${reason}`);
        buildFeedback = [`the previous build was rejected before review: ${reason}`];
        continue;
      }
      writeFileSync(join(appDir, 'server.mjs'), candidate.server, 'utf8');
      writeFileSync(join(appDir, 'config.json'), `${JSON.stringify(candidate.config, null, 2)}\n`, 'utf8');
      record(
        'model build',
        mode === 'live' ? 'model-assisted' : 'mock',
        'written',
        `attempt ${String(attempt)}: server.mjs and config.json authored from the brief (${mode === 'live' ? 'real model' : 'deterministic fake'})`,
      );
      const review = await reviewer.review({
        kind: 'build',
        evidence: [
          `brief: ${brief.brief}`,
          `server.mjs: ${candidate.server.slice(0, 2_000)}`,
          `config.json: ${JSON.stringify(candidate.config)}`,
        ],
      });
      sawBuildReview = true;
      state.reviews.push(review);
      record(
        'independent build review',
        mode === 'live' ? 'model-assisted' : 'mock',
        review.accepted ? 'accepted' : 'rejected',
        `attempt ${String(attempt)}; independent ${String(review.independent)}; family ${review.family}; findings ${review.findings.join('; ') || 'none'}`,
      );
      if (review.accepted && review.independent) {
        app = candidate;
        buildReview = review;
        break;
      }
      buildFeedback =
        review.findings.length > 0
          ? [...review.findings]
          : ['the reviewer rejected the build without naming a finding'];
    }
    if (app === null || buildReview === null) {
      state.phase = 'blocked';
      state.reason = sawBuildReview
        ? `the independent reviewer did not accept the model-authored build after ${String(maxBuildAttempts)} attempt(s)`
        : `the model-authored build was refused after ${String(maxBuildAttempts)} attempt(s): ${lastBuildRefusal ?? 'no valid build'}`;
      save();
      return { ok: false, state, statePath: statePath(workDir), entries, reason: state.reason };
    }
    const acceptedApp = app;
    const acceptedBuildReview = buildReview;

    // 3. Build and deploy the desired release through the production subsystem.
    const desired = await stack.build({
      runId,
      workspacePath: appDir,
      reviewReference: `capstone: independent build review, family ${acceptedBuildReview.family}`,
    });
    state.images.desired = desired;
    const desiredRelease = releaseOf(desired, `capstone: independent build review, family ${acceptedBuildReview.family}`);
    record('build desired image', 'real', 'built', `${desired.imageRef} digest ${desired.digest.slice(0, 12)}…`);
    const first = await stack.deploy({ runId, release: desiredRelease });
    state.deployments.desired = first.deploymentId;
    record('deploy desired', 'real', first.state, first.reason ?? `deployment ${first.deploymentId}`);
    if (first.state !== 'succeeded') {
      state.phase = 'blocked';
      state.reason = `the desired release did not deploy: ${first.reason ?? first.state}`;
      save();
      return { ok: false, state, statePath: statePath(workDir), entries, reason: state.reason };
    }
    const firstPort = await stack.publishedPort(desiredRelease);
    const firstHealth = await stack.health(desiredRelease);
    record(
      'verify desired',
      'real',
      firstHealth.status,
      `published 127.0.0.1:${String(firstPort)}; ${firstHealth.detail}; digest ${desired.digest}`,
    );
    if (firstHealth.status !== 'healthy') {
      state.phase = 'blocked';
      state.reason = 'the desired release did not become healthy';
      save();
      return { ok: false, state, statePath: statePath(workDir), entries, reason: state.reason };
    }
    state.phase = 'deployed';

    // 4. The benign incident: a configuration mismatch the deploy does not reject.
    const brokenConfig = { port: 9000, message: acceptedApp.config.message };
    writeFileSync(join(appDir, 'config.json'), `${JSON.stringify(brokenConfig, null, 2)}\n`, 'utf8');
    const broken = await stack.build({
      runId: `${runId}-broken`,
      workspacePath: appDir,
      reviewReference: `capstone: incident fixture (benign configuration mismatch)`,
    });
    state.images.broken = broken;
    const brokenRelease = releaseOf(broken, 'capstone: incident fixture (benign configuration mismatch)');
    record('build incident image', 'fixture', 'built', `${broken.imageRef} digest ${broken.digest.slice(0, 12)}…`);
    const second = await stack.deploy({ runId, release: brokenRelease });
    state.deployments.broken = second.deploymentId;
    record('deploy incident', 'real', second.state, second.reason ?? `deployment ${second.deploymentId}`);
    try {
      const brokenHealth = await stack.health(brokenRelease);
      state.failureObserved = brokenHealth.status === 'unhealthy' || second.state !== 'succeeded';
      record(
        'observe benign failure',
        'real',
        brokenHealth.status,
        `${brokenHealth.detail}; deployment state ${second.state}`,
      );
    } catch (error) {
      state.failureObserved = second.state !== 'succeeded';
      record(
        'observe benign failure',
        'real',
        'unreachable',
        `${error instanceof Error ? error.message : String(error)}; deployment state ${second.state}`,
      );
    }
    if (!state.failureObserved) {
      state.phase = 'blocked';
      state.reason = 'the benign configuration mismatch was not observed';
      save();
      return { ok: false, state, statePath: statePath(workDir), entries, reason: state.reason };
    }

    // 5. Diagnose from the configuration inside the running container.
    let actual: unknown;
    try {
      actual = await stack.readConfig(brokenRelease);
      record('diagnose', 'real', 'read', `in-container config ${JSON.stringify(actual)}`);
    } catch (error) {
      actual = brokenConfig;
      record(
        'diagnose',
        'fixture',
        'fallback',
        `the incident container could not be read (${error instanceof Error ? error.message : String(error)}); using the written config`,
      );
    }

    // 6. The model repairs it; a different family reviews the repair independently. A rejection is fed
    //    back for a bounded revision, exactly as the build review is.
    const maxRepairAttempts = options.maxRepairAttempts ?? 2;
    let proposal: Record<string, unknown> | null = null;
    let repairReview: CapstoneReview | null = null;
    let repairFeedback: string[] = [];
    const publishedPort = await stack.publishedPort(desiredRelease).catch(() => CONTAINER_PORT);
    for (let attempt = 1; attempt <= maxRepairAttempts; attempt += 1) {
      const proposed = await repairAgent.repair({
        desired: acceptedApp.config,
        actual,
        port: publishedPort,
        ...(repairFeedback.length === 0 ? {} : { feedback: repairFeedback }),
      });
      if (typeof proposed !== 'object' || proposed === null || Array.isArray(proposed)) {
        const reason = `the repair agent returned ${typeof proposed}, not a configuration object`;
        record('model repair', repairAgent.label, 'refused', `attempt ${String(attempt)}: ${reason}`);
        repairFeedback = [reason];
        continue;
      }
      const candidate = proposed as Record<string, unknown>;
      record(
        'model repair',
        repairAgent.label,
        'proposed',
        `attempt ${String(attempt)}: wrote ${JSON.stringify(candidate)}; ${repairAgent.describe}`,
      );
      const review = await reviewer.review({
        kind: 'repair',
        evidence: [
          `desired: ${JSON.stringify(acceptedApp.config)}`,
          `in-container: ${JSON.stringify(actual)}`,
          `repair proposal: ${JSON.stringify(candidate)}`,
          `published port: ${String(publishedPort)}`,
        ],
      });
      state.reviews.push(review);
      record(
        'independent repair review',
        mode === 'live' ? 'model-assisted' : 'mock',
        review.accepted ? 'accepted' : 'rejected',
        `attempt ${String(attempt)}; independent ${String(review.independent)}; family ${review.family}; findings ${review.findings.join('; ') || 'none'}`,
      );
      if (review.accepted && review.independent) {
        proposal = candidate;
        repairReview = review;
        break;
      }
      repairFeedback =
        review.findings.length > 0
          ? [...review.findings]
          : ['the reviewer rejected the repair without naming a finding'];
    }
    if (proposal === null || repairReview === null) {
      state.phase = 'blocked';
      state.reason = `the independent reviewer did not accept the repair after ${String(maxRepairAttempts)} attempt(s)`;
      save();
      return { ok: false, state, statePath: statePath(workDir), entries, reason: state.reason };
    }
    const acceptedProposal = proposal;
    const acceptedRepairReview = repairReview;
    writeFileSync(join(appDir, 'config.json'), `${JSON.stringify(acceptedProposal, null, 2)}\n`, 'utf8');
    const repaired = await stack.build({
      runId: `${runId}-repaired`,
      workspacePath: appDir,
      reviewReference: `capstone: independent repair review, family ${acceptedRepairReview.family}`,
    });
    state.images.repaired = repaired;
    state.phase = 'repaired';
    record('build repaired image', 'real', 'built', `${repaired.imageRef} digest ${repaired.digest.slice(0, 12)}…`);

    // 7. The sensitive step: a durable approval for the repaired redeploy.
    policy.armApproval();
    const operations = [approvalOperation('deploy', target)];
    const approval = approvals.raise({
      runId,
      stageId: 'maintenance',
      gateKey: 'capstone:repaired-redeploy',
      operations,
      evidence: [
        `incident: configuration mismatch (port 9000 vs 8080)`,
        `repair: ${JSON.stringify(acceptedProposal)}`,
        `repair review: family ${acceptedRepairReview.family}, accepted ${String(acceptedRepairReview.accepted)}`,
        `image: ${repaired.imageRef} digest ${repaired.digest}`,
      ],
      requiredRoles: ['owner'],
    });
    state.approval = {
      id: approval.id,
      operations,
      outcome: approval.outcome,
      actor: approval.actor,
      rationale: approval.rationale,
      decidedBy: 'pending',
    };
    state.phase = 'awaiting-approval';
    record(
      'raise durable approval',
      'pending',
      'pending',
      `approval ${approval.id} for '${operations.join('; ')}' is persisted in approvals.json`,
    );

    if (options.scriptedDecision !== undefined) {
      const decided = approvals.decide(approval.id, {
        actor: options.scriptedDecision.actor,
        outcome: options.scriptedDecision.outcome,
        rationale: options.scriptedDecision.rationale,
      });
      state.approval = {
        id: decided.id,
        operations,
        outcome: decided.outcome,
        actor: decided.actor,
        rationale: decided.rationale,
        decidedBy: 'scripted-offline-preflight',
      };
      record(
        'approval',
        'pending',
        decided.outcome ?? 'unknown',
        'scripted offline preflight; the real approval row was consumed by a labelled decision',
      );
      const finished = await finishCapstone({
        stack,
        state,
        repairReview,
        now,
        record,
      });
      if (decided.outcome !== 'approved') {
        // A denial is not a reason to leave the incident release running: the recovery path returns
        // to the last known-good artifact, and the report says the repair was not deployed.
        state.reason = 'the repair redeploy was denied; the environment was rolled back to the known-good release';
      }
      save();
      return { ok: finished && decided.outcome === 'approved', state, statePath: statePath(workDir), entries, reason: state.reason };
    }

    save();
    record('resume', 'pending', 'awaiting-approval', 'run `capstone-resume --workdir <dir>` after a decision');
    return { ok: false, state, statePath: statePath(workDir), entries, reason: null };
  } catch (error) {
    state.reason = error instanceof Error ? error.message : String(error);
    state.phase = 'blocked';
    record('capstone', 'real', 'failed', state.reason);
    save();
    return { ok: false, state, statePath: statePath(workDir), entries, reason: state.reason };
  } finally {
    try {
      await stack.down();
      record('cleanup', 'real', 'down', `docker compose down for ${project} only`);
    } catch (error) {
      record('cleanup', 'real', 'failed', error instanceof Error ? error.message : String(error));
    }
  }
}

interface FinishInput {
  stack: CapstoneDeploymentStack;
  state: CapstoneLiveState;
  repairReview: CapstoneReview;
  now: () => number;
  record: (step: string, label: CapstoneEvidenceLabel, outcome: string, detail: string) => void;
}

/**
 * Redeploy the approved repair, verify it from the running container, and — if it does not become
 * healthy — roll back to the last known-good release. Either way a lesson is written and read back.
 */
async function finishCapstone(input: FinishInput): Promise<boolean> {
  const { stack, state, now, record } = input;
  const desired = state.images.desired;
  const repaired = state.images.repaired;
  if (desired === null || repaired === null || state.approval === null) {
    state.reason = 'the capstone state is missing an image or the approval';
    state.phase = 'blocked';
    return false;
  }
  const desiredRelease = releaseOf(desired, 'capstone: independent build review');
  const repairedRelease = releaseOf(
    repaired,
    `capstone: independent repair review, family ${input.repairReview.family}`,
  );

  const approved = state.approval.outcome === 'approved';
  let healthy = false;
  if (approved) {
    const deploy = await stack.deploy({ runId: state.runId, release: repairedRelease, actor: 'owner@local' });
    state.deployments.repaired = deploy.deploymentId;
    record('redeploy repaired', 'real', deploy.state, deploy.reason ?? `deployment ${deploy.deploymentId}`);
    state.redeployed = deploy.state === 'succeeded';
    if (state.redeployed) {
      const port = await stack.publishedPort(repairedRelease).catch(() => CONTAINER_PORT);
      const health = await stack.health(repairedRelease);
      healthy = health.status === 'healthy';
      record(
        'verify repaired redeploy',
        'real',
        health.status,
        `published 127.0.0.1:${String(port)}; ${health.detail}; digest ${repaired.digest}`,
      );
    }
    state.healthyAfterRedeploy = healthy;
  } else {
    record('approval', 'pending', state.approval.outcome ?? 'unknown', 'the repair redeploy was not approved');
  }

  if (!healthy) {
    // Recovery: return the environment to the last known-good artifact rather than leave it on the
    // incident release. The provider records this as a redeploy-artifact, never an atomic rollback.
    const broken = state.images.broken;
    const rollback = await stack.rollback({
      runId: state.runId,
      release: desiredRelease,
      rollbackOf: broken?.releaseId ?? 'capstone-incident',
    });
    state.deployments.rollback = rollback.deploymentId;
    state.rolledBack = rollback.state === 'rolled_back';
    const recoveredHealth = state.rolledBack ? await stack.health(desiredRelease) : { status: 'unknown' as const, detail: '' };
    record(
      'recovery rollback',
      'real',
      state.rolledBack ? recoveredHealth.status : rollback.state,
      `returned to ${desired.imageRef}; ${rollback.reason ?? recoveredHealth.detail}`,
    );
    if (!state.rolledBack || recoveredHealth.status !== 'healthy') {
      state.phase = 'blocked';
      state.reason = 'the repaired deploy failed and the rollback did not restore a healthy release';
      return false;
    }
    state.phase = 'recovered';
  } else {
    state.phase = 'completed';
  }

  const lesson = lessonFor(state.service);
  state.lesson = lesson;
  const written = writeLesson({
    workDir: state.workDir,
    projectId: state.projectId,
    lesson,
    evidence: [
      `incident image ${state.images.broken?.digest ?? 'unknown'} was unhealthy`,
      `repair reviewed independently (family ${input.repairReview.family})`,
      state.rolledBack ? 'recovery: rolled back to the known-good release' : 'repaired release verified healthy',
    ],
    now: now(),
    runIdFromState: state.runId,
  });
  state.lessonRetrieved = written.retrieved;
  record(
    'lesson',
    'real',
    written.retrieved ? 'retrieved' : 'missing',
    'symptom/cause/fix written to knowledge.json and read back through the retrieval ranker',
  );
  record(
    'outcome',
    'real',
    state.phase,
    state.rolledBack ? 'recovered by rollback' : 'repaired release healthy after redeploy',
  );
  return state.phase === 'completed' || state.phase === 'recovered';
}

export interface CapstoneResumeOptions {
  workDir: string;
  decision?: ScriptedDecision;
  now?: () => number;
  dockerBinary?: string;
  /** Injected by a unit test; the default reconstructs the production stack from the state. */
  stack?: CapstoneDeploymentStack;
}

/**
 * Continue a capstone after the approval question was raised. It refuses to invent a decision: with no
 * recorded decision it reports `awaiting-approval` and changes nothing. A decision is written through
 * `decideCapstone` (the human channel) or supplied here by a caller that has one.
 */
export async function resumeCapstoneLive(
  options: CapstoneResumeOptions,
): Promise<CapstoneLiveReport> {
  const now = options.now ?? ((): number => Date.now());
  const path = statePath(options.workDir);
  if (!existsSync(path)) {
    throw new Error(`capstone: no state at ${path}`);
  }
  const state = readJson<CapstoneLiveState | null>(path, null);
  if (state === null) {
    throw new Error(`capstone: ${path} is not a capstone state`);
  }
  const approvals = new FileApprovalStore(
    join(state.workDir, 'approvals.json'),
    (actor) => (actor === 'owner@local' ? ['owner'] : []),
    now,
  );
  if (options.decision !== undefined) {
    if (state.approval === null) {
      throw new Error('capstone: the state has no approval to decide');
    }
    approvals.decide(state.approval.id, options.decision);
  }
  if (state.approval === null) {
    throw new Error('capstone: the state has no approval');
  }
  const record = approvals.get(state.approval.id);
  if (record === null || record.outcome === null) {
    state.phase = 'awaiting-approval';
    return {
      ok: false,
      state,
      statePath: path,
      entries: [],
      reason: 'the approval is still pending; a human decision is required',
    };
  }
  state.approval = {
    id: record.id,
    operations: record.operations,
    outcome: record.outcome,
    actor: record.actor,
    rationale: record.rationale,
    decidedBy: record.actor === 'scripted-offline-preflight' ? 'scripted-offline-preflight' : 'human',
  };
  if (record.outcome !== 'approved' && record.outcome !== 'denied') {
    state.phase = 'blocked';
    state.reason = `the approval was ${record.outcome}, which is not a decision this command can apply`;
    writeJson(path, state);
    return { ok: false, state, statePath: path, entries: [], reason: state.reason };
  }
  if (state.images.desired === null || state.images.repaired === null) {
    throw new Error('capstone: the state is missing the desired or repaired image');
  }
  const policy = new CapstonePolicy();
  policy.armApproval();
  const target: DeploymentTarget = {
    projectId: state.projectId,
    environment: state.environment,
    service: state.service,
  };
  const stack =
    options.stack ??
    createProductionStack({
      workDir: state.workDir,
      project: state.project,
      projectId: state.projectId,
      service: state.service,
      target,
      approvals,
      policy,
      deployments: new FileDeploymentStore(join(state.workDir, 'deployments.json'), now),
      ...(options.dockerBinary === undefined ? {} : { dockerBinary: options.dockerBinary }),
    });
  const entries: CapstoneLiveEntry[] = [];
  const started = now();
  const note = (step: string, label: CapstoneEvidenceLabel, outcome: string, detail: string): void => {
    entries.push({ atMs: now() - started, step, label, outcome, detail });
  };
  // The repair review is on the state; the finish path only needs its family for the reference.
  const repairReview: CapstoneReview =
    state.reviews.find((review) => review.kind === 'repair') ?? {
      kind: 'repair',
      independent: false,
      accepted: false,
      family: 'unknown',
      findings: [],
    };
  try {
    const approved = record.outcome === 'approved';
    const finished = await finishCapstone({
      stack,
      state,
      repairReview,
      now,
      record: note,
    });
    if (!approved) {
      state.reason = 'the repair redeploy was denied; the environment was rolled back to the known-good release';
    }
    writeJson(path, state);
    return { ok: finished && approved, state, statePath: path, entries, reason: state.reason };
  } finally {
    await stack.down();
  }
}

/** The human decision channel. It records the actor and rationale; it never approves by itself. */
export function decideCapstone(options: {
  workDir: string;
  actor: string;
  outcome: 'approved' | 'denied';
  rationale: string;
  now?: () => number;
}): ApprovalRecord {
  const state = readJson<CapstoneLiveState | null>(statePath(options.workDir), null);
  if (state === null || state.approval === null) {
    throw new Error(`capstone: no approval in ${statePath(options.workDir)}`);
  }
  const approvals = new FileApprovalStore(
    join(state.workDir, 'approvals.json'),
    (actor) => (actor === 'owner@local' ? ['owner'] : []),
    options.now ?? Date.now,
  );
  return approvals.decide(state.approval.id, {
    actor: options.actor,
    outcome: options.outcome,
    rationale: options.rationale,
  });
}

export function renderCapstoneLive(report: CapstoneLiveReport): string[] {
  const lines = [
    `capstone-live — ${report.state.mode === 'live' ? 'real models' : 'deterministic offline fake'}, real Docker Compose and the production deployment subsystem`,
    `run ${report.state.runId} (project ${report.state.project})`,
    '',
  ];
  for (const entry of report.entries) {
    lines.push(
      `  ${String(entry.atMs).padStart(6)} ms  [${entry.label.padEnd(13)}] ${entry.step.padEnd(26)} -> ${entry.outcome}`,
    );
    lines.push(`                                ${entry.detail}`);
  }
  lines.push('');
  lines.push(`phase: ${report.state.phase}`);
  if (report.state.approval !== null) {
    lines.push(
      `approval: ${report.state.approval.id} (${report.state.approval.decidedBy}) outcome ${String(report.state.approval.outcome)}`,
    );
  }
  lines.push(
    `spend: ${report.state.mode === 'live' ? `$${report.state.costUsd.toFixed(6)}` : `$0 (modelled $${report.state.modelledUsd.toFixed(6)})`}`,
  );
  lines.push(
    report.ok
      ? 'capstone OK — model-authored build, benign failure, model repair, independent review, durable approval, verified redeploy/recovery and a retrievable lesson.'
      : `capstone NOT COMPLETE — ${report.reason ?? report.state.reason ?? 'awaiting a human decision'}`,
  );
  lines.push(`state: ${report.statePath}`);
  return lines;
}
