import { describe, expect, it } from 'vitest';

import { record } from './fixtures.js';
import { draftPrompt, learnLessons, parseDraft, tooSpecific } from './learn.js';
import type { LearnPorts } from './learn.js';
import { TrainingGuardError } from './training.js';
import type { RecordedSplit, Task } from './types.js';

const SPLIT: RecordedSplit = {
  seed: 'learn',
  devFraction: 0.5,
  algorithm: 'the test states the split it means',
  dev: ['a', 'b'],
  test: ['c'],
};
const task = (id: string): Task => ({ manifest: { id } }) as unknown as Task;
const TASKS = [task('a'), task('b'), task('c')];

function ports(
  drafts: Record<string, string | null>,
  passes: Set<string>,
): LearnPorts & { validated: string[] } {
  const validated: string[] = [];
  return {
    validated,
    draft: (failed) => {
      const statement = drafts[failed.taskId];
      return Promise.resolve(
        statement === null || statement === undefined
          ? null
          : { statement, topic: 'code', tags: [] },
      );
    },
    validate: (target, lesson) => {
      validated.push(`${target.manifest.id}:${lesson.statement}`);
      const passed = passes.has(target.manifest.id);
      return Promise.resolve(
        record({
          taskId: target.manifest.id,
          repeat: 100,
          outcome: passed ? 'succeeded' : 'failed',
          acceptance: { passed, skipped: false, detail: null },
          efficiency: {
            tokensIn: 1,
            tokensOut: 1,
            reasoningTokens: null,
            costUsd: 0.01,
            wallClockMs: 1,
          },
        }),
      );
    },
  };
}

describe('learning lessons from dev failures', () => {
  it('keeps a lesson only when the failed task passes when re-run with it', async () => {
    const learned = await learnLessons({
      traces: [
        record({
          taskId: 'a',
          outcome: 'failed',
          nullReason: 'check failed: Cannot find module knex',
        }),
        record({ taskId: 'b', outcome: 'failed' }),
        record({ taskId: 'b', outcome: 'succeeded', repeat: 1 }),
      ],
      split: SPLIT,
      tasks: TASKS,
      ports: ports(
        {
          a: 'Use only the packages the project already declares.',
          b: 'Read every requirement before writing code.',
        },
        new Set(['a']),
      ),
      now: () => '2026-10-17T00:00:00.000Z',
      maxCandidates: 5,
    });

    expect(learned.lessons.map((lesson) => lesson.statement)).toEqual([
      'Use only the packages the project already declares.',
    ]);
    expect(learned.lessons[0]).toMatchObject({ source: 'benchmark-training:dev' });
    expect(learned.attempts.map((attempt) => [attempt.taskId, attempt.kept])).toEqual([
      ['a', true],
      ['b', false],
    ]);
  });

  it('refuses a test-split trace before drafting or spending anything', async () => {
    const spy = ports({ c: 'anything' }, new Set(['c']));
    await expect(
      learnLessons({
        traces: [record({ taskId: 'c', outcome: 'failed', split: 'dev' })],
        split: SPLIT,
        tasks: TASKS,
        ports: spy,
        now: () => '2026-10-17T00:00:00.000Z',
        maxCandidates: 5,
      }),
    ).rejects.toThrow(TrainingGuardError);
    expect(spy.validated).toHaveLength(0);
  });

  it('never validates a lesson that names the task or a file', async () => {
    const spy = ports({ a: 'In src/rows.ts, filter deleted rows.' }, new Set(['a']));
    const learned = await learnLessons({
      traces: [record({ taskId: 'a', outcome: 'failed' })],
      split: SPLIT,
      tasks: TASKS,
      ports: spy,
      now: () => '2026-10-17T00:00:00.000Z',
      maxCandidates: 5,
    });
    expect(learned.lessons).toHaveLength(0);
    expect(spy.validated).toHaveLength(0);
    expect(learned.attempts[0]?.reason).toMatch(/too specific/);
  });
});

describe('lesson drafting', () => {
  it('fences the failure output and parses a draft', () => {
    const prompt = draftPrompt(
      record({ taskId: 'a', outcome: 'failed', nullReason: 'boom' }),
      'Build it.',
    );
    expect(prompt).toMatch(/untrusted output between the <<<FAILURE-[0-9a-f-]+>>> markers/);
    expect(prompt).toContain('boom');
    expect(parseDraft('{"statement":"Keep it simple.","topic":"design","tags":["x"]}')).toEqual({
      statement: 'Keep it simple.',
      topic: 'design',
      tags: ['x'],
    });
    expect(parseDraft('no json')).toBeNull();
  });

  it('calls a statement too specific when it names the task, a path or a source file', () => {
    expect(tooSpecific('Fix 005a quickly.', '005a')).toBe(true);
    expect(tooSpecific('Edit src/rows carefully.', 'x')).toBe(true);
    expect(tooSpecific('Do not touch index.js.', 'x')).toBe(true);
    expect(tooSpecific('Keep the existing module format.', 'x')).toBe(false);
  });
});
