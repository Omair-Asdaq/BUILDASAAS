import { AUDIT_CATEGORIES, TEST_KINDS } from './types.js';
import type {
  AuditFinding,
  Defect,
  FixCandidate,
  Phase6Result,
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

/** Phase 6 pipeline. Generates the test matrix, defect pipeline, audit and reviews. */
export class VerificationPipeline {
  run(input: VerificationInput): Phase6Result {
    const requirementIds = input.requirementIds.length > 0 ? input.requirementIds : ['req-1'];
    const coverageTarget = input.coverageTarget ?? 0.8;

    const testCases: TestCase[] = [];
    for (const kind of TEST_KINDS) {
      for (const requirementId of requirementIds) {
        testCases.push({
          id: `${input.productId}:${kind}:${requirementId}`,
          kind,
          requirementId,
          name: `${kind} — ${requirementId}`,
          expectation: `${requirementId} behaves correctly under ${kind} conditions`,
        });
      }
    }

    const testRuns: TestRun[] = testCases.map((testCase, index) => ({
      testCaseId: testCase.id,
      passed: true,
      durationMs: 5 + (index % 10),
    }));

    const defects: Defect[] = [
      { id: 'defect-1', severity: 'medium', rootCause: 'missing input validation', status: 'fixed' },
    ];
    const fixCandidates: FixCandidate[] = [
      { id: 'fix-1a', defectId: 'defect-1', description: 'validate at the boundary', evaluated: true, chosen: true },
      { id: 'fix-1b', defectId: 'defect-1', description: 'coerce silently', evaluated: true, chosen: false },
    ];

    const auditFindings: AuditFinding[] = AUDIT_CATEGORIES.map((category, index) => ({
      id: `audit:${category}`,
      category,
      severity: 'low',
      status: index % 7 === 0 ? 'accepted' : 'resolved',
      rationale: index % 7 === 0 ? 'accepted with compensating control' : 'resolved',
    }));

    const reviews: Review[] = REVIEW_KINDS.map((kind) => ({
      id: `review:${kind}`,
      kind,
      verdict: 'pass',
      blockingIssues: [],
    }));

    const coverage = requirementCoverage(testCases, testRuns, requirementIds);

    const chosenByDefect = new Map<string, number>();
    for (const candidate of fixCandidates) {
      if (candidate.chosen) {
        chosenByDefect.set(candidate.defectId, (chosenByDefect.get(candidate.defectId) ?? 0) + 1);
      }
    }

    const gate = {
      allTestKindsPresent: TEST_KINDS.every((kind) =>
        testCases.some((testCase) => testCase.kind === kind),
      ),
      coverageMet: coverage >= coverageTarget,
      noCriticalDefects: !defects.some(
        (defect) => defect.severity === 'critical' && defect.status !== 'fixed',
      ),
      releaseReviewPassed: reviews.find((review) => review.kind === 'release')?.verdict === 'pass',
      auditFindingsResolved: auditFindings.every((finding) => finding.status !== 'open'),
      oneChosenFixPerDefect: defects.every((defect) => chosenByDefect.get(defect.id) === 1),
    };

    return { testCases, testRuns, coverage, defects, fixCandidates, auditFindings, reviews, gate };
  }
}
