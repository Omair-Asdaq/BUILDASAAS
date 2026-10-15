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
  // A bare numeral used to satisfy this check (the old `\d+` branch matched almost any output), so
  // sourcing now requires a real URL or a bracketed citation carrying a locator (a page or number).
  check: (_input, output) => /https?:\/\/\S+/.test(output) || /\[[^\]]*\d[^\]]*\]/.test(output),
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
  constructor(private readonly checks: readonly DeterministicCheck[] = [nonEmptyOutput]) {
    // An empty check list makes every case pass vacuously (`[].every(...)` is true), so a harness
    // built with no checks certifies nothing. Fail closed: refuse to construct it.
    if (checks.length === 0) {
      throw new Error('EvalHarness requires at least one deterministic check');
    }
  }

  async run(cases: readonly EvalCase[], options: RunOptions): Promise<EvalReport> {
    const sampleRate = options.sampleRate ?? 0.1;
    if (!Number.isFinite(sampleRate) || sampleRate < 0 || sampleRate > 1) {
      throw new Error(`EvalHarness: sampleRate must be a number in [0,1] (got ${String(sampleRate)})`);
    }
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
