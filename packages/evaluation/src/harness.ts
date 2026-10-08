import type {
  DeterministicCheck,
  EvalCase,
  EvalCaseResult,
  EvalReport,
  EvalSummary,
  Judge,
} from './types.js';

export const nonEmptyOutput: DeterministicCheck = {
  name: 'output.nonEmpty',
  check: (_input, output) => output.trim().length > 0,
};

export const citesSource: DeterministicCheck = {
  name: 'output.citesSource',
  check: (_input, output) => /https?:\/\/|\^?\d+|\[[^\]]+\]/.test(output),
};

export interface RunOptions {
  produce: (input: string, evalCase: EvalCase) => Promise<string>;
  judge?: Judge;
  /** Fraction of cases sent to the (expensive) judge. Default 0.1. */
  sampleRate?: number;
  random?: () => number;
}

function summarize(results: readonly EvalCaseResult[]): EvalSummary {
  const total = results.length;
  const passed = results.filter((result) => result.checksPassed).length;
  const judged = results.filter((result) => result.judgeScore !== null);
  const totalJudge = judged.reduce((sum, result) => sum + (result.judgeScore ?? 0), 0);
  return {
    total,
    passed,
    passRate: total === 0 ? 0 : passed / total,
    judged: judged.length,
    averageJudgeScore: judged.length === 0 ? null : totalJudge / judged.length,
  };
}

/**
 * Two-tier eval harness: cheap deterministic checks on every case, and a calibrated judge on
 * a small sample (see §3.5–3.6 of the improvements doc).
 */
export class EvalHarness {
  constructor(private readonly checks: readonly DeterministicCheck[] = [nonEmptyOutput]) {}

  async run(cases: readonly EvalCase[], options: RunOptions): Promise<EvalReport> {
    const sampleRate = options.sampleRate ?? 0.1;
    const random = options.random ?? Math.random;
    const judge = options.judge;

    const results: EvalCaseResult[] = [];
    for (const evalCase of cases) {
      const output = await options.produce(evalCase.input, evalCase);
      const checks = this.checks.map((check) => ({
        name: check.name,
        passed: check.check(evalCase.input, output, evalCase.expected),
      }));

      let judgeScore: number | null = null;
      if (judge !== undefined && random() < sampleRate) {
        judgeScore = await judge.score(evalCase.input, output, evalCase.expected);
      }

      results.push({
        caseId: evalCase.id,
        output,
        checks,
        checksPassed: checks.every((check) => check.passed),
        judgeScore,
      });
    }

    return { results, summary: summarize(results) };
  }
}
