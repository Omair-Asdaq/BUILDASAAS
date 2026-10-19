import { createHash } from 'node:crypto';

import type { ApprovalRecord } from '@buildasaas/approvals';
import { StageOutcome } from '@buildasaas/runtime';

/**
 * An approved research scope, made the specification of a build.
 *
 * The research path drafts a brief and an operator approves it (`research.scope`). Before this, the
 * approval ended the trail: the brief lived only in the stage's detail, and a build had to be started by
 * pasting it into a new run — so what was built was whatever was pasted, not what was approved. Now the
 * approved brief is recorded on the event log, and a build stage that asks for an adopted scope reads it
 * back and refuses unless an approval names that exact brief.
 *
 * "Names that exact brief" is a digest: the approval's operation carries `sha256:<prefix>` of the brief,
 * and the recorded brief must hash to it. An approval of one brief can therefore never authorise building
 * another — not a later redraft, not an edited event.
 */
export const SCOPE_ADOPTED_EVENT = 'research.scope_adopted';

/** The gate an adopted scope must have been approved under (the research path raises it). */
export const SCOPE_GATE = 'research.scope';

/** How much of the digest the operator sees in the operation. 64 bits: a collision is not a concern. */
const OPERATION_DIGEST_CHARS = 16;

export function briefDigest(brief: string): string {
  return createHash('sha256').update(brief, 'utf8').digest('hex');
}

/**
 * The operation an operator approves to adopt a brief: the title they read, the digest that binds the
 * approval to this exact text, and the run it came from.
 */
export function adoptionOperation(title: string, brief: string, runId: string): string {
  const digest = briefDigest(brief).slice(0, OPERATION_DIGEST_CHARS);
  return `adopt "${title}" (brief sha256:${digest}) as the specification of a build, from research run ${runId}`;
}

export interface ScopeAdoption {
  runId: string;
  title: string;
  brief: string;
  /** The operation the operator approved — exactly as raised. */
  operation: string;
}

export interface AdoptedScope {
  /** The research run whose approved brief this is. */
  runId: string;
  title: string;
  brief: string;
}

/** The slice of `PostgresEventLog` the ledger writes and reads. */
export interface ScopeEvents {
  append(input: { actor: string; type: string; payload: unknown }): Promise<unknown>;
  readByRun(runId: string, limit?: number): Promise<{ type: string; payload: unknown }[]>;
}

/** The slice of `PostgresApprovalStore` the ledger reads. */
export interface ScopeApprovals {
  listByRun(runId: string): Promise<ApprovalRecord[]>;
}

/** What the research path needs: somewhere to record a brief once it is approved. */
export interface ScopeRecorder {
  adopt(adoption: ScopeAdoption): Promise<void>;
}

/** What a build needs: the approved brief of a run, or a refusal. */
export interface ScopeResolver {
  resolve(runId: string): Promise<AdoptedScope>;
}

function asAdoption(payload: unknown): (ScopeAdoption & { digest: string }) | null {
  if (payload === null || typeof payload !== 'object') {
    return null;
  }
  const record = payload as Record<string, unknown>;
  const { runId, title, brief, operation, digest } = record;
  return typeof runId === 'string' &&
    typeof title === 'string' &&
    typeof brief === 'string' &&
    typeof operation === 'string' &&
    typeof digest === 'string'
    ? { runId, title, brief, operation, digest }
    : null;
}

/**
 * The ledger of adopted scopes, kept on the event log: no new table, durable across a worker restart,
 * and inside the hash chain, so an adoption cannot be rewritten without the chain saying so.
 */
export class EventLogScopes implements ScopeRecorder, ScopeResolver {
  constructor(
    private readonly events: ScopeEvents,
    private readonly approvals: ScopeApprovals,
  ) {}

  async adopt(adoption: ScopeAdoption): Promise<void> {
    await this.events.append({
      actor: 'system:research',
      type: SCOPE_ADOPTED_EVENT,
      payload: { ...adoption, digest: briefDigest(adoption.brief) },
    });
  }

  /**
   * The newest adoption on the run that an approval actually covers. Each check is on the recorded
   * facts, never on the event's say-so: the brief must hash to the recorded digest, the operation must
   * carry that digest, and an `approved` `research.scope` decision on the same run must name that
   * operation. Anything less is a refusal that says which part is missing.
   */
  async resolve(runId: string): Promise<AdoptedScope> {
    const adoptions = (await this.events.readByRun(runId))
      .filter((event) => event.type === SCOPE_ADOPTED_EVENT)
      .map((event) => asAdoption(event.payload))
      .filter((adoption): adoption is ScopeAdoption & { digest: string } => adoption !== null);
    if (adoptions.length === 0) {
      throw new StageOutcome(
        'failed',
        `no adopted scope on run '${runId}': its research brief was never approved, so there is nothing to build`,
      );
    }
    const approved = (await this.approvals.listByRun(runId)).filter(
      (record) => record.gateKey === SCOPE_GATE && record.outcome === 'approved',
    );
    for (const adoption of [...adoptions].reverse()) {
      const digest = briefDigest(adoption.brief);
      if (
        adoption.runId === runId &&
        digest === adoption.digest &&
        adoption.operation.includes(`sha256:${digest.slice(0, OPERATION_DIGEST_CHARS)}`) &&
        approved.some((record) => record.operations.includes(adoption.operation))
      ) {
        return { runId, title: adoption.title, brief: adoption.brief };
      }
    }
    throw new StageOutcome(
      'failed',
      `run '${runId}' records a scope, but no approved '${SCOPE_GATE}' decision names that exact brief — nothing is built from an unapproved brief`,
    );
  }
}
