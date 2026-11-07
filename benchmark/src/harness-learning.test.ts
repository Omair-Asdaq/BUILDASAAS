import { describe, expect, it } from 'vitest';

import {
  behaviouralContrast,
  composeHarness,
  parseHarnessLearningInput,
  runHarnessLearning,
} from './harness-learning.js';
import type {
  ExecutionReport,
  HarnessCandidate,
  HarnessLearningPorts,
  HarnessProbe,
  HarnessTask,
} from './harness-learning.js';
import { EMPTY_LIBRARY } from './harness-library.js';
import type { ExperienceEntry } from './harness-library.js';
import { harnessDigest } from './harness.js';
import type { Harness } from './harness.js';

const task: HarnessTask = {
  id: 'task-1',
  set: 'primary',
  description: 'reconcile the schedule, roster and budget files',
  split: 'dev',
};

const base: Harness = {
  files: [
    {
      path: 'systemprompt.md',
      content: 'You are an analyst. Load the `reconcile` skill when reconciling a schedule.',
    },
    { path: 'guardrails.md', content: 'Never delete files outside the project.' },
    { path: 'tool_guidance.md', content: 'Use search for facts after 2024.' },
    {
      path: 'skills/reconcile/SKILL.md',
      content: '---\nname: reconcile\ndescription: Reconcile files\n---\nRun scripts/check.py.',
    },
    { path: 'skills/reconcile/scripts/check.py', content: 'print("ok")\n' },
  ],
};

const report = (
  taskId: string,
  outcome: ExecutionReport['outcome'],
  overrides: Partial<ExecutionReport> = {},
): ExecutionReport => ({
  taskId,
  outcome,
  stages: ['plan', 'code', 'test'],
  toolCalls: 4,
  toolErrors: 0,
  failure: outcome === 'succeeded' ? null : 'the hidden suite failed',
  costUsd: 0.1,
  artifactDigest: harnessDigest(base),
  ...overrides,
});

const candidate = (
  scope: HarnessCandidate['scope'],
  edits: HarnessCandidate['edits'],
  notes = scope,
): HarnessCandidate => ({ scope, edits, notes });

const lesson: ExperienceEntry = {
  cue: 'a schedule, roster and budget must be reconciled across files',
  lesson: 'reopen every produced file before finishing',
  evidence: ['the reference failed; the candidate succeeded with the guardrail in place'],
  confidence: 'low',
};

function ports(options: {
  candidates?: readonly HarnessCandidate[];
  execute?: (input: { harness: Harness; label: string }) => ExecutionReport | Promise<ExecutionReport>;
  reflect?: HarnessLearningPorts['reflect'];
}): HarnessLearningPorts & { executed: string[] } {
  const executed: string[] = [];
  return {
    executed,
    propose: () => Promise.resolve(options.candidates ?? []),
    execute: async (input) => {
      executed.push(input.label);
      return options.execute === undefined
        ? report(task.id, input.label === 'composed' ? 'succeeded' : 'succeeded')
        : options.execute(input);
    },
    ...(options.reflect === undefined ? {} : { reflect: options.reflect }),
  };
}

async function run(overrides: {
  candidates?: readonly HarnessCandidate[];
  execute?: (input: { harness: Harness; label: string }) => ExecutionReport | Promise<ExecutionReport>;
  reflect?: HarnessLearningPorts['reflect'];
  reference?: ExecutionReport;
  task?: HarnessTask;
  harness?: Harness;
}) {
  const port = ports(overrides);
  const result = await runHarnessLearning({
    task: overrides.task ?? task,
    base: overrides.harness ?? base,
    reference: overrides.reference ?? report(task.id, 'failed'),
    library: EMPTY_LIBRARY,
    ports: port,
    now: () => '2026-10-26T00:00:00.000Z',
  });
  return { result, port };
}

describe('behavioural contrast', () => {
  it('calls a single-component outcome flip helped, and the reverse hurt', () => {
    const helped = behaviouralContrast(report(task.id, 'failed'), report(task.id, 'succeeded'), ['guardrails.md']);
    expect(helped.verdict).toBe('helped');
    expect(helped.evidence.join(' ')).toContain('succeeded where the reference did not');
    const hurt = behaviouralContrast(report(task.id, 'succeeded'), report(task.id, 'failed'), ['guardrails.md']);
    expect(hurt.verdict).toBe('hurt');
    expect(hurt.evidence.join(' ')).toContain('failed where the reference succeeded');
  });

  it('calls a multi-component change confounded, and an identical harness no observed effect', () => {
    expect(
      behaviouralContrast(report(task.id, 'failed'), report(task.id, 'succeeded'), [
        'guardrails.md',
        'tool_guidance.md',
      ]).verdict,
    ).toBe('confounded');
    expect(behaviouralContrast(report(task.id, 'failed'), report(task.id, 'succeeded'), []).verdict).toBe(
      'no observed effect',
    );
  });

  it('does not call a call-count improvement helped when the outcome did not change', () => {
    const contrast = behaviouralContrast(
      report(task.id, 'failed', { toolCalls: 20 }),
      report(task.id, 'failed', { toolCalls: 5 }),
      ['tool_guidance.md'],
    );
    expect(contrast.verdict).toBe('no observed effect');
  });

  it('calls a rise in tool errors hurt', () => {
    expect(
      behaviouralContrast(
        report(task.id, 'failed', { toolErrors: 0 }),
        report(task.id, 'failed', { toolErrors: 3 }),
        ['tool_guidance.md'],
      ).verdict,
    ).toBe('hurt');
  });
});

describe('composing supported edits', () => {
  const probe = (verdict: HarnessProbe['contrast']['verdict'], path: string): HarnessProbe => ({
    candidate: candidate('invariant', [{ op: 'write', path, content: 'x' }]),
    harness: base,
    report: report(task.id, 'succeeded'),
    contrast: { changedPaths: [path], verdict, evidence: [`${verdict} on ${path}`] },
  });

  it('keeps a path one probe supports and drops one no probe attributes', () => {
    const composed = composeHarness(base, [
      probe('helped', 'guardrails.md'),
      probe('no observed effect', 'tool_guidance.md'),
    ]);
    expect(composed.keptBase).toBe(false);
    expect(composed.decisions.map((decision) => [decision.path, decision.action])).toEqual([
      ['guardrails.md', 'kept'],
      ['tool_guidance.md', 'dropped'],
    ]);
  });

  it('drops a path when any probe hurt it, and when two probes propose different edits', () => {
    const hurt = composeHarness(base, [probe('helped', 'guardrails.md'), probe('hurt', 'guardrails.md')]);
    expect(hurt.keptBase).toBe(true);
    const conflicting = composeHarness(base, [
      {
        ...probe('helped', 'guardrails.md'),
        candidate: candidate('invariant', [{ op: 'write', path: 'guardrails.md', content: 'first' }]),
      },
      {
        ...probe('helped', 'guardrails.md'),
        candidate: candidate('domain', [{ op: 'write', path: 'guardrails.md', content: 'second' }]),
      },
    ]);
    expect(conflicting.keptBase).toBe(true);
    expect(conflicting.decisions[0]?.evidence).toContain('different edits');
  });

  it('keeps the base when a kept skill no longer has the script it names', () => {
    const harness: Harness = {
      files: [
        { path: 'systemprompt.md', content: 'Load the `reconcile` skill.' },
        {
          path: 'skills/reconcile/SKILL.md',
          content: '---\nname: reconcile\ndescription: x\n---\nRun scripts/missing.py.',
        },
      ],
    };
    const broken = composeHarness(harness, [
      {
        candidate: candidate('domain', [{ op: 'write', path: 'skills/reconcile/SKILL.md', content: 'Run scripts/missing.py.' }]),
        harness,
        report: report(task.id, 'succeeded'),
        contrast: {
          changedPaths: ['skills/reconcile/SKILL.md'],
          verdict: 'helped',
          evidence: ['the candidate succeeded'],
        },
      },
    ]);
    expect(broken.keptBase).toBe(true);
    expect(broken.decisions.some((decision) => decision.evidence.includes('does not validate'))).toBe(true);
  });
});

describe('the offline compose input', () => {
  const edit = { op: 'write' as const, path: 'guardrails.md', content: 'Never delete files.' };

  it('reads a reference and its probes, and refuses a probe for another task', () => {
    const input = parseHarnessLearningInput({
      reference: report(task.id, 'failed'),
      probes: [
        {
          candidate: { scope: 'invariant', edits: [edit], notes: 'a probe' },
          report: report(task.id, 'succeeded'),
        },
      ],
    });
    expect(input.reference.taskId).toBe(task.id);
    expect(input.probes).toHaveLength(1);
    expect(input.probes[0]?.candidate.edits).toEqual([edit]);
    expect(() =>
      parseHarnessLearningInput({
        reference: report(task.id, 'failed'),
        probes: [
          {
            candidate: { scope: 'invariant', edits: [edit], notes: 'a probe' },
            report: report('another-task', 'succeeded'),
          },
        ],
      }),
    ).toThrow('not the reference task');
  });

  it('refuses a malformed report, a bad scope, and a delete carrying content', () => {
    expect(() =>
      parseHarnessLearningInput({
        reference: { ...report(task.id, 'failed'), toolCalls: -1 },
        probes: [],
      }),
    ).toThrow('toolCalls');
    expect(() =>
      parseHarnessLearningInput({
        reference: report(task.id, 'failed'),
        probes: [
          {
            candidate: { scope: 'other', edits: [], notes: '' },
            report: report(task.id, 'succeeded'),
          },
        ],
      }),
    ).toThrow('scope');
    expect(() =>
      parseHarnessLearningInput({
        reference: report(task.id, 'failed'),
        probes: [
          {
            candidate: {
              scope: 'invariant',
              edits: [{ op: 'delete', path: 'guardrails.md', content: 'x' }],
              notes: '',
            },
            report: report(task.id, 'succeeded'),
          },
        ],
      }),
    ).toThrow('must carry no content');
  });
});

describe('one Propose-Probe-Compose round', () => {
  const guardrail = candidate('invariant', [
    { op: 'write', path: 'guardrails.md', content: 'Never delete files. Reopen every output before finishing.' },
  ]);

  it('keeps a supported single-component edit, re-runs it, and records the experience', async () => {
    const { result, port } = await run({
      candidates: [guardrail],
      execute: ({ label }) => report(task.id, label === 'composed' ? 'succeeded' : 'succeeded'),
      reflect: () => Promise.resolve(lesson),
    });
    expect(result.keptBase).toBe(false);
    expect(result.harness.files.find((file) => file.path === 'guardrails.md')?.content).toContain('Reopen');
    expect(result.decisions).toHaveLength(1);
    expect(result.decisions[0]?.path).toBe('guardrails.md');
    expect(result.decisions[0]?.action).toBe('kept');
    expect(result.decisions[0]?.evidence).toContain('1 probe(s)');
    expect(port.executed).toEqual(['invariant:invariant', 'composed']);
    expect(result.entry?.experience).toEqual(lesson);
    expect(result.library.entries).toHaveLength(1);
    expect(result.final.outcome).toBe('succeeded');
  });

  it('keeps the base when the candidate hurts, changes several components, or is invalid', async () => {
    const hurt = await run({
      candidates: [guardrail],
      execute: () => report(task.id, 'failed'),
      reference: report(task.id, 'succeeded'),
    });
    expect(hurt.result.keptBase).toBe(true);
    expect(hurt.result.entry).toBeNull();
    expect(hurt.result.final.outcome).toBe('succeeded');

    const confounded = await run({
      candidates: [
        candidate('invariant', [
          { op: 'write', path: 'guardrails.md', content: 'Never delete files. Reopen outputs.' },
          { op: 'write', path: 'tool_guidance.md', content: 'Use search after 2024. Retry once.' },
        ]),
      ],
    });
    expect(confounded.result.keptBase).toBe(true);
    expect(confounded.result.probes[0]?.contrast.verdict).toBe('confounded');

    const invalid = await run({
      candidates: [
        candidate('domain', [{ op: 'write', path: 'systemprompt.md', content: 'Load {{ skill }}.' }]),
      ],
    });
    expect(invalid.result.keptBase).toBe(true);
    expect(invalid.result.rejected[0]?.reason).toContain('does not validate');
    expect(invalid.port.executed).toEqual([]);
  });

  it('keeps the base when no candidate is proposed', async () => {
    const { result, port } = await run({ candidates: [] });
    expect(result.keptBase).toBe(true);
    expect(result.decisions).toEqual([]);
    expect(port.executed).toEqual([]);
  });

  it('rejects a probe that reports on a different task', async () => {
    const { result } = await run({
      candidates: [guardrail],
      execute: () => report('another-task', 'succeeded'),
    });
    expect(result.keptBase).toBe(true);
    expect(result.rejected[0]?.reason).toContain('reported on another-task');
  });

  it('keeps the base if the composed run reports on another task', async () => {
    const { result } = await run({
      candidates: [guardrail],
      execute: ({ label }) =>
        label === 'composed' ? report('another-task', 'succeeded') : report(task.id, 'succeeded'),
    });
    expect(result.keptBase).toBe(true);
    expect(result.decisions.some((decision) => decision.evidence.includes('reported on another-task'))).toBe(true);
    expect(result.entry).toBeNull();
  });

  it('keeps the base if the composed harness cannot be executed', async () => {
    const { result } = await run({
      candidates: [guardrail],
      execute: ({ label }) => {
        if (label === 'composed') {
          throw new Error('the sandbox did not start');
        }
        return report(task.id, 'succeeded');
      },
    });
    expect(result.keptBase).toBe(true);
    expect(result.decisions.some((decision) => decision.evidence.includes('the sandbox did not start'))).toBe(true);
    expect(result.final.outcome).toBe('failed');
  });

  it('is dev-only, refuses a mismatched reference, and refuses an invalid base', async () => {
    await expect(
      runHarnessLearning({
        task: { ...task, split: 'test' },
        base,
        reference: report(task.id, 'failed'),
        library: EMPTY_LIBRARY,
        ports: ports({}),
        now: () => '2026-10-26T00:00:00.000Z',
      }),
    ).rejects.toThrow('dev-only');
    await expect(
      runHarnessLearning({
        task,
        base,
        reference: report('other', 'failed'),
        library: EMPTY_LIBRARY,
        ports: ports({}),
        now: () => '2026-10-26T00:00:00.000Z',
      }),
    ).rejects.toThrow('not the task under refinement');
    await expect(
      runHarnessLearning({
        task,
        base: { files: [{ path: 'README.md', content: 'x' }] },
        reference: report(task.id, 'failed'),
        library: EMPTY_LIBRARY,
        ports: ports({}),
        now: () => '2026-10-26T00:00:00.000Z',
      }),
    ).rejects.toThrow('base harness does not validate');
  });

  it('does not store the same adopted harness twice', async () => {
    const first = await run({
      candidates: [guardrail],
      reflect: () => Promise.resolve(lesson),
    });
    const port = ports({ candidates: [guardrail], reflect: () => Promise.resolve(lesson) });
    const second = await runHarnessLearning({
      task,
      base,
      reference: report(task.id, 'failed'),
      library: first.result.library,
      ports: port,
      now: () => '2026-10-27T00:00:00.000Z',
    });
    expect(second.library.entries).toHaveLength(1);
    expect(second.entry?.id).toBe(first.result.entry?.id);
  });
});
