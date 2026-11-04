import { describe, expect, it } from 'vitest';

import type { ApprovalOutcome, ApprovalRecord } from '@buildasaas/approvals';

import { DurableApprovalHandoff } from './approval-handoff.js';
import type { ApprovalRecords } from './approval-handoff.js';

class MemoryRecords implements ApprovalRecords {
  readonly rows = new Map<string, ApprovalRecord>();
  readonly raised: string[] = [];
  failRaised = false;

  record(record: ApprovalRecord): Promise<void> {
    if (this.rows.has(record.id)) return Promise.reject(new Error('approval already exists'));
    this.rows.set(record.id, record);
    return Promise.resolve();
  }

  getOrCreatePending(
    record: ApprovalRecord,
    audit: (created: ApprovalRecord) => { type: string },
  ): Promise<{ record: ApprovalRecord; created: boolean }> {
    const existing = [...this.rows.values()].find((row) =>
      row.decidedAt === null && row.runId === record.runId && row.stageId === record.stageId &&
      row.gateKey === record.gateKey && JSON.stringify(row.operations) === JSON.stringify(record.operations),
    );
    if (existing !== undefined) {
      if (record.requiredRoles.length > 0 && (existing.requiredRoles.length === 0 ||
          !existing.requiredRoles.every((role) => record.requiredRoles.includes(role)))) {
        return Promise.reject(new Error('existing pending approval has weaker role requirements'));
      }
      return Promise.resolve({ record: existing, created: false });
    }
    if (this.failRaised) return Promise.reject(new Error('fixture audit failure'));
    try {
      this.raised.push(audit(record).type);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    this.rows.set(record.id, record);
    return Promise.resolve({ record, created: true });
  }

  get(id: string): Promise<ApprovalRecord | null> {
    return Promise.resolve(this.rows.get(id) ?? null);
  }

  listByRun(runId: string): Promise<ApprovalRecord[]> {
    return Promise.resolve([...this.rows.values()].filter((row) => row.runId === runId));
  }

  readonly audited: string[] = [];

  decide(
    id: string,
    input: {
      outcome: ApprovalOutcome;
      actor: string;
      role: string | null;
      rationale: string;
    },
    audit?: (decided: ApprovalRecord) => { type: string },
  ): Promise<ApprovalRecord | null> {
    const row = this.rows.get(id);
    if (row === undefined || row.decidedAt !== null) {
      return Promise.resolve(null);
    }
    const decided: ApprovalRecord = { ...row, ...input, decidedAt: Date.now(), latencyMs: 0 };
    this.rows.set(id, decided);
    if (audit !== undefined) {
      this.audited.push(audit(decided).type);
    }
    return Promise.resolve(decided);
  }
}

describe('DurableApprovalHandoff', () => {
  it('does not leave a pending approval when the raised announcement fails', async () => {
    const records = new MemoryRecords();
    records.failRaised = true;
    const handoff = new DurableApprovalHandoff({ records });
    await expect(handoff.raise({ runId: 'r', stageId: 's', gateKey: 'g', operations: ['x'] }))
      .rejects.toThrow('fixture audit failure');
    expect(records.rows.size).toBe(0);
  });

  it('writes a pending row the inbox can see, and returns the operator decision', async () => {
    const records = new MemoryRecords();
    const notified: string[] = [];
    let polls = 0;
    const handoff = new DurableApprovalHandoff({
      records,
      notifier: {
        notify: (type) => {
          notified.push(type);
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
    expect(records.raised).toEqual(['approval.raised']);
    expect(notified).toEqual(['approval.raised']);
  });

  it('continues waiting if notification fails after the approval commits', async () => {
    const records = new MemoryRecords();
    const handoff = new DurableApprovalHandoff({
      records,
      notifier: { notify: () => Promise.reject(new Error('fixture notification failure')) },
      sleep: async () => {
        const pending = [...records.rows.values()][0];
        if (pending) await records.decide(pending.id, { outcome: 'approved', actor: 'ops', role: null, rationale: 'ok' });
      },
    });
    const result = await handoff.raise({ runId: 'r', stageId: 's', gateKey: 'g', operations: ['x'] });
    expect(result.record.outcome).toBe('approved');
    expect(records.raised).toEqual(['approval.raised']);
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
    // The stale row is closed with the same escalation returned to the caller — and is audited.
    expect([...records.rows.values()][0]?.outcome).toBe('escalated');
    expect(records.audited).toEqual(['approval.decided']);
  });

  it('closes its own row, audited, when the worker shuts down mid-wait', async () => {
    const records = new MemoryRecords();
    const handoff = new DurableApprovalHandoff({ records, sleep: () => Promise.resolve() });
    handoff.close();

    await expect(
      handoff.raise({ runId: 'r', stageId: 'deploy', gateKey: 'deployment', operations: ['x'] }),
    ).rejects.toThrow(/shutting down/);
    expect([...records.rows.values()][0]?.outcome).toBe('denied');
    expect(records.audited).toEqual(['approval.decided']);
  });

  it('resumes a pending row left by a process that died, instead of adding a duplicate', async () => {
    const records = new MemoryRecords();
    // What a crashed worker leaves behind: a pending row nobody is waiting on.
    await records.record({
      id: 'left-behind',
      runId: 'r',
      stageId: 'deploy',
      gateKey: 'deployment',
      operations: ['deploy x'],
      requiredRoles: [],
      raisedAt: Date.now(),
      decidedAt: null,
      outcome: null,
      actor: null,
      role: null,
      rationale: null,
      latencyMs: null,
    });
    let polls = 0;
    const handoff = new DurableApprovalHandoff({
      records,
      sleep: async () => {
        polls += 1;
        if (polls === 1) {
          await records.decide('left-behind', {
            outcome: 'approved',
            actor: 'ops',
            role: null,
            rationale: 'ok',
          });
        }
      },
    });

    const raised = await handoff.raise({
      runId: 'r',
      stageId: 'deploy',
      gateKey: 'deployment',
      operations: ['deploy x'],
    });

    expect(raised.record.id).toBe('left-behind');
    expect(raised.record.outcome).toBe('approved');
    expect(records.rows.size).toBe(1);
  });

  it('shares one pending approval when identical attempts arrive concurrently', async () => {
    const records = new MemoryRecords();
    const notified: string[] = [];
    const handoff = new DurableApprovalHandoff({
      records,
      notifier: { notify: (type) => { notified.push(type); return Promise.resolve(); } },
      sleep: async () => {
        for (const row of records.rows.values()) {
          await records.decide(row.id, { outcome: 'approved', actor: 'ops', role: null, rationale: 'ok' });
        }
      },
    });
    const request = { runId: 'r', stageId: 's', gateKey: 'policy', operations: ['write fixture'] };
    const [first, second] = await Promise.all([handoff.raise(request), handoff.raise(request)]);
    expect(first.record.id).toBe(second.record.id);
    expect(records.rows.size).toBe(1);
    expect(records.raised).toEqual(['approval.raised']);
    expect(notified).toEqual(['approval.raised']);
  });

  it('reports the same timeout outcome to every waiter sharing an approval', async () => {
    const records = new MemoryRecords();
    const handoff = new DurableApprovalHandoff({ records, now: () => 1_000, timeoutMs: 0 });
    const request = { runId: 'r', stageId: 's', gateKey: 'policy', operations: ['write fixture'] };
    const [first, second] = await Promise.all([handoff.raise(request), handoff.raise(request)]);
    expect(first.record.id).toBe(second.record.id);
    expect(first.record.outcome).toBe('escalated');
    expect(second.record.outcome).toBe('escalated');
    expect([...records.rows.values()][0]?.outcome).toBe('escalated');
  });

  it('returns an operator decision that wins the timeout race', async () => {
    class OperatorWins extends MemoryRecords {
      override async decide(id: string, input: Parameters<MemoryRecords['decide']>[1]): Promise<ApprovalRecord | null> {
        if (input.actor === 'system:approval-timeout') {
          await super.decide(id, { outcome: 'approved', actor: 'ops', role: null, rationale: 'ok' });
          return null;
        }
        return super.decide(id, input);
      }
    }
    const handoff = new DurableApprovalHandoff({ records: new OperatorWins(), now: () => 1_000, timeoutMs: 0 });
    const raised = await handoff.raise({ runId: 'r', stageId: 's', gateKey: 'g', operations: ['x'] });
    expect(raised.record.outcome).toBe('approved');
    expect(raised.record.actor).toBe('ops');
  });

  it('fails explicitly if the approval disappears during the wait', async () => {
    class MissingRecords extends MemoryRecords {
      override get(): Promise<ApprovalRecord | null> { return Promise.resolve(null); }
    }
    const handoff = new DurableApprovalHandoff({ records: new MissingRecords(), now: () => 1_000, timeoutMs: 0 });
    await expect(handoff.raise({ runId: 'r', stageId: 's', gateKey: 'g', operations: ['x'] }))
      .rejects.toThrow(/record disappeared/);
  });

  it('does not invent an escalation if a timeout update loses without a settled row', async () => {
    class LostUpdate extends MemoryRecords {
      override decide(): Promise<ApprovalRecord | null> { return Promise.resolve(null); }
    }
    const handoff = new DurableApprovalHandoff({ records: new LostUpdate(), now: () => 1_000, timeoutMs: 0 });
    await expect(handoff.raise({ runId: 'r', stageId: 's', gateKey: 'g', operations: ['x'] }))
      .rejects.toThrow(/no settled record/);
  });

  it('refuses to raise an approval that names no operation', async () => {
    const handoff = new DurableApprovalHandoff({ records: new MemoryRecords() });
    await expect(
      handoff.raise({ runId: 'r', stageId: 's', gateKey: 'g', operations: [] }),
    ).rejects.toThrow(/at least one operation/);
  });
});
