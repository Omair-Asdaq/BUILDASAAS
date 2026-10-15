import { ProviderRejection } from './errors.js';
import type {
  DeployRequest,
  DeploymentProvider,
  ObserveInput,
  ProviderCapabilities,
  ProviderDeployment,
  ProviderHealth,
  ProviderObservation,
} from './provider.js';
import type { ReleaseIdentity } from './types.js';

/**
 * How a simulated `deploy`/`rollback` answers.
 *
 * The four cases are the failure modes Phase 16 asks for, and they differ in the only way that
 * matters to this subsystem — whether the environment changed:
 *  - `ok`        — the change happened and the provider said so.
 *  - `reject`    — the provider said no; nothing changed.
 *  - `timeout`   — no answer, and nothing changed.
 *  - `lost-ack`  — **the change happened and the answer was lost.** This is Example 3, and it is the
 *                  case that a subsystem which equated "no answer" with "failed" would get wrong by
 *                  re-deploying.
 */
export type SimulatedOutcome = 'ok' | 'reject' | 'timeout' | 'lost-ack';

export interface SimulatedProviderOptions {
  name?: string;
  capabilities?: Partial<ProviderCapabilities>;
  /** Answers for successive `deploy` calls; the last entry repeats. Defaults to `['ok']`. */
  deploy?: SimulatedOutcome[];
  /** Answer for `rollback`. Defaults to `ok`. */
  rollback?: SimulatedOutcome;
  /** `auto` reports what the provider actually applied; the others force an answer. */
  observe?: 'auto' | 'running' | 'absent' | 'unknown' | 'other-release' | 'throw';
  health?: 'healthy' | 'unhealthy' | 'throw';
}

/**
 * A deployment provider that changes nothing outside its own memory.
 *
 * It exists for two reasons: the subsystem needs to be testable without a deployment mechanism, and a
 * deployment needs to be able to run the whole lifecycle as a dry run. It is **not** a deployment
 * mechanism: it changes nothing outside its own memory. `DockerComposeProvider` is the real one
 * (`docs/DEPLOYMENT.md` §7.1); this stays as the deterministic double the suites and dry runs use.
 *
 * It still models the properties the subsystem depends on, which is what makes it useful: it applies
 * changes only when the outcome says it did, so `observe` reports the truth after a `lost-ack`.
 */
export class SimulatedDeploymentProvider implements DeploymentProvider {
  readonly name: string;
  private readonly options: SimulatedProviderOptions;
  private readonly deployCalls: DeployRequest[] = [];
  private readonly rollbackCalls: DeployRequest[] = [];
  /**
   * The single most-recently applied state. One field, not one per verb: `observe` must answer about
   * whatever is actually in place now, so a later rollback supersedes an earlier deploy (and vice
   * versa). Two fields made `deploy` always win regardless of order.
   */
  private lastApplied: { providerDeploymentId: string; release: ProviderDeployment['release'] } | null = null;
  private sequence = 0;

  constructor(options: SimulatedProviderOptions = {}) {
    this.options = options;
    this.name = options.name ?? 'simulated';
  }

  capabilities(): ProviderCapabilities {
    return {
      rollback: this.options.capabilities?.rollback ?? 'traffic-switch',
      idempotentDeploy: this.options.capabilities?.idempotentDeploy ?? true,
    };
  }

  /** What the provider was actually asked to do — the evidence that it was asked once, or twice. */
  calls(): { deploy: readonly DeployRequest[]; rollback: readonly DeployRequest[] } {
    return { deploy: this.deployCalls, rollback: this.rollbackCalls };
  }

  deploy(request: DeployRequest): Promise<ProviderDeployment> {
    this.deployCalls.push(request);
    return this.answer(this.nextDeployOutcome(), request, (applied) => {
      this.lastApplied = applied;
    });
  }

  rollback(request: DeployRequest): Promise<ProviderDeployment> {
    this.rollbackCalls.push(request);
    return this.answer(this.options.rollback ?? 'ok', request, (applied) => {
      this.lastApplied = applied;
    });
  }

  observe(input: ObserveInput): Promise<ProviderObservation> {
    const mode = this.options.observe ?? 'auto';
    if (mode === 'throw') {
      return Promise.reject(new Error('simulated provider is unreachable'));
    }
    if (mode === 'unknown') {
      return Promise.resolve({
        kind: 'unknown',
        providerDeploymentId: input.providerDeploymentId,
        release: null,
        detail: 'the provider does not know',
      });
    }
    if (mode === 'absent') {
      return Promise.resolve({
        kind: 'absent',
        providerDeploymentId: null,
        release: null,
        detail: 'no such deployment',
      });
    }
    // A null handle means the handle was lost, not that there is nothing to look at: this provider
    // answers about whatever it applied, which is what makes a lost acknowledgement recoverable.
    const known = this.lastApplied;
    if (mode === 'running') {
      if (known === null) {
        return Promise.resolve(absent());
      }
      return Promise.resolve({
        kind: 'running',
        providerDeploymentId: known.providerDeploymentId,
        release: known.release,
        detail: 'reported running',
      });
    }
    if (mode === 'other-release') {
      // A genuinely distinct identity, never the release this provider just applied: falling back to
      // the applied release made `other-release` indistinguishable from `running` (always a success).
      const base = known?.release ?? input.release;
      return Promise.resolve({
        kind: 'other-release',
        providerDeploymentId: known?.providerDeploymentId ?? null,
        release: otherIdentity(base),
        detail: 'reported a different release',
      });
    }
    if (known === null) {
      return Promise.resolve(absent());
    }
    return Promise.resolve({
      kind: 'running',
      providerDeploymentId: known.providerDeploymentId,
      release: known.release,
      detail: 'the simulated provider applied this deployment',
    });
  }

  health(request: DeployRequest): Promise<ProviderHealth> {
    const mode = this.options.health ?? 'healthy';
    if (mode === 'throw') {
      return Promise.reject(new Error('simulated health check is unresponsive'));
    }
    return Promise.resolve({
      healthy: mode === 'healthy',
      status: mode === 'healthy' ? 'healthy' : 'unhealthy',
      detail: mode === 'healthy' ? `${request.target.service} is healthy` : `${request.target.service} is unhealthy`,
    });
  }

  private nextDeployOutcome(): SimulatedOutcome {
    const sequence = this.options.deploy ?? ['ok'];
    const index = Math.min(this.sequence, sequence.length - 1);
    this.sequence += 1;
    return sequence[index] ?? 'ok';
  }

  /**
   * Answers as a **rejected promise**, not a synchronous throw, so the simulation matches how a real
   * provider fails: the caller's `try`/`catch` around an `await` sees the same thing either way, but a
   * synchronous throw would not behave like one.
   */
  private answer(
    outcome: SimulatedOutcome,
    request: DeployRequest,
    remember: (applied: { providerDeploymentId: string; release: DeployRequest['release'] }) => void,
  ): Promise<ProviderDeployment> {
    const applied = {
      providerDeploymentId: `sim-${request.deploymentId}-${this.deployCalls.length + this.rollbackCalls.length}`,
      release: request.release,
    };
    switch (outcome) {
      case 'ok':
        remember(applied);
        return Promise.resolve(applied);
      case 'reject':
        return Promise.reject(new ProviderRejection('the simulated provider refused the request'));
      case 'timeout':
        // Nothing was applied, and the caller cannot tell that from the response.
        return Promise.reject(new Error('the simulated provider timed out'));
      case 'lost-ack':
        // The change happened; the answer did not get back.
        remember(applied);
        return Promise.reject(new Error('the connection was lost before the provider answered'));
    }
  }
}

function absent(): ProviderObservation {
  return {
    kind: 'absent',
    providerDeploymentId: null,
    release: null,
    detail: 'no such deployment',
  };
}

/**
 * A release identity that is genuinely distinct from the one given: a different id, source and digest
 * (the digest is what identity is compared by), so `other-release` is never mistaken for a success.
 */
function otherIdentity(release: ReleaseIdentity): ReleaseIdentity {
  return {
    releaseId: `${release.releaseId}-other`,
    artifactId: `${release.artifactId}-other`,
    digest: release.digest === 'f'.repeat(64) ? 'e'.repeat(64) : 'f'.repeat(64),
    source: `${release.source}-other`,
    verification: release.verification,
  };
}
