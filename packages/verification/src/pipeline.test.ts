import { describe, expect, it } from 'vitest';
import { AUDIT_CATEGORIES, TEST_KINDS, VerificationPipeline } from './index.js';

const input = { productId: 'concept-opp-1', requirementIds: ['req-1', 'nfr-1'] };

describe('verification pipeline', () => {
  it('generates the full test matrix and passes the Gate 6 checks', () => {
    const result = new VerificationPipeline().run(input);
    expect(result.gate).toEqual({
      allTestKindsPresent: true,
      coverageMet: true,
      noCriticalDefects: true,
      releaseReviewPassed: true,
      auditFindingsResolved: true,
      oneChosenFixPerDefect: true,
    });
    expect(result.testCases).toHaveLength(TEST_KINDS.length * input.requirementIds.length);
    expect(result.coverage).toBe(1);
    expect(result.testRuns.every((run) => run.passed)).toBe(true);
  });

  it('produces a review verdict for every review kind', () => {
    const { reviews } = new VerificationPipeline().run(input);
    expect(reviews).toHaveLength(7);
    expect(reviews.every((review) => review.verdict === 'pass')).toBe(true);
  });

  it('covers every audit category', () => {
    const { auditFindings } = new VerificationPipeline().run(input);
    expect(auditFindings.map((finding) => finding.category)).toEqual([...AUDIT_CATEGORIES]);
    expect(auditFindings.every((finding) => finding.status !== 'open')).toBe(true);
  });

  it('evaluates competing fixes and picks exactly one', () => {
    const { fixCandidates } = new VerificationPipeline().run(input);
    expect(fixCandidates.every((candidate) => candidate.evaluated)).toBe(true);
    expect(fixCandidates.filter((candidate) => candidate.chosen)).toHaveLength(1);
  });

  it('fails the coverage gate when the target is unreachable', () => {
    const { gate } = new VerificationPipeline().run({ ...input, coverageTarget: 1.5 });
    expect(gate.coverageMet).toBe(false);
  });

  it('is reproducible', () => {
    const first = new VerificationPipeline().run(input);
    const second = new VerificationPipeline().run(input);
    expect(first.testCases).toEqual(second.testCases);
    expect(first.gate).toEqual(second.gate);
  });
});
