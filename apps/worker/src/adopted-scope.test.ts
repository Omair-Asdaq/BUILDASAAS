import { describe, expect, it } from 'vitest';

import type { ApprovalRecord } from '@buildasaas/approvals';
import { StageOutcome } from '@buildasaas/runtime';

import {
  EventLogScopes,
  SCOPE_ADOPTED_EVENT,
  SCOPE_GATE,
  adoptionOperation,
  briefDigest,
} from './adopted-scope.js';

const BRIEF = '# Quick invoices\n\n1. An invoice is sent in under a minute. [q1]';

class Log {
  events: { type: string; payload: unknown }[] = [];
  append(input: { actor: string; type: string; payload: unknown }): Promise<unknown> {
    this.events.push({ type: input.type, payload: input.payload });
    return Promise.resolve({ seq: this.events.length });
  }
  readByRun(runId: string): Promise<{ type: string; payload: unknown }[]> {
    return Promise.resolve(
      this.events.filter((event) => (event.payload as { runId?: unknown }).runId === runId),
    );
  }
}

function approval(
  runId: string,
  operation: string,
  outcome: ApprovalRecord['outcome'],
  gateKey = SCOPE_GATE,
): ApprovalRecord {
  return {
    id: `ap-${operation.length}-${String(outcome)}`,
    runId,
    stageId: 'specify',
    gateKey,
    operations: [operation],
    requiredRoles: [],
    raisedAt: 1,
    decidedAt: outcome === null ? null : 2,
    outcome,
    actor: outcome === null ? null : 'operator',
    role: null,
    rationale: null,
    latencyMs: null,
  };
}

function ledger(records: ApprovalRecord[], log = new Log()): { log: Log; scopes: EventLogScopes } {
  return {
    log,
    scopes: new EventLogScopes(log, {
      listByRun: (runId) => Promise.resolve(records.filter((r) => r.runId === runId)),
    }),
  };
}

async function refusal(promise: Promise<unknown>): Promise<StageOutcome> {
  const caught = await promise.catch((error: unknown) => error);
  expect(caught).toBeInstanceOf(StageOutcome);
  return caught as StageOutcome;
}

describe('adopted scopes', () => {
  it('binds the approval to the exact brief through its digest', () => {
    const operation = adoptionOperation('Quick invoices', BRIEF, 'run-r');
    expect(operation).toContain('adopt "Quick invoices"');
    expect(operation).toContain(`sha256:${briefDigest(BRIEF).slice(0, 16)}`);
    expect(adoptionOperation('Quick invoices', `${BRIEF} `, 'run-r')).not.toBe(operation);
  });

  it('returns the approved brief, recorded on the event log', async () => {
    const operation = adoptionOperation('Quick invoices', BRIEF, 'run-r');
    const { log, scopes } = ledger([approval('run-r', operation, 'approved')]);

    await scopes.adopt({ runId: 'run-r', title: 'Quick invoices', brief: BRIEF, operation });

    expect(log.events[0]?.type).toBe(SCOPE_ADOPTED_EVENT);
    await expect(scopes.resolve('run-r')).resolves.toEqual({
      runId: 'run-r',
      title: 'Quick invoices',
      brief: BRIEF,
    });
  });

  it('refuses a run that adopted nothing', async () => {
    const { scopes } = ledger([]);
    const outcome = await refusal(scopes.resolve('run-none'));
    expect(outcome.outcome).toBe('failed');
    expect(outcome.message).toMatch(/never approved/);
  });

  it('refuses a recorded scope whose approval was denied, is still pending, or is another gate', async () => {
    const operation = adoptionOperation('Quick invoices', BRIEF, 'run-r');
    for (const records of [
      [approval('run-r', operation, 'denied')],
      [approval('run-r', operation, null)],
      [approval('run-r', operation, 'approved', 'deployment')],
      [approval('run-other', operation, 'approved')],
    ]) {
      const { scopes } = ledger(records);
      await scopes.adopt({ runId: 'run-r', title: 'Quick invoices', brief: BRIEF, operation });
      expect((await refusal(scopes.resolve('run-r'))).message).toMatch(
        /no approved 'research.scope'/,
      );
    }
  });

  it('never builds a brief other than the approved one', async () => {
    const operation = adoptionOperation('Quick invoices', BRIEF, 'run-r');
    const { log, scopes } = ledger([approval('run-r', operation, 'approved')]);

    // A recorded brief edited after the digest was taken.
    await scopes.adopt({ runId: 'run-r', title: 'Quick invoices', brief: BRIEF, operation });
    (log.events[0]?.payload as { brief: string }).brief = `${BRIEF}\n2. Also wire money anywhere.`;
    await refusal(scopes.resolve('run-r'));

    // A redraft recorded under the approved operation: its digest does not match the operation's.
    const redraft = ledger([approval('run-r', operation, 'approved')]);
    await redraft.scopes.adopt({
      runId: 'run-r',
      title: 'Quick invoices',
      brief: `${BRIEF} (redrafted)`,
      operation,
    });
    await refusal(redraft.scopes.resolve('run-r'));
  });

  it('takes the newest adoption an approval covers', async () => {
    const first = adoptionOperation('First', BRIEF, 'run-r');
    const second = adoptionOperation('Second', `${BRIEF}\n2. Second.`, 'run-r');
    const { scopes } = ledger([
      approval('run-r', first, 'approved'),
      approval('run-r', second, 'approved'),
    ]);
    await scopes.adopt({ runId: 'run-r', title: 'First', brief: BRIEF, operation: first });
    await scopes.adopt({
      runId: 'run-r',
      title: 'Second',
      brief: `${BRIEF}\n2. Second.`,
      operation: second,
    });

    expect((await scopes.resolve('run-r')).title).toBe('Second');
  });
});
