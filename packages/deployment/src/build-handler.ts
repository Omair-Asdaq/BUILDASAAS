import { StageOutcome } from '@buildasaas/runtime';
import type { ArtifactStore, StageContext, StageHandler } from '@buildasaas/runtime';

import { ImageBuildFailed, ImageBuildIndeterminate } from './image-builder.js';
import type { ImageBuilder } from './image-builder.js';
import { ENVIRONMENTS } from './types.js';

export interface ImageBuildHandlerOptions {
  builder: ImageBuilder;
  /** The run's reviewed workspace; injected so this package does not reach into the worker. */
  workspaceFor: (runId: string) => string;
  /** The run's artifact store, which holds the review verdict and receives the image record. */
  artifactsForRun: (runId: string) => ArtifactStore;
  /** Stage names that build an image, e.g. `build-image`. */
  stages: string[];
}

function requireString(context: StageContext, field: string): string {
  const value = context.params[field];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new StageOutcome('failed', `build stage '${context.stageKey}': '${field}' is required`);
  }
  return value.trim();
}

/**
 * The run whose workspace and review this build packages.
 *
 * Absent, it is the run the stage belongs to — the ordinary case, where a run builds its own work.
 * Present (`params.sourceRun`), the stage packages **that** run's reviewed workspace while recording the
 * image on its own run. That is what makes "deploy the product run X built" a request that names X rather
 * than one that re-runs X: the review verdict and the workspace still come from X, so the same refusal
 * (no accepted, independent review → nothing built) applies to X's work and not to a run that produced
 * nothing.
 *
 * It is not a grant of anything: nothing about X's state is trusted here beyond its recorded artifacts,
 * and the deploy stage that follows still needs policy, the environment capability and an approval.
 */
function sourceRunOf(context: StageContext): string {
  const value = context.params.sourceRun;
  if (value === undefined) {
    return context.runId;
  }
  if (typeof value !== 'string' || value.trim() === '') {
    throw new StageOutcome(
      'failed',
      `build stage '${context.stageKey}': 'sourceRun' must be a non-empty run id when set`,
    );
  }
  return value.trim();
}

/**
 * The build stage: package a run's **reviewed** workspace into an immutable image and record the
 * identity. It refuses before the Docker call when the review is absent, rejected, or not
 * independent, so an image can never be built from work the system did not accept.
 */
export function imageBuildStageHandlers(
  options: ImageBuildHandlerOptions,
): Record<string, StageHandler> {
  const handler: StageHandler = {
    async run(context: StageContext): Promise<{ detail: string }> {
      const projectId = requireString(context, 'projectId');
      const service = requireString(context, 'service');
      const environment = requireString(context, 'environment');
      if (!(ENVIRONMENTS as readonly string[]).includes(environment)) {
        throw new StageOutcome(
          'failed',
          `build stage '${context.stageKey}': unknown environment '${environment}'`,
        );
      }
      const sourceRun = sourceRunOf(context);
      const artifacts = options.artifactsForRun(sourceRun);
      const verification = await artifacts.latest(sourceRun, 'verification');
      if (verification === null) {
        throw new StageOutcome(
          'failed',
          `build stage '${context.stageKey}': no verification artifact exists; nothing reviewed, nothing built`,
        );
      }
      if (!verification.accepted || !verification.independent) {
        throw new StageOutcome(
          'failed',
          `build stage '${context.stageKey}': the review did not accept the work independently (accepted=${String(verification.accepted)}, independent=${String(verification.independent)})`,
        );
      }

      let built;
      try {
        built = await options.builder.build({
          runId: sourceRun,
          workspacePath: options.workspaceFor(sourceRun),
          target: { projectId, service, environment },
          verification: {
            accepted: verification.accepted,
            independent: verification.independent,
            reference: verification.upstream,
          },
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        if (error instanceof ImageBuildFailed) {
          throw new StageOutcome('failed', `build stage '${context.stageKey}': ${reason}`);
        }
        if (error instanceof ImageBuildIndeterminate) {
          throw new StageOutcome('unresolved', `build stage '${context.stageKey}': ${reason}`);
        }
        throw new StageOutcome(
          'unresolved',
          `build stage '${context.stageKey}': the builder failed without a definite result: ${reason}`,
        );
      }

      // The image is recorded on **this** run, even when the work came from another one: the deploy
      // stage that follows reads `fromRun` from its own run's artifacts, so a build that filed its
      // result under the source run would be invisible to the deploy it was made for.
      await options.artifactsForRun(context.runId).append(context.runId, {
        kind: 'image',
        v: 1,
        imageRef: built.imageRef,
        digest: built.digest,
        contextDigest: built.contextDigest,
        releaseId: built.releaseId,
        target: { projectId, service, environment },
        verificationRef: `review:${verification.upstream}`,
        upstream: verification.upstream,
      });

      return {
        detail: `built ${built.imageRef} (sha256:${built.digest.slice(0, 12)})${sourceRun === context.runId ? '' : ` from run '${sourceRun}'`}; context ${built.contextDigest.slice(0, 12)}`,
      };
    },
  };
  return Object.fromEntries(options.stages.map((stage) => [stage, handler]));
}
