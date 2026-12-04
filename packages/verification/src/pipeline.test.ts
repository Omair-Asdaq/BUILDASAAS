import { describe, expect, it } from 'vitest';
import {
  AUDIT_CATEGORIES,
  TEST_KINDS,
  VerificationPipeline,
  deterministicVerification,
  requirementCoverage,
} from './index.js';

const input = { productId: 'concept-opp-1', requirementIds: ['req-1', 'nfr-1'] };

describe('verification pipeline', () => {
  it('generates the full test matrix and passes the Gate 6 checks', async () => {
    const result = await new VerificationPipeline().run(input);
    expect(result.gate).toEqual({
      allTestKindsPresent: true,
      coverageMet: true,
      noCriticalDefects: true,
      releaseReviewPassed: true,
      auditFindingsResolved: true,
      oneChosenFixPerDefect: true,
    });
    expect(result.testCases).toHaveLength(TEST_KINDS.length * input.requirementIds.length);
    // Coverage counts the runs that passed, so it matches the run results rather than the matrix.
    expect(result.testRuns.every((run) => run.passed)).toBe(true);
    expect(requirementCoverage(result.testCases, result.testRuns, input.requirementIds)).toBe(1);
  });

  it('derives coverage from the runs, not from the generated matrix', async () => {
    const result = await new VerificationPipeline().run(input);

    // A requirement whose every run failed proves nothing about that requirement.
    const failed = result.testRuns.map((run) =>
      run.testCaseId.includes(':nfr-1') ? { ...run, passed: false } : run,
    );
    expect(requirementCoverage(result.testCases, failed, input.requirementIds)).toBe(0.5);

    // Same for a requirement whose tests never ran at all.
    const notRun = result.testRuns.filter((run) => !run.testCaseId.includes(':nfr-1'));
    expect(requirementCoverage(result.testCases, notRun, input.requirementIds)).toBe(0.5);
    expect(requirementCoverage(result.testCases, notRun, input.requirementIds)).toBeLessThan(1);
  });

  it('produces a review verdict for every review kind', async () => {
    const { reviews } = await new VerificationPipeline().run(input);
    expect(reviews).toHaveLength(7);
    expect(reviews.every((review) => review.verdict === 'pass')).toBe(true);
  });

  it('covers every audit category', async () => {
    const { auditFindings } = await new VerificationPipeline().run(input);
    expect(auditFindings.map((finding) => finding.category)).toEqual([...AUDIT_CATEGORIES]);
    expect(auditFindings.every((finding) => finding.status !== 'open')).toBe(true);
  });

  it('evaluates competing fixes and picks exactly one', async () => {
    const { fixCandidates } = await new VerificationPipeline().run(input);
    expect(fixCandidates.every((candidate) => candidate.evaluated)).toBe(true);
    expect(fixCandidates.filter((candidate) => candidate.chosen)).toHaveLength(1);
  });

  it('fails the coverage gate when the target is unreachable', async () => {
    const { gate } = await new VerificationPipeline().run({ ...input, coverageTarget: 1.5 });
    expect(gate.coverageMet).toBe(false);
  });

  it('is reproducible', async () => {
    const first = await new VerificationPipeline().run(input);
    const second = await new VerificationPipeline().run(input);
    expect(first.testCases).toEqual(second.testCases);
    expect(first.gate).toEqual(second.gate);
  });

  it('records the check results an analyst reported, instead of asserting they passed', async () => {
    // The heart of the slice: run results now come from the analyst. Before the seam the pipeline
    // wrote `passed: true` for every case and then measured coverage over its own assertion, so a
    // reported failure could not reach the gate. Here half the requirements failed, and the gate
    // says so.
    const base = deterministicVerification(input);
    const reported = base.testRuns.map((run) =>
      run.testCaseId.includes(':nfr-1') ? { ...run, passed: false } : run,
    );
    const result = await new VerificationPipeline({
      analyst: () => ({ ...base, testRuns: reported }),
    }).run(input);

    expect(result.coverage).toBe(0.5);
    expect(result.gate.coverageMet).toBe(false);
    // The failure is in the record, not merely in the score.
    expect(result.testRuns.some((run) => !run.passed)).toBe(true);
  });

  it('fails the gate when an analyst reports an unresolved critical defect', async () => {
    const base = deterministicVerification(input);
    const { gate } = await new VerificationPipeline({
      analyst: () => ({
        ...base,
        defects: [
          {
            id: 'defect-x',
            severity: 'critical' as const,
            rootCause: 'auth bypass',
            status: 'open' as const,
          },
        ],
      }),
    }).run(input);
    expect(gate.noCriticalDefects).toBe(false);
  });

  it('fails the gate when an analyst reports a failing release review', async () => {
    const base = deterministicVerification(input);
    const { gate } = await new VerificationPipeline({
      analyst: () => ({
        ...base,
        reviews: base.reviews.map((review) =>
          review.kind === 'release' ? { ...review, verdict: 'fail' as const } : review,
        ),
      }),
    }).run(input);
    expect(gate.releaseReviewPassed).toBe(false);
  });

  it('fails the gate when an analyst leaves an audit finding open', async () => {
    const base = deterministicVerification(input);
    const { gate } = await new VerificationPipeline({
      analyst: () =>
        Promise.resolve({
          ...base,
          auditFindings: base.auditFindings.map((finding, index) =>
            index === 0 ? { ...finding, status: 'open' as const } : finding,
          ),
        }),
    }).run(input);
    expect(gate.auditFindingsResolved).toBe(false);
  });
});
