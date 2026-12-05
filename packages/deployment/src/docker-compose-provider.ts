import { lastLine, spawnRunner } from './command.js';
import type { CommandResult, CommandRunner } from './command.js';
import type {
  DeployRequest,
  DeploymentProvider,
  ObserveInput,
  ProviderCapabilities,
  ProviderDeployment,
  ProviderHealth,
  ProviderObservation,
} from './provider.js';
import type { DeploymentTarget, DeploymentEndpoint, ReleaseIdentity } from './types.js';

/**
 * A real deployment mechanism: a **Docker Compose staging stack**, behind the existing provider
 * boundary. Nothing else in the subsystem changes — preflight, the four authorization questions,
 * verification and reconciliation all run exactly as they did against the simulated provider.
 *
 * What it honestly is, and is not:
 * - **It re-applies an artifact; it does not switch traffic.** `capabilities().rollback` is
 *   `redeploy-artifact`, so a rollback is recorded as a *new* deployment that happened to reach the
 *   old state — never as an atomic return to it (R25).
 * - **`deploy` is idempotent for the same target and release**: `docker compose up` reconciles the
 *   service to the requested image, so re-issuing it does not duplicate the effect. That is what makes
 *   a lost acknowledgement recoverable by asking again.
 * - **Unreachable is deferred, not failed.** Anything the provider cannot establish (Docker absent, a
 *   compose failure, an inspect that does not answer) is thrown as a plain error, so the service leaves
 *   the outcome *unknown* and the reconciler resolves it later. A `ProviderRejection` is reserved for a
 *   definite refusal, and this provider never claims one.
 *
 * The release names the image it runs. `ReleaseIdentity.source` is documented as "an immutable origin: a
 * commit SHA, an image digest, a build id", so it is the image reference by default; a deployment whose
 * releases carry something else supplies `imageForRelease`.
 */
export interface DockerComposeProviderOptions {
  /** The compose file describing the staging stack. */
  composeFile: string;
  /** The service in that file that runs the release. Its image is supplied as `RELEASE_IMAGE`. */
  service: string;
  /** The compose project name, so one target's containers never collide with another's. */
  project?: string;
  /**
   * The one environment this stack is. A compose provider drives a single project and service, so it
   * refuses every other target rather than landing a 'production' deploy on the staging stack.
   * Default `staging`.
   */
  environment?: string;
  /** When set, the one project whose deployments this stack serves; other projects are refused. */
  projectId?: string;
  /** `docker` binary; defaults to `docker`. */
  dockerBinary?: string;
  /** An optional behavioural check run inside the container after the health check, as an argv. */
  behaviouralCheck?: readonly string[];
  /**
   * Seconds `deploy` waits for the service's own healthcheck to report healthy
   * (`docker compose up --wait-timeout`). Default 60.
   */
  healthWaitSeconds?: number;
  /** How a release names the image to run. Defaults to `release.source`. */
  imageForRelease?: (release: ReleaseIdentity) => string;
  /** Injected so the provider is testable without a Docker daemon. */
  run?: CommandRunner;
}

export const DEFAULT_COMPOSE_PROJECT = 'buildasaas-staging';
export const DEFAULT_COMPOSE_ENVIRONMENT = 'staging';

/** No compose call is killed sooner than this, whatever the health budget. */
const MIN_RUNNER_TIMEOUT_MS = 120_000;
/** Headroom on top of the health wait for an implicit image pull and container creation. */
const PULL_HEADROOM_SECONDS = 120;

export class DockerComposeProvider implements DeploymentProvider {
  readonly name = 'docker-compose';
  private readonly options: DockerComposeProviderOptions;
  private readonly run: CommandRunner;

  constructor(options: DockerComposeProviderOptions) {
    if (options.composeFile.trim() === '') {
      throw new Error('docker-compose provider: composeFile is required');
    }
    if (options.service.trim() === '') {
      throw new Error('docker-compose provider: service is required');
    }
    const healthWaitSeconds = options.healthWaitSeconds ?? 60;
    if (!Number.isInteger(healthWaitSeconds) || healthWaitSeconds < 1) {
      throw new Error(
        `docker-compose provider: healthWaitSeconds must be a positive integer (got ${String(options.healthWaitSeconds)})`,
      );
    }
    this.options = options;
    // The runner's timeout must outlast the deploy's wait budget. `up --wait` may legitimately block
    // for the whole health timeout *after* an implicit image pull and container creation, so the
    // timeout is the wait budget plus generous pull headroom — and never below the old 120s floor,
    // which a default 60s budget plus a small headroom would otherwise undercut.
    this.run =
      options.run ??
      spawnRunner(
        Math.max(MIN_RUNNER_TIMEOUT_MS, (healthWaitSeconds + PULL_HEADROOM_SECONDS) * 1000),
      );
  }

  capabilities(): ProviderCapabilities {
    // A compose "rollback" is a redeploy of an earlier image, not a traffic switch — stated here so
    // every caller records the weaker guarantee.
    return { rollback: 'redeploy-artifact', idempotentDeploy: true };
  }

  refuseTarget(target: DeploymentTarget): string | null {
    const environment = this.options.environment ?? DEFAULT_COMPOSE_ENVIRONMENT;
    if (target.environment !== environment) {
      return `the docker-compose provider drives the '${environment}' stack only, not '${target.environment}'`;
    }
    if (target.service !== this.options.service) {
      return `the docker-compose provider drives service '${this.options.service}' only, not '${target.service}'`;
    }
    if (this.options.projectId !== undefined && target.projectId !== this.options.projectId) {
      return `the docker-compose provider serves project '${this.options.projectId}' only, not '${target.projectId}'`;
    }
    return null;
  }

  private assertTarget(target: DeploymentTarget): void {
    const refusal = this.refuseTarget(target);
    if (refusal !== null) {
      throw new Error(refusal);
    }
  }

  async deploy(request: DeployRequest): Promise<ProviderDeployment> {
    // Preflight refuses a foreign target first; this keeps the provider safe on its own.
    this.assertTarget(request.target);
    const image = this.imageFor(request.release);
    // `--wait` is load-bearing, not a convenience. `up -d` returns when the container is created, not
    // when its healthcheck has accepted it, and a compose healthcheck that has not run yet reports
    // `starting` — which `health()` cannot tell from a failure. So the verification that follows a
    // deploy recorded `failed` for a release that was merely still starting: a race that is green on a
    // fast local daemon and red on CI (measured 2026-10-12, the CI `deployment` job). Waiting bounds
    // the deploy by the service's own healthcheck instead.
    const up = await this.compose(
      [
        'up',
        '-d',
        '--no-build',
        '--wait',
        '--wait-timeout',
        String(this.options.healthWaitSeconds ?? 60),
        this.options.service,
      ],
      {
        RELEASE_IMAGE: image,
      },
    );
    if (up.exitCode !== 0) {
      // Unknown, not refused: the container may have started and not been reported. Deferring is the
      // only claim the evidence supports.
      throw new Error(
        `docker compose up failed (exit ${String(up.exitCode)}): ${lastLine(up.stderr) || lastLine(up.stdout)}`,
      );
    }
    const containerId = await this.containerId(image);
    if (containerId === null) {
      throw new Error(
        `docker compose reported success but no '${this.options.service}' container is running`,
      );
    }
    return {
      providerDeploymentId: containerId,
      release: request.release,
      ...(await this.endpointOf(containerId).then((endpoint) =>
        endpoint === null ? {} : { endpoint },
      )),
    };
  }

  /**
   * The loopback port the container's published mapping landed on, or `null` when it publishes none.
   *
   * Read from `docker inspect` rather than computed: the compose file asks for an ephemeral host port
   * (`${PRODUCT_PORT:-0}`), so the number is chosen by the daemon and the only honest source is the
   * container's own record. Anything bound to an interface other than loopback is reported as no
   * endpoint at all — this subsystem does not publish model-written code beyond `127.0.0.1`.
   */
  private async endpointOf(containerId: string): Promise<DeploymentEndpoint | null> {
    const published = await this.run([
      this.dockerBinary(),
      'inspect',
      '--format',
      PUBLISHED_FORMAT,
      containerId,
    ]);
    if (published.exitCode !== 0) {
      // A container that ran is still a deployment; not knowing its port means the proxy reports 404
      // for it, which is true ("nothing is reachable through the console"), not a guess.
      return null;
    }
    let ports: unknown;
    try {
      ports = JSON.parse(published.stdout.trim() || '{}');
    } catch {
      return null;
    }
    if (ports === null || typeof ports !== 'object') {
      return null;
    }
    for (const bindings of Object.values(ports as Record<string, unknown>)) {
      if (!Array.isArray(bindings)) {
        continue;
      }
      for (const binding of bindings) {
        if (binding === null || typeof binding !== 'object') {
          continue;
        }
        const { HostIp: hostIp, HostPort: hostPort } = binding as {
          HostIp?: unknown;
          HostPort?: unknown;
        };
        if (typeof hostPort !== 'string' || !/^\d+$/.test(hostPort)) {
          continue;
        }
        // `0.0.0.0` here would be a mapping this subsystem refuses to advertise, even though the
        // container is reachable on loopback too: recording it would license publishing the product.
        if (hostIp !== '127.0.0.1' && hostIp !== '::1' && hostIp !== 'localhost') {
          continue;
        }
        const port = Number(hostPort);
        if (port > 0 && port < 65_536) {
          return { host: '127.0.0.1', port };
        }
      }
    }
    return null;
  }

  async observe(input: ObserveInput): Promise<ProviderObservation> {
    this.assertTarget(input.target);
    const expected = this.imageFor(input.release);
    const containerId = input.providerDeploymentId ?? (await this.containerId(expected));
    if (containerId === null) {
      return {
        kind: 'absent',
        providerDeploymentId: null,
        release: null,
        detail: `no '${this.options.service}' container is running in project '${this.project()}'`,
      };
    }
    const image = await this.runningImage(containerId);
    // Identity is the image's content digest, never the reference string: a mutable tag (`app:v2`)
    // can point at a different image than the one the release names, and echoing the requested
    // digest back would make the identity check pass for the wrong artifact.
    const digests = await this.runningDigests(containerId);
    const wanted = bareDigest(input.release.digest);
    if (image === expected && digests.includes(wanted)) {
      return {
        kind: 'running',
        providerDeploymentId: containerId,
        release: input.release,
        detail: `container ${containerId} is running ${image} at digest ${wanted} (release ${input.release.releaseId})`,
      };
    }
    const observed = digests[0] ?? 'unknown';
    return {
      kind: 'other-release',
      providerDeploymentId: containerId,
      release: observedIdentity(image, observed),
      detail:
        image === expected
          ? `container ${containerId} is running ${image} at digest ${observed}, but the release names digest ${wanted}`
          : `container ${containerId} is running ${image}, expected ${expected}`,
    };
  }

  async health(request: DeployRequest): Promise<ProviderHealth> {
    this.assertTarget(request.target);
    const image = this.imageFor(request.release);
    const containerId = await this.containerId(image);
    if (containerId === null) {
      return {
        healthy: false,
        status: 'unhealthy',
        detail: `no '${this.options.service}' container is running`,
      };
    }
    const state = await this.run([
      this.dockerBinary(),
      'inspect',
      '--format',
      STATE_FORMAT,
      containerId,
    ]);
    if (state.exitCode !== 0) {
      throw new Error(
        `docker inspect failed (exit ${String(state.exitCode)}): ${lastLine(state.stderr)}`,
      );
    }
    const status = state.stdout.trim();
    // `starting` is a healthcheck that has not reported yet — indeterminate, not a failure. Reporting
    // it as `unhealthy` is what recorded a booting container as a FAILED deployment (the race fixed on
    // 2026-10-12): "unknown != failed".
    if (status === 'starting') {
      return {
        healthy: false,
        status: 'unknown',
        detail: `container ${containerId} is starting; its healthcheck has not reported yet`,
      };
    }
    const up = status === 'healthy' || status === 'running';
    if (!up) {
      return {
        healthy: false,
        status: 'unhealthy',
        detail: `container ${containerId} is ${status}`,
      };
    }
    const check = this.options.behaviouralCheck;
    if (check === undefined) {
      return {
        healthy: true,
        status: 'healthy',
        detail: `container ${containerId} is ${status} (no behavioural check configured)`,
      };
    }
    const ran = await this.compose(['exec', '-T', this.options.service, ...check], {
      RELEASE_IMAGE: image,
    });
    return ran.exitCode === 0
      ? {
          healthy: true,
          status: 'healthy',
          detail: `container ${containerId} is ${status}; behavioural check passed`,
        }
      : {
          healthy: false,
          status: 'unhealthy',
          detail: `behavioural check failed: ${lastLine(ran.stderr) || lastLine(ran.stdout)}`,
        };
  }

  /**
   * The provider's declared rollback is `redeploy-artifact`, so the service calls `deploy` for it. This
   * is the same operation, spelled out: re-applying an immutable image is a new deployment that reaches
   * the old state, and it is named that way rather than as an atomic rollback.
   */
  rollback(request: DeployRequest): Promise<ProviderDeployment> {
    return this.deploy(request);
  }

  private project(): string {
    return this.options.project ?? DEFAULT_COMPOSE_PROJECT;
  }

  private dockerBinary(): string {
    return this.options.dockerBinary ?? 'docker';
  }

  private imageFor(release: ReleaseIdentity): string {
    return this.options.imageForRelease?.(release) ?? release.source;
  }

  private compose(args: readonly string[], env?: Record<string, string>): Promise<CommandResult> {
    return this.run(
      [
        this.dockerBinary(),
        'compose',
        '-f',
        this.options.composeFile,
        '-p',
        this.project(),
        ...args,
      ],
      env,
    );
  }

  /**
   * The running container's id, or `null` when the service is not up. `image` is passed on every
   * compose invocation because the file is release-agnostic — it references `${RELEASE_IMAGE}` — so
   * compose cannot even validate the project without it.
   */
  private async containerId(image: string): Promise<string | null> {
    const listed = await this.compose(['ps', '-q', this.options.service], { RELEASE_IMAGE: image });
    if (listed.exitCode !== 0) {
      // Compose is unreachable or the file is unusable: an exception, not an observation.
      throw new Error(
        `docker compose ps failed (exit ${String(listed.exitCode)}): ${lastLine(listed.stderr)}`,
      );
    }
    const id = listed.stdout.trim().split('\n')[0]?.trim() ?? '';
    return id === '' ? null : id;
  }

  /**
   * Every content digest the running container's image is known by: its image id and its registry
   * (repo) digests, all without the `sha256:` prefix.
   */
  private async runningDigests(containerId: string): Promise<string[]> {
    const id = await this.run([
      this.dockerBinary(),
      'inspect',
      '--format',
      '{{.Image}}',
      containerId,
    ]);
    if (id.exitCode !== 0) {
      throw new Error(
        `docker inspect failed (exit ${String(id.exitCode)}): ${lastLine(id.stderr)}`,
      );
    }
    const imageId = id.stdout.trim();
    const repo = await this.run([
      this.dockerBinary(),
      'image',
      'inspect',
      '--format',
      '{{json .RepoDigests}}',
      imageId,
    ]);
    if (repo.exitCode !== 0) {
      throw new Error(
        `docker image inspect failed (exit ${String(repo.exitCode)}): ${lastLine(repo.stderr)}`,
      );
    }
    let repoDigests: unknown;
    try {
      repoDigests = JSON.parse(repo.stdout.trim() || '[]');
    } catch {
      throw new Error(
        `docker image inspect returned unparseable RepoDigests: ${lastLine(repo.stdout)}`,
      );
    }
    const fromRepo = Array.isArray(repoDigests)
      ? repoDigests
          .filter((entry): entry is string => typeof entry === 'string' && entry.includes('@'))
          .map((entry) => bareDigest(entry.slice(entry.indexOf('@') + 1)))
      : [];
    return [bareDigest(imageId), ...fromRepo].filter((digest) => digest !== '');
  }

  private async runningImage(containerId: string): Promise<string> {
    const inspected = await this.run([
      this.dockerBinary(),
      'inspect',
      '--format',
      '{{.Config.Image}}',
      containerId,
    ]);
    if (inspected.exitCode !== 0) {
      throw new Error(
        `docker inspect failed (exit ${String(inspected.exitCode)}): ${lastLine(inspected.stderr)}`,
      );
    }
    return inspected.stdout.trim();
  }
}

const STATE_FORMAT = '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}';

/** The container's published port bindings, as JSON: `{"3000/tcp":[{"HostIp":"127.0.0.1","HostPort":"54231"}]}`. */
const PUBLISHED_FORMAT = '{{json .NetworkSettings.Ports}}';

/** The identity of a release that was observed but not requested. Its digest is the running image's. */
/** A digest without its algorithm prefix, so `sha256:abc` and `abc` compare equal. */
function bareDigest(digest: string): string {
  return digest.trim().replace(/^sha256:/, '');
}

function observedIdentity(image: string, digest: string): ReleaseIdentity {
  return {
    releaseId: image,
    artifactId: image,
    digest,
    source: image,
    verification: { passed: true, reference: 'provider: observed running image' },
  };
}
