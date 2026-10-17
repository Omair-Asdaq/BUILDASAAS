import { describe, expect, it } from 'vitest';

import { approvalPatterns } from './patterns.js';
import type { ApprovalOutcome, ApprovalRecord } from './types.js';

let next = 0;
function decided(
  gateKey: string,
  outcome: ApprovalOutcome | null,
  latencyMs = 1000,
): ApprovalRecord {
  next += 1;
  return {
    id: `a-${String(next)}`,
    runId: `run-${String(next)}`,
    stageId: 'deploy',
    gateKey,
    operations: ['deploy v1'],
    requiredRoles: [],
    raisedAt: 0,
    decidedAt: outcome === null ? null : latencyMs,
    outcome,
    actor: outcome === null ? null : 'operator',
    role: null,
    rationale: null,
    latencyMs: outcome === null ? null : latencyMs,
  };
}

const many = (gateKey: string, outcome: ApprovalOutcome, n: number): ApprovalRecord[] =>
  Array.from({ length: n }, (_, index) => decided(gateKey, outcome, (index + 1) * 100));

describe('approval patterns (analysis only)', () => {
  it('names a gate that was always approved, and one that was always denied', () => {
    const patterns = approvalPatterns([
      ...many('deploy.staging', 'approved', 12),
      ...many('secrets.read', 'denied', 10),
    ]);
    expect(patterns.map((pattern) => [pattern.gateKey, pattern.pattern])).toEqual([
      ['deploy.staging', 'always-approved'],
      ['secrets.read', 'always-denied'],
    ]);
    expect(patterns[0]).toMatchObject({ decided: 12, approved: 12, medianLatencyMs: 650 });
    expect(patterns[0]?.note).toMatch(/cannot say the next request is safe/);
  });

  it('calls a gate decided both ways mixed, and a short history too few', () => {
    const patterns = approvalPatterns([
      ...many('deploy.prod', 'approved', 8),
      ...many('deploy.prod', 'denied', 3),
      ...many('db.migrate', 'approved', 4),
    ]);
    expect(patterns.map((pattern) => [pattern.gateKey, pattern.pattern])).toEqual([
      ['deploy.prod', 'mixed'],
      ['db.migrate', 'too-few'],
    ]);
  });

  it('ignores approvals that are still pending, and honours a custom minimum', () => {
    const patterns = approvalPatterns(
      [...many('x', 'approved', 3), decided('x', null), decided('y', null)],
      { minDecisions: 3 },
    );
    expect(patterns).toEqual([
      expect.objectContaining({ gateKey: 'x', decided: 3, pattern: 'always-approved' }),
    ]);
  });
});
