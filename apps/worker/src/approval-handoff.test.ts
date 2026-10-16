import { describe, expect, it } from 'vitest';

import type { ApprovalOutcome, ApprovalRecord } from '@buildasaas/approvals';

import { DurableApprovalHandoff } from './approval-handoff.js';
import type { ApprovalRecords } from './approval-handoff.js';

class MemoryRecords implements ApprovalRecords {
  readonly rows = new Map<string, ApprovalRecord>();

  record(record: ApprovalRecord): Promise<void> {
    this.rows.set(record.id, record);
    return Promise.resolve();
  }

  get(id: string): Promise<ApprovalRecord | null> {
    return Promise.resolve(this.rows.get(id) ?? null);
  }

  decide(
    id: string,
    input: {
      outcome: Exclude<ApprovalOutcome, 'escalated'>;
      actor: string;
      role: string | null;
      rationale: string;
    },
  ): Promise<ApprovalRecord | null> {
    const row = this.rows.get(id);
    if (row === undefined || row.decidedAt !== null) {
      return Promise.resolve(null);
    }
    const decided: ApprovalRecord = { ...row, ...input, decidedAt: Date.now(), latencyMs: 0 };
    this.rows.set(id, decided);
    return Promise.resolve(decided);
  }
}

describe('DurableApprovalHandoff', () => {
  it('writes a pending row the inbox can see, and returns the operator decision', async () => {
    const records = new MemoryRecords();
    const announced: string[] = [];
    let polls = 0;
    const handoff = new DurableApprovalHandoff({
      records,
      announce: {
        append: (input) => {
          announced.push(input.type);
          return Promise.resolve();
        },
      },
      sleep: async () => {
        polls += 1;
        // The operator decides while the stage waits.
        const pending = [...records.rows.values()][0];
        if (pending !== undefined && polls === 2) {
          await records.decide(pending.id, {
            outcome: 'approved',
            actor: 'ops',
            role: null,
            rationale: 'ok',
          });
        }
      },
    });

    const raised = await handoff.raise({
      runId: 'run-1',
      stageId: 'deploy',
      gateKey: 'deployment',
      operations: ['deploy api to production'],
    });

    expect(raised.record.outcome).toBe('approved');
    expect(raised.record.operations).toEqual(['deploy api to production']);
    expect(announced).toEqual(['approval.raised']);
  });

  it('escalates on timeout instead of treating silence as consent', async () => {
    const records = new MemoryRecords();
    let clock = 0;
    const handoff = new DurableApprovalHandoff({
      records,
      timeoutMs: 1_000,
      now: () => clock,
      sleep: () => {
        clock += 600;
        return Promise.resolve();
      },
    });

    const raised = await handoff.raise({
      runId: 'r',
      stageId: 's',
      gateKey: 'g',
      operations: ['x'],
    });
    expect(raised.record.outcome).toBe('escalated');
    // The stale row is closed (as a system denial), so it leaves the inbox.
    expect([...records.rows.values()][0]?.outcome).toBe('denied');
  });

  it('refuses to raise an approval that names no operation', async () => {
    const handoff = new DurableApprovalHandoff({ records: new MemoryRecords() });
    await expect(
      handoff.raise({ runId: 'r', stageId: 's', gateKey: 'g', operations: [] }),
    ).rejects.toThrow(/at least one operation/);
  });
});
