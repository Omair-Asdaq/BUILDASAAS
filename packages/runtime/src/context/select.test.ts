import { describe, expect, it } from 'vitest';

import { renderWorkspaceContext } from '../agent-path.js';
import {
  ADAPTIVE_BUDGET_CHARS,
  CONTEXT_POLICY_VERSION,
  FIXED_MAX_TOTAL_CHARS,
  renderAllFiles,
  selectContext,
  summarizeManifest,
} from './select.js';

const FENCE = '00000000-0000-4000-8000-000000000000';

function repository(): Map<string, string> {
  return new Map<string, string>([
    ['AGENTS.md', 'Never remove the audit log.'],
    // Three fillers that, in path order, take the fixed rule's whole 60,000-character bound.
    ['a-first-alphabetically.ts', 'x'.repeat(19_950)],
    ['b-second.ts', 'y'.repeat(19_950)],
    ['c-third.ts', 'z'.repeat(19_950)],
    ['package.json', '{"type":"module"}'],
    ['pnpm-lock.yaml', 'lock'.repeat(5_000)],
    [
      'src/audit-log.ts',
      "import { clock } from './clock.js';\nexport function appendAudit() { return clock(); }\n",
    ],
    ['src/clock.ts', 'export const clock = () => 0;\n'],
    ['test/audit-log.test.ts', "import { appendAudit } from '../src/audit-log.js';\n"],
  ]);
}

describe('the fixed rule is the original listing, unchanged', () => {
  it('renders byte for byte what renderWorkspaceContext always rendered', () => {
    const files = repository();
    const selected = selectContext(files, {
      stage: 'code',
      spec: 'anything',
      policy: 'fixed',
      fenceId: FENCE,
    });
    expect(selected.rendered).toBe(renderWorkspaceContext(files, FENCE));
    expect(selected.impact).toBeNull();
  });

  it('names what it shows and what it omitted, in path order, within its bound', () => {
    const { manifest } = renderAllFiles(repository(), FENCE);
    expect(manifest.policy).toBe('fixed');
    expect(manifest.included[0]?.path).toBe('AGENTS.md');
    expect(manifest.usedChars).toBeLessThanOrEqual(FIXED_MAX_TOTAL_CHARS);
    // Path order fills the bound with the three filler files; the code the task is about is cut.
    expect(manifest.omitted.map((entry) => entry.path)).toContain('src/audit-log.ts');
  });
});

describe('adaptive selection ranks by what the task points at', () => {
  const spec = 'appendAudit must also record the actor, in src/audit-log.ts.';

  it('shows the rules, the named file, its neighbour and its test before the filler', () => {
    const { manifest, rendered, impact } = selectContext(repository(), {
      stage: 'plan',
      spec,
      policy: 'adaptive',
      fenceId: FENCE,
    });
    const order = manifest.included.map((entry) => entry.path);
    expect(order.slice(0, 5)).toEqual([
      'AGENTS.md',
      'src/audit-log.ts',
      'src/clock.ts',
      'test/audit-log.test.ts',
      'package.json',
    ]);
    expect(manifest.included[1]?.reason).toMatch(/^named by the task: its path is named/);
    expect(manifest.usedChars).toBeLessThanOrEqual(ADAPTIVE_BUDGET_CHARS.plan);
    expect(manifest.policyVersion).toBe(CONTEXT_POLICY_VERSION);
    expect(impact?.seeds.map((seed) => seed.path)).toEqual(['src/audit-log.ts']);
    expect(rendered).toContain('those the task points at first');
    expect(rendered).toContain(`<<<REPO-${FENCE}>>>`);
  });

  it('never shows a lockfile, and says so', () => {
    const { manifest } = selectContext(repository(), {
      stage: 'code',
      spec,
      policy: 'adaptive',
      fenceId: FENCE,
    });
    expect(manifest.included.map((entry) => entry.path)).not.toContain('pnpm-lock.yaml');
    expect(manifest.omitted).toContainEqual({ path: 'pnpm-lock.yaml', reason: 'lockfile' });
  });

  it('shows a file the plan will change whole, past the per-file cut, when it fits', () => {
    const files = new Map([['src/big.ts', `export const big = 1;\n${'b'.repeat(30_000)}`]]);
    const { manifest } = selectContext(files, {
      stage: 'code',
      spec: 'grow it',
      plan: { filesToChange: ['src/big.ts'] },
      policy: 'adaptive',
      fenceId: FENCE,
    });
    expect(manifest.included[0]).toMatchObject({ path: 'src/big.ts', truncated: false });
  });

  it('cuts a related file to the room left rather than dropping it', () => {
    const files = new Map([
      ['src/audit-log.ts', `export function appendAudit() {}\n${'a'.repeat(19_000)}`],
      ['src/audit-log-helpers.ts', `import './audit-log.js';\n${'h'.repeat(19_000)}`],
      ['test/audit-log.test.ts', `import '../src/audit-log.js';\n${'t'.repeat(19_000)}`],
    ]);
    const { manifest } = selectContext(files, {
      stage: 'qa',
      spec,
      policy: 'adaptive',
      fenceId: FENCE,
    });
    expect(manifest.usedChars).toBeLessThanOrEqual(ADAPTIVE_BUDGET_CHARS.qa);
    expect(manifest.included.some((entry) => entry.truncated)).toBe(true);
    expect(manifest.included.map((entry) => entry.path)[0]).toBe('src/audit-log.ts');
  });
});

describe('broad selection', () => {
  it('shows more than the fixed rule on a repository the fixed bound cuts', () => {
    const files = repository();
    const fixed = selectContext(files, {
      stage: 'plan',
      spec: 'x',
      policy: 'fixed',
      fenceId: FENCE,
    });
    const broad = selectContext(files, {
      stage: 'plan',
      spec: 'x',
      policy: 'broad',
      fenceId: FENCE,
    });
    expect(broad.manifest.included.length).toBeGreaterThan(fixed.manifest.included.length);
    expect(broad.manifest.omitted).toEqual([]);
  });
});

describe('a manifest in a trace', () => {
  it('keeps counts, not the file list', () => {
    const { manifest } = selectContext(repository(), {
      stage: 'plan',
      spec: 'x',
      policy: 'adaptive',
      fenceId: FENCE,
    });
    expect(summarizeManifest(manifest)).toEqual({
      policy: 'adaptive',
      policyVersion: CONTEXT_POLICY_VERSION,
      stage: 'plan',
      usedChars: manifest.usedChars,
      budgetChars: ADAPTIVE_BUDGET_CHARS.plan,
      included: manifest.included.length,
      omitted: manifest.omitted.length,
    });
  });
});
