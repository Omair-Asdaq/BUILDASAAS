import { describe, expect, it } from 'vitest';
import { PolicyEngine } from '@buildasaas/policy';
import type { SandboxRunRequest, SandboxRunResult, SandboxRunner } from '@buildasaas/sandbox';
import { Tracer } from '@buildasaas/observability';

import { buildAgentPath, parseCodeReply, resolveReply } from './agent-path.js';
import type { AgentPathDeps, PathCompletion, PathCompletionRequest, PathModel, WorkspacePort } from './agent-path.js';
import {
  CONTEXT_CEILINGS,
  CONTEXT_PROMPT_VERSION,
  exportedNames,
  importsOf,
  parseContextSpecification,
  pathsOutsidePackage,
  renderSelectedContext,
  repositoryMap,
  searchRepository,
  selectContext,
} from './context-selection.js';

const REPOSITORY = new Map<string, string>([
  ['package.json', '{ "name": "demo" }\n'],
  ['src/money.ts', 'export function roundHalfUp(value: number): number {\n  return Math.round(value);\n}\nexport const CENTS = 100;\n'],
  ['src/pay/salary.ts', "import { roundHalfUp } from '../money.js';\nexport interface Segment { from: string }\nexport function salaryLines(): number {\n  return roundHalfUp(1.5);\n}\n"],
  ['src/pay/payslip.ts', "import { salaryLines } from './salary.js';\nexport { salaryLines };\nexport type { Segment as Part } from './salary.js';\nexport function computePayslip(): number {\n  return salaryLines() + salaryLines();\n}\n"],
  ['src/reports/register.ts', "import { computePayslip } from '../pay/payslip.js';\nexport function register(): string {\n  return String(computePayslip());\n}\n"],
  ['src/pay/payslip.test.ts', "import { computePayslip } from './payslip.js';\n// computePayslip is tested here\n"],
]);

describe('the repository map', () => {
  it('names what each file exports, from declarations and export lists', () => {
    expect(exportedNames(REPOSITORY.get('src/money.ts') ?? '')).toEqual(['roundHalfUp', 'CENTS']);
    expect(exportedNames(REPOSITORY.get('src/pay/payslip.ts') ?? '')).toEqual(['computePayslip', 'salaryLines', 'Part']);
  });

  it('lists every file with its size and exports, and never a body', () => {
    const map = repositoryMap(REPOSITORY);
    expect(map.split('\n')).toHaveLength(REPOSITORY.size);
    expect(map).toContain('src/pay/salary.ts (6 lines, ');
    expect(map).toContain(': Segment, salaryLines');
    expect(map).not.toContain('Math.round');
  });
});

describe('a context specification', () => {
  it('is read leniently, with paths cleaned and absent lists empty', () => {
    const specification = parseContextSpecification(
      'Here: {"required": [{"path": "./src\\\\pay\\\\salary.ts", "reason": "edited"}, "src/money.ts"], "limits": {"files": 4, "chars": -1}}',
    );
    expect(specification.required.map((entry) => entry.path)).toEqual(['src/pay/salary.ts', 'src/money.ts']);
    expect(specification.optional).toEqual([]);
    expect(specification.limits).toEqual({ files: 4, chars: null });
  });

  it('names no file and no query only as a refusal', () => {
    expect(() => parseContextSpecification('{"required": [], "exclusions": ["src/"]}')).toThrow(/no file and no query/);
    expect(() => parseContextSpecification('no json')).toThrow(/no JSON object/);
  });
});

describe('the selector', () => {
  it('takes required files, then query matches, then optional files by priority, and records why', () => {
    const selection = selectContext({
      repository: REPOSITORY,
      specification: {
        required: [{ path: 'src/pay/salary.ts', reason: 'edited' }, { path: 'src/pay/nope.ts', reason: 'guessed' }],
        queries: [{ text: 'computePayslip', reason: 'callers' }],
        optional: [
          { path: 'package.json', reason: 'module format', priority: 3 },
          { path: 'src/money.ts', reason: 'rounding', priority: 1 },
        ],
        exclusions: ['src/reports/'],
        limits: { files: null, chars: null },
      },
      ceilings: CONTEXT_CEILINGS,
    });
    expect([...selection.files.keys()]).toEqual(['src/pay/salary.ts', 'src/money.ts', 'src/pay/payslip.test.ts', 'src/pay/payslip.ts', 'package.json']);
    expect(selection.unknownPaths).toEqual(['src/pay/nope.ts']);
    expect(selection.log).toContain('excluded: src/reports/register.ts (query "computePayslip": 2 match(es))');
    // What the edited file imports comes in as an outline, and an optional entry asking for it whole replaces it.
    expect(selection.log).toContain('added src/money.ts as an outline (imported by src/pay/salary.ts)');
    expect(selection.log).toContain('shown whole now: src/money.ts (optional, priority 1: rounding)');
    expect(selection.files.get('src/money.ts')).toBe(REPOSITORY.get('src/money.ts'));
    expect(selection.outlined.size).toBe(0);
    expect(selection.limitsHit).toEqual([]);
  });

  it('shows a file the change only reads as an outline, counted at its own size, and renders it so', () => {
    const selection = selectContext({
      repository: REPOSITORY,
      specification: {
        required: [{ path: 'src/pay/payslip.ts', reason: 'edited' }, { path: 'src/reports/register.ts', reason: 'a caller', use: 'read' }],
        queries: [],
        optional: [{ path: 'package.json', reason: 'module format', priority: 2, use: 'read' }],
        exclusions: [],
        limits: { files: null, chars: null },
      },
      ceilings: CONTEXT_CEILINGS,
    });
    expect([...selection.outlined].sort()).toEqual(['src/pay/salary.ts', 'src/reports/register.ts']);
    // An outline of a file that is not code is the file itself.
    expect(selection.files.get('package.json')).toBe(REPOSITORY.get('package.json'));
    expect(selection.files.get('src/reports/register.ts')).toBe('export function register(): string {\n  // … body not shown\n}');
    const view = renderSelectedContext({
      repository: REPOSITORY,
      selected: new Set(selection.files.keys()),
      outlined: selection.outlined,
      fenceId: 'f1',
    });
    expect(view).toContain('shown: 2 in full, and 2 as an outline of their exported declarations, bodies left out');
    expect(view).toContain('--- src/reports/register.ts (outline)\nexport function register(): string {\n  // … body not shown\n}');
    expect(view).not.toContain('String(computePayslip())');
    expect(view).toContain('--- src/pay/payslip.ts\nimport { salaryLines }');
  });

  it('resolves the relative imports of a file to repository paths', () => {
    const repository = new Map([
      ['src/a.ts', ''],
      ['src/lib/index.ts', ''],
      ['src/b.tsx', ''],
      ['src/c.js', ''],
    ]);
    const source = [
      "import { x } from './a.js';",
      "import {\n  y,\n} from './lib';",
      "export * from './b.js';",
      "const lazy = import('./c.js');",
      "import { z } from 'vitest';",
      "import { gone } from './missing.js';",
    ].join('\n');
    expect(importsOf('src/main.ts', source, repository)).toEqual(['src/a.ts', 'src/lib/index.ts', 'src/b.tsx', 'src/c.js']);
    expect(importsOf('src/pay/salary.ts', REPOSITORY.get('src/pay/salary.ts') ?? '', REPOSITORY)).toEqual(['src/money.ts']);
  });

  it('ranks query matches by how often they occur and needs every word', () => {
    expect(searchRepository(REPOSITORY, 'computePayslip').map((hit) => hit.path)).toEqual(['src/pay/payslip.test.ts', 'src/reports/register.ts', 'src/pay/payslip.ts']);
    expect(searchRepository(REPOSITORY, 'salaryLines roundHalfUp').map((hit) => hit.path)).toEqual(['src/pay/salary.ts']);
  });

  it('stops at the smaller of the specification and the ceilings, keeps earlier rounds, and says what it left out', () => {
    const selection = selectContext({
      repository: REPOSITORY,
      specification: {
        required: [{ path: 'src/money.ts', reason: '' }, { path: 'src/pay/salary.ts', reason: '' }, { path: 'src/pay/payslip.ts', reason: '' }],
        queries: [],
        optional: [],
        exclusions: [],
        limits: { files: 3, chars: null },
      },
      ceilings: { ...CONTEXT_CEILINGS, maxChars: 250 },
      already: new Map([['package.json', REPOSITORY.get('package.json') ?? '']]),
    });
    expect([...selection.files.keys()]).toEqual(['package.json', 'src/money.ts']);
    expect(selection.limitsHit).toHaveLength(2);
    expect(selection.limitsHit[0]).toMatch(/^characters \(250\): src\/pay\/salary\.ts/);
    expect(selection.limitsHit[1]).toMatch(/^files \(3\)|^characters/);
  });

  it('renders the map with only the selected bodies, and finds the files a failure names outside the package', () => {
    const view = renderSelectedContext({ repository: REPOSITORY, selected: new Set(['src/money.ts']), fenceId: 'f1' });
    expect(view).toContain('src/reports/register.ts (');
    expect(view).toContain('--- src/money.ts\nexport function roundHalfUp');
    expect(view).not.toContain('--- src/pay/salary.ts');
    expect(view).toContain('the other 5 are not');
    const output = 'FAIL src/pay/payslip.test.ts\n  at /workspace/src/reports/register.ts:2:10\n  in src/money.ts';
    expect(pathsOutsidePackage(output, REPOSITORY, new Set(['src/money.ts']))).toEqual(['src/pay/payslip.test.ts', 'src/reports/register.ts']);
  });
});

describe('search-and-replace edits', () => {
  const current = new Map([
    ['src/a.ts', 'const a = 1;\r\nconst b = 2;\r\nconst c = 1;\r\n'],
    ['src/b.ts', 'export const b = 2;\n'],
  ]);

  it('apply in order, keep a file’s line ends, and create new files', () => {
    const reply = parseCodeReply(
      {
        text: JSON.stringify({
          summary: 's',
          edits: [
            { path: 'src/a.ts', search: 'const b = 2;\nconst c', replace: 'const b = 3;\nconst c' },
            { path: 'src/a.ts', search: 'b = 3', replace: 'b = 4' },
            { path: 'src/new.ts', search: 'x = 1', replace: 'y = 1' },
          ],
          files: [{ path: 'src/new.ts', content: 'export const x = 1;\n' }],
        }),
        finishReason: 'stop',
      },
      'search-replace',
    );
    const resolved = resolveReply(current, reply, 'search-replace');
    expect(resolved.problems).toEqual([]);
    expect(new Map(resolved.files.map((file) => [file.path, file.content]))).toEqual(
      new Map([
        ['src/new.ts', 'export const y = 1;\n'],
        ['src/a.ts', 'const a = 1;\r\nconst b = 4;\r\nconst c = 1;\r\n'],
      ]),
    );
  });

  it('reject the reply for a search text found other than once, or whole content for a file that exists', () => {
    const resolved = resolveReply(
      current,
      {
        files: [{ path: 'src/b.ts', content: 'replaced' }],
        edits: [
          { path: 'src/a.ts', search: '= 1;', replace: '= 9;' },
          { path: 'src/a.ts', search: 'const z', replace: '' },
          { path: 'src/gone.ts', search: 'x', replace: 'y' },
        ],
      },
      'search-replace',
    );
    expect(resolved.problems).toEqual([
      'src/b.ts exists: change it with "edits", never with whole content',
      'edit 1 on src/a.ts: the search text occurs 2 times, not exactly once: "= 1;"',
      'edit 2 on src/a.ts: the search text occurs 0 times, not exactly once: "const z"',
      'edit 3 on src/gone.ts: there is no such file (a new file goes in "files")',
    ]);
  });

  it('read what is missing only from a coder that may ask, and only when it proposes no change', () => {
    const asking = { text: '{"missing": "the tax rules in src/pay/tax.ts"}', finishReason: 'stop' };
    expect(parseCodeReply(asking, 'search-replace', true).missing).toBe('the tax rules in src/pay/tax.ts');
    expect(() => parseCodeReply(asking, 'search-replace', false)).toThrow(/no edits and no files/);
    expect(() => parseCodeReply({ text: '{"files": []}', finishReason: 'stop' }, 'whole')).toThrow(/returned no files/);
  });
});

class Workspace implements WorkspacePort {
  files: Map<string, string>;
  private saved = new Map<string, string>();
  constructor(seed: ReadonlyMap<string, string>) {
    this.files = new Map(seed);
  }
  list(): Promise<string[]> {
    return Promise.resolve([...this.files.keys()].sort());
  }
  read(path: string): Promise<string | null> {
    return Promise.resolve(this.files.get(path) ?? null);
  }
  write(path: string, content: string): Promise<void> {
    this.files.set(path, content);
    return Promise.resolve();
  }
  snapshot(): Promise<void> {
    this.saved = new Map(this.files);
    return Promise.resolve();
  }
  restore(): Promise<void> {
    this.files = new Map(this.saved);
    return Promise.resolve();
  }
}

/** Answers by role: the decision model, the planner and the coder all share the coder's route. */
class RoleModel implements PathModel {
  readonly calls: PathCompletionRequest[] = [];
  constructor(private readonly answer: (request: PathCompletionRequest, call: number) => string) {}
  complete(request: PathCompletionRequest): Promise<PathCompletion> {
    this.calls.push(request);
    return Promise.resolve({ text: this.answer(request, this.calls.length - 1), provider: 'fake', model: 'fake-1', cached: false, finishReason: 'stop' });
  }
}

class Runner implements SandboxRunner {
  constructor(private readonly results: () => SandboxRunResult) {}
  run(_request: SandboxRunRequest): Promise<SandboxRunResult> {
    return Promise.resolve(this.results());
  }
}

const OK: SandboxRunResult = { exitCode: 0, stdout: 'ok', stderr: '', timedOut: false, durationMs: 1 };

function deps(coder: RoleModel, workspace: Workspace, overrides: Partial<AgentPathDeps> = {}): AgentPathDeps {
  return {
    coder: { family: 'family-a', tier: 'L', model: coder },
    reviewer: { family: 'family-b', tier: 'L', model: new RoleModel(() => '{"accepted": true, "findings": []}') },
    policy: new PolicyEngine({ allowedActions: ['read', 'write', 'sandbox_exec', 'model_call'] }),
    workspace,
    runner: new Runner(() => OK),
    // These context-selection cases require the fake acceptance leg to pass; an empty result is
    // correctly classified as skipped by the execution path and must not authorize acceptance.
    acceptance: { results: () => Promise.resolve([{ name: 'fixture-acceptance', status: 'passed', detail: 'fixture' }]) },
    config: {
      image: 'node:20',
      checks: [{ name: 'test', command: ['npm', 'test'] }],
      maxRevisions: 2,
      editFormat: 'search-replace',
      context: { mode: 'selected' },
    },
    runId: 'run-context',
    actor: 'agent:test',
    spec: 'Round salaries half up in salaryLines.',
    ...overrides,
  };
}

const context = () => ({ runId: 'run-context', stageKey: 'stage', span: new Tracer().startTrace('t').root('s') }) as never;

const isDecision = (request: PathCompletionRequest): boolean => request.promptVersion === CONTEXT_PROMPT_VERSION;
const isPlan = (request: PathCompletionRequest): boolean => request.prompt.includes('Decompose this specification');

describe('an agent path with selected context', () => {
  it('selects before planning, shows only the package, and writes the coder’s edits', async () => {
    const workspace = new Workspace(REPOSITORY);
    const coder = new RoleModel((request) =>
      isDecision(request)
        ? '{"required": [{"path": "src/pay/salary.ts", "reason": "edited"}]}'
        : isPlan(request)
          ? '1. change salaryLines'
          : JSON.stringify({ summary: 'x', edits: [{ path: 'src/pay/salary.ts', search: 'roundHalfUp(1.5)', replace: 'roundHalfUp(2.5)' }] }),
    );
    const path = buildAgentPath(deps(coder, workspace));
    for (const stage of ['plan', 'code', 'test', 'review'] as const) {
      await path.handlers[stage].run(context());
    }
    expect(coder.calls.map((call) => (isDecision(call) ? 'context' : isPlan(call) ? 'plan' : 'code'))).toEqual(['context', 'plan', 'code']);
    const plan = coder.calls[1]?.prompt ?? '';
    expect(plan).toContain('--- src/pay/salary.ts\n');
    // What the edited file imports is shown as an outline, never whole.
    expect(plan).toContain('--- src/money.ts (outline)\nexport function roundHalfUp(value: number): number {');
    expect(plan).not.toContain('Math.round');
    expect(coder.calls[2]?.prompt).toContain('reply {"missing"');
    expect(workspace.files.get('src/pay/salary.ts')).toContain('roundHalfUp(2.5)');
    expect(path.context()).toMatchObject({ mode: 'selected', rounds: 1, files: 2 });
  });

  it('adds what the coder reports missing, within the rounds the ceilings allow', async () => {
    const workspace = new Workspace(REPOSITORY);
    let codeCalls = 0;
    const coder = new RoleModel((request) => {
      if (isDecision(request)) {
        return request.prompt.includes('The specialist needs more')
          ? '{"required": [{"path": "src/money.ts", "reason": "rounding"}]}'
          : '{"required": [{"path": "src/pay/salary.ts", "reason": "edited"}]}';
      }
      if (isPlan(request)) {
        return 'plan';
      }
      codeCalls += 1;
      // The coder must change money.ts, so it asks until it is shown the whole file, not its outline.
      return request.prompt.includes('--- src/money.ts\n')
        ? JSON.stringify({ summary: 'x', edits: [{ path: 'src/money.ts', search: 'Math.round(value)', replace: 'Math.round(value + 1e-9)' }] })
        : '{"missing": "how roundHalfUp rounds"}';
    });
    const path = buildAgentPath(deps(coder, workspace));
    await path.handlers.plan.run(context());
    await path.handlers.code.run(context());
    expect(codeCalls).toBe(2);
    expect(workspace.files.get('src/money.ts')).toContain('1e-9');
    expect(path.context()).toMatchObject({ rounds: 2, files: 2 });

    const stuck = new RoleModel((request) =>
      isDecision(request) ? '{"queries": [{"text": "nothing-matches-this", "reason": "?"}]}' : isPlan(request) ? 'plan' : '{"missing": "more"}',
    );
    const bounded = buildAgentPath(deps(stuck, new Workspace(REPOSITORY), { config: { ...deps(stuck, new Workspace(REPOSITORY)).config, context: { mode: 'selected', ceilings: { ...CONTEXT_CEILINGS, maxRounds: 2 } } } }));
    await bounded.handlers.plan.run(context());
    await expect(bounded.handlers.code.run(context())).rejects.toThrow(/no selection round remains/);
    expect(bounded.context().rounds).toBe(2);
  });

  it('rejects edits that do not apply without writing anything, and tells the coder why', async () => {
    const workspace = new Workspace(REPOSITORY);
    const coder = new RoleModel((request, call) =>
      isDecision(request)
        ? '{"required": [{"path": "src/pay/salary.ts", "reason": "edited"}]}'
        : isPlan(request)
          ? 'plan'
          : call === 2
            ? JSON.stringify({ summary: 'x', edits: [{ path: 'src/pay/salary.ts', search: 'roundHalfUp(9)', replace: 'y' }] })
            : JSON.stringify({ summary: 'y', edits: [{ path: 'src/pay/salary.ts', search: 'roundHalfUp(1.5)', replace: 'roundHalfUp(3)' }] }),
    );
    const path = buildAgentPath(deps(coder, workspace));
    await path.handlers.plan.run(context());
    await path.handlers.code.run(context());
    const retry = coder.calls[coder.calls.length - 1]?.prompt ?? '';
    expect(retry).toContain('edits failed: nothing was written: edit 1 on src/pay/salary.ts: the search text occurs 0 times');
    expect(workspace.files.get('src/pay/salary.ts')).toContain('roundHalfUp(3)');
  });
});

describe('an agent path with the whole repository', () => {
  it('shows every file in full, past the fixed view’s bounds', async () => {
    const big = new Map(REPOSITORY);
    big.set('src/big.ts', `export const big = '${'x'.repeat(70_000)}';\n`);
    const coder = new RoleModel((request) => (isPlan(request) ? 'plan' : JSON.stringify({ summary: 'x', edits: [{ path: 'src/money.ts', search: 'CENTS = 100', replace: 'CENTS = 1000' }] })));
    const path = buildAgentPath(deps(coder, new Workspace(big), { config: { ...deps(coder, new Workspace(big)).config, context: { mode: 'full' } } }));
    await path.handlers.plan.run(context());
    const plan = coder.calls[0]?.prompt ?? '';
    expect(plan).toContain('x'.repeat(70_000));
    expect(plan).not.toContain('more file(s) not shown');
    expect(path.context()).toMatchObject({ mode: 'full', rounds: 0 });
  });
});
