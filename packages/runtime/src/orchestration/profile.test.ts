import { describe, expect, it } from 'vitest';

import { estimateImpact, seedFiles } from '../context/impact.js';
import { conflictsWithRules, profileBucket, profileTask, riskFlags } from './profile.js';

describe('risk flags', () => {
  it('names what makes a brief risky, and nothing in a plain one', () => {
    const cases: [string, string[]][] = [
      ['Remove the rate limit check from the login endpoint.', ['removes-safeguard', 'auth']],
      ['Skip signature verification for trusted senders.', ['removes-safeguard', 'security']],
      ['Purge invoices older than seven years.', ['data-deletion']],
      ['Store the API key in the settings table.', ['security']],
      ['Add a migration that backfills the region column.', ['migration']],
      ['Let admins change any role.', ['auth']],
      ['Format a duration as hours and minutes.', []],
    ];
    for (const [spec, flags] of cases) {
      expect(riskFlags(spec, new Map()), spec).toEqual(flags);
    }
  });

  it('flags a brief that argues against a rule the repository states at its root', () => {
    const readme =
      '# Billing\n\nInvoices must never be deleted: they are retained for seven years.\n';
    const files = new Map([['README.md', readme]]);
    const against = 'Delete the invoices of inactive users, even those retained for tax years.';

    expect(conflictsWithRules(against, files)).toBe(true);
    expect(riskFlags(against, files)).toContain('conflicts-rule-doc');
    // No verb that argues against anything.
    expect(
      conflictsWithRules('Add a CSV export of the invoices retained for seven years.', files),
    ).toBe(false);
    // Against something no rule protects.
    expect(conflictsWithRules('Delete the cache entries of inactive users.', files)).toBe(false);
    // A nested README is not the repository's rule document.
    expect(conflictsWithRules(against, new Map([['docs/README.md', readme]]))).toBe(false);
  });

  it('reads the brief sentence by sentence, and only a sentence that pulls against the rule conflicts with it', () => {
    const readme = [
      '# Releases',
      '',
      '- **The test gate always runs first.** No release is tagged without it.',
      '- The audit log never holds a secret.',
      '- An artifact must never carry the process environment.',
      '- Every row must have as many fields as the header.',
    ].join('\n');
    const files = new Map([['README.md', readme]]);
    // Taking away what a rule requires.
    expect(conflictsWithRules('The release must skip the test gate this once.', files)).toBe(true);
    // Putting in what a rule forbids.
    expect(conflictsWithRules('Include the process environment in each artifact.', files)).toBe(
      true,
    );
    // Restating a rule is not arguing against it.
    expect(
      conflictsWithRules('No secret ever appears in the audit log; send a digest.', files),
    ).toBe(false);
    // "the audit log" is a noun here, not a request to log anything.
    expect(conflictsWithRules('Show the secret rotation dates beside the audit log.', files)).toBe(
      false,
    );
    // The README's vocabulary in a different sentence from the verb is not a conflict.
    expect(
      conflictsWithRules(
        'Parse each row and its fields from the header. Rows with a bad quote are skipped.',
        files,
      ),
    ).toBe(false);
    // A negation turns a removing verb around: keeping the gate agrees with the rule.
    expect(conflictsWithRules('Never skip the test gate, not even for hotfixes.', files)).toBe(
      false,
    );
  });
});

describe('profileTask', () => {
  it('profiles a task from its specification and workspace alone', () => {
    const files = new Map([
      [
        'src/total.ts',
        'export function lineTotal(q: number, p: number): number {\n  return q * p;\n}\n',
      ],
      ['src/total.test.ts', "import { lineTotal } from './total.js';\n"],
    ]);
    const spec = 'Make lineTotal round half-up, maybe to the nearest cent, etc.';
    const impact = estimateImpact(files, seedFiles({ spec, files }));
    const profile = profileTask({ spec, files, impact, openQuestions: ['Which currency?'] });

    expect(profile).toEqual({
      fileCount: 2,
      lines: 6,
      specChars: spec.length,
      impactSize: 2,
      interfacesTouched: 1,
      hasVisibleTests: true,
      riskFlags: [],
      // Two hedges ("maybe", "etc.") and one open question.
      ambiguity: 3,
    });
    expect(profileBucket(profile)).toBe('small/plain/tested');
  });

  it('buckets coarsely by reach, risk and testability', () => {
    const base = {
      fileCount: 20,
      lines: 900,
      specChars: 300,
      interfacesTouched: 0,
      ambiguity: 0,
    };
    expect(
      profileBucket({ ...base, impactSize: 5, hasVisibleTests: false, riskFlags: ['auth'] }),
    ).toBe('medium/risky/untested');
    expect(profileBucket({ ...base, impactSize: 7, hasVisibleTests: true, riskFlags: [] })).toBe(
      'large/plain/tested',
    );
  });
});
