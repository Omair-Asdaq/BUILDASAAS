import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * The presentation-repeatable capstone preflight.
 *
 * It runs the real loop against **local Docker Compose**: deploy a small HTTP service, observe a
 * benign configuration mismatch, diagnose it, repair it, have an independent reviewer check the
 * repair, take an approval, redeploy, verify health and persist a retrievable lesson.
 *
 * The repair is a labelled fixture unless the caller supplies a `RepairAgent`, in which case the repair is
 * attributed to that agent and the report names it (`repairedBy`). The real human approval is left
 * `pending` in resumable state either way, and nothing here fabricates a human decision.
 *
 * Safety: one unique Compose project per preflight, `down -v --remove-orphans` for that project only,
 * and no `docker system prune`. A Docker daemon that is unavailable is reported NOT VERIFIED.
 */

export type CapstoneEvidenceLabel = 'real' | 'fixture' | 'mock' | 'model-assisted' | 'pending';

export interface CapstonePreflightEntry {
  atMs: number;
  step: string;
  label: CapstoneEvidenceLabel;
  outcome: string;
  detail: string;
}

export interface CapstonePreflightReport {
  ok: boolean;
  project: string;
  workDir: string;
  entries: readonly CapstonePreflightEntry[];
  /** True only because the service really came up and answered through Compose. */
  deployed: boolean;
  failureObserved: boolean;
  repaired: boolean;
  /** Who authored the repair: the module's fixture, or the agent the caller supplied. Never assumed. */
  repairedBy: Extract<CapstoneEvidenceLabel, 'model-assisted' | 'fixture' | 'mock'> | 'none';
  reviewerIndependent: boolean;
  /** `scripted-offline-preflight` in this command; the real owner decision stays `pending`. */
  approval: 'scripted-offline-preflight';
  realApproval: 'pending';
  redeployed: boolean;
  healthyAfterRedeploy: boolean;
  imageDigest: string | null;
  lesson: { symptom: string; cause: string; fix: string } | null;
  lessonRetrieved: boolean;
  reason: string | null;
}

export interface CapstoneRuntime {
  up(): Promise<void>;
  restart(): Promise<void>;
  port(): Promise<number>;
  digest(): Promise<string>;
  /** The configuration **inside the running container**, not the host copy the binder wrote. */
  config(workDir: string): Promise<unknown>;
  down(): Promise<void>;
}

const SERVICE = 'web';
const CONTAINER_PORT = 8080;
const DESIRED = { port: CONTAINER_PORT, message: 'capstone ok' };
/** The benign incident: the deployed configuration names a port no published mapping reaches. */
const BROKEN = { port: 9000, message: 'capstone ok' };

const SERVER = [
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

const COMPOSE = [
  'services:',
  `  ${SERVICE}:`,
  '    image: node:22-alpine',
  '    command: ["node", "/app/server.mjs"]',
  '    working_dir: /app',
  '    volumes:',
  '      - ./app:/app:ro',
  '    ports:',
  '      - target: 8080',
  '        host_ip: 127.0.0.1',
  '        protocol: tcp',
  '',
].join('\n');

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

/** A real Compose runtime: one project, one service, and `down` only for that project. */
export function dockerComposeRuntime(input: { workDir: string; project: string }): CapstoneRuntime {
  const compose = (...args: string[]): string => {
    const result = spawnSync(
      'docker',
      ['compose', '-p', input.project, '-f', join(input.workDir, 'compose.yml'), ...args],
      { cwd: input.workDir, encoding: 'utf8', timeout: 180_000, maxBuffer: 16 * 1024 * 1024 },
    );
    if (result.error !== undefined) {
      throw new Error(`docker compose ${args.join(' ')}: ${result.error.message}`);
    }
    if (result.status !== 0) {
      throw new Error(`docker compose ${args.join(' ')} failed: ${(result.stderr || result.stdout).trim()}`);
    }
    return result.stdout;
  };

  /** The service's container id, including a stopped one (a restart can be brief). */
  const containerId = (): string => {
    const id = compose('ps', '-a', '-q', SERVICE).trim().split(/\r?\n/)[0] ?? '';
    if (id === '') {
      throw new Error('the Compose service has no container id');
    }
    return id;
  };

  return {
    up: () => {
      compose('up', '-d', '--force-recreate');
      return Promise.resolve();
    },
    restart: () => {
      compose('restart', SERVICE);
      return Promise.resolve();
    },
    port: () => {
      const output = compose('port', SERVICE, String(CONTAINER_PORT)).trim();
      // The binding must be loopback only. `docker compose port` names the address it published to;
      // a wildcard address here means the service is reachable from the network and the preflight
      // must stop rather than present that as safe.
      const match = /^(127\.0\.0\.1|\[::1\]):(\d+)$/.exec(output);
      if (match === null) {
        throw new Error(`the published port is not loopback-only: ${output}`);
      }
      // Verify the running container's own binding, not only what Compose printed.
      const inspected = spawnSync(
        'docker',
        ['inspect', '--format', '{{json .HostConfig.PortBindings}}', containerId()],
        { encoding: 'utf8' },
      );
      if (inspected.status !== 0) {
        throw new Error(`docker inspect of the port bindings failed: ${(inspected.stderr || '').trim()}`);
      }
      const bindings = JSON.parse(inspected.stdout) as Record<string, { HostIp?: string }[]>;
      const published = bindings[`${String(CONTAINER_PORT)}/tcp`] ?? [];
      if (published.length === 0) {
        throw new Error(`the container publishes no binding for ${String(CONTAINER_PORT)}/tcp`);
      }
      const nonLoopback = published.filter(
        (binding) => binding.HostIp !== '127.0.0.1' && binding.HostIp !== '::1',
      );
      if (nonLoopback.length > 0) {
        throw new Error(
          `the running binding is not loopback-only: ${JSON.stringify(nonLoopback)}`,
        );
      }
      return Promise.resolve(Number(match[2]));
    },
    digest: () => {
      const result = spawnSync(
        'docker',
        ['inspect', '--format', '{{.Image}}', containerId()],
        { encoding: 'utf8' },
      );
      if (result.status !== 0) {
        throw new Error(`docker inspect failed: ${(result.stderr || '').trim()}`);
      }
      return Promise.resolve(result.stdout.trim());
    },
    config: () => Promise.resolve(JSON.parse(compose('exec', '-T', SERVICE, 'cat', '/app/config.json'))),
    down: () => {
      try {
        compose('down', '-v', '--remove-orphans');
      } catch {
        // Cleanup is best-effort and scoped to this project; a failure here does not rewrite a result.
      }
      return Promise.resolve();
    },
  };
}

/** A deterministic offline reviewer: a declared family distinct from the fixture coder's. */
export function fixtureReviewer(input: {
  coderFamily: string;
  reviewerFamily: string;
  desired: unknown;
  actual: unknown;
}): { independent: boolean; accepted: boolean; findings: readonly string[] } {
  const findings: string[] = [];
  if (input.coderFamily === input.reviewerFamily) {
    findings.push('the reviewer family equals the coder family: not independent');
  }
  if (JSON.stringify(input.desired) !== JSON.stringify(input.actual)) {
    findings.push('the deployed configuration still differs from the desired configuration');
  }
  return {
    independent: input.coderFamily !== input.reviewerFamily,
    accepted: findings.length === 0,
    findings,
  };
}

async function healthy(port: number, timeoutMs = 20_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${String(port)}/health`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (response.ok) {
        return true;
      }
    } catch {
      // Not up yet, or the mismatch is real: try again until the deadline.
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return false;
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

export interface CapstonePreflightOptions {
  workDir: string;
  /** Injected in a test; the default drives the real local Compose project. */
  runtime?: CapstoneRuntime;
  /** Injected in a test; the default probes `/health` on the published host port. */
  healthProbe?: (port: number, workDir: string) => Promise<boolean>;
  /**
   * Who repairs the diagnosed mismatch. Absent, the repair is the labelled deterministic fixture and the
   * report says so. Supplied, the repair is attributed to this agent and the report says *that* instead —
   * the offline path and the model-assisted path must never be confusable in the evidence.
   */
  repairAgent?: RepairAgent;
  now?: () => number;
}

/**
 * A repair authored by something other than this module's fixture: the capstone's model-assisted coder.
 *
 * It receives the facts the diagnosis produced — the desired config, the in-container config, the running
 * port — and returns the config to write. It is asynchronous because a real implementation drives the
 * agent path; the caller labels it, and the preflight records the label it was given.
 */
export interface RepairAgent {
  /** `model-assisted` for a real coder; `fixture` and `mock` are accepted so a test can label itself. */
  label: Extract<CapstoneEvidenceLabel, 'model-assisted' | 'fixture' | 'mock'>;
  /** A short, evidence-shaped description of the agent (the prompt/route it used), recorded verbatim. */
  describe: string;
  repair: (input: {
    desired: Record<string, unknown>;
    /** The in-container configuration the diagnosis read; `unknown` because the runtime returns what JSON had. */
    actual: unknown;
    port: number;
    /** Why a previous proposal was rejected, when a caller runs a bounded repair revision. */
    feedback?: readonly string[];
  }) => Promise<unknown>;
}

export async function runCapstonePreflight(options: CapstonePreflightOptions): Promise<CapstonePreflightReport> {
  const now = options.now ?? ((): number => Date.now());
  const started = now();
  // A fresh run directory under the caller's output root. Nothing is deleted: a failed preflight keeps
  // its compose file, configs, state and lessons, and an unrelated file beside it survives a retry.
  const runKey = `${String(started)}-${randomUUID().slice(0, 8)}`;
  const workDir = join(options.workDir, 'runs', runKey);
  const project = `buildasaas-capstone-preflight-${runKey}`;
  const appDir = join(workDir, 'app');
  const composePath = join(workDir, 'compose.yml');
  const desiredPath = join(appDir, 'config.json');
  const statePath = join(workDir, 'state.json');
  const lessonsPath = join(workDir, 'lessons.json');
  const entries: CapstonePreflightEntry[] = [];
  const record = (
    step: string,
    label: CapstoneEvidenceLabel,
    outcome: string,
    detail: string,
  ): void => {
    entries.push({ atMs: now() - started, step, label, outcome, detail });
  };

  mkdirSync(appDir, { recursive: true });
  write(join(appDir, 'server.mjs'), SERVER);
  write(desiredPath, `${JSON.stringify(DESIRED, null, 2)}\n`);
  write(composePath, COMPOSE);
  record('prepare', 'fixture', 'written', `compose.yml and app/ under ${workDir}`);

  const runtime = options.runtime ?? dockerComposeRuntime({ workDir, project });
  const probe = (port: number): Promise<boolean> =>
    options.healthProbe === undefined ? healthy(port) : options.healthProbe(port, workDir);
  const report: CapstonePreflightReport = {
    ok: false,
    project,
    workDir,
    entries,
    deployed: false,
    failureObserved: false,
    repaired: false,
    repairedBy: 'none',
    reviewerIndependent: false,
    approval: 'scripted-offline-preflight',
    realApproval: 'pending',
    redeployed: false,
    healthyAfterRedeploy: false,
    imageDigest: null,
    lesson: null,
    lessonRetrieved: false,
    reason: null,
  };

  try {
    await runtime.up();
    const port = await runtime.port();
    const deployedConfig = await runtime.config(workDir);
    report.deployed = (await probe(port)) && JSON.stringify(deployedConfig) === JSON.stringify(DESIRED);
    report.imageDigest = await runtime.digest();
    record(
      'deploy desired',
      'real',
      report.deployed ? 'healthy' : 'unhealthy',
      `Compose project ${project}, host port ${String(port)}, in-container config ${JSON.stringify(deployedConfig)}, ` +
        `base image digest ${(report.imageDigest ?? 'unknown').slice(0, 19)}… (the app is bind mounted; ` +
        'this deterministic preflight builds no image)',
    );
    if (!report.deployed) {
      report.reason = 'the desired release did not become healthy, or its in-container config is not desired';
      return report;
    }

    // 1. The benign incident: a configuration mismatch that the deploy itself does not reject.
    write(desiredPath, `${JSON.stringify(BROKEN, null, 2)}\n`);
    await runtime.restart();
    // A restart can publish a new random host port; re-read the loopback binding rather than reusing it.
    const incidentPort = await runtime.port();
    const incidentConfig = await runtime.config(workDir);
    report.failureObserved = !(await probe(incidentPort));
    record(
      'inject benign failure',
      'fixture',
      report.failureObserved ? 'observed unhealthy' : 'did not fail',
      `in-container config ${JSON.stringify(incidentConfig)}; the published port ${String(incidentPort)} does not reach it`,
    );
    if (!report.failureObserved) {
      report.reason = 'the benign configuration mismatch was not observed; the preflight cannot proceed';
      return report;
    }

    // 2. Diagnose by diffing the **in-container** config against desired, with the actual running port.
    const actual = await runtime.config(workDir);
    const desired = DESIRED;
    const difference = JSON.stringify(desired) !== JSON.stringify(actual);
    record(
      'diagnose',
      'real',
      difference ? 'mismatch' : 'no mismatch',
      `desired ${JSON.stringify(desired)} vs in-container ${JSON.stringify(actual)}; published 127.0.0.1:${String(incidentPort)}`,
    );

    // 3. Repair. With no agent supplied this is the labelled deterministic fixture, and the report says
    //    so; with one supplied the repair is attributed to it and the label comes from the agent. The
    //    live model-assisted campaign is still separately authorised, so nothing here assumes one exists.
    const repairAgent = options.repairAgent;
    let how = 'the deterministic fixture restored the config';
    if (repairAgent === undefined) {
      write(desiredPath, `${JSON.stringify(desired, null, 2)}\n`);
    } else {
      const proposed = await repairAgent.repair({
        desired,
        // The same in-container fact the diagnosis used, not a second read that could disagree with it.
        actual,
        port: incidentPort,
      });
      if (typeof proposed !== 'object' || proposed === null || Array.isArray(proposed)) {
        // A repair is a configuration object; anything else is refused before it can be written.
        report.reason = `the repair agent returned ${typeof proposed}, not a configuration object`;
        record('repair proposal', repairAgent.label, 'refused', report.reason);
        return report;
      }
      const proposal = proposed as Record<string, unknown>;
      write(desiredPath, `${JSON.stringify(proposal, null, 2)}\n`);
      how = `${repairAgent.label} agent: ${repairAgent.describe}; wrote ${JSON.stringify(proposal)}`;
      record(
        'repair proposal',
        repairAgent.label,
        JSON.stringify(proposal) === JSON.stringify(desired) ? 'matches desired' : 'differs from desired',
        how,
      );
    }
    report.repairedBy = repairAgent?.label ?? 'fixture';
    // The bind mount is live, so the container sees the repaired file; the running process still needs
    // the restart below to apply it.
    const repairedConfig = await runtime.config(workDir);
    report.repaired = JSON.stringify(repairedConfig) === JSON.stringify(desired);
    record('repair', repairAgent?.label ?? 'fixture', report.repaired ? 'repaired' : 'not repaired', how);
    if (!report.repaired) {
      // A repair that did not restore the desired configuration is not a repair, however it was authored.
      report.reason = 'the repair did not restore the desired configuration';
      return report;
    }

    // 4. Independent review, from a declared family distinct from the fixture coder.
    const review = fixtureReviewer({
      coderFamily: 'capstone-fixture-coder',
      reviewerFamily: 'capstone-fixture-reviewer',
      desired,
      actual: repairedConfig,
    });
    report.reviewerIndependent = review.independent;
    record(
      'independent review',
      'fixture',
      review.accepted ? 'accepted' : 'rejected',
      `independent ${String(review.independent)}; findings ${review.findings.join('; ') || 'none'}`,
    );
    if (!review.accepted) {
      report.reason = 'the independent reviewer did not accept the repair';
      return report;
    }

    // 5. Approval. A scripted approver stands in for the offline preflight; the real decision is
    //    pending and resumable, and no record claims a human approved it.
    write(
      statePath,
      `${JSON.stringify(
        {
          status: 'awaiting-approval',
          operation: `redeploy ${SERVICE}`,
          evidence: 'offline-preflight',
          realApproval: 'pending',
          at: new Date(now()).toISOString(),
        },
        null,
        2,
      )}\n`,
    );
    record(
      'approval',
      'pending',
      'scripted-offline-preflight',
      'the real owner approval stays pending and resumable in state.json',
    );

    // 6. Redeploy and verify, in this order: the in-container config is desired, the running port is
    // the loopback binding `port()` just verified, then health. A health probe alone would not catch
    // a container that is serving the old config on a new port.
    await runtime.restart();
    report.redeployed = true;
    const redeployPort = await runtime.port();
    const redeployConfig = await runtime.config(workDir);
    const configMatches = JSON.stringify(redeployConfig) === JSON.stringify(desired);
    record(
      'verify redeploy',
      'real',
      configMatches ? 'matches' : 'mismatch',
      `in-container ${JSON.stringify(redeployConfig)}; published 127.0.0.1:${String(redeployPort)}`,
    );
    if (!configMatches) {
      report.reason = 'the redeployed container does not carry the desired configuration';
      return report;
    }
    report.healthyAfterRedeploy = await probe(redeployPort);
    const digestAfter = await runtime.digest();
    record(
      'redeploy',
      'real',
      report.healthyAfterRedeploy ? 'healthy' : 'unhealthy',
      `image ${digestAfter.slice(0, 19)}…; published port ${String(redeployPort)}`,
    );
    if (!report.healthyAfterRedeploy) {
      report.reason = 'the repaired release did not become healthy after redeploy';
      return report;
    }

    // 7. Persist and retrieve a symptom/cause/fix lesson.
    const lesson = {
      symptom: `the ${SERVICE} service is unhealthy after a deploy although the container is running`,
      cause: `the deployed configuration names port ${String(BROKEN.port)} while the published mapping reaches ${String(CONTAINER_PORT)}`,
      fix: `restore the desired configuration (port ${String(CONTAINER_PORT)}) and redeploy; verify /health`,
    };
    write(lessonsPath, `${JSON.stringify([lesson], null, 2)}\n`);
    const stored = readJson<{ symptom: string; cause: string; fix: string }[]>(lessonsPath);
    const retrieved = stored.find((entry) => entry.symptom === lesson.symptom);
    report.lesson = retrieved ?? null;
    report.lessonRetrieved = retrieved !== undefined;
    record(
      'lesson',
      'real',
      report.lessonRetrieved ? 'retrieved' : 'missing',
      'symptom/cause/fix written and read back from lessons.json',
    );

    report.ok =
      report.deployed &&
      report.failureObserved &&
      report.repaired &&
      report.reviewerIndependent &&
      report.redeployed &&
      report.healthyAfterRedeploy &&
      report.lessonRetrieved;
    return report;
  } catch (error) {
    report.reason = error instanceof Error ? error.message : String(error);
    record('preflight', 'real', 'failed', report.reason);
    return report;
  } finally {
    try {
      await runtime.down();
      record('cleanup', 'real', 'down', `docker compose down for ${project} only`);
    } catch (error) {
      record('cleanup', 'real', 'failed', error instanceof Error ? error.message : String(error));
    }
  }
}

export function renderCapstonePreflight(report: CapstonePreflightReport): string[] {
  const lines = [
    'capstone preflight — local Docker Compose, explicit evidence labels',
    `project ${report.project}`,
    '',
  ];
  for (const entry of report.entries) {
    lines.push(
      `  ${String(entry.atMs).padStart(6)} ms  [${entry.label.padEnd(7)}] ${entry.step.padEnd(24)} -> ${entry.outcome}`,
    );
    lines.push(`                             ${entry.detail}`);
  }
  lines.push('');
  lines.push(
    report.ok
      ? 'preflight OK — deploy, benign failure, diagnose, repair, independent review, scripted approval, verified redeploy and a retrievable lesson.'
      : `preflight NOT VERIFIED — ${report.reason ?? 'a step did not pass'}`,
  );
  lines.push(
    `repair authored by: ${report.repairedBy}` +
      (report.repairedBy === 'fixture'
        ? ' — the deterministic fixture; a model-assisted repair is a separately authorised campaign'
        : ' — the agent the caller supplied, as it was labelled'),
  );
  lines.push(
    'labels: `real` is the Compose service and its health; `fixture` is the deterministic repair and ' +
      'reviewer; `pending` is the real owner approval, which this offline preflight does not fabricate.',
  );
  lines.push(
    'note: the recorded digest is the base image (`node:22-alpine`). The app is bind mounted, so no ' +
      'image is built here; an immutable image belongs to the model-assisted capstone wiring.',
  );
  if (!existsSync(report.workDir)) {
    lines.push('note: the working directory was removed unexpectedly');
  }
  return lines;
}
