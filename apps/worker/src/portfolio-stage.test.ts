import { describe, expect, it } from 'vitest';
import { Tracer } from '@buildasaas/observability';
import type { StageOutcome } from '@buildasaas/runtime';

import { PORTFOLIO_RECORDED_EVENT, PORTFOLIO_STAGE, portfolioStageHandlers } from './portfolio-stage.js';

function context(params: Record<string, unknown> = {}): Parameters<ReturnType<typeof portfolioStageHandlers>[string]['run']>[0] {
  return {
    runId: 'run-p',
    stageKey: PORTFOLIO_STAGE,
    params,
    span: new Tracer().startTrace('run-p').root(PORTFOLIO_STAGE),
  };
}

function harness(opts: {
  status?: string | null;
  deployments?: {
    deploymentId: string;
    state: string;
    target: { environment: string; service: string };
    release: { digest: string };
    verification: { outcome: string } | null;
  }[];
}) {
  const events: { type: string; payload: unknown }[] = [];
  return {
    events,
    handlers: portfolioStageHandlers({
      runStatus: () => Promise.resolve(opts.status ?? null),
      deployments: { listByRun: () => Promise.resolve(opts.deployments ?? []) },
      events: {
        append: (event) => {
          events.push({ type: event.type, payload: event.payload });
          return Promise.resolve({ seq: events.length, hash: 'h' });
        },
      },
    }),
  };
}

describe('the portfolio stage', () => {
  it('expands when a verified deployment is recorded, and writes the decision with backbone links', async () => {
    const { handlers, events } = harness({
      status: 'succeeded',
      deployments: [
        {
          deploymentId: 'dep-1',
          state: 'succeeded',
          target: { environment: 'staging', service: 'web' },
          release: { digest: 'a'.repeat(64) },
          verification: { outcome: 'verified' },
        },
      ],
    });
    const detail = await handlers[PORTFOLIO_STAGE]!.run(
      context({ productId: 'p-1', requirementIds: ['p-1:req-1', 'p-1:req-2'] }),
    );
    expect(detail.detail).toContain('Portfolio decision for p-1: expand');
    expect(detail.detail).toContain('verified healthy in staging/web');
    expect(detail.detail).toContain('backbone link(s)');
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe(PORTFOLIO_RECORDED_EVENT);
    const payload = events[0]?.payload as { decision: { action: string }; traceLinks: unknown[] };
    expect(payload.decision.action).toBe('expand');
    // Two requirements × the 5-hop backbone.
    expect(payload.traceLinks).toHaveLength(10);
  });

  it('maintains when the run succeeded but no verified deployment exists', async () => {
    const { handlers } = harness({ status: 'succeeded', deployments: [] });
    const detail = await handlers[PORTFOLIO_STAGE]!.run(context({}));
    expect(detail.detail).toContain('maintain');
    expect(detail.detail).toContain('no verified deployment is recorded');
  });

  it('maintains when the run did not succeed, naming the outcome', async () => {
    const { handlers } = harness({ status: 'failed', deployments: [] });
    const detail = await handlers[PORTFOLIO_STAGE]!.run(context({}));
    expect(detail.detail).toContain('maintain');
    expect(detail.detail).toContain('run failed');
  });

  it('is unresolved when neither a status nor a deployment record is readable', async () => {
    const { handlers } = harness({ status: null, deployments: [] });
    const error = await handlers[PORTFOLIO_STAGE]!
      .run(context({}))
      .then(() => null)
      .catch((caught: unknown) => caught);
    expect((error as StageOutcome).outcome).toBe('unresolved');
    expect((error as StageOutcome).message).toMatch(/no portfolio decision can be made/);
  });
});
