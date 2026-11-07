import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  applyHarnessEdit,
  applyHarnessEdits,
  componentOf,
  harnessContent,
  harnessDiff,
  harnessDigest,
  loadHarnessDirectory,
  normalizeHarnessPath,
  validateHarness,
  writeHarnessDirectory,
} from './harness.js';
import type { Harness } from './harness.js';

const base: Harness = {
  files: [
    {
      path: 'systemprompt.md',
      content: 'You are an analyst. When reconciling a schedule, load the `reconcile` skill.',
    },
    { path: 'guardrails.md', content: 'Never delete files outside the project.' },
    { path: 'LongTermMEMORY.md', content: 'The schedule and the budget are reconciled by customer.' },
    { path: 'tool_guidance.md', content: 'Use search for facts after 2024.' },
    {
      path: 'skills/reconcile/SKILL.md',
      content: '---\nname: reconcile\ndescription: Reconcile schedule, venue and budget\n---\nRun scripts/check.py.',
    },
    { path: 'skills/reconcile/scripts/check.py', content: 'print("ok")\n' },
    {
      path: 'sub_agents/explorer/AGENT.md',
      content: '---\nmode: subagent\ndescription: Return a small citable table\n---\nReturn a table.',
    },
    { path: 'scripts/inspect.py', content: 'print("inspect")\n' },
    { path: 'plugin/watchdog.ts', content: 'export const warning = true;\n' },
  ],
};

const replace = (harness: Harness, path: string, content: string): Harness => ({
  files: harness.files.map((file) => (file.path === path ? { path, content } : file)),
});

const problems = (harness: Harness): string => validateHarness(harness).problems.join(' | ');

describe('the editable harness surface', () => {
  it('accepts the eight components in a well-formed harness', () => {
    expect(validateHarness(base)).toEqual({ ok: true, problems: [] });
    expect(componentOf('systemprompt.md')?.kind).toBe('always-on');
    expect(componentOf('skills/reconcile/SKILL.md')?.kind).toBe('skill');
    expect(componentOf('sub_agents/explorer/AGENT.md')?.kind).toBe('subagent');
    expect(componentOf('scripts/inspect.py')?.kind).toBe('script');
    expect(componentOf('plugin/watchdog.ts')?.kind).toBe('plugin');
    expect(componentOf('README.md')).toBeNull();
  });

  it('refuses a path off the editable surface and a duplicate', () => {
    expect(problems({ files: [...base.files, { path: 'README.md', content: 'notes' }] })).toContain(
      'not on the editable harness surface',
    );
    expect(problems({ files: [...base.files, base.files[0] as (typeof base.files)[number]] })).toContain(
      'duplicate component path',
    );
  });

  it('refuses template braces in always-on text', () => {
    expect(problems(replace(base, 'guardrails.md', 'Never delete {{ project }} files.'))).toContain(
      'template braces',
    );
    // A single brace is a normal character; only the two template forms are refused.
    expect(validateHarness(replace(base, 'guardrails.md', 'Never delete {project} files.')).ok).toBe(true);
  });

  it('refuses a skill that no always-on component names', () => {
    const untriggered = replace(base, 'systemprompt.md', 'You are an analyst.');
    expect(problems(untriggered)).toContain('never named in systemprompt.md or guardrails.md');
    // A guardrail is a valid trigger site too.
    const triggeredByGuardrail = replace(
      replace(base, 'systemprompt.md', 'You are an analyst.'),
      'guardrails.md',
      'When reconciling, load the `reconcile` skill.',
    );
    expect(validateHarness(triggeredByGuardrail).ok).toBe(true);
    // Memory and tool guidance are always-on too, but neither names a skill's entry point.
    const triggeredOnlyByMemory = replace(
      replace(base, 'systemprompt.md', 'You are an analyst.'),
      'LongTermMEMORY.md',
      'Load the `reconcile` skill.',
    );
    expect(validateHarness(triggeredOnlyByMemory).ok).toBe(false);
  });

  it('refuses a skill without frontmatter, with a mismatched name, or with no description', () => {
    expect(problems(replace(base, 'skills/reconcile/SKILL.md', 'Run it.'))).toContain('no frontmatter');
    expect(
      problems(
        replace(
          base,
          'skills/reconcile/SKILL.md',
          '---\nname: other\ndescription: x\n---\nRun scripts/check.py.',
        ),
      ),
    ).toContain('must match its directory');
    expect(
      problems(replace(base, 'skills/reconcile/SKILL.md', '---\nname: reconcile\n---\nRun scripts/check.py.')),
    ).toContain('no description');
  });

  it('refuses a subagent without `mode: subagent` or a description', () => {
    expect(
      problems(
        replace(
          base,
          'sub_agents/explorer/AGENT.md',
          '---\ndescription: Explore\n---\nReturn a table.',
        ),
      ),
    ).toContain('mode: subagent');
    expect(
      problems(replace(base, 'sub_agents/explorer/AGENT.md', '---\nmode: subagent\n---\nReturn a table.')),
    ).toContain('no description');
  });

  it('refuses a script a component names but the harness does not ship', () => {
    expect(
      problems(
        replace(
          base,
          'skills/reconcile/SKILL.md',
          '---\nname: reconcile\ndescription: x\n---\nRun scripts/missing.py.',
        ),
      ),
    ).toContain('no such script ships');
    expect(
      problems(replace(base, 'systemprompt.md', 'You are an analyst. Load `reconcile` and run scripts/missing.py.')),
    ).toContain('no such script ships');
  });

  it('refuses a loose file in a skill directory, which would be discarded at load', () => {
    expect(
      problems({ files: [...base.files, { path: 'skills/reconcile/helpers.py', content: 'print(1)' }] }),
    ).toContain('off the editable surface');
  });

  it('refuses a path that escapes the harness', () => {
    expect(() => normalizeHarnessPath('../etc/passwd')).toThrow('..');
    expect(() => normalizeHarnessPath('/absolute/path')).toThrow('must be relative');
    expect(() => normalizeHarnessPath('C:\\workspace\\systemprompt.md')).toThrow('must be relative');
  });
});

describe('editing and diffing a harness', () => {
  it('writes, replaces and deletes a component, and a delete of an absent path is refused', () => {
    const added = applyHarnessEdit(base, {
      op: 'write',
      path: 'skills/reconcile/SKILL.md',
      content: '---\nname: reconcile\ndescription: x\n---\nRun scripts/check.py and scripts/inspect.py.',
    });
    expect(harnessContent(added, 'skills/reconcile/SKILL.md')).toContain('scripts/inspect.py');
    const deleted = applyHarnessEdit(base, { op: 'delete', path: 'plugin/watchdog.ts' });
    expect(harnessContent(deleted, 'plugin/watchdog.ts')).toBeNull();
    expect(() => applyHarnessEdit(base, { op: 'delete', path: 'plugin/absent.ts' })).toThrow('not in the harness');
    expect(() => applyHarnessEdit(base, { op: 'write', path: 'README.md', content: 'x' })).toThrow(
      'not on the editable harness surface',
    );
  });

  it('refuses a candidate that edits one path twice', () => {
    expect(() =>
      applyHarnessEdits(base, [
        { op: 'write', path: 'guardrails.md', content: 'a' },
        { op: 'delete', path: 'guardrails.md' },
      ]),
    ).toThrow('more than once');
  });

  it('reports one change per path, in path order, and the digest follows the content', () => {
    const child = applyHarnessEdits(base, [
      { op: 'write', path: 'guardrails.md', content: 'Never delete files.' },
      { op: 'write', path: 'plugin/second.ts', content: 'export const second = true;\n' },
    ]);
    const diff = harnessDiff(base, child);
    expect(diff.map((change) => [change.path, change.kind])).toEqual([
      ['guardrails.md', 'changed'],
      ['plugin/second.ts', 'added'],
    ]);
    expect(harnessDigest(base)).not.toBe(harnessDigest(child));
    expect(harnessDigest(child)).toBe(harnessDigest({ files: [...child.files].reverse() }));
  });
});

describe('loading a harness directory', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('loads every file, not only the ones that look like components', () => {
    const root = mkdtempSync(join(tmpdir(), 'buildasaas-harness-'));
    roots.push(root);
    mkdirSync(join(root, 'skills', 'reconcile'), { recursive: true });
    writeFileSync(join(root, 'systemprompt.md'), 'Load the `reconcile` skill.\n', 'utf8');
    writeFileSync(join(root, 'skills', 'reconcile', 'SKILL.md'), '---\nname: reconcile\ndescription: x\n---\n', 'utf8');
    writeFileSync(join(root, 'NOTES.md'), 'a file off the surface\n', 'utf8');
    const loaded = loadHarnessDirectory(root);
    expect(loaded.files.map((file) => file.path)).toEqual(['NOTES.md', 'skills/reconcile/SKILL.md', 'systemprompt.md']);
    expect(validateHarness(loaded).problems.join(' | ')).toContain('NOTES.md');
  });

  it('writes a harness and reads it back unchanged', () => {
    const root = mkdtempSync(join(tmpdir(), 'buildasaas-harness-write-'));
    roots.push(root);
    writeHarnessDirectory(root, base);
    const loaded = loadHarnessDirectory(root);
    expect(loaded.files).toHaveLength(base.files.length);
    expect(loaded.files.map((file) => file.path).sort()).toEqual(
      base.files.map((file) => file.path).sort(),
    );
    expect(harnessContent(loaded, 'guardrails.md')).toContain('Never delete files');
    expect(validateHarness(loaded).ok).toBe(true);
  });
});
