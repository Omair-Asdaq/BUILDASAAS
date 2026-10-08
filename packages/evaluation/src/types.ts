import type { ModelTier } from '@buildasaas/shared-types';

export interface PromptTemplate {
  id: string;
  template: string;
  modelTier: ModelTier;
}

export interface PromptVersion {
  id: string;
  hash: string;
  template: string;
  modelTier: ModelTier;
}

export interface EvalCase {
  id: string;
  agent: string;
  input: string;
  expected: string;
}

/** A cheap check run on 100% of cases. */
export interface DeterministicCheck {
  name: string;
  check(input: string, output: string, expected: string): boolean;
}

/** Expensive model-graded scoring, run on a sample only. */
export interface Judge {
  score(input: string, output: string, expected: string): Promise<number>;
}

export interface CheckResult {
  name: string;
  passed: boolean;
}

export interface EvalCaseResult {
  caseId: string;
  output: string;
  checks: CheckResult[];
  checksPassed: boolean;
  judgeScore: number | null;
}

export interface EvalSummary {
  total: number;
  passed: number;
  passRate: number;
  judged: number;
  averageJudgeScore: number | null;
}

export interface EvalReport {
  results: EvalCaseResult[];
  summary: EvalSummary;
}
