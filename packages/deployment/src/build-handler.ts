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
      const artifacts = options.artifactsForRun(context.runId);
      const verification = await artifacts.latest(context.runId, 'verification');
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
          runId: context.runId,
          workspacePath: options.workspaceFor(context.runId),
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

      await artifacts.append(context.runId, {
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
        detail: `built ${built.imageRef} (sha256:${built.digest.slice(0, 12)}); context ${built.contextDigest.slice(0, 12)}`,
      };
    },
  };
  return Object.fromEntries(options.stages.map((stage) => [stage, handler]));
}
