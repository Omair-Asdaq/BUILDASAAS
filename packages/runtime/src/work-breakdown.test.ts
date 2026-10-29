import { describe, expect, it } from 'vitest';

import {
  breakdownInstructions,
  currentFiles,
  parseWorkBreakdown,
  renderBreakdown,
  renderCurrentFiles,
  stepInstruction,
  stepRange,
} from './work-breakdown.js';
import type { WorkBreakdown } from './work-breakdown.js';

const step = (title: string, changes: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  title,
  changes,
  ...extra,
});

describe('parsing a work breakdown', () => {
  it('keeps the steps a planner named, with clean paths, around any prose', () => {
    const reply = `Here is the plan:\n${JSON.stringify({
      conventions: ' TypeScript, ESM, vitest ',
      steps: [
        step('add proration', ['./src/pay/proration.ts', 'src\\pay\\salary.ts'], { reads: ['src/pay/types.ts'], done: 'prorate() exists' }),
        step('', ['src/index.ts']),
      ],
    })}`;
    expect(parseWorkBreakdown(reply)).toEqual({
      conventions: 'TypeScript, ESM, vitest',
      steps: [
        {
          title: 'add proration',
          changes: ['src/pay/proration.ts', 'src/pay/salary.ts'],
          reads: ['src/pay/types.ts'],
          done: 'prorate() exists',
        },
        { title: 'step 2', changes: ['src/index.ts'], reads: [], done: '' },
      ],
    });
  });

  it('drops paths outside the repository or under a protected directory, and steps left with none', () => {
    const parsed = parseWorkBreakdown(
      JSON.stringify({
        steps: [
          step('escape', ['../outside.ts', '/etc/passwd', 'C:/x.ts', 'node_modules/x/index.js', '.git/config']),
          step('real', ['src/a.ts', 'src/a.ts', 3, null]),
          step('nothing', 'src/b.ts'),
        ],
      }),
    );
    expect(parsed?.steps).toEqual([{ title: 'real', changes: ['src/a.ts'], reads: [], done: '' }]);
  });

  it('merges the steps past the bound into the last one it keeps', () => {
    const parsed = parseWorkBreakdown(
      JSON.stringify({
        steps: [
          step('one', ['a.ts']),
          step('two', ['b.ts'], { done: 'b works' }),
          step('three', ['b.ts', 'c.ts'], { reads: ['d.ts'], done: 'c works' }),
          step('four', ['e.ts']),
        ],
      }),
      2,
    );
    expect(parsed?.steps).toEqual([
      { title: 'one', changes: ['a.ts'], reads: [], done: '' },
      { title: 'two; three; four', changes: ['b.ts', 'c.ts', 'e.ts'], reads: ['d.ts'], done: 'b works c works' },
    ]);
  });

  it('reads a reply with no usable step as no breakdown', () => {
    for (const reply of [
      'First change a, then b.',
      '{"steps": [',
      '{"steps": []}',
      '{"steps": "change a"}',
      JSON.stringify({ steps: [step('empty', [])] }),
    ]) {
      expect(parseWorkBreakdown(reply)).toBeNull();
    }
  });
});

describe('what the planner and each coder reply are told', () => {
  const breakdown: WorkBreakdown = {
    conventions: 'TypeScript, ESM',
    steps: [
      { title: 'add the type', changes: ['src/types.ts'], reads: [], done: 'Period exists' },
      { title: 'use it', changes: ['src/a.ts', 'src/b.ts'], reads: ['src/types.ts'], done: '' },
      { title: 'export it', changes: ['src/index.ts'], reads: [], done: '' },
    ],
  };

  it('asks the planner for JSON and states the bound', () => {
    const text = breakdownInstructions(4);
    expect(text).toContain('Use at most 4 steps, and one step when the change is small');
    expect(text).toContain('{"conventions": string, "steps": [{"title": string, "changes": [string], "reads": [string], "done": string}]}');
  });

  it('renders the breakdown as the plan', () => {
    expect(renderBreakdown(breakdown)).toBe(
      [
        'Conventions: TypeScript, ESM',
        '',
        'Steps:',
        '1. add the type',
        '   Changes: src/types.ts. Done when: Period exists',
        '2. use it',
        '   Changes: src/a.ts, src/b.ts. Reads: src/types.ts.',
        '3. export it',
        '   Changes: src/index.ts.',
      ].join('\n'),
    );
  });

  it('names the step, what is already applied and what comes later', () => {
    expect(stepInstruction(breakdown, 0)).toBe(
      [
        'Make step 1 of 3 now, and only it: add the type.',
        'It changes src/types.ts. Done when: Period exists',
        'Leave steps 2 to 3 to the replies after this one.',
      ].join('\n'),
    );
    expect(stepInstruction(breakdown, 1)).toContain('Step 1 is already applied. Leave step 3 to the replies after this one.');
    expect(stepInstruction(breakdown, 2)).toContain('Steps 1 to 2 are already applied. It is the last step.');
    expect(() => stepInstruction(breakdown, 3)).toThrow(/no step 4 of 3/);
    expect(stepRange(2, 2, true)).toBe('Step 2');
    expect(stepRange(1, 4)).toBe('steps 1 to 4');
  });

  it('shows the current files within the bound, naming the ones past it, fenced as data', () => {
    const state = new Map([
      ['src/a.ts', 'a'.repeat(30)],
      ['src/b.ts', 'b'.repeat(30)],
      ['src/c.ts', 'c'.repeat(10)],
    ]);
    const current = currentFiles(state, ['./src/a.ts', 'src/new.ts', 'src/b.ts', 'src/c.ts', 'src/a.ts'], 45);
    expect(current).toEqual({
      files: [
        { path: 'src/a.ts', content: 'a'.repeat(30) },
        { path: 'src/c.ts', content: 'c'.repeat(10) },
      ],
      omitted: ['src/b.ts'],
    });
    const text = renderCurrentFiles(current, 'f1');
    expect(text.split('<<<NOW-f1>>>')).toHaveLength(4);
    expect(text).toContain('copy\neach search text from here');
    expect(text).toContain('… not shown, past the bound: src/b.ts');
    expect(renderCurrentFiles({ files: [], omitted: [] }, 'f1')).toBe('');
  });
});
