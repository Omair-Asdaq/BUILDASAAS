import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function segment(runId: string): string {
  const safe = runId.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+$/, '');
  const prefix = safe === '' ? 'run' : safe.slice(0, 40);
  return `${prefix}-${createHash('sha256').update(runId).digest('hex').slice(0, 16)}`;
}

/** A deterministic workspace and artifacts.jsonl for the control-plane audit. */
export function writeControlProjectData(projectRoot: string, runId: string): void {
  const runRoot = join(projectRoot, '.buildasaas', 'runs', segment(runId));
  const workspace = join(runRoot, 'workspace');
  mkdirSync(join(workspace, 'src'), { recursive: true });
  writeFileSync(
    join(workspace, 'package.json'),
    `${JSON.stringify({ name: 'atlas', type: 'module', scripts: { test: 'node --test' } }, null, 2)}\n`,
  );
  writeFileSync(
    join(workspace, 'src', 'app.ts'),
    [
      'export interface Invoice {',
      '  id: string;',
      '  customer: string;',
      '  amountCents: number;',
      '}',
      '',
      'export function formatInvoice(invoice: Invoice): string {',
      "  return `${invoice.customer}: $${(invoice.amountCents / 100).toFixed(2)}`;",
      '}',
      '',
    ].join('\n'),
  );
  writeFileSync(
    join(workspace, 'src', 'routes.ts'),
    [
      "import { formatInvoice } from './app.js';",
      '',
      'export function invoiceLine(customer: string, amountCents: number): string {',
      "  return formatInvoice({ id: 'preview', customer, amountCents });",
      '}',
      '',
    ].join('\n'),
  );
  writeFileSync(
    join(workspace, 'README.md'),
    '# Atlas\n\nAn invoice formatting service built by the BUILDASAAS agent path.\n',
  );

  const context = {
    policy: 'adaptive',
    policyVersion: 'context@1',
    stage: 'code',
    budgetChars: 60_000,
    usedChars: 1_840,
    included: [
      { path: 'package.json', reason: 'project manifest', chars: 120, truncated: false },
      { path: 'src/app.ts', reason: 'named by the task', chars: 1_100, truncated: false },
      { path: 'src/routes.ts', reason: 'imports a file the task names', chars: 620, truncated: false },
    ],
    omitted: [
      { path: 'pnpm-lock.yaml', reason: 'lockfile' },
      { path: 'node_modules/zod/index.js', reason: 'budget' },
    ],
  };
  const qaContext = {
    ...context,
    stage: 'qa',
    budgetChars: 30_000,
    usedChars: 1_200,
    included: [context.included[0], context.included[1]],
    omitted: [{ path: 'src/routes.ts', reason: 'budget' }],
  };

  const plan = {
    kind: 'plan',
    v: 1,
    typed: true,
    text: [
      'Conventions:',
      '- TypeScript ES modules, node --test',
      '',
      'Steps:',
      '1. Add a formatter for invoice amounts (files: src/app.ts)',
      '2. Route a preview line through the formatter (files: src/routes.ts)',
      '',
      'Files to change: src/app.ts, src/routes.ts, package.json',
      '',
      'Acceptance criteria:',
      '- an amount is rendered with two decimals',
      '',
      'Open questions:',
      '- should the currency be configurable?',
    ].join('\n'),
    conventions: ['TypeScript ES modules', 'node --test'],
    steps: [
      { text: 'Add a formatter for invoice amounts', files: ['src/app.ts'] },
      { text: 'Route a preview line through the formatter', files: ['src/routes.ts'] },
    ],
    filesToChange: ['src/app.ts', 'src/routes.ts', 'package.json'],
    acceptanceCriteria: ['an amount is rendered with two decimals'],
    openQuestions: ['should the currency be configurable?'],
    specHash: 'fixture-spec-hash',
    context,
  };

  const build = {
    kind: 'build',
    v: 1,
    attempt: 1,
    summary: 'Added the invoice formatter and routed the preview through it',
    files: [
      {
        path: 'package.json',
        before: '{\n  "name": "atlas",\n  "type": "module"\n}\n',
        after: `${JSON.stringify({ name: 'atlas', type: 'module', scripts: { test: 'node --test' } }, null, 2)}\n`,
      },
      {
        path: 'src/app.ts',
        before: null,
        after: [
          'export interface Invoice {',
          '  id: string;',
          '  customer: string;',
          '  amountCents: number;',
          '}',
          '',
          'export function formatInvoice(invoice: Invoice): string {',
          "  return `${invoice.customer}: $${(invoice.amountCents / 100).toFixed(2)}`;",
          '}',
          '',
        ].join('\n'),
      },
      {
        path: 'src/routes.ts',
        before: null,
        after: [
          "import { formatInvoice } from './app.js';",
          '',
          'export function invoiceLine(customer: string, amountCents: number): string {',
          "  return formatInvoice({ id: 'preview', customer, amountCents });",
          '}',
          '',
        ].join('\n'),
      },
    ],
    checks: [
      { name: 'build', status: 'passed', detail: 'tsc --noEmit' },
      { name: 'test', status: 'passed', detail: '12 tests passed' },
      { name: 'qa', status: 'passed', detail: 'every QA test passed' },
    ],
    passed: true,
    qa: { name: 'qa', status: 'passed', detail: 'every QA test passed' },
    knownLimitations: ['the currency is fixed to USD'],
    upstream: 'fixture-plan-hash',
    context,
    qaContext,
  };

  const verification = {
    kind: 'verification',
    v: 1,
    accepted: true,
    independent: true,
    family: 'anthropic',
    findings: [],
    detail: 'accepted (1 advisory finding)',
    upstream: 'fixture-build-hash',
  };

  // The same fixture also carries a research record, so the Sources tab is a real control-plane
  // capture rather than an unexercised route. A product run still has its plan/build/verification above.
  const researchDiscovery = {
    kind: 'research-discovery',
    v: 1,
    generatedAt: '2026-10-26T18:02:05.000Z',
    goal: 'Find invoicing pains for small businesses',
    market: 'invoicing software',
    mode: 'auto',
    provider: 'duckduckgo',
    attempts: [
      { provider: 'duckduckgo', ok: true, error: null, resultCount: 2 },
      { provider: 'brave', ok: false, error: 'key not configured', resultCount: 0 },
    ],
    queries: [
      {
        query: 'small business invoicing complaints',
        category: 'market',
        rationale: 'find demand and recurring pains',
      },
      {
        query: 'invoicing software reviews 2026',
        category: 'review',
        rationale: 'find reviewed products',
      },
    ],
    candidates: [
      {
        url: 'https://example.com/invoicing-review',
        title: 'Invoicing software review',
        host: 'example.com',
        category: 'review',
        rank: 1,
        status: 'included',
        reason: null,
        query: 'invoicing software reviews 2026',
        provider: 'duckduckgo',
      },
      {
        url: 'https://example.com/duplicate',
        title: 'Duplicate result',
        host: 'example.com',
        category: 'market',
        rank: 2,
        status: 'duplicate',
        reason: 'same URL after canonicalisation',
        query: 'small business invoicing complaints',
        provider: 'duckduckgo',
      },
    ],
    sources: [
      {
        id: 'src-1',
        url: 'https://example.com/invoicing-review',
        category: 'review',
        reliability: 0.8,
        query: 'invoicing software reviews 2026',
        rank: 1,
        provider: 'duckduckgo',
      },
    ],
    coverage: { covered: ['review'], missing: ['market', 'competitor', 'regulation'] },
    rounds: 1,
    detail: '2 candidates, 1 included.',
  };
  const researchReport = {
    kind: 'research-report',
    v: 1,
    generatedAt: '2026-10-26T18:02:30.000Z',
    goal: 'Find invoicing pains for small businesses',
    market: 'invoicing software',
    sources: [
      {
        id: 'src-1',
        url: 'https://example.com/invoicing-review',
        category: 'review',
        outcome: 'read',
        reason: null,
        characters: 4_200,
        evidence: 2,
        reliability: 0.8,
      },
      {
        id: 'src-2',
        url: 'https://example.com/blocked',
        category: 'market',
        outcome: 'failed',
        reason: 'HTTP 403 from the source host',
        characters: 0,
        evidence: 0,
        reliability: 0.5,
      },
    ],
    findings: [
      {
        title: 'Manual invoicing is slow',
        score: 0.82,
        mentions: 3,
        severity: 0.7,
        sources: ['https://example.com/invoicing-review'],
        quotes: [
          {
            quote: 'Invoicing takes hours every month.',
            url: 'https://example.com/invoicing-review',
          },
        ],
      },
    ],
    extraction: { records: 2, unsupported: 0, malformed: 0, truncated: 0, failed: [] },
    gate: { evidenceComplete: true, unsourced: 0 },
    coverage: { covered: ['review'], missing: ['market', 'competitor', 'regulation'] },
    rubricVersion: 'rubric@1',
    grouping: 'grouped',
  };

  mkdirSync(runRoot, { recursive: true });
  writeFileSync(
    join(runRoot, 'artifacts.jsonl'),
    [plan, build, verification, researchDiscovery, researchReport]
      .map((artifact) => JSON.stringify(artifact))
      .join('\n') + '\n',
    'utf8',
  );
}
