import { describe, expect, it } from 'vitest';

import type { SandboxRunRequest, SandboxRunResult, SandboxRunner } from '@buildasaas/sandbox';

import type { PathCompletionRequest, PathModelSlot, WorkspacePort } from './agent-path.js';
import { AUDIT_QUESTIONS } from './final-audit.js';
import type { AuditQuestionId } from './final-audit.js';
import { runSingleAgentBaseline, runSingleAgentWithFinalAudit } from './single-agent-audit.js';
import type { AuditHistoryEntry, SingleAgentAuditDeps } from './single-agent-audit.js';
import type { Authorizer } from './types.js';

class MemoryWorkspace implements WorkspacePort {
  private current = new Map<string, string>();
  private saved: Map<string, string> | null = null;

  constructor(initial: Record<string, string>) {
    for (const [path, content] of Object.entries(initial)) {
      this.current.set(path, content);
    }
  }

  list(): Promise<string[]> {
    return Promise.resolve([...this.current.keys()]);
  }

  read(path: string): Promise<string | null> {
    return Promise.resolve(this.current.get(path) ?? null);
  }

  write(path: string, content: string): Promise<void> {
    this.current.set(path, content);
    return Promise.resolve();
  }

  snapshot(): Promise<void> {
    this.saved = new Map(this.current);
    return Promise.resolve();
  }

  restore(): Promise<void> {
    this.current = new Map<string, string>(this.saved ?? new Map<string, string>());
    return Promise.resolve();
  }
}

class FakeRunner implements SandboxRunner {
  readonly requests: SandboxRunRequest[] = [];

  constructor(private readonly exitCode: number | ((request: SandboxRunRequest) => number) = 0) {}

  run(request: SandboxRunRequest): Promise<SandboxRunResult> {
    this.requests.push(request);
    const exitCode = typeof this.exitCode === 'function' ? this.exitCode(request) : this.exitCode;
    return Promise.resolve({
      exitCode,
      stdout: exitCode === 0 ? 'ok' : 'tsc: error TS1005',
      stderr: '',
      timedOut: false,
      durationMs: 1,
    });
  }
}
type Responder = (prompt: string) => string;

function model(responder: Responder): PathModelSlot['model'] {
  return {
    complete: (request: PathCompletionRequest) =>
      Promise.resolve({
        text: responder(request.prompt),
        provider: 'fake',
        model: 'fake',
        cached: false,
        finishReason: 'stop',
      }),
  };
}

const REQUIRED: Readonly<Record<AuditQuestionId, string>> = {
  'acceptance-criteria': 'spec',
  'changed-files-and-scope': 'file:src/total.ts',
  'test-evidence': 'check:build',
  'behavior-and-edge-cases': 'check:build',
  'compile-lint-regression': 'check:build',
  'final-state': 'final-state',
  'failure-and-security': 'policy',
  'backward-compatibility': 'diff',
  'privacy-and-secrets': 'secrets',
  'incomplete-work-and-risks': 'final-state',
};

function auditReply(verdict: 'APPROVE' | 'REJECT'): string {
  return JSON.stringify({
    verdict,
    answers: AUDIT_QUESTIONS.map((question) => ({
      question: question.id,
      answer: 'the criterion is met by the cited evidence',
      evidence: [REQUIRED[question.id]],
      applicable: true,
      reason: null,
    })),
    feedback: verdict === 'REJECT' ? ['the change still fails the build check'] : [],
  });
}

const CODE_REPLY = JSON.stringify({
  summary: 'implemented total',
  files: [
    {
      path: 'src/total.ts',
      content: 'export const total = (a: number, b: number): number => a + b;\n',
    },
  ],
  done: true,
});

const ALLOW: Authorizer = {
  authorize: () => ({ result: 'allow', reason: 'test', at: new Date().toISOString() }),
};
function makeDeps(
  overrides: {
    code?: Responder;
    plan?: Responder;
    audit?: Responder;
    runner?: SandboxRunner;
    policy?: Authorizer;
    maxRevisions?: number;
  } = {},
): { deps: SingleAgentAuditDeps; history: AuditHistoryEntry[] } {
  const history: AuditHistoryEntry[] = [];
  const coderModel = model((prompt) =>
    prompt.includes('You are the implementation agent')
      ? (overrides.code ?? (() => CODE_REPLY))(prompt)
      : (overrides.plan ?? (() => '1. implement total'))(prompt),
  );
  const auditorModel = model(overrides.audit ?? (() => auditReply('APPROVE')));
  return {
    history,
    deps: {
      coder: { family: 'coder', tier: 'L', model: coderModel },
      auditor: { family: 'auditor', tier: 'L', model: auditorModel },
      policy: overrides.policy ?? ALLOW,
      workspace: new MemoryWorkspace({ 'src/index.ts': 'export {};\n' }),
      runner: overrides.runner ?? new FakeRunner(),
      config: {
        image: 'node:20',
        checks: [{ name: 'build', command: ['pnpm', 'build'] }],
        maxRevisions: overrides.maxRevisions ?? 2,
        fixedTests: false,
        workspacePath: '/workspace',
      },
      runId: 'run-1',
      actor: 'test',
      spec: 'Add a total function that returns the sum of two numbers.',
      onAudit: (entry) => {
        history.push(entry);
      },
    },
  };
}
describe('the single agent with a mandatory final audit', () => {
  it('completes only after the auditor approves', async () => {
    const { deps, history } = makeDeps();
    const report = await runSingleAgentWithFinalAudit(deps);
    expect(report.status).toBe('succeeded');
    expect(report.audits).toBe(1);
    expect(report.finalVerdict).toBe('APPROVE');
    expect(history).toHaveLength(1);
    expect(history[0]?.verdict).toBe('APPROVE');
  });

  it('returns a rejected attempt to the same agent, and completes on a later approval', async () => {
    let audits = 0;
    const { deps, history } = makeDeps({
      maxRevisions: 3,
      audit: () => auditReply(audits++ === 0 ? 'REJECT' : 'APPROVE'),
    });
    const report = await runSingleAgentWithFinalAudit(deps);
    expect(report.status).toBe('succeeded');
    expect(report.attempts).toBe(2);
    expect(report.audits).toBe(2);
    expect(history.map((entry) => entry.verdict)).toEqual(['REJECT', 'APPROVE']);
  });

  it('yields unresolved, never success, when the retry budget is exhausted', async () => {
    const { deps, history } = makeDeps({ maxRevisions: 2, audit: () => auditReply('REJECT') });
    const report = await runSingleAgentWithFinalAudit(deps);
    expect(report.status).toBe('unresolved');
    expect(report.finalVerdict).toBe('REJECT');
    expect(report.audits).toBe(2);
    expect(history).toHaveLength(2);
  });
  it('does not accept a model APPROVE when the checks failed', async () => {
    const { deps } = makeDeps({
      maxRevisions: 2,
      runner: new FakeRunner(1),
      audit: () => auditReply('APPROVE'),
    });
    const report = await runSingleAgentWithFinalAudit(deps);
    expect(report.status).toBe('unresolved');
    expect(report.audits).toBe(2);
    expect(report.auditHistory.every((entry) => entry.verdict === 'REJECT')).toBe(true);
  });

  it('fails a run whose access policy denies a write', async () => {
    const deny: Authorizer = {
      authorize: () => ({ result: 'deny', reason: 'not allowed', at: new Date().toISOString() }),
    };
    const { deps } = makeDeps({ policy: deny });
    const report = await runSingleAgentWithFinalAudit(deps);
    expect(report.status).toBe('failed');
    expect(report.policyDenied).toBe(1);
  });

  it('audits a green candidate even when the coder did not declare done', async () => {
    const noDone = JSON.stringify({
      summary: 'implemented without declaring done',
      files: [{ path: 'src/total.ts', content: 'export const total = 1;\n' }],
      done: false,
    });
    const { deps } = makeDeps({ code: () => noDone });
    const report = await runSingleAgentWithFinalAudit(deps);
    expect(report.status).toBe('succeeded');
    expect(report.audits).toBe(1);
  });
});

describe('standalone single-agent baseline', () => {
  it('uses the coding loop and checks without calling an auditor', async () => {
    const { deps, history } = makeDeps({ audit: () => { throw new Error('auditor called'); } });
    const report = await runSingleAgentBaseline(deps);
    expect(report.status).toBe('succeeded');
    expect(report.attempts).toBe(1);
    expect(report.audits).toBe(0);
    expect(report.checks[0]?.passed).toBe(true);
    expect(history).toHaveLength(0);
  });
  it('retries failed checks when the coder is not done and stops unresolved', async () => {
    const { deps } = makeDeps({ runner: new FakeRunner(1), code: () => CODE_REPLY.replace('"done":true', '"done":false') });
    const report = await runSingleAgentBaseline(deps);
    expect(report.status).toBe('unresolved');
    expect(report.attempts).toBe(2);
    expect(report.audits).toBe(0);
  });
  it('refuses a same-family final auditor at the runtime boundary', async () => {
    const { deps } = makeDeps();
    await expect(runSingleAgentWithFinalAudit({ ...deps, auditor: { ...deps.auditor, family: deps.coder.family } })).rejects.toThrow(/different family/);
  });
});
