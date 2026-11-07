import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';

const RUN_ID = 'run-demo';

interface State {
  projectId: string;
  decided: boolean;
}

function run(state: State) {
  return {
    runId: RUN_ID,
    kind: 'product',
    actor: 'operator',
    productId: state.projectId,
    status: 'succeeded',
    attempt: 1,
    reason: null,
    requestedAt: '2026-10-26T18:00:00.000Z',
    startedAt: '2026-10-26T18:00:02.000Z',
    finishedAt: '2026-10-26T18:03:20.000Z',
  };
}

function events(): unknown[] {
  const at = (seconds: number): string => new Date(Date.UTC(2026, 9, 26, 18, 0, seconds)).toISOString();
  return [
    {
      seq: 1,
      actor: 'worker',
      type: 'run.started',
      payload: { runId: RUN_ID },
      at: at(1),
    },
    {
      seq: 2,
      actor: 'worker',
      type: 'model.usage',
      payload: {
        stage: 'plan',
        role: 'coder',
        specialist: 'planner',
        provider: 'openai',
        model: 'gpt-4.1',
        tokensIn: 8_200,
        cachedTokensIn: 6_100,
        tokensOut: 1_400,
        reasoningTokens: 400,
        costUsd: 0.12,
        latencyMs: 3_200,
      },
      at: at(12),
    },
    {
      seq: 3,
      actor: 'worker',
      type: 'model.usage',
      payload: {
        stage: 'code',
        role: 'coder',
        specialist: 'coder',
        provider: 'openai',
        model: 'gpt-4.1',
        tokensIn: 16_400,
        cachedTokensIn: 11_000,
        tokensOut: 5_600,
        reasoningTokens: 2_100,
        costUsd: 0.38,
        latencyMs: 18_400,
      },
      at: at(42),
    },
    {
      seq: 4,
      actor: 'worker',
      type: 'model.usage',
      payload: {
        stage: 'review',
        role: 'reviewer',
        specialist: 'reviewer',
        provider: 'anthropic',
        model: 'claude-sonnet',
        tokensIn: 5_100,
        cachedTokensIn: 2_000,
        tokensOut: 900,
        reasoningTokens: null,
        costUsd: 0.09,
        latencyMs: 4_100,
      },
      at: at(70),
    },
    {
      seq: 5,
      actor: 'worker',
      type: 'orchestration.outcome',
      payload: {
        runId: RUN_ID,
        routerVersion: 'router@1',
        contextPolicy: 'adaptive',
        profile: {
          files: 6,
          lines: 420,
          interfaces: 2,
          hasVisibleTests: true,
          ambiguity: 0,
          removesSafeguard: false,
          dataDeletion: false,
          conflictsRuleDoc: false,
          security: false,
        },
        decision: {
          routerVersion: 'router@1',
          strategy: 'checked',
          insert: { qa: true, planCritique: false, review: true },
          maxRevisions: 3,
          reasons: ['the task names src/', 'the repository has visible tests'],
        },
        finalStrategy: 'reviewed',
        escalations: [
          {
            from: 'checked',
            to: 'reviewed',
            trigger: 'checks-failed',
            attempt: 1,
            detail: 'the first candidate failed the type check',
          },
        ],
        anomalies: [],
        stopReason: null,
        stagesRun: ['plan', 'code', 'test', 'review'],
        revisionsUsed: 1,
        costUsd: 0.59,
        wallClockMs: 198_000,
        outcome: 'succeeded',
        correct: null,
        failureCause: null,
        qaRan: true,
        qaCaught: 0,
        reviewed: true,
        reviewerBlocks: 0,
        split: 'dev',
      },
      at: at(200),
    },
    {
      seq: 6,
      actor: 'worker',
      type: 'run.succeeded',
      payload: { runId: RUN_ID },
      at: at(200),
    },
  ];
}

function approvals(state: State): unknown[] {
  return [
    {
      id: 'ap-demo',
      runId: RUN_ID,
      stageId: 'code',
      gateKey: 'agent_path.revision_exhausted',
      operations: [
        'accept the last candidate of run run-demo despite failing checks or review after 3 revisions',
      ],
      requiredRoles: ['operator'],
      raisedAt: Date.UTC(2026, 9, 26, 18, 2, 0),
      decidedAt: state.decided ? Date.UTC(2026, 9, 26, 18, 2, 30) : null,
      outcome: state.decided ? 'approved' : null,
      actor: state.decided ? 'operator' : null,
      role: state.decided ? 'operator' : null,
      rationale: state.decided ? 'reviewed the failing test output' : null,
      latencyMs: state.decided ? 30_000 : null,
    },
  ];
}

function send(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) });
  response.end(text);
}

export interface ControlFixture {
  port: number;
  runId: string;
  setProjectId(projectId: string): void;
  setDecided(): void;
  close(): Promise<void>;
}

export async function startControlFixture(): Promise<ControlFixture> {
  const state: State = { projectId: 'p-demo', decided: false };
  const server: Server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;
    if (request.method === 'GET' && path === '/api/health') {
      send(response, 200, { ok: true });
      return;
    }
    if (request.method === 'GET' && path === '/api/runs') {
      send(response, 200, { runs: [run(state)] });
      return;
    }
    if (request.method === 'GET' && path === `/api/runs/${RUN_ID}`) {
      send(response, 200, run(state));
      return;
    }
    if (request.method === 'GET' && path === `/api/runs/${RUN_ID}/events`) {
      send(response, 200, { events: events() });
      return;
    }
    if (request.method === 'GET' && path === `/api/runs/${RUN_ID}/approvals`) {
      send(response, 200, { approvals: approvals(state) });
      return;
    }
    if (request.method === 'GET' && path === '/api/approvals') {
      send(response, 200, { approvals: state.decided ? [] : approvals(state) });
      return;
    }
    if (request.method === 'POST' && path === '/api/approvals/ap-demo/decision') {
      state.decided = true;
      send(response, 200, approvals(state)[0]);
      return;
    }
    if (request.method === 'GET' && path === '/api/governance/patterns') {
      send(response, 200, {
        decisionsRead: 1,
        patterns: [
          {
            gateKey: 'agent_path.revision_exhausted',
            decided: 1,
            approved: state.decided ? 1 : 0,
            denied: 0,
            edited: 0,
            escalated: 0,
            medianLatencyMs: state.decided ? 30_000 : null,
            pattern: 'too-few',
            note: 'too few decisions to tell',
          },
        ],
      });
      return;
    }
    if (request.method === 'GET' && path === '/api/kill-switch') {
      send(response, 200, {
        switches: [
          {
            id: 'ks-demo',
            scope: 'global',
            scopeRef: null,
            enabled: false,
            reason: 'released after the incident',
            at: '2026-10-26T17:00:00.000Z',
          },
        ],
      });
      return;
    }
    if (request.method === 'PUT' && path === '/api/kill-switch') {
      send(response, 200, {
        id: 'ks-demo',
        scope: 'global',
        scopeRef: null,
        enabled: true,
        reason: 'audit fixture',
        at: new Date().toISOString(),
      });
      return;
    }
    if (request.method === 'GET' && path === '/api/alerts') {
      send(response, 200, {
        alerts: [
          {
            seq: 9,
            at: '2026-10-26T18:01:00.000Z',
            alert: {
              rule: 'budget.near-cap',
              severity: 'warning',
              message: 'The run has used 82% of its budget',
              runId: RUN_ID,
            },
            ackedBy: null,
            ackedAt: null,
          },
        ],
      });
      return;
    }
    if (request.method === 'POST' && /^\/api\/alerts\/\d+\/ack$/.test(path)) {
      send(response, 200, { seq: 9, outcome: 'acked' });
      return;
    }
    if (request.method === 'POST' && path === '/api/runs') {
      send(response, 202, { runId: 'run-created' });
      return;
    }
    send(response, 404, { error: 'not found' });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    port,
    runId: RUN_ID,
    setProjectId: (projectId) => {
      state.projectId = projectId;
    },
    setDecided: () => {
      state.decided = true;
    },
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error === undefined ? resolve() : reject(error)));
      }),
  };
}
