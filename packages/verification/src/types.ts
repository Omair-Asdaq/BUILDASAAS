/** Phase 6 — Verification & Self-Review (ROADMAP 6.1–6.17). Complete, deterministic generation. */

export const TEST_KINDS = [
  'unit',
  'integration',
  'e2e',
  'regression',
  'property',
  'load',
  'stress',
  'security',
  'accessibility',
  'compatibility',
  'migration',
  'recovery',
  'simulated',
] as const;

export type TestKind = (typeof TEST_KINDS)[number];

export const AUDIT_CATEGORIES = [
  'code',
  'architecture',
  'dependencies',
  'configuration',
  'permissions',
  'secrets',
  'data-handling',
  'authn',
  'authz',
  'logging',
  'monitoring',
  'backups',
  'compliance',
  'attack-surface',
] as const;

export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

export interface VerificationInput {
  productId: string;
  requirementIds: string[];
  coverageTarget?: number;
}

export interface TestCase {
  id: string;
  kind: TestKind;
  requirementId: string;
  name: string;
  expectation: string;
}

export interface TestRun {
  testCaseId: string;
  passed: boolean;
  durationMs: number;
}

export type DefectSeverity = 'critical' | 'high' | 'medium' | 'low';

export interface Defect {
  id: string;
  severity: DefectSeverity;
  rootCause: string;
  status: 'open' | 'fixed';
}

export interface FixCandidate {
  id: string;
  defectId: string;
  description: string;
  evaluated: boolean;
  chosen: boolean;
}

export interface AuditFinding {
  id: string;
  category: AuditCategory;
  severity: DefectSeverity;
  status: 'open' | 'resolved' | 'accepted';
  rationale: string;
}

export interface Review {
  id: string;
  kind: 'code' | 'architecture' | 'security' | 'dependency' | 'infra' | 'data-model' | 'release';
  verdict: 'pass' | 'fail';
  blockingIssues: string[];
}

export interface Phase6Gate {
  allTestKindsPresent: boolean;
  coverageMet: boolean;
  noCriticalDefects: boolean;
  releaseReviewPassed: boolean;
  auditFindingsResolved: boolean;
  oneChosenFixPerDefect: boolean;
}

export interface Phase6Result {
  testCases: TestCase[];
  testRuns: TestRun[];
  coverage: number;
  defects: Defect[];
  fixCandidates: FixCandidate[];
  auditFindings: AuditFinding[];
  reviews: Review[];
  gate: Phase6Gate;
}
