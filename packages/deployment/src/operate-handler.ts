import { StageOutcome } from '@buildasaas/runtime';
import type { EventSink, StageContext, StageHandler } from '@buildasaas/runtime';
import type { AlertSink } from '@buildasaas/observability';

import type { DeploymentProvider, ProviderHealth } from './provider.js';
import type { DeploymentRecord, DeploymentStore } from './types.js';

/**
 * The Operate stage — the step that was missing between a verified deploy and the remediation loop.
 *
 * Deploy ends with a release the provider confirmed by digest. Nothing then watched it, so the loop's
 * `deployment.outcome` diagnosis rule could only ever fire from a deploy that failed inside its own
 * stage. This stage asks the provider whether the release it deployed is still healthy, and when it is
 * not, raises the same `deployment.outcome` alert the remediation loop reads — closing
 * Deploy → Operate → Improve without a second monitoring stack.
 *
 * It reports what the provider said, in three states: healthy is a pass, unhealthy raises an alert and
 * fails the stage, and unknown fails the stage as unresolved — a probe that could not reach the provider
 * is not evidence the release is well.
 */
export interface OperateStageOptions {
  deployments: Pick<DeploymentStore, 'get'>;
  provider: Pick<DeploymentProvider, 'health'>;
  /** Where an unhealthy release is announced; the worker's `eventLogAlertSink`. */
  alerts: AlertSink;
  /** For the audit line: what was probed, and what the provider answered. */
  events?: EventSink;
  /** The stage keys to register; default `['operate']`. */
  stages?: readonly string[];
  actor?: string;
}

/** The stage name the operate handler registers by default. */
export const OPERATE_STAGE = 'operate';

function recordOf(context: StageContext): { deploymentId: string; projectId?: string } | null {
  const deploymentId = context.params.deploymentId;
  if (typeof deploymentId !== 'string' || deploymentId.trim() === '') {
    return null;
  }
  const projectId = context.params.projectId;
  return {
    deploymentId: deploymentId.trim(),
    ...(typeof projectId === 'string' && projectId.trim() !== '' ? { projectId: projectId.trim() } : {}),
  };
}

function describeHealth(deploymentId: string, health: ProviderHealth): string {
  return `deployment ${deploymentId}: provider reports '${health.status}' — ${health.detail}`;
}

/**
 * Build the operate handler(s). A stage with no `deploymentId` is refused rather than guessed at: there
 * is no "the deployment" to poll, and polling the wrong release is worse than not polling.
 */
export function operateStageHandlers(options: OperateStageOptions): Record<string, StageHandler> {
  const handler: StageHandler = {
    async run(context: StageContext): Promise<{ detail: string }> {
      const identified = recordOf(context);
      if (identified === null) {
        throw new StageOutcome(
          'failed',
          `operate stage '${context.stageKey}': no deploymentId in the stage params, so there is no release to observe`,
        );
      }
      const record = await options.deployments.get(
        identified.deploymentId,
        ...(identified.projectId === undefined ? [] : [identified.projectId]),
      );
      if (record === null) {
        throw new StageOutcome(
          'failed',
          `operate stage '${context.stageKey}': no deployment record '${identified.deploymentId}'`,
        );
      }
      let health: ProviderHealth;
      try {
        health = await options.provider.health(healthRequestOf(record));
      } catch (error) {
        const detail = `the provider could not be asked about deployment ${record.deploymentId}: ${
          error instanceof Error ? error.message : String(error)
        }`;
        await options.events?.append({
          actor: options.actor ?? 'system:operate',
          type: 'deployment.observe_failed',
          payload: { deploymentId: record.deploymentId, detail },
        });
        throw new StageOutcome('unresolved', detail);
      }

      const detail = describeHealth(record.deploymentId, health);
      await options.events?.append({
        actor: options.actor ?? 'system:operate',
        type: 'deployment.observed',
        payload: { deploymentId: record.deploymentId, status: health.status, detail: health.detail },
      });
      if (health.status === 'healthy') {
        return { detail };
      }
      if (health.status === 'unknown') {
        throw new StageOutcome('unresolved', `${detail} — an unproven health check is not a pass`);
      }
      // Unhealthy: raise the alert the remediation loop diagnoses as a rollback.
      try {
        await options.alerts.raise({
          rule: 'deployment.outcome',
          severity: 'critical',
          message: detail,
          runId: record.runId ?? context.runId,
        });
      } catch (error) {
        throw new StageOutcome(
          'failed',
          `${detail}; the alert could not be raised (${error instanceof Error ? error.message : String(error)})`,
        );
      }
      throw new StageOutcome('failed', `${detail}; a deployment.outcome alert was raised for remediation`);
    },
  };
  return Object.fromEntries((options.stages ?? [OPERATE_STAGE]).map((stage) => [stage, handler]));
}

/**
 * What a provider's `health` needs: the target and the release. A deployment record carries both, so the
 * probe asks about the release this run actually shipped, not whatever happens to be running.
 */
function healthRequestOf(record: DeploymentRecord): Parameters<DeploymentProvider['health']>[0] {
  return { deploymentId: record.deploymentId, target: record.target, release: record.release };
}
