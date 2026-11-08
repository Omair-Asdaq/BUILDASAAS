import { describe, expect, it } from 'vitest';

import type { SandboxRunRequest, SandboxRunResult, SandboxRunner } from '@buildasaas/sandbox';

import type { PathCompletionRequest, PathModelSlot, WorkspacePort } from './agent-path.js';
import { AUDIT_QUESTIONS } from './final-audit.js';
import type { AuditQuestionId } from './final-audit.js';
import { runAdaptiveWithFinalAudit } from './mesh-audit.js';
import type { MeshAuditDeps, MeshAuditHistoryEntry } from './mesh-audit.js';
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
      stdout: exitCode === 0 ? '2 tests passed' : 'tsc: error TS1005',
      stderr: '',
      timedOut: false,
      durationMs: 1,
    });
  }
}

type Responder = (prompt: string) => string;

interface RecordedPrompt {
  role: string;
  prompt: string;
}

function model(responder: Responder, seen: RecordedPrompt[], role: string): PathModelSlot['model'] {
  return {
    complete: (request: PathCompletionRequest) => {
      seen.push({ role, prompt: request.prompt });
      return Promise.resolve({
        text: responder(request.prompt),
        provider: 'fake',
        model: 'fake',
        cached: false,
        finishReason: 'stop',
        costUsd: 0.0001,
      });
    },
  };
}

const REQUIRED: Readonly<Record<AuditQuestionId, string>> = {
  'acceptance-criteria': 'spec',
  'changed-files-and-scope': 'file:src/total.ts',
  'test-evidence': 'check:check-1',
  'behavior-and-edge-cases': 'check:check-1',
  'compile-lint-regression': 'check:check-1',
  'final-state': 'final-state',
  'failure-and-security': 'policy',
  'backward-compatibility': 'diff',
  'privacy-and-secrets': 'secrets',
  'incomplete-work-and-risks': 'final-state',
};

function auditReply(verdict: 'APPROVE' | 'REJECT', evidence: Partial<Record<AuditQuestionId, string>> = {}): string {
  return JSON.stringify({
    verdict,
    answers: AUDIT_QUESTIONS.map((question) => ({
      question: question.id,
      answer: 'the criterion is met by the cited evidence',
      evidence: [evidence[question.id] ?? REQUIRED[question.id]],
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
});

const REVIEW_ACCEPT = JSON.stringify({ accepted: true, findings: [] });

const ALLOW: Authorizer = {
  authorize: () => ({ result: 'allow', reason: 'test', at: new Date().toISOString() }),
};

interface DepsOverrides {
  code?: Responder;
  plan?: Responder;
  review?: Responder;
  audit?: Responder;
  runner?: SandboxRunner;
  policy?: Authorizer;
  maxRevisions?: number;
  maxAuditAttempts?: number;
  onAudit?: (entry: MeshAuditHistoryEntry) => void | Promise<void>;
}

function makeDeps(overrides: DepsOverrides = {}): {
  deps: MeshAuditDeps;
  history: MeshAuditHistoryEntry[];
  seen: RecordedPrompt[];
  workspace: MemoryWorkspace;
} {
  const history: MeshAuditHistoryEntry[] = [];
  const seen: RecordedPrompt[] = [];
  const coderModel = model(
    (prompt) => {
      if (prompt.includes('Decompose this specification into ordered implementation steps.')) {
        return (overrides.plan ?? (() => '1. implement total'))(prompt);
      }
      return (overrides.code ?? (() => CODE_REPLY))(prompt);
    },
    seen,
    'coder',
  );
  const reviewerModel = model(
    (prompt) => (overrides.review ?? (() => REVIEW_ACCEPT))(prompt),
    seen,
    'reviewer',
  );
  const auditorModel = model(
    (prompt) => (overrides.audit ?? (() => auditReply('APPROVE')))(prompt),
    seen,
    'auditor',
  );
  const workspace = new MemoryWorkspace({ 'src/index.ts': 'export {};\n' });
  return {
    history,
    seen,
    workspace,
    deps: {
      coder: { family: 'coder', tier: 'L', model: coderModel },
      reviewer: { family: 'reviewer', tier: 'L', model: reviewerModel },
      auditor: { family: 'auditor', tier: 'L', model: auditorModel },
      policy: overrides.policy ?? ALLOW,
      workspace,
      runner: overrides.runner ?? new FakeRunner(),
      acceptance: { results: () => Promise.resolve([]) },
      config: {
        image: 'node:20',
        checks: [{ name: 'build', command: ['pnpm', 'build'] }],
        maxRevisions: overrides.maxRevisions ?? 1,
        fixedTests: false,
        workspacePath: '/workspace',
      },
      runId: 'run-g',
      actor: 'test',
      spec: 'Add a total function that returns the sum of two numbers.',
      maxAuditAttempts: overrides.maxAuditAttempts ?? 2,
      onAudit: (entry) => {
        history.push(entry);
        if (overrides.onAudit !== undefined) {
          return overrides.onAudit(entry);
        }
      },
    },
  };
}

describe('configuration G: the D path with a mandatory final audit', () => {
  it('runs every D stage and completes only after the auditor approves', async () => {
    const { deps, history } = makeDeps();
    const report = await runAdaptiveWithFinalAudit(deps);
    expect(report.status).toBe('succeeded');
    expect(report.attempts).toBe(1);
    expect(report.audits).toBe(1);
    expect(report.finalVerdict).toBe('APPROVE');
    expect(history).toHaveLength(1);
    expect(report.stageWallClockMs.plan).not.toBeNull();
    expect(report.stageWallClockMs.code).not.toBeNull();
    expect(report.stageWallClockMs.test).not.toBeNull();
    expect(report.stageWallClockMs.review).not.toBeNull();
    expect(report.pathReport?.reviewed).toBe(true);
    expect(report.checks).toHaveLength(1);
    expect(report.checks[0]).toMatchObject({ command: 'pnpm build', exitCode: 0, passed: true });
    expect(report.changedFiles).toContain('src/total.ts');
  });

  it('gives the auditor the real evidence, after the review and test steps', async () => {
    const { deps, seen } = makeDeps();
    await runAdaptiveWithFinalAudit(deps);
    const audit = seen.find((entry) => entry.role === 'auditor');
    expect(audit?.prompt).toContain('You are the final auditor');
    expect(audit?.prompt).toContain('Checks the runtime executed after the final edit');
    expect(audit?.prompt).toContain('check:check-1: PASS (exit 0)');
    expect(audit?.prompt).toContain('checks ran after the final edit');
    expect(audit?.prompt).toContain('file:src/total.ts');
    expect(audit?.prompt).toContain('policy:');
  });

  it('returns a rejected completion for another D attempt with the auditor feedback', async () => {
    let audits = 0;
    const { deps, seen } = makeDeps({
      maxAuditAttempts: 2,
      audit: () => auditReply(audits++ === 0 ? 'REJECT' : 'APPROVE'),
    });
    const report = await runAdaptiveWithFinalAudit(deps);
    expect(report.status).toBe('succeeded');
    expect(report.attempts).toBe(2);
    expect(report.audits).toBe(2);
    expect(report.auditHistory.map((entry) => entry.verdict)).toEqual(['REJECT', 'APPROVE']);
    expect(
      seen.some((entry) => entry.role === 'coder' && entry.prompt.includes('the change still fails the build check')),
    ).toBe(true);
  });

  it('restores the workspace before a retry, so a rejected attempt cannot contaminate the next', async () => {
    let audits = 0;
    let codes = 0;
    const { deps, seen } = makeDeps({
      maxAuditAttempts: 2,
      code: () =>
        JSON.stringify({
          summary: 'implemented',
          files: [
            {
              path: codes++ === 0 ? 'src/first.ts' : 'src/second.ts',
              content: 'export const value = 1;\n',
            },
          ],
        }),
      audit: () => auditReply(audits++ === 0 ? 'REJECT' : 'APPROVE'),
    });
    await runAdaptiveWithFinalAudit(deps);
    const plans = seen.filter((entry) => entry.role === 'coder' && entry.prompt.includes('Decompose this specification'));
    expect(plans).toHaveLength(2);
    expect(plans[1]?.prompt).not.toContain('src/first.ts');
    expect(plans[1]?.prompt).toContain('src/index.ts');
  });

  it('ends unresolved, never succeeded, when the audit budget is exhausted', async () => {
    const { deps, history } = makeDeps({
      maxAuditAttempts: 2,
      audit: () => auditReply('REJECT'),
    });
    const report = await runAdaptiveWithFinalAudit(deps);
    expect(report.status).toBe('unresolved');
    expect(report.finalVerdict).toBe('REJECT');
    expect(report.audits).toBe(2);
    expect(report.auditRejections).toBe(2);
    expect(history).toHaveLength(2);
    expect(report.reason).toContain('audit budget');
  });

  it('rejects a secret-like value even when the auditor says APPROVE', async () => {
    const { deps } = makeDeps({
      code: () =>
        JSON.stringify({
          summary: 'leaked a key',
          files: [{ path: 'src/total.ts', content: 'export const key = "sk-live-1234567890abcdef";\n' }],
        }),
    });
    const report = await runAdaptiveWithFinalAudit(deps);
    expect(report.status).toBe('unresolved');
    expect(report.auditHistory.every((entry) => entry.verdict === 'REJECT')).toBe(true);
    expect(report.secretFindings).toBe(1);
    expect(JSON.stringify(report)).not.toContain('sk-live-1234567890abcdef');
  });

  it('rejects a citation the runtime never supplied, even beside APPROVE', async () => {
    const { deps } = makeDeps({
      audit: () => auditReply('APPROVE', { 'changed-files-and-scope': 'file:src/invented.ts' }),
    });
    const report = await runAdaptiveWithFinalAudit(deps);
    expect(report.status).toBe('unresolved');
    expect(report.auditHistory[0]?.issues.join(' ')).toContain('unknown evidence');
  });

  it('turns a malformed auditor reply into a rejection, never an approval', async () => {
    const { deps } = makeDeps({ maxAuditAttempts: 1, audit: () => 'not json' });
    const report = await runAdaptiveWithFinalAudit(deps);
    expect(report.status).toBe('unresolved');
    expect(report.finalVerdict).toBe('REJECT');
    expect(report.auditHistory[0]?.malformed).toBe(true);
  });

  it('fails closed when the access policy denies the audit', async () => {
    let auditCalls = 0;
    const denyAudit: Authorizer = {
      authorize: (request) =>
        request.action === 'read' && request.resource === 'model:final-auditor'
          ? { result: 'deny', reason: 'auditor route not authorised', at: new Date().toISOString() }
          : { result: 'allow', reason: 'test', at: new Date().toISOString() },
    };
    const { deps } = makeDeps({
      policy: denyAudit,
      audit: () => {
        auditCalls += 1;
        return auditReply('APPROVE');
      },
    });
    const report = await runAdaptiveWithFinalAudit(deps);
    expect(report.status).toBe('failed');
    expect(report.policyDenied).toBe(1);
    expect(report.audits).toBe(0);
    expect(auditCalls).toBe(0);
  });

  it('never audits a D path that did not complete', async () => {
    const rejectReview = JSON.stringify({
      accepted: false,
      findings: [
        {
          severity: 'blocking',
          requirement: 'returns the sum of two numbers',
          issue: 'the total drops the second operand',
        },
      ],
    });
    let auditCalls = 0;
    const { deps } = makeDeps({
      maxRevisions: 1,
      review: () => rejectReview,
      audit: () => {
        auditCalls += 1;
        return auditReply('APPROVE');
      },
    });
    const report = await runAdaptiveWithFinalAudit(deps);
    expect(report.status).toBe('unresolved');
    expect(report.audits).toBe(0);
    expect(auditCalls).toBe(0);
    expect(report.reason).toContain('D path ended unresolved');
  });

  it('fails a run whose access policy denies a workspace write', async () => {
    const denyWrite: Authorizer = {
      authorize: () => ({ result: 'deny', reason: 'not allowed', at: new Date().toISOString() }),
    };
    const { deps } = makeDeps({ policy: denyWrite });
    const report = await runAdaptiveWithFinalAudit(deps);
    expect(report.status).toBe('failed');
    expect(report.policyDenied).toBeGreaterThan(0);
    expect(report.audits).toBe(0);
  });

  it('fails the run when the durable audit history cannot be written', async () => {
    const { deps } = makeDeps({
      onAudit: () => {
        throw new Error('disk full');
      },
    });
    const report = await runAdaptiveWithFinalAudit(deps);
    expect(report.status).toBe('failed');
    expect(report.reason).toContain('audit history could not be recorded');
  });

  it('refuses a same-family auditor at the runtime boundary', async () => {
    const { deps } = makeDeps();
    await expect(
      runAdaptiveWithFinalAudit({ ...deps, auditor: { ...deps.auditor, family: deps.coder.family } }),
    ).rejects.toThrow(/different family/);
  });

  it('refuses a non-positive audit attempt bound', async () => {
    const { deps } = makeDeps();
    await expect(runAdaptiveWithFinalAudit({ ...deps, maxAuditAttempts: 0 })).rejects.toThrow(/integer >= 1/);
  });
});
