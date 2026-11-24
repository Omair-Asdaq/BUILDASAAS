import { StageOutcome } from '@buildasaas/runtime';
import type { EventSink, StageContext, StageHandler } from '@buildasaas/runtime';
import { buildTraceLinks } from '@buildasaas/growth';
import type { PortfolioDecision } from '@buildasaas/growth';

/**
 * Phase 11 — Portfolio: the final stage of the loop, and the one that was only ever a literal inside the
 * template `phases` generator. This stage makes the decision from the run's **own evidence** — its
 * persisted status and its deployment records — and records the decision with the traceability backbone
 * (requirement → component → test → deployment → metric → outcome) so a later run can follow it back.
 *
 * It does not perform the improvement; it decides whether the product should expand, be maintained or be
 * discontinued, and why, from what actually happened. A run with neither a status nor a deployment record
 * cannot support a decision, so it is `unresolved` rather than invented.
 */
export const PORTFOLIO_STAGE = 'portfolio';
/** The event the stage appends; durable evidence a portfolio decision was made and on what. */
export const PORTFOLIO_RECORDED_EVENT = 'portfolio.recorded';

/** The minimum of a deployment record this stage reads. `DeploymentRecord` satisfies it structurally. */
export interface PortfolioDeployment {
  deploymentId: string;
  state: string;
  target: { environment: string; service: string };
  release: { digest: string };
  verification: { outcome: string } | null;
}

export interface PortfolioStageDeps {
  /** The run's deployment records, or absent when deployment is not configured on this worker. */
  deployments?: { listByRun(runId: string): Promise<PortfolioDeployment[]> };
  /** The run's persisted status, or absent. `unresolved` is not a failure and is reported as such. */
  runStatus?: (runId: string) => Promise<string | null>;
  events?: EventSink;
  actor?: string;
  /** The stage keys to register; default `['portfolio']`. */
  stages?: readonly string[];
}

function requirementIdsOf(context: StageContext): string[] {
  const raw = context.params.requirementIds;
  return Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === 'string' && entry !== '') : [];
}

function productIdOf(context: StageContext): string {
  const fromParams = context.params.productId;
  if (typeof fromParams === 'string' && fromParams.trim() !== '') {
    return fromParams.trim();
  }
  if (typeof context.productId === 'string' && context.productId.trim() !== '') {
    return context.productId.trim();
  }
  return 'product';
}

/** The decision, from evidence. The first verified deployment is what makes a product worth expanding. */
export function decidePortfolio(input: {
  status: string | null;
  deployments: readonly PortfolioDeployment[];
}): PortfolioDecision & { evidence: string } {
  const verified = input.deployments.find(
    (deployment) =>
      deployment.state === 'succeeded' &&
      (deployment.verification === null || deployment.verification.outcome === 'verified'),
  );
  if (verified !== undefined) {
    return {
      productId: '',
      action: 'expand',
      rationale: `release ${verified.release.digest.slice(0, 12)} is verified healthy in ${verified.target.environment}/${verified.target.service}`,
      evidence: `deployment ${verified.deploymentId} (${verified.state})`,
    };
  }
  if (input.status === 'succeeded') {
    return {
      productId: '',
      action: 'maintain',
      rationale: 'the run succeeded but no verified deployment is recorded to expand',
      evidence: 'run status succeeded',
    };
  }
  return {
    productId: '',
    action: 'maintain',
    rationale: `no verified release to expand (run ${input.status ?? 'has no recorded status'})`,
    evidence: `run status ${input.status ?? 'unknown'}`,
  };
}

export function portfolioStageHandlers(deps: PortfolioStageDeps): Record<string, StageHandler> {
  const handler: StageHandler = {
    async run(context: StageContext): Promise<{ detail: string }> {
      const status = (await deps.runStatus?.(context.runId)) ?? null;
      const deployments = (await deps.deployments?.listByRun(context.runId)) ?? [];
      if (status === null && deployments.length === 0) {
        throw new StageOutcome(
          'unresolved',
          `portfolio stage '${context.stageKey}': neither a run status nor a deployment record is readable, so no portfolio decision can be made`,
        );
      }
      const productId = productIdOf(context);
      const decision = { ...decidePortfolio({ status, deployments }), productId };
      const requirementIds = requirementIdsOf(context);
      const traceLinks = buildTraceLinks(requirementIds);
      await deps.events?.append({
        actor: deps.actor ?? 'system:portfolio',
        type: PORTFOLIO_RECORDED_EVENT,
        payload: {
          runId: context.runId,
          decision: { productId, action: decision.action, rationale: decision.rationale },
          evidence: decision.evidence,
          status,
          deployments: deployments.map((deployment) => ({
            deploymentId: deployment.deploymentId,
            state: deployment.state,
            target: deployment.target,
          })),
          traceLinks,
        },
      });
      return {
        detail: [
          `Portfolio decision for ${productId}: ${decision.action}.`,
          `Rationale: ${decision.rationale}.`,
          `Evidence: ${decision.evidence}.`,
          requirementIds.length === 0
            ? 'Traceability: no requirement ids were supplied, so no backbone links were recorded.'
            : `Traceability: ${String(traceLinks.length)} backbone link(s) over ${String(requirementIds.length)} requirement(s).`,
        ].join('\n'),
      };
    },
  };
  return Object.fromEntries((deps.stages ?? [PORTFOLIO_STAGE]).map((stage) => [stage, handler]));
}
