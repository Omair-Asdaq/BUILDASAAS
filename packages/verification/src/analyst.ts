import { AUDIT_CATEGORIES, TEST_KINDS } from './types.js';
import type {
  AuditFinding,
  Defect,
  FixCandidate,
  Phase6Gate,
  Review,
  TestCase,
  TestRun,
  VerificationInput,
} from './types.js';

const REVIEW_KINDS: Review['kind'][] = [
  'code',
  'architecture',
  'security',
  'dependency',
  'infra',
  'data-model',
  'release',
];

/**
 * The part of the Phase-6 result the gate is computed over. `testRuns` is the important one: it used
 * to be generated as `testCases.map(... passed: true ...)`, which made `coverageMet` true by
 * construction. Here the run results are exactly what an analyst must supply, so coverage measures
 * what was reported rather than what was intended.
 */
export interface VerificationArtifacts {
  testRuns: TestRun[];
  defects: Defect[];
  fixCandidates: FixCandidate[];
  auditFindings: AuditFinding[];
  reviews: Review[];
}

/**
 * Something that produces Phase-6 artifacts. Injected, never imported by the pipeline: the pipeline
 * holds the gate, the analyst holds the judgement — including, crucially, which checks passed.
 */
export type VerificationAnalyst = (
  input: VerificationInput,
) => VerificationArtifacts | Promise<VerificationArtifacts>;

/**
 * Coverage is the fraction of requirements whose tests actually ran *and* passed. Counting the
 * generated test matrix instead made it structurally 1: the matrix says what should be checked,
 * not what was, so a requirement whose runs failed or never executed must count as uncovered.
 */
export function requirementCoverage(
  testCases: readonly TestCase[],
  testRuns: readonly TestRun[],
  requirementIds: readonly string[],
): number {
  if (requirementIds.length === 0) {
    return 0;
  }
  const passed = new Set(testRuns.filter((run) => run.passed).map((run) => run.testCaseId));
  const covered = new Set(
    testCases
      .filter((testCase) => passed.has(testCase.id))
      .map((testCase) => testCase.requirementId),
  );
  return covered.size / requirementIds.length;
}

/** The full test matrix for a requirement set: one case per kind per requirement. */
export function testMatrix(
  productId: string,
  requirementIds: readonly string[],
): TestCase[] {
  const testCases: TestCase[] = [];
  for (const kind of TEST_KINDS) {
    for (const requirementId of requirementIds) {
      testCases.push({
        id: `${productId}:${kind}:${requirementId}`,
        kind,
        requirementId,
        name: `${kind} — ${requirementId}`,
        expectation: `${requirementId} behaves correctly under ${kind} conditions`,
      });
    }
  }
  return testCases;
}

/**
 * The baseline used when no analyst is supplied: byte-for-byte the result this package produced
 * before the seam existed — including `passed: true` for every run. That is what makes the baseline
 * self-fulfilling, and why its gate passing means nothing about a real product. An analyst that
 * reports actual check results is the only way past it.
 */
export function deterministicVerification(input: VerificationInput): VerificationArtifacts {
  const testCases = testMatrix(input.productId, input.requirementIds);
  return {
    testRuns: testCases.map((testCase, index) => ({
      testCaseId: testCase.id,
      passed: true,
      durationMs: 5 + (index % 10),
    })),
    defects: [
      { id: 'defect-1', severity: 'medium', rootCause: 'missing input validation', status: 'fixed' },
    ],
    fixCandidates: [
      { id: 'fix-1a', defectId: 'defect-1', description: 'validate at the boundary', evaluated: true, chosen: true },
      { id: 'fix-1b', defectId: 'defect-1', description: 'coerce silently', evaluated: true, chosen: false },
    ],
    auditFindings: AUDIT_CATEGORIES.map((category, index) => ({
      id: `audit:${category}`,
      category,
      severity: 'low',
      status: index % 7 === 0 ? 'accepted' : 'resolved',
      rationale: index % 7 === 0 ? 'accepted with compensating control' : 'resolved',
    })),
    reviews: REVIEW_KINDS.map((kind) => ({
      id: `review:${kind}`,
      kind,
      verdict: 'pass',
      blockingIssues: [],
    })),
  };
}

/** The Phase-6 gate, computed over whatever artifacts it is handed. */
export function verificationGate(
  testCases: readonly TestCase[],
  artifacts: VerificationArtifacts,
  requirementIds: readonly string[],
  coverageTarget: number,
): Phase6Gate {
  const coverage = requirementCoverage(testCases, artifacts.testRuns, requirementIds);
  const chosenByDefect = new Map<string, number>();
  for (const candidate of artifacts.fixCandidates) {
    if (candidate.chosen) {
      chosenByDefect.set(candidate.defectId, (chosenByDefect.get(candidate.defectId) ?? 0) + 1);
    }
  }
  return {
    allTestKindsPresent: TEST_KINDS.every((kind) =>
      testCases.some((testCase) => testCase.kind === kind),
    ),
    coverageMet: coverage >= coverageTarget,
    noCriticalDefects: !artifacts.defects.some(
      (defect) => defect.severity === 'critical' && defect.status !== 'fixed',
    ),
    releaseReviewPassed:
      artifacts.reviews.find((review) => review.kind === 'release')?.verdict === 'pass',
    auditFindingsResolved: artifacts.auditFindings.every((finding) => finding.status !== 'open'),
    oneChosenFixPerDefect: artifacts.defects.every(
      (defect) => chosenByDefect.get(defect.id) === 1,
    ),
  };
}

export { testMatrix as buildTestMatrix, REVIEW_KINDS };
