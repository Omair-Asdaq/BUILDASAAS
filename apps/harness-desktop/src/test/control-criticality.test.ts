import { describe, expect, it } from 'vitest';

import type { Approval } from '@buildasaas/contracts';

import type { RunArtifacts } from '../../shared/ipc.js';
import { classifyCriticality } from '../control/telemetry.js';

const approval: Approval = {
  id: 'ap-1',
  runId: 'run-1',
  stageId: 'code',
  gateKey: 'agent_path.revision_exhausted',
  operations: ['accept the candidate'],
  requiredRoles: ['operator'],
  raisedAt: 1,
  decidedAt: null,
  outcome: null,
  actor: null,
  role: null,
  rationale: null,
  latencyMs: null,
};

function artifacts(
  files: { path: string; before: string | null; after: string }[],
): RunArtifacts {
  return {
    runId: 'run-1',
    projectId: 'p-1',
    runRoot: 'C:/project/.buildasaas/runs/run-1',
    artifactsPath: 'C:/project/.buildasaas/runs/run-1/artifacts.jsonl',
    workspaceDir: 'C:/project/.buildasaas/runs/run-1/workspace',
    plan: null,
    builds: [
      {
        kind: 'build',
        v: 1,
        attempt: 1,
        summary: 'change',
        files,
        checks: [],
        passed: true,
        qa: null,
        knownLimitations: [],
        upstream: null,
      },
    ],
    verification: null,
    contexts: [],
    discovery: null,
    research: null,
    files: [],
    readAt: '2026-10-26T00:00:00.000Z',
  };
}

describe('criticality', () => {
  it('marks an approval gate critical and keeps every reason', () => {
    const result = classifyCriticality(null, [approval]);
    expect(result.level).toBe('critical');
    expect(result.reasons).toContain('1 human approval gate(s) were raised for this run');
  });

  it('marks a dependency change critical but a script-only manifest change elevated', () => {
    const dependency = classifyCriticality(
      artifacts([
        {
          path: 'package.json',
          before: '{"dependencies":{"zod":"^4"}}',
          after: '{"dependencies":{"zod":"^5"}}',
        },
      ]),
      [],
    );
    expect(dependency.level).toBe('critical');
    expect(dependency.reasons).toContain('dependencies changed: package.json');

    const scripts = classifyCriticality(
      artifacts([
        {
          path: 'package.json',
          before: '{"scripts":{"test":"node --test"}}',
          after: '{"scripts":{"test":"node --test","lint":"eslint"}}',
        },
      ]),
      [],
    );
    expect(scripts.level).toBe('elevated');
    expect(scripts.reasons).toContain('project manifest changed: package.json');
    expect(scripts.reasons).not.toContain('dependencies changed: package.json');
  });

  it('keeps a small ordinary change routine', () => {
    const result = classifyCriticality(
      artifacts([{ path: 'src/app.ts', before: 'a', after: 'b' }]),
      [],
    );
    expect(result.level).toBe('routine');
    expect(result.reasons).toEqual([]);
  });
});
