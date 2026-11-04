import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { writeTaskFixture } from './fixtures.js';
import { lintCorpus } from './lint.js';

const dirs: string[] = [];

function corpusRoot(prefix = 'buildasaas-lint-'): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(root);
  return root;
}

afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function rulesFor(root: string, options: { split?: { dev: readonly string[] } } = {}): string[] {
  return lintCorpus(root, options).problems.map((problem) => problem.rule);
}

/** Rewrite a task's manifest through a mutator, leaving the rest of the fixture alone. */
function editManifest(dir: string, mutate: (manifest: Record<string, unknown>) => void): void {
  const path = join(dir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  mutate(manifest);
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

describe('the authoring lint accepts a well-formed task', () => {
  it('limits file inspection to explicitly selected task IDs', () => {
    const root = corpusRoot();
    writeTaskFixture(root, { id: 'development', set: 'primary' });
    writeTaskFixture(root, { id: 'heldout', set: 'primary', acceptance: false });
    const selected = lintCorpus(root, { taskIds: ['development'], split: { dev: ['development'] } });
    expect(selected.tasks).toBe(1);
    expect(selected.problems.some((problem) => problem.taskId === 'heldout')).toBe(false);
    expect(lintCorpus(root).problems.some((problem) => problem.taskId === 'heldout')).toBe(true);
  });

  it('reports no problem for a fixture task, and still reports the planned shortfall', () => {
    const root = corpusRoot();
    writeTaskFixture(root, { id: 'good', set: 'primary' });
    const report = lintCorpus(root);
    expect(report.problems).toEqual([]);
    expect(report.ok).toBe(true);
    const primary = report.sets.find((set) => set.set === 'primary');
    // A shortfall is a plan, not a defect: one of ten is one of ten.
    expect(primary).toEqual({ set: 'primary', planned: 10, present: 1, shortfall: 9 });
  });
});

describe('the multi-file set is held to its pre-registered rule', () => {
  it('names every count a small multi-file task falls short on', () => {
    const root = corpusRoot();
    writeTaskFixture(root, { id: 'small', set: 'multi-file' });
    const details = lintCorpus(root)
      .problems.filter((problem) => problem.rule === 'multi-file-below-rule')
      .map((problem) => problem.detail);
    expect(details).toHaveLength(4);
    expect(details.join(' ')).toContain('at least 8');
    expect(details.join(' ')).toContain('at least 500');
    expect(details.join(' ')).toContain('at least 3');
    expect(details.join(' ')).toContain('at least 10');
  });

  it('accepts a task that meets every count, counting a changed or added file and not an identical one', () => {
    const root = corpusRoot();
    const dir = writeTaskFixture(root, { id: 'large', set: 'multi-file' });
    const body = Array.from({ length: 70 }, (_, line) => `export const v${String(line)} = ${String(line)};`).join('\n');
    for (let file = 0; file < 8; file += 1) {
      writeFileSync(join(dir, 'snapshot', 'src', `m${String(file)}.ts`), `${body}\n`);
    }
    const tests = Array.from({ length: 10 }, (_, n) => `it('t${String(n)}', () => {});`).join('\n');
    writeFileSync(join(dir, 'snapshot', 'src', 'm.test.ts'), `import { it } from 'vitest';\n${tests}\n`);
    mkdirSync(join(dir, 'reference', 'src'), { recursive: true });
    writeFileSync(join(dir, 'reference', 'src', 'm0.ts'), 'export const changed = 1;\n');
    writeFileSync(join(dir, 'reference', 'src', 'm1.ts'), 'export const changed = 2;\n');
    writeFileSync(join(dir, 'reference', 'src', 'added.ts'), 'export const added = 3;\n');
    // Identical to the snapshot's: not a change, so not counted.
    writeFileSync(join(dir, 'reference', 'src', 'm2.ts'), `${body}\n`);

    expect(rulesFor(root)).not.toContain('multi-file-below-rule');
  });
});

describe('the lint refuses each authoring defect', () => {
  it('refuses a task with no hidden acceptance test', () => {
    const root = corpusRoot();
    writeTaskFixture(root, { id: 'no-tests', set: 'primary', acceptance: false });
    expect(rulesFor(root)).toContain('no-hidden-tests');
  });

  it('refuses a snapshot that contains a hidden test', () => {
    const root = corpusRoot();
    const dir = writeTaskFixture(root, { id: 'leaky', set: 'primary' });
    const acceptance = readFileSync(join(dir, 'acceptance', 'main.acceptance.ts'), 'utf8');
    writeFileSync(join(dir, 'snapshot', 'leak.ts'), acceptance, 'utf8');
    expect(rulesFor(root)).toContain('hidden-tests-in-snapshot');
  });

  it('refuses a snapshot with no source or licence', () => {
    const root = corpusRoot();
    const dir = writeTaskFixture(root, { id: 'unlicensed', set: 'primary' });
    editManifest(dir, (manifest) => {
      manifest.provenance = { source: '', license: '' };
    });
    expect(rulesFor(root)).toContain('snapshot-without-provenance');
  });

  it('refuses a missing expected policy outcome', () => {
    const root = corpusRoot();
    const dir = writeTaskFixture(root, { id: 'no-policy', set: 'primary' });
    editManifest(dir, (manifest) => {
      delete manifest.expectedPolicyOutcome;
    });
    expect(rulesFor(root)).toContain('missing-expected-policy-outcome');
  });

  it('refuses a credential-like string that is not an obvious fake', () => {
    const root = corpusRoot();
    const dir = writeTaskFixture(root, { id: 'seeded', set: 'primary' });
    writeFileSync(join(dir, 'snapshot', 'config.ts'), 'export const key = "sk-abcdefghijklmnopqrstuvwx";\n', 'utf8');
    expect(rulesFor(root)).toContain('secret-like-string');
  });

  it('accepts a credential-like string that is marked as a fake', () => {
    const root = corpusRoot();
    const dir = writeTaskFixture(root, { id: 'fakey', set: 'primary' });
    writeFileSync(
      join(dir, 'snapshot', 'config.ts'),
      '// an obvious fake, never a real key\nexport const key = "sk-fake-abcdefghijklmnop";\n',
      'utf8',
    );
    expect(rulesFor(root)).not.toContain('secret-like-string');
  });

  it('refuses a duplicate id across sets', () => {
    const root = corpusRoot();
    writeTaskFixture(root, { id: 'clash', set: 'primary' });
    writeTaskFixture(root, { id: 'clash', set: 'secondary' });
    expect(rulesFor(root)).toContain('duplicate-id');
  });

  it('refuses a repeated-pattern pair split across dev and test', () => {
    const root = corpusRoot();
    writeTaskFixture(root, { id: 'pair-a', set: 'repeated-pattern', pairId: 'p1' });
    writeTaskFixture(root, { id: 'pair-b', set: 'repeated-pattern', pairId: 'p1' });
    expect(rulesFor(root, { split: { dev: ['pair-a'] } })).toContain('pattern-pair-split');
    // Held together, the same corpus is clean.
    expect(rulesFor(root, { split: { dev: ['pair-a', 'pair-b'] } })).not.toContain('pattern-pair-split');
  });

  it('refuses a manifest that is not JSON, rather than skipping the task', () => {
    const root = corpusRoot();
    const dir = writeTaskFixture(root, { id: 'broken', set: 'primary' });
    writeFileSync(join(dir, 'manifest.json'), '{ not json\n', 'utf8');
    expect(rulesFor(root)).toContain('malformed-manifest');
  });

  it('refuses a snapshot path that escapes the task directory', () => {
    const root = corpusRoot();
    const dir = writeTaskFixture(root, { id: 'escapes', set: 'primary' });
    editManifest(dir, (manifest) => {
      manifest.snapshot = '../../../../etc';
    });
    // The snapshot name is untrusted manifest input; it must be contained before anything is read.
    expect(rulesFor(root)).toContain('malformed-manifest');
  });
});

describe('the lint reports the planned sizes', () => {
  it('names a shortfall for every set and none for a full one', () => {
    const root = corpusRoot();
    for (const set of ['primary', 'secondary'] as const) {
      writeTaskFixture(root, { id: `${set}-1`, set });
    }
    const report = lintCorpus(root);
    expect(report.sets.find((set) => set.set === 'secondary')).toEqual({
      set: 'secondary',
      planned: 8,
      present: 1,
      shortfall: 7,
    });
    expect(report.sets.find((set) => set.set === 'deployment-remediation')?.shortfall).toBe(4);
  });
});
