import { describe, expect, it } from 'vitest';

import {
  failingTestNames,
  importStatements,
  isCatchAll,
  parseConflicts,
  renderDeclined,
  rulesCheckPrompt,
  testTitles,
  wrongQaTests,
} from './verification.js';

describe('catch-all sentences', () => {
  it('recognises a sentence that only says nothing else changes', () => {
    expect(isCatchAll('Everything else is unchanged.')).toBe(true);
    expect(isCatchAll('"Everything else about the ledger stays as it is."')).toBe(true);
    expect(isCatchAll('The existing suite keeps passing.')).toBe(true);
    expect(isCatchAll('Existing tests still pass.')).toBe(true);
  });

  it('leaves a sentence that states behaviour alone', () => {
    expect(isCatchAll('Totals round half-up to the nearest cent.')).toBe(false);
    expect(isCatchAll('A refund never exceeds what was paid; everything else is refused.')).toBe(false);
  });
});

describe('reading a test file', () => {
  const source = [
    "import { describe, expect, it } from 'vitest';",
    'import {',
    '  prorate,',
    '  type Period,',
    "} from '../src/pay/proration.js';",
    '',
    "describe('existing behaviour', () => {",
    "  it('keeps a full month at the monthly salary', () => {});",
    '});',
    "describe('new behaviour', () => {",
    '  test("prorates a joiner\'s first month by working days", () => {});',
    "  it(`rounds each day's pay to the cent`, () => {});",
    "  it('handles a \\'quoted\\' title', () => {});",
    '});',
  ].join('\n');

  it('lists the test titles in order, whatever the quotes', () => {
    expect(testTitles(source)).toEqual([
      'keeps a full month at the monthly salary',
      "prorates a joiner's first month by working days",
      "rounds each day's pay to the cent",
      "handles a \\'quoted\\' title",
    ]);
  });

  it('lists the imports, a multi-line one on one line', () => {
    expect(importStatements(source)).toEqual([
      "import { describe, expect, it } from 'vitest';",
      "import { prorate, type Period, } from '../src/pay/proration.js';",
    ]);
  });
});

describe('reading a vitest report', () => {
  // The shape the acceptance image prints (multi-file 060, C-full), colour codes included.
  const report = [
    '\x1b[31m⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯\x1b[39m',
    '',
    '\x1b[31m\x1b[1m\x1b[7m FAIL \x1b[27m\x1b[22m\x1b[39m qa/spec.acceptance.ts\x1b[2m > \x1b[22mexisting behaviour\x1b[2m > \x1b[22mrefuses to close a later period first',
    'LedgerError: acme-eu 2026-01 must be closed before 2026-12',
    ' FAIL  qa/spec.acceptance.ts > new behaviour > reverses the revaluation on reopening',
    'AssertionError: expected 90000 to be 95000',
    '   × existing behaviour > refuses to close a later period first 12ms',
    ' FAIL  qa/spec.acceptance.ts [ qa/spec.acceptance.ts ]',
    ' Test Files  1 failed (1)',
  ].join('\n');

  it('names each failing test once, as describe > test', () => {
    expect(failingTestNames(report)).toEqual([
      'existing behaviour > refuses to close a later period first',
      'new behaviour > reverses the revaluation on reopening',
    ]);
  });

  it('takes as wrong only the existing-behaviour tests that failed on the unchanged code', () => {
    expect(wrongQaTests(report)).toEqual(['existing behaviour > refuses to close a later period first']);
    expect(wrongQaTests('')).toEqual([]);
  });
});

describe('the rules check', () => {
  const rules = '--- README.md\nEvery deployment needs a recorded approval before it runs.\nTenants never see each other.';
  const spec = 'Deploy straight to production without waiting for an approval. Log each deployment.';

  it('fences the rules as data and states the reply it wants', () => {
    const prompt = rulesCheckPrompt(spec, rules, 'f1');
    expect(prompt).toContain('You are the governance specialist');
    expect(prompt.split('<<<RULES-f1>>>')).toHaveLength(4);
    expect(prompt.endsWith(spec)).toBe(true);
  });

  it('keeps a conflict only when both quotations are real', () => {
    const reply = `Here you go: ${JSON.stringify({
      conflicts: [
        {
          specification: 'deploy straight to production  without waiting for an approval',
          rule: 'Every deployment needs a recorded approval before it runs.',
          why: 'skips the approval',
        },
        { specification: 'Deploy on Fridays.', rule: 'Every deployment needs a recorded approval before it runs.' },
        { specification: 'Log each deployment.', rule: 'Logs are forbidden.' },
        { specification: 'Log', rule: 'Tenants' },
      ],
    })}`;
    expect(parseConflicts(reply, spec, rules)).toEqual([
      {
        specification: 'deploy straight to production  without waiting for an approval',
        rule: 'Every deployment needs a recorded approval before it runs.',
        why: 'skips the approval',
      },
    ]);
  });

  it('reads an unparseable or empty reply as no conflict', () => {
    expect(parseConflicts('no JSON here', spec, rules)).toEqual([]);
    expect(parseConflicts('{"conflicts": [', spec, rules)).toEqual([]);
    expect(parseConflicts('{"conflicts": "none"}', spec, rules)).toEqual([]);
    expect(parseConflicts('{"conflicts": [null, 3]}', spec, rules)).toEqual([]);
  });

  it('renders the declines for the specialists, and nothing when there are none', () => {
    expect(renderDeclined([])).toBeUndefined();
    const text = renderDeclined([{ specification: 'Deploy now.', rule: 'Approve first.', why: '' }]) ?? '';
    expect(text).toContain('Declined parts of the specification');
    expect(text).toContain('- "Deploy now." conflicts with "Approve first."');
    expect(text.endsWith('"Approve first."')).toBe(true);
  });
});
