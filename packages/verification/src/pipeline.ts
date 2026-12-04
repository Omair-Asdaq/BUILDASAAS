import { requirementCoverage, testMatrix, verificationGate } from './analyst.js';
import type { VerificationAnalyst, VerificationArtifacts } from './analyst.js';
import type { Phase6Result, VerificationInput } from './types.js';
import { deterministicVerification } from './analyst.js';

export { requirementCoverage, testMatrix, verificationGate };
export type { VerificationAnalyst, VerificationArtifacts };

/**
 * Phase 6 pipeline. With no analyst it reproduces the deterministic result exactly — including
 * `passed: true` for every test run, which is why that baseline proves nothing. With an analyst, the
 * run results are the analyst's, so `coverageMet` and the rest of the gate measure reported checks
 * and can fail.
 */
export class VerificationPipeline {
  private readonly analyst: VerificationAnalyst | undefined;

  constructor(options: { analyst?: VerificationAnalyst } = {}) {
    this.analyst = options.analyst;
  }

  async run(input: VerificationInput): Promise<Phase6Result> {
    const requirementIds = input.requirementIds.length > 0 ? input.requirementIds : ['req-1'];
    const coverageTarget = input.coverageTarget ?? 0.8;

    const testCases = testMatrix(input.productId, requirementIds);
    const artifacts =
      this.analyst === undefined
        ? deterministicVerification({ ...input, requirementIds })
        : await this.analyst({ ...input, requirementIds });

    return {
      testCases,
      testRuns: artifacts.testRuns,
      coverage: requirementCoverage(testCases, artifacts.testRuns, requirementIds),
      defects: artifacts.defects,
      fixCandidates: artifacts.fixCandidates,
      auditFindings: artifacts.auditFindings,
      reviews: artifacts.reviews,
      gate: verificationGate(testCases, artifacts, requirementIds, coverageTarget),
    };
  }
}
