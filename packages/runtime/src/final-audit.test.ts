import { describe, expect, it } from 'vitest';

import type { PathModelSlot } from './agent-path.js';
import {
  AUDIT_QUESTIONS,
  deterministicAuditEvidence,
  evaluateAudit,
  parseAuditSubmission,
  redactSecrets,
  runFinalAudit,
} from './final-audit.js';
import type { AuditQuestionId, AuditSubmission, DeterministicAuditEvidence } from './final-audit.js';
import { StageOutcome } from './stage-outcome.js';

const REFS = ['spec', 'diff', 'final-state', 'policy', 'secrets', 'file:src/total.ts', 'check:build'];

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

function submission(verdict: 'APPROVE' | 'REJECT' = 'APPROVE'): AuditSubmission {
  return {
    verdict,
    answers: AUDIT_QUESTIONS.map((question) => ({
      question: question.id,
      answer: 'the criterion is met by the cited evidence',
      evidence: [REQUIRED[question.id]],
      applicable: true,
      reason: null,
    })),
    feedback: verdict === 'REJECT' ? ['fix the failing check'] : [],
  };
}

function evidence(overrides: Partial<DeterministicAuditEvidence> = {}): DeterministicAuditEvidence {
  return {
    acceptanceCriteria: ['total returns the sum of two numbers'],
    changedFiles: [{ path: 'src/total.ts', added: 1, removed: 0 }],
    diff: '+++ src/total.ts',
    checks: [
      {
        name: 'build',
        command: 'pnpm build',
        exitCode: 0,
        timedOut: false,
        passed: true,
        stdout: 'ok',
        stderr: '',
      },
    ],
    checksRanAfterLastWrite: true,
    policy: { decisions: 2, denied: 0, deniedActions: [] },
    secretFindings: [],
    evidenceRefs: REFS,
    ...overrides,
  };
}

function auditorModel(text: string): PathModelSlot {
  return {
    family: 'auditor',
    tier: 'L',
    model: {
      complete: () =>
        Promise.resolve({
          text,
          provider: 'fake',
          model: 'fake',
          cached: false,
          finishReason: 'stop',
        }),
    },
  };
}
describe('evaluateAudit', () => {
  it('approves only a well-formed submission with evidence for every question and no deterministic failure', () => {
    const decision = evaluateAudit(submission(), evidence());
    expect(decision.verdict).toBe('APPROVE');
    expect(decision.issues).toEqual([]);
    expect(decision.malformed).toBe(false);
  });

  it('cannot be overridden by APPROVE when a check did not pass', () => {
    const decision = evaluateAudit(
      submission(),
      evidence({
        checks: [
          {
            name: 'build',
            command: 'pnpm build',
            exitCode: 2,
            timedOut: false,
            passed: false,
            stdout: 'error TS1005',
            stderr: '',
          },
        ],
      }),
    );
    expect(decision.verdict).toBe('REJECT');
    expect(decision.issues.some((issue) => issue.kind === 'deterministic')).toBe(true);
  });

  it('rejects absent test evidence', () => {
    const decision = evaluateAudit(submission(), evidence({ checks: [] }));
    expect(decision.verdict).toBe('REJECT');
    expect(decision.issues.map((issue) => issue.detail).join(' ')).toContain('no test command ran');
  });
  it('rejects a submission that does not answer every question', () => {
    const partial = submission();
    const decision = evaluateAudit({ ...partial, answers: partial.answers.slice(0, -1) }, evidence());
    expect(decision.verdict).toBe('REJECT');
    expect(decision.issues.map((issue) => issue.detail).join(' ')).toContain('incomplete-work-and-risks');
  });

  it('rejects an inapplicable answer without a justified reason', () => {
    const partial = submission();
    const answers = partial.answers.map((answer, index) =>
      index === 0 ? { ...answer, applicable: false, reason: null } : answer,
    );
    const decision = evaluateAudit({ ...partial, answers }, evidence());
    expect(decision.verdict).toBe('REJECT');
    expect(decision.issues.map((issue) => issue.detail).join(' ')).toContain('inapplicable');
  });

  it('rejects a cited reference the runtime never supplied', () => {
    const partial = submission();
    const answers = partial.answers.map((answer, index) =>
      index === 1 ? { ...answer, evidence: ['file:invented.ts'] } : answer,
    );
    const decision = evaluateAudit({ ...partial, answers }, evidence());
    expect(decision.verdict).toBe('REJECT');
    expect(decision.issues.map((issue) => issue.detail).join(' ')).toContain('unknown evidence');
  });
  it('rejects an answer that expresses uncertainty, even beside APPROVE', () => {
    const partial = submission();
    const answers = partial.answers.map((answer, index) =>
      index === 3 ? { ...answer, answer: 'we cannot verify this edge case' } : answer,
    );
    const decision = evaluateAudit({ ...partial, answers }, evidence());
    expect(decision.verdict).toBe('REJECT');
    expect(decision.issues.some((issue) => issue.kind === 'uncertainty')).toBe(true);
  });

  it('does not treat a description of an unknown input as uncertainty', () => {
    const partial = submission();
    const answers = partial.answers.map((answer, index) =>
      index === 3
        ? {
            ...answer,
            answer:
              'invalidate on an unknown tag returns early, and removeKey is a no-op for unknown keys',
          }
        : answer,
    );
    const decision = evaluateAudit({ ...partial, answers }, evidence());
    expect(decision.verdict).toBe('APPROVE');
  });

  it('rejects explicit uncertainty about the result', () => {
    for (const text of [
      'the outcome is still unknown',
      'unknown whether the loader is called twice',
      'the result is unknown',
    ]) {
      const partial = submission();
      const answers = partial.answers.map((answer, index) =>
        index === 3 ? { ...answer, answer: text } : answer,
      );
      const decision = evaluateAudit({ ...partial, answers }, evidence());
      expect(decision.verdict, text).toBe('REJECT');
      expect(decision.issues.some((issue) => issue.kind === 'uncertainty'), text).toBe(true);
    }
  });

  it('rejects when a secret-like pattern was found, without ever naming the value', () => {
    const decision = evaluateAudit(
      submission(),
      evidence({ secretFindings: [{ path: 'src/total.ts', pattern: 'openai-style-key' }] }),
    );
    expect(decision.verdict).toBe('REJECT');
    const text = JSON.stringify(decision);
    expect(text).toContain('openai-style-key');
    expect(text).not.toContain('sk-live');
  });

  it('rejects when the access policy denied an action', () => {
    const decision = evaluateAudit(
      submission(),
      evidence({
        policy: {
          decisions: 3,
          denied: 1,
          deniedActions: ['egress on egress:registry.npmjs.org'],
        },
      }),
    );
    expect(decision.verdict).toBe('REJECT');
    expect(decision.issues.map((issue) => issue.detail).join(' ')).toContain('denied 1 action');
  });
});
describe('parseAuditSubmission', () => {
  it('reads a well-formed approval', () => {
    const parsed = parseAuditSubmission(JSON.stringify(submission()), 'stop');
    expect(parsed.verdict).toBe('APPROVE');
    expect(parsed.answers).toHaveLength(10);
  });

  it('refuses a truncated, empty or unparseable reply', () => {
    expect(() => parseAuditSubmission(JSON.stringify(submission()), 'length')).toThrow(StageOutcome);
    expect(() => parseAuditSubmission('', 'stop')).toThrow(/empty/);
    expect(() => parseAuditSubmission('not json', 'stop')).toThrow(/no JSON object/);
  });

  it('refuses a rejection with no actionable feedback', () => {
    const reject = submission('REJECT');
    expect(() =>
      parseAuditSubmission(JSON.stringify({ ...reject, feedback: [] }), 'stop'),
    ).toThrow(/actionable feedback/);
  });

  it('reads a question echoed as "<id>: <text>" as the id, without relaxing the rest', () => {
    const echoed = {
      verdict: 'APPROVE',
      answers: submission().answers.map((answer) => ({
        ...answer,
        question: `${answer.question}: ${AUDIT_QUESTIONS.find((question) => question.id === answer.question)?.question ?? ''}`,
      })),
      feedback: [],
    };
    const parsed = parseAuditSubmission(JSON.stringify(echoed), 'stop');
    expect(parsed.answers.map((answer) => answer.question)).toEqual(
      AUDIT_QUESTIONS.map((question) => question.id),
    );
  });

  it('still refuses an unknown question, and a duplicate after normalisation', () => {
    const unknown = {
      verdict: 'APPROVE',
      answers: submission().answers.map((answer, index) =>
        index === 0 ? { ...answer, question: 'not-a-question: something' } : answer,
      ),
      feedback: [],
    };
    expect(() => parseAuditSubmission(JSON.stringify(unknown), 'stop')).not.toThrow();
    // Parsing is not judging: the unknown id is preserved and `evaluateAudit` rejects it.
    const parsed = parseAuditSubmission(JSON.stringify(unknown), 'stop');
    expect(evaluateAudit(parsed, evidence()).verdict).toBe('REJECT');

    const duplicate = {
      verdict: 'APPROVE',
      answers: submission().answers.map((answer, index) =>
        index === 1 ? { ...answer, question: 'acceptance-criteria: the same question twice' } : answer,
      ),
      feedback: [],
    };
    expect(() => parseAuditSubmission(JSON.stringify(duplicate), 'stop')).toThrow(/more than once/);
  });
});

describe('deterministicAuditEvidence never carries a secret value', () => {
  const key = 'sk-live-abcdefghijklmnop';
  const current = new Map([['src/total.ts', `export const key = "${key}";\n`]]);

  function evidenceWithSecret(): DeterministicAuditEvidence {
    return deterministicAuditEvidence({
      acceptanceCriteria: ['store no credential'],
      baseline: new Map([['src/total.ts', 'export const total = 0;\n']]),
      current,
      diff: `+++ src/total.ts\n+export const key = "${key}";`,
      checks: [
        {
          name: 'check-1',
          command: `node test.js --key ${key}`,
          exitCode: 0,
          timedOut: false,
          passed: true,
          stdout: `ok ${key}`,
          stderr: '',
        },
      ],
      checksRanAfterLastWrite: true,
      policy: { decisions: 1, denied: 0, deniedActions: [] },
    });
  }

  it('names the path and the pattern, and redacts the value everywhere in the evidence', () => {
    const evidence = evidenceWithSecret();
    expect(evidence.secretFindings).toEqual([{ path: 'src/total.ts', pattern: 'openai-style-key' }]);
    const text = JSON.stringify(evidence);
    expect(text).not.toContain(key);
    expect(text).toContain('[redacted:openai-style-key]');
    // The auditor still sees the change it must judge.
    expect(evidence.diff).toContain('src/total.ts');
    expect(evidence.acceptanceCriteria).toEqual(['store no credential']);
  });

  it('leaves text with no secret-like value unchanged', () => {
    expect(redactSecrets('a normal sentence about a total')).toBe('a normal sentence about a total');
  });
});

describe('runFinalAudit', () => {
  it('turns a malformed auditor reply into REJECT, never APPROVE', async () => {
    const result = await runFinalAudit({
      auditor: auditorModel('not json'),
      spec: 'Add a total function.',
      evidence: evidence(),
      attempt: 1,
    });
    expect(result.decision.verdict).toBe('REJECT');
    expect(result.decision.malformed).toBe(true);
  });

  it('returns APPROVE when the submission and the evidence agree', async () => {
    const result = await runFinalAudit({
      auditor: auditorModel(JSON.stringify(submission())),
      spec: 'Add a total function.',
      evidence: evidence(),
      attempt: 1,
    });
    expect(result.decision.verdict).toBe('APPROVE');
  });
});